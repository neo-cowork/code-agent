// Linked into Neo. Recording AX objects, file URLs and unfinished edits stay on
// one run loop, replay on its own. Only immutable summaries cross to the bridge
// or AppKit.
#import <Cocoa/Cocoa.h>
#import <os/log.h>
#import <ApplicationServices/ApplicationServices.h>

// Missing optional attributes are normal. A failed AX transaction cannot
// establish focus, identity or permission to inspect the event's value.
static _Thread_local BOOL readFailed;
static const NSTimeInterval maxReadGap = 5;
static const NSTimeInterval copySettleLimit = 2;
static const NSTimeInterval saveCompletionLimit = 30;

static id attr(id element, NSString *key) {
    if (!element) return nil;
    CFTypeRef result = NULL;
    AXError error = AXUIElementCopyAttributeValue((__bridge AXUIElementRef)element, (__bridge CFStringRef)key, &result);
    if (error != kAXErrorSuccess && error != kAXErrorAttributeUnsupported && error != kAXErrorNoValue) readFailed = YES;
    return CFBridgingRelease(result);
}

static NSString *text(id element, NSString *key) {
    id value = attr(element, key);
    return [value isKindOfClass:NSString.class] ? value : @"";
}

static NSString *document(id window) {
    NSString *url = text(window, @"AXDocument");
    if (!url.length) { readFailed = YES; return nil; }
    NSURL *file = [NSURL URLWithString:url];
    if (![url hasPrefix:@"file://"] || !file.isFileURL || !file.path.isAbsolutePath ||
        ![file.pathExtension.lowercaseString isEqual:@"xlsx"]) return nil;
    return url;
}

static NSString *basenameOf(NSString *url) { return [NSURL URLWithString:url].lastPathComponent; }

static BOOL secure(id node) {
    if (!node) return NO;
    NSString *role = text(node, @"AXRole");
    if (!role.length) readFailed = YES;
    return [role isEqual:@"AXSecureTextField"] || [text(node, @"AXSubrole") isEqual:@"AXSecureTextField"];
}

// Zero-based column and row, or nil if this is not one cell address.
static NSArray *cellPlace(NSString *s) {
    if (s.length < 2 || s.length > 10 ||
        [s rangeOfString:@"^[A-Z]{1,3}[1-9][0-9]{0,6}$" options:NSRegularExpressionSearch].length != s.length) return nil;
    NSInteger i = 0, column = 0;
    while ([s characterAtIndex:i] >= 'A') column = column * 26 + [s characterAtIndex:i++] - 'A' + 1;
    NSInteger row = [s substringFromIndex:i].integerValue;
    return column <= 16384 && row <= 1048576 ? @[@(column - 1), @(row - 1)] : nil;
}

static BOOL isAddress(NSString *s) { return cellPlace(s) != nil; }

// A cell's own value, or nil if the grid cannot prove it. The lookup takes a
// position, so a baseline must also be the cell that is selected now.
static NSString *cellValue(id grid, NSString *address, BOOL selected) {
    NSArray *place = cellPlace(address);
    CFTypeRef found = NULL, value = NULL;
    if (!grid || !place || AXUIElementCopyParameterizedAttributeValue((__bridge AXUIElementRef)grid,
        kAXCellForColumnAndRowParameterizedAttribute, (__bridge CFArrayRef)place, &found) != kAXErrorSuccess) return nil;
    id cell = CFBridgingRelease(found);
    if (!cell || (selected && ![attr(cell, @"AXSelected") isEqual:@YES])) return nil;
    AXError error = AXUIElementCopyAttributeValue((__bridge AXUIElementRef)cell, kAXValueAttribute, &value);
    id result = CFBridgingRelease(value);
    if (error == kAXErrorNoValue) return @"";
    if ([result isKindOfClass:NSNumber.class]) result = [result stringValue];
    return error == kAXErrorSuccess && [result isKindOfClass:NSString.class] ? result : nil;
}

typedef NS_ENUM(NSInteger, Match) { Other, Rounded, Same };

// Excel may add grouping, a currency sign or zeros to a typed number, or hide
// decimals. Any other difference, even a formula's own result, proves nothing.
static Match compare(NSString *value, NSString *typed) {
    if ([value isEqual:typed]) return Same;
    NSStringCompareOptions regex = NSRegularExpressionSearch;
    if ([value rangeOfString:@"^ *-?[$€£¥￥]? ?([0-9]{1,3}(,[0-9]{3})+|[0-9]+)(\\.[0-9]+)? *\\z" options:regex].length)
        value = [value stringByReplacingOccurrencesOfString:@"[, $€£¥￥]" withString:@"" options:regex range:NSMakeRange(0, value.length)];
    for (NSString *plain in @[value, typed])
        if (plain.length > 15 || ![plain rangeOfString:@"^-?([0-9]+\\.?[0-9]*|\\.[0-9]+)\\z" options:regex].length) return Other;
    NSDictionary *dot = @{NSLocaleDecimalSeparator:@"."};
    NSDecimalNumber *shown = [NSDecimalNumber decimalNumberWithString:value locale:dot];
    NSDecimalNumber *entered = [NSDecimalNumber decimalNumberWithString:typed locale:dot];
    NSComparisonResult order = [shown compare:entered];
    if (order == NSOrderedSame) return Same;
    NSRange point = [value rangeOfString:@"."];
    NSDecimalNumber *apart = order == NSOrderedDescending ? [shown decimalNumberBySubtracting:entered] : [entered decimalNumberBySubtracting:shown];
    NSDecimalNumber *hidden = [NSDecimalNumber decimalNumberWithMantissa:5 exponent:-(short)((point.length ? value.length - NSMaxRange(point) : 0) + 1) isNegative:NO];
    return [apart compare:hidden] != NSOrderedDescending ? Rounded : Other;
}

typedef NS_ENUM(NSInteger, Outcome) { Unproven, Unchanged, Changed, Landed };

// An arbitrary Excel toolbar button isn't a tab. Intersect identifiers
// with the active layout's delimited metadata; never use localized labels,
// positions, sheet numbers, or description text as a sheet name.
static BOOL tabMatches(NSString *identifier, NSString *layout) {
    if (!identifier.length || identifier.length > 31 ||
        [identifier rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/\\:*?[]"]].location != NSNotFound) return NO;
    NSString *normalized = [[layout stringByReplacingOccurrencesOfString:@"，" withString:@","]
                             stringByReplacingOccurrencesOfString:@", " withString:@","];
    return [normalized containsString:[NSString stringWithFormat:@",%@,", identifier]];
}

static void descend(NSMutableArray *nodes, id node, NSString *role) {
    if (![@[@"AXGroup", @"AXToolbar", @"AXTabGroup", @"AXWindow", @"AXScrollArea", @"AXSplitGroup", @"AXLayoutArea"]
        containsObject:role]) return;
    NSArray *children = attr(node, @"AXChildren");
    if (!readFailed && children.count) [nodes addObjectsFromArray:children];
}

// At rest the Name Box is a combo. Subsequent changes may come from
// its text-field child. Only seed a unique address in the bound tree.
// Skip unrelated unreadable nodes; the sheet button and Name Box used must be readable.
static NSArray *selection(id window, NSString *layout) {
    id box = nil;
    NSString *address = nil;
    BOOL ambiguous = NO;
    NSMutableArray *nodes = [NSMutableArray arrayWithObject:window];
    NSString *found = nil;
    for (NSUInteger i = 0; i < nodes.count && i < 700; ++i) {
        id node = nodes[i];
        readFailed = NO;
        NSString *role = text(node, @"AXRole");
        if (readFailed || !role.length) continue;
        if ([role isEqual:@"AXButton"]) {
            NSString *identifier = text(node, @"AXIdentifier");
            if (readFailed) continue;
            if (tabMatches(identifier, layout)) {
                if (found && ![found isEqual:identifier]) { readFailed = NO; return @[]; }
                found = identifier;
            }
        } else if ([role isEqual:@"AXComboBox"]) {
            if (secure(node) || readFailed) continue;
            NSString *value = text(node, @"AXValue");
            if (readFailed || !isAddress(value)) continue;
            id chosen = node;
            NSArray *children = attr(node, @"AXChildren");
            if (!readFailed) {
                for (id child in children) {
                    readFailed = NO;
                    if (![text(child, @"AXRole") isEqual:@"AXTextField"] || readFailed) continue;
                    if (secure(child) || readFailed) continue;
                    NSString *childValue = text(child, @"AXValue");
                    if (!readFailed && [value isEqual:childValue]) { chosen = child; break; }
                }
            }
            if (box) ambiguous = YES;
            box = chosen;
            address = value;
        } else descend(nodes, node, role);
    }
    readFailed = NO;
    if (!found) return @[];
    return box && !ambiguous ? @[found, box, address] : @[found];
}

static id gridIn(id window) {
    NSMutableArray *nodes = [NSMutableArray arrayWithObject:window];
    for (NSUInteger i = 0; i < nodes.count && i < 700; ++i) {
        id node = nodes[i];
        readFailed = NO;
        NSString *role = text(node, @"AXRole");
        if (readFailed || !role.length) continue;
        if ([role isEqual:@"AXLayoutArea"]) { readFailed = NO; return node; }
        descend(nodes, node, role);
    }
    readFailed = NO;
    return nil;
}

static NSTimeInterval now(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1e9; }

@interface NeoExcelDemo : NSObject
- (void)work;
- (void)notify:(id)node event:(NSString *)event;
- (void)command:(NSDictionary *)args;
@end

static void observed(AXObserverRef observer, AXUIElementRef element, CFStringRef name, void *context) {
    (void)observer;
    @autoreleasepool {
        [(__bridge NeoExcelDemo *)context notify:(__bridge id)element event:(__bridge NSString *)name];
    }
}

static NSMutableDictionary *replies;
static NSThread *worker;

// Recording and replay each own a thread with this loop.
static void serve(NSTimeInterval every, void (^tick)(void)) {
    @autoreleasepool {
        [NSTimer scheduledTimerWithTimeInterval:every repeats:YES block:^(NSTimer *timer){ (void)timer; tick(); }];
        while (true) @autoreleasepool {
            [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:NSDate.distantFuture];
        }
    }
}

// Ticket answers are shared by recording and replay: a result is kept until
// the host collects it, or for 10 s when the host stops asking.
static void answer(NSDictionary *args, NSDictionary *result) {
    NSString *ticket = args[@"ticket"];
    if (!ticket) return;
    @synchronized(replies) { if (replies[ticket]) replies[ticket] = result; }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10*NSEC_PER_SEC), dispatch_get_global_queue(0, 0), ^{
        @synchronized(replies) { [replies removeObjectForKey:ticket]; }
    });
}

@implementation NeoExcelDemo {
    NSMutableDictionary *_windows;
    NSRunningApplication *_excel;
    id _app, _window, _activation, _box, _grid;
    AXObserverRef _observer;
    NSString *_recording, *_file, *_state, *_reason, *_sheet, *_address, *_tab;
    NSString *_initialLayout, *_unresolvedLayout, *_switchEvent;
    NSString *_ownershipFailure;
    NSDictionary *_edit;
    // The selected cell's value before typing, and its last value after the editor closed.
    NSString *_before, *_after;
    NSMutableArray *_steps, *_gaps;
    NSTimeInterval _deadline, _lastRead, _silence, _saveUntil, _returnUntil;
    BOOL _zh, _readLogged, _doubt, _starting, _returnedToCell, _moved, _liveMoved, _gridSeen, _settleVerified;
    NSTimeInterval _retryUntil, _settleUntil;
    // Main-thread only
    NSPanel *_panel;
    NSString *_displayId;
}

- (void)press:(NSButton *)button {
    if (!_displayId) return;
    [self performSelector:@selector(command:) onThread:worker
               withObject:@{@"op":button.identifier, @"recordingId":_displayId} waitUntilDone:NO];
}

- (void)display {
    NSString *state = _state, *reason = _reason, *key = _recording;
    NSString *name = basenameOf(_file);
    NSUInteger count = _steps.count;
    BOOL zh = _zh, missed = _gaps.count > 0, paused = [state isEqual:@"paused"], ended = [state isEqual:@"stopped"];
    NSLog(@"excel-demo state=%@ reason=%@ steps=%lu gaps=%lu", state, reason ?: @"-", (unsigned long)count, (unsigned long)_gaps.count);
    dispatch_async(dispatch_get_main_queue(), ^{
        [self->_panel orderOut:nil];
        self->_displayId = key;
        NSRect frame = NSScreen.mainScreen.visibleFrame;
        CGFloat width = missed && !ended && !paused ? 640 : 510;
        NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(NSMidX(frame)-width/2, NSMaxY(frame)-65, width, 48)
            styleMask:NSWindowStyleMaskNonactivatingPanel | NSWindowStyleMaskBorderless
            backing:NSBackingStoreBuffered defer:NO];
        self->_panel = panel;
        panel.floatingPanel = YES;
        panel.hidesOnDeactivate = NO;
        panel.level = NSFloatingWindowLevel;
        panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
        panel.movableByWindowBackground = YES;
        NSString *line = [NSString stringWithFormat:@"%@ · %@ %lu", name, zh ? @"已录步骤" : @"Steps", (unsigned long)count];
        if (missed) line = zh ? @"有操作没录下来，不能试跑或启用。请丢弃后重新示范一次。" : @"Some actions were not recorded. Discard and show the steps again.";
        if (paused) line = zh ? @"密码输入，已暂停。返回工作簿后继续。" : @"Paused for a password. Return to the workbook.";
        if (ended) {
            NSDictionary *messages = @{
                @"done": zh ? @"已完成" : @"Done",
                @"discarded": zh ? @"记录已丢弃" : @"Discarded",
                @"left-window": zh ? @"已切换窗口" : @"Switched windows",
                @"left-app": zh ? @"已切换应用" : @"Switched apps",
                @"closed": zh ? @"工作簿已关闭" : @"Workbook closed",
                @"changed-file": zh ? @"文件已改变" : @"File changed",
                @"time-limit": zh ? @"已到十分钟" : @"Ten minutes reached",
                @"host-lost": zh ? @"连接中断，记录已清除" : @"Disconnected. Recording cleared."
            };
            line = [NSString stringWithFormat:@"%@ · %@ %lu", messages[reason] ?: (zh ? @"录制中断" : @"Interrupted"),
                zh ? @"已停止，步骤数" : @"Stopped at step", (unsigned long)count];
        }
        NSTextField *label = [NSTextField labelWithString:line];
        label.frame = NSMakeRect(14, 14, ended ? 480 : width - 210, 20);
        label.lineBreakMode = NSLineBreakByTruncatingMiddle;
        [panel.contentView addSubview:label];
        if (!ended) {
            for (NSInteger i = 0; i < 2; i++) {
                NSString *title = i ? (zh ? @"丢弃" : @"Discard") : paused ? (zh ? @"继续" : @"Continue") : (zh ? @"完成" : @"Done");
                NSButton *button = [NSButton buttonWithTitle:title target:self action:@selector(press:)];
                button.identifier = i ? @"discard" : paused ? @"resume" : @"stop";
                button.frame = NSMakeRect(width - 194 + 94*i, 8, 92, 32);
                [panel.contentView addSubview:button];
            }
        }
        [panel orderFrontRegardless];
        if (ended) dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4*NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            [panel orderOut:nil];
            if (self->_panel == panel) self->_panel = nil;
        });
    });
}

- (NSArray *)list {
    NSMutableArray *items = [NSMutableArray array];
    _windows = [NSMutableDictionary dictionary];
    NSMutableSet *unsupported = [NSMutableSet set];
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        NSString *bundle = app.bundleIdentifier;
        if ([bundle isEqual:@"com.kingsoft.wpsoffice.mac"] || [bundle isEqual:@"com.apple.Numbers"]) {
            NSString *kind = [bundle isEqual:@"com.apple.Numbers"] ? @"numbers" : @"wps";
            if (![unsupported containsObject:kind]) [items addObject:@{@"disabled":kind}];
            [unsupported addObject:kind];
        }
        if (![bundle isEqual:@"com.microsoft.Excel"]) continue;
        id ax = CFBridgingRelease(AXUIElementCreateApplication(app.processIdentifier));
        AXUIElementSetMessagingTimeout((__bridge AXUIElementRef)ax, 0.25);
        for (id window in attr(ax, @"AXWindows")) {
            if (![text(window, @"AXSubrole") isEqual:@"AXStandardWindow"]) continue;
            NSString *file = document(window), *key = NSUUID.UUID.UUIDString;
            NSString *title = text(window, @"AXTitle").lastPathComponent;
            if (!file) { [items addObject:@{@"title":title, @"disabled":@"xlsx"}]; continue; }
            _windows[key] = @[app, ax, window, file];
            [items addObject:@{@"windowId":key, @"title":title, @"fileName":basenameOf(file)}];
        }
    }
    return items;
}

- (void)detach {
    if (!_observer) return;
    CFRunLoopRemoveSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(_observer), kCFRunLoopDefaultMode);
    CFRelease(_observer);
    _observer = NULL;
    NSLog(@"excel-demo detached");
}

- (BOOL)attach {
    if (AXObserverCreate(_excel.processIdentifier, observed, &_observer) != kAXErrorSuccess) return NO;
    for (NSString *event in @[@"AXFocusedWindowChanged", @"AXFocusedUIElementChanged", @"AXValueChanged",
                              @"AXSheetCreated", @"AXTitleChanged", @"AXUIElementDestroyed"]) {
        AXUIElementRef target = (__bridge AXUIElementRef)([event isEqual:@"AXUIElementDestroyed"] ? _window : _app);
        if (AXObserverAddNotification(_observer, target, (__bridge CFStringRef)event, (__bridge void *)self) != kAXErrorSuccess) {
            [self detach]; return NO;
        }
    }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), AXObserverGetRunLoopSource(_observer), kCFRunLoopDefaultMode);
    return YES;
}

- (void)diagnostic:(NSString *)line {
    os_log(OS_LOG_DEFAULT, "%{public}s", line.UTF8String);
}

- (void)trace:(NSString *)exit reason:(NSString *)why event:(NSString *)event role:(NSString *)role {
    NSArray *events = @[@"AXFocusedWindowChanged", @"AXFocusedUIElementChanged", @"AXValueChanged",
        @"AXSheetCreated", @"AXTitleChanged", @"AXUIElementDestroyed", @"initial", @"check", @"done"];
    NSArray *roles = @[@"AXButton", @"AXTextArea", @"AXTextField", @"AXLayoutArea", @"AXSheet", @"AXDialog", @"AXWindow"];
    [self diagnostic:[NSString stringWithFormat:@"excel-demo %@ event=%@ role=%@ reason=%@ wait=%@ grid=%d",
        exit, event && [events containsObject:event] ? event : @"other",
        role && [roles containsObject:role] ? role : @"other", why,
        !_returnUntil ? @"never" : now() > _returnUntil ? @"expired" : @"open", _returnUntil && _gridSeen]];
}

- (void)noteGap:(NSString *)reason event:(NSString *)event role:(NSString *)role {
    [self trace:@"dropped" reason:reason event:event role:role];
    if (!_gaps) _gaps = [NSMutableArray array];
    if (![_gaps containsObject:reason]) {
        [_gaps addObject:reason];
        if ([self active]) [self display];
    }
}

// A layout can establish that we left the last sheet without identifying
// the destination. Only a matching, verified button can resolve that switch.
- (void)dropUnresolvedSwitch {
    if (!_unresolvedLayout) return;
    [self noteGap:@"unknown-sheet" event:_switchEvent role:@"AXLayoutArea"];
    _unresolvedLayout = _switchEvent = nil;
}

- (void)resetInputKeepingSheet:(BOOL)keepSheet {
    [self dropUnresolvedSwitch];
    _box = nil;
    _address = _tab = nil;
    if (!keepSheet) _sheet = _initialLayout = _grid = nil;
    [self clearEntry];
    _settleUntil = _saveUntil = _retryUntil = 0;
    _starting = NO;
}

- (void)resetInput { [self resetInputKeepingSheet:NO]; }

- (NSString *)boxAddress {
    BOOL panel = NO;
    readFailed = NO;
    if (!_box || secure(_box) || readFailed || ![self owns:_box panel:&panel] || panel || readFailed) return nil;
    NSString *value = text(_box, @"AXValue");
    return !readFailed && isAddress(value) ? value : nil;
}

- (NSString *)liveAddress { return [_address isEqual:_edit[@"address"]] ? [self boxAddress] : nil; }

- (BOOL)atEditAddress { return [_address isEqual:[self liveAddress]]; }

- (BOOL)focusedOnSheet:(id)focus {
    BOOL inPanel = NO;
    readFailed = NO;
    return !_unresolvedLayout && [text(focus, @"AXRole") isEqual:@"AXLayoutArea"] &&
        [self owns:focus panel:&inPanel] && !inPanel &&
        tabMatches(_sheet, text(focus, @"AXDescription")) && !readFailed;
}

// An open editor may show unfinished input as the cell's value. If the same cell
// is already being edited again, its last value with the editor closed is the baseline.
- (void)clearEntry {
    BOOL reopened = [_address isEqual:_edit[@"address"]];
    _edit = nil; _doubt = NO; _returnUntil = 0;
    _before = !_address ? nil : ![self typing] ? cellValue(_grid, _address, YES) : reopened ? _after : nil;
    _after = nil;
}

- (void)dropEntry:(NSString *)reason event:(NSString *)event role:(NSString *)role { [self noteGap:reason event:event role:role]; [self clearEntry]; }

// Re-read the cell that was edited, not the one selected now. After a switch or
// in a reopened cell the last reading counts. Two blanks may mean Excel hides values.
- (Outcome)outcome {
    readFailed = NO;
    BOOL onSheet = tabMatches(_edit ? _edit[@"sheet"] : _sheet, text(_grid, @"AXDescription"));
    if (readFailed) return Unproven;
    NSString *target = _edit ? _edit[@"address"] : _address;
    if (onSheet && (![self typing] || (_edit && ![[self boxAddress] ?: target isEqual:target])))
        _after = cellValue(_grid, target, NO);
    if (!_after || !_before || !(_after.length + _before.length)) return Unproven;
    Match match = _edit ? compare(_after, _edit[@"value"]) : Other;
    if ([_after isEqual:_before]) return match == Rounded ? Unproven : Unchanged;
    return match == Same ? Landed : Changed;
}

// The editor has closed. Esc and a quick move send the same notifications as
// Return, so the cell decides: the typed text is a step, the old value means it
// was cancelled, and anything else, such as a refreshed cell, is a gap.
- (void)settleEdit:(NSString *)event role:(NSString *)role {
    Outcome outcome = [self outcome];
    BOOL commit = outcome == Landed;
    if (commit) [_steps addObject:_edit];
    else {
        [self trace:@"cell" reason:@[@"unproven", @"unchanged", @"changed"][outcome] event:event role:role];
        if (outcome != Unchanged) [self noteGap:@"value-in-doubt" event:event role:role];
    }
    [self clearEntry];
    if (commit) [self display];
}

- (void)settleReturn:(NSString *)event role:(NSString *)role {
    // A live move does not replace the notification.
    NSString *live = _edit ? [self liveAddress] : nil;
    BOOL away = live && ![live isEqual:_address];
    _liveMoved |= away;
    if (!away || [self outcome] == Unchanged) [self finishEntry:event role:role switched:NO];
}

// Excel need not notify the Name Box on Esc. Keep the normal Return window
// open for a move, then settle an unmoved edit at the next boundary. After
// a verified switch the Name Box already belongs to the destination sheet.
- (void)finishEntry:(NSString *)event role:(NSString *)role switched:(BOOL)switched {
    if (!_edit && !_doubt) return;
    BOOL closed = _edit && !_moved && _returnUntil;
    NSString *live = closed && !switched ? [self liveAddress] : nil;
    BOOL resting = closed && !_liveMoved && _returnedToCell && (switched || [live isEqual:_address]);
    BOOL left = closed && (_liveMoved || (live && ![live isEqual:_address]));
    if (resting || (left && [self outcome] == Unchanged)) { [self settleEdit:event role:role]; return; }
    BOOL late = _returnUntil && now() > _returnUntil;
    [self dropEntry:_doubt ? @"value-in-doubt" : late ? @"late-commit" : @"unfinished-entry" event:event role:role];
}

- (void)end:(NSString *)why {
    if ([why isEqual:@"done"] && !_retryUntil) [self finishEntry:why role:@"-" switched:NO];
    BOOL hadPending = _edit != nil || _doubt;
    BOOL hadDoubt = _doubt;
    [self detach];
    [self resetInput];
    if (_activation) [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:_activation];
    _activation = nil;
    _state = @"stopped";
    _reason = why;
    if ([why isEqual:@"discarded"] || [why isEqual:@"host-lost"]) {
        [_steps removeAllObjects];
        [_gaps removeAllObjects];
    } else if (hadPending) {
        [self noteGap:hadDoubt ? @"value-in-doubt" : @"unfinished-entry" event:why role:@"-"];
    }
    [self display];
    _app = _window = _excel = nil;
    _file = nil;
}

- (BOOL)active { return [_state isEqual:@"recording"] || [_state isEqual:@"paused"]; }

- (BOOL)frontmost { return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == _excel.processIdentifier; }

- (BOOL)windowClosed {
    NSArray *windows = attr(_app, @"AXWindows");
    return windows && ![windows containsObject:_window];
}

- (void)tick {
    if (!_recording) return;
    if (now() - _lastRead >= _silence) {
        if ([self active]) [self end:@"host-lost"];
        _recording = nil;
        _steps = nil;
        return;
    }
    if (![self active]) return;
    if (now() >= _deadline) { [self end:@"time-limit"]; return; }
    if (_excel.terminated) { [self end:@"closed"]; return; }
    if (![self frontmost]) { [self end:@"left-app"]; return; }
    if (_starting) [self beginObservation];
    else if (_observer) [self notify:nil event:@"check"];
    else if ([_state isEqual:@"paused"] && [self windowClosed]) [self end:@"closed"];
}

- (void)work { serve(0.2, ^{ [self tick]; }); }

// AXWindow on a child can skip its sheet. Walk AXParent for panels.
- (BOOL)owns:(id)node panel:(BOOL *)panel {
    _ownershipFailure = @"unverified-panel";
    BOOL needsSaveParent = NO, save = NO;
    for (int i = 0; i < 32 && node; ++i) {
        if ([node isEqual:_window]) {
            if (needsSaveParent) return NO;
            *panel |= save;
            return YES;
        }
        NSString *role = text(node, @"AXRole");
        BOOL dialog = [role isEqual:@"AXDialog"] ||
            ([role isEqual:@"AXWindow"] && [text(node, @"AXSubrole") isEqual:@"AXDialog"]);
        if ([role isEqual:@"AXWindow"] && !dialog) { _ownershipFailure = @"other-window"; return NO; }
        if ([role isEqual:@"AXSheet"] || dialog) {
            if ([role isEqual:@"AXSheet"] && [text(node, @"AXIdentifier") isEqual:@"save-panel"]) {
                save = YES;
                needsSaveParent = NO;
            } else needsSaveParent = YES;
        }
        node = attr(node, @"AXParent");
    }
    _ownershipFailure = node ? @"chain-too-deep" : readFailed ? @"read-error" : @"missing-parent";
    if (!node) readFailed = YES;
    return NO;
}

static BOOL mayBeEditor(id node) {
    if (!node) return NO;
    readFailed = NO;
    NSString *ni = text(node, @"AXIdentifier");
    BOOL idFailed = readFailed;
    if ([ni isEqual:@"XLIncellEditor"]) return YES;
    // A readable non-empty identifier other than XLIncellEditor proves this is not the in-cell editor.
    if (!idFailed && ni.length) return NO;
    readFailed = NO;
    NSString *nr = text(node, @"AXRole");
    return [nr isEqual:@"AXTextArea"];
}

- (BOOL)typing {
    readFailed = NO;
    id focus = attr(_app, @"AXFocusedUIElement");
    return !focus || mayBeEditor(focus) || readFailed;
}

- (BOOL)isNameBox:(id)node event:(NSString *)event {
    if (!node || !_box) return NO;
    if ([node isEqual:_box]) return YES;
    readFailed = NO;
    id parent = attr(node, @"AXParent");
    if (!readFailed) return [parent isEqual:_box];
    if (![event isEqual:@"AXValueChanged"]) return NO;
    readFailed = NO;
    NSString *role = text(node, @"AXRole");
    if (readFailed || ![role isEqual:@"AXTextField"]) return NO;
    readFailed = NO;
    NSString *subrole = text(node, @"AXSubrole");
    if (!readFailed && [subrole isEqual:@"AXSearchField"]) return NO;
    readFailed = NO;
    NSString *identifier = text(node, @"AXIdentifier");
    return readFailed || !identifier.length;
}

- (void)unreadableGrid:(NSString *)event {
    _returnedToCell = NO;
    _address = nil;
    if (!_sheet && !_initialLayout) {
        // The starting grid or its description was unavailable.
        _initialLayout = @"";
    } else if (!_unresolvedLayout) {
        _unresolvedLayout = @"";
        _switchEvent = event;
    }
}

- (void)doubtEntry:(NSString *)event {
    if (_edit && (_moved || _returnUntil)) [self noteGap:@"value-in-doubt" event:event role:@"-"];
    _edit = nil; _doubt = YES; _returnUntil = 0;
}

- (void)unreadable:(id)node event:(NSString *)event {
    if ([text(node, @"AXRole") isEqual:@"AXLayoutArea"]) [self unreadableGrid:event];
    if (_edit || mayBeEditor(node) || ([self isNameBox:node event:event] && _doubt)) {
        [self doubtEntry:event];
    }
    _tab = nil;
    if (!_retryUntil) _retryUntil = now() + maxReadGap;
    if (now() >= _retryUntil) [self end:@"interrupted"];
}

- (void)pause {
    [self detach];
    [self resetInput];
    _state = @"paused"; _reason = @"sensitive-input";
    [self display];
}

- (void)notify:(id)node event:(NSString *)event { if (_observer) [self handle:node event:event]; }

- (BOOL)documentChanged:(NSString *)file event:(NSString *)event role:(NSString *)role {
    if ([_file isEqual:file]) return NO;
    if (!file || _saveUntil < now()) { [self end:@"changed-file"]; return YES; }
    if (_edit || _doubt) [self noteGap:_doubt ? @"value-in-doubt" : @"unfinished-entry" event:event role:role];
    [self resetInputKeepingSheet:YES];
    _file = file;
    _settleVerified = NO;
    _settleUntil = now() + copySettleLimit;
    [_steps addObject:@{@"kind":@"copy", @"fileName":basenameOf(file)}];
    [self display];
    return YES;
}

- (void)handle:(id)node event:(NSString *)event {
    readFailed = NO;
    id focus = attr(_app, @"AXFocusedUIElement");
    BOOL focusMissing = !focus || readFailed;
    readFailed = NO;
    BOOL nodeSecure = secure(node);
    BOOL nodeUnreadable = readFailed;
    readFailed = NO;
    BOOL focusSecure = secure(focus);
    BOOL focusUnreadable = !focusMissing && readFailed;
    if (nodeSecure || focusSecure) { [self pause]; return; }
    if ([event isEqual:@"AXUIElementDestroyed"] && [node isEqual:_window]) { [self end:@"closed"]; return; }
    if (now() >= _deadline) { [self end:@"time-limit"]; return; }
    if (now() - _lastRead >= _silence) { [self end:@"host-lost"]; return; }
    BOOL panel = NO;
    readFailed = NO;
    id front = attr(_app, @"AXFocusedWindow");
    if (![self frontmost]) { [self end:@"left-app"]; return; }
    BOOL settling = _settleUntil && now() < _settleUntil;
    BOOL owned = front && [self owns:front panel:&panel] && !readFailed;
    if (_settleUntil && !owned) {
        // After a verified return, a transient AX failure gets the usual bounded retry.
        if (!readFailed) _settleVerified = NO;
        BOOL retry = !settling && _settleVerified;
        NSString *url = text(front, @"AXDocument");
        if ((settling || retry) && (!url.length || [url isEqual:_file])) {
            if (retry) _settleUntil = 0;
            // Ignore a known grid returning from Save. Keep uncertainty for other grids and edits.
            if (retry || _edit || mayBeEditor(node) || [text(node, @"AXRole") isEqual:@"AXLayoutArea"])
                [self unreadable:(!nodeUnreadable && [self focusedOnSheet:node]) ? nil : node event:event];
            return;
        }
        [self trace:@"front" reason:url.length ? @"other-window" : @"unidentified" event:event role:text(front, @"AXRole")];
        [self end:@"left-window"];
        return;
    }
    _settleVerified = settling && owned;
    if (!settling) _settleUntil = 0;
    if (!front || readFailed) {
        if ([self windowClosed]) [self end:@"closed"];
        else [self unreadable:node event:event];
        return;
    }
    readFailed = NO;
    if (!owned) {
        if ([self windowClosed]) { [self end:@"closed"]; return; }
        [self trace:@"front" reason:_ownershipFailure event:event role:text(front, @"AXRole")];
        [self end:@"left-window"];
        return;
    }
    if (focusMissing) { [self unreadable:node event:event]; return; }
    if (nodeUnreadable || focusUnreadable) {
        readFailed = NO;
        NSString *file = document(_window);
        if (readFailed) { [self unreadable:node event:event]; return; }
        _retryUntil = 0;
        if ([self documentChanged:file event:event role:@"-"]) return;
        if ([text(node, @"AXRole") isEqual:@"AXLayoutArea"]) [self unreadableGrid:event];
        BOOL pending = _edit || _doubt;
        if (mayBeEditor(node) || (pending && ((focusUnreadable && !_returnUntil) || [self isNameBox:node event:event])))
            [self doubtEntry:event];
        return;
    }
    readFailed = NO;
    NSString *role = text(node, @"AXRole");
    BOOL relevant = [role isEqual:@"AXTextField"] || [role isEqual:@"AXTextArea"] ||
        [role isEqual:@"AXButton"] || [role isEqual:@"AXLayoutArea"] || [role isEqual:@"AXSheet"] ||
        [role isEqual:@"AXDialog"] || [role isEqual:@"AXWindow"];
    if (relevant && ![self owns:node panel:&panel]) {
        [self trace:@"control" reason:_ownershipFailure event:event role:role];
        if ([role isEqual:@"AXSheet"] || [role isEqual:@"AXDialog"] || [role isEqual:@"AXWindow"]) {
            if (readFailed) [self unreadable:node event:event];
            else if (!settling) [self end:@"left-window"];
        } else if ([role isEqual:@"AXLayoutArea"]) [self unreadableGrid:event];
        else if (mayBeEditor(node) || [self isNameBox:node event:event]) {
            [self doubtEntry:event];
            _address = nil;
        }
        return;
    }
    readFailed = NO;
    NSString *file = document(_window);
    if (readFailed) { [self unreadable:node event:event]; return; }
    _retryUntil = 0;
    if (panel) {
        [self finishEntry:event role:role switched:NO];
        _saveUntil = now() + saveCompletionLimit;
    }
    if ([self documentChanged:file event:event role:role]) return;
    if (!panel && [event isEqual:@"check"] && _sheet && [text(focus, @"AXRole") isEqual:@"AXLayoutArea"]) {
        BOOL inPanel = NO;
        NSString *layout = text(focus, @"AXDescription");
        if (layout.length && !tabMatches(_sheet, layout) && [self owns:focus panel:&inPanel] && !inPanel && !readFailed) {
            if (!_unresolvedLayout) { _unresolvedLayout = layout; _switchEvent = event; }
            [self finishEntry:event role:@"AXLayoutArea" switched:NO];
            _address = nil;
        }
    }
    if (!panel && !_edit && !_doubt && [event isEqual:@"check"]) [self clearEntry];
    if (!panel && _edit && !_returnUntil && [event isEqual:@"check"] && [self focusedOnSheet:focus]) {
        if (_moved) [self settleEdit:event role:role];
        else if ([self atEditAddress]) { _returnedToCell = YES; _returnUntil = now() + 0.5; [self outcome]; }
    }
    BOOL expired = _returnUntil && now() > _returnUntil;
    if (expired && ![role isEqual:@"AXLayoutArea"] &&
        !([role isEqual:@"AXTextField"] && [event isEqual:@"AXValueChanged"])) [self settleReturn:event role:role];
    if (panel || !relevant) return;

    readFailed = NO;
    NSString *identifier = [role isEqual:@"AXLayoutArea"] ? nil : text(node, @"AXIdentifier");
    if (readFailed) {
        if ([role isEqual:@"AXTextArea"]) [self doubtEntry:event];
        else if ([self isNameBox:node event:event] && (_edit || _doubt)) [self doubtEntry:event];
        return;
    }
    if ([role isEqual:@"AXButton"] && [event isEqual:@"AXFocusedUIElementChanged"]) {
        [self finishEntry:event role:role switched:NO];
        _tab = identifier;
        _address = nil;
    } else if ([role isEqual:@"AXLayoutArea"]) {
        readFailed = NO;
        NSString *layout = text(node, @"AXDescription");
        if (readFailed || !layout.length) { [self unreadableGrid:event]; return; }
        if (_initialLayout && !_initialLayout.length) {
            // Without the first description, a retry and a shortcut to a
            // different sheet look identical. Do not invent a sheet step.
            [self noteGap:@"unknown-sheet" event:event role:role];
            _initialLayout = nil;
        }
        NSArray *current = (!_sheet || _tab || !_address || !tabMatches(_sheet, layout))
            ? selection(_window, layout) : nil;
        NSString *sheet = tabMatches(_tab, layout) ? _tab :
            tabMatches(_sheet, layout) ? _sheet : current.firstObject;
        // An unidentified first grid is a baseline, not a step. Compare the
        // verified destination against it without extracting a name from text.
        BOOL changed = _sheet ? ![sheet isEqual:_sheet] :
            _initialLayout && ![_initialLayout isEqual:layout] && !tabMatches(sheet, _initialLayout);
        if (_unresolvedLayout.length && ![_unresolvedLayout isEqual:layout] && !tabMatches(sheet, _unresolvedLayout)) {
            [self dropUnresolvedSwitch];
        }
        if (sheet) _initialLayout = _unresolvedLayout = _switchEvent = nil;
        else if (changed) { _unresolvedLayout = layout; _switchEvent = event; }
        else if (!_initialLayout) _initialLayout = layout;
        if (!sheet || changed) {
            [self finishEntry:event role:role switched:sheet != nil];
            _address = nil;
            if (sheet) {
                [_steps addObject:@{@"kind":@"sheet", @"sheet":sheet}];
                [self display];
            }
        } else if (_edit && _moved) {
            [self settleEdit:event role:role];
        } else if (expired) {
            [self settleReturn:event role:role];
        } else if (_edit || _doubt) {
            _gridSeen = YES;
            if (!_returnUntil) { _returnUntil = now() + 0.5; _returnedToCell = NO; }
            if (_edit && [event isEqual:@"AXFocusedUIElementChanged"] && [node isEqual:focus]) {
                if ((_returnedToCell = [self atEditAddress])) [self outcome];
            }
        }
        if (sheet) { _sheet = sheet; _grid = node; }
        if (!_address && current.count == 3 && [sheet isEqual:current[0]]) { _box = current[1]; _address = current[2]; }
        if (!_edit && !_doubt) [self clearEntry];
        _tab = nil;
    } else if ([role isEqual:@"AXTextField"] && !identifier.length && [event isEqual:@"AXValueChanged"]) {
        readFailed = NO;
        NSString *address = text(node, @"AXValue");
        if (readFailed) {
            if ((_edit || _doubt) && [self isNameBox:node event:event]) [self doubtEntry:event];
            return;
        }
        if (!isAddress(address)) {
            _address = nil;
            if (_edit || _doubt) [self dropEntry:_doubt ? @"value-in-doubt" : @"unknown-address" event:event role:role];
            return;
        }
        // Grid read failures invalidate the current selection, not the edited cell.
        // A move inside or after the wait only ends the edit. settleEdit re-reads
        // the edited cell, so a move after Esc finds it unchanged and adds no step.
        BOOL original = [address isEqual:(_edit ? _edit[@"address"] : _address)];
        if (original && _edit && _liveMoved) {
            [self finishEntry:event role:role switched:NO];
        } else if (_doubt || (_edit && original && !_moved)) {
            // Returning to the edited cell ends the entry only once the grid has focus.
            if (!original || _returnUntil || [self focusedOnSheet:focus]) [self settleEdit:event role:role];
        } else if (_edit) {
            readFailed = NO;
            BOOL sameBox = [node isEqual:_box] || [attr(node, @"AXParent") isEqual:_box] ||
                ([text(_box, @"AXRole") isEqual:@"AXComboBox"] && !secure(_box) && !readFailed &&
                 [address isEqual:text(_box, @"AXValue")] && !readFailed);
            if (!sameBox) [self dropEntry:@"unknown-address" event:event role:role];
            else {
                _box = node; _moved = YES;
                if (_returnUntil || [self focusedOnSheet:focus]) [self settleEdit:event role:role];
            }
        }
        _box = node;
        _address = address;
        if (!_edit && !_doubt) [self clearEntry];
    } else if ([role isEqual:@"AXTextArea"] && [identifier isEqual:@"XLIncellEditor"]) {
        // Typing somewhere else proves that a moved edit had ended.
        if (_edit && _moved) [self settleEdit:event role:role];
        else if (_edit && _returnUntil) [self finishEntry:event role:role switched:NO];
        _moved = _liveMoved = _gridSeen = NO;
        _after = nil;
        _saveUntil = 0;
        readFailed = NO;
        BOOL boxUnsafe = !_box || secure(_box) || readFailed;
        NSString *boxVal = boxUnsafe ? @"" : text(_box, @"AXValue");
        if (_unresolvedLayout || !_sheet.length || !_address || boxUnsafe || readFailed || ![_address isEqual:boxVal]) {
            [self dropEntry:@"unknown-address" event:event role:role];
            return;
        }
        _returnUntil = 0;
        readFailed = NO;
        NSString *value = text(node, @"AXValue");
        if (readFailed) { [self doubtEntry:event]; return; }
        // A baseline the cell no longer holds as typing starts proves nothing.
        if (!_edit && ![cellValue(_grid, _address, NO) isEqual:_before]) _before = nil;
        _doubt = NO;
        _edit = value.length ? @{@"kind":@"cell", @"address":_address, @"sheet":_sheet, @"value":value} : nil;
    }
}

- (void)activated:(NSDictionary *)change {
    if ([_recording isEqual:change[@"recordingId"]] && [self active] &&
        ![_excel isEqual:change[@"app"]]) [self end:_excel.terminated ? @"closed" : @"left-app"];
}

- (void)beginObservation {
    readFailed = NO;
    id focus = attr(_app, @"AXFocusedUIElement");
    if (secure(focus)) { [self pause]; return; }
    _starting = YES;
    _state = @"recording";
    _reason = nil;
    id front = attr(_app, @"AXFocusedWindow");
    if (!focus || !front || readFailed) { [self unreadable:nil event:nil]; return; }
    if (![front isEqual:_window] || ![self frontmost]) {
        [self trace:@"start" reason:[self frontmost] ? @"other-window" : @"other-app" event:@"initial" role:text(front, @"AXRole")];
        [self end:@"left-window"]; return;
    }
    NSString *file = document(_window);
    if (readFailed) { [self unreadable:nil event:nil]; return; }
    if (![_file isEqual:file]) { [self end:@"changed-file"]; return; }
    _starting = NO;
    _retryUntil = 0;
    if (![self attach]) { [self end:@"interrupted"]; return; }
    [self display];
    id grid = [text(focus, @"AXRole") isEqual:@"AXLayoutArea"] ? focus : gridIn(_window);
    if (grid) [self notify:grid event:@"initial"];
    if ([_state isEqual:@"recording"] && !_sheet && !_initialLayout) [self unreadableGrid:@"initial"];
}

- (NSDictionary *)run:(NSDictionary *)args {
    NSString *op = args[@"op"], *key = args[@"recordingId"];
    if (![op isEqual:@"read"]) NSLog(@"excel-demo /v1/demo/%@", op);
    [self tick];
    if ([op isEqual:@"list"]) {
        if ([self active]) return @{@"error":@"DEMO_BUSY"};
        return AXIsProcessTrusted() ? @{@"windows":[self list]} : @{@"error":@"DEMO_PERMISSION"};
    }
    if ([op isEqual:@"start"]) {
        if ([self active]) return @{@"error":@"DEMO_BUSY"};
        if (!AXIsProcessTrusted()) return @{@"error":@"DEMO_PERMISSION"};
        NSArray *binding = _windows[args[@"windowId"]];
        if (!binding || ![binding[3] isEqual:document(binding[2])]) return @{@"error":@"DEMO_WINDOW"};
        _excel = binding[0]; _app = binding[1]; _window = binding[2]; _file = binding[3];
        _windows = nil;
        _zh = [args[@"zh"] boolValue];
        _recording = key;
        _readLogged = NO;
        _steps = [NSMutableArray array];
        _gaps = [NSMutableArray array];
        _lastRead = now();
        _deadline = _lastRead + [args[@"timing"][@"limitMs"] doubleValue]/1000;
        _silence = [args[@"timing"][@"hostSilenceMs"] doubleValue]/1000;
        AXUIElementSetAttributeValue((__bridge AXUIElementRef)_window, kAXMainAttribute, kCFBooleanTrue);
        AXUIElementPerformAction((__bridge AXUIElementRef)_window, kAXRaiseAction);
        [_excel activateWithOptions:0];
        for (int i = 0; i < 25; i++) {
            if ([self frontmost] && [attr(_app, @"AXFocusedWindow") isEqual:_window]) break;
            [NSThread sleepForTimeInterval:0.04];
        }
        _activation = [NSWorkspace.sharedWorkspace.notificationCenter
            addObserverForName:NSWorkspaceDidActivateApplicationNotification object:nil queue:nil
            usingBlock:^(NSNotification *notification) {
                NSRunningApplication *app = notification.userInfo[NSWorkspaceApplicationKey];
                if (app) [self performSelector:@selector(activated:) onThread:worker
                            withObject:@{@"recordingId":key, @"app":app} waitUntilDone:NO];
            }];
        [self beginObservation];
    } else {
        if (![_recording isEqual:key]) return @{@"error":@"DEMO_EXPIRED"};
        if ([op isEqual:@"read"]) {
            if (!_readLogged) NSLog(@"excel-demo /v1/demo/read");
            _readLogged = YES;
            _lastRead = now();
        }
        if ([op isEqual:@"resume"] && [_state isEqual:@"paused"]) [self beginObservation];
        if ([op isEqual:@"expire"] && [self active]) [self end:@"time-limit"];
        if ([op isEqual:@"stop"] && [self active]) [self end:@"done"];
        if ([op isEqual:@"discard"] && ![_reason isEqual:@"discarded"]) {
            if ([self active]) [self end:@"discarded"];
            else { [_steps removeAllObjects]; [_gaps removeAllObjects]; _reason = @"discarded"; }
        }
    }
    return @{@"state":_state, @"reason":_reason ?: @"", @"steps":[_steps copy],
             @"gaps":[_gaps copy] ?: @[], @"recordingId":key};
}

- (void)command:(NSDictionary *)args { answer(args, [self run:args]); }
@end

#import "demo_replay.m"

@interface NeoExcelReplay (Queue)
- (void)work;
- (void)command:(NSDictionary *)args;
@end
@implementation NeoExcelReplay (Queue)
- (void)command:(NSDictionary *)args { answer(args, [self run:args]); }
- (void)work { serve(0.5, ^{ [self tick]; }); }
@end

char *neo_demo_request(const char *input) {
    @autoreleasepool {
        static NeoExcelDemo *demo;
        static NeoExcelReplay *replay;
        static NSThread *replayWorker;
        static dispatch_once_t once;
        dispatch_once(&once, ^{
            replies = [NSMutableDictionary dictionary];
            demo = [NeoExcelDemo new];
            worker = [[NSThread alloc] initWithTarget:demo selector:@selector(work) object:nil];
            [worker start];
            replay = [NeoExcelReplay new];
            replayWorker = [[NSThread alloc] initWithTarget:replay selector:@selector(work) object:nil];
            [replayWorker start];
        });
        NSData *data = [NSData dataWithBytes:input length:strlen(input)];
        NSMutableDictionary *args = [NSJSONSerialization JSONObjectWithData:data options:NSJSONReadingMutableContainers error:nil];
        NSDictionary *reply;
        if ([args[@"op"] isEqual:@"result"]) {
            NSString *ticket = args[@"ticket"];
            @synchronized(replies) {
                reply = replies[ticket] ?: @{@"error":@"DEMO_EXPIRED"};
                if (!reply[@"waiting"]) [replies removeObjectForKey:ticket];
            }
        } else {
            NSString *ticket = NSUUID.UUID.UUIDString;
            @synchronized(replies) {
                if (replies.count >= 32) return strdup("{\"error\":\"DEMO_BUSY\"}");
                replies[ticket] = @{@"waiting":@YES};
            }
            args[@"ticket"] = ticket;
            BOOL replayed = neoDemoIsReplay(args[@"op"]);
            [(replayed ? replay : demo) performSelector:@selector(command:)
                onThread:(replayed ? replayWorker : worker) withObject:args waitUntilDone:NO];
            reply = @{@"ticket":ticket};
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
        return json ? strndup(json.bytes, json.length) : NULL;
    }
}
