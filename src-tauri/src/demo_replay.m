// Linked into Neo through demo_window.m. Replay reaches Excel only through
// neoDemoExcel: one constant script that takes its arguments as values, so no
// sheet name, cell text or path can become script source. Nothing is sent
// before Automation access is granted, and the copy is identified again before
// every action. There is no operation for any other Excel command.
#import <Cocoa/Cocoa.h>
#import <sys/stat.h>
#import <unistd.h>
#import <ApplicationServices/ApplicationServices.h>

// Shell waits in seconds. Each stays under its host budget in DESKTOP_REPLAY
// (src/shared/constants/timeouts.ts): a slow Excel answers late and never gets
// a second request. demo_window.rs compares the two files.
static const double launchLimit = 60;
static const double openLimit = 60;
static const double stepLimit = 8;
static const double settleLimit = 10;
// No request for this long means the host is gone: close the copy.
static const double idleLimit = 420;
// Longest cell text a request may carry. DESKTOP_CELL_TEXT_MAX in desktopDemo.ts.
static const NSUInteger cellTextMax = 1024;

// Test seams: the one call that reaches Excel and the wait. Production uses
// what follows; the harness records instead of sending.
#ifndef NEO_DEMO_EXCEL
#define NEO_DEMO_EXCEL(a) neoDemoExcel(a)
#endif
#ifndef NEO_DEMO_SLEEP
#define NEO_DEMO_SLEEP(s) [NSThread sleepForTimeInterval:(s)]
#endif

// The only script. Its arguments arrive as a list and are only ever read.
// Open exactly once. Accept the full name returned in POSIX or HFS form.
static NSString *const replaySource = @"on perform(input)\n\
set op to item 1 of input as text\n\
set bookName to item 2 of input as text\n\
set bookPath to item 3 of input as text\n\
set sheetName to item 4 of input as text\n\
set cellAddress to item 5 of input as text\n\
set entry to item 6 of input as text\n\
set openWait to (item 7 of input) as integer\n\
set stepWait to (item 8 of input) as integer\n\
set hfsPath to \"\"\n\
try\n\
set hfsPath to (POSIX file bookPath) as text\n\
end try\n\
set expected to {bookPath}\n\
if hfsPath is not \"\" then set end of expected to hfsPath\n\
tell application id \"com.microsoft.Excel\"\n\
if op is \"taken\" then\n\
if exists workbook bookName then return \"yes\"\n\
return \"no\"\n\
end if\n\
if op is \"open\" then\n\
if exists workbook bookName then error \"taken\" number 1002\n\
with timeout of openWait seconds\n\
open workbook workbook file name bookPath update links do not update links add to mru false\n\
end timeout\n\
end if\n\
if op is \"close\" then\n\
if not (exists workbook bookName) then return \"gone\"\n\
end if\n\
set target to workbook bookName\n\
set actual to \"\"\n\
try\n\
set actual to (full name of target) as text\n\
end try\n\
if actual is \"\" or expected does not contain actual then error \"copy\" number 1001\n\
if op is \"open\" then return \"done\"\n\
with timeout of stepWait seconds\n\
if op is \"state\" then\n\
if saved of target then return \"clean\"\n\
return \"dirty\"\n\
else if op is \"cell\" then\n\
set value of range cellAddress of worksheet sheetName of target to entry\n\
else if op is \"sheet\" then\n\
activate object (worksheet sheetName of target)\n\
else if op is \"save\" then\n\
save target\n\
else if op is \"close\" then\n\
close target saving no\n\
end if\n\
end timeout\n\
return \"done\"\n\
end tell\n\
end perform\n";

static _Thread_local BOOL replayReadFailed;

// The harness advances this clock instead of sleeping.
static double replayNow(void) { return clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1e9; }

static id replayAttr(id element, NSString *key) {
    if (!element) return nil;
    CFTypeRef result = NULL;
    AXError error = AXUIElementCopyAttributeValue((__bridge AXUIElementRef)element, (__bridge CFStringRef)key, &result);
    if (error != kAXErrorSuccess && error != kAXErrorAttributeUnsupported && error != kAXErrorNoValue) replayReadFailed = YES;
    return CFBridgingRelease(result);
}

static NSString *replayText(id element, NSString *key) {
    id value = replayAttr(element, key);
    return [value isKindOfClass:NSString.class] ? value : @"";
}

// Both sides of a path comparison go through here: /var and /tmp are links.
static NSString *replayPath(NSString *path) {
    return path.stringByResolvingSymlinksInPath.stringByStandardizingPath;
}

static BOOL replayIsAddress(NSString *s) {
    if (!s.length || [s rangeOfString:@"^[A-Z]{1,3}[1-9][0-9]{0,6}$" options:NSRegularExpressionSearch].length != s.length) return NO;
    NSUInteger i = 0, column = 0;
    while ([s characterAtIndex:i] >= 'A') column = column * 26 + [s characterAtIndex:i++] - 'A' + 1;
    return column <= 16384 && [s substringFromIndex:i].integerValue <= 1048576;
}

// Text Excel keeps as typed. = + @ and a - that is not a number would run as a formula.
static BOOL replayIsLiteral(NSString *s) {
    if (!s.length || s.length > cellTextMax) return NO;
    unichar first = [s characterAtIndex:0];
    if (first == '=' || first == '+' || first == '@') return NO;
    if ([s rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return NO;
    if (first != '-') return YES;
    static NSCharacterSet *notNumber;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ notNumber = [[NSCharacterSet characterSetWithCharactersInString:@"0123456789."] invertedSet]; });
    return [s rangeOfCharacterFromSet:notNumber options:0 range:NSMakeRange(1, s.length - 1)].location == NSNotFound;
}

static BOOL replayIsSheet(NSString *s) {
    if (![s isKindOfClass:NSString.class] || !s.length || s.length > 31) return NO;
    return [s rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"/\\:*?[]"]].location == NSNotFound;
}

// The closed set. Rust admits the same three; this is the second gate.
static BOOL replayStep(id step) {
    if (![step isKindOfClass:NSDictionary.class]) return NO;
    NSString *kind = step[@"kind"];
    if (![kind isKindOfClass:NSString.class]) return NO;
    if ([kind isEqual:@"copy"]) return [step count] == 1;
    if ([kind isEqual:@"sheet"]) return [step count] == 2 && replayIsSheet(step[@"sheet"]);
    if ([kind isEqual:@"cell"]) {
        return [step count] == 4 && replayIsSheet(step[@"sheet"]) &&
            [step[@"address"] isKindOfClass:NSString.class] && replayIsAddress(step[@"address"]) &&
            [step[@"value"] isKindOfClass:NSString.class] && replayIsLiteral(step[@"value"]);
    }
    return NO;
}

static BOOL replayIsUuid(id value) {
    if (![value isKindOfClass:NSString.class] || [value length] != 36) return NO;
    return [[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdefABCDEF-"] isSupersetOfSet:
        [NSCharacterSet characterSetWithCharactersInString:value]];
}

static BOOL replayIsOutputName(id value) {
    if (![value isKindOfClass:NSString.class]) return NO;
    NSString *name = value;
    if (!name.length || name.length > 180 || [name hasPrefix:@"."]) return NO;
    if ([name rangeOfCharacterFromSet:NSCharacterSet.controlCharacterSet].location != NSNotFound) return NO;
    if ([name containsString:@"/"] || [name containsString:@"\\"]) return NO;
    return [name.pathExtension.lowercaseString isEqual:@"xlsx"] && name.stringByDeletingPathExtension.length > 0;
}

// Rust checks the data root. Reject aliases and non-private folders here
// on the worker, including substitutions between check and apply.
static BOOL replayIsCopy(NSString *path, NSString *run) {
    if (![path isKindOfClass:NSString.class] || !path.isAbsolutePath || path.length > 1024) return NO;
    if (![path.lastPathComponent isEqual:[NSString stringWithFormat:@"neo-%@.xlsx", run]]) return NO;
    NSString *dir = path.stringByDeletingLastPathComponent;
    if ([dir.lastPathComponent rangeOfString:@"^excel-replay-[a-zA-Z0-9]{6}$"
        options:NSRegularExpressionSearch].location == NSNotFound) return NO;
    struct stat folder, file;
    return lstat(dir.fileSystemRepresentation, &folder) == 0 && S_ISDIR(folder.st_mode)
        && folder.st_uid == geteuid() && !(folder.st_mode & 0077)
        && lstat(path.fileSystemRepresentation, &file) == 0 && S_ISREG(file.st_mode)
        && file.st_uid == geteuid() && file.st_nlink == 1;
}

static NSAppleScript *replayScript;

// Compiles the constant script. nil once it is ready to answer.
static NSDictionary *neoDemoCompile(void) {
    if (replayScript) return nil;
    NSDictionary *failure = nil;
    NSAppleScript *script = [[NSAppleScript alloc] initWithSource:replaySource];
    if (![script compileAndReturnError:&failure]) {
        NSLog(@"excel-replay script_not_compiled %@", failure[@"NSAppleScriptErrorMessage"] ?: @"");
        return @{@"error": @"DEMO_UNAVAILABLE"};
    }
    replayScript = script;
    return nil;
}

// The one call that reaches Excel. The list is op, name, path, sheet, address,
// text and the two waits in seconds. The reply is @{ok, dirty} or @{taken}, or
// @{error: a DEMO_ code the host translates}.
static NSDictionary *neoDemoExcel(NSArray<NSString *> *input) {
    NSDictionary *failure = neoDemoCompile();
    if (failure) return failure;
    NSAppleEventDescriptor *event = [NSAppleEventDescriptor appleEventWithEventClass:'ascr' eventID:'psbr'
        targetDescriptor:nil returnID:kAutoGenerateReturnID transactionID:kAnyTransactionID];
    [event setParamDescriptor:[NSAppleEventDescriptor descriptorWithString:@"perform"] forKeyword:'snam'];
    NSAppleEventDescriptor *arguments = [NSAppleEventDescriptor listDescriptor];
    for (NSString *value in input) [arguments insertDescriptor:[NSAppleEventDescriptor descriptorWithString:value] atIndex:0];
    NSAppleEventDescriptor *parameters = [NSAppleEventDescriptor listDescriptor];
    [parameters insertDescriptor:arguments atIndex:1];
    [event setParamDescriptor:parameters forKeyword:keyDirectObject];
    failure = nil;
    NSAppleEventDescriptor *reply = [replayScript executeAppleEvent:event error:&failure];
    if (!reply) {
        // The number is all the host needs. The message can name a file or a sheet.
        NSInteger number = [failure[@"NSAppleScriptErrorNumber"] integerValue];
        NSLog(@"excel-replay no_reply op=%@ number=%ld", input.firstObject, (long)number);
        if (number == 1002) return @{@"error": @"DEMO_NAME_TAKEN"};
        if (number == 1001) return @{@"error": @"DEMO_UNIDENTIFIED"};
        if (number == -1743) return @{@"error": @"DEMO_PERMISSION"};
        if (number == -1712) return @{@"error": @"DEMO_LOST"};
        if (number == -600) return @{@"error": @"DEMO_WINDOW"};
        return @{@"error": @"DEMO_FAILED"};
    }
    NSString *status = reply.stringValue;
    NSLog(@"excel-replay op=%@ status=%@", input.firstObject, status ?: @"-");
    if ([status isEqual:@"yes"]) return @{@"taken": @YES};
    if ([status isEqual:@"dirty"]) return @{@"ok": @YES, @"dirty": @YES};
    if ([status isEqual:@"no"] || [status isEqual:@"gone"] || [status isEqual:@"done"] || [status isEqual:@"clean"]) {
        return @{@"ok": @YES};
    }
    return @{@"error": @"DEMO_FAILED"};
}

@interface NeoExcelReplay : NSObject
- (NSDictionary *)run:(NSDictionary *)args;
- (void)tick;
@end

@implementation NeoExcelReplay {
    NSDictionary *_binding;
    id _window;
    BOOL _closing;
    double _lastUsed;
}

// Environment. Tests replace each of these with a fixture answer.
- (NSRunningApplication *)excel {
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications)
        if ([app.bundleIdentifier isEqual:@"com.microsoft.Excel"]) return app;
    return nil;
}

// Only the initial open may transfer focus from Neo. A subsequent change
// belongs to the user, and is never undone by check or apply.
- (void)activateExcel {
    [[self excel] activateWithOptions:0];
}

- (BOOL)frontmost:(NSRunningApplication *)app {
    return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == app.processIdentifier;
}

- (id)axApp:(NSRunningApplication *)app {
    AXUIElementRef ax = AXUIElementCreateApplication(app.processIdentifier);
    AXUIElementSetMessagingTimeout(ax, 0.25);
    return CFBridgingRelease(ax);
}

// Starts Excel without a document. The first Apple Event would raise the system
// Automation dialog, which only the explicit grant route may show.
- (NSRunningApplication *)launch {
    NSURL *url = [NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@"com.microsoft.Excel"];
    if (!url) return nil;
    NSWorkspaceOpenConfiguration *configuration = [NSWorkspaceOpenConfiguration configuration];
    configuration.activates = NO;
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block NSRunningApplication *launched = nil;
    [NSWorkspace.sharedWorkspace openApplicationAtURL:url configuration:configuration
        completionHandler:^(NSRunningApplication *app, NSError *failure) {
            (void)failure;
            launched = app;
            dispatch_semaphore_signal(done);
        }];
    dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(launchLimit * NSEC_PER_SEC)));
    return launched ?: [self excel];
}

// 0 when Neo may already send Apple Events to Excel. Never asks the user.
- (int)automation {
    const char *bundle = "com.microsoft.Excel";
    AEDesc target = {typeNull, NULL};
    if (AECreateDesc(typeApplicationBundleID, bundle, (long)strlen(bundle), &target) != noErr) return -1;
    OSStatus code = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, false);
    AEDisposeDesc(&target);
    return code;
}

// Path defaults to the bound copy; only `open` names a path before there is one.
- (NSDictionary *)send:(NSString *)op sheet:(NSString *)sheet address:(NSString *)address text:(NSString *)text {
    return [self send:op path:_binding[@"path"] sheet:sheet address:address text:text];
}

- (NSDictionary *)send:(NSString *)op path:(NSString *)path sheet:(NSString *)sheet
    address:(NSString *)address text:(NSString *)text {
    NSArray<NSString *> *input = @[op, path.lastPathComponent, path, sheet ?: @"", address ?: @"", text ?: @"",
        [NSString stringWithFormat:@"%.0f", openLimit], [NSString stringWithFormat:@"%.0f", stepLimit]];
    return NEO_DEMO_EXCEL(input);
}

// nil once the copy is Excel's focused window with Excel in front, and Excel's
// workbook of that name is the file at the bound path. Otherwise the reason.
- (NSString *)identify:(BOOL *)dirty {
    if (!replayIsCopy(_binding[@"path"], _binding[@"runId"])) return @"DEMO_UNIDENTIFIED";
    NSRunningApplication *excel = [self excel];
    if (!excel || excel.terminated || ![self frontmost:excel]) return @"DEMO_WINDOW";
    replayReadFailed = NO;
    id app = [self axApp:excel];
    id focused = replayAttr(app, @"AXFocusedWindow");
    NSString *url = replayText(focused, @"AXDocument");
    if (replayReadFailed) return @"DEMO_UNAVAILABLE";
    if (!focused) return @"DEMO_WINDOW";
    if (!url.length) return _window && ![_window isEqual:focused] ? @"DEMO_WINDOW" : @"DEMO_UNIDENTIFIED";
    NSURL *file = [NSURL URLWithString:url];
    // The window shows a file Neo cannot place: neither the copy nor another .xlsx.
    if (!file.isFileURL || !file.path.isAbsolutePath || ![file.pathExtension.lowercaseString isEqual:@"xlsx"]) {
        return @"DEMO_UNIDENTIFIED";
    }
    if (![replayPath(file.path) isEqual:replayPath(_binding[@"path"])]) return @"DEMO_WINDOW";
    BOOL listed = NO;
    for (id window in replayAttr(app, @"AXWindows")) if ([window isEqual:focused]) listed = YES;
    if (replayReadFailed) return @"DEMO_UNAVAILABLE";
    if (!listed || (_window && ![_window isEqual:focused])) return @"DEMO_WINDOW";
    _window = focused;
    NSDictionary *reply = [self send:@"state" sheet:@"" address:@"" text:@""];
    if (reply[@"error"]) return reply[@"error"];
    if (dirty) *dirty = [reply[@"dirty"] boolValue];
    return nil;
}

// A window still coming to the front is worth waiting for. Nothing else is.
- (NSString *)settle {
    double deadline = replayNow() + settleLimit;
    do {
        NSString *problem = [self identify:NULL];
        if (!problem || ![problem isEqual:@"DEMO_WINDOW"]) return problem;
        NEO_DEMO_SLEEP(0.1);
    } while (replayNow() < deadline);
    return @"DEMO_WINDOW";
}

- (NSDictionary *)open:(NSString *)key path:(NSString *)path outputName:(id)outputName {
    if (_binding) return @{@"error": @"DEMO_BUSY"};
    if (!AXIsProcessTrusted()) return @{@"error": @"DEMO_PERMISSION"};
    if (!replayIsCopy(path, key)) return @{@"error": @"DEMO_FILE"};
    if (outputName && !replayIsOutputName(outputName)) return @{@"error": @"DEMO_FILE"};
    if (![self excel] && ![self launch]) return @{@"error": @"DEMO_WINDOW"};
    if ([self automation] != 0) return @{@"error": @"DEMO_PERMISSION"};
    NSString *name = path.lastPathComponent;
    NSDictionary *reply = [self send:@"taken" path:path sheet:@"" address:@"" text:@""];
    if (reply[@"error"]) return reply;
    if (reply[@"taken"]) return @{@"error": @"DEMO_NAME_TAKEN"};
    if (outputName && ![outputName isEqual:name]) {
        reply = [self send:@"taken" path:outputName sheet:@"" address:@"" text:@""];
        if (reply[@"error"]) return reply;
        if (reply[@"taken"]) return @{@"error": @"DEMO_NAME_TAKEN"};
    }
    // Bind before sending. Even a timed-out open can leave Excel holding
    // the file. Until settle succeeds, only cleanup may use this binding.
    _binding = @{@"runId": key, @"path": path, @"name": name};
    _lastUsed = replayNow();
    _closing = YES;
    reply = [self send:@"open" path:path sheet:@"" address:@"" text:@""];
    if ([reply[@"error"] isEqual:@"DEMO_NAME_TAKEN"]) {
        _binding = nil;
        return reply;
    }
    if ([reply[@"error"] isEqual:@"DEMO_LOST"]) return reply;
    if (!reply[@"error"]) [self activateExcel];
    NSString *problem = reply[@"error"] ?: [self settle];
    if (!problem) {
        _closing = NO;
        return @{@"ok": @YES};
    }
    if ([self close][@"error"]) return @{@"error": @"DEMO_COPY_OPEN"};
    return @{@"error": problem};
}

- (NSDictionary *)apply:(id)step {
    if (!replayStep(step)) return @{@"error": @"DEMO_REFUSED"};
    BOOL dirty = NO;
    // Identify again right before acting: the step goes to no other file.
    NSString *problem = [self identify:&dirty];
    if (problem) return @{@"error": problem};
    if (dirty) return @{@"error": @"DEMO_TOUCHED"};
    NSString *kind = step[@"kind"];
    // Excel's literal prefix prevents locale-dependent parsing of dates,
    // percentages, grouped numbers and identifiers with leading zeroes.
    NSString *entry = step[@"value"];
    if (entry && [entry rangeOfString:@"^-?(0|[1-9][0-9]*)([.][0-9]+)?$"
        options:NSRegularExpressionSearch].location == NSNotFound) entry = [@"'" stringByAppendingString:entry];
    NSDictionary *reply = [self send:[kind isEqual:@"copy"] ? @"save" : kind sheet:step[@"sheet"]
        address:step[@"address"] text:entry];
    if (reply[@"error"]) return reply;
    // A later step reads the file Neo saved, not what Excel still holds.
    if (![kind isEqual:@"copy"]) {
        reply = [self send:@"save" sheet:@"" address:@"" text:@""];
        if (reply[@"error"]) return reply;
    }
    // The host identifies again before the next step. This step is already saved.
    return @{@"ok": @YES};
}

- (BOOL)showsCopy {
    NSRunningApplication *excel = [self excel];
    if (!excel) return NO;
    replayReadFailed = NO;
    NSArray *windows = replayAttr([self axApp:excel], @"AXWindows");
    if (replayReadFailed || !windows) return YES;
    NSString *bound = replayPath(_binding[@"path"]);
    for (id window in windows) {
        NSString *url = replayText(window, @"AXDocument");
        if ([url hasPrefix:@"file://"] && [replayPath([NSURL URLWithString:url].path) isEqual:bound]) return YES;
    }
    return replayReadFailed;
}

// Closes the bound copy and nothing else, then forgets it. A copy the user
// already closed is not an error: nothing stays open either way.
- (NSDictionary *)close {
    if (!_binding) return @{@"ok": @YES};
    _closing = YES;
    _lastUsed = replayNow();
    NSDictionary *reply = [self send:@"close" sheet:@"" address:@"" text:@""];
    double deadline = replayNow() + settleLimit;
    while (!reply[@"error"] && [self showsCopy] && replayNow() < deadline) NEO_DEMO_SLEEP(0.1);
    if (!reply[@"error"] && [self showsCopy]) reply = @{@"error": @"DEMO_FAILED"};
    if (!reply[@"error"]) {
        _binding = nil;
        _window = nil;
    }
    return reply;
}

- (void)tick {
    if (!_binding || replayNow() - _lastUsed < idleLimit) return;
    if (_closing) {
        // Never resend an uncertain close. Allow a new run once the user
        // has closed the copy or quit Excel.
        if (![self showsCopy]) { _binding = nil; _window = nil; }
        _lastUsed = replayNow();
        return;
    }
    NSLog(@"excel-replay host_silent closing copy");
    [self close];
}

- (NSDictionary *)run:(NSDictionary *)args {
    NSString *op = args[@"op"], *key = args[@"runId"];
    if (!replayIsUuid(key)) return @{@"error": @"DEMO_EXPIRED"};
    NSLog(@"excel-replay /v1/demo/%@", op);
    [self tick];
    if ([op isEqual:@"open"]) return [self open:key path:args[@"path"] outputName:args[@"outputName"]];
    if (!_binding || ![_binding[@"runId"] isEqual:key]) return @{@"error": @"DEMO_EXPIRED"};
    _lastUsed = replayNow();
    if (_closing && ![op isEqual:@"close"]) return @{@"error": @"DEMO_COPY_OPEN"};
    if ([op isEqual:@"check"]) {
        BOOL dirty = NO;
        NSString *problem = [self identify:&dirty];
        return problem ? @{@"error": problem} : @{@"ok": @YES, @"dirty": @(dirty)};
    }
    if ([op isEqual:@"apply"]) return [self apply:args[@"step"]];
    if ([op isEqual:@"close"]) return [self close];
    return @{@"error": @"DEMO_EXPIRED"};
}
@end

// Replay operations take a second worker, so a slow Excel never holds a recording.
static BOOL neoDemoIsReplay(NSString *op) {
    return [op isEqual:@"open"] || [op isEqual:@"check"] || [op isEqual:@"apply"] || [op isEqual:@"close"];
}
