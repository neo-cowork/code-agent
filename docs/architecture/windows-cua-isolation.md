# Windows Background CUA & ChildSession Isolation Architecture

> Status: Wave 2 Foundation (`cua-driver` 0.92.2 + `WindowsChildSessionAdapter` + `WindowsCuaRuntime`)
> Related: `docs/architecture/windows-support.md`, `docs/architecture/sensitive-step-handback.md`

## 1. Problem & Goal

On Windows, interactive desktop automation faces a fundamental conflict:

- **Session 0** (Windows Services) has no interactive desktop and cannot host UIA or GUI applications.
- **Console Session (Session 1+)** is the user's live interactive desktop. Running synthetic mouse/keyboard actions (`SendInput`, foreground focus shifts) directly in the user's console session hijacks the user's cursor and keyboard focus.

**Goal**: Provide a clean, fail-closed background CUA foundation on Windows using **RDP Child Sessions** (`WTSEnableChildSessions` / `WTSGetChildSessionId` + `mstsc /childsession`) paired with `cua-driver 0.92.2` (`cua-driver.exe` + `cua-driver-uia.exe`) and Windows UI Automation (UIA) / Windows Graphics Capture (WGC/WDA).

## 2. Supply Chain & Binary Layout (`cua-driver 0.92.2`)

Upstream release: `trycua/cua` tag `cua-driver-rs-v0.92.2` (`7e4c217bf2f43fad8df813859aeffc6ba4af349a`).

| Platform / Arch | Asset | Locked SHA256 (`checksums.txt` & `SHA256SUMS`) |
|---|---|---|
| macOS universal (`.app`) | `cua-driver-rs-0.92.2-darwin-universal.tar.gz` | `15108b26dd2e3477f742e0b5b4225999afe3013a010e8206509a508bf6ecb31e` |
| Windows `x86_64` | `cua-driver-rs-0.92.2-windows-x86_64.zip` | `044801e6c066b6f5fa5b48bcb8440497633400d2c050d7799af02c326f13e0c2` |
| Windows `arm64` | `cua-driver-rs-0.92.2-windows-arm64.zip` | `f35c39da49892e9142d0498367db969509fc7c328381ca0b14b2f0c45cc1337e` |

Staged Windows layout (via `scripts/fetch-cua-driver.sh` and `scripts/stage-cua-driver-resource.sh`):

```text
.tauri-resources.noindex/scripts/cua-driver-win/
  cua-driver.exe          # Main MCP/daemon binary
  cua-driver-uia.exe      # Out-of-process UIA helper required by cua-driver.exe
  cua_driver_sdk.dll      # Native SDK library
  LICENSE
  THIRD_PARTY_NOTICES.md
  .version                # Locked version stamp ("0.92.2")
```

Runtime discovery (`src/host/mcp/mcpDefaultServers.ts:resolveCuaDriverPath`):
1. `CODE_AGENT_CUA_DRIVER_PATH` explicit override
2. Bundled runtime resource (`<bundle-resources>/scripts/cua-driver-win/cua-driver.exe`) or local staging (`.tauri-resources.noindex/scripts/cua-driver-win/cua-driver.exe`)
3. Fallback to `cua-driver` on `PATH`

## 3. Component Architecture

```text
mcpDefaultServers.ts
  └─ WindowsCuaRuntime (src/host/services/desktop/windowsCuaRuntime.ts)
       ├─ preflight(): checks cua-driver.exe + cua-driver-uia.exe + ChildSession probe
       ├─ startSession(): enforces fail-closed isolation vs consented foreground fallback
       ├─ buildMcpLaunchConfig(): emits stdio MCP command + CUA_DRIVER_* isolation env
       └─ WindowsChildSessionAdapter (src/host/services/desktop/windowsChildSessionAdapter.ts)
            ├─ probeCapability(): inspects EditionID, TermService, WTSIsChildSessionsEnabled, WGC build >= 18362
            ├─ ensureChildSession(): attaches/creates non-console RDP ChildSession (sessionId !== consoleSessionId)
            └─ teardownChildSession(): cleanly logs off the child session via WTSLogoffSession
```

### Injected Command Runner Seam

`WindowsChildSessionAdapter` accepts an optional `runner: WindowsChildSessionCommandRunner` and `platform` override. On Linux/macOS CI, tests inject a deterministic fake runner to exercise every capability state, edition check, timeout, console-session collision guard, and teardown branch with zero Win32 dependency.

## 4. Fail-Closed Isolation Contract & Error Codes

The runtime **never silently falls back** to hijacking the user's active desktop when ChildSession isolation is unavailable.

| Error Code | Condition | Actionable Remediation |
|---|---|---|
| `WIN_CUA_PLATFORM_UNSUPPORTED` | Host platform is not `win32` | Run on Windows 10/11 Pro/Enterprise/Server |
| `WIN_CUA_EDITION_UNSUPPORTED` | Windows Home / Core edition detected (`EditionID`) | Upgrade to Pro/Enterprise or request explicit user consent for foreground mode |
| `WIN_CUA_RDP_POLICY_DISABLED` | `TermService` stopped or `EnableChildSessions` disabled | Start `TermService` and run one-time `WTSEnableChildSessions(TRUE)` as Administrator |
| `WIN_CUA_ELEVATION_REQUIRED` | Access denied during probe/policy check | Run one-time ChildSession enablement from elevated PowerShell |
| `WIN_CUA_CHILD_SESSION_START_FAILED` | `mstsc /childsession` failed or returned same ID as console session | Inspect Remote Desktop Services logs; never reuse console session ID |
| `WIN_CUA_CAPTURE_UNAVAILABLE` | Windows build < 18362 (lacks WGC) | Update Windows to 10 1903+ or Windows 11 |
| `WIN_CUA_DRIVER_MISSING` | `cua-driver.exe` or sibling `cua-driver-uia.exe` missing | Run `bash scripts/fetch-cua-driver.sh` (or official `install.ps1`) |
| `WIN_CUA_FOREGROUND_CONSENT_REQUIRED` | `allowForegroundFallback: true` requested without `userConsentedForeground: true` + non-empty `consentAuditId` | Present explicit user consent card and pass the minted `consentAuditId` |

### Consented Foreground Fallback Gate

`foreground_consented` mode is ONLY permitted when ALL three conditions hold:
1. `allowForegroundFallback === true`
2. `userConsentedForeground === true`
3. `consentAuditId` is a non-empty audit identifier from an explicit user approval

When granted, `CUA_DRIVER_ISOLATION_MODE=foreground_consented` and `CUA_DRIVER_FOREGROUND_CONSENT_ID=<id>` are passed to the driver and the underlying isolation warning code is surfaced back to the caller.

### Password / Sensitive Field Hand-back on Windows UIA

`cua-driver 0.92.2` emits `is_password: true` in `structuredContent.elements` and `[password]` in `tree_markdown` for Windows UIA password `Edit` controls. `cuaNarration.ts` and `cuaSensitiveStep.ts` treat `is_password` identically to macOS `AXSecureTextField` / `subrole=AXSecureTextField`, enforcing ADR-088 hand-back before any standing app grant.

## 5. Windows Real-Machine Verification Checklist

> Note: Linux cloud sandboxes verify all contract/adapter/runtime/sensitivity invariants via deterministic fake runners. Complete the following checklist on a real Windows 10/11 Pro/Enterprise x64 machine (and a Windows Home control machine) before enabling Windows background CUA by default.

1. **Fetch & Verify Locked Windows Driver**:
   ```bash
   # In Git Bash on Windows:
   bash scripts/fetch-cua-driver.sh
   bash scripts/stage-cua-driver-resource.sh
   .tauri-resources.noindex/scripts/cua-driver-win/cua-driver.exe --version
   # Expected: cua-driver 0.92.2
   ```
2. **One-Time ChildSession Enablement (Elevated PowerShell, Windows Pro/Enterprise)**:
   ```powershell
   # Verify TermService is running:
   Start-Service TermService
   # Enable RDP Child Sessions (requires Administrator once):
   Add-Type -TypeDefinition @"
   using System.Runtime.InteropServices;
   public static class WtsEnable {
     [DllImport("wtsapi32.dll", SetLastError=true)]
     public static extern bool WTSEnableChildSessions(bool enable);
     [DllImport("wtsapi32.dll", SetLastError=true)]
     public static extern bool WTSIsChildSessionsEnabled(out bool enabled);
   }
   "@
   [WtsEnable]::WTSEnableChildSessions($true)
   $enabled = $false; [WtsEnable]::WTSIsChildSessionsEnabled([ref]$enabled); $enabled
   ```
3. **Probe & Session Lifecycle Verification**:
   - Confirm `WindowsChildSessionAdapter.probeCapability()` returns `{ available: true, termServiceRunning: true, childSessionsEnabled: true, supportsWindowCapture: true }`.
   - Confirm `ensureChildSession()` returns a `sessionId` strictly different from `consoleSessionId`.
   - Confirm user mouse/keyboard in the console session remain undisturbed while `cua-driver.exe` queries UIA (`get_window_state`) and performs background actions inside the child session.
   - Confirm `teardownChildSession()` cleanly logs off the child session without affecting the user's console session.
4. **Windows Home Edition Fail-Closed Verification**:
   - On Windows 10/11 Home, confirm `startSession()` fails closed with `WIN_CUA_EDITION_UNSUPPORTED` (or `WIN_CUA_FOREGROUND_CONSENT_REQUIRED` when fallback is requested without consent) and never steals foreground focus automatically.
5. **Windows UIA Password Hand-back Verification**:
   - Open a native Windows password prompt (`Edit` control with `IsPassword = true`).
   - Confirm `get_window_state` emits `is_password: true` / `[password]` and `classifyCuaSensitiveStep` triggers `SensitiveStepHandback` even under a standing app grant.
