import ApplicationServices
import Foundation

struct RequestedAction {
    let name: String
    let attribute: String
}

func usage() -> Never {
    print("Usage: swift scripts/neo-drive/ax-tree.swift <pid> [--press \"<AXTitle|AXDescription>\"] [--show-menu \"<name>\"] [--settle-ms N] [--focused-only]")
    exit(1)
}

let arguments = CommandLine.arguments.dropFirst()
guard let pid = arguments.first.flatMap(pid_t.init), pid > 0 else { usage() }
var options = arguments.dropFirst().makeIterator()
var actions: [RequestedAction] = []
var focusedOnly = false
var settleMilliseconds = 300
while let flag = options.next() {
    switch flag {
    case "--press", "--show-menu":
        guard let name = options.next(), !name.isEmpty else { usage() }
        let action = flag == "--press" ? kAXPressAction : kAXShowMenuAction
        actions.append(RequestedAction(name: name, attribute: action))
    case "--settle-ms":
        guard let value = options.next().flatMap(Int.init), value >= 0 else { usage() }
        settleMilliseconds = value
    case "--focused-only":
        focusedOnly = true
    default:
        usage()
    }
}

guard AXIsProcessTrusted() else {
    print("AX_NOT_TRUSTED")
    exit(2)
}

func attribute(_ element: AXUIElement, _ key: String) -> AnyObject? {
    var value: AnyObject?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

func axValue(_ element: AXUIElement, _ key: String, _ type: AXValueType) -> AXValue? {
    guard let value = attribute(element, key), CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    let typed = value as! AXValue
    return AXValueGetType(typed) == type ? typed : nil
}

func frame(_ element: AXUIElement) -> String {
    var rect = CGRect.zero
    if let value = axValue(element, "AXFrame", .cgRect), AXValueGetValue(value, .cgRect, &rect) {
        return "\(rect.origin.x),\(rect.origin.y),\(rect.width),\(rect.height)"
    }

    // macOS AX providers can expose geometry as separate position and size attributes.
    guard let position = axValue(element, kAXPositionAttribute, .cgPoint),
          let size = axValue(element, kAXSizeAttribute, .cgSize),
          AXValueGetValue(position, .cgPoint, &rect.origin),
          AXValueGetValue(size, .cgSize, &rect.size) else { return "-" }
    return "\(rect.origin.x),\(rect.origin.y),\(rect.width),\(rect.height)"
}

func nonempty(_ value: AnyObject?) -> String? {
    guard let value = value as? String else { return nil }
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
}

let clock = ISO8601DateFormatter()
clock.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
let app = AXUIElementCreateApplication(pid)

func walk(pass: Int, matching action: RequestedAction?) -> AXUIElement? {
    let timestamp = clock.string(from: Date())
    let focused = attribute(app, kAXFocusedWindowAttribute).flatMap { value -> AXUIElement? in
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }
    var windows = focusedOnly ? [] : (attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? [])
    if let focused, !windows.contains(focused) {
        windows.append(focused)
    }
    print("\(timestamp) walk=\(pass) scope=\(focusedOnly ? "focused" : "all") windows=\(windows.count)")

    var target: AXUIElement?
    for (index, window) in windows.enumerated() {
        let isFocused = window == focused
        var visited: Set<AXUIElement> = []
        var pending = [(element: window, depth: 0)]
        while let (element, depth) = pending.popLast() {
            guard visited.insert(element).inserted else { continue }
            let role = nonempty(attribute(element, kAXRoleAttribute)) ?? "-"
            let subrole = nonempty(attribute(element, kAXSubroleAttribute)) ?? "-"
            let title = nonempty(attribute(element, kAXTitleAttribute))
            let description = nonempty(attribute(element, kAXDescriptionAttribute))
            let name = title ?? description ?? nonempty(attribute(element, kAXValueAttribute)) ?? ""
            print("\(timestamp) walk=\(pass) window=\(index) focused=\(isFocused) depth=\(depth) AXRole=\(role) AXSubrole=\(subrole) name=\(String(reflecting: name)) AXFrame=\(frame(element))")
            if target == nil, let action, title == action.name || description == action.name {
                target = element
            }
            let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
            pending.append(contentsOf: children.reversed().map { ($0, depth + 1) })
        }
    }
    return target
}

var pass = 0
var target = walk(pass: pass, matching: actions.first)
var failed = false
let lookupRetries = 2
for (index, action) in actions.enumerated() {
    // The window and WebKit's remote AX subtree can become available on separate passes.
    // Retry the lookup before declaring a miss, without replaying an action.
    for attempt in 0..<lookupRetries where target == nil && settleMilliseconds > 0 {
        print("\(clock.string(from: Date())) retry-lookup=\(String(reflecting: action.name)) attempt=\(attempt + 1) settle-ms=\(settleMilliseconds)")
        Thread.sleep(forTimeInterval: Double(settleMilliseconds) / 1_000)
        pass += 1
        target = walk(pass: pass, matching: action)
    }

    let status: String
    if let target {
        let result = AXUIElementPerformAction(target, action.attribute as CFString)
        status = result == .success ? "success" : "AXError(\(result.rawValue))"
        failed = failed || result != .success
    } else {
        status = "NO_MATCH"
        failed = true
    }
    print("\(clock.string(from: Date())) action=\(action.attribute) name=\(String(reflecting: action.name)) result=\(status) settle-ms=\(settleMilliseconds)")
    Thread.sleep(forTimeInterval: Double(settleMilliseconds) / 1_000)
    let nextAction = index + 1 < actions.count ? actions[index + 1] : nil
    pass += 1
    target = walk(pass: pass, matching: nextAction)
}
if failed { exit(3) }
