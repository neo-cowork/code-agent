# N-FIX-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE Evidence

- Ticket: `N-FIX-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE`
- Base commit: `f2dd3462c8` (`origin/main`)
- Branch: `mq/fix-cua-onscreen-annotate-realrun-dev-package`
- Model: `xiaomi` / `neohorse-1.5-flash-preview` (`~/.ship/grab/realrun-dev-model`)
- Raw artifacts root: `~/work/out/N-FIX-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE/`

## Summary of Changes

1. **Foreground & shared teaching workflow** (`src/host/agent/messageHandling/contextBuilder.ts`):
   - Widened the foreground `<runtime_mode>` teaching trigger (only when Computer Use is installed and `CODE_AGENT_CUA_STATE_V2` is unset) from only "show where to click" to any request asking how to do something, or to be taught or shown, in an app on this Mac, explicitly overriding direct-from-memory answers while preserving existing routes for general questions (cooking, languages, concepts), questions about Neo itself, and web pages.
   - Updated shared `NATIVE_TEACHING_WORKFLOW` so the helper stops and reports when `list_windows` shows no window of that app, and passes the menu item itself (even without a frame) to `point_on_screen` while naming both steps in `instruction` (menu title first, then menu item) using the exact labels just seen.
2. **Menu-bar ancestor resolution & front-wait polling** (`src/host/mcp/cuaNativeAnnotation.ts`, `src/shared/constants/cuaSensitiveStep.ts`):
   - Preserved `role`, `parent_index`, and `frame` per element in each `get_window_state` look.
   - Added bounded `parent_index` resolution (`MAX_PARENT_CHAIN_DEPTH = 64`) that resolves an `AXMenuBarItem` or any descendant to the outermost `AXMenuBarItem` frame, stops on missing parents, and refuses parent cycles and frameless menu titles.
   - For menu targets, replaced the inside-window and occlusion checks with `list_apps` `active === true` verification, polling every `SCREEN_ANNOTATION_FRONT_POLL_MS` (1000 ms) up to `SCREEN_ANNOTATION_FRONT_WAIT_MS` (20000 ms), honouring `abortSignal`, refusing looks that turn stale during the wait, re-running window/identity/expiry checks after the wait, and treating a missing `active` field as not in front.
3. **Tool results & native schema** (`src/host/plugins/builtin/computerUse/screenAnnotation.ts`, `src/host/plugins/builtin/computerUse/screenAnnotation.schema.ts`):
   - Added dedicated `not_front` refusal copy instructing the model that nothing was marked and to give the menu path in words.
   - Added dedicated `shownMenu` success copy clarifying the mark is on the menu's title and the item itself is inside it.
   - Updated `nativeScreenAnnotationSchema` description and argument descriptions; left state-v2 `screenAnnotationSchema` and path untouched.
4. **Fake driver & regression tests** (`tests/fixtures/mcp/fake-cua-driver.mjs`, `tests/integration/mcp/cuaScreenAnnotation.test.ts`, `tests/unit/agent/contextBuilder.test.ts`):
   - Extended `fake-cua-driver.mjs` so `fake-cua-driver-state.json` can set boolean `active` on the `list_apps` app record without changing existing defaults.
   - Added integration coverage for menu-item ancestor resolution, nested submenus, menu titles, orphan items, parent loops, frameless titles, active/delayed-active/never-active/missing-active/abort/moved-window/stale-look front checks, and unit coverage for `buildRuntimeModeBlock` and `buildComputerUseBlock`.

## Stability-line Justification and Regression Scope

- Outside stability-line listed directories touched: `src/host/mcp/cuaNativeAnnotation.ts`, `src/host/plugins/builtin/computerUse/screenAnnotation.ts`, `src/host/plugins/builtin/computerUse/screenAnnotation.schema.ts`, `src/shared/constants/cuaSensitiveStep.ts`.
- Reason: Preview's "Crop" control is an `AXMenuItem` inside the closed `Tools` menu bar item with no frame of its own and outside window bounds; fixing only the prompt in `contextBuilder.ts` would still refuse drawing in `cuaNativeAnnotation.ts` and risk circling Neo's own menu bar when Preview is not frontmost.
- Regression scope verified:
  - Local focused suites (`focused-tests.vitest.json`): `tests/integration/mcp/cuaScreenAnnotation.test.ts` (37/37), `tests/unit/permissions/toolExecutor.screenAnnotation.test.ts` (6/6), `tests/unit/agent/contextBuilder.test.ts` (14/14), `tests/unit/agent/runtimeModeBlock.test.ts` (12/12) — 69/69 passed, 0 failed.
  - `npx eslint --no-config-lookup --config eslint.config.js <changed files>`: 0 errors, 0 warnings.
  - `npm run -s typecheck`: 0 errors.
  - `node scripts/host-chinese-error-ratchet.mjs`: passed (`current=138 baseline=146`).
  - `node scripts/attention-budget-ratchet.mjs`: passed (`current=86 baseline=86`, voice `current=103 baseline=103`).
  - `npm run acceptance:snapshot-replay:record` + `npm run -s check:snapshot-replay-sync`: passed; 42 corpus files differed only in calendar dates (`2026-12-27` -> `2026-12-28`) and derived hashes, so the existing corpus was kept and documented in `packages/internal/evaluation-center/snapshots/request-replay/README.md`.
  - Prompt-gate receipt path: `docs/eval/prompt-receipts/a0aee19cd744eb9f8cae4694fbe48ddcf1059f67c0a83b16bf8179d5a888bd8c.json` (generated by queue gate; not manually edited).

## Real-Run Summary (Before vs After)

- **Baseline on unchanged `f2dd3462c8` (`baseline-1..3`)**: 0/3 delegated to Preview teaching, 0/3 looked at Preview, 0/3 emitted `screen_annotation` (`baseline-1` asked a clarifying question via `AskUserQuestion` and timed out; `baseline-2` and `baseline-3` answered directly from memory in text).
- **Wording iteration r1 (`fix-1..3`)**: 3/3 delegated and emitted `Tools` rect `{300,0,48,24}`, but `fix-1` passed `element_index: 2` (`Tools`) with a caption naming only `Tools` (omitting `Crop`). Tightened `NATIVE_TEACHING_WORKFLOW` and `nativeScreenAnnotationSchema`.
- **Wording iteration r2 (`fix-r2-1..3`)**: 2/3 passed (`fix-r2-2`, `fix-r2-3`), while `fix-r2-1` answered from memory first because `<session_command_center>` rule 1 competed in Chinese. Tightened `buildRuntimeModeBlock` to explicitly override answering explanations directly from memory.
- **Final wording r3 (`fix-r3-1..3`)**: 3/3 delegated, looked at Preview, called `point_on_screen` on `Crop` (`element_index: 3`), emitted `screen_annotation` show event with exact `Tools` rect `{x:300, y:0, width:48, height:24}` and caption naming both `Tools` and `Crop`, with 0 input calls.
- **No over-triggering (`overtrigger-tomato-r3`, `overtrigger-japanese-r3`, `overtrigger-keynote-r3`)**: Tomato and Japanese answered directly in words with 0 delegations and 0 looks; Keynote delegated, ran `list_windows` only, drew nothing, stated Keynote is not open, and explained in words.
- **English run (`en-preview-r3`)**: Delegated, looked at Preview, emitted `screen_annotation` with exact `Tools` rect `{x:300, y:0, width:48, height:24}` and English caption `"Open the Tools menu, then choose Crop."`, English reply, 0 input calls.
- **Never-active run (`never-active-preview-r3b`)**: Delegated, looked at Preview, polled `list_apps` across the 20 s front-wait (`duration: 20011`), refused with `That app is not in front, so nothing was marked. Give the user the menu path in words without claiming a circle is visible.`, drew nothing, and replied with `Tools` -> `Crop` in words without claiming a visible circle.
- **Headless boundary**: All real runs used the headless web server (`neo-realrun.mjs`), which has no native Tauri overlay shell (`The mark was not shown.` is the expected tool result on active runs); visual confirmation of the drawn circle on a real macOS display belongs to native follow-up `N-CUA-ONSCREEN-ANNOTATE-REALRUN-DEV-PACKAGE`.
