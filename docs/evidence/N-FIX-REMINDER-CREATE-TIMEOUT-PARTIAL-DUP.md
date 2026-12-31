# N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP Evidence

- Ticket: `N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP`
- Branch: `mq/fix-reminder-create-timeout-partial-dup`
- Acceptance baseline (`origin/main`): `b7e79cb3ae1fc54a05e423870ff9bd4d70f7b686`
- Prompt receipt path (`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`): `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json` (queue gate manages running/committing receipt; not edited manually)
- Prompt change note: `docs/prompt-changes/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP.md`

## Changes Made
1. `src/host/connectors/native/reminders.ts`: Updated `createReminder` to pass `name`, `body` (when `notes` is present), and `remind me date` (when `remind_at_ms` is finite) atomically in the initial `make new reminder with properties {...}` statement, plus in-script checks to populate `body` or `remind me date` if Reminders drops either to `missing value`. Preserved the exact `set remind me date of newReminder to remindDate` line checked by `tests/unit/connectors/appleScriptDateLocale.test.ts` and did not add any new `runAppleScript` call.
2. `src/shared/i18n/hostConnectorCopy.ts`: Added `zh` and `en` copy entries for `partialCreated`, `partialMissingTime`, `partialMissingNotes`, `partialTimeMismatch`, `partialNotesMismatch`, and `uncertainCreated` under `reminders` (no bare Chinese error literals added in host source).
3. `src/host/tools/modules/connectors/remindersCreate.ts`:
   - Switched `describeAppleScriptFailure('Reminders', error)` to `{ timeoutContext: 'write' }` so timeout failures do not emit `"Please try again later."` / `"请稍后重试。"`.
   - Added `findPartialReminder` to detect active same-title items missing requested notes/remind time (or with differing notes/time), preferring missing-field matches over mismatched-field matches.
   - When a partial same-title reminder exists, returns `ok: false`, `unconfirmed = true`, localized `userMessage` and `error` naming list/title/missing fields with no-retry/no-duplicate guidance and without `"Nothing was created."` or retry-once guidance.
   - When `described.code === 'timeout'` and the immediate lookup returns empty or no matching/partial item (below `RECONCILE_LIMIT`), returns `ok: false`, `unconfirmed = true`, localized `uncertainCreated` message noting the write may still finish late, with `NO_BASH_NO_RETRY_GUIDANCE` and without `"Nothing was created."` or retry-once guidance.
   - Left `awaiting_permission` flow and all frozen `NO_BASH_*` constants intact (verified by `tests/unit/connectors/nativeAutomationPending.test.ts` and `tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts`).
4. `tests/unit/tools/modules/connectors/remindersCreate.test.ts`: Updated the two timeout no-match/empty tests to assert uncertain outcome; added non-timeout `read_failed` coverage preserving `"Nothing was created."` + retry-once behavior; added `zh`/`en` partial same-title tests, English uncertain-outcome test, and missing-field-preference test.
5. `tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`: Added deterministic tests driving the real `remindersCreateModule` through the real `remindersConnector` with only `runAppleScript` stubbed across atomic creation script shape, complete post-timeout reconciliation, title-only partial post-timeout item (`zh`/`en`), and empty post-timeout list with simulated late commit (`zh`/`en`), asserting reply text, script invocation count (`2`), and store count (`1`).

## 验收条件对照

① `createReminder` in `src/host/connectors/native/reminders.ts` sets available properties atomically at creation time (and handles any unavoidable partial state); unit tests cover mid-script interruption without leaving unannounced timeless entries.
- Result: PASS (hermetic / stubbed `runAppleScript`; real macOS `Reminders.app` unavailable on Linux).
- Proof:
  - `src/host/connectors/native/reminders.ts`: `set newReminder to make new reminder with properties {${properties.join(', ')}}` includes `name`, `body`, and `remind me date` in one statement, followed by in-script `missing value` checks for `body` and `remind me date`.
  - `tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`: verifies script contains `set newReminder to make new reminder with properties {name:"Submit Q1 report", body:"attach budget sheet", remind me date:remindDate}`, in-script missing-field guards, and mid-script interruption leaving a title-only entry is reported clearly (never silently abandoned or announced as nothing created).
  - `tests/unit/connectors/appleScriptDateLocale.test.ts` (24 passed) and `tests/integration/connectors/nativeConnectorLocalizedTargets.test.ts` (2 passed) remained green.

② On timeout in `src/host/tools/modules/connectors/remindersCreate.ts`, finding a same-title partial item (missing due date or notes) never says `"Nothing was created"` or guides retry, and instead reports partial/unconfirmed creation clearly in zh and en.
- Result: PASS.
- Proof:
  - `remindersCreate.test.ts`: 4 parametrized `zh`/`en` partial cases (missing time+notes, missing time only, missing notes only) verify `result.error` and `result.userMessage` contain localized heading (`创建结果未完全确认` / `Creation could not be fully confirmed`), missing reason(s), list, title, and no-retry guidance, and do not contain `"Nothing was created."`, `"at most retry reminders_create once"`, `"Please try again later"`, or `"请稍后重试"`. English assertions also confirm zero Han characters.
  - `remindersCreate.realConnector.test.ts`: title-only partial reminder after timeout verified in both `zh` and `en` through the real connector (`runAppleScript` called 2 times, store length 1).

③ On timeout when immediate lookup returns empty, the tool reports uncertain outcome without asserting nothing was created or advising blind retry; stubbing late persistence confirms only one reminder exists.
- Result: PASS.
- Proof:
  - `remindersCreate.test.ts`: empty list and no-match timeout tests assert uncertain outcome (`创建结果尚不确定` / `Creation outcome is uncertain`), late-write warning (`写入可能稍后才生效` / `may still finish late`), `do not retry reminders_create blindly`, and absence of `"Nothing was created."` and `"at most retry reminders_create once"`.
  - `remindersCreate.realConnector.test.ts`: empty immediate lookup returns uncertain outcome in `zh` and `en` with 2 script spawns (`create_reminder` + `list_reminders`); calling `state.flushLateCommit()` afterward yields exactly 1 reminder in `state.store`.

④ Real tool-module unit tests cover timed reminder creation across complete, partial, and empty post-timeout states, asserting reply text and script spawn count. Reverse mutation: revert the partial/uncertain handling on a backed-up copy, run vitest to paste raw red lines, restore from backup, and rerun to green.
- Result: PASS.
- Proof: `tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts` (6/6 passed) and `tests/unit/tools/modules/connectors/remindersCreate.test.ts` (73/73 passed). Reverse mutation output pasted below.

⑤ Expected gain: When reminder creation times out, users are no longer falsely told nothing was created and no longer get timeless partial or duplicate reminders.
- Result: PASS at unit/hermetic level (real macOS `Reminders.app` verification pending on macOS host).

## 反向变异

Command run:
```bash
cp src/host/tools/modules/connectors/remindersCreate.ts /tmp/remindersCreate.ts.bak && \
git show origin/main:src/host/tools/modules/connectors/remindersCreate.ts > src/host/tools/modules/connectors/remindersCreate.ts && \
(npx vitest run --maxWorkers=1 tests/unit/tools/modules/connectors/remindersCreate.test.ts tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts > /tmp/reverse-mutation.log 2>&1; RC=$?; echo "REVERSE_EXIT=$RC"; grep -E "FAIL  |AssertionError|Test Files|Tests " /tmp/reverse-mutation.log | head -n 30; mv /tmp/remindersCreate.ts.bak src/host/tools/modules/connectors/remindersCreate.ts; rm -f /tmp/reverse-mutation.log)
```

Raw red output:
```text
REVERSE_EXIT=1
 Failed Tests 12
 AssertionError: expected 'Reminders 响应超时，请稍后重试。 Nothing was cre…' not to contain 'Nothing was created'
 AssertionError: expected 'Reminders did not respond in time. Pl…' not to contain 'Nothing was created'
 AssertionError: expected 'Reminders 响应超时，请稍后重试。 Nothing was cre…' not to contain 'Nothing was created'
 AssertionError: expected 'Reminders did not respond in time. Pl…' not to contain 'Nothing was created'
 AssertionError: expected 'Reminders 响应超时，请稍后重试。 Nothing was cre…' not to contain 'Nothing was created.'
 AssertionError: expected 'Reminders 响应超时，请稍后重试。 Nothing was cre…' not to contain 'Nothing was created.'
 AssertionError: expected 'Reminders 响应超时，请稍后重试。 Nothing was cre…' not to contain 'Nothing was created.'
 AssertionError: expected 'Reminders did not respond in time. Pl…' not to contain 'Nothing was created.'
 AssertionError: expected 'Reminders did not respond in time. Pl…' not to contain 'Nothing was created.'
 AssertionError: expected 'Reminders 响应超时，请稍后重试。 Nothing was cre…' to contain '缺少提醒时间'
 Test Files  2 failed (2)
      Tests  12 failed | 67 passed (79)
```

Restored rerun to green:
```text
 Test Files  2 passed (2)
      Tests  79 passed (79)
```

## Required Local Checks (summary lines)

- `npm run typecheck`:
  - Exit 0 (`node node_modules/typescript7/bin/tsc --noEmit`, 0 errors)
- `npx vitest run --maxWorkers=2 tests/unit/tools/modules/connectors/remindersCreate.test.ts tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts tests/unit/tools/modules/connectors/reminders.test.ts tests/unit/connectors/appleScriptDateLocale.test.ts tests/unit/connectors/nativeAutomationPending.test.ts tests/unit/agent/hostConnectorCopy.test.ts tests/integration/connectors/nativeConnectorLocalizedTargets.test.ts tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts`:
  - `Test Files  8 passed (8)`
  - `Tests  325 passed (325)`
- `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`:
  - Unavailable on Linux (exit 1: `Error: fault-injection model did not receive reminders_create`). Per `.github/workflows/swarm-ci.yml:572` (`# #3526：delegateRemindersCreateFaultInjection 依赖仅 Darwin 注册的 reminders_create`), this file is excluded on Linux CI and executed on the macOS CI lane.
- `npx eslint src/host/connectors/native/reminders.ts src/shared/i18n/hostConnectorCopy.ts src/host/tools/modules/connectors/remindersCreate.ts tests/unit/tools/modules/connectors/remindersCreate.test.ts tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`:
  - Exit 0 (0 errors, 0 warnings)
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs`:
  - `[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146`
  - `[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0`
  - `[host-chinese-error-ratchet] ✓ 等于基线，通过（未新增）`
  - `[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86`
  - `[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%`
  - `[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- `node scripts/check-copy.mjs`:
  - `[check-copy] ✓ 文案门通过` (scanned 1762 files, 0 new violations)
- `npm run gates:fast`:
  - Unavailable in this cloud sandbox: failed at `inputs` gate with `FAIL: private inputs missing` (`receipt=03941e8c-703d-41de-979a-bf7b46717641`, duration 81ms; all downstream gates `not-run`) because the sibling `code-agent-private-archive/eval` directory is not mounted and `NEO_EVAL_ANSWERS_DIR` is unset.
- Non-private `gates:fast` subchecks run directly (all exit 0):
  - `bash scripts/check-provider-symmetry.sh --quiet` -> exit 0
  - `[shell-fail-loud-lint] 扫描 48 个 .sh 文件，命中 0 处（基线上限 0）`
  - `[check-no-direct-app-exec] 扫描 486 个脚本，命中 19 处，其中白名单外 0 处`
  - `[shared-host-boundary] 扫描 2442 个目标源文件，违规 0 处`
  - `[user-visible-leak] PASS scanned 2442 files; 0 baseline hits`
  - `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0`
  - `bash scripts/check-hardcoded-models.sh --file ...` -> `✓ 检查通过，无违规` (all 3 changed `src/` files)
- File line counts (all < 1000 lines, no test-only exports):
  - `632 src/host/connectors/native/reminders.ts`
  - `392 src/shared/i18n/hostConnectorCopy.ts`
  - `368 src/host/tools/modules/connectors/remindersCreate.ts`
  - `825 tests/unit/tools/modules/connectors/remindersCreate.test.ts`
  - `279 tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`

## Acceptance self-check
- [x] `createReminder` passes title, notes (`body`), and reminder time (`remind me date`) atomically in `make new reminder with properties {...}` and reconciles dropped fields inside the script.
- [x] Post-timeout partial same-title reminder reports partial/unconfirmed creation clearly in `zh` and `en`, never says `"Nothing was created"`, and does not advise retry.
- [x] Post-timeout empty/no-match list reports uncertain outcome with late-write warning and no-blind-retry guidance; simulated late commit confirms only one reminder exists.
- [x] Real tool-module tests cover complete, partial, and empty post-timeout states with script spawn count assertions; reverse mutation captured red (`12 failed`) and restored to green (`79 passed`).
- [x] `awaiting_permission` flow untouched; `nativeAutomationPending.test.ts` and `noPromptProbes.static.test.ts` pass.
- [x] No schema edits, no `PROMPT_VERSION` edits, no test-only exports, all edited files < 1000 lines.

## 任务书缺什么、我假设了什么
1. **`due date` vs `remind me date`**: `reminders.ts` reads, creates, updates, and clears only `remind me date` (not `due date`; `clear_remind_at` only clears `remind me date`). I kept the atomic property set to `{name, body, remind me date}` rather than also writing `due date` to avoid inconsistent clear/read-back behavior.
2. **Preserving `set remind me date of newReminder to remindDate` for existing contract test**: `tests/unit/connectors/appleScriptDateLocale.test.ts:122` asserts that exact substring in the generated AppleScript. Placing it inside the `if rawRemindDate is missing value then` in-script fallback preserves that check without weakening the test while still setting `remind me date:remindDate` atomically at creation time.
3. **Keeping `NO_BASH_RETRY_ONCE_GUIDANCE` constant and non-timeout fallback**: `tests/unit/host/permissions/envAssist/noPromptProbes.static.test.ts:63` freezes the exact `NO_BASH_RETRY_ONCE_GUIDANCE` line in `remindersCreate.ts`. Keeping it for non-timeout, non-partial errors (such as `read_failed`) preserves that static contract and limits the behavioral change strictly to timeout and partial same-title states.
4. **Partial match definition**: Any active (incomplete) reminder with the same normalized title that is missing requested `notes` or `remind_at_ms` (or has differing notes/time) is treated as a partial match, preferring missing-field items when multiple same-title reminders exist.
5. **Cloud sandbox limitations**:
   - `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts` requires Darwin (`reminders_create` registration) and is skipped on Linux CI; it should run on the macOS CI lane.
   - `npm run gates:fast` requires `code-agent-private-archive/eval`, which is not mounted in this cloud sandbox; all non-private subchecks were run directly and passed.
   - Live macOS `Reminders.app` AppleScript execution could not be performed on Linux; macOS desktop verification remains pending.

---

## Rework r2 (2026-12-26)

- Base commit for r2: `bae8136494daefb6e0941445c134323c6c398e27` on `mq/fix-reminder-create-timeout-partial-dup` (updating PR #5437).
- Prompt receipt path (`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`): `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json` (unchanged; `PROMPT_VERSION` untouched).

### Gaps Closed in r2

1. **G1 (Acceptance ② — partial receipt title & preview)**:
   - Added `createUnconfirmed` (`创建提醒未确认` / `Reminder creation unconfirmed`) and `createUncertain` (`创建提醒结果不确定` / `Reminder creation uncertain`) to `src/shared/i18n/hostConnectorCopy.ts`.
   - Updated `buildRemindersCreateFailureResult` in `src/host/tools/modules/connectors/remindersCreate.ts` (`CreateFailureOutcome = 'failed' | 'unconfirmed' | 'partial' | 'uncertain'`) so partial and unconfirmed outcomes build `artifact.name` with `copy.createUnconfirmed` and matching `artifact.preview`, preserving list, title, missing fields, and no-retry guidance without `"创建提醒失败"` or `"Could not create reminder"`.
   - Confirmed failures (`!isAppleScriptFailure`, non-timeout `read_failed` / `not_authorized` / `not_found`) and `awaiting_permission` keep `copy.createFailed` and existing permission handling intact.
   - Covered in both `zh` and `en` in `tests/unit/tools/modules/connectors/remindersCreate.test.ts` and `tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`, asserting `artifact.name`, `artifact.preview`, zero failure-prefix leakage, and zero Han characters in `en`.

2. **G2 (Acceptance ③ — uncertain empty-lookup receipt & late commit)**:
   - Empty / no-match post-timeout lookups pass `outcome = 'uncertain'` to `buildRemindersCreateFailureResult`, producing `artifact.name` (`创建提醒结果不确定：<title>` / `Reminder creation uncertain: <title>`) and matching uncertain `artifact.preview` throughout (no `"创建提醒失败"`, `"Could not create reminder"`, or `"Nothing was created"`).
   - Asserted localized `artifact.name` and `artifact.preview` in `remindersCreate.test.ts` and `remindersCreate.realConnector.test.ts` (`zh` and `en`) alongside `flushLateCommit()`, one `create_reminder` invocation (`runAppleScript` count `2`), and one final timed item with notes.

3. **G3 (Acceptance ⑤ — production delegated execution path under controlled timeout injection)**:
   - **Web / Linux constraint**: On Linux (`process.platform === 'linux'`), `registerMigratedTools` (`src/host/tools/modules/index.ts:349`) intentionally does not register Darwin-only `reminders_create`, and neither a live LLM API key nor macOS `Reminders.app` is mounted in this Linux sandbox. Therefore, web UI could not invoke the Darwin tool live.
   - **Production delegated execution path exercised**: Updated `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts` to stub `process.platform` to `'darwin'` with `resetProtocolRegistry()` (matching existing Darwin-connector test conventions in `hostConnectorCopy.test.ts` and `nativeAutomationPending.test.ts`) so the real `executeDelegateTask` -> `SessionCommandCenter` -> `TaskManager` -> `AgentOrchestrator` -> `ToolExecutor` -> `remindersCreateModule` pipeline runs deterministically on Linux and macOS CI.
   - **Retry-prone model behavior**: The fault-injection `ModelRouter.prototype.inference` stub explicitly retries `reminders_create` if the tool result claims `"Nothing was created"` or advises `"at most retry reminders_create once"`, proving causally that our partial/uncertain tool output prevents duplicate creation (verified red under `origin/main` reverse mutation below, where the model issued a second `reminders_create` and created 2 reminders).
   - **Distinction**: All writes in `delegateRemindersCreateFaultInjection.test.ts` and `remindersCreate.realConnector.test.ts` use stubbed connector/AppleScript boundaries (`fakeRemindersConnector` / stubbed `runAppleScript`), not live macOS `Reminders.app`. Live macOS `Reminders.app` verification remains pending on a macOS host.

#### Raw Delegated Fault-Injection Traces (Scenarios C & D)

- **Scenario C (timed reminder with notes, timeout leaving a title-only partial item — stubbed connector)**:
  ```text
  CONNECTOR_TRACE ["create_reminder","list_reminders"]
  STORE_CONTENTS [{"id":"fault-partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}]
  RAW_ASSERTIONS_C {"toolCalls":["reminders_create"],"createReminderCalls":1,"listReminderCalls":1,"receipt":{"name":"创建提醒未确认：Submit Q1 budget report","preview":"创建提醒未确认：Submit Q1 budget report：创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","role":"receipt"},"store":[{"id":"fault-partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}],"terminalText":"[任务结果] Submit Q1｜已失败｜Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。 Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}
  ```
- **Scenario D (timed reminder with notes, timeout with empty immediate lookup + simulated late persistence — stubbed connector)**:
  ```text
  CONNECTOR_TRACE ["create_reminder","list_reminders"]
  STORE_CONTENTS []
  RAW_ASSERTIONS_D {"toolCalls":["reminders_create"],"createReminderCalls":1,"listReminderCalls":1,"receipt":{"name":"创建提醒结果不确定：Submit Q1 budget report","preview":"创建提醒结果不确定：Submit Q1 budget report：创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","role":"receipt"},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"fault-late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798362000000}],"terminalText":"[任务结果] Submit Q1｜已失败｜Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。 Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}
  ```

### Siblings

- **Inside `src/host/tools/modules/connectors/remindersCreate.ts`**:
  - `outcome = 'partial'` (same-title item missing time/notes or differing time/notes): uses `copy.createUnconfirmed` (`创建提醒未确认` / `Reminder creation unconfirmed`) and `partialMessage` preview. Covered in `remindersCreate.test.ts`, `remindersCreate.realConnector.test.ts`, and `delegateRemindersCreateFaultInjection.test.ts` Scenario C.
  - `outcome = 'uncertain'` (post-timeout empty / no-match reconcile lookup): uses `copy.createUncertain` (`创建提醒结果不确定` / `Reminder creation uncertain`) and `uncertainCreated` preview. Covered in `remindersCreate.test.ts`, `remindersCreate.realConnector.test.ts`, and `delegateRemindersCreateFaultInjection.test.ts` Scenario D.
  - `outcome = 'unconfirmed'` (sibling unconfirmed paths: reconcile `list_reminders` rejects at line 329, and 200-item `RECONCILE_LIMIT` truncation at line 346): updated to use `copy.createUnconfirmed` (`创建提醒未确认` / `Reminder creation unconfirmed`) and `copy.unconfirmed` preview so none of the unconfirmed paths assert failure. Covered in `remindersCreate.test.ts` and `delegateRemindersCreateFaultInjection.test.ts` Scenario B.
  - `outcome = 'failed'` (confirmed failures: non-AppleScript errors, `awaiting_permission`, and non-timeout AppleScript errors such as `read_failed` / `not_authorized` / `not_found`): intentionally preserved on `copy.createFailed` (`创建提醒失败` / `Could not create reminder`). Covered in `remindersCreate.test.ts`, `hostConnectorCopy.test.ts`, `nativeAutomationPending.test.ts`, and `toolDetailsConnectorFailure.test.tsx`.
- **Sibling native connector write modules audited (out of scope, no post-timeout reconcile loop)**:
  - `src/host/tools/modules/connectors/remindersUpdate.ts` (`reminders_update`): single AppleScript update, uses `copy.updateFailed`; untouched.
  - `src/host/tools/modules/connectors/remindersDelete.ts` (`reminders_delete`): single AppleScript delete, uses `copy.deleteFailed`; untouched.
  - `src/host/tools/modules/connectors/calendarCreateEvent.ts` (`calendar_create_event`): EventKit path (not AppleScript), uses `copy.createFailed`; untouched.
  - `src/host/tools/modules/connectors/mailDraft.ts` & `mailSend.ts`: Mail.app / SMTP queue-timeout and `waitForReply` semantics; untouched.

### Reverse Mutation (r2, restored via backup copy `mv`, no `git checkout`)

1. **Pre-r2 receipt baseline (`bae81364`)**:
   ```bash
   cp src/host/tools/modules/connectors/remindersCreate.ts /tmp/remindersCreate.r2.bak && \
   git show bae81364:src/host/tools/modules/connectors/remindersCreate.ts > src/host/tools/modules/connectors/remindersCreate.ts && \
   npx vitest run --maxWorkers=1 tests/unit/tools/modules/connectors/remindersCreate.test.ts tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts
   # restored via: mv /tmp/remindersCreate.r2.bak src/host/tools/modules/connectors/remindersCreate.ts
   ```
   Raw red lines:
   ```text
   REVERSE_R2_RECEIPT_EXIT=1
    Failed Tests 17
    FAIL  tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts > delegated reminders_create timeout fault injection > Scenario B: timeout plus failed listing tells the delegated child to stop and check Reminders
   AssertionError: expected '创建提醒失败：Pick up the dry cleaning' to be '创建提醒未确认：Pick up the dry cleaning' // Object.is equality
    FAIL  tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts > delegated reminders_create timeout fault injection > Scenario C: timeout leaving a title-only partial item discloses it, keeps unconfirmed receipt, and prevents model retry
   AssertionError: expected '创建提醒失败：Submit Q1 budget report' to be '创建提醒未确认：Submit Q1 budget report' // Object.is equality
    FAIL  tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts > delegated reminders_create timeout fault injection > Scenario D: timeout with empty lookup reports uncertain receipt, prevents retry, and late persistence leaves one timed item
   AssertionError: expected '创建提醒失败：Submit Q1 budget report' to be '创建提醒结果不确定：Submit Q1 budget report' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts > remindersCreateModule with real remindersConnector > reports a title-only partial reminder after timeout in zh without saying Nothing was created
   AssertionError: expected '创建提醒失败：Submit Q1 report' to be '创建提醒未确认：Submit Q1 report' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts > remindersCreateModule with real remindersConnector > reports a title-only partial reminder after timeout in en without saying Nothing was created
   AssertionError: expected 'Could not create reminder: Submit Q1 …' to be 'Reminder creation unconfirmed: Submit…' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts > remindersCreateModule with real remindersConnector > reports uncertain outcome on empty post-timeout list in zh and late commit yields one reminder
   AssertionError: expected '创建提醒失败：Submit Q1 report' to be '创建提醒结果不确定：Submit Q1 report' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts > remindersCreateModule with real remindersConnector > reports uncertain outcome on empty post-timeout list in en and late commit yields one reminder
   AssertionError: expected 'Could not create reminder: Submit Q1 …' to be 'Reminder creation uncertain: Submit Q…' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.test.ts > ... > sanitizes osascript timeout and reports uncertain outcome without retry-once guidance when list is empty
   AssertionError: expected '创建提醒失败：Ship PR' to be '创建提醒结果不确定：Ship PR' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.test.ts > ... > reports partial same-title reminder in en without Nothing was created
   AssertionError: expected 'Could not create reminder: Ship PR' to be 'Reminder creation unconfirmed: Ship PR' // Object.is equality
    FAIL  tests/unit/tools/modules/connectors/remindersCreate.test.ts > ... > reports uncertain timeout outcome in English without Nothing was created or Han chars
   AssertionError: expected 'Could not create reminder: Ship PR' to be 'Reminder creation uncertain: Ship PR' // Object.is equality
    Test Files  3 failed (3)
         Tests  17 failed | 66 passed (83)
   ```

2. **`origin/main` duplicate-retry baseline on delegated fault-injection harness**:
   ```bash
   cp src/host/tools/modules/connectors/remindersCreate.ts /tmp/remindersCreate.r2.bak && \
   git show origin/main:src/host/tools/modules/connectors/remindersCreate.ts > src/host/tools/modules/connectors/remindersCreate.ts && \
   npx vitest run --maxWorkers=1 tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts
   # restored via: mv /tmp/remindersCreate.r2.bak src/host/tools/modules/connectors/remindersCreate.ts
   ```
   Raw red lines (showing the model retried `reminders_create` and duplicated both partial and late-committing reminders):
   ```text
   REVERSE_MAIN_DUP_EXIT=1
   RAW_ASSERTIONS_C {"toolCalls":["reminders_create","reminders_create"],"createReminderCalls":2,"listReminderCalls":2,"receipt":{"name":"创建提醒失败：Submit Q1 budget report",...},"store":[{"id":"fault-partial-1",...},{"id":"fault-partial-2",...}],...}
   RAW_ASSERTIONS_D {"toolCalls":["reminders_create","reminders_create"],"createReminderCalls":2,"listReminderCalls":2,"receipt":{"name":"创建提醒失败：Submit Q1 budget report",...},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"fault-late-1",...},{"id":"fault-late-2",...}],...}
    Failed Tests 3
    FAIL  Scenario B: AssertionError: expected '创建提醒失败：Pick up the dry cleaning' to be '创建提醒未确认：Pick up the dry cleaning'
    FAIL  Scenario C: AssertionError: expected [ …(2) ] to have a length of 1 but got 2
    FAIL  Scenario D: AssertionError: expected [ …(2) ] to have a length of 1 but got 2
    Test Files  1 failed (1)
         Tests  3 failed | 1 passed (4)
   ```

3. **Restored rerun to green**:
   - `Test Files  10 passed (10)` / `Tests  335 passed (335)` (includes `remindersCreate.test.ts`, `remindersCreate.realConnector.test.ts`, `reminders.test.ts`, `delegateRemindersCreateFaultInjection.test.ts`, `appleScriptDateLocale.test.ts`, `nativeAutomationPending.test.ts`, `hostConnectorCopy.test.ts`, `nativeConnectorLocalizedTargets.test.ts`, `noPromptProbes.static.test.ts`, `toolDetailsConnectorFailure.test.tsx`)
   - Additional `gates-fast` `host-connector-copy` rule tests (`tests/unit/agent/messageProcessor.textClose.test.ts`, `tests/unit/cli/tui-app/events.test.ts`): `Test Files  2 passed (2)` / `Tests  27 passed (27)`

### Local Checks Summary (r2)

- `npm run typecheck`: exit 0 (`node node_modules/typescript7/bin/tsc --noEmit`)
- `npx vitest run --maxWorkers=2` (10 reminder/connector/delegate/permission/renderer files): `Test Files  10 passed (10)`, `Tests  335 passed (335)`
- `npx vitest run --maxWorkers=2 tests/unit/agent/messageProcessor.textClose.test.ts tests/unit/cli/tui-app/events.test.ts`: `Test Files  2 passed (2)`, `Tests  27 passed (27)`
- `npx eslint src/host/connectors/native/reminders.ts src/shared/i18n/hostConnectorCopy.ts src/host/tools/modules/connectors/remindersCreate.ts tests/unit/tools/modules/connectors/remindersCreate.test.ts tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`: exit 0 (0 errors, 0 warnings)
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs`:
  - `[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146` -> pass
  - `[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103` -> pass
- `node scripts/check-copy.mjs`: `[check-copy] ✓ 文案门通过` (scanned 1762 files)
- `npm run gates:fast`: failed at `inputs` gate in cloud sandbox (`FAIL: private inputs missing. receipt=e2339016-24f6-4656-b8de-a8d5888a6157` — `code-agent-private-archive/eval` not mounted; `NEO_EVAL_ANSWERS_DIR` unset). All non-private subchecks run directly and passed:
  - `bash scripts/check-provider-symmetry.sh --quiet` -> pass
  - `[shell-fail-loud-lint] 扫描 48 个 .sh 文件，命中 0 处（基线上限 0）` -> pass
  - `[check-no-direct-app-exec] 扫描 486 个脚本，命中 19 处，其中白名单外 0 处` -> pass
  - `[shared-host-boundary] 扫描 2442 个目标源文件，违规 0 处` -> pass
  - `[user-visible-leak] PASS scanned 2442 files; 0 baseline hits` -> pass
  - `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0` -> pass
  - `bash scripts/check-hardcoded-models.sh --file ...` -> `✓ 检查通过，无违规`
- File line counts (all < 1000 lines, no test-only exports):
  - `632 src/host/connectors/native/reminders.ts`
  - `398 src/shared/i18n/hostConnectorCopy.ts`
  - `379 src/host/tools/modules/connectors/remindersCreate.ts`
  - `874 tests/unit/tools/modules/connectors/remindersCreate.test.ts`
  - `304 tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`
  - `632 tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`

### r2 Acceptance Self-Check
- [x] G1: Partial reminder receipts use localized unconfirmed title (`创建提醒未确认` / `Reminder creation unconfirmed`) and matching preview in `zh` and `en`; confirmed failures and `awaiting_permission` untouched.
- [x] G2: Empty-lookup timeout receipts use localized uncertain title (`创建提醒结果不确定` / `Reminder creation uncertain`) and matching uncertain preview in `zh` and `en`, asserted alongside late persistence and single-item store count; sibling paths recorded in `Siblings`.
- [x] G3: Production delegated execution path (`delegateRemindersCreateFaultInjection.test.ts`) exercised with timed reminder + notes under partial and empty-lookup/late-commit timeout injection, capturing raw final reply, receipt, `create_reminder`/`list_reminders` trace, non-retry proof, and final store contents, with web/Darwin and stub-vs-live distinctions documented.
- [x] Reverse mutations captured raw red lines (`17 failed` on pre-r2 receipt baseline; `3 failed` with duplicate retries on `origin/main`) and restored from backup copy without `git checkout` to full green.

证据档位：static-contract + hermetic-protocol + fault-injection（云端 Linux 沙箱无 macOS `Reminders.app` 与实时 LLM API Key，真实桌面端 `Reminders.app` 验证与 PR CI 全量门待 macOS 宿主 / GitHub Actions 完成）。

---

## Rework r3 (2026-12-26)

- Base commit for r3: `3f26496466b3ac2360c3d069ebdd422cb0636084` on `mq/fix-reminder-create-timeout-partial-dup` (updating PR #5437).
- Prompt receipt path (`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`): `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json` (unchanged; `PROMPT_VERSION` untouched).
- Prompt change note updated: `docs/prompt-changes/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP.md`.

### Gap Closed in r3 (G1 — Acceptance ⑤ End-to-End Presentation Trace & Fix)

#### Root-Cause Trace (from `backgroundTaskResult` to User-Facing Reply)
1. **Why r2's G3 self-check missed the user-facing reply**:
   - In r2's `delegateRemindersCreateFaultInjection.test.ts`, the mocked `getDatabase()` returned `undefined` for `getDb()`, causing `createForegroundWake` (`src/host/services/commandCenter/foregroundWake.ts:191-208`) to log `Foreground wake skipped: queued-input database unavailable` and defer indefinitely. The test only inspected the internal `metadata.backgroundTaskResult` system message (`INTERNAL_SYSTEM_METADATA_KEYS` in `src/shared/contract/systemEventRegistry.ts:87`).
2. **Every surface where Scenarios C & D previously showed false failure or leaked internal guidance**:
   - `backgroundRunOutcome.ts` (`resolveBackgroundRunTerminal`): saw `deliveryFailure === 'write_failed'`; when the delegated child echoed tool output, `data.error` echoed raw English model instructions (`Do not work around this by running osascript...`); when a realistic child emitted `<<TASK_OUTCOME>>{"status":"failed"}`, `data.error` collapsed to generic `"未能完成"` (`formatSessionTaskOutcomeNotDone`), dropping missing fields in C and late-write uncertainty in D.
   - `sessionCommandTaskRestartRecovery.ts` (`buildSessionTaskResultMessage`): formatted `[任务结果] Submit Q1｜已失败｜...` with `metadata.backgroundTaskResult.status = 'failed'` even when the write was unconfirmed/uncertain or landed late in D.
   - `terminalResultProjection.ts` (`projectTerminalResult`): emitted a user-visible `backgroundTaskStopped` system message (`USER_VISIBLE_SYSTEM_EVENT_REGISTRY.backgroundTaskStopped`) carrying that leaked/failed error text (and in English UI, `resolveStoppedTaskOutcome` fell through to `describeSubagentStopReason`, wrapping English copy in Chinese `"你可以回复「继续」让它重试"`).
   - `foregroundWake.ts`: for `status === 'failed'`, `wakePrompt` told the foreground model `"后台任务 ... 已失败 ... 结局以「已失败」为准：汇报时也要说明这个任务没有完成"`, causing the user-facing reply to falsely report failure.
   - `DelegationHeader` / `DelegationReceipt` (`delegationPresentation.ts`, `agentFailureCopy.ts`, `DelegationReceipt.tsx`): rendered `"{name} · 没有完成"` / `"{name} · didn't finish"` in danger red with an active **Retry** button that could create duplicate reminders.

#### Shared Presentation Fix Implemented
1. `src/shared/constants/agent.ts`: Added `BACKGROUND_TASK_WRITE_UNCONFIRMED = 'WRITE_UNCONFIRMED'`.
2. `src/host/tools/modules/connectors/remindersCreate.ts`: Attached `createOutcome: outcome` to `meta` for non-confirmed failure outcomes (`partial` / `uncertain` / `unconfirmed`); confirmed failures and `awaiting_permission` leave `createOutcome` unset.
3. `src/host/task/backgroundRunOutcome.ts`: Added `resolveUnconfirmedReminderCreate(messages)` so when the latest write/execute failure is a `reminders_create` call with `createOutcome: 'partial' | 'uncertain'` and a localized `userMessage` (and no `handback` / later successful write), `resolveBackgroundRunTerminal` emits `error: unconfirmedReminder.userMessage` and `unconfirmedWriteOutcome: 'partial' | 'uncertain'`, preventing raw internal English instructions or generic `"未能完成"` from reaching downstream surfaces.
4. `src/host/services/commandCenter/sessionTaskOutcomeFields.ts`: Forwarded `unconfirmedWriteOutcome` via `readOutcomeFields` and added typed reader `readTaskUnconfirmedWriteOutcome`.
5. `src/host/services/commandCenter/sessionTaskStopConclusion.ts`: Recognized localized unconfirmed reminder creation details (`zh`/`en`) so `resolveStoppedTaskOutcome` never rewrites English copy into Chinese retry advice.
6. `src/host/services/commandCenter/sessionCommandTaskProjection.ts`: Marked ledger failures with `reason: BACKGROUND_TASK_WRITE_UNCONFIRMED` when `unconfirmedWriteOutcome` is present.
7. `src/host/services/commandCenter/sessionCommandTaskRestartRecovery.ts` & `src/host/services/commandCenter/terminalResultProjection.ts`: Projected `backgroundTaskResult` with `status: 'unverified'` (`｜未核实｜` / `| not verified |`) and the clean localized `userMessage` (also preserved across deferred restart markers), and skipped emitting a redundant `backgroundTaskStopped` error note since foreground wake owns the user-facing reply.
8. `src/host/services/commandCenter/foregroundWakeFixedReply.ts` & `src/host/services/commandCenter/foregroundWake.ts`: Extracted fixed-reply delivery into `foregroundWakeFixedReply.ts` (keeping `foregroundWake.ts` at 936 lines < 1000) and delivered the clean localized `role: 'assistant'` reply directly via `manager.deliverForegroundReply` (`id: session-write-unconfirmed-${task.id}`) for `unconfirmedWriteOutcome`, never starting a second wake LLM turn told `"已失败"`.
9. `src/renderer/i18n/delegationReceipt.ts`, `src/renderer/utils/agentFailureCopy.ts`, `src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts`, `src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt.tsx`, `src/renderer/utils/backgroundReceiptProjection.ts`: Rendered `BACKGROUND_TASK_WRITE_UNCONFIRMED` delegation cards with localized unconfirmed headline (`{name} · 未确认` / `{name} · unconfirmed`), warning tone (`text-badge-warning`), hidden blind Retry button (`retryUnavailable: true`, keeping View details), and preserved the final visible `assistant_text` reply in `projectBackgroundReceipts`.
10. **Preserved controls**: Confirmed failures (`read_failed`, `not_found`, `not_authorized`, non-AppleScript errors) and `awaiting_permission` flows keep `backgroundTaskResult.status === 'failed'` (`｜已失败｜`), `createFailed` receipt titles, `backgroundTaskStopped`, danger tone, and Retry actions untouched.

### Final Presentation Traces (Separate from Deterministic Retry Harness)

- **Environment constraint**: On Linux (`process.platform === 'linux'`), `registerMigratedTools` does not register Darwin-only `reminders_create`, and no live LLM API key or macOS `Reminders.app` is mounted in the cloud sandbox. Therefore, we drove the full production delegated pipeline through final presentation (`executeDelegateTask` -> `SessionCommandCenter` -> `TaskManager` -> `AgentOrchestrator` -> `ToolExecutor` -> `remindersCreateModule` -> `backgroundRunOutcome` -> `projectTerminalResult` -> `createForegroundWake` -> `deliverForegroundReply` -> `projectTurns` + `projectBackgroundReceipts` + `deriveDelegationPresentation`) in dedicated `tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts` (kept strictly separate from the deterministic retry-prevention harness in `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`), plus real DOM assertions on `DelegationHeader` and `DelegationReceipt` in `tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx`.

- **Scenario C — `zh` (timed reminder with notes, timeout leaving title-only partial item; realistic structured child reply)**:
  ```text
  FINAL_PRESENTATION_C_ZH {"locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_1a1a986493817cb3","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T00:20:15.624Z","sessionId":"presentation-c-zh","name":"创建提醒未确认：Submit Q1 budget report","mimeType":"text/markdown","contentLength":130,"preview":"创建提醒未确认：Submit Q1 budget report：创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。"},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","status":"unverified"},"finalAssistantReply":"创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","projectedVisibleReply":"创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。"},"store":[{"id":"partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}]}
  ```
- **Scenario C — `en`**:
  ```text
  FINAL_PRESENTATION_C_EN {"locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_547fc3f12d6c7aa7","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T00:20:15.938Z","sessionId":"presentation-c-en","name":"Reminder creation unconfirmed: Submit Q1 budget report","mimeType":"text/markdown","contentLength":282,"preview":"Reminder creation unconfirmed: Submit Q1 budget report: Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate."},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","status":"unverified"},"finalAssistantReply":"Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","projectedVisibleReply":"Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate."},"store":[{"id":"partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}]}
  ```
- **Scenario D — `zh` (timed reminder with notes, timeout with empty immediate lookup + simulated late commit)**:
  ```text
  FINAL_PRESENTATION_D_ZH {"locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_469fd7d46edfd7db","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T00:20:16.176Z","sessionId":"presentation-d-zh","name":"创建提醒结果不确定：Submit Q1 budget report","mimeType":"text/markdown","contentLength":91,"preview":"创建提醒结果不确定：Submit Q1 budget report：创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。"},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","status":"unverified"},"finalAssistantReply":"创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","projectedVisibleReply":"创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。"},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}]}
  ```
- **Scenario D — `en`**:
  ```text
  FINAL_PRESENTATION_D_EN {"locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_44114bc5121795c1","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T00:20:16.422Z","sessionId":"presentation-d-en","name":"Reminder creation uncertain: Submit Q1 budget report","mimeType":"text/markdown","contentLength":221,"preview":"Reminder creation uncertain: Submit Q1 budget report: Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly."},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","status":"unverified"},"finalAssistantReply":"Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","projectedVisibleReply":"Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly."},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}]}
  ```
- **Separate deterministic retry-prevention harness (`tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`, 4/4 passed)**:
  ```text
  RAW_ASSERTIONS_C {"toolCalls":["reminders_create"],"createReminderCalls":1,"listReminderCalls":1,"receipt":{"name":"创建提醒未确认：Submit Q1 budget report","preview":"创建提醒未确认：Submit Q1 budget report：创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","role":"receipt"},"store":[{"id":"fault-partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}],"terminalText":"[任务结果] Submit Q1｜未核实｜创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。"}
  RAW_ASSERTIONS_D {"toolCalls":["reminders_create"],"createReminderCalls":1,"listReminderCalls":1,"receipt":{"name":"创建提醒结果不确定：Submit Q1 budget report","preview":"创建提醒结果不确定：Submit Q1 budget report：创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","role":"receipt"},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"fault-late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}],"terminalText":"[任务结果] Submit Q1｜未核实｜创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。"}
  ```

### Reverse Mutation at Final Presentation Boundaries (r3, restored via backup copy `mv`, no `git checkout`)

1. **Host final presentation boundary (`src/host/task/backgroundRunOutcome.ts` reverted to pre-r3 `3f264964`)**:
   ```bash
   cp src/host/task/backgroundRunOutcome.ts /tmp/backgroundRunOutcome.r3.bak && \
   git show 3f264964:src/host/task/backgroundRunOutcome.ts > src/host/task/backgroundRunOutcome.ts && \
   npx vitest run --maxWorkers=1 tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts
   # restored via: mv /tmp/backgroundRunOutcome.r3.bak src/host/task/backgroundRunOutcome.ts
   ```
   Raw red output:
   ```text
   REV_HOST_EXIT=1
    Failed Tests 5
    Test Files  1 failed (1)
         Tests  5 failed | 2 passed (7)
   ```
2. **Renderer delegation card presentation boundary (`src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts` reverted to pre-r3 `3f264964`)**:
   ```bash
   cp src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts /tmp/delegationPresentation.r3.bak && \
   git show 3f264964:src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts > src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts && \
   npx vitest run --maxWorkers=1 tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx
   # restored via: mv /tmp/delegationPresentation.r3.bak src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts
   ```
   Raw red output:
   ```text
   REV_UI_EXIT=1
    Failed Tests 4
    AssertionError: expected undefined to be true // Object.is equality
    AssertionError: expected undefined to be true // Object.is equality
    Test Files  1 failed (1)
         Tests  4 failed | 1 passed (5)
   ```
3. **Restored rerun to green**:
   - Full 16-file vitest suite (`remindersCreate.test.ts`, `remindersCreate.realConnector.test.ts`, `reminders.test.ts`, `delegateRemindersCreateFaultInjection.test.ts`, `delegateRemindersCreateFinalPresentation.test.ts`, `delegationReceipt.unconfirmedWrite.test.tsx`, `delegationReceipt.test.tsx`, `toolDetailsConnectorFailure.test.tsx`, `backgroundRunOutcome.test.ts`, `foregroundWake.test.ts`, `reapedSystemPromptReply.test.ts`, `approvedDeleteSingleSentenceReply.test.ts`, `turnScaffoldTagRegistryGate.test.ts`, `appleScriptDateLocale.test.ts`, `nativeAutomationPending.test.ts`, `noPromptProbes.static.test.ts`):
     - `Test Files  16 passed (16)`
     - `Tests  489 passed (489)`

### Local Checks Summary (r3)

- `npm run typecheck`: exit 0 (`node node_modules/typescript7/bin/tsc --noEmit`, 0 errors)
- `npx vitest run --maxWorkers=2` (16 affected unit, integration, and renderer files): `Test Files  16 passed (16)`, `Tests  489 passed (489)`
- `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/swarm-chain.spec.ts tests/e2e/workbench-overview-preview-first.spec.ts` (after `node scripts/verify-browser-runtime.mjs` + `npm rebuild node-pty` for Linux x64): `6 passed (1.7m)`
- `npx eslint <18 changed/new files>`: exit 0 (0 errors, 1 pre-existing warning on `__NEO_PROMPT_VERSION__` in `src/shared/constants/agent.ts:12`)
- `node scripts/host-chinese-error-ratchet.mjs`: `[host-chinese-error-ratchet] 中文 error 字面量 current=146 baseline=146` -> pass
- `node scripts/attention-budget-ratchet.mjs`: `[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103` -> pass
- `node scripts/check-copy.mjs`: `[check-copy] ✓ 文案门通过` (scanned 1762 files)
- `node scripts/tsc-tests-ratchet.mjs`: `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0` -> pass
- `node scripts/ci/shared-host-boundary.mjs`: `[shared-host-boundary] 扫描 2442 个目标源文件，违规 0 处` -> pass
- `node scripts/ci/user-visible-leak.mjs`: `[user-visible-leak] PASS scanned 2442 files; 0 baseline hits` -> pass
- `bash scripts/check-provider-symmetry.sh --quiet`: exit 0
- `node scripts/shell-fail-loud-lint.mjs`: `扫描 48 个 .sh 文件，命中 0 处（基线上限 0）` -> pass
- `node scripts/ci/check-no-direct-app-exec.mjs`: `扫描 486 个脚本，命中 19 处，其中白名单外 0 处` -> pass
- `bash scripts/check-hardcoded-models.sh --file <10 changed src files>`: `✓ 检查通过，无违规`
- `npm run gates:fast`: unavailable in cloud sandbox — failed at `inputs` gate (`FAIL: private inputs missing. receipt=51418c66-c222-47ef-96b8-511f44187021`, sibling `code-agent-private-archive/eval` not mounted and `NEO_EVAL_ANSWERS_DIR` unset). Full authoritative gates pending GitHub Actions CI.
- File line counts (every edited/new file strictly < 1000 lines, zero test-only exports):
  - `345 src/shared/constants/agent.ts`
  - `380 src/host/tools/modules/connectors/remindersCreate.ts`
  - `402 src/host/task/backgroundRunOutcome.ts`
  - `69 src/host/services/commandCenter/sessionTaskOutcomeFields.ts`
  - `158 src/host/services/commandCenter/sessionTaskStopConclusion.ts`
  - `64 src/host/services/commandCenter/sessionCommandTaskProjection.ts`
  - `600 src/host/services/commandCenter/sessionCommandTaskRestartRecovery.ts`
  - `244 src/host/services/commandCenter/terminalResultProjection.ts`
  - `936 src/host/services/commandCenter/foregroundWake.ts`
  - `130 src/host/services/commandCenter/foregroundWakeFixedReply.ts`
  - `64 src/renderer/i18n/delegationReceipt.ts`
  - `117 src/renderer/utils/agentFailureCopy.ts`
  - `400 src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts`
  - `261 src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt.tsx`
  - `185 src/renderer/utils/backgroundReceiptProjection.ts`
  - `638 tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`
  - `712 tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts`
  - `215 tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx`

### r3 Acceptance Self-Check
- [x] Traced Scenarios C and D from `backgroundTaskResult` all the way to the user-facing reply and delegation card UI, fixed every layer that emitted `已失败` / `没有完成` / blind Retry / internal English instructions, and proved confirmed failures and `awaiting_permission` are preserved.
- [x] Captured raw final visible replies (`zh` and `en`), receipts, `backgroundTaskResult`, `delegationPresentation`, create/list counts (`1`/`1`), and final stores (C partial item; D empty -> 1 complete timed item after late commit) through the production delegated pipeline, strictly separate from the deterministic retry-prevention test.
- [x] Added final-presentation regressions at both host (`delegateRemindersCreateFinalPresentation.test.ts`) and renderer (`delegationReceipt.unconfirmedWrite.test.tsx`) boundaries, ran reverse mutations restored from backup copies (`mv`), and verified green rerun + Playwright E2E + all non-private local gates.

证据档位：static-contract + hermetic-protocol + fault-injection（云端 Linux 沙箱已跑通生产委派链路至最终呈现投影与 Playwright Web E2E，因无 macOS `Reminders.app` 与实时 LLM API Key，真实桌面端 `Reminders.app` 验证与 PR CI 全量门待 macOS 宿主 / GitHub Actions 完成）。

---

## Rework r4 (2026-12-26)

- Base commit for r4: `a83e7433a96b3ed537d13631a043fa67c2f334d4` on `mq/fix-reminder-create-timeout-partial-dup` (updating PR #5437).
- Prompt receipt path (`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`): `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json` (unchanged; `PROMPT_VERSION` untouched; queue gate handles `eval:prompt-gate` receipt generation).
- Prompt change note updated: `docs/prompt-changes/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP.md`.

### Gap Closed in r4 (Acceptance ⑤ — B1 & B2 `unconfirmed` Timeout Outcomes)

#### Complete Post-Timeout Outcome Trace Table (`remindersCreate.ts` → Delegated Final Presentation & Card)

Every possible outcome `remindersCreate.ts` can return after `create_reminder` times out (plus preserved neighbor controls) traced end-to-end:

| Outcome value (`remindersCreate.ts`) | `backgroundRunOutcome.ts` | `sessionTaskOutcomeFields.ts` | Receipt title (`meta.artifact.name`) | Final reply (`role: 'assistant'`) | Card headline (`DelegationHeader`) | Card actions (`DelegationReceipt`) |
|---|---|---|---|---|---|---|
| Reconciled match (`ok: true`, `reconciled = true`, no `createOutcome`) | `task_completed` (normal completion) | No `unconfirmedWriteOutcome` | `zh`: `已创建提醒：<title>` / `en`: `Reminder already exists: <title>` | Normal foreground completion reply confirming reminder exists | `{name} · 已完成` / `{name} · finished` | None (completed) |
| `'unconfirmed'` — **B1** (`list_reminders` rejects after timeout) | `resolveUnconfirmedReminderCreate` via shared `parseUnconfirmedWriteOutcome` → `task_error` with `unconfirmedWriteOutcome: 'unconfirmed'` & clean localized `userMessage` | `parseUnconfirmedWriteOutcome` preserves `'unconfirmed'` → `BACKGROUND_TASK_WRITE_UNCONFIRMED` & `backgroundTaskResult.status = 'unverified'` | `zh`: `创建提醒未确认：<title>` / `en`: `Reminder creation unconfirmed: <title>` | `zh`: `创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。` / `en`: `Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.` | `{name} · 未确认` / `{name} · unconfirmed` | `查看详情` / `View details` only (**no Retry**) |
| `'unconfirmed'` — **B2** (`list_reminders` returns `>= 200` items with no match) | Same shared `parseUnconfirmedWriteOutcome` path → `unconfirmedWriteOutcome: 'unconfirmed'` | Same shared `parseUnconfirmedWriteOutcome` path → `BACKGROUND_TASK_WRITE_UNCONFIRMED` & `status = 'unverified'` | `zh`: `创建提醒未确认：<title>` / `en`: `Reminder creation unconfirmed: <title>` | `zh`: `创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。` / `en`: `Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.` | `{name} · 未确认` / `{name} · unconfirmed` | `查看详情` / `View details` only (**no Retry**) |
| `'partial'` — **C** (same-title item missing time/notes or mismatched) | Same shared `parseUnconfirmedWriteOutcome` path → `unconfirmedWriteOutcome: 'partial'` | Same shared `parseUnconfirmedWriteOutcome` path → `BACKGROUND_TASK_WRITE_UNCONFIRMED` & `status = 'unverified'` | `zh`: `创建提醒未确认：<title>` / `en`: `Reminder creation unconfirmed: <title>` | Localized `partialCreated(list, title, reasons)` naming list, title, and missing/differing fields without retry | `{name} · 未确认` / `{name} · unconfirmed` | `查看详情` / `View details` only (**no Retry**) |
| `'uncertain'` — **D** (`timeout` + `< 200` items, no match/partial) | Same shared `parseUnconfirmedWriteOutcome` path → `unconfirmedWriteOutcome: 'uncertain'` | Same shared `parseUnconfirmedWriteOutcome` path → `BACKGROUND_TASK_WRITE_UNCONFIRMED` & `status = 'unverified'` | `zh`: `创建提醒结果不确定：<title>` / `en`: `Reminder creation uncertain: <title>` | Localized `uncertainCreated` noting write may finish late, check Reminders, no blind retry | `{name} · 未确认` / `{name} · unconfirmed` | `查看详情` / `View details` only (**no Retry**) |
| *Neighbor*: `'failed'` (non-timeout `read_failed` / `not_found` / non-AppleScript error, no `createOutcome`) | Normal `task_error` (`unconfirmedWriteOutcome` unset) | `unconfirmedWriteOutcome` unset → `session_command_task_failed` & `status = 'failed'` | `zh`: `创建提醒失败：<title>` / `en`: `Could not create reminder: <title>` | Normal failed stop note / wake path | `{name} · 没有完成` / `{name} · didn't finish` | `重试` / `Retry` + `查看详情` / `View details` (preserved) |
| *Neighbor*: `awaiting_permission` / `not_authorized` (permission-pending & permission-denied) | Explicitly excluded (`code === 'not_authorized' \|\| 'awaiting_permission' \|\| 'PERMISSION_DENIED'`) → normal failure / env-assist blocker path | `unconfirmedWriteOutcome` unset → `status = 'failed'` | `awaiting_permission`: `创建提醒失败：<title>` / `not_authorized`: env-assist blocker (`EnvBlockedError`) | Unchanged permission guidance / env-assist flow | `{name} · 没有完成` / `{name} · didn't finish` | Existing failure / env-assist actions (preserved) |

Zero timeout outcomes are dropped: every branch of `executeRemindersCreate` after `described.code === 'timeout'` either reconciles to `ok: true` or emits one of `'unconfirmed' | 'partial' | 'uncertain'`, all parsed by the single shared predicate `parseUnconfirmedWriteOutcome`.

#### Changes Made in r4
1. **Single shared type & predicate**:
   - `src/host/services/commandCenter/sessionTaskOutcomeFields.ts`: Expanded `UnconfirmedWriteOutcome` to `'unconfirmed' | 'partial' | 'uncertain'` and exported `parseUnconfirmedWriteOutcome`.
   - `src/host/tools/modules/connectors/remindersCreate.ts`: Derived `CreateFailureOutcome = 'failed' | UnconfirmedWriteOutcome` from the shared type.
   - `src/host/task/backgroundRunOutcome.ts`: Removed the duplicate local union and switched `resolveUnconfirmedReminderCreate` to `parseUnconfirmedWriteOutcome`, plus explicitly excluded permission codes (`not_authorized`, `awaiting_permission`, `PERMISSION_DENIED`) so permission-denied flows are never hijacked even when both `create_reminder` and `list_reminders` fail with `-1743`.
   - `src/host/services/commandCenter/sessionTaskStopConclusion.ts` & `src/host/services/commandCenter/sessionCommandTaskRestartRecovery.ts`: Included `copy.unconfirmed` in `isUnconfirmedReminderCreateDetail` and preserved `BACKGROUND_TASK_WRITE_UNCONFIRMED` in restart-recovery ledger backfill.
2. **Localized copy & renderer surfaces (`zh` and `en`)**:
   - `src/shared/i18n/hostConnectorCopy.ts`: Updated `reminders.unconfirmed` (`zh`: `创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。`; `en`: `Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.`).
   - `src/renderer/i18n/delegationReceipt.ts`: Added `unconfirmed` badge label (`未确认` / `Unconfirmed`) and `unconfirmedDetail` fallback copy (`zh` / `en`).
   - `src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts`, `DelegationReceipt.tsx`, `index.tsx`, and `src/renderer/components/features/expert/SessionMemberBar.tsx`:
     - Handed-off unconfirmed receipts display `unconfirmed` rather than `failed` (`执行失败` / `Not completed`), suppress red `toolFailure` rows, and keep `receiptFailureCopy` on localized unconfirmed text (falling back to `delegationReceipt.unconfirmedDetail` instead of generic `"Task failed"` if UI switches to English while holding CJK text).
     - Unconfirmed cards render an amber warning border (`border-badge-warning`) and `!` warning icon (`unconfirmed-warning-icon`) instead of a red error cross `✗`.
     - `SessionMemberBar` renders `未确认` / `Unconfirmed` instead of `失败` / `Failed` for `BACKGROUND_TASK_WRITE_UNCONFIRMED` rows (caught during screenshot self-check below).
3. **Regressions added**:
   - `tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts`: Added B1 (`list_fails_then_late_commit`) and B2 (`list_truncated_then_late_commit`) in `zh` and `en` with timed reminder + notes and simulated late write, plus `confirmed_reconciled` and `not_authorized` neighbor tests (kept separate from child-guidance assertions in `delegateRemindersCreateFaultInjection.test.ts`).
   - `tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx`: Added B1 and B2 card regressions (`zh`/`en`), handed-off badge test, cross-locale fallback test, and `en` confirmed-failure control.
   - `tests/unit/tools/modules/connectors/remindersCreate.test.ts` & `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`: Asserted `createOutcome: 'unconfirmed'`, localized `userMessage` (`zh`/`en`), and clean `｜未核实｜` terminal projection on Scenario B while keeping child error-guidance assertions intact.
   - `tests/e2e/reminder-unconfirmed-card.spec.ts`: Added controlled web fixture Playwright E2E spec verifying the unconfirmed card and member bar in `zh` and `en` and capturing screenshots.

### Raw Traces for B1 and B2 (Stubbed Connector — Not Live macOS Reminders)

> Note: All connector writes below use stubbed `fakeRemindersConnector` / `runAppleScript` boundaries in this Linux cloud sandbox, not live macOS `Reminders.app`.

- **Host Final Presentation — Scenario B1 (`zh` & `en`, reconcile `list_reminders` fails, stubbed write lands late)**:
  ```text
  FINAL_PRESENTATION_B1_ZH {"scenario":"B1","locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_bc9a0f1b53759f34","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T03:50:12.342Z","sessionId":"presentation-b1-zh","name":"创建提醒未确认：Submit Q1 budget report","mimeType":"text/markdown","contentLength":74,"preview":"创建提醒未确认：Submit Q1 budget report：创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 Creation could not be confirmed because listing reminders failed; do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","status":"unverified"},"finalAssistantReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","projectedVisibleReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。"},"totalStoreBeforeLateCommit":0,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":1,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}]}
  FINAL_PRESENTATION_B1_EN {"scenario":"B1","locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_63569775981d1867","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T03:50:12.656Z","sessionId":"presentation-b1-en","name":"Reminder creation unconfirmed: Submit Q1 budget report","mimeType":"text/markdown","contentLength":174,"preview":"Reminder creation unconfirmed: Submit Q1 budget report: Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders did not respond in time (timeout). The result could not be confirmed; check Reminders before retrying, and do not retry blindly. Creation could not be confirmed because listing reminders failed; do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","status":"unverified"},"finalAssistantReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","projectedVisibleReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly."},"totalStoreBeforeLateCommit":0,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":1,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}]}
  ```
- **Host Final Presentation — Scenario B2 (`zh` & `en`, reconcile `list_reminders` hits 200-item limit with no match, stubbed write lands late)**:
  ```text
  FINAL_PRESENTATION_B2_ZH {"scenario":"B2","locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_bc9a0f1b53759f34","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T03:50:12.938Z","sessionId":"presentation-b2-zh","name":"创建提醒未确认：Submit Q1 budget report","mimeType":"text/markdown","contentLength":74,"preview":"创建提醒未确认：Submit Q1 budget report：创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 Creation could not be confirmed because the list returned 200 reminders (may be truncated); do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","status":"unverified"},"finalAssistantReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","projectedVisibleReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。"},"totalStoreBeforeLateCommit":200,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":201,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}]}
  FINAL_PRESENTATION_B2_EN {"scenario":"B2","locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_63569775981d1867","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T03:50:13.209Z","sessionId":"presentation-b2-en","name":"Reminder creation unconfirmed: Submit Q1 budget report","mimeType":"text/markdown","contentLength":174,"preview":"Reminder creation unconfirmed: Submit Q1 budget report: Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders did not respond in time (timeout). The result could not be confirmed; check Reminders before retrying, and do not retry blindly. Creation could not be confirmed because the list returned 200 reminders (may be truncated); do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","status":"unverified"},"finalAssistantReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","projectedVisibleReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly."},"totalStoreBeforeLateCommit":200,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":201,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798448400000}]}
  ```
- **Card DOM Assertions — Scenarios B1 & B2 (`tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx`)**:
  ```text
  CARD_B1_ZH {"headline":"助手 · 未确认","detail":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","actions":["查看详情"]}
  CARD_B1_EN {"headline":"Create a reminder · unconfirmed","detail":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","actions":["View details"]}
  CARD_B2_ZH {"headline":"助手 · 未确认","detail":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","actions":["查看详情"]}
  CARD_B2_EN {"headline":"Create a reminder · unconfirmed","detail":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","actions":["View details"]}
  ```
- **Separate Child-Guidance Harness (`tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`)**:
  ```text
  RAW_ASSERTIONS_B {"createReminderCalls":1,"bashCalls":0,"receipt":{"name":"创建提醒未确认：Pick up the dry cleaning","preview":"创建提醒未确认：Pick up the dry cleaning：创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","role":"receipt"},"terminalText":"[任务结果] dry cleaning｜未核实｜创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。"}
  ```

### Reverse Mutation (r4, restored from backup copies via `mv`, no `git checkout`)

1. **Host regression reverse mutation** (`backgroundRunOutcome.ts`, `sessionTaskOutcomeFields.ts`, `hostConnectorCopy.ts` reverted to pre-r4 `a83e7433`, then restored via `mv /tmp/*.r4.bak`):
   ```text
   REV_HOST_R4_EXIT=1
        × Scenario B1 (list_fails_then_late_commit, zh): projects unconfirmed outcome without false failure, internal guidance, or duplicate creation after late write 10012ms
        × Scenario B1 (list_fails_then_late_commit, en): projects unconfirmed outcome without false failure, internal guidance, or duplicate creation after late write 10028ms
        × Scenario B2 (list_truncated_then_late_commit, zh): projects unconfirmed outcome without false failure, internal guidance, or duplicate creation after late write 10033ms
        × Scenario B2 (list_truncated_then_late_commit, en): projects unconfirmed outcome without false failure, internal guidance, or duplicate creation after late write 10010ms
   ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯
    Test Files  1 failed (1)
         Tests  4 failed | 9 passed (13)
   ```
2. **Card regression reverse mutation** (`hostConnectorCopy.ts`, `delegationReceipt.ts`, `delegationPresentation.ts`, `DelegationReceipt.tsx` reverted to pre-r4 `a83e7433`, then restored via `mv /tmp/*.card.r4.bak`):
   ```text
   REV_CARD_R4_EXIT=1
   ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 7 ⎯⎯⎯⎯⎯⎯⎯
    FAIL  tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx > ... > renders Scenario B1/B2 ... (zh)
   AssertionError: expected '请先查看提醒事项，确认提醒是否已保存，再决定是否重试。' to contain '创建结果未确认'
    FAIL  tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx > ... > renders Scenario B1/B2 ... (en)
   AssertionError: expected 'Check Reminders to see whether the reminder was saved before retrying.' to contain 'Creation result is unconfirmed'
    FAIL  tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx > ... > projects handed-off unconfirmed receipt status as Unconfirmed rather than Not completed (zh)
   AssertionError: expected '执行失败' to be undefined // Object.is equality
    FAIL  tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx > ... > projects handed-off unconfirmed receipt status as Unconfirmed rather than Not completed (en)
   AssertionError: expected 'Not completed' to be undefined // Object.is equality
    FAIL  tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx > ... > falls back to English renderer unconfirmed copy if host message is CJK when UI switches to English
   AssertionError: expected 'The cause of the failure is not yet known...' to be undefined // Object.is equality
    Test Files  1 failed (1)
         Tests  7 failed | 6 passed (13)
   ```
3. **Restored rerun to green**:
   ```text
    Test Files  2 passed (2)
         Tests  26 passed (26)
   ```

### Controlled Web Fixture Screenshot Self-Check (`tests/e2e/reminder-unconfirmed-card.spec.ts`)

- Executed against the real built web server (`dist/web/webServer.cjs` + freshly built Vite renderer) in headless Chromium with synthetic fixture data (synthetic account `本地测试账号` / `Test account`, no personal paths, tokens, or real user data).
- DOM telemetry logged before screenshots:
  ```text
  [reminder-unconfirmed-card] zh headline="创建提醒：提交 Q1 预算报告 · 未确认" detail="创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。" retryCount=0
  [reminder-unconfirmed-card] en headline="Create reminder: Submit Q1 budget report · unconfirmed" detail="Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly." retryCount=0
  ```
- **Visual inspection result**:
  - Pass 1 screenshot review caught that the bottom `SessionMemberBar` chip still showed `1 个代理 · 失败 · Q1 预算报告 ›` / `1 agent · Failed · Submit Q1 ›` next to the unconfirmed card. Fixed `SessionMemberBar.tsx` to format `BACKGROUND_TASK_WRITE_UNCONFIRMED` rows with `t.chat.delegationReceipt.unconfirmed`.
  - Pass 2 screenshots (`reminder-unconfirmed-card-zh.png` and `reminder-unconfirmed-card-en.png`, inspected visually) confirmed:
    - Amber warning left border and amber `!` icon (no red `✗`).
    - Headline: `创建提醒：提交 Q1 预算报告 · 未确认` (`zh`) and `Create reminder: Submit Q1 budget report · unconfirmed` (`en`).
    - Warning detail asking user to check Reminders first without blind retry; zero failure wording, zero internal English instructions, zero Han characters in `en`.
    - Action bar renders only `查看详情` / `View details` (no Retry button).
    - Final visible assistant reply below the card matches cleanly.
    - Bottom member bar shows `1 个代理 · 未确认 · Q1 预算报告 ›` (`zh`) and `1 agent · Unconfirmed · Submit Q1 ›` (`en`).

### Local Verification Summary (r4 — Local Results Separate from Pending GitHub Actions CI)

- `npm run typecheck`: exit 0 (`node node_modules/typescript7/bin/tsc --noEmit`, 0 errors)
- Targeted Vitest suite (22 affected unit, integration, and renderer test files; note `~/work/fleet-console/mini/bin/mq-focus.py` is Mac mini-only and unavailable in this Linux cloud sandbox):
  - `Test Files  22 passed (22)`
  - `Tests  693 passed (693)` (`0 failed`, `0 skipped`)
- Playwright Web E2E (`npm run verify:browser-runtime` + `npm rebuild node-pty` + `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/reminder-unconfirmed-card.spec.ts tests/e2e/swarm-chain.spec.ts tests/e2e/workbench-overview-preview-first.spec.ts`):
  - `8 passed (2.6m)` (`0 failed`, `0 skipped`)
- `npx eslint` on all 16 r4 modified/new files: exit 0 (0 errors, 0 warnings)
- `node scripts/check-copy.mjs`: `[check-copy] ✓ 文案门通过` (scanned 1762 files)
- `node scripts/host-chinese-error-ratchet.mjs`: `current=146 baseline=146` → pass
- `node scripts/attention-budget-ratchet.mjs`: `current=86 baseline=86`, `current=103 baseline=103` → pass
- `node scripts/tsc-tests-ratchet.mjs`: `current=0 baseline=0 delta=0` → pass
- `node scripts/knip-ratchet.mjs`: exit 0 (0 new dead exports)
- `node scripts/ci/shared-host-boundary.mjs`: 0 violations → pass
- `node scripts/ci/user-visible-leak.mjs`: PASS, 0 baseline hits → pass
- `bash scripts/check-provider-symmetry.sh --quiet`: exit 0
- `node scripts/shell-fail-loud-lint.mjs`: 0 hits → pass
- `node scripts/ci/check-no-direct-app-exec.mjs`: 0 outside whitelist → pass
- `bash scripts/check-hardcoded-models.sh --file <11 changed src files>`: `✓ 检查通过，无违规`
- `npm run gates:fast`: unavailable in cloud sandbox — failed at `inputs` gate (`FAIL: private inputs missing. receipt=479361f4-34b5-489d-a07b-b352f2355654`, `code-agent-private-archive/eval` not mounted). Full CI and macOS Darwin lane pending on GitHub Actions.
- `git diff --check`: clean (0 whitespace/conflict issues)
- File line counts (every changed/new file < 1000 lines, zero test-only exports):
  - `69 src/host/services/commandCenter/sessionTaskOutcomeFields.ts`
  - `381 src/host/tools/modules/connectors/remindersCreate.ts`
  - `408 src/host/task/backgroundRunOutcome.ts`
  - `158 src/host/services/commandCenter/sessionTaskStopConclusion.ts`
  - `611 src/host/services/commandCenter/sessionCommandTaskRestartRecovery.ts`
  - `398 src/shared/i18n/hostConnectorCopy.ts`
  - `68 src/renderer/i18n/delegationReceipt.ts`
  - `402 src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation.ts`
  - `269 src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt.tsx`
  - `894 src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/index.tsx`
  - `426 src/renderer/components/features/expert/SessionMemberBar.tsx`
  - `896 tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts`
  - `644 tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`
  - `328 tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx`
  - `909 tests/unit/tools/modules/connectors/remindersCreate.test.ts`
  - `271 tests/e2e/reminder-unconfirmed-card.spec.ts`

### r4 Acceptance Self-Check
- [x] Complete post-timeout outcome table traces every timeout branch (`reconciled`, `unconfirmed` B1/B2, `partial` C, `uncertain` D) and neighbor controls through `backgroundRunOutcome.ts`, `sessionTaskOutcomeFields.ts`, receipt title, final reply, card headline, and card actions — no timeout outcome dropped.
- [x] Single shared `UnconfirmedWriteOutcome` type and `parseUnconfirmedWriteOutcome` predicate used across `remindersCreate.ts`, `backgroundRunOutcome.ts`, and `sessionTaskOutcomeFields.ts` (no parallel path, no drifting lists).
- [x] B1 and B2 final replies, receipts, cards, and member bar chips say the result is unconfirmed and ask the user to check Reminders first in `zh` and `en`, with renderer copy in `src/renderer/i18n/delegationReceipt.ts`, without failure wording, internal English instructions, or a Retry action; late stubbed write yields 1 create call and 1 matching reminder with time and notes.
- [x] Neighbor cases preserved: confirmed failure (still failed with Retry), `awaiting_permission` and `not_authorized`, confirmed reconciled success, and Scenarios C & D.
- [x] Reverse mutations captured raw red lines for host (`4 failed`) and card (`7 failed`) boundaries and verified green rerun (`26 passed`) after restoring from backup copies.
- [x] Controlled web fixture Playwright E2E and screenshot self-check verified the rendered card and member bar in both `zh` and `en` with sensitive data absent/masked.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（云端 Linux 沙箱已跑通生产委派链路至最终呈现投影及真实 Web 构建 Playwright E2E 卡片截图自检；因无 macOS `Reminders.app` 与实时 LLM API Key，真实桌面端 `Reminders.app` 写入验证与 PR CI 全量门待 macOS 宿主 / GitHub Actions 完成）。

## Rework r5 (2026-12-26)

2026-12-27 在原分支复核 PR #5437。接手 fce30091b9d5113072a2b749a37f9101fc638bc3，开工 fetch 的 origin/main 为 5ef4ee8676c938ef61f69d39fedad94edbfe62d7。主线也改动了任务终态判断和卡片，git merge origin/main 无冲突，得到 b00b3a51b20c9d92baadf5eccb393157429bb4cd。以下接续原证据，保留 r2–r4 全部红绿记录与 B1/B2 原始输出。

## 返修共同原因及复核方式

按轮比对 ~/.ship/collect/state/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/rework-r1.md 至 rework-r4.md 和 ~/work/queue/rework/ 下同单四份 collector 副本，差异只有施工环境优先级提示。r1 只看工具正文，遗漏回执标题和预览。r2 把后台消息当成用户收到的最后一条回复。r3 只沿 C、D 追踪，遗漏查不到完整列表的两种原因。r4 已有共同投影，但 Web 用例查错成员栏选择器，还允许找不到时跳过，且没独立检查最后一条回复。云端只交了文件名，原图在本单输出目录与仓内均不存在。
共同问题是每轮都用中间结果推断下游已经正确。此次从可复核的交付物反查，先按用户同屏能看到的内容建立独立断言，再以同语言和同一句最终回复对照 B1/B2 的宿主轨迹，最后从 Git 重新读取两张图片并与浏览器原件逐字节比较。mini/loops/mq-collect-loop.sh 的 sync_cloud_evidence 仅复制 docs/evidence/<单号>.md，且保留本机已有证据，故本机证据与仓内 Markdown 均需能定位原图。

## 验收①
src/host/connectors/native/reminders.ts 的 createReminder（约 383-396 行）目前先 make new reminder（只带标题），再分步设置备注和提醒时间。改为在创建时一次带齐这些属性；如果 AppleScript 做不到，就要能识别并处理半成品。单测覆盖脚本在创建后被中断的情形，不再留下缺时间或缺备注、且无人告知的条目

真实 remindersCreateModule → ConnectorRegistry → remindersConnector，替换 runAppleScript。src/host/connectors/native/reminders.ts:383-416 的 make new reminder with properties 同句带 name、body、remind me date，读回缺值才修补。tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts 对完整脚本和只留标题的中断分别断言。

## 验收②
src/host/tools/modules/connectors/remindersCreate.ts 超时后的核对（matchesExpectedReminder 与 265-292 行）：列表里有同标题但缺时间或缺备注的条目时，不得回复「Nothing was created」，也不得引导重试。应按「结果未确认或只建了一部分」回报，让用户看到已有条目，中英文都覆盖

src/host/tools/modules/connectors/remindersCreate.ts:211-264,334-345 先找完整未完成项，再查同名缺失字段。C 的中英文提示包含列表、已有条目、缺项与避免重复创建的指引。见下方 FINAL_PRESENTATION_C_ZH / EN 和原 r2 回执反例。

## 验收③
超时后立即核对没查到条目时，条目仍可能稍后才落库，所以不能断言「没有创建」并让模型再建一次。按结果不确定回报；用测试桩模拟迟到落库，最终列表里同一提醒只有一条

src/host/tools/modules/connectors/remindersCreate.ts:349-359 的普通超时未命中返回 uncertain。D 在第一次读取后才 flushLateCommit，核对写入前空、写入后仅一个带时间与备注的同名条目。见下方 FINAL_PRESENTATION_D_ZH / EN。

## 验收④
用带时间的创建请求走真实工具模块，分别模拟超时后的三种列表状态：完整条目、只有标题的半成品、空列表。断言回复文案和脚本启动次数，撤掉修复后用例变红

真实工具套件 remindersCreate.realConnector.test.ts 的三类超时均校验文案、2 次脚本执行和最终 1 条。另用 delegateRemindersCreateFaultInjection.test.ts 验证只在旧误导文案下才重发的模型桩。原始 12 条失败与 79 条恢复见首轮「反向变异」，r2 保留双写反例，r3、r4 记录投影的独立变异。

## 验收⑤
Expected gain: 提醒事项超时时，用户不会被错误告知没建成，也不会得到没有时间的残条或重复提醒

本轮复核 r4 自查第 3、6 项。中英 Web 图均在已结束的会话中展开步骤后拍摄，同一屏含请求、未确认标题、提示、唯一操作、独立最终回复和成员栏。B1 核对失败，B2 首次返回 200 项且无匹配，二者走相同的 unconfirmed 展示。两种语言各用一张共同状态原图，分别同两组宿主记录对照。

- Web 与宿主使用合并提交 b00b3a51b20c9d92baadf5eccb393157429bb4cd 的产品源码，src 树 af0a7da4b38e49a59b5117a364266fbb5167fd4f。测试提交 1665245dc1d6ab1989779b3bcb63a3d53bd82d03，截图用例 Git blob 7eff37751bcb974e913f05970f916b5ef26d6235。
- ZH 原图 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/shots/reminder-unconfirmed-card-zh.png`，仓库路径 `docs/evidence/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/reminder-unconfirmed-card-zh.png`。
- EN 原图 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/shots/reminder-unconfirmed-card-en.png`，仓库路径 `docs/evidence/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/reminder-unconfirmed-card-en.png`。
- 复核提交中的中文原件可执行 `git show 1665245dc1d6ab1989779b3bcb63a3d53bd82d03:docs/evidence/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/reminder-unconfirmed-card-zh.png > reminder-unconfirmed-card-zh.png`，英文用 en 文件。两图以普通 Git blob 保存，离开原测试机仍可从同版提交提取，校验值见下。

![中文预算提醒的未确认卡片、最终回复和成员栏](N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/reminder-unconfirmed-card-zh.png)

![Unconfirmed budget reminder, final reply and member bar](N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/reminder-unconfirmed-card-en.png)

## 真实运行

Playwright 使用 tests/e2e/playwright.e2e.config.ts 重新构建 Web 和 renderer，禁用热更新。通过 REMINDER_CARD_SHOT_DIR 保存截图。zh 和 en 分别使用隔离的 E2E HOME、数据目录和 Chromium 上下文，端口 8347 和 8348，通知 dry run。按 /api/settings 设定界面语言，读“新任务”和“New task”。等待事件流与空白会话，原夹具通过 /api/dev/emit-agent-events 发送消息，模拟后台任务列表。agent_complete 结束回合，先核对折叠状态的成员栏、最终回复及回合重试按钮数量，再点击“展开本轮”或“Expand this turn”。取景前六个区域都必须完整可见。下列为实际 DOM 读取及 Playwright 输出，每组 JSON 对应同语种原图。

`npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/reminder-unconfirmed-card.spec.ts --workers=1 --retries=0` 分别过滤 zh、en，日志 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/green-zh/web.log` 和 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/green-en/web.log`。

```text
[reminder-unconfirmed-card] zh {"prompt":"明天上午9点提醒我提交 Q1 预算报告，备注：评审前附上财务工作簿","headline":"创建提醒：提交 Q1 预算报告 · 未确认","detail":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","actions":["查看详情"],"retryCount":0,"reply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","memberBar":"1 个代理 · 未确认 · Q1 预算报告\n›"}
  ✓  1 tests/e2e/reminder-unconfirmed-card.spec.ts:109:3 › unconfirmed reminder delegation card renders without failure wording or retry action (zh) (8.4s)
  1 passed (18.0s)
```

```text
[reminder-unconfirmed-card] en {"prompt":"Remind me tomorrow at 9am to submit the Q1 budget report with note \"attach finance workbook before review\"","headline":"Create reminder: Submit Q1 budget report · unconfirmed","detail":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","actions":["View details"],"retryCount":0,"reply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","memberBar":"1 agent · Unconfirmed · Submit Q1\n›"}
  ✓  1 tests/e2e/reminder-unconfirmed-card.spec.ts:109:3 › unconfirmed reminder delegation card renders without failure wording or retry action (en) (8.0s)
  1 passed (17.5s)
```

## Screenshot self-check

- ZH `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/shots/reminder-unconfirmed-card-zh.png`「明天上午9点提醒我提交 Q1 预算报告，备注：评审前附上财务工作簿」。卡片“创建提醒：提交 Q1 预算报告 · 未确认”，橙色叹号和核对说明。卡片只有“查看详情”。下方独立回复请先在提醒事项中查看是否已保存，提示不要盲目重试。输入框上方为“1 个代理 · 未确认 · Q1 预算报告 ›”。Neo 是品牌，Q1 来自输入。其余为中文，未见内部指令、工具名、绝对路径或 Markdown 标记。
- EN `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/shots/reminder-unconfirmed-card-en.png` “Remind me tomorrow at 9am to submit the Q1 budget report with note "attach finance workbook before review"”。标题“Create reminder: Submit Q1 budget report · unconfirmed”，只有“View details”。独立回复和卡片同为“Creation result is unconfirmed”，要求先检查 Reminders。成员栏为“1 agent · Unconfirmed · Submit Q1 ›”。未见中文、内部指令、工具名、绝对路径或 Markdown 标记。
- 已逐张打开检查。左侧会话列表与账号在拍摄时由 Playwright mask 遮挡，未改 DOM 或重绘成图。两张图都有隔离服务的未接入模型提示。受控夹具复现的是检查结果未确认的终态，成功、确定失败和权限状态由回归用例单列。

## 生产委派路径与受控写入

delegateRemindersCreateFinalPresentation.test.ts 进入 executeDelegateTask、真实工具和前台投影。模型、连接器和存储用测试桩。下列原始记录含供模型参考的内部 failureReason，用户可见的是回执 name / preview、finalAssistantReply 和卡片。B1、B2、C、D 各写一次、查一次。B1 和 D 迟到写入后总数 1，B2 原有 200 条无关项，最终 201 条中同名 1 条。C 故意留下标题，向用户说明缺少时间和备注。受控 Web 夹具与宿主是两项独立实验，共用同一中英文请求和未确认文案。没有调用实时模型，也没有向 macOS 提醒事项写入。

原始输出 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/presentation.log`

```text
CARD_B1_ZH {"headline":"助手 · 未确认","detail":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","actions":["查看详情"]}
CARD_B1_EN {"headline":"Create a reminder · unconfirmed","detail":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","actions":["View details"]}
CARD_B2_ZH {"headline":"助手 · 未确认","detail":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","actions":["查看详情"]}
CARD_B2_EN {"headline":"Create a reminder · unconfirmed","detail":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","actions":["View details"]}
FINAL_PRESENTATION_C_ZH {"locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_1a1a986493817cb3","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:39.980Z","sessionId":"presentation-c-zh","name":"创建提醒未确认：Submit Q1 budget report","mimeType":"text/markdown","contentLength":130,"preview":"创建提醒未确认：Submit Q1 budget report：创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。 Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","status":"unverified"},"finalAssistantReply":"创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","projectedVisibleReply":"创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果未完全确认：提醒事项「Reminders」中已存在同名提醒「Submit Q1 budget report」（缺少备注、缺少提醒时间）。请先在提醒事项中查看并确认，不要重复创建或直接重试。"},"store":[{"id":"partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}]}
FINAL_PRESENTATION_C_EN {"locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_547fc3f12d6c7aa7","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:40.214Z","sessionId":"presentation-c-en","name":"Reminder creation unconfirmed: Submit Q1 budget report","mimeType":"text/markdown","contentLength":282,"preview":"Reminder creation unconfirmed: Submit Q1 budget report: Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders did not respond in time (timeout). The result could not be confirmed; check Reminders before retrying, and do not retry blindly. Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","status":"unverified"},"finalAssistantReply":"Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","projectedVisibleReply":"Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation could not be fully confirmed: a reminder named \"Submit Q1 budget report\" already exists in \"Reminders\" (missing notes, missing reminder time). Check Reminders before making changes; do not retry or create a duplicate."},"store":[{"id":"partial-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"","remindAtMs":null}]}
FINAL_PRESENTATION_D_ZH {"locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_469fd7d46edfd7db","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:40.391Z","sessionId":"presentation-d-zh","name":"创建提醒结果不确定：Submit Q1 budget report","mimeType":"text/markdown","contentLength":91,"preview":"创建提醒结果不确定：Submit Q1 budget report：创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。 Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","status":"unverified"},"finalAssistantReply":"创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","projectedVisibleReply":"创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果尚不确定：当前列表暂未读到这条提醒，但写入可能稍后才生效。请先查看提醒事项，确认是否已保存，不要盲目重试。"},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798477200000}]}
FINAL_PRESENTATION_D_EN {"locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolReceipt":{"artifactId":"artifact_44114bc5121795c1","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:40.566Z","sessionId":"presentation-d-en","name":"Reminder creation uncertain: Submit Q1 budget report","mimeType":"text/markdown","contentLength":221,"preview":"Reminder creation uncertain: Submit Q1 budget report: Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders did not respond in time (timeout). The result could not be confirmed; check Reminders before retrying, and do not retry blindly. Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","status":"unverified"},"finalAssistantReply":"Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","projectedVisibleReply":"Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation outcome is uncertain: the reminder is not visible in the list yet, but the write may still finish late. Check Reminders before retrying; do not retry blindly."},"storeBeforeLateCommit":[],"storeAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798477200000}]}
FINAL_PRESENTATION_B1_ZH {"scenario":"B1","locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_bc9a0f1b53759f34","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:40.901Z","sessionId":"presentation-b1-zh","name":"创建提醒未确认：Submit Q1 budget report","mimeType":"text/markdown","contentLength":74,"preview":"创建提醒未确认：Submit Q1 budget report：创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 Creation could not be confirmed because listing reminders failed; do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","status":"unverified"},"finalAssistantReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","projectedVisibleReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。"},"totalStoreBeforeLateCommit":0,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":1,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798477200000}]}
FINAL_PRESENTATION_B1_EN {"scenario":"B1","locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_63569775981d1867","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:41.069Z","sessionId":"presentation-b1-en","name":"Reminder creation unconfirmed: Submit Q1 budget report","mimeType":"text/markdown","contentLength":174,"preview":"Reminder creation unconfirmed: Submit Q1 budget report: Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders did not respond in time (timeout). The result could not be confirmed; check Reminders before retrying, and do not retry blindly. Creation could not be confirmed because listing reminders failed; do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","status":"unverified"},"finalAssistantReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","projectedVisibleReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly."},"totalStoreBeforeLateCommit":0,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":1,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798477200000}]}
FINAL_PRESENTATION_B2_ZH {"scenario":"B2","locale":"zh","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_bc9a0f1b53759f34","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:41.235Z","sessionId":"presentation-b2-zh","name":"创建提醒未确认：Submit Q1 budget report","mimeType":"text/markdown","contentLength":74,"preview":"创建提醒未确认：Submit Q1 budget report：创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders 响应超时：结果无法确认，请先在 Reminders 中检查是否已完成，不要直接重试。 Creation could not be confirmed because the list returned 200 reminders (may be truncated); do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[任务结果] Submit Q1｜未核实｜创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","status":"unverified"},"finalAssistantReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","projectedVisibleReply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。"},"totalStoreBeforeLateCommit":200,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":201,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798477200000}]}
FINAL_PRESENTATION_B2_EN {"scenario":"B2","locale":"en","createCount":1,"listCount":1,"foregroundModelCalls":0,"toolCreateOutcome":"unconfirmed","toolReceipt":{"artifactId":"artifact_63569775981d1867","kind":"text","role":"receipt","sourceTool":"reminders_create","createdAt":"2026-12-27T12:31:41.411Z","sessionId":"presentation-b2-en","name":"Reminder creation unconfirmed: Submit Q1 budget report","mimeType":"text/markdown","contentLength":174,"preview":"Reminder creation unconfirmed: Submit Q1 budget report: Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","metadata":{"connector":"reminders","list":"Reminders","title":"Submit Q1 budget report","action":"create_reminder","success":false,"failureReason":"Reminders did not respond in time (timeout). The result could not be confirmed; check Reminders before retrying, and do not retry blindly. Creation could not be confirmed because the list returned 200 reminders (may be truncated); do not retry blindly, ask the user to check the Reminders list. Do not work around this by running osascript or AppleScript through Bash or any script; do not retry reminders_create blindly and tell the user."}},"backgroundTaskResult":{"content":"[Task result] Submit Q1 | not verified | Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","status":"unverified"},"finalAssistantReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","projectedVisibleReply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","delegationPresentation":{"state":"failed","unconfirmedWrite":true,"retryUnavailable":true,"failure":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly."},"totalStoreBeforeLateCommit":200,"matchingBeforeLateCommit":[],"totalStoreAfterLateCommit":201,"matchingAfterLateCommit":[{"id":"late-1","list":"Reminders","title":"Submit Q1 budget report","completed":false,"notes":"attach finance workbook before review","remindAtMs":1798477200000}]}
```

## 反向变异

备份 remindersCreate.ts，只撤掉 partial 和 uncertain 两个返回分支。运行真实连接器和委派故障注入套件，旧文案令 C、D 各调用创建两次。用备份恢复并通过 cmp 和 git diff 核实。另备份 SessionMemberBar.tsx 与 Web 夹具，关闭成员栏未确认映射，并让英文最后一条错误复述交接语。中文断言捕获“失败”，英文断言独立捕获回复错误。两项变异都从备份恢复。随后补上回合结束事件及点击展开步骤，复验同屏状态。

原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/red-tool.log`、`~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/mutate/web.log` 与该运行两份 error-context.md。

```text
AssertionError: expected [ …(2) ] to have a length of 1 but got 2
AssertionError: expected [ …(2) ] to have a length of 1 but got 2
AssertionError: expected 'Reminders 响应超时：结果无法确认，请先在 Reminders 中…' not to contain 'Nothing was created'
AssertionError: expected 'Reminders did not respond in time (ti…' not to contain 'Nothing was created'
AssertionError: expected 'Reminders 响应超时：结果无法确认，请先在 Reminders 中…' not to contain 'Nothing was created'
AssertionError: expected 'Reminders did not respond in time (ti…' not to contain 'Nothing was created'
 Test Files  2 failed (2)
      Tests  6 failed | 4 passed (10)
```

```text
Error: expect(locator).toContainText(expected) failed

Locator: getByTestId('session-member-bar-collapsed')
Expected substring: "1 个代理 · 未确认 · Q1 预算报告"
Received string:    "1 个代理 · 失败 · Q1 预算报告›"
Timeout: 5000ms
```

```text
Error: expect(locator).toBeVisible() failed

Locator: locator('[data-trace-node-type="assistant_text"]').last().getByText('Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.', { exact: true })
Expected: visible
Timeout: 5000ms
Error: element(s) not found
```

```text
  2 failed
 Test Files  9 passed (9)
      Tests  371 passed (371)
  1 passed (18.0s)
  1 passed (17.5s)
```

## 原图和宿主记录交叉核对

从测试提交读取 Git 原图和测试脚本，与浏览器保存到 results 和 shots 的文件逐字节比对。核对宿主与浏览器的未确认详情、独立最终回复和操作列表。B1/B2 的模拟写入在首轮核对后才落库，检查同名数量、09:00 时间及备注。宿主标题使用英文测试数据，中文 Web 夹具展示本地化标题，比较的字段为详情、最终回复与操作。脚本 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/verify.py`，原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/verified.log`。

```text
reminder-unconfirmed-card-zh.png 83702 bytes 1440x900 SHA256=ddb69e1547f7617ed71c1cbdb505b9df20dc1e30bccd80b3f4d1db89f328f4c2 playwright=out=git source=b00b3a51b20c fixture=7eff37751bcb
B1_ZH create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
B2_ZH create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
C_ZH create=1 list=1 matches=1 partial disclosed
D_ZH create=1 list=1 matches=1 late write timed with notes
reminder-unconfirmed-card-en.png 73785 bytes 1440x900 SHA256=0b621895392aba35307945e89125c738fe0ecdb8d550d60e5a4c645ab59a6802 playwright=out=git source=b00b3a51b20c fixture=7eff37751bcb
B1_EN create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
B2_EN create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
C_EN create=1 list=1 matches=1 partial disclosed
D_EN create=1 list=1 matches=1 late write timed with notes
```

## 本轮定向检查

- 以 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/focus.zsh` 调用 mq-focus.py，目录为 tests/unit/tools/modules/connectors 和 tests/integration/delegate-reminders，指定下列 9 个文件，含任务书要求的 3 个必跑文件。Vitest 每次最多 2 个 worker，371 通过、0 失败、0 跳过。23 个其他文件交 Swarm CI。原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/focus.log`。

```text
focused 9 delegated to Swarm CI 23
tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx tests/renderer/components/sessionMemberBar.test.tsx tests/unit/connectors/appleScriptDateLocale.test.ts tests/unit/connectors/nativeAutomationPending.test.ts tests/unit/tools/modules/connectors/reminders.test.ts tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts tests/unit/tools/modules/connectors/remindersCreate.test.ts
 Test Files  9 passed (9)
      Tests  371 passed (371)
```

- `npx vitest run --maxWorkers=2 tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts tests/renderer/components/delegationReceipt.unconfirmedWrite.test.tsx --reporter=verbose`，另取两份指定文件的完整记录。26 通过、0 失败、0 跳过，已包含在上述 371 条。中英文 Web 各通过 1 条、0 失败、0 跳过。

```text
 Test Files  2 passed (2)
      Tests  26 passed (26)
```

- `npx eslint --no-config-lookup --config eslint.config.js` 对基线以来的 25 个 TS/TSX 文件退出 0。唯一警告是基线已有的版本占位符命名，未改占位符。原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/eslint.log`。

```text
  12:15  warning  Variable name `__NEO_PROMPT_VERSION__` trimmed as `_NEO_PROMPT_VERSION__` must match one of the following formats: camelCase, UPPER_CASE, PascalCase  @typescript-eslint/naming-convention
✖ 1 problem (0 errors, 1 warning)
```

- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs && node scripts/check-copy.mjs` 退出 0。原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/ratchets.log`。

```text
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
```

- 本轮只改验证和证据，产品源码与合并提交一致。模型可见行为已解释在 docs/prompt-changes/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP.md。仅执行 `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`，原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/receipt-path.log`。队列按需生成回执。

```text
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
```

- `npm run typecheck` 前轮记录为 exit 0。按本单本机最多一次的限制不重跑，最终提交的类型检查和全仓套件由 CI 执行，CI 待核。各变更文件少于 1000 行，未新增测试专用导出。
- 两次 Web 运行中 axe 各报告 3 个 color-contrast 节点和 1 个 document-title 节点。保留报告，未调整页面样式及门禁。
- 回归中观察到一次测试结束时临时目录非空。将 HOME 指向委派工作区会触发家目录保护。现为每个用例单独分配临时 HOME，与工作区分开，tests/globalSetup.ts 统一回收。保留原保护，并在等待终态之前断言委派成功。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（构建后的 Web 界面，受控事件和提醒写入）

## Siblings

- 用 git grep -nE 'make new reminder|create_reminder|matchesExpectedReminder|Nothing was created|RECONCILE_LIMIT' 搜索 src。唯一的原生创建语句在 native/reminders.ts。remindersCreate.ts 是写入与核对的共同入口，显式列表多一次列表名解析，默认列表的普通超时只启动创建和核对两次脚本。
- 完整匹配、同名缺时间、缺备注、两者都缺、时间或备注不符、无匹配、查询异常、200 项截断由真实工具和宿主测试区分。剩余 Nothing was created 分别属于权限等待和非超时回退，不在本次普通超时路径。更新、删除、日历、邮件使用不同的操作和回执，不改。
- 用 git grep -nE 'parseUnconfirmedWriteOutcome|BACKGROUND_TASK_WRITE_UNCONFIRMED|unconfirmedWriteOutcome' 检查宿主写入结果、sessionTaskOutcomeFields 读取、任务账本、恢复、前台回复、卡片和成员栏。沿用 r4 共用投影，B1、B2、C、D 均须 unverified，确认成功、确认失败、权限等待和拒绝保留原路径。
- git grep -n 'session-member-bar' 和 'delegation-retry' 覆盖卡片与成员栏相关测试。原提醒截图用例独有不存在的选择器，改用与 member-input、recovery-matrix、visual-shotbase 相同的 session-member-bar-collapsed，强制核对成员名和状态，并检查回合与卡片两处重试按钮。
- git grep -n 'createCleanSession' 命中 approval-command-card、approval-compact-action-summary、delete-consequence-names、httpreq-connector-card、streaming-ux、task-panel-session-tasks 和 visual-shotbase 等独立夹具。它们不复用本单函数，不改变其会话流程。新测试仅用新浏览器上下文启动时的空白草稿，等待事件流，避免二次切换会话，也不再删除其他测试会话。
- 委派回归两处使用不同临时 HOME 与工作区，避免加载机器上的用户钩子，保留 workspaceAuthority 拒绝将家目录委派为工作区的约束。权限等待原实现未改。

## 任务书缺什么、我假设了什么

- 未指定同步图片的机制。采用仓库已有的 docs/evidence/单号/ 目录，Markdown 相对链接加仓库路径，并在 mini 证据保留完整波浪号路径。静态图随 Git 提交，不改收活脚本。
- 未指定同屏截图的回合状态。选择完成回合后先验证默认折叠态，再通过实际按钮展开步骤取景，避免运行中截图与最终回复混淆。B1 和 B2 输出同一未确认状态，按要求每种语言交一张，宿主分四组逐项核对。

## Acceptance self-check
- [x] 验收① createReminder 一次创建带齐属性: 验收①、真实连接器脚本和中断用例，见本轮定向测试。
- [x] 验收② 同标题但缺时间或缺备注: 验收②、FINAL_PRESENTATION_C_ZH 和 FINAL_PRESENTATION_C_EN，回执与最终回复均披露已有项。
- [x] 验收③ 立即核对为空后迟到落库: 验收③、FINAL_PRESENTATION_D_ZH 和 FINAL_PRESENTATION_D_EN，写入一次，迟到后仅一条。
- [x] 验收④ 真实工具三种状态和脚本次数: 验收④、本轮反向变异及恢复后的 mq-focus 结果。
- [x] 验收⑤ Expected gain: 验收⑤、真实运行、Screenshot self-check、B1/B2/C/D 原始宿主记录及两张同屏 PNG 的逐字节核对。

## 验收⑤ 预审后补验

预审对 4d7774ba72 的五项验收结论为可收。代码预审发现两个回归，原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/prereview.log`。以下是同轮新提交的证据。前文保留首次交付候选的原始记录。

- 混合任务的独立摘要被提前返回吞掉。backgroundRunOutcome.ts 在普通超时保留正文和标记内的 otherWork、结构化 outcome，将独立工作放入任务结果和展开详情。折叠面及前台最后回复沿用提醒回执，阻止把原始工具指引转给用户。测试同时注入两句预算摘要和工具原错，并单测仅写在标记里的摘要。
- 文字会话内提前查询的状态卡停在进行中。经 git grep 核对 finalizeSessionTaskStatus、sessionTaskMeta、buildSessionTaskResultMessage 及所有 readSessionTask 消费处。未确认写入的终态消息增加可选 unconfirmedWrite，并在持久化后广播。实时、重载和再次查询均读到未确认，后续同名结果不覆盖首次终态。未带该标记的普通 unverified、其他任务、已完成、确定失败、权限分支维持原行为。
- 跨连接器目录的理由是处理同一提醒写入的用户可见结果。指挥台和任务层负责传递与恢复，shared 和 renderer 负责标记、卡片和双语呈现。docs、宿主集成与 Web 测试保留模型可见变化、回归与可移植证据。修正了 hasOlderSessions 测试替身归属。委派用例等待真实前台收尾再恢复临时 HOME，消除了关停时的目录竞态。

## 回归红绿记录

对 4d7774ba72 先加用例，工具与界面共 6 条新增失败。修复后同两套测试全部通过。第一轮红来自修复前的实现，没有改写该提交。原单要求的备份、反向变异及恢复见上方「反向变异」。
原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/red.log` 和 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/isolated.log`。

```text
AssertionError: expected '[Task result] Submit Q1 | not verifie…' to contain 'Finance approved the budget. The revi…'
AssertionError: expected 'Submit Q1　进行中' to contain '未确认'
AssertionError: expected 'Submit Q1 — Running' to contain 'Unconfirmed'
AssertionError: expected '●查看后台任务进度Web standards　进行中：Reading th…' to contain 'Web standards　未确认'
AssertionError: expected '●Checked background task progressWeb …' to contain 'Web standards — Unconfirmed'
 Test Files  2 failed (2)
      Tests  6 failed | 27 passed (33)
 Test Files  2 passed (2)
      Tests  33 passed (33)
```

## 真实运行

复用隔离的中英文 Playwright Web 构建流程与同一对消息，夹具增加运行中查询和终态广播。点击展开回合，再展开操作组。七处内容完整入镜。两个构建的 src 树均为 61a096c5a9fd7cdaceafb9d09e7dc58fc258577d，用例 blob 为 b90f1b46fa2153e1b8c41c5797050448223e53b0。原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/green-poll-zh/web.log` 与 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/green-poll-en/web.log`，宿主及卡片原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/presentation.log`，交叉核对 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/check-artifacts.log`。

```text
[reminder-unconfirmed-card] zh {"prompt":"明天上午9点提醒我提交 Q1 预算报告，备注：评审前附上财务工作簿","headline":"创建提醒：提交 Q1 预算报告 · 未确认","detail":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","actions":["查看详情"],"retryCount":0,"status":"●\n查看后台任务进度\nQ1 预算报告　未确认","reply":"创建结果未确认：未能核对提醒事项列表，请先在提醒事项中查看是否已保存，不要盲目重试。","memberBar":"1 个代理 · 未确认 · Q1 预算报告\n›"}
  1 passed (18.4s)
[reminder-unconfirmed-card] en {"prompt":"Remind me tomorrow at 9am to submit the Q1 budget report with note \"attach finance workbook before review\"","headline":"Create reminder: Submit Q1 budget report · unconfirmed","detail":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","actions":["View details"],"retryCount":0,"status":"●\nChecked background task progress\nSubmit Q1 — Unconfirmed","reply":"Creation result is unconfirmed: check Reminders first to see whether the reminder was saved, and do not retry blindly.","memberBar":"1 agent · Unconfirmed · Submit Q1\n›"}
  1 passed (17.4s)
reminder-unconfirmed-card-zh.png 93659 bytes 1440x900 SHA256=c3ef3200f86302afc3c87ca6eb6af49cab8ba1799e896530bd76c35c43cdee32 playwright=out=git source=b1e49671fed2 fixture=b90f1b46fa21
B1_ZH create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
B2_ZH create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
C_ZH create=1 list=1 matches=1 partial disclosed
D_ZH create=1 list=1 matches=1 late write timed with notes
reminder-unconfirmed-card-en.png 85182 bytes 1440x900 SHA256=92dc7b6acbf70889e81abe2b7c24920c6baca94ff35575c8a5020a40d4965fd4 playwright=out=git source=b1e49671fed2 fixture=b90f1b46fa21
B1_EN create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
B2_EN create=1 list=1 matches=1 host=card=web-reply actions=details retry=0
C_EN create=1 list=1 matches=1 partial disclosed
D_EN create=1 list=1 matches=1 late write timed with notes
```

## Screenshot self-check

- `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/shots/poll/reminder-unconfirmed-card-zh.png` 已打开。明早 9 点预算报告与备注、卡片、查看详情、核对指引、最终回复、成员栏同屏。查看后台任务进度一行也显示“Q1 预算报告　未确认”。除 Neo 和 Q1 外未见英文，无内部工具名、绝对路径或 Markdown 标记。
- `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/shots/poll/reminder-unconfirmed-card-en.png` 已打开。9am、预算报告及备注、未确认卡片、View details、核对指引、最终回复、成员栏同屏。Checked background task progress 一行显示“Submit Q1 — Unconfirmed”。未见中文、内部工具名、绝对路径或 Markdown 标记。
- 两图仅在拍摄时遮挡会话列表与账号，卡片仅一个操作。查询行绿点表示查询调用成功，右端为提醒结果。两个系统提示均说明未接入模型。此项为受控事件的真实 Web 构建和独立宿主测试，提醒写入仍为桩。

![中文提醒、状态查询、最终回复与成员栏](N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/poll/reminder-unconfirmed-card-zh.png)

![Reminder, status check, reply and member bar](N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/poll/reminder-unconfirmed-card-en.png)

## 本轮最终测试

`~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/focus.zsh` 通过 mq-focus.py 指定 17 文件。496 通过、0 失败、0 跳过。指定委派与卡片两文件另取详细记录，30 条包含在 496 内。Web 通过 2、失败 0、跳过 0。此前每页 axe 报告的两个类型和数量相同。30 个变更 TS / TSX 文件用根配置 ESLint 退出 0，保留基线命名警告。原件为 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/focus.log`、`~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/presentation.log`、`~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/eslint.log`、`~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/ratchets.log` 和 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/receipt-path.log`。模型说明已补，回执路径不变。

```text
focused 17 delegated to Swarm CI 23
 Test Files  17 passed (17)
      Tests  496 passed (496)
 Test Files  2 passed (2)
      Tests  30 passed (30)
✖ 1 problem (0 errors, 1 warning)
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
```

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（Web）。最终类型检查与全仓 CI 待核。

## Acceptance self-check
- [x] 验收① createReminder 一次创建带齐属性: 验收①、真实连接器脚本和中断用例，见本轮定向测试。
- [x] 验收② 同标题但缺时间或缺备注: 验收②、FINAL_PRESENTATION_C_ZH 和 FINAL_PRESENTATION_C_EN，回执与最终回复均披露已有项。
- [x] 验收③ 立即核对为空后迟到落库: 验收③、FINAL_PRESENTATION_D_ZH 和 FINAL_PRESENTATION_D_EN，写入一次，迟到后仅一条。
- [x] 验收④ 真实工具三种状态和脚本次数: 验收④、本轮反向变异及恢复后的 mq-focus 结果。
- [x] 验收⑤ Expected gain: 验收⑤、真实运行、Screenshot self-check、B1/B2/C/D 原始宿主记录及预审后混合摘要、状态行及中英文同屏原图的逐字节核对。

## 第二次预审与最终宿主复验
bffc065afc 验收可收，代码预审指出混合任务漏掉独立停止通知。修复后保留删除残留的失败结论和步数上限说明，均附提醒核对指引。普通超时只走一次固定回复。同名半成品仅在超时时认定。两次预审用完，正式审查交队列。原件 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/review/prereview.log` 和 `~/work/out/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP/r5/close/` 下的 red.log、green.log、focus.log、eslint.log、ratchets.log、receipt-path.log、check.log。
先用 terminalReminderNotices.test.ts 和 remindersCreate.test.ts 复现，后经 mq-focus.py 跑 18 文件，500 通过、0 失败、0 跳过。变更文件 ESLint 0 错误、同一命名警告，文案、注意力和中文错误检查通过。bffc065afc 的两张带查询行 Web 图仍对应本版 renderer 树 aad4c100ba91503e43dd323cdab48a0d106c9015，shared、夹具、依赖与配置均未变。新增组合用宿主投影实测。保留两项 Nit，独立说明中含重试词的句子可能被过滤，任务的未确认字段仍靠运行时读取。

```text
AssertionError: expected undefined to be 'session-delete-incomplete-reminder-ta…' // Object.is equality
AssertionError: expected undefined to be 'step_cap' // Object.is equality
AssertionError: expected 'partial' to be undefined
      Tests  3 failed | 75 passed (78)
      Tests  78 passed (78)
      Tests  500 passed (500)
✖ 1 problem (0 errors, 1 warning)
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
[check-copy] ✓ 文案门通过
docs/eval/prompt-receipts/b9a70fa92d2858648f8543fb1a12f689a5fc3e99a642c04ab8ec8c2a19fb7787.json
```

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（受控 Web）。最终全仓检查由 CI 执行。

## Acceptance self-check
- [x] 验收① createReminder 一次创建带齐属性: 验收①、真实连接器脚本和中断用例，见本轮定向测试。
- [x] 验收② 同标题但缺时间或缺备注: 验收②、FINAL_PRESENTATION_C_ZH 和 FINAL_PRESENTATION_C_EN，回执与最终回复均披露已有项。
- [x] 验收③ 立即核对为空后迟到落库: 验收③、FINAL_PRESENTATION_D_ZH 和 FINAL_PRESENTATION_D_EN，写入一次，迟到后仅一条。
- [x] 验收④ 真实工具三种状态和脚本次数: 验收④、本轮反向变异及恢复后的 mq-focus 结果。
- [x] 验收⑤ Expected gain: 验收⑤、真实运行、Screenshot self-check、B1/B2/C/D 原始宿主记录及中英文原图、任务进度查询与混合任务停止说明。

## 返修合并（Integration rework: merge `origin/main` into `mq/fix-reminder-create-timeout-partial-dup`）

- 分支基线：`origin/mq/fix-reminder-create-timeout-partial-dup` (`7fc7521a63df4f15800740df91f10ee28a405064`)
- 合并主线：`origin/main` (`e9a70f63ceed17b137b98242836fde77fccaf3ef`)
- 施工环境：Linux Node `v24.15.0`, npm `11.12.1`
- Prompt receipt path (`npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`): `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`（按规则不手动运行 `eval:prompt-gate` 或编辑 receipt；保留 `docs/prompt-changes/N-FIX-REMINDER-CREATE-TIMEOUT-PARTIAL-DUP.md`，未改动 `PROMPT_VERSION`）
- 私有输入探测：`node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`
- `NOT_RUN gates:fast / private-inputs / mini`（云端沙箱无私有输入挂载）

### 冲突解决记录

1. `src/host/services/commandCenter/terminalResultProjection.ts`：保留 `origin/main` 新增的 `clearSessionCommandTaskMarker`、`settleSessionCommandTaskMarkerForDeferredProjection` 导入，同时保留本分支的 `readTaskUnconfirmedWriteOutcome` / `type readOutcomeFields` 导入。
2. `src/host/tools/modules/connectors/remindersCreate.ts`：保留 `origin/main` 的 `failureCode`（避免脚本文本回显用户内容被误判为 `not_authorized`）及 `appleScriptWriteFailureCode` 早期返回逻辑，同时保留本分支的 `'unconfirmed' | 'partial' | 'uncertain'` 状态枚举参数传递（`buildRemindersCreateFailureResult` 第 5 参数）。
3. `tests/scripts/a11yAxeRatchet.test.ts`：`origin/main` 为 51 个 spec，本分支新增 1 个 spec，合并后实际共 52 个 spec，预期长度更新为 `52`。
4. `tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts:952`：合并后 `origin/main` 的 `appleScriptWriteFailureCode` 在确认 `not_authorized` (`-1743`) 时直接返回、不再调用 `list_reminders`，因此将 `denied.run.calls.map((c) => c.action)` 断言从 `['create_reminder', 'list_reminders']` 更新为 `['create_reminder']`（其余 6 项 `not_authorized` 保护断言未放宽，全部通过）。

### 文件行数核对（< 1000 行）

```text
  279 src/host/services/commandCenter/terminalResultProjection.ts
  384 src/host/tools/modules/connectors/remindersCreate.ts
  632 src/host/connectors/native/reminders.ts
  225 tests/scripts/a11yAxeRatchet.test.ts
 1520 total
```

### 返修合并后必跑检查结果

- `npm run typecheck`: exit 0 (`node node_modules/typescript7/bin/tsc --noEmit`)
- `node scripts/host-chinese-error-ratchet.mjs && node scripts/attention-budget-ratchet.mjs`:
  ```text
  [host-chinese-error-ratchet] 扫描 607 个 host 源文件
  [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
  [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
  [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
  [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
  [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
  [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
  [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
  ```
- `npx eslint src/host/services/commandCenter/terminalResultProjection.ts src/host/tools/modules/connectors/remindersCreate.ts src/host/connectors/native/reminders.ts tests/scripts/a11yAxeRatchet.test.ts tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts`: exit 0 (0 errors, 0 warnings)
- 定向 vitest（7 个文件，合计 148 项测试全部通过）：
  - 初跑 7 文件：`tests/unit/tools/modules/connectors/remindersCreate.test.ts`, `tests/unit/tools/modules/connectors/reminders.test.ts`, `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`, `tests/unit/tools/modules/connectors/remindersCreate.realConnector.test.ts`, `tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts`, `tests/integration/delegate-reminders/terminalReminderNotices.test.ts`, `tests/scripts/a11yAxeRatchet.test.ts` → `6 passed (7)`，`147 passed | 1 failed (148)`（唯一失败为上述 `not_authorized` 断言期望 `list_reminders`）。
  - 更新断言后复跑 `tests/integration/delegate-reminders/delegateRemindersCreateFinalPresentation.test.ts` → `1 passed (1)`，`17 passed (17)`。

## 反向变异（返修合并后复核）

对合并后的 `src/host/tools/modules/connectors/remindersCreate.ts` 备份后临时屏蔽 `partial` 与 `uncertain` 分支（使 timeout 回落到 `"Nothing was created."`），运行 `npx vitest run --maxWorkers=2 tests/unit/tools/modules/connectors/remindersCreate.test.ts`：

```text
AssertionError: expected 'Reminders 响应超时：结果无法确认，请先在 Reminders 中…' not to contain 'Nothing was created.'
AssertionError: expected 'Reminders did not respond in time (ti…' not to contain 'Nothing was created.'
AssertionError: expected 'Reminders 响应超时：结果无法确认，请先在 Reminders 中…' to contain '缺少提醒时间'
 Test Files  1 failed (1)
      Tests  8 failed | 67 passed (75)
```

从备份恢复后复跑同一测试文件：

```text
 Test Files  1 passed (1)
      Tests  75 passed (75)
```

## 验收条件对照（返修合并版）

- cfba7670d6c31bc3 [①] `createReminder` 原子创建与中断处理：`src/host/connectors/native/reminders.ts` 与 `origin/mq/fix-reminder-create-timeout-partial-dup` (`7fc7521a63df4f15800740df91f10ee28a405064`) 完全一致；`remindersCreate.realConnector.test.ts` / `reminders.test.ts` 通过；macOS 真机 `osascript` 运行待本机验收。
- 9772d88df1401dc7 [②] 超时后同标题半成品中英文回报：`remindersCreate.ts` 合并冲突已保留 `partial` / `unconfirmed` 分支并对齐 `origin/main` 的 `failureCode`；`remindersCreate.test.ts` (75/75) 与 `delegateRemindersCreateFinalPresentation.test.ts` (17/17) 通过。
- 2dc74fb8f0e3ff86 [③] 超时立即核对为空与迟到落库不重复创建：`remindersCreate.ts` 保留 `uncertain` 分支；相关单测与故障注入集成测试全部通过。
- ffd772e38d66ee49 [④] 真实工具三种超时状态与反向变异：7 文件 148 项测试通过；反向变异 8 failed / 67 passed，恢复后 75/75 passed。
- 4d4e181463604551 [⑤] Expected gain：与 `7fc7521a63df4f15800740df91f10ee28a405064` 相比无 UI/renderer 改动，复用原 Web 截图证据；合并后全量宿主定向测试通过。

## 任务书缺什么、我假设了什么（返修合并补充）

- 云端 Linux 沙箱无 macOS `Reminders.app` / `osascript`，真机原生写入结果保持待本机验收。
- 私有输入探测返回 `MISSING`，因此未运行 `npm run gates:fast`，在 PR 与本文如实标注 `NOT_RUN gates:fast / private-inputs / mini`。
- `origin/main` 的 `appleScriptWriteFailureCode` 在真实 `not_authorized` (`-1743`) 时跳过 `list_reminders` 直接返回失败，据此更新了对应测试对调用序列的断言。

证据档位：static-contract + hermetic-protocol + fault-injection
