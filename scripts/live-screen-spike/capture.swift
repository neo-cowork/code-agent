// One long-lived capture process. Each stdin line is a path to write a JPEG to; replies "ok" or "approval".
// With path arguments it captures once per path instead. One process per frame stacked 46 macOS
// screen recording prompts, so it never captures while a system prompt is waiting for an answer.
import AppKit
import ScreenCaptureKit

// "App=title part,App" draws only those windows on gray. Unset draws the whole primary display.
let only = ProcessInfo.processInfo.environment["LIVE_SPIKE_WINDOWS"]?.split(separator: ",").map { rule -> (String, String) in
  let parts = rule.split(separator: "=", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
  return (parts[0], parts.count > 1 ? parts[1] : "")
}
let gray = CGColor(gray: 0.45, alpha: 1) // ScreenCaptureKit does not retain it

func waiting() -> Bool {
  let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] ?? []
  return windows.contains { $0[kCGWindowOwnerName as String] as? String == "UserNotificationCenter" }
}

func shoot(_ path: String) async throws {
  let content = try await SCShareableContent.excludingDesktopWindows(only != nil, onScreenWindowsOnly: true)
  guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) else { throw CocoaError(.fileWriteUnknown) }
  let config = SCStreamConfiguration()
  config.width = display.width; config.height = display.height; config.showsCursor = false
  let filter: SCContentFilter
  if let only {
    config.backgroundColor = gray
    filter = SCContentFilter(display: display, including: content.windows.filter { window in
      only.contains { $0.0 == window.owningApplication?.applicationName && ($0.1.isEmpty || (window.title ?? "").contains($0.1)) }
    })
  } else { filter = SCContentFilter(display: display, excludingWindows: []) }
  let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
  guard let jpeg = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.85])
  else { throw CocoaError(.fileWriteUnknown) }
  try jpeg.write(to: URL(fileURLWithPath: path))
}

_ = NSApplication.shared
setvbuf(stdout, nil, _IOLBF, 0)
var paths = CommandLine.arguments.dropFirst().makeIterator()
let once = CommandLine.arguments.count > 1
while let path = once ? paths.next() : readLine() {
  if waiting() { print("approval"); exit(3) }
  do { try await shoot(path) } catch {
    if waiting() { print("approval"); exit(3) }
    throw error
  }
  print("ok")
}
