// Compile the production notification handler against fixture AX attributes.
// No running app, permissions, or UI. The observer, not the fixture, reduces edits.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>

static AXError fixtureAttr(AXUIElementRef node, CFStringRef name, CFTypeRef *value) {
    NSDictionary *attrs = (__bridge NSDictionary *)node;
    if ([attrs[@"failure"] isEqual:(__bridge NSString *)name]) return kAXErrorCannotComplete;
    *value = CFBridgingRetain(attrs[(__bridge NSString *)name]);
    return !*value && [attrs[@"AXRole"] isEqual:@"AXCell"] ? kAXErrorNoValue : kAXErrorSuccess;
}
// The workbook behind the AX tree. Typed text reaches its cell once the Name
// Box names another one, as after Return, unless a row says esc. A row can also
// set a cell, or make lookups fail until a later row clears cellFailure.
static NSMutableDictionary *cells, *box;
static NSString *cellFailure;
static AXError fixtureCell(AXUIElementRef grid, CFStringRef name, CFTypeRef place, CFTypeRef *value) {
    (void)grid;
    if ([cellFailure isEqual:(__bridge NSString *)name]) return kAXErrorParameterizedAttributeUnsupported;
    NSArray *at = (__bridge NSArray *)place;
    NSString *address = [NSString stringWithFormat:@"%c%d", 'A' + [at[0] intValue], [at[1] intValue] + 1];
    NSMutableDictionary *cell = [@{@"AXRole":@"AXCell", @"AXValue":cells[address] ?: @"80",
        @"AXSelected":@([address isEqual:box[@"AXValue"]]), @"failure":cellFailure ?: @""} mutableCopy];
    if (![cell[@"AXValue"] length]) [cell removeObjectForKey:@"AXValue"];
    *value = CFBridgingRetain(cell);
    return kAXErrorSuccess;
}
static double advance;
#define clock_gettime_nsec_np(x) ((uint64_t)((1 + advance) * 1e9))
#define AXUIElementCopyAttributeValue fixtureAttr
#define AXUIElementCopyParameterizedAttributeValue fixtureCell
#import "../../../../src-tauri/src/demo_window.m"

@interface Replay : NeoExcelDemo
@property (strong) NSMutableArray *lines;
@property BOOL detached, inactive, attached;
@property (copy) NSString *displayReason;
@end
@implementation Replay
- (void)diagnostic:(NSString *)line { [self.lines addObject:line]; }
- (void)display { self.displayReason = [self valueForKey:@"reason"]; }
- (BOOL)frontmost { return !self.inactive; }
- (BOOL)attach { self.attached = YES; return YES; }
- (void)detach { self.detached = YES; self.attached = NO; }
- (void)notify:(id)node event:(NSString *)event { if (self.attached) [self handle:node event:event]; }
@end

static NSMutableDictionary *attachParent(NSDictionary *raw, id parent) {
    NSMutableDictionary *copy = [raw mutableCopy];
    if (parent && !copy[@"AXParent"]) copy[@"AXParent"] = parent;
    if ([copy[@"AXChildren"] isKindOfClass:NSArray.class]) {
        NSMutableArray *children = [NSMutableArray array];
        for (NSDictionary *child in copy[@"AXChildren"]) {
            [children addObject:attachParent(child, copy)];
        }
        copy[@"AXChildren"] = children;
    }
    return copy;
}

int main(void) {
    @autoreleasepool {
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        NSArray *events = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
        Replay *demo = [Replay new];
        demo.lines = [NSMutableArray array];
        demo.attached = YES;
        NSString *file = @"file:///a/report.xlsx";
        NSMutableDictionary *window = [@{@"AXRole":@"AXWindow", @"AXDocument":file,
            @"AXChildren":@[@{@"AXRole":@"AXButton",@"AXIdentifier":@"销售明细"},
                            @{@"AXRole":@"AXButton",@"AXIdentifier":@"汇总"}]} mutableCopy];
        NSArray *tabs = window[@"AXChildren"];
        NSMutableDictionary *app = [@{@"AXFocusedWindow":window, @"AXWindows":@[window]} mutableCopy];
        [demo setValuesForKeysWithDictionary:@{@"window":window, @"file":file, @"app":app,
            @"steps":[NSMutableArray array], @"gaps":[NSMutableArray array],
            @"state":@"recording", @"lastRead":@(now()), @"silence":@15, @"deadline":@(now()+600),
            @"recording":events.firstObject[@"recordingId"] ?: @"fixture"}];
        box = [NSMutableDictionary dictionary];
        // One grid element whose description follows the active sheet.
        NSMutableDictionary *area = [NSMutableDictionary dictionary];
        cells = [NSMutableDictionary dictionary];
        NSString *typed = nil, *edited = nil;
        NSDictionary *reply = nil;
        for (NSDictionary *row in events) {
            // A bridge request can arrive after the strip already ended the run.
            if (row[@"op"]) {
                if (row[@"remainingMs"]) [demo setValue:@(now()+[row[@"remainingMs"] doubleValue]/1000) forKey:@"deadline"];
                reply = [demo run:row];
                continue;
            }
            if (demo.detached) break;
            if ([row[@"silence"] boolValue]) {
                [demo setValue:@(now()-16) forKey:@"lastRead"];
                [demo tick];
                break;
            }
            if ([row[@"elapsed"] boolValue]) {
                [demo setValue:@(now()-1) forKey:@"deadline"];
                [demo tick];
                break;
            }
            advance += [row[@"wait"] doubleValue];
            if (row[@"liveBox"]) box[@"AXValue"] = row[@"liveBox"];
            if (row[@"boxFailure"]) box[@"failure"] = row[@"boxFailure"];
            app[@"failure"] = row[@"appFailure"];
            window[@"failure"] = row[@"fileFailure"];
            if ([row[@"resume"] boolValue]) [demo resetInput];
            if (row[@"selection"] || row[@"grid"] || row[@"unreadableChild"] || row[@"tabs"]) {
                NSMutableArray *children = [NSMutableArray array];
                if (row[@"unreadableChild"]) [children addObject:attachParent(row[@"unreadableChild"], window)];
                [children addObjectsFromArray:row[@"tabs"] ?: tabs];
                if (row[@"selection"]) {
                    [box setDictionary:@{@"AXRole":@"AXTextField", @"AXValue":row[@"selection"], @"AXParent":window}];
                    NSDictionary *combo = @{@"AXRole":@"AXComboBox", @"AXValue":row[@"selection"], @"AXChildren":@[box], @"AXParent":window};
                    [children addObject:combo];
                }
                if (row[@"grid"]) {
                    NSMutableDictionary *grid = attachParent(row[@"grid"], nil);
                    NSMutableDictionary *scroll = [@{@"AXRole":@"AXScrollArea", @"AXChildren":@[grid], @"AXParent":window} mutableCopy];
                    grid[@"AXParent"] = scroll;
                    [children addObject:scroll];
                }
                window[@"AXChildren"] = children;
            }
            if ([row[@"otherApp"] boolValue]) demo.inactive = YES;
            if ([row[@"otherWindow"] boolValue]) app[@"AXFocusedWindow"] = @{@"AXRole":@"AXWindow", @"AXDocument":file};
            if (row[@"front"]) app[@"AXFocusedWindow"] = row[@"front"];
            if (row[@"frontPanel"]) app[@"AXFocusedWindow"] = attachParent(row[@"frontPanel"], window);
            if (row[@"restore"]) app[@"AXFocusedWindow"] = window;
            NSMutableDictionary *node = row[@"node"] ? [row[@"node"] mutableCopy] : nil;
            if (node) {
                if ([node[@"AXRole"] isEqual:@"AXWindow"] && !node[@"AXSubrole"]) node = window;
                else {
                    if ([node[@"AXRole"] isEqual:@"AXTextField"] && !node[@"AXIdentifier"]) {
                        [box setDictionary:node];
                        node = box;
                    } else if ([node[@"AXRole"] isEqual:@"AXLayoutArea"] && !row[@"foreign"] && !row[@"detached"]) {
                        // The destination's Name Box does not say where the edit went.
                        if (area.count && ![area[@"AXDescription"] isEqual:node[@"AXDescription"]]) typed = nil;
                        [area setDictionary:node];
                        node = area;
                    }
                    node[@"AXParent"] = [row[@"nested"] boolValue] ? @{@"AXRole":@"AXSheet", @"AXIdentifier":@"save-panel", @"AXParent":window} :
                        [row[@"foreign"] boolValue] ? @{@"AXRole":@"AXWindow"} : window;
                }
            }
            if (row[@"detached"]) [node removeObjectForKey:@"AXParent"];
            for (int i = 0; i < [row[@"depth"] intValue]; i++)
                node[@"AXParent"] = @{@"AXRole":@"AXGroup", @"AXParent":node[@"AXParent"]};
            if ([row[@"esc"] boolValue]) typed = nil;
            if (typed && edited && isAddress(box[@"AXValue"]) && ![edited isEqual:box[@"AXValue"]]) {
                cells[edited] = typed;
                typed = nil;
            }
            if ([node[@"AXIdentifier"] isEqual:@"XLIncellEditor"]) {
                if (!typed) edited = box[@"AXValue"];
                typed = node[@"AXValue"];
            }
            [cells addEntriesFromDictionary:row[@"cells"] ?: @{}];
            if (row[@"cellFailure"]) cellFailure = row[@"cellFailure"];
            if (row[@"copy"]) window[@"AXDocument"] = [NSURL fileURLWithPath:[@"/a/" stringByAppendingString:row[@"copy"]]].absoluteString;
            if (row[@"focus"]) {
                NSMutableDictionary *focusNode = attachParent(row[@"focus"], window);
                app[@"AXFocusedUIElement"] = focusNode;
            } else if ([row[@"begin"] boolValue] || !app[@"AXFocusedUIElement"] ||
                       [row[@"event"] isEqual:@"AXFocusedUIElementChanged"] || [row[@"event"] isEqual:@"initial"]) {
                app[@"AXFocusedUIElement"] = node;
            }
            if ([row[@"begin"] boolValue]) {
                demo.attached = NO;
                [demo beginObservation];
                continue;
            }
            [demo handle:node event:row[@"event"]];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:@{
            @"state":[demo valueForKey:@"state"], @"reason":[demo valueForKey:@"reason"] ?: @"",
            @"lines":demo.lines, @"displayReason":demo.displayReason ?: @"", @"reply":reply ?: NSNull.null,
            @"steps":[demo valueForKey:@"steps"] ?: @[], @"gaps":[demo valueForKey:@"gaps"] ?: @[],
            @"detached":@(demo.detached), @"unfinished":[demo valueForKey:@"edit"] ? @YES : @NO
        } options:0 error:nil];
        [NSFileHandle.fileHandleWithStandardOutput writeData:json];
    }
}
