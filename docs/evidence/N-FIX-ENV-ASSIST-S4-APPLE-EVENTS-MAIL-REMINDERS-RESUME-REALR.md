# N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-MAIL-REMINDERS-RESUME-REALR

Baseline `origin/main`: `f2dd3462c8133dca4e64f4f4556557dccd21ee8f`.
Native follow-up: `N-ENV-ASSIST-S4-APPLE-EVENTS-MAIL-REMINDERS-RESUME-REALRUN`.

## Summary

`runAppleScript` in `src/host/connectors/native/osascript.ts` now tracks which macOS permission question went unanswered (`'automation' | 'data'`) alongside the 5-second `APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS` window, and only refuses early while that same question is still open (`justUnanswered.question === currentPendingQuestion(target)`).

When automation was the unanswered question and the Reminders data question is now the open one (either `undecided` or `held` with `isDataAccessPending(target) === true`), the retry launches a new script with the full `APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS` (90 s) budget and the harmless read (`get name of every list` + `log "neo:app-answered"`) in front, and clears the stale automation entry.

All other retry-window refusals remain unchanged: automation still undecided/held, data question itself unanswered, Mail still undecided, and `isAutomationPromptBlockingQueue` for Mail. No new exports were added and no files outside the allowed write paths were edited.

## Scope justification & regression range

`src/host/connectors/` is outside the lane's own directories because `src/host/connectors/native/osascript.ts` is the sole module that decides whether an AppleScript subprocess starts and tracks `unanswered`.

Regression range covers all callers of `runAppleScript` and `isAutomationPromptBlockingQueue`:
- `src/host/connectors/native/reminders.ts` (reads and writes via `runAppleScript`)
- `src/host/connectors/native/mail.ts` (reads, writes, and queue timeout check via `isAutomationPromptBlockingQueue`)
- `src/host/connectors/native/photos.ts` (reads via `runAppleScript`)
- `src/host/tools/modules/excel/numbers.ts` (JavaScript-mode AppleScript caller; unguarded by `waitForAnswerLines`)

## Verification

- Hermetic unit tests (`tests/unit/connectors/nativeAutomationPending.test.ts`, `appleScriptPermissionTimeout.test.ts`, `envResumeMail.test.ts`, `toolExecutor.remindersPendingPermission.test.ts`): 4/4 files, 228/228 passed.
- Reverse mutation 1 (restore old condition ignoring which question went unanswered): ①a, ①b, and `reminders_create` repeat failed (`expected 2, got 1`).
- Reverse mutation 2 (remove early refusal completely): all 4 ③ guard tests failed (`expected 1, got 2`). Restored from backup copy and re-verified green (8/8).
- ESLint (`eslint.config.js`), `host-chinese-error-ratchet.mjs`, `attention-budget-ratchet.mjs`: all exit 0.
- Real runs with stand-in HTTP bridge and stand-in `osascript` (macOS dialogs NOT exercised here; see native follow-up):
  - `before-zh` (unchanged `f2dd3462c8`): 1 `osascript` start, immediate `awaiting_permission` (`probingAccess: false`, `actionMs: 5`) after `Environment auto-continue continuing`, no reminders read.
  - `after-zh`: 2 `osascript` starts (`deltaFailToOsa2Ms = 1285`), second script started with `automation=true, data=false` and harmless read prefix, waited 20 s, then returned `stub-1|Neo E2E 专属提醒列表|核对周会材料|false||` in the same session (1 user message, 1 approval card).
  - `after-en`: 2 `osascript` starts (`deltaFailToOsa2Ms = 1273`), second script started with `automation=true, data=false` and harmless read prefix, waited 20 s, then returned the same reminder in the same session (1 user message, 1 approval card).

Real macOS dialogs and TCC prompts (steps 1–4 of 验收① on Dev 7) belong to `N-ENV-ASSIST-S4-APPLE-EVENTS-MAIL-REMINDERS-RESUME-REALRUN`.
Full redacted logs, DB excerpts, and screenshots live in `~/work/evidence/N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-MAIL-REMINDERS-RESUME-REALR.md` and `~/work/out/N-FIX-ENV-ASSIST-S4-APPLE-EVENTS-MAIL-REMINDERS-RESUME-REALR/`.

证据档位：hermetic-protocol + real-runtime（stand-in bridge/osascript）
