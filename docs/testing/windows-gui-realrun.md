# Windows GUI Realrun Evidence Harness

`.github/workflows/build-windows-test.yml` is the dispatch-only **Build Windows Test Bundle (x64)** workflow on `windows-latest`. Its optional GUI scenario builds the checked-out commit into a test-only unsigned x64 NSIS installer (with updater artifact signing disabled), installs that verified local `.exe` silently with `/S`, seeds an isolated runner-temp conversation database, drives the installed `Agent Neo` desktop window with PowerShell `UIAutomation` + `SendKeys` + a version-matched loopback WebView2 `msedgedriver`, and uploads a machine-readable evidence bundle.

> [!NOTE]
> GitHub Actions requires `.github/workflows/build-windows-test.yml` to exist on the repository default branch (`main`) before `workflow_dispatch` can be triggered.

## 1. Dispatching a Run (First-Run Operator Guide)

For first-run ticket `N-FIX-SESSION-SEARCH-DUPLICATE-TITLE-INDISTINGUISHABLE-FU1-FU2-FU1-WIN-REAL`, dispatch **Build Windows Test Bundle (x64)** on `main` after this change merges.

```bash
gh workflow run build-windows-test.yml \
  --ref main \
  -f scenario=ctrl-p-ctrl-f-session-search
```

### Allowlisted `scenario` Input

| Input value | Default | Seeded isolated conversation | Verified behavior |
|-------------|---------|------------------------------|-------------------|
| `build-only` | Yes | None | Existing test bundle build, installer artifact, and optional test OSS upload |
| `ctrl-p-ctrl-f-session-search` | No | `Weekly product sync meeting notes` (`win-realrun-meeting-notes-01`, message marker `MNOTE-4821`) | 1. `ctrl-p-expanded-sidebar`: `Ctrl+P` with expanded sidebar opens `SidebarSearchDialog` with search input focused and no native print window.<br>2. `ctrl-p-collapsed-sidebar`: `Ctrl+P` with collapsed sidebar opens `SidebarSearchDialog` with search input focused and no native print window.<br>3. `ctrl-f-in-session-find`: `Ctrl+F` on the same conversation opens `ChatSearchBar` with input focused and matches `MNOTE-4821`. |

When invoked directly, the GUI runner rejects any value outside `allowedScenarios` in `scripts/acceptance/windows-realrun/scenario-spec.json` fail-closed (`errorCode: "UNKNOWN_SCENARIO"`) and leaves a diagnostic `result.json`.

### Isolation & Security Invariants

- **Test-only unsigned overlay**: `scripts/acceptance/windows-realrun/build-unsigned-tauri-overlay.mjs` starts from `scripts/tauri-platform-config.mjs win32-x64`, sets `bundle.createUpdaterArtifacts = false`, disables updater network polling via the `dev-disabled` endpoint, and does not publish installers to OSS or GitHub Releases.
- **Process-local runtime overrides**: `CODE_AGENT_DATA_DIR` (fresh `${RUNNER_TEMP}\agent-neo-realrun-data-<run_id>-<attempt>`) and `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<loopback_port>` are passed only on `ProcessStartInfo.EnvironmentVariables` of the launched app process.
- **Packaged guards intact**: Packaged auth and shell safety defaults remain enabled; the seeded SQLite conversation uses `userId: null` via `DatabaseService` (`scripts/acceptance/windows-realrun/seed-meeting-notes-session.ts`) and needs no model request, account, or production data.

## 2. Uploaded Artifact Layout

Every run uploads artifact **`windows-gui-realrun-evidence`** (`if: always()`, 14-day retention) extracted from `${RUNNER_TEMP}/windows-realrun-evidence`:

```text
windows-gui-realrun-evidence/
├── result.json
├── screenshots/
│   ├── 01-ctrl-p-expanded-sidebar.png
│   ├── 02-ctrl-p-collapsed-sidebar.png
│   ├── 03-ctrl-f-in-session-find.png
│   └── 99-failure-state.png              # Present when a GUI step throws on desktop
└── diagnostics/
    ├── scenario.log                      # Logs scenario + runtime/driver versions before window interaction
    ├── tasklist.txt                      # Windows tasklist /v /fo csv snapshot
    ├── native-windows.json               # UIAutomation top-level + owned dialog snapshots (print check)
    └── app-logs/
        ├── host/                         # <REALRUN_DATA_DIR>/logs/* (webServer / host logs)
        ├── shell-roaming/                # %APPDATA%/com.linchen.code-agent/logs/*
        └── shell-local/                  # %LOCALAPPDATA%/com.linchen.code-agent/logs/*
```

`result.json` is keyed by `key = "<testedSha>:<installerSha256>:<scenario>"` and records the version checks, observed foreground window and UI state for each shortcut, and paths to the captured artifacts.

## 3. Verifying Nominal vs. Failure Bundles

Download a completed run's artifact locally:

```bash
gh run download <run-id> -n windows-gui-realrun-evidence -D ./tmp-win-evidence
```

### Nominal Passing Bundle Check

Run the production evidence validator from a checkout with its npm dependencies installed. It uses the repository’s Sharp dependency to decode the PNGs. Use the installer SHA-256 from the run’s install step.

```bash
node scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs \
  --dir ./tmp-win-evidence \
  --expected-sha <40-char-commit-sha> \
  --expected-installer-sha256 <installer-sha256> \
  --expected-scenario ctrl-p-ctrl-f-session-search
```

A nominal bundle exits `0` (`[windows-realrun-evidence] PASS`) only when:
- `result.json` has `status === "passed"` and `key === "<testedSha>:<installerSha256>:<scenario>"`.
- `versions.webview2Runtime` (installed), `versions.liveWebview2Runtime` (observed at the WebView2 debugging endpoint), and `versions.edgeDriver` are logged. EdgeDriver must match each runtime on major, minor, and build. The patch component may differ. [Microsoft Edge WebDriver version matching](https://learn.microsoft.com/en-us/microsoft-edge/webdriver/#download-microsoft-edge-webdriver)
- All three step entries (`ctrl-p-expanded-sidebar`, `ctrl-p-collapsed-sidebar`, `ctrl-f-in-session-find`) have `passed === true`, expected `assertedScreen`, `dom.inputFocused === true`, `nativeWindow.printDialogDetected === false`.
- Each shortcut records the launched Neo HWND as the foreground HWND immediately before SendKeys. Ctrl+F records the active session ID from the chat root, the known message from that chat's message list, and the search count from its find bar.
- Each primary-screen PNG is at least 800×600, fully decodes, and matches the recorded pixel dimensions and SHA-256. The validator also requires tasklist exit code 0 and a CSV row for the launched Neo PID, a labeled UIAutomation snapshot for each step including the inspected Neo window, and a non-empty application log.

### Failure Bundle Triage Check

When preflight, driver attachment, or a GUI assertion fails, the workflow still uploads `windows-gui-realrun-evidence`. Validate that failure diagnostics were preserved:

```bash
node scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs \
  --dir ./tmp-win-evidence \
  --allow-diagnostic-failure
```

Inspect in order:
1. `result.json` -> `failureStage` (`scenario-validation` | `installer-verification` | `seed-session` | `driver-preflight` | `gui-preflight` | `step-execution` | `evidence-capture` | `evidence-validation`), `errorCode` (for example `WEBVIEW2_DRIVER_MISMATCH`, `WEBVIEW2_TARGET_TIMEOUT`, `STEP_1_ASSERTION_FAILED`), and `errorMessage`.
2. `diagnostics/scenario.log` -> exact preflight versions (`webview2Runtime`, `edgeDriver`) logged prior to window interaction.
3. `diagnostics/native-windows.json` and `screenshots/99-failure-state.png` -> whether an unexpected modal or native `#32770` print dialog stole focus.
4. Check `result.json` → `artifacts.tasklistExitCode` before interpreting `diagnostics/tasklist.txt`. Use it and `diagnostics/app-logs/` to see whether `Agent Neo`, bundled `node.exe`, or `msedgewebview2.exe` exited early during startup.
