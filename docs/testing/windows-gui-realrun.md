# Windows GUI Realrun Evidence Harness

`.github/workflows/build-windows-test.yml` is the dispatch-only **Build Windows Test Bundle (x64)** workflow on `windows-latest`. Its optional GUI scenarios build the checked-out commit into a test-only unsigned x64 NSIS installer (with updater artifact signing disabled), install that verified local `.exe` silently with `/S`, seed an isolated runner-temp conversation database (and an isolated loopback test model stub when exercising active-task quit/attach flows), drive the installed `Agent Neo` desktop window with PowerShell `UIAutomation` + `SendKeys` + a version-matched loopback WebView2 `msedgedriver`, and upload a machine-readable evidence bundle.

> [!NOTE]
> GitHub Actions requires `.github/workflows/build-windows-test.yml` to exist on the repository default branch (`main`) before `workflow_dispatch` can be triggered, though `--ref <branch>` can target a candidate branch once the workflow input is registered on `main`.

## 1. Dispatching & Replaying Hosted Runs

### Shortcut Evidence Scenario (`ctrl-p-ctrl-f-session-search`)

For first-run ticket `N-FIX-SESSION-SEARCH-DUPLICATE-TITLE-INDISTINGUISHABLE-FU1-FU2-FU1-WIN-REAL`, dispatch **Build Windows Test Bundle (x64)**:

```bash
gh workflow run build-windows-test.yml \
  --ref main \
  -f scenario=ctrl-p-ctrl-f-session-search
```

### Resident-Host Baseline Quit & CIM Probe (`resident-host-quit-cim-baseline`)

Replay on `main` (with `WINDOWS_ATTACH_ENABLED = false` and `WEB_DAEMON.WINDOWS_LOCK_ENABLED = false`) to capture the two-button native quit confirmation dialog (`handle_exit_requested` → `show_quit_confirm_dialog`), active-task continuity across Cancel / Escape / title-bar X, isolated default Enter behavior, explicit Stop and Exit + clean reopen without stale daemon cleanup, and the production `Get-CimInstance Win32_Process` probe on the owned `node.exe` host PID staged under a non-ASCII directory (`AgentNeo-中文路径-baseline`):

```bash
gh workflow run build-windows-test.yml \
  --ref main \
  -f scenario=resident-host-quit-cim-baseline
```

### Resident-Host Enabled Attach Lifecycle (`resident-host-attach-lifecycle`)

Replay on the candidate branch enabling `WINDOWS_ATTACH_ENABLED` and `WEB_DAEMON.WINDOWS_LOCK_ENABLED` to capture the three-button native quit dialog, `Continue in Background`, shell close and reopen onto the same `daemon.pid` and continuing task through same-run completion (`MNOTE-SUMMARY-DONE`), and `Stop and Exit` from an attached shell (`desktop-shell-attached-daemon` → `terminate_attached_daemon_windows` / attached cleanup + `daemon.pid` product cleanup observed prior to harness teardown):

```bash
gh workflow run build-windows-test.yml \
  --ref <enable-candidate-branch> \
  -f scenario=resident-host-attach-lifecycle
```

### Allowlisted `scenario` Input

| Input value | Default | Loopback model stub | Verified behavior |
|-------------|---------|---------------------|-------------------|
| `build-only` | Yes | None | Existing test bundle build, installer artifact, and optional test OSS upload |
| `ctrl-p-ctrl-f-session-search` | No | No | 1. `ctrl-p-expanded-sidebar`: `Ctrl+P` with expanded sidebar opens `SidebarSearchDialog` with search input focused and no native print window.<br>2. `ctrl-p-collapsed-sidebar`: `Ctrl+P` with collapsed sidebar opens `SidebarSearchDialog` with search input focused and no native print window.<br>3. `ctrl-f-in-session-find`: `Ctrl+F` on the same conversation opens `ChatSearchBar` with input focused and matches `MNOTE-4821`. |
| `resident-host-quit-cim-baseline` | No | Yes (`127.0.0.1`, dummy key) | 1. `baseline-two-button-dialog-cancel`: active weekly-meeting-notes summary task opens native two-button `#32770` quit dialog; Cancel keeps run active.<br>2. `baseline-dialog-escape-keeps-task`: Escape on focused dialog dismisses dialog and keeps same run active.<br>3. `baseline-dialog-titlebar-x-keeps-task`: dialog title-bar X dismisses dialog, keeps same run active, then completes run.<br>4. `baseline-default-enter-isolated-attempt`: default Enter in an isolated active run records `stop-and-quit` exit.<br>5. `baseline-explicit-stop-and-clean-reopen`: explicit Stop and Quit exits app + host, reopens cleanly on the same phase `dataDir` with no `daemon.pid` or stale daemon cleanup, and validates non-ASCII same-PID `Get-CimInstance` output against Rust & TS parsers. |
| `resident-host-attach-lifecycle` | No | Yes (`127.0.0.1`, dummy key) | 1. `attach-three-button-dialog`: active weekly-meeting-notes summary task opens native three-button `#32770` quit dialog and chooses Continue in Background.<br>2. `attach-reopen-same-daemon-and-task`: closing and reopening the shell reuses the phase `dataDir` and observes the same `daemon.pid` (`pid` + `startTime`) and continuing `runId`.<br>3. `attach-same-run-completed`: releasing the loopback stub completes that same `runId` (`MNOTE-SUMMARY-DONE`) in the reopened window.<br>4. `attach-stop-and-exit-dialog`: from an attached shell (`desktop-shell-attached-daemon`) with an active task, opens three-button dialog and chooses Stop and Quit.<br>5. `attach-post-cleanup-desktop`: observes product daemon termination (`terminate_attached_daemon_windows` / attached cleanup in `desktop-shell-events.ndjson`), post-stop `tasklist-after-stop.txt` absence, and `daemon.pid` cleanup before harness teardown. |

When invoked directly, the GUI runner rejects any value outside `allowedScenarios` in `scripts/acceptance/windows-realrun/scenario-spec.json` fail-closed (`errorCode: "UNKNOWN_SCENARIO"`) and leaves a diagnostic `result.json`.

### Isolation & Security Invariants

- **Same-commit unsigned overlay**: `scripts/acceptance/windows-realrun/build-unsigned-tauri-overlay.mjs` starts from `scripts/tauri-platform-config.mjs win32-x64`, sets `bundle.createUpdaterArtifacts = false`, disables updater network polling via the `dev-disabled` endpoint, and never publishes GUI evidence builds to OSS or GitHub Releases.
- **Process-local runtime overrides & phase data reuse**: `CODE_AGENT_DATA_DIR` (fresh `${RUNNER_TEMP}\agent-neo-realrun-data-<run_id>-<attempt>`) and the fallback `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9339` are set on `ProcessStartInfo.EnvironmentVariables`. WebView2 ignores that browser argument environment variable on elevated runners, so the unsigned realrun overlay passes port 9339 through the main window’s `additionalBrowserArgs` API. Production config has no debug port. On a session-search WebView2 timeout, `diagnostics/scenario.log` and `result.json` record `mainWindowHandle`, the launch value of `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`, direct WebView2 child `webView2CommandLines`, and `finalTargetUrls` from a final `/json/list` probe even when the handle is zero. Reopens within a phase reuse that phase's `CODE_AGENT_DATA_DIR`.
- **Secret-free loopback task**: Resident-host scenarios start `scripts/acceptance/windows-realrun/loopback-model-stub.mjs` on `127.0.0.1` and seed `<CODE_AGENT_DATA_DIR>/config.json` + `.env` with a dummy local key (`local-windows-realrun-dummy`) so `loadDotenv` stops at the isolated data directory without reading user credentials or weakening packaged auth/shell guards (`CODE_AGENT_E2E` and `CODE_AGENT_ENABLE_DEV_API` remain unset).

## 2. Uploaded Artifact Layout

Every GUI scenario run uploads artifact **`windows-gui-realrun-evidence`** (`if: always()`, 14-day retention) extracted from `${RUNNER_TEMP}/windows-realrun-evidence`:

```text
windows-gui-realrun-evidence/
├── result.json
├── screenshots/
│   ├── 01-ctrl-p-expanded-sidebar.png          # Shortcut scenario PNGs (or 01..05 baseline/attach PNGs)
│   ├── 02-ctrl-p-collapsed-sidebar.png
│   ├── 03-ctrl-f-in-session-find.png
│   └── 99-failure-state.png                    # Present when a GUI step throws on desktop
└── diagnostics/
    ├── scenario.log                            # Scenario + runtime/driver versions logged before window launch
    ├── tasklist.txt                            # Live phase tasklist /v /fo csv snapshot
    ├── tasklist-after-stop.txt                 # Post-Stop-and-Exit tasklist snapshot (baseline & attach)
    ├── native-windows.json                     # Per-step UIAutomation top-level + owned #32770 window snapshots
    ├── cim-probe-{stdout,stderr,exit}.txt      # Baseline probe capture
    ├── cim-probe-before-reopen-{stdout,stderr,exit}.txt  # Attach probe before shell reopen
    ├── cim-probe-after-reopen-{stdout,stderr,exit}.txt   # Attach probe after shell reopen
    ├── task-request-<action>{-before,-run-before,}.json  # Raw held request, running DB row and terminal request
    ├── daemon-pid-before-reopen.json           # <DATA_DIR>/daemon.pid before reopen (attach only)
    ├── daemon-pid-after-reopen.json            # <DATA_DIR>/daemon.pid after reopen (attach only)
    ├── loopback-model-stub.json                # Controlled loopback request & completion log (baseline & attach)
    └── app-logs/
        ├── host/                               # <REALRUN_DATA_DIR>/logs/* (webServer / host logs)
        ├── shell-roaming/                      # %APPDATA%/com.linchen.code-agent/logs/*
        └── shell-local/                        # %LOCALAPPDATA%/com.linchen.code-agent/logs/* (desktop-shell-events.ndjson)
```

`result.json` is keyed by `key = "<testedSha>:<installerSha256>:<scenario>"` and links the tested commit, installer digest, scenario/phase, isolated `dataDir`, shell invocations, per-step full-screen PNG digests, native window observations, CIM probe output, task `sessionId`/`runId` records, `screenHygiene` user-screen leak audit, and `harnessCleanup` flags.

The resident-host scripts run under Windows PowerShell 5.1. The CIM probe passes the production script as a UTF-16LE `-EncodedCommand` argument to avoid command-line quoting ambiguity without changing its console encoding. The harness preserves stdout and stderr bytes and the exit status. A native encoding or parser mismatch fails the replay and leaves those files for triage.

The running Windows shell minimizes when the user chooses Continue in Background. The single-instance relaunch uses the same isolated data directory. The harness waits for the launcher to exit successfully and for the original window to restore before it proceeds. A fresh shell has its own launch PID and a new WebView2 attachment.

For each Stop or Enter action, the bundle links the observed dialog HWND and action time to a running database row and a held loopback request ID. The stub's post-action response must show that request disconnecting. `client-aborted` describes the model request's terminal outcome. The process and lock observations cover product cleanup separately. Cancel, Escape and title-bar X require disappearance of the captured dialog HWND while the same task stays active.

## 3. Verifying Nominal vs. Failure Bundles

Download a completed run's artifact locally:

```bash
gh run download <run-id> -n windows-gui-realrun-evidence -D ./tmp-win-evidence
```

### Nominal Passing Bundle Check

Run the production evidence validator (`scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs`) for the expected scenario (`ctrl-p-ctrl-f-session-search`, `resident-host-quit-cim-baseline`, or `resident-host-attach-lifecycle`):

```bash
node scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs \
  --dir ./tmp-win-evidence \
  --expected-sha <40-char-commit-sha> \
  --expected-installer-sha256 <installer-sha256> \
  --expected-scenario <scenario-id>
```

A nominal bundle exits `0` (`[windows-realrun-evidence] PASS`) only when:
- `result.json` has `status === "passed"` and `key === "<testedSha>:<installerSha256>:<scenario>"`.
- Installed `versions.webview2Runtime`, live `versions.liveWebview2Runtime`, and `versions.edgeDriver` share the same major.minor.build and appear in `diagnostics/scenario.log`.
- Every scenario step decodes via Sharp as a full-screen PNG (`>= 800x600`) matching `screenshotDimensions` and `screenshotSha256`, and matches its labeled UIAutomation snapshot in `diagnostics/native-windows.json` with `printDialogDetected === false`.
- For `ctrl-p-ctrl-f-session-search`: all three shortcut steps verify Neo foreground ownership before `SendKeys`, focused search inputs, and in-session match count on `win-realrun-meeting-notes-01`.
- For `resident-host-quit-cim-baseline`: proves the two-button `#32770` quit dialog, task continuity across Cancel / Escape / title-bar X to completion, isolated default Enter exit, explicit Stop and Exit + clean reopen reusing `dataDir` with `daemonLockObserved === false` and `noStaleDaemonCleanup === true`, same-PID `Get-CimInstance` stdout preserving the non-ASCII path and passing both Rust and TS identity parsers, `screenHygiene.clean === true`, and `harnessCleanup` flags all `false`.
- For `resident-host-attach-lifecycle`: proves the three-button `#32770` quit dialog, identical pre/post reopen `daemon.pid` (`pid` + `startTime`) and CIM timestamp, continuing `runId` reaching `completed` (`MNOTE-SUMMARY-DONE`) after reopen, attached-shell Stop and Exit logging `desktop-shell-attached-daemon` and `resident-daemon` cleanup (`terminate_attached_daemon_windows` / attached exit reason) in `desktop-shell-events.ndjson`, post-stop `tasklist-after-stop.txt` process absence, and product `daemon.pid` cleanup prior to harness teardown (`harnessCleanup` flags all `false`).

### Failure Bundle Triage Check

When preflight, CIM parser parity, or a GUI assertion fails, the workflow still uploads `windows-gui-realrun-evidence`. Validate preserved failure diagnostics with:

```bash
node scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs \
  --dir ./tmp-win-evidence \
  --allow-diagnostic-failure
```

Inspect in order:
1. `result.json` -> `failureStage` (`scenario-validation` | `installer-verification` | `seed-session` | `driver-preflight` | `gui-preflight` | `step-execution` | `evidence-capture` | `evidence-validation`), `errorCode` (for example `WEBVIEW2_DRIVER_MISMATCH`, `CIM_PROBE_CONTRACT_MISMATCH`, `THREE_BUTTON_DIALOG_REQUIRED`, `INCOMPLETE_EVIDENCE_BUNDLE`), and `errorMessage`.
2. `diagnostics/scenario.log` -> preflight versions (`webview2Runtime`, `edgeDriver`) logged prior to window interaction.
3. The phase's `diagnostics/cim-probe-*-stdout.txt`, stderr and exit files (baseline uses `cim-probe-stdout.txt`, `cim-probe-stderr.txt` and `cim-probe-exit.txt`) capture the probe for diagnosing Windows PowerShell output encoding or timestamp precision.
4. `diagnostics/native-windows.json`, `screenshots/99-failure-state.png`, `diagnostics/tasklist.txt`, `diagnostics/tasklist-after-stop.txt`, and `diagnostics/app-logs/` -> unexpected modal dialogs, `desktop-shell-events.ndjson` cleanup records, or early host/shell exits.
