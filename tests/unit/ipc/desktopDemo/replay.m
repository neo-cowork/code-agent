// Compile the production notification handler against fixture AX attributes.
// No running app, permissions, or UI. The observer, not the fixture, reduces edits.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>

static AXError fixtureAttr(AXUIElementRef node, CFStringRef name, CFTypeRef *value) {
    NSDictionary *attrs = (__bridge NSDictionary *)node;
    *value = CFBridgingRetain(attrs[(__bridge NSString *)name]);
    return kAXErrorSuccess;
}
#define AXUIElementCopyAttributeValue fixtureAttr
#import "../../../../src-tauri/src/demo_window.m"

@interface Replay : NeoExcelDemo
@property BOOL detached, inactive;
@end
@implementation Replay
- (void)display {}
- (BOOL)frontmost { return !self.inactive; }
- (void)detach { self.detached = YES; }
@end

int main(void) {
    @autoreleasepool {
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        NSArray *events = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
        Replay *demo = [Replay new];
        NSString *file = @"file:///a/report.xlsx";
        NSMutableDictionary *window = [@{@"AXRole":@"AXWindow", @"AXDocument":file,
            @"AXChildren":@[@{@"AXRole":@"AXButton",@"AXIdentifier":@"销售明细"},
                            @{@"AXRole":@"AXButton",@"AXIdentifier":@"汇总"}]} mutableCopy];
        NSMutableDictionary *app = [@{@"AXFocusedWindow":window, @"AXWindows":@[window]} mutableCopy];
        [demo setValuesForKeysWithDictionary:@{@"window":window, @"file":file, @"app":app, @"steps":[NSMutableArray array],
            @"state":@"recording", @"lastRead":@(now()), @"silence":@15, @"deadline":@(now()+600), @"recording":@"fixture"}];
        NSMutableDictionary *box = [NSMutableDictionary dictionary];
        for (NSDictionary *row in events) {
            if (demo.detached) break;
            if (row[@"silence"]) {
                [demo setValue:@(now()-16) forKey:@"lastRead"];
                [demo tick];
                break;
            }
            if (row[@"elapsed"]) {
                [demo setValue:@(now()-1) forKey:@"deadline"];
                [demo tick];
                break;
            }
            if (row[@"otherApp"]) demo.inactive = YES;
            if (row[@"otherWindow"]) app[@"AXFocusedWindow"] = @{@"AXRole":@"AXWindow", @"AXDocument":file};
            NSMutableDictionary *node = [row[@"node"] mutableCopy];
            if ([node[@"AXRole"] isEqual:@"AXWindow"]) node = window;
            else {
                if ([node[@"AXRole"] isEqual:@"AXTextField"] && !node[@"AXIdentifier"]) {
                    [box setDictionary:node];
                    node = box;
                }
                node[@"AXParent"] = row[@"foreign"] ? @{@"AXRole":@"AXWindow"} : window;
            }
            if (row[@"copy"]) window[@"AXDocument"] = [NSURL fileURLWithPath:[@"/a/" stringByAppendingString:row[@"copy"]]].absoluteString;
            app[@"AXFocusedUIElement"] = node;
            [demo handle:node event:row[@"event"]];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:@{
            @"state":[demo valueForKey:@"state"], @"reason":[demo valueForKey:@"reason"] ?: @"",
            @"steps":[demo valueForKey:@"steps"] ?: @[], @"detached":@(demo.detached),
            @"unfinished":@([demo valueForKey:@"edit"] != nil)
        } options:0 error:nil];
        [NSFileHandle.fileHandleWithStandardOutput writeData:json];
    }
}
