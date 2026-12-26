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
