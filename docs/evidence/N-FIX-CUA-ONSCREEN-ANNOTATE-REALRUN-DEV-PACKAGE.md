# N-FIX-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE Evidence

- Ticket: `N-FIX-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE`
- Base commit: `f2dd3462c8` (`origin/main`)
- Branch: `mq/fix-cua-onscreen-annotate-realrun-dev-package`
- Model: `xiaomi` / `neohorse-1.5-flash-preview` (`~/.ship/grab/realrun-dev-model`)
- Raw artifacts root: `~/work/out/N-FIX-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE/`

## Summary of Changes

1. **Foreground & shared teaching workflow** (`src/host/agent/messageHandling/contextBuilder.ts`):
   - Widened the foreground `<runtime_mode>` teaching trigger (only when Computer Use is installed and `CODE_AGENT_CUA_STATE_V2` is unset) from only "show where to click" to any request asking how to do something, or to be taught or shown, in an app on this Mac, explicitly overriding direct-from-memory answers and instructing the foreground to write one visible sentence asking the user to click that app window to bring it to the front before calling `delegate_task`, while keeping general questions (cooking, languages, concepts), questions about Neo itself, and web pages on their existing routes.
   - Updated shared `NATIVE_TEACHING_WORKFLOW` so the helper stops and reports when `list_windows` shows no window of that app, points directly at the requested command itself in one `point_on_screen` call rather than an unrelated or preparatory toolbar button, passes the menu item's `element_index` (even without a frame) in one call, and writes both steps (menu title first, then menu item) keeping exact on-screen UI labels verbatim without translating them.
2. **Preannounce bring-to-front guarantee** (`src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce.ts`, `src/host/agent/runtime/contextAssembly/inferenceStream.ts`, `src/shared/i18n/backgroundTaskPreannounce.ts`):
   - When an empty-text foreground turn calls `delegate_task` with the native screen-teaching workflow (`point_on_screen` + `get_window_state`/`list_windows`), `finishCommandCenterPreannounce` emits a localized one-sentence bring-app-to-front instruction (resolved from message language, falling back to UI locale captured at `tool_call_start`) in the assistant message body outside `backgroundTaskPreannounce.text` (so `TraceNodeRenderer` preserves it after message settle) and streams it as a content delta before the menu front-wait begins.
3. **Menu-bar ancestor resolution & front-wait polling** (`src/host/mcp/cuaNativeAnnotation.ts`, `src/shared/constants/cuaSensitiveStep.ts`):
   - Preserved `role`, `parent_index`, and `frame` per element in each `get_window_state` look.
   - Added bounded `parent_index` resolution (`MAX_PARENT_CHAIN_DEPTH = 64`) that resolves an `AXMenuBarItem` or any descendant to the outermost `AXMenuBarItem` frame, stops cleanly on missing parents without falsely treating missing ancestors as cycles (preserving normal controls and menu titles whose `parent_index` points outside the element list), and refuses parent cycles and frameless menu titles.
   - For menu targets, replaced the inside-window and occlusion checks with `list_apps` `active === true` verification, polling every `SCREEN_ANNOTATION_FRONT_POLL_MS` (1000 ms) up to `SCREEN_ANNOTATION_FRONT_WAIT_MS` (20000 ms), honouring `abortSignal`, refusing looks that turn stale during the wait, re-running window/identity/expiry checks AND re-verifying `active === true` after the wait (catching `false -> true -> false` focus loss before drawing), and treating a missing `active` field as not in front.
4. **Tool results & native schema** (`src/host/plugins/builtin/computerUse/screenAnnotation.ts`, `src/host/plugins/builtin/computerUse/screenAnnotation.schema.ts`):
   - Added dedicated `not_front` refusal copy instructing the model that nothing was marked and to give the menu path in words.
   - Added dedicated `shownMenu` success copy clarifying the mark is on the menu's title and the item itself is inside it.
   - Updated `nativeScreenAnnotationSchema` description and argument descriptions; left state-v2 `screenAnnotationSchema` and path untouched.
5. **Fake driver & regression tests** (`tests/fixtures/mcp/fake-cua-driver.mjs`, `tests/integration/mcp/cuaScreenAnnotation.test.ts`, `tests/unit/agent/contextBuilder.test.ts`, `tests/unit/agent/sessionCommandCenterPreannounce.test.ts`):
   - Extended `fake-cua-driver.mjs` so `fake-cua-driver-state.json` can set boolean `active` (or `activeSequence` for deterministic focus-toggle tests) on `list_apps` without changing existing defaults.
   - Added integration coverage for menu-item ancestor resolution, nested submenus, menu titles, orphan items, parent loops, frameless titles, active/delayed-active/never-active/missing-active/abort/moved-window/stale-look/`false -> true -> false` focus-loss checks, and unit coverage for `buildRuntimeModeBlock`, `buildComputerUseBlock`, and `finishCommandCenterPreannounce`.

## Stability-line Justification and Regression Scope

- Outside stability-line listed directories touched: `src/host/mcp/cuaNativeAnnotation.ts`, `src/host/plugins/builtin/computerUse/screenAnnotation.ts`, `src/host/plugins/builtin/computerUse/screenAnnotation.schema.ts`, `src/shared/constants/cuaSensitiveStep.ts`, `src/shared/i18n/backgroundTaskPreannounce.ts`, `src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce.ts`, `src/host/agent/runtime/contextAssembly/inferenceStream.ts`.
- Reason: Preview's "Crop" control is an `AXMenuItem` inside the closed `Tools` menu bar item with no frame of its own and outside window bounds; fixing only `contextBuilder.ts` would still refuse drawing in `cuaNativeAnnotation.ts`, risk circling Neo's own menu bar when Preview is not frontmost, and risk dropping the bring-app-forward prompt when a foreground turn delegates with empty text.
- Local regression scope verified (`focused-tests-final.vitest.json`):
  - `tests/integration/mcp/cuaScreenAnnotation.test.ts`: 39 passed, 0 failed
  - `tests/unit/agent/contextBuilder.test.ts`: 18 passed, 0 failed
  - `tests/unit/agent/runtimeModeBlock.test.ts`: 5 passed, 0 failed
  - `tests/unit/agent/sessionCommandCenterPreannounce.test.ts`: 159 passed, 0 failed
  - `tests/unit/permissions/toolExecutor.screenAnnotation.test.ts`: 9 passed, 0 failed
  - `tests/unit/agent/runtime/preannouncedDelegateHandoff.test.ts`: 15 passed, 0 failed
  - Total: 6 files passed (6), 245 tests passed (245), 0 failed.
  - `mq-focus.py` focused run: 16 files passed (16), 332 tests passed (332), 0 failed (plus 181 delegated to Swarm CI).
  - `node scripts/host-chinese-error-ratchet.mjs`: passed (`current=138 baseline=146`).
  - `node scripts/attention-budget-ratchet.mjs`: passed (`current=86 baseline=86`, voice `current=103 baseline=103`).
  - `npm run acceptance:snapshot-replay:record` + `npm run -s check:snapshot-replay-sync`: passed; 42 corpus files differed only in calendar dates (`2026-12-27` -> `2026-12-28`) and derived hashes; kept existing corpus and documented in `packages/internal/evaluation-center/snapshots/request-replay/README.md`.
  - Prompt-gate receipt path: `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` (generated by queue gate; not manually edited).

## Real-Run Summary (Before vs After)

- **Baseline on unchanged `f2dd3462c8` (`baseline-1..3`)**: 0/3 delegated to Preview teaching, 0/3 looked at Preview, 0/3 emitted `screen_annotation`.
- **Pre-fix intermediate runs kept on disk for comparison**: r1 (`fix-1..3`), r2 (`fix-r2-1..3`), r3 (`fix-r3-1..3`, `never-active-preview-r3` which mis-targeted `Markup` before `never-active-preview-r3b` succeeded), r4 (`fix-r4-1..3`), r5 (`fix-r5-1..3`).
- **Final build (r6)**:
  - Chinese Preview group (`fix-r6-1..3`): **3/3 passed** — all 3 asked the user to bring Preview forward in the first visible reply, looked at Preview, called `point_on_screen` on `Crop` (`element_index: 3`) directly (0 `Markup` marks), emitted a single `screen_annotation` show event at exact `Tools` rect `{x:300, y:0, width:48, height:24}` naming both `Tools` and `Crop` verbatim, and logged 0 input calls.
  - Simulated user switch (`switch-active-r6b`): started with `active: false`, emitted the first visible bring-to-front reply, flipped only `active: true` 8 s later, and emitted a single `screen_annotation` show event after the flip at `{x:300, y:0, width:48, height:24}` naming `Tools` and `Crop`, with 0 input calls.
  - English Preview (`en-preview-r6`): first visible reply asked in English to bring Preview forward, emitted a single `screen_annotation` show event at `{x:300, y:0, width:48, height:24}` with English caption `'Open the "Tools" menu, then choose "Crop"'`, English reply, 0 `Markup` marks, 0 input calls.
  - Never-active Preview (`never-active-preview-r6`): first visible reply asked to bring Preview forward before the 20 s wait, polled `list_apps` across 20 s, emitted 0 show events, refused with `not_front`, and gave a truthful `Tools -> Crop` fallback in words without claiming a circle.
  - Adjacent controls (`overtrigger-tomato-r6`, `overtrigger-japanese-r6`, `overtrigger-keynote-r6`): Tomato and Japanese answered directly in words with 0 delegations and 0 looks; Keynote delegated, ran `list_windows` only, emitted 0 show events, stated Keynote is not open, and explained in words.
- **Headless boundary**: All real runs ran on the headless web server (`neo-realrun.mjs`), which has no native macOS Tauri overlay shell (`The mark was not shown.` is the expected tool return on active runs); visual confirmation of the drawn circle on a real macOS display awaits native follow-up `N-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE`.
