import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 320, height: 88),
                      styleMask: [.titled], backing: .buffered, defer: false)
window.title = "Password Handback Test"
let field = NSSecureTextField(frame: NSRect(x: 20, y: 32, width: 280, height: 24))
field.setAccessibilityLabel("密码")
if CommandLine.arguments.last == "masked" {
    field.stringValue = String(repeating: "x", count: 8)
}
window.contentView!.addSubview(field)
window.orderFrontRegardless()
DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
    let info: [String: Any] = ["pid": getpid(), "window_id": window.windowNumber,
                               "subrole": field.cell?.accessibilitySubrole()?.rawValue ?? "unreported",
                               "fieldClass": NSStringFromClass(type(of: field))]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: info) + Data([10]))
}
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { app.terminate(nil) }
app.run()
