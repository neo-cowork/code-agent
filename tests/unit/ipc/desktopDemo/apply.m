// Compile the production replay handler against a fixture Excel. No running
// app, permission, UI or Apple Event: the seams record what would be sent.
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>

static NSMutableArray *sent;         // the arguments of every call that would reach Excel
static NSMutableDictionary *script;  // scripted answers, by operation
static NSMutableSet *takenNames;     // workbook names already open in Excel
static double advance;
static BOOL trusted = YES, running = YES, front = YES, launched = NO;
static BOOL allowActivation, activated;
static int automation = 0;
static NSMutableDictionary *app;     // Excel's accessibility tree

#define clock_gettime_nsec_np(x) ((uint64_t)((1 + advance) * 1e9))
#define NEO_DEMO_SLEEP(s) (advance += (s))
#define AXIsProcessTrusted() trusted

static NSDictionary *fixtureExcel(NSArray<NSString *> *input);

static AXError fixtureAttr(AXUIElementRef node, CFStringRef name, CFTypeRef *value) {
    NSDictionary *attrs = (__bridge NSDictionary *)node;
    if ([attrs[@"failure"] isEqual:(__bridge NSString *)name]) return kAXErrorCannotComplete;
    id found = attrs[(__bridge NSString *)name];
    if (found) *value = CFBridgingRetain(found);
    return kAXErrorSuccess;
}
#define AXUIElementCopyAttributeValue fixtureAttr
#define NEO_DEMO_EXCEL(a) fixtureExcel(a)
#import "../../../../src-tauri/src/demo_replay.m"

// The fake Excel. It answers like a workbook at the bound path unless told
// otherwise, and its window list follows what the script would do.
static void show(id window) {
    NSMutableArray *windows = [app[@"AXWindows"] mutableCopy];
    if (![windows containsObject:window]) [windows addObject:window];
    app[@"AXWindows"] = windows;
    app[@"AXFocusedWindow"] = window;
}

static void hide(id window) {
    NSMutableArray *windows = [app[@"AXWindows"] mutableCopy];
    [windows removeObject:window];
    app[@"AXWindows"] = windows;
    if ([app[@"AXFocusedWindow"] isEqual:window]) app[@"AXFocusedWindow"] = windows.firstObject;
}

static NSDictionary *fixtureExcel(NSArray<NSString *> *input) {
    [sent addObject:input];
    if ([input[0] isEqual:@"taken"] && [takenNames containsObject:input[1]]) return @{ @"taken": @YES };
    NSDictionary *answer = script[input[0]] ?: @{ @"ok": @YES };
    if (answer[@"error"]) return answer;
    if ([input[0] isEqual:@"open"]) show(app[@"opening"]);
    if ([input[0] isEqual:@"close"]) hide(app[@"opening"]);
    return answer;
}

@interface Replay : NeoExcelReplay
@end
@implementation Replay
// Excel's stand-in is any other running app, used only as an identity token:
// this harness process reports itself terminated, which would read as "Excel quit".
- (NSRunningApplication *)excel {
    if (!running) return nil;
    for (NSRunningApplication *other in NSWorkspace.sharedWorkspace.runningApplications) {
        if (other.processIdentifier != getpid() && !other.terminated) return other;
    }
    return nil;
}
- (void)activateExcel { activated = YES; if (allowActivation) front = YES; }
- (BOOL)frontmost:(NSRunningApplication *)application { return front; }
- (id)axApp:(NSRunningApplication *)application { return app; }
- (NSRunningApplication *)launch { running = launched = YES; return [self excel]; }
- (int)automation { return automation; }
@end

static NSString *ops(void) {
    NSMutableArray *names = [NSMutableArray array];
    for (NSArray *call in sent) [names addObject:call[0]];
    return [names componentsJoinedByString:@","];
}

int main(void) {
    @autoreleasepool {
        sent = [NSMutableArray array];
        script = [NSMutableDictionary dictionary];
        takenNames = [NSMutableSet set];
        NSData *input = NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
        NSArray *events = [NSJSONSerialization JSONObjectWithData:input options:0 error:nil];
        Replay *replay = [Replay new];
        NSString *path = [events.firstObject[@"path"] copy];
        NSURL *file = path ? [NSURL fileURLWithPath:path] : nil;
        NSMutableDictionary *copy = [(file ? @{ @"AXRole": @"AXWindow", @"AXDocument": file.absoluteString } : @{})
            mutableCopy];
        NSMutableDictionary *other = [@{ @"AXRole": @"AXWindow", @"AXDocument": @"file:///elsewhere/report.xlsx" } mutableCopy];
        // Before the run the user's own workbook is in front; the copy is not open.
        app = [@{ @"AXFocusedWindow": other, @"AXWindows": @[other], @"opening": copy } mutableCopy];
        NSMutableArray *replies = [NSMutableArray array];
        NSNumber *compiled = nil;
        for (NSDictionary *row in events) {
            if (row[@"arguments"]) {
                // Exercise the actual subroutine envelope against a local handler with no application target.
                replayScript = [[NSAppleScript alloc] initWithSource:
                    @"on perform(input)\nif (count input) is 8 and item 6 of input is \"85\" then return \"done\"\nend perform"];
                [replies addObject:neoDemoExcel(@[@"cell", @"book", @"path", @"sheet", @"E2", @"85", @"60", @"8"])];
                continue;
            }
            if (row[@"compile"]) {
                // Terminology only: nothing is sent and Excel does not start.
                if ([NSWorkspace.sharedWorkspace URLForApplicationWithBundleIdentifier:@"com.microsoft.Excel"]) {
                    BOOL ready = neoDemoCompile() == nil;
                    compiled = @(ready);
                }
                continue;
            }
            if (row[@"focus"]) {
                NSString *focus = row[@"focus"];
                NSString *document = [focus isEqual:@"other"] ? other[@"AXDocument"] : [focus isEqual:@"xls"] ?
                    @"file:///elsewhere/old.xls" : [focus isEqual:@"none"] ? nil : file.absoluteString;
                app[@"AXFocusedWindow"] = document ? @{ @"AXRole": @"AXWindow", @"AXDocument": document } : nil;
            }
            if (row[@"windows"]) app[@"AXWindows"] = [row[@"windows"] isEqual:@"other"] ? @[other] : @[copy];
            if (row[@"missingDocument"]) [copy removeObjectForKey:@"AXDocument"];
            if (row[@"allowActivation"]) allowActivation = YES;
            if (row[@"front"]) front = [row[@"front"] boolValue];
            if (row[@"running"]) running = [row[@"running"] boolValue];
            if (row[@"trusted"]) trusted = [row[@"trusted"] boolValue];
            if (row[@"automation"]) automation = [row[@"automation"] intValue];
            if (row[@"takenNames"]) [takenNames addObjectsFromArray:row[@"takenNames"]];
            for (NSString *op in @[@"taken", @"state", @"cell", @"sheet", @"save", @"open", @"close"]) {
                if (!row[op]) continue;
                NSString *answer = row[op];
                // yes: a workbook of that name is open. dirty: unsaved changes. Anything else is a refusal.
                script[op] = [answer isEqual:@"dirty"] ? @{ @"ok": @YES, @"dirty": @YES } :
                    [answer isEqual:@"yes"] ? @{ @"taken": @YES } : @{ @"error": answer };
            }
            if (row[@"wait"]) advance += [row[@"wait"] doubleValue];
            if (row[@"tick"]) { [replay tick]; continue; }
            if (!row[@"op"]) continue;
            NSMutableDictionary *args = [@{ @"op": row[@"op"], @"runId": row[@"runId"] ?: @"00000000-0000-4000-8000-000000000001" } mutableCopy];
            if (path) args[@"path"] = path;
            if (row[@"outputName"]) args[@"outputName"] = row[@"outputName"];
            if (row[@"step"]) args[@"step"] = row[@"step"];
            [replies addObject:[replay run:args] ?: NSNull.null];
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:@{
            @"replies": replies, @"sent": sent, @"ops": ops(),
            @"activated": @(activated), @"bound": @([replay valueForKey:@"binding"] != nil), @"launched": @(launched), @"token": @([replay excel] != nil),
            @"compiled": compiled ?: NSNull.null
        } options:0 error:nil];
        [NSFileHandle.fileHandleWithStandardOutput writeData:json];
    }
}
