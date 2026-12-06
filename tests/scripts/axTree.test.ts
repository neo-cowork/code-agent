import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const walker = resolve(__dirname, '../../scripts/neo-drive/ax-tree.swift');
const SWIFTC_COMPILE_TIMEOUT_MS = 120_000;

// Swift resolves these functions in the executable before the imported functions of
// the same name. Keep the real AX types and compile the unmodified walker as main.
const fixture = String.raw`
import ApplicationServices
import Foundation

enum Fixture {
    static let focused = AXUIElementCreateApplication(101)
    static let overlay = AXUIElementCreateApplication(102)
    static let trigger = AXUIElementCreateApplication(103)
    static let item = AXUIElementCreateApplication(104)
    static var pass = 0
    static var menuOpen = false
}

func AXIsProcessTrusted() -> Bool { true }

func AXUIElementCopyAttributeValue(
    _ element: AXUIElement, _ attribute: CFString, _ value: UnsafeMutablePointer<AnyObject?>
) -> AXError {
    switch attribute as String {
    case kAXFocusedWindowAttribute:
        Fixture.pass += 1
        value.pointee = Fixture.pass == 1 ? nil : Fixture.focused
    case kAXWindowsAttribute:
        value.pointee = (Fixture.pass == 1 ? [] : [Fixture.focused, Fixture.overlay]) as NSArray
    case kAXChildrenAttribute where element == Fixture.overlay && Fixture.pass >= 3:
        value.pointee = (Fixture.menuOpen ? [Fixture.trigger, Fixture.item] : [Fixture.trigger]) as NSArray
    case kAXRoleAttribute:
        let role = element == Fixture.item ? "AXMenuItem" : element == Fixture.trigger ? "AXButton" : "AXWindow"
        value.pointee = role as NSString
    case kAXDescriptionAttribute where element == Fixture.trigger:
        value.pointee = "Session actions" as NSString
    case kAXTitleAttribute where element == Fixture.item:
        value.pointee = "Move to background" as NSString
    case "AXFrame" where element == Fixture.item:
        var rect = CGRect(x: 10, y: 20, width: 120, height: 28)
        value.pointee = AXValueCreate(.cgRect, &rect)
    default:
        return .noValue
    }
    return .success
}

func AXUIElementPerformAction(_ element: AXUIElement, _ action: CFString) -> AXError {
    guard action as String == kAXPressAction else { return .actionUnsupported }
    if element == Fixture.trigger && !Fixture.menuOpen {
        Fixture.menuOpen = true
    } else if element == Fixture.item && Fixture.menuOpen {
        Fixture.menuOpen = false
    } else {
        return .cannotComplete
    }
    return .success
}
`;

describe.skipIf(process.platform !== 'darwin')('ax-tree.swift CLI with a hermetic AX provider', () => {
  let directory: string;
  let executable: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'neo-ax-tree-test-'));
    const main = join(directory, 'main.swift');
    const shim = join(directory, 'AccessibilityFixture.swift');
    executable = join(directory, 'ax-tree');
    copyFileSync(walker, main);
    writeFileSync(shim, fixture);

    const startedAt = performance.now();
    const compile = spawnSync('swiftc', [main, shim, '-o', executable], {
      encoding: 'utf8',
      timeout: SWIFTC_COMPILE_TIMEOUT_MS,
    });
    const elapsedMs = Math.round(performance.now() - startedAt);
    if ((compile.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') {
      throw new Error(`swiftc compile timed out after ${elapsedMs} ms (budget ${SWIFTC_COMPILE_TIMEOUT_MS} ms)`);
    }

    const diagnostic = `swiftc compile failed (status ${compile.status}, signal ${compile.signal}): ${compile.stderr}`;
    expect(compile.error ?? compile.stderr, diagnostic).toBe('');
    expect(compile.status, diagnostic).toBe(0);
  }, SWIFTC_COMPILE_TIMEOUT_MS + 15_000);

  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  function run(...args: string[]) {
    return spawnSync(executable, ['100', '--settle-ms', '1', ...args], { encoding: 'utf8', timeout: 5_000 });
  }

  it('retries twice before pressing the late trigger and finds the newly opened item in another window', () => {
    const result = run('--press', 'Session actions', '--press', 'Move to background');

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('walk=0 scope=all windows=0');
    expect(result.stdout).toContain('walk=1 scope=all windows=2');
    expect(result.stdout).toContain('retry-lookup="Session actions" attempt=2');
    expect(result.stdout.match(/action=AXPress .+ result=success/g)).toEqual([
      'action=AXPress name="Session actions" result=success',
      'action=AXPress name="Move to background" result=success',
    ]);
    expect(result.stdout).toContain(
      'walk=3 window=1 focused=false depth=1 AXRole=AXMenuItem AXSubrole=- name="Move to background" AXFrame=10.0,20.0,120.0,28.0',
    );
    expect(result.stdout).toContain('walk=4 scope=all windows=2');
    expect(result.stdout).not.toMatch(/walk=4 .*name="Move to background"/);
  });

  it('limits the focused-only scan to the focused window and reports a missing action target', () => {
    const result = run('--focused-only', '--press', 'Session actions');

    expect(result.status, result.stdout + result.stderr).toBe(3);
    expect(result.stdout).toContain('walk=2 scope=focused windows=1');
    expect(result.stdout).toContain('action=AXPress name="Session actions" result=NO_MATCH');
    expect(result.stdout).not.toContain('focused=false');
  });
});
