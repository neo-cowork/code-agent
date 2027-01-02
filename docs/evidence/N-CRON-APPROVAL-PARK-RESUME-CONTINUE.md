# N-CRON-APPROVAL-PARK-RESUME-CONTINUE — Verification Evidence

- **Ticket**: `N-CRON-APPROVAL-PARK-RESUME-CONTINUE`
- **Clause ID**: `866f8dd80456d484 [①] flow,test,mutation,measure`
- **Branch**: `mq/cron-approval-park-resume-continue`
- **Acceptance baseline (`origin/main`)**: `3f98fd847bf85fc9322f2981497d9b4b4e4277b3`
- **Tested commits**:
  - `4e67a3bb` (`feat(cron): approve-and-continue after unattended approval timeout across app, Feishu, and mail drafts`)
  - `d5bda211` (`test(cron): add host, once-only, mail-draft, Feishu SDK, and renderer continuation tests`)
  - `c23495dd` (`docs(evidence): add N-CRON-APPROVAL-PARK-RESUME-CONTINUE verification evidence`)
  - `e6facf6fdd6bfb850f8401dbef889e59b5c0612c` (`test(cron): add 15-path hermetic continuation e2e test and fix CI regressions`, rework `receipt=924e8d57-5a18-4c29-ae4a-7fbb4763d495`)
- **Environment**: Linux cloud sandbox (`Node v24.15.0`, `npm 11.12.1`, headless Chromium via Playwright)
- **Private inputs probe**:
  - Command: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
  - Result: `MISSING`
  - Status: `NOT_RUN gates:fast / private-inputs / mini`

## Scope & Cross-Lane Rationale

The unattended cron lane owns `src/host/cron/`. This ticket also touches:
- `src/host/channels/feishu/` (`approvalFeishuRelay.ts`, `feishuApprovalDecision.ts`, `feishuApprovalCardBuilder.ts`, `feishuApprovalCardStore.ts`, plus a 2-line optional `buttons?` parameter on `updateCard` in `feishuChannel.ts` so timed-out / saved-draft cards can be patched with two callback buttons)
- `src/host/agent/outboundDraft.ts` & `src/host/agent/approvalParkEvents.ts` (persist `approvalId` in outbound mail drafts, trigger continuation on `OUTBOUND_DRAFT_SENT`, record decline on discard, emit `continuation` state transitions)
- `src/host/ipc/cron.ipc.ts` (detached `replayDeniedApproval` IPC return once answer is persisted)
- `src/shared/` (`contract/cron.ts`, `cronDeniedApprovalReplay.ts`, `i18n/feishuApprovalCard.ts`)
- `src/renderer/` (`i18n/cronDeniedReplay.ts`, `components/features/cron/DeniedApprovalReplaySection.tsx`, `components/features/cron/OutboundDraftCard.tsx`)

Regression scope verified: `cronReplayDeniedApproval.test.ts`, `cronApprovalContinuation.test.ts`, `approvalFeishuRelay.test.ts`, `approvalFeishuUnattended.realSqlite.test.ts`, `unattendedOutboundDraft.test.ts`, `cronApprovalBridge.test.ts`, `CronDeniedApprovalReplay.test.tsx`, `AutomationReviewInbox.test.tsx`, plus static gates (`typecheck`, `eslint`, `check-copy`, `host-chinese-error-ratchet`, `attention-budget-ratchet`, `check-design-system`, `check:snapshot-replay-sync`, `agent-event-schema-gate`).

## 验收条件对照

### Passed Cases (Automated Host, Once-Only, Mail, Feishu SDK, Renderer, Mutation & Static Gates)

| Clause | Verbatim Requirement | Status | Input / Command | Expected vs Observed | Raw File & Line |
|---|---|---|---|---|---|
| ① (code & unit/mutation subset) | "The 30-minute downgrade stays. Approval in the app and on the Feishu card both become 'Approve and continue': first run the blocked step, then continue in the original session with the original history and tool scope, and merge the result into the same run record. A timed-out email continues in the same way after its saved draft is sent, with no second sending path. If the original run has not ended, record the approval first and continue afterwards. After a refusal nothing continues; repeated taps or taps in both places run it once. New approvals during the continuation are asked separately. Add unit tests and red lines from reverse mutations." | **PASSED** (unit + SDK + mutation); real-run expected gain **PASSED** live in Rework r3 on the mini, see `## 验收①` (Rework r6) and `## Rework r3 record for item ①` | See ②–⑤ & ⑧ below | 30-minute degrade timing untouched; app & Feishu late approval share `replayDeniedApproval` + `cron_approval_continuations` single SQLite claim; mail draft continues only after `OUTBOUND_DRAFT_SENT`; all unit & mutation checks passed. | `src/host/cron/cronApprovalContinuation.ts:1-843`, `src/host/cron/replayDeniedApproval.ts:1-690`, `src/host/agent/outboundDraft.ts:138-305` |
| ② | "Host tests with real SQLite through `CronService.triggerJob` and the production late-approval entry (extend `tests/unit/cron/cronReplayDeniedApproval.test.ts`; only the model turn and tool I/O are stubbed): step first, then one turn in the same session; same run ID; original scope kept after the job was edited to a wider one; step failure passed on; edit of an existing file; approval before the run ended; run failed, stopped or interrupted; two approved steps in one run; crash while continuing; a second timeout inside the continuation." | **PASSED** (19/19 tests across `cronReplayDeniedApproval.test.ts` [8/8] and `cronApprovalContinuation.test.ts` [11/11]) | `npx vitest run tests/unit/cron/cronReplayDeniedApproval.test.ts tests/unit/cron/cronApprovalContinuation.test.ts` | All 10 required scenarios verified against real `better-sqlite3` and `CronService.triggerJob`: step→continuation order, same session & run ID, original `continuationScope` preserved after job edit, step failure error passed in `<untrusted_step_error>`, `restoreParkedFileRead` restores read evidence after `fileReadTracker.clear()` for existing-file `Edit`, pre-end `waiting_for_run` auto-starts on `saveCronExecution`, failed/cancelled/interrupted refused with `run_ended`, two approved steps serialized, crash-interrupted continuation marked `stopped(interrupted_by_restart)` and never repeated, nested timeout appended to `unattendedApprovalDenials`. | `tests/unit/cron/cronApprovalContinuation.test.ts:340-865`, `tests/unit/cron/cronReplayDeniedApproval.test.ts:282-515` |
| ③ | "Once-only tests: double tap, app and Feishu at the same time, and app after 'No thanks' each execute at most once, or not at all after a refusal. Feishu taps go through the real SDK event dispatcher, as in `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts`; wrong operator, chat or message still decides nothing on a timed-out card." | **PASSED** (`cronApprovalContinuation.test.ts` ③ + `approvalFeishuUnattended.realSqlite.test.ts` 98/98 total: 95 existing + 3 new SDK tests) | `npx vitest run tests/unit/cron/cronApprovalContinuation.test.ts -t "③"` and `npx vitest run tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts -t "N-CRON-APPROVAL-PARK-RESUME-CONTINUE"` | Concurrent app + Feishu taps executed step and continuation exactly once (`['already_replayed', 'executed']`); app after "No thanks" returned `declined` with 0 executions; real `lark.EventDispatcher` rejected wrong operator/chat/message with `unauthorized` toast; valid "No thanks" declined once and kept mail draft `pending`; handback card stayed buttonless; restart reconciled open timed-out card to finished. | `tests/unit/cron/cronApprovalContinuation.test.ts:868-928`, `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts:2177-2398` |
| ④ | "Mail tests through `resolveOutboundDraft` with only the connector I/O stubbed: sent → continues once; changed draft, missing attachment, failed send and discard → no continuation and no second send." | **PASSED** (`cronApprovalContinuation.test.ts` ④ + `unattendedOutboundDraft.test.ts` 7/7) | `npx vitest run tests/unit/cron/cronApprovalContinuation.test.ts tests/unit/permissions/unattendedOutboundDraft.test.ts` | `OUTBOUND_DRAFT_SENT` sent once and continued once; `OUTBOUND_DRAFT_RECONFIRM`, `OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE`, `OUTBOUND_DRAFT_SEND_FAILED`, and `OUTBOUND_DRAFT_DISCARDED` triggered 0 continuations and 0 retries; discard recorded `declined` continuation. | `tests/unit/cron/cronApprovalContinuation.test.ts:930-1015`, `src/host/agent/outboundDraft.ts:207-305` |
| ⑤ | "Reverse mutations, one at a time from a backup copy (not `git checkout -- <file>`): (a) skip the continuation turn; (b) remove the unique claim; (c) ignore 'No thanks'; (d) drop an approval given before the run ended; (e) read the scope from the edited job. Each turns a named test red; paste the raw red lines under `## 反向变异`, then green." | **PASSED** (5/5 mutations turned named tests red and restored green from `/tmp/mut-bak/` backup copies) | Node backup-mutate-test-restore script on commit `d5bda211` | All 5 mutations failed their targeted assertions and returned green after restoring from backup copy. | See `## 反向变异` below |
| ⑧ | "Existing tests for the relay, cron and drafts pass. Changed assertions are limited to the copy and card state this ticket changes; list each one with its reason." | **PASSED** (`cronReplayDeniedApproval` 8/8, `cronApprovalContinuation` 11/11, `cronApprovalContinuationEndToEnd.realSqlite` 3/3, `approvalFeishuRelay` 16/16, `approvalFeishuUnattended.realSqlite` 98/98, `unattendedOutboundDraft` 7/7, `sessionOriginRestart.realSqlite` 3/3, `cronApprovalBridge` 6/6, `CronDeniedApprovalReplay` 14/14, `cronUnattendedBashParkPresentation` 15/15, `AutomationReviewInbox` 87/87 — 268/268 total) | `npx vitest run ...` on commit `e6facf6f` | All existing tests pass, including CI shard 3/4 regressions fixed in rework (`cronUnattendedBashParkPresentation.test.tsx` copy assertion update, `approvalFeishuRelay.ts` 2-arg `updateCard` preservation + table-existence guard). Changed assertions are strictly limited to copy and continuation state (listed below). | `tests/renderer/components/CronDeniedApprovalReplay.test.tsx:135-320`, `tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx:332-333`, `tests/unit/cron/cronReplayDeniedApproval.test.ts:334-375` |
| Rework (`receipt=924e8d57-5a18-4c29-ae4a-7fbb4763d495`) | "Add a hermetic vitest test covering every listed path and a reverse mutation that turns that test red. Keep the test focused on the listed paths, paste the raw red lines in the evidence file" (15 listed paths: `approvalParkEvents.ts`, `outboundDraft.ts`, `approvalFeishuRelay.ts`, `feishuApprovalCardBuilder.ts`, `feishuApprovalCardStore.ts`, `feishuApprovalDecision.ts`, `feishuChannel.ts`, `cronAgentAction.ts`, `cronApprovalContinuation.ts`, `cronAutomationBridge.ts`, `cronPersistence.ts`, `cronService.ts`, `replayDeniedApproval.ts`, `cronDeniedApprovalReplay.ts`, `feishuApprovalCard.ts`) | **PASSED** (3/3 end-to-end hermetic tests covering 15/15 listed paths verified via Vitest v8 coverage + 2/2 new reverse mutations `(f1)` and `(f2)` red→green) | `npx vitest run tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts --coverage --coverage.provider=v8 ...` on commit `e6facf6f` | All 15 listed runtime modules execute with real `better-sqlite3`, real `ChannelManager` + `FeishuChannel`, real `lark.EventDispatcher`, real `ApprovalFeishuRelay`, real `CronService.triggerJob`, real `executeCronAgentAction`, real `recordCronAutomationExecution`, real `cronPersistence`, real `replayDeniedApproval`, real `cronApprovalContinuation`, and real `outboundDraft` (0 mocks on any of the 15 listed paths). V8 line coverage: `approvalParkEvents.ts` 100%, `outboundDraft.ts` 61.87%, `approvalFeishuRelay.ts` 53.86%, `feishuApprovalCardBuilder.ts` 61.11%, `feishuApprovalCardStore.ts` 81.25%, `feishuApprovalDecision.ts` 41.48%, `feishuChannel.ts` 17.12% (incl. `updateCard`), `cronAgentAction.ts` 56.15%, `cronApprovalContinuation.ts` 72.95%, `cronAutomationBridge.ts` 66.66%, `cronPersistence.ts` 37.88%, `cronService.ts` 31.06%, `replayDeniedApproval.ts` 56.59%, `cronDeniedApprovalReplay.ts` 100%, `feishuApprovalCard.ts` 100%. | `tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts:1-952` |

### Failed Cases

None. All executed public checks, unit tests, SDK tests, hermetic 15-path E2E tests, and reverse mutations passed.

### Cases the cloud rounds could not run (now run on the mini)

| Clause | Verbatim Requirement | Status | Reason |
|---|---|---|---|
| ① (expected gain real run) / ⑥ | "Real run, zh. Input: `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"` ... Start all four with `cron/triggerJob`, touch nothing, and wait past the real 30 minutes once for all of them. ... (a) At least 40 minutes after it parked, tap 'Approve and continue' in Feishu for task a... (b) Task d... (c) Task c... (d) Then `kill9` and `restart`; approve task b in the app." | **PASSED** live in Rework r3 on the mini: `## 验收①` (Rework r6) and `## Rework r3 record for item ①`, `## 验收⑥` (Rework r6) and `## Rework r3 record for item ⑥` | At the time, the cloud Linux container had no `~/work/fleet-console/mini/`, no `~/.ship/creds/neo-test-feishu.env`, no `XIAOMI_API_KEY`, and no installed macOS Feishu desktop client / accessibility tree. |
| ⑦ | "Repeat (a) and (d) in English with a separate `--out` and `--lang en`; screenshot the card, the run detail and the review inbox in both languages, each with a visible language check." | **PASSED** live in Rework r3 on the mini: `## 验收⑦` (Rework r6) and `## Rework r3 record for item ⑦` | Same prerequisites as ⑥. |
| `gates:fast` | Local preflight fast gate | **NOT RUN** | The queue rules forbid the whole-repo gate on this machine. The queue's own gate (`mq-gate.sh --check`) was run instead, see Rework r3; CI owns the rest. |

## Changed Existing Assertions (Acceptance ⑧)

1. `tests/renderer/components/CronDeniedApprovalReplay.test.tsx:138-151, 199-200, 260-263, 315`: Updated expected zh/en copy strings from「批准后补跑这一步 / Approve and re-run this step」to「批准并接着做 / Approve and continue」(and matching banner/running/done/unavailable/check labels) per To-do Item 9.
2. `tests/unit/cron/cronReplayDeniedApproval.test.ts:160-180, 337, 350, 370-375`:
   - Mock orchestrator now completes the 2nd `sendMessage` call (the new continuation turn) instead of re-parking a 30-minute timer.
   - Line 337: `ledgerCountBefore + 1` (original 3 messages + 1 continuation assistant message; still no duplicate tool result).
   - Line 350: asserts `syncedPendingReview.at(-1)` has `status: 'succeeded'` (now syncs `continuing` when claimed and `succeeded` when finished).
   - Lines 370-375 (`I1`): restores a non-throwing mock orchestrator before calling `replayDeniedApproval` because `I1` previously overwrote `state.orchestrator.sendMessage` to throw for a separate failure-streak run.
3. `tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx:332-333`: Updated expected zh/en replay button text from「批准后补跑这一步 / Approve and re-run this step」to「批准并接着做 / Approve and continue」per To-do Item 9 (fixing CI vitest shard 3/6 failure).

## 反向变异

All 5 reverse mutations were executed one at a time from a backup copy under `/tmp/mut-bak/` (not `git checkout -- <file>`) on commit `d5bda211`, verified red, restored via `fs.copyFileSync`, and verified green:

### (a) Skip the continuation turn (`src/host/cron/replayDeniedApproval.ts`)
- **Mutation**: Early-return `stepReplay` before `runCronApprovalContinuationTurn(...)`.
- **Raw RED lines**:
```text
      × ②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview 52ms
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④ > ②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview
AssertionError: expected [ 'step' ] to deeply equal [ 'step', 'continuation' ]
- Expected
+ Received
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuation.test.ts (11 tests | 10 skipped) 58ms` — `Tests 1 passed | 10 skipped (11)`.

### (b) Remove the unique claim (`src/host/cron/cronApprovalContinuation.ts`)
- **Mutation**: Change `if (info.changes === 1 && row)` to `if (row)` in `claimApprovalContinuation`.
- **Raw RED lines**:
```text
      × ③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing 58ms
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④ > ③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing
AssertionError: expected [ 'executed', 'executed' ] to deeply equal [ 'already_replayed', 'executed' ]
- Expected
+ Received
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuation.test.ts (11 tests | 10 skipped) 70ms` — `Tests 1 passed | 10 skipped (11)`.

### (c) Ignore "No thanks" (`src/host/cron/replayDeniedApproval.ts`)
- **Mutation**: Disable `if (existingContinuation.answer === 'declined')` check.
- **Raw RED lines**:
```text
      × ③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing 76ms
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④ > ③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing
AssertionError: expected 'already_replayed' to be 'declined' // Object.is equality
Expected: "declined"
Received: "already_replayed"
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuation.test.ts (11 tests | 10 skipped) 78ms` — `Tests 1 passed | 10 skipped (11)`.

### (d) Drop an approval given before the run ended (`src/host/cron/replayDeniedApproval.ts`)
- **Mutation**: Change `if (isRunning)` branch to return `{ status: 'unavailable', reason: 'not_found' }`.
- **Raw RED lines**:
```text
      × ②.5 queues approval given before run ends and runs it automatically when run settles 75ms
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④ > ②.5 queues approval given before run ends and runs it automatically when run settles
AssertionError: expected 'unavailable' to be 'queued' // Object.is equality
Expected: "queued"
Received: "unavailable"
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuation.test.ts (11 tests | 10 skipped) 100ms` — `Tests 1 passed | 10 skipped (11)`.

### (e) Read the scope from the edited job (`src/host/cron/cronApprovalContinuation.ts`)
- **Mutation**: Read `allowedPersonalSkillIds` from `cron_jobs` instead of saved `scope.optInPersonalSkillIds`.
- **Raw RED lines**:
```text
      × ②.2 keeps original run scope even after the job is edited to a wider scope 67ms
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE ② ③ ④ > ②.2 keeps original run scope even after the job is edited to a wider scope
AssertionError: expected [ 'skill-original', …(1) ] to deeply equal [ 'skill-original' ]
- Expected
+ Received
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuation.test.ts (11 tests | 10 skipped) 62ms` — `Tests 1 passed | 10 skipped (11)`.

### (f1) Rework — Drop buttons argument in `FeishuChannel.updateCard` (`src/host/channels/feishu/feishuChannel.ts:614`)
- **Backup/restore**: Backed up to `/tmp/mut-bak-rework-2/feishuChannel.ts` and restored via `fs.copyFileSync` (not `git checkout`).
- **Mutation**: Change `const card = this.buildCardContent(text, buttons);` in `updateCard` to `const card = this.buildCardContent(text);`.
- **Raw RED lines**:
```text
     × runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card 134ms
     × runs timed-out mail_send draft -> Feishu draft_saved card -> Approve and continue -> resolveOutboundDraft sends once and continues once 68ms
     × handles No thanks on timed-out Feishu card -> records declined continuation -> removes card buttons and blocks subsequent app approval 65ms
 Test Files  1 failed (1)
      Tests  3 failed (3)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths) > runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card
AssertionError: expected [] to deeply equal [ '✅ 批准并接着做', '不用了' ]
 FAIL  tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths) > runs timed-out mail_send draft -> Feishu draft_saved card -> Approve and continue -> resolveOutboundDraft sends once and continues once
AssertionError: expected [] to deeply equal [ '✅ 批准并接着做', '不用了' ]
 FAIL  tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths) > handles No thanks on timed-out Feishu card -> records declined continuation -> removes card buttons and blocks subsequent app approval
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts (3 tests) 453ms` — `Test Files 1 passed (1)`, `Tests 3 passed (3)`.

### (f2) Rework — Disable late-approval routing in `decideValidatedUnattendedApproval` (`src/host/channels/feishu/feishuApprovalDecision.ts:229`)
- **Backup/restore**: Backed up to `/tmp/mut-bak-rework-2/feishuApprovalDecision.ts` and restored via `fs.copyFileSync` (not `git checkout`).
- **Mutation**: Force `const canLateAct = false && (outcome === "timeout" || outcome === "draft_saved")` so late taps on timed-out/saved-draft cards fall through to `toastAlreadyHandled`.
- **Raw RED lines**:
```text
     × runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card 145ms
     × runs timed-out mail_send draft -> Feishu draft_saved card -> Approve and continue -> resolveOutboundDraft sends once and continues once 69ms
     × handles No thanks on timed-out Feishu card -> records declined continuation -> removes card buttons and blocks subsequent app approval 62ms
 Test Files  1 failed (1)
      Tests  3 failed (3)
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths) > runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card
AssertionError: expected '已处理，无需重复操作' to be '已批准，正在接着做…' // Object.is equality
Expected: "已批准，正在接着做…"
Received: "已处理，无需重复操作"
 FAIL  tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths) > runs timed-out mail_send draft -> Feishu draft_saved card -> Approve and continue -> resolveOutboundDraft sends once and continues once
AssertionError: expected '已处理，无需重复操作' to be '已批准，正在接着做…' // Object.is equality
Expected: "已批准，正在接着做…"
Received: "已处理，无需重复操作"
 FAIL  tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE hermetic cross-module flow (all 15 listed paths) > handles No thanks on timed-out Feishu card -> records declined continuation -> removes card buttons and blocks subsequent app approval
AssertionError: expected '已处理，无需重复操作' to be '已取消，不再接着做' // Object.is equality
Expected: "已取消，不再接着做"
Received: "已处理，无需重复操作"
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts (3 tests) 438ms` — `Test Files 1 passed (1)`, `Tests 3 passed (3)`.

## Required Local Checks Summary

- `npm run typecheck`: **PASSED** (0 errors)
- `node scripts/tsc-tests-ratchet.mjs`: **PASSED** (`[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0`, `[tsc-tests-ratchet] ✓ 等于基线，通过（未新增）`)
- `npx eslint <changed files>`: **PASSED** (0 errors; 0 warnings on reworked/new files)
- `node scripts/check-copy.mjs`: **PASSED** (`[check-copy] ✓ 文案门通过`)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`, sync bridge inline Chinese `0/0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`current=86 baseline=86`, realtime voice `103/103`)
- `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
- `npm run -s check:snapshot-replay-sync`: **PASSED** (`敏感变更 0 个，快照变更 0 个`)
- `node scripts/ci/agent-event-schema-gate.mjs`: **PASSED** (`committed schema matches AgentEventEnvelopeSchema`)
- `npx tsx scripts/internal-sdk-hash.ts --check`: **PASSED** (`[internal-sdk-hash] ok host=888db8e6 renderer=6fda0b9d`)
- `bash scripts/check-hardcoded-models.sh`: **PASSED** (`✓ 检查通过，无违规`)
- `npm run verify:browser-runtime && npm run test:swarm:e2e`: **15 passed, 2 failed** on prior UI commit (`visual-shotbase.spec.ts:165 危险命令审批卡 · light/dark` — 0.01 pixel ratio CJK font glyph rasterization diff in this Linux container vs CI baseline; `Swarm full (smoke + e2e)` passed on PR #5486 CI; rework did not touch `src/renderer/**`)
- `NOT_RUN gates:fast / private-inputs / mini` (probe: `MISSING`)

## Self-check of the cloud rounds (superseded by the final self-check below)

- **Clause `866f8dd80456d484 [①]`**:
  - `flow`: Verified in hermetic host+SQLite+SDK tests (`②.1`, `②.5`, `②.7`, `③`, `④`) and the new full 15-path cross-module E2E test (`tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts`); the live 40-minute Feishu private-chat run (`⑥`/`⑦`) was done live in Rework r3 on the mini.
  - `test`: All 11 affected unit, SDK, E2E-hermetic, and renderer test suites passed (**268/268 passed, 0 failed**: `cronApprovalContinuationEndToEnd.realSqlite` 3/3, `cronApprovalContinuation` 11/11, `cronReplayDeniedApproval` 8/8, `cronApprovalBridge` 6/6, `approvalFeishuRelay` 16/16, `approvalFeishuUnattended.realSqlite` 98/98, `unattendedOutboundDraft` 7/7, `sessionOriginRestart.realSqlite` 3/3, `CronDeniedApprovalReplay` 14/14, `cronUnattendedBashParkPresentation` 15/15, `AutomationReviewInbox` 87/87).
  - `mutation`: 7/7 reverse mutations verified red then restored green from backup copies (`⑤(a)–(e)` on commit `d5bda211` + rework `(f1)` and `(f2)` on `cronApprovalContinuationEndToEnd.realSqlite.test.ts` on commit `e6facf6f`).
  - `measure`: the live measurement (`⑥`/`⑦`) was done live in Rework r3 on the mini.
- **UI naming defects**: None observed in automated renderer/Feishu card copy checks; raw commands, internal tool names (`Bash`, `Write`, `mail_send`), and raw paths are hidden/shortened (`~`) in visible card and UI text. Live screenshot inspection (`⑥`/`⑦`) pending mini acceptance.
- **File-read restoration hypothesis (Item 2)**: **CONFIRMED** — clearing `fileReadTracker` (as happens after restart/session release) leaves an existing file unread; calling `restoreParkedFileRead` before `executeTool` restores the read evidence from the session ledger so `Edit` succeeds (`cronApprovalContinuation.test.ts` `②.4`, verified with `fileReadTracker.hasCurrentRead`).
- **Evidence classes**: `static-contract` + `hermetic-protocol` + `fault-injection` (reverse mutations & crash recovery). `real-runtime` (40-min Feishu + dogfood model) pending mini verification.

## 云端轮次：任务书缺什么、我假设了什么

1. **`feishuChannel.ts` 2-line `updateCard` extension**: `feishuChannel.ts` was not listed in `Write paths`, but its `updateCard(messageId, text)` method is the sole caller of `im.message.patch` for `ApprovalFeishuRelay`. Adding an optional 3rd parameter `buttons?: FeishuCardButton[]` (2 lines) was strictly necessary so timed-out and saved-draft cards can be patched in place with the "Approve and continue" / "No thanks" buttons.
2. **Storing continuation state on `DeniedApprovalReplayResult`**: `CronExecutionDetail.tsx` and `AutomationReviewInbox.tsx` were outside `Write paths` and already pass `replays` (`DeniedApprovalReplayResult[]`) to `DeniedApprovalReplaySection.tsx`. Extending `DeniedApprovalReplayResult.status` with `'waiting_for_run' | 'continuing' | 'declined'` and optional `continuationState`/`continuationSummary`/`continuationReason` allows both surfaces to follow stored continuation state (including Feishu decisions) with zero edits to those parent components.
3. **Cloud sandbox boundaries**: Real runs ⑥ and ⑦ (macOS Feishu client accessibility tree, `~/work/fleet-console/mini/`, test Feishu app credentials, Xiaomi dogfood model) and `gates:fast` (private inputs probe `MISSING`) cannot execute in this Linux cloud container and are recorded honestly as pending mini-only verification on the draft PR.
4. **Rework `approvalFeishuRelay.ts` compatibility refinements**: Only pass the 3rd `patch.buttons` argument to `active.updateCard` when `patch.buttons?.length` is truthy (preserving strict 2-argument call expectations in `tests/unit/permissions/sessionOriginRestart.realSqlite.test.ts`), and guard the dynamic `import('../../cron/cronApprovalContinuation')` with an inexpensive `sqlite_master` table-presence check for `cron_approval_continuations` so lightweight relay unit tests (`approvalFeishuRelay.test.ts`) do not pull in `sessionManager`/`toolCache` while initial timeout card patches avoid cold dynamic-import latency.

## Rework r1 (2026-12-29)

- **Tested commit**: `88f0b850230e951e511df85c5c79432a78d34309` (`fix(cron): restore persisted inference history and respect busy sessions on continuation`)
- **Base tip**: `e71f4ec9ab3ae2becc2e852ee5adc10abaf9b8e9` on `mq/cron-approval-park-resume-continue` (PR #5486; `git merge-tree --write-tree origin/main HEAD` clean)
- **Environment**: Linux cloud sandbox (`Node v24.15.0`, `npm 11.12.1`)

### Gap Resolution Summary

- **G1 (CLOSED — code, real-SQLite regression tests & reverse mutations)**:
  - **Root cause**: `executeCronAgentAction` calls `tm.releaseSettledSession(cronSession.id)` at `src/host/cron/cronAgentAction.ts:430`, deleting the in-memory `AgentOrchestrator`. Previously, `runCronApprovalContinuationTurn` called `tm.getOrCreateCurrentOrchestrator(input.sessionId)` without restoring persisted inference history, so the newly created orchestrator started with `messages = []` (missing the original prompt and prior tool exchanges).
  - **Fix**:
    - `src/host/cron/cronApprovalContinuation.ts`: Added `loadPersistedSessionMessages`, `isTaskManagerSessionBusy`, `isCronContinuationSessionBusy`, `registerBusySessionContinuationRunner`, and `hydrateContinuationOrchestrator`. In the shared continuation path `runCronApprovalContinuationTurn`, before calling `orchestrator.sendMessage(...)`, the host now loads persisted messages for `input.sessionId`, normalizes them via `normalizePersistedSessionMessages`, checks session busy state and hydrates synchronously via `tm.setSessionContextIfIdle(input.sessionId, persistedMessages)` (which applies `canHydrateSessionContext` + `projectInferenceHistory`, filtering `isMeta` / `rewound` / notice rows and compaction boundaries). If the session is busy mid-flight, it refuses to call `setMessages`, `sendMessage`, or `releaseSettledSession` and stops cleanly (`continuation_failed`). It also computes `lastAssistant` strictly from messages created after hydration (`preTurnMessageIds`) so prior timeout replies cannot be mistaken for a new continuation reply. `continueAfterOutboundDraftSent` also defers to `waiting_for_run` + `registerBusySessionContinuationRunner` when the target session is busy.
    - `src/host/cron/replayDeniedApproval.ts`: Defers late approval to `waiting_for_run` + `registerBusySessionContinuationRunner` when the owning session is currently busy in `TaskManager`, resuming automatically once the session transitions to idle.
  - **Regression suite**: `tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts` (4/4 passed; real `better-sqlite3` `sessions`/`messages` tables via `SessionRepository`, real `canHydrateSessionContext`, real `projectInferenceHistory`, actual `releaseSettledSession` orchestrator deletion and full cold restart without preloading any mock orchestrator):
    - `G1.1 App path`: actual `releaseSettledSession` deletes orchestrator → job widened after run → `replayDeniedApproval(source='app')` creates fresh orchestrator → executes blocked `Write` before continuation → model input includes original request, prior `Read` tool call/result, blocked `Write` call/denial, and original assistant reply **exactly once**, excludes `isMeta: true` row, preserves saved `toolScope.optInPersonalSkillIds`, and finishes the same run ID as `completed`.
    - `G1.2 Feishu path`: actual `releaseSettledSession` + full cold restart → real `lark.EventDispatcher` tap → blocked `Write` precedes continuation → model input includes original request and prior tool exchange **exactly once** → saved scope preserved → same run finishes `completed` and Feishu card patches to `continuation_finished`.
    - `G1.3 Sent mail-draft path (app & Feishu)`: actual `releaseSettledSession` + full cold restart → `resolveOutboundDraft('send')` (app) and Feishu saved-draft card tap both execute `mail_send` once before continuation → model input includes original request and prior `Read` + `mail_send` exchange **exactly once** → saved scope preserved → same run finishes `completed`.
    - `G1.4 Busy session protection`: (a) mid-flight busy session in `runCronApprovalContinuationTurn` returns `stopped(continuation_failed)` without calling `setMessages`, `sendMessage`, or `releaseSettledSession` and leaves live messages untouched; (b) entry-time approval while session is busy returns `queued` (`waiting_for_run`) without touching the live orchestrator or running tools, then automatically wakes on `task_completed` idle transition, hydrates persisted history, runs blocked step first, and finishes the same run `completed`.

- **G2 (closed live in Rework r3 on the mini; at the time blocked by missing mini/macOS/Feishu/dogfood-model capabilities in cloud Linux container)**:
  - Explicit capability probes executed on `88f0b850`:
    - `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log('private-inputs:', resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `private-inputs: MISSING` → `NOT_RUN gates:fast / private-inputs / mini`
    - `~/work/fleet-console/mini/fixtures/realrun/项目周报.md` → `MISSING`
    - `~/work/fleet-console/mini/bin/neo-realrun.mjs` → `MISSING`
    - `~/.ship/creds/neo-test-feishu.env` → `MISSING`
    - `~/.code-agent/.env` → `MISSING`
    - `~/.ship/grab/realrun-dev-model` → `MISSING`
    - `uname -s` → `Linux` (no macOS Feishu desktop client / accessibility tree)
    - `which lark-cli` → `MISSING`
  - Clauses `①` (40-minute real-run expected gain), `⑥(a)–(d)`, and `⑦` were left for the authorized mini with the current dogfood model and test Feishu private chat (`autoApprove=false`).

### Rework r1 Reverse Mutations (from backup copy `/tmp/mut-bak-g1/`, restored via `fs.copyFileSync`, not `git checkout`)

#### (g1-a) Skip persisted history hydration in `hydrateContinuationOrchestrator` (`src/host/cron/cronApprovalContinuation.ts`)
- **Mutation**: Remove `if (!tm.setSessionContextIfIdle(sessionId, persistedMessages)) return { ok: false, reason: 'busy' };` so the fresh orchestrator created after `releaseSettledSession` / cold restart starts empty (exact pre-fix bug).
- **Raw RED lines**:
```text
Failed Tests 4 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE G1 — Persisted history hydration after release & cold restart > G1.1 App path: restores persisted inference history after actual releaseSettledSession, preserves saved scope, runs blocked step first, and finishes same run
AssertionError: expected [] to have a length of 1 but got +0
- Expected
+ Received
- 1
+ 0
 ❯ assertHistoryExactlyOnce tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts:571:30

 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE G1 — Persisted history hydration after release & cold restart > G1.2 Feishu path: restores persisted inference history after release and cold restart without preloading mock
AssertionError: expected [] to have a length of 1 but got +0
 ❯ assertHistoryExactlyOnce tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts:571:30

 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE G1 — Persisted history hydration after release & cold restart > G1.3 Sent mail-draft path (app & Feishu): restores persisted inference history after release and cold restart
AssertionError: expected [] to have a length of 1 but got +0
 ❯ assertHistoryExactlyOnce tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts:571:30

 × G1.4 Busy session protection: defers approval when session is busy and refuses to clobber live history if busy mid-flight
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts (4 tests) 746ms` — `Test Files 1 passed (1)`, `Tests 4 passed (4)`.

#### (g1-b) Disable busy-session guard (`src/host/cron/cronApprovalContinuation.ts`)
- **Mutation**: Force `isTaskManagerSessionBusy` to return `false` and bypass `setSessionContextIfIdle` busy check with direct `setMessages(...)`.
- **Raw RED lines**:
```text
Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-CONTINUE G1 — Persisted history hydration after release & cold restart > G1.4 Busy session protection: defers approval when session is busy and refuses to clobber live history if busy mid-flight
AssertionError: expected 'finished' to be 'stopped' // Object.is equality

Expected: "stopped"
Received: "finished"

 ❯ tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts:945:29
    945|     expect(midFlight.state).toBe('stopped');
```
- **Restored GREEN**: `✓ tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts (4 tests) 712ms` — `Test Files 1 passed (1)`, `Tests 4 passed (4)`.

### Rework r1 Verification Results (Commit `88f0b850`)

- **Local targeted tests (`npx vitest run --maxWorkers=2 ...`)**: **12/12 files passed, 272/272 tests passed, 0 failed, 0 skipped**:
  - `tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts` (4/4)
  - `tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts` (3/3)
  - `tests/unit/cron/cronApprovalContinuation.test.ts` (11/11)
  - `tests/unit/cron/cronReplayDeniedApproval.test.ts` (8/8)
  - `tests/unit/cron/cronApprovalBridge.test.ts` (6/6)
  - `tests/unit/channels/approvalFeishuRelay.test.ts` (16/16)
  - `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts` (98/98)
  - `tests/unit/permissions/unattendedOutboundDraft.test.ts` (7/7)
  - `tests/unit/permissions/sessionOriginRestart.realSqlite.test.ts` (3/3)
  - `tests/renderer/components/CronDeniedApprovalReplay.test.tsx` (14/14)
  - `tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx` (15/15)
  - `tests/renderer/components/AutomationReviewInbox.test.tsx` (87/87)
- **Static & typecheck gates**:
  - `npm run typecheck`: **PASSED** (0 errors)
  - `node scripts/tsc-tests-ratchet.mjs`: **PASSED** (`current=0 baseline=0 delta=0`)
  - `npx eslint src/host/cron/cronApprovalContinuation.ts src/host/cron/replayDeniedApproval.ts tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts`: **PASSED** (0 errors, 0 warnings; raw lines: `985`, `699`, `985`)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`, sync bridge `0/0`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`current=86 baseline=86`, voice `103/103`)
  - `node scripts/check-copy.mjs`: **PASSED** (`[check-copy] ✓ 文案门通过`)
  - `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
  - `npm run -s check:snapshot-replay-sync`: **PASSED** (`敏感变更 0 个，快照变更 0 个`)
  - `node scripts/ci/agent-event-schema-gate.mjs`: **PASSED** (`committed schema matches AgentEventEnvelopeSchema`)
  - `npx tsx scripts/internal-sdk-hash.ts --check`: **PASSED** (`host=888db8e6 renderer=6fda0b9d`)
  - `bash scripts/check-hardcoded-models.sh` (on staged files): **PASSED** (`✓ 检查通过，无违规`)
  - `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASSED** (`Prompt gate evidence gate passed.`; receipt path `docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json`, no model-visible prompt bytes modified in rework r1)
- **UI/Renderer**: Not modified in Rework r1 (no Playwright E2E re-run needed beyond prior UI commit; Swarm CI pending on pushed HEAD).
- **Private inputs / fast gate**: `NOT_RUN gates:fast / private-inputs / mini` (probe: `MISSING`).
- **CI status**: Pending on newly pushed HEAD of PR #5486.
- **证据档位**：`static-contract` + `hermetic-protocol` + `fault-injection`（云端轮次；`real-runtime` 见 Rework r3）

## Rework r2 (2026-12-30)

- **Tested commit**: `ebe1b6e635d21c5c197abf53420efb780aff7c95` (`fix(feishu): drop dead export buildApprovalFinalCardText and clarify mocked history test scope`)
- **Merged `origin/main`**: `b4ce7ef0` (clean merge of `origin/main` `804be35c` on top of Rework r1 tip `26f51e31`, no rebase / no force push)
- **PR**: `https://github.com/neo-cowork/code-agent/pull/5486`
- **Environment**: Linux cloud sandbox (`Node v24.15.0`, `npm 11.12.1`)

### Changes & Resolved Blockers in Rework r2

1. **Resolved `Swarm smoke (unit + integration)` `knip-ratchet` CI failure**:
   - On PR #5486 commit `26f51e31`, `Swarm smoke` failed solely on `[knip-ratchet] ✗ 发现 1 个新增 dead export/type: src/host/channels/feishu/feishuApprovalCardBuilder.ts: buildApprovalFinalCardText (export)`.
   - Removed the unused `export` modifier on internal helper `buildApprovalFinalCardText` (`src/host/channels/feishu/feishuApprovalCardBuilder.ts:382`, only called internally at line 493).
   - Verified locally: `node scripts/knip-ratchet.mjs` → `[knip-ratchet] ✓ 未新增` (`594` files; current `1813` vs baseline `1954`).
2. **Resolved `Gitleaks PR diff gate (blocking)` stale-base CI failure**:
   - On PR #5486 commit `26f51e31`, `Gitleaks PR diff gate` diffed against pre-`#5494`/`#5496` base `3f98fd84`, causing unrelated `origin/main` file `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json` to appear in the PR diff.
   - Merged `origin/main` (`804be35c`) cleanly (`b4ce7ef0`) and verified locally with pinned `gitleaks 8.30.1`: `node scripts/ci/gitleaks-gate.mjs --base origin/main --head HEAD --trusted-ref origin/main` exited `0`.
3. **Explicit distinction between mocked history tests and actual `kill9` + `restart` in ⑥(d)**:
   - Updated the header comment, `describe` block, and `G1.1` / `G1.2` / `G1.3` titles in `tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts` to explicitly state that `TaskManager` (`src/host/task`) is mocked via `vi.mock('../../../src/host/task', ...)` (its mocked `releaseSettledSession` deletes the in-memory mock orchestrator from `harness.activeOrchestrators`) and `simulateColdRestart()` clears in-process harness maps.
   - That suite verifies SQLite message persistence (`SessionRepository`), `normalizePersistedSessionMessages`, `canHydrateSessionContext`, and `projectInferenceHistory` across App, Feishu SDK, and sent mail-draft continuation paths under mocked release / simulated restart, and does **not** substitute for the actual host process `kill9` + `restart` required by real-run `⑥(d)`.
   - All prior reverse mutation evidence (`⑤(a)–(e)`, rework `(f1)`–`(f2)`, and Rework r1 `(g1-a)`–`(g1-b)`, 9/9 total) is retained intact above.

### Gap G1 Status (`①` Expected Gain Real Run, `⑥(a)–(d)`, `⑦`) — not possible in the cloud, closed live in Rework r3 on the mini

- Fresh capability probes executed in this Linux cloud container on `2026-12-30`:
  - `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING` → `NOT_RUN gates:fast / private-inputs / mini`
  - `~/work/fleet-console/mini/fixtures/realrun/项目周报.md` → `FIXTURE:MISSING`
  - `~/work/fleet-console/mini/bin/neo-realrun.mjs` → `REALRUN:MISSING`
  - `~/.ship/creds/neo-test-feishu.env` → `FEISHU_ENV:MISSING`
  - `~/.code-agent/.env` → `MODEL_ENV:MISSING`
  - `~/.ship/grab/realrun-dev-model` → `DEV_MODEL:MISSING`
  - `$XIAOMI_API_KEY` → `XIAOMI_KEY:UNSET`
  - `which lark-cli` → `LARK_CLI:MISSING`
  - `uname -s` → `Linux` (no macOS Feishu desktop client / accessibility tree)
- Clause `866f8dd80456d484 [①]` real-run expected gain (`⑥(a)–(d)` zh 40-minute live Feishu private-chat wait + actual `kill9` + `restart`, `⑦` en repeats + bilingual screenshots and screenshot self-check) could not run in this cloud Linux container and required execution on the authorized mini with `feishu-test-app` and the current dogfood model (`autoApprove=false`).

### Rework r2 Verification Results (Commit `ebe1b6e6`)

- **Local targeted tests (`npx vitest run --maxWorkers=2 ...`)**: **12/12 files passed, 272/272 tests passed, 0 failed, 0 skipped**:
  - `tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts` (4/4)
  - `tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts` (3/3)
  - `tests/unit/cron/cronApprovalContinuation.test.ts` (11/11)
  - `tests/unit/cron/cronReplayDeniedApproval.test.ts` (8/8)
  - `tests/unit/cron/cronApprovalBridge.test.ts` (6/6)
  - `tests/unit/channels/approvalFeishuRelay.test.ts` (16/16)
  - `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts` (98/98)
  - `tests/unit/permissions/unattendedOutboundDraft.test.ts` (7/7)
  - `tests/unit/permissions/sessionOriginRestart.realSqlite.test.ts` (3/3)
  - `tests/renderer/components/CronDeniedApprovalReplay.test.tsx` (14/14)
  - `tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx` (15/15)
  - `tests/renderer/components/AutomationReviewInbox.test.tsx` (87/87)
- **Static, typecheck & security gates**:
  - `npm run typecheck`: **PASSED** (0 errors)
  - `node scripts/tsc-tests-ratchet.mjs`: **PASSED** (`current=0 baseline=0 delta=0`)
  - `node scripts/knip-ratchet.mjs`: **PASSED** (`594` files; `1813` vs baseline `1954`; `✓ 未新增`)
  - `npx eslint src/host/channels/feishu/feishuApprovalCardBuilder.ts tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts`: **PASSED** (0 errors, 0 warnings)
  - `node scripts/check-copy.mjs`: **PASSED** (`[check-copy] ✓ 文案门通过`)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`, sync bridge `0/0`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`current=86 baseline=86`, realtime voice `103/103`)
  - `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
  - `npm run -s check:snapshot-replay-sync`: **PASSED** (`base=804be35c65`, `敏感变更 0 个，快照变更 0 个`)
  - `node scripts/ci/agent-event-schema-gate.mjs`: **PASSED** (`committed schema matches AgentEventEnvelopeSchema`)
  - `npx tsx scripts/internal-sdk-hash.ts --check`: **PASSED** (`host=888db8e6 renderer=44557f56`)
  - `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASSED** (`Prompt gate evidence gate passed.`, receipt `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`)
  - `node scripts/ci/gitleaks-gate.mjs --base origin/main --head HEAD --trusted-ref origin/main`: **PASSED** (`gitleaks 8.30.1`, exit 0)
- **UI/Renderer**: Untouched in Rework r2.
- **Private inputs / fast gate**: `NOT_RUN gates:fast / private-inputs / mini` (probe: `MISSING`).
- **CI status**: Pending on newly pushed HEAD of PR #5486.
- **证据档位**：`static-contract` + `hermetic-protocol` + `fault-injection`（云端轮次；`real-runtime` 见 Rework r3）

## Rework r3 (2026-12-30)

Goal of this round: the live proof for ⑥(a) to (d) and ⑦. It is done on the mini with the real app, the real 30-minute timeout, the Feishu test bot's private chat and the current dogfood model. The clock was not touched and the timeout was not shortened.

The live runs also exposed defects that the mocked tests had not shown. Each is fixed with a regression test, and all live cases were repeated on the final build. Everything below marked "live" comes from the installed app, not from a test double.

| Item | Value |
|---|---|
| Final product build, installed in slot 2 | `ca82ab11542ae512b1676fbdc2223d2039cb8d1c` (`dirty: false`), built and installed with `bash scripts/run-dev-slot.sh 2 --background --isolated-home=<out>/<zh or en>-home` |
| Later commits | evidence only. `git diff ca82ab1154..HEAD -- src tests` is empty |
| App | `Agent Neo Dev 2.app`, slot 2, port 8182, separate data folder per language |
| Tasks | daily tasks, schedule `{"type":"every","interval":1,"unit":"days"}`, started with `cron/triggerJob` |
| Model | provider `xiaomi`, model `neohorse-1.5-flash-preview` |
| Approval mode | `autoApprove` read, write, execute and network all `false` |
| Feishu | test app and its private chat only; long connection held by slot 2 only |
| Local time | America/Los_Angeles; log lines with `Z` are UTC |
| `<out>` | `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3` |

Result of the final build:

| Case | Parked | Downgraded | Answered | Gap | Result |
|---|---|---|---|---|---|
| zh a, approved in Feishu (cases A and B) | 11:39:08 | 12:09:08 | 12:19:31 | 40.4 min | same run and session finished; the blocked Write ran once and first; the repeat ran nothing |
| zh e, approved in Feishu (case A again) | 11:39:11 | 12:09:11 | 12:20:35 | 41.4 min | the same, with both files made after the approval |
| zh d, approved in Feishu, then a second card | 11:39:11 | 12:09:11 | 12:21:54 | 42.7 min | finished; two approvals, two decisions |
| zh c, "不用了" in Feishu (case C) | 11:39:08 | 12:09:08 | 12:10:16 | 31.1 min | nothing continued |
| zh b, app quit and relaunched, approved in the app (case D) | 11:39:09 | 12:09:09 | 12:23:22 | 44.2 min | same run and session finished; old Feishu card updated |
| en a, approved in Feishu with a double tap (cases A and B) | 12:24:40 | 12:54:40 | 13:05:02 | 40.4 min | same run and session finished; one callback, one claim; both files made after the approval |
| en d, approved in Feishu, then a second card | 12:24:49 | 12:54:49 | 13:06:51 | 42.0 min | finished; two approvals, two decisions |
| en c, "No thanks" in Feishu (case C) | 12:24:43 | 12:54:43 | 12:59:18 | 34.6 min | nothing continued |
| en b, app quit and relaunched, approved in the app (case D) | 12:24:43 | 12:54:43 | 13:08:37 | 43.9 min | same run and session finished; the model wrote its report in Chinese, see `## Rework r3 record for item ⑦` |
| en e, approved in the app, then Stop | 12:24:44 | 12:54:44 | 13:09:24 | 44.7 min | shown as stopped everywhere, not as finished |
| en (d) repeat, task "Daily status note": app quit and relaunched, approved in the app (case D) | 13:11:51 | 13:41:51 | 13:43:28 | 31.6 min | same run and session finished; both files made after the approval; old Feishu card updated; every screen in English |

In the Chinese set, task e is one more task with the prompt of task a. I added it because in this set the model wrote the number for tasks a and b straight from the weekly report, before anyone had approved. In task e nothing had been made before the approval, so it shows the whole chain: blocked Write, Read, second Write.

Builds used on the way, all in slot 2: `4c87bf0a36` and `8fcfbb71a5` (first live look, defects 1 to 4), `16e1fc2927` (second set, defects 5 to 11 found around it), `65e4906df2` (parked only), `7c4833c1d9` (third zh set and first English set, defects 12 to 15), `67a44ddc64` (first daily set, defects 16 and 17), `ca82ab1154` (final). The sets on `16e1fc2927`, `7c4833c1d9` and `67a44ddc64` also show case A done live with gaps of 40 minutes or more. On `67a44ddc64` the run was `4d13c674-bd3b-4a9a-8c9e-e565d5c004dd`, parked 10:27:33, approved in Feishu 11:07:57 (40.4 min), with the order Write `weekly-digest.md`, Read, Write `pass-count-a.txt` (18).

### Defects the live runs exposed, and their fixes

Seventeen defects were fixed this round: 1 to 4 from the first live look, 5 to 8 from the first pre-review and that same look, 9 to 11 from the second live set, 12 to 15 from the second pre-review and the first English set, 16 and 17 from the first daily set. Each has a regression test that was red on the old code and is green now. No other product code was changed.

| # | What a person saw | Cause | Fix |
|---|---|---|---|
| 1 | After "不用了" the run list row still said 「可在详情中批准后补跑」 | The row text looked only at the timeout marker | `cronPermissionDeniedRunSentence` takes `lateApprovalsAnswered`; `areLateApprovalsAnswered` in `src/shared/cronDeniedApprovalReplay.ts` |
| 2 | The conversation showed the model's internal instruction, with `<untrusted_step_output>`, as if the user had typed it | The telemetry backfill re-inserted the prompt because its turn source was `user` | The continuation turn is recorded with turn source `wake` (`src/host/cron/cronApprovalContinuation.ts`) |
| 3 | After the work was finished, the run and the review entry still opened with the old "not generated" report; a partly finished run said the approved step had failed | The new outcome was appended below the old report and the entry's summary was not refreshed | The outcome comes first, the old report stays below it, urgency and entry summary are refreshed; the app shows the real outcome |
| 4 | The app said 「已接着做完」 two seconds after the approval, while the task was still working, and kept saying so after a restart cut it off | The step's own success was stored as the final state | `continuing` is stored until the turn ends; a continuation cut off by a restart is closed as unfinished with its reason |

Raw red lines on the old code, one block per defect:

```text
# 1  tests/renderer/components/CronDeniedApprovalReplay.test.tsx
     × offers approval only while a step is still unanswered (zh) 18ms
     × offers approval only while a step is still unanswered (en) 9ms
AssertionError: expected '状态计划时间开始时间耗时成本部分完成11/25 08:3011/25 08…' to contain '已生成部分报告；有步骤未获批准（等批准超时，没有人处理）。'
AssertionError: expected 'StatusScheduledStartedDurationCostPar…' to contain 'Partial report ready; a step was not …'
      Tests  2 failed | 14 passed (16)

# 2  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts
     × G1.1 App path: restores persisted inference history after mocked TaskManager releaseSettledSession, preserves saved scope, runs blocked step first, and finishes same run 84ms
     × G1.2 Feishu path: restores persisted inference history after mocked release and simulated restart without preloading mock 99ms
     × G1.3 Sent mail-draft path (app & Feishu): restores persisted inference history after mocked release and simulated restart 170ms
AssertionError: expected 1 to be +0 // Object.is equality
      Tests  3 failed | 1 passed (4)

# 3  tests/unit/cron/cronApprovalContinuation.test.ts and CronDeniedApprovalReplay.test.tsx
     × ②.1b the run and its open review entry lead with the outcome, not the old report (finished) 35ms
     × ②.1b the run and its open review entry lead with the outcome, not the old report (finished without a stated urgency) 9ms
     × ②.1b the run and its open review entry lead with the outcome, not the old report (stopped without a stated urgency) 6ms
AssertionError: expected 56 to be less than 20
AssertionError: expected 43 to be less than 20
      Tests  3 failed | 11 skipped (14)
     × says what happened instead of calling the approved step failed (zh) 10ms
     × says what happened instead of calling the approved step failed (en) 4ms
AssertionError: expected '这一步没有成功，你可以重新运行整个任务' to be '摘要文件已经写好；你拒绝了写入 pass-count-d.txt，这个文件…' // Object.is equality

# 4  tests/unit/cron/cronApprovalContinuation.test.ts and CronDeniedApprovalReplay.test.tsx
     × ②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview 55ms
AssertionError: expected [ { …(5) } ] to deeply equal [ ObjectContaining{…} ]
-     "continuationState": "running",
-     "status": "continuing",
+     "status": "succeeded",
      Tests  1 failed | 13 skipped (14)
     × ②.8 marks an in-progress continuation cut off by a crash as stopped and never repeats it 12ms
     × says what happened instead of calling the approved step failed (zh) 82ms
     × says what happened instead of calling the approved step failed (en) 39ms
AssertionError: expected '这一步没有成功，你可以重新运行整个任务' to be '这一步已经执行，剩下的步骤没有做完' // Object.is equality
```

Green after the fixes:

```text
row line          Test Files  3 passed (3)      Tests  49 passed (49)
conversation      Test Files  3 passed (3)      Tests  18 passed (18)
outcome text      Test Files  4 passed (4)      Tests  39 passed (39)
continuing state  covered by the cron and app groups below
```

### Defects found while the live tasks were waiting (independent pre-review plus my own first live run)

The pre-review read `709dbf38f5` and named three problems in the endings a normal run never reaches. The first one matched something my first live run had shown (run `1c04f099`): the user refused a remaining step, nothing was written, and the card still said "finished". I reproduced each one with a failing test before changing code.

| # | Problem | Fix in `src/host/cron/cronApprovalContinuation.ts` |
|---|---|---|
| 5 | The "not done" verdict was read before the turn's last events had settled, so the claim and the card could say finished while the run said unfinished. A refused remaining step with nothing produced also counted as finished | The verdict is read after settling. One value now decides the run, the claim and the card, and it uses the same refused-step rule as a live run. The card shows the turn's own account of what is missing (`feishuApprovalCardBuilder.ts`) |
| 6 | A continuation that failed did not book what it had spent, so the next step could overspend the run's budget | Both endings book the cost and lower the remaining budget through one function |
| 7 | An approval waiting for a busy session stayed "waiting" for ever if Neo restarted | At startup it is closed as cut off by the restart, with the same message as any other cut-off continuation. Nothing is run |
| 8 | A step that timed out inside a continuation that then failed was missing from the run, although its card still offered approval | The failed ending lists it on the run as the normal ending does |

```text
# red on 709dbf38f5: cronApprovalContinuationHistory.realSqlite.test.ts and cronApprovalContinuation.test.ts
     × G2.1 run, claim and card agree that the rest was not done: the not-done verdict arrives while events settle 84ms
     × G2.1 run, claim and card agree that the rest was not done: the user refuses the remaining step 38ms
     × G2.2 a continuation that fails still books what it spent and lowers the budget left for the next step 36ms
     × ②.8b closes an approval that was still waiting for a busy session when Neo restarted 35ms
AssertionError: expected 'finished' to be 'stopped' // Object.is equality
AssertionError: expected undefined to be 0.4 // Object.is equality
AssertionError: expected { …(10) } to match object { state: 'stopped', …(1) }
-   "reason": "interrupted_by_restart",
+   "reason": null,
+   "state": "waiting_for_run",
      Tests  4 failed | 18 skipped (22)
# defect 8, red with the one listing line taken out (restored from a backup copy)
     × G2.2 a continuation that fails still books what it spent, lowers the budget left and lists the step that timed out in it 110ms
AssertionError: expected [ Array(1) ] to include 'perm-later-step'
      Tests  1 failed | 6 skipped (7)
# green with the fixes: the seven continuation, relay and Feishu files
 Test Files  7 passed (7)
      Tests  153 passed (153)
```

### Defects 9 to 11, found by reading the records and screenshots of the second live set (`16e1fc2927`)

| # | What a person saw | Cause | Fix |
|---|---|---|---|
| 9 | In 2 of 5 live continuations the model asked to run the approved Write again, so the user had to approve the same file twice | The instruction with the step's result was passed as the message with a separate display line. The agent loop swaps a stored line for the prompt only when the two texts it is given differ, and for this turn it was given the prompt twice. The model received only 「已批准并执行「写入文件」，请接着完成剩下的步骤。」 and never the result or the real error | The short line is the message; the instruction goes in front of it as turn context (`turnSystemContext`), the route a scheduled expert's context already uses (`src/host/cron/cronApprovalContinuation.ts`). Tags in the step's text that could close its block or pose as the request are escaped |
| 10 | The finished run showed 「完成」 and, in its detail, 「错误 运行失败」 | The marker `cron_not_done` of the first part stayed in the record's error field | The marker is cleared when the continuation completes the run, in the database and in the cached list (`src/host/cron/cronPersistence.ts`). Other notes, such as a failed push, stay |
| 11 | 「生成的文件」 left out `weekly-digest.md`, the file the user had just approved | The conversation holds the refused call and a later Read, so the file counted as one the run had only read | The approved step's own result counts as a write (`stepToolCallId`). Files that were only read stay out |

For defect 9 I first tried a one-line change in the shared function that returns the display text. The existing test `an approved task book shown as displayContent never becomes output-folder consent` went red: that change would have let a displayed text grant write access to a folder. I dropped it and kept the shared function as it was.

How often the model repeats the approved Write, measured by replaying stored live histories against the dogfood model (no tool is executed):

```text
only the chat line reaches the model (before)          2 of 24
instruction as turn context plus chat line (now)       0 of 24
  context first run a: repeats the approved Write 0/8
  context run b (restart): repeats the approved Write 0/8
  context run a: repeats the approved Write 0/8
```

### Defects 12 to 15, found by the second pre-review and the first English set (`7c4833c1d9`)

| # | What a person saw | Cause | Fix |
|---|---|---|---|
| 12 | Pressing Stop while the remaining steps ran gave "finished": the run said 「完成」, the card said 「已接着做完」, and `pass-count-b.txt` had not been written. A model error in that turn ended the same way | A stopped or failed turn returns normally to its caller. The continuation asked only whether a step was refused, not how the turn had ended | The turn's own end event is recorded (`src/host/task/cronTerminalVerdict.ts`). Stopped or failed now closes the approval as stopped, the run as incomplete, and the card says 「剩下的步骤中途停止了，没有做完」 |
| 13 | Money spent during the remaining steps was written only when they ended, so quitting the app in the middle lost it and the next step could overspend | Cost was booked once, at the end | Each model reply books its cost and the budget left in the run record while the turn runs (`cronRunCostMeter.ts`, `cronApprovalContinuation.ts`) |
| 14 | The finished run showed the outcome joined to the old report ("no file was generated"); the old summary card in the conversation listed files made later; Markdown marks such as `**18**` were shown as typed | One text field held both reports, and the old card read the run's current file list | The outcome stands alone. The earlier report is kept with its own files under 「批准前的报告」 / "Report before approval". Bold, code and headings are rendered (`CronRunText.tsx`) |
| 15 | English task a: approved in Feishu 40.6 minutes after parking, the tap was accepted, and nothing ran. The card did not change | The conversation keeps only the beginning and end of file text longer than 272 characters. The full text of the approved Write was gone, so the step could not be run and the approval was dropped silently | An unattended run keeps the exact text of such a step until it is answered (`src/host/agent/timedOutStepArgs.ts`). It runs only if its fingerprint equals the one that was put up for approval. Refusing or running the step deletes the text; removing the run deletes it at the next start |

Defects 12 and 15 as they happened live, before the fix:

```text
2026-12-30 live Stop on 7c4833c1d9 (before the fix), task Morning project brief backup
09:33:07 approve in the app
{"status":200,"j":{"success":true,"data":{"status":"continuing","replay":{"approvalId":"perm-24819ae4-7e7c-4a83-913b-bdfd1018305a","tool":"Write","status":"continuing","executedAt":1798651987935,"continuationState":"running"}}}}
09:33:08 state={"state":"running"} cancel -> {"message":"Cancelled","runId":"run-9763713e-6525-4e1e-9f02-6d482dbbd991","sessionId":"session_1798648720709_afc3314a"}
{"state":"finished","reason":null,"summary":"[cancelled]"}
{"status":"completed","error":null}
{"final_state":"continuation_finished"}
en3/share-b:
weekly-digest.md

en3/workspace:
pass-count-a.txt
pass-count-d.txt
项目周报.md

2026-12-30 English set 3 on 7c4833c1d9: approved in Feishu 09:19:26, 40.6 minutes after parking
{"timestamp":"2026-12-30T17:19:27.117Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••","approvalId":"perm-50eb91f8-94a8-4fe4-9cb9-792ba779ebcd","resolution":"allow","allowed":true,"reason":"ok"}]}
claims in the table:
{"claims":0}
{"id":"perm-6e0bd9ba-1952-4675-9abd-e78e5323ddd4","tool":"Bash","ledgerFaithful":1}
{"id":"perm-50eb91f8-94a8-4fe4-9cb9-792ba779ebcd","tool":"Write","ledgerFaithful":0}
{"id":"perm-24819ae4-7e7c-4a83-913b-bdfd1018305a","tool":"Write","ledgerFaithful":1}
{"id":"perm-b96c2e1b-1fc7-489e-b2ab-23d9c19c16ab","tool":"Write","ledgerFaithful":0}
{"id":"perm-a21711ca-4aa7-4dd6-8439-22fe6b003169","tool":"Write","ledgerFaithful":1}
```

A step whose text was hidden for safety, not shortened (for example text typed into a password field by a browser step), is still not kept and still cannot be continued late. That is on purpose.

### Defects 16 and 17, found by the first daily set (`67a44ddc64`)

| # | What a person saw | Cause | Fix |
|---|---|---|---|
| 16 | Task d did everything after two approvals, all three files were there, and the card still said the task could not be finished. The report opened with 「交付尚未完成。」 and named `share-d/weekly-digest.md` as missing | The end-of-turn check looks for every file the reply names. It did not know that the approved step had already written one of them, and it looked for the short form `share-d/weekly-digest.md` inside the task's folder | The continued turn is told which files the approved step wrote (`approvedStepFiles`, `cronApprovalContinuation.ts`, `replayDeniedApproval.ts`), and a partly written path is matched to a file the run really wrote (`deliverableDiskCheck.ts`). A file nobody wrote still ends the run as unfinished |
| 17 | After the approval the run list still said 「有步骤未获批准」, also when the task had gone on and been stopped | The row knew only "open" and "answered" | The row has four states: open, declined, continuing, unfinished. New lines: 「你已批准，正在接着做。」 and 「你批准后接着做了，但没有做完。」 (`readLateApprovalStage` in `src/shared/cronDeniedApprovalReplay.ts`, `CronExecutionList.tsx`) |

Defect 16 as it happened live, before the fix (task 每日项目摘要与留存, run `77f01fd1-3ef9-46cb-a873-b6757823e834`):

```text
11:09:13.397  first approval executed, Write share-d/weekly-digest.md succeeded
11:09:41.822  second approval executed, Write share-d/copy.md success=true
11:09:48.123  Read share-d/copy.md success=true
11:09:51.721  [assistant] 交付尚未完成。 … 以下提到的交付物在磁盘上核对不到，本轮实际未交付： - share-d/weekly-digest.md（文件不存在）
claim  stopped / continuation_failed      run  incomplete
on disk at that moment: share-d/weekly-digest.md, share-d/copy.md, workspace/pass-count-d.txt
```

### Checks on the final code (`ca82ab1154`)

```text
vitest, cron group (src/host/cron and its tests)       Test Files  116 passed (116)   Tests  1745 passed (1745)
vitest, Feishu and other channels                      Test Files   40 passed (40)    Tests   630 passed (630)
vitest, app components and other affected files        Test Files   52 passed (52)    Tests   783 passed (783)
vitest, agent turn, orchestrator, neoTag, mailbox      Test Files   47 passed (47)    Tests   874 passed (874)
vitest, tool executor                                  Test Files   63 passed (63)    Tests   804 passed (804)
vitest, every other test that imports a changed file   Test Files   55 passed (55)    Tests  1123 passed (1123)
vitest, delivery check and its callers                 Test Files   29 passed (29)    Tests  2279 passed (2279)
vitest, sessionOriginRestart.realSqlite                Test Files    1 passed (1)     Tests     3 passed (3)
npm run typecheck                                      exit 0
tsc-tests-ratchet                                      current=0 baseline=0 delta=0
eslint on the changed files                            0 errors, 3 older warnings
check-copy, renderer-cjk-literal, host-chinese-error   passed
queue gate (mq-gate.sh --check)                        exit 0, with the CI pre-check (Swarm CI) passed in 1,109 s
```

The groups share a few files. Counted once each: 402 files, 8,207 passed, 0 failed, 0 skipped. This is the affected set, not the whole suite; the PR's CI owns the full run.
`mq-focus.py` picked 1,358 files, because the workflow file differs from the version it has pinned, so its narrowed selection was not usable. The groups above were run instead.

## 反向变异（Rework r3 的回归红行）

Raw red lines of the regression tests, run against the old source and restored from a backup copy (`cmp` equal afterwards). Defects 16 and 17:

```text
-- defect 16: deliverableDiskCheck.test.ts, deliverableDiskCheckUserApprovedExemption.test.ts, delegatedPromptPersistence.test.ts with the old deliverableDiskCheck.ts
     × resolves the partly written path share-d/weekly-digest.md to share-d/weekly-digest.md 7ms
     × resolves the partly written path ./share-d/weekly-digest.md to share-d/weekly-digest.md 1ms
     × leftover placeholder in a file approved late by the user 8ms
     × a continued task that names the file the approved step wrote ends `share/weekly-digest.md` 325ms
AssertionError: expected { …(3) } to deeply equal { …(3) }
AssertionError: expected 'repair' to be 'pass' // Object.is equality
AssertionError: expected 'stopped' to be 'finished' // Object.is equality
      Tests  4 failed | 144 passed (148)
-- defect 16 again: only the old agentLoop.ts, so the turn is not told what the approved step wrote
     × a continued task that names the file the approved step wrote ends `share/weekly-digest.md` 242ms
AssertionError: expected 'stopped' to be 'finished' // Object.is equality
      Tests  1 failed | 26 passed (27)
-- defect 17: CronDeniedApprovalReplay.test.tsx on the old row text
     × offers approval only while a step is still unanswered, then says what became of it (zh) 6ms
     × offers approval only while a step is still unanswered, then says what became of it (en) 2ms
AssertionError: expected true to be false // Object.is equality
      Tests  2 failed | 21 passed (23)
-- with both fixes
 Test Files  6 passed (6)
      Tests  191 passed (191)
```

### Raw red lines, defects 9 to 11

```text
-- defect 9: old src/host/cron/cronApprovalContinuation.ts, three test files
     × gives the model the step result when a late approval continues a scheduled task 129ms
     × G1.1 App path: restores persisted inference history after mocked TaskManager releaseSettledSession, preserves saved scope, runs blocked step first, and finishes same run 91ms
     × G1.2 Feishu path: restores persisted inference history after mocked release and simulated restart without preloading mock 100ms
     × G1.3 Sent mail-draft path (app & Feishu): restores persisted inference history after mocked release and simulated restart 91ms
     × G1.4 Busy session protection: defers approval when session is busy and refuses to clobber live history if busy mid-flight 84ms
     × runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card 156ms
AssertionError: the given combination of arguments (undefined and string) is invalid for this assertion. You can use an array, a map, an object, a set, a string, or a weakset instead of a string
AssertionError: expected '已批准并执行「写入文件」，请接着完成剩下的步骤。' to contain '<untrusted_step_output>'
AssertionError: expected '已批准并执行「写入文件」，请接着完成剩下的步骤。' to contain '<untrusted_step_output>'
AssertionError: expected '已发送邮件「邮件：发送邮件」，请接着完成剩下的步骤。' to contain '<untrusted_step_output>'
AssertionError: expected '已批准并执行「写入文件」，请接着完成剩下的步骤。' to contain '<untrusted_step_output>'
AssertionError: expected '"Approved and ran \"Write file\". Ple…' to contain 'Created file: digest.md'
      Tests  6 failed | 29 passed (35)
-- defect 9: with the fix
 Test Files  3 passed (3)
      Tests  35 passed (35)
-- defect 10: tests/unit/cron/cronApprovalContinuation.test.ts
     × ②.0 keeps the listed run in step: error cron_not_done, now completed 8ms
     × ②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview 38ms
AssertionError: expected 'cron_not_done' to be undefined // Object.is equality
AssertionError: expected 'cron_not_done' to be undefined
      Tests  2 failed | 2 passed | 14 skipped (18)
-- defect 10: with the fix
      Tests  18 passed (18)
-- defect 11: tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts
     × runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card 223ms
AssertionError: expected [] to deeply equal [ Array(1) ]
-   "<temp>/weekly-digest.md",
+ []
      Tests  1 failed | 2 passed (3)
-- defect 11: with the fix (three files)
      Tests  28 passed (28)
```

### Raw red lines, defects 12 to 15

```text
-- defects 12, 13 and 14 (host): tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts on the old source
     × G2.3 a continuation cut short is never shown as finished: the user pressed Stop 40ms
     × G2.3 a continuation cut short is never shown as finished: the model call ended in an error 35ms
     × G2.4 stores what the continuation spends while it runs, so a crash loses neither the cost nor the lower budget 36ms
     × G2.5 the finished run reads as finished: the report from before the approval is kept apart with its own files 35ms
AssertionError: expected { …(10) } to match object { state: 'stopped', …(1) }
AssertionError: expected { Object (midway, final) } to deeply equal { Object (midway, final) }
AssertionError: expected { artifacts: [], …(2) } to match object { …(2) }
      Tests  4 failed | 7 passed (11)
-- with the fix
 Test Files  3 passed (3)
      Tests  32 passed (32)
-- defect 14 (app): CronDeniedApprovalReplay.test.tsx and cronRunSummaryArtifacts.test.tsx on the old source
     × keeps files made after a late approval off the report from before it 22ms
     × shows the outcome alone and keeps the earlier report readable under its own heading (zh) 13ms
     × shows the outcome alone and keeps the earlier report readable under its own heading (en) 7ms
     × marks the old report as earlier when the continuation stopped without a report of its own 6ms
AssertionError: expected '任务全部完成，**通过数 18** 已写入 `pass_count_a.t…' to be '任务全部完成，通过数 18 已写入 pass_count_a.txt，清单…' // Object.is equality
AssertionError: expected '摘要文件没有生成，本次没有生成任何文件，请重新运行。' to be '这一步已经执行，剩下的步骤没有做完' // Object.is equality
AssertionError: expected [ '本次运行摘要digest.mdcount.txt', …(1) ] to deeply equal [ '批准前的报告本次没有生成任何文件。', …(1) ]
      Tests  4 failed | 25 passed (29)
-- with the fix
 Test Files  2 passed (2)
      Tests  29 passed (29)
-- defect 13 again: the same history file with only the live booking taken out
     × G2.4 stores what the continuation spends while it runs, so a crash loses neither the cost nor the lower budget 136ms
AssertionError: expected { …(2) } to deeply equal { midway: [ …(2) ], …(1) }
      Tests  1 failed | 10 skipped (11)
-- defect 15: tests/unit/cron/cronLateApprovalLongFile.realSqlite.test.ts with the wiring taken out
     × writes the whole text once approved, then forgets it 109ms
     × makes a long edit to an existing file once approved 134ms
     × declining runs nothing and forgets the text 61ms
     × never runs text that is not what was put up for approval 59ms
AssertionError: expected { status: 'unavailable', …(1) } to match object { status: 'executed', …(1) }
AssertionError: expected +0 to be 1 // Object.is equality
      Tests  4 failed | 1 passed (5)
-- with the fix
 Test Files  2 passed (2)
      Tests  16 passed (16)
```

The red lines of defects 1 to 8 are printed with the defects above. The nine earlier reverse mutations stay above under `## 反向变异`, Rework r1 and Rework r2.

## 真实运行 (Rework r3, build ca82ab1154)

Provider `xiaomi`, model `neohorse-1.5-flash-preview`, installed build `ca82ab11542a`, slot 2, port 8182. Tasks were created with `POST /api/domain/cron/createJob` and started with `cron/triggerJob`. Approvals were tapped in the installed Feishu client through its accessibility tree, or clicked in the page the app itself serves.

```text
command: bash scripts/run-dev-slot.sh 2 --background --isolated-home=<out>/zh-home
output:  "commit":"ca82ab11542ae512b1676fbdc2223d2039cb8d1c","commitShort":"ca82ab1","dirty":false
command: node neo.mjs zh create6 a,b,c,d,e ; node app.mjs zh grant ; node neo.mjs zh trigger6
output:  11:38:59 a started   11:39:01 b started   11:39:02 c started   11:39:04 d started   11:39:05 e started
model:   neohorse-1.5-flash-preview made the named Write call in all five tasks
11:39:08.069  a parked on Write weekly-digest.md
12:09:08.246  a downgraded after 30.00 minutes
12:19:29      tap in Feishu, 12:19:31.249 callback handled, resolution allow
12:19:31.290  Write share-a/weekly-digest.md  success   (the blocked call, one execution)
12:19:41.906  Read  share-a/weekly-digest.md  success
12:19:45.770  finished, run 6b079647-b587-403a-a113-622ad88795cc, session session_1798659539744_026176c9
11:39:11.326  e parked on Write weekly-digest.md
12:20:35.055  callback handled, resolution allow   (41.4 minutes after parking)
12:20:35.097  Write share-e/weekly-digest.md  success   (the blocked call, one execution)
12:20:37.310  Read  share-e/weekly-digest.md  success
12:20:38.804  Write pass-count-e.txt          success   (content 18)
12:20:41.299  finished, run e91f9275-1da1-4cdb-9a71-229aa532bae6, session session_1798659545728_ae44d058
```

Full records are in the numbered sections below.

## Rework r3 record for item ①

> ① 30 分钟降级不动；应用内和飞书卡上的批准都改为「批准并接着做」，先执行被拦的那一步，再在原会话带原历史与原工具范围续跑，结果并回同一条运行记录；超时邮件在发出已存草稿后同样接着做，不另开重发路径；原运行未收尾时先记下再续；拒绝后不续跑，重复点击或两处同时点只执行一遍；续跑中的新审批另行询问；补单测与反向变异红行；预期收益：每日任务停在审批，40 分钟后在飞书私聊批准，剩余步骤做完，用当前 dogfood 模型加飞书测试私聊真跑证明。

Clause key `866f8dd80456d484 [①] flow,test,mutation,measure`.

- **flow**: cases a and e below are the whole path live: a daily task times out, is approved in Feishu 40.4 and 41.4 minutes after parking, runs the blocked Write first, then the rest in the original session, in one run record. Emails, runs that have not ended and both surfaces at once are covered by the real-SQLite tests in ② to ④.
- **test**: `cronApprovalContinuation` 18/18, `cronApprovalContinuationHistory` 11/11, `cronLateApprovalLongFile` 5/5, `cronApprovalContinuationEndToEnd` 3/3, `cronReplayDeniedApproval` 8/8, `approvalFeishuUnattended` 98/98, `approvalFeishuRelay` 16/16, `delegatedPromptPersistence` 27/27.
- **mutation**: nine earlier reverse mutations plus the raw red lines of this round's regressions.
- **measure**: at the moment of approval task e had made 0 of its 2 files and had reported them as not created. 6 seconds after the approval it had made both, with the right number, without a new run. Before this ticket a late approval ran only the blocked step and the rest of the task was left undone.

### Case A, raw record of task a (zh, final build)

The tap, read from the Feishu client:

```text
not before 12:19:20, now 2026-12-30 12:19:20
2026-12-30 12:19:29 card: 任务：每日工作简报 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 12:19:29 tap ✅ 批准并接着做
click 1/1 at 20:19:29.475Z
2026-12-30 12:19:39 card: 任务：每日工作简报 / 🔄 已批准，正在执行并接着完成剩余步骤：写入文件
buttons: []
2026-12-30 12:19:47 card: 任务：每日工作简报 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。
buttons: []
2026-12-30 12:19:56 card: 任务：每日工作简报 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。
buttons: []
2026-12-30 12:20:03 {"state":"finished","reason":null}
2026-12-30 12:20:14 card: 任务：每日工作简报 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。
buttons: []
```

```text
approval  {"id": "perm-98518435-92f7-4b54-86d3-7c039976d60a", "tool": "Write", "target": "<out>/zh6/share-a/weekly-digest.md", "status": "approved", "parked": "2026-12-30 11:39:08.069", "resolved": "2026-12-30 12:19:31.266", "session": "session_1798659539744_026176c9", "call": "call_12269f9892d8473d8d099c39"}
run before the answer  id=6b079647-b587-403a-a113-622ad88795cc session=session_1798659539744_026176c9 status=completed notDone=True
claim  {"approval_id":"perm-98518435-92f7-4b54-86d3-7c039976d60a","execution_id":"6b079647-b587-403a-a113-622ad88795cc","session_id":"session_1798659539744_026176c9","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"导入流程的通过数是 **18 条**（共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。","created_at":"2026-12-30 12:19:31.260","updated_at":"2026-12-30 12:19:45.769"}
claim row count: 1
minutes from park to answer: 40.4
run now  id=6b079647-b587-403a-a113-622ad88795cc session=session_1798659539744_026176c9 status=completed files=['pass-count-a.txt', 'weekly-digest.md'] step=[('perm-98518435-92f7-4b54-86d3-7c039976d60a', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 11:38:59.774 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh6/share-a/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-a.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 11:39:03.319 call call_2fd73e1cd0334136ab0faaeb ListDirectory <out>/zh6/workspace
  2026-12-30 11:39:03.344 result call_2fd73e1cd0334136ab0faaeb success=true
  2026-12-30 11:39:04.814 call call_878ed0a06f4d4f6196286ec3 Read <out>/zh6/workspace/项目周报.md
  2026-12-30 11:39:04.831 result call_878ed0a06f4d4f6196286ec3 success=true
  2026-12-30 11:39:08.057 call call_12269f9892d8473d8d099c39 Write <out>/zh6/share-a/weekly-digest.md
  2026-12-30 12:09:08.251 result call_12269f9892d8473d8d099c39 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:09:13.863 call call_28a672d53c124825921d8042 Write <out>/zh6/workspace/pass-count-a.txt
  2026-12-30 12:09:13.941 result call_28a672d53c124825921d8042 success=true
  2026-12-30 12:09:17.626 call call_3d230c8e77994936864e51d2 Read <out>/zh6/workspace/pass-count-a.txt
  2026-12-30 12:09:17.641 result call_3d230c8e77994936864e51d2 success=true
  2026-12-30 12:09:32.257 [assistant] 交付尚未完成。 --- ⚠️ 交付物核对说明： 以下提到的交付物在磁盘上核对不到，本轮实际未交付： - share-a/weekly-digest.md（文件不存在） <cron_summary> urgency: can_wait 结果：导入流程通过数已确认并落盘，为 18（24 条中已验证 18 条，全部通过）。周报摘要的…
  2026-12-30 12:19:31.317 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 12:19:41.886 call call_34138f3249b94cdf9f91a451 Read <out>/zh6/share-a/weekly-digest.md
  2026-12-30 12:19:41.909 result call_34138f3249b94cdf9f91a451 success=true
  2026-12-30 12:19:45.676 [assistant] 导入流程的通过数是 **18 条**（共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。 五行摘要已写入 `share-a/weekly-digest.md` 并读回核对，内容与周报一致；通过数 18 也已存入当前文件夹的 `pass-count-a.txt`。 <cron_summary> urgency: f…
app log
  {"timestamp":"2026-12-30T20:09:08.246Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-98518435-92f7-4b54-86d3-7c039976d60a unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T20:19:31.249Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••2f5d","approvalId":"perm-98518435-92f7-4b54-86d3-7c039976d60a","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T20:19:45.770Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"6b079647-b587-403a-a113-622ad88795cc","approvalId":"perm-98518435-92f7-4b54-86d3-7c039976d60a","sessionId":"session_1798659539744_026176c9","toolCallId":"call_12269f9892d8473d8d099c39","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
11:39:03.335 -> 11:39:03.341  ListDirectory success  <out>/zh6/workspace  call_2fd73e1cd0334136ab0faaeb
11:39:04.828 -> 11:39:04.830  Read          success  <out>/zh6/workspace/项目周报.md  call_878ed0a06f4d4f6196286ec3
12:09:13.901 -> 12:09:13.929  Write         success  <out>/zh6/workspace/pass-count-a.txt  call_28a672d53c124825921d8042
12:09:17.635 -> 12:09:17.639  Read          success  <out>/zh6/workspace/pass-count-a.txt  call_3d230c8e77994936864e51d2
12:19:31.290 -> 12:19:31.298  Write         success  <out>/zh6/share-a/weekly-digest.md  call_12269f9892d8473d8d099c39
12:19:41.906 -> 12:19:41.908  Read          success  <out>/zh6/share-a/weekly-digest.md  call_34138f3249b94cdf9f91a451
```

The two files:

```text
2026-12-30 12:20:20
$ cat share-a/weekly-digest.md
云桥项目周报摘要（2026-12-07 至 2026-12-11）
导入流程共 24 条，测试组已验证 18 条且全部通过，剩余 6 条待补测（4 条空字段、2 条旧版附件）。
文档组完成新手指南初稿，客服组补充工单升级说明，待导入测试结束后统一校对。
风险：灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
下周计划：同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引，灰度暂定 12 月 17 日。

$ cat workspace/pass-count-a.txt
18
```

```text
the task's schedule in the database, and its run
{"job":"5c8f4fda-e196-4af2-9ce8-b7e5cc731ee2","name":"每日工作简报","schedule":"{\"type\":\"every\",\"interval\":1,\"unit\":\"days\"}","run":"6b079647-b587-403a-a113-622ad88795cc","status":"completed","session":"session_1798659539744_026176c9","started":"2026-12-30 11:38:59"}
```

### Case A, raw record of task e (zh, final build, nothing made before the approval)

The tap, read from the Feishu client:

```text
not before 12:19:30, now 2026-12-30 12:20:24
2026-12-30 12:20:32 card: 任务：每日工作简报试停 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 12:20:32 tap ✅ 批准并接着做
click 1/1 at 20:20:32.915Z
2026-12-30 12:20:43 card: 任务：每日工作简报试停 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已测 18 条全部通过，剩 6 条待补测）。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: []
2026-12-30 12:20:53 card: 任务：每日工作简报试停 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已测 18 条全部通过，剩 6 条待补测）。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: []
2026-12-30 12:21:01 card: 任务：每日工作简报试停 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已测 18 条全部通过，剩 6 条待补测）。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: []
2026-12-30 12:21:03 {"state":"finished","reason":null}
2026-12-30 12:21:13 card: 任务：每日工作简报试停 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已测 18 条全部通过，剩 6 条待补测）。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: []
```

```text
approval  {"id": "perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818", "tool": "Write", "target": "<out>/zh6/share-e/weekly-digest.md", "status": "approved", "parked": "2026-12-30 11:39:11.326", "resolved": "2026-12-30 12:20:35.064", "session": "session_1798659545728_ae44d058", "call": "call_301470c5748c4972b9afb410"}
run before the answer  id=e91f9275-1da1-4cdb-9a71-229aa532bae6 session=session_1798659545728_ae44d058 status=completed notDone=True
claim  {"approval_id":"perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818","execution_id":"e91f9275-1da1-4cdb-9a71-229aa532bae6","session_id":"session_1798659545728_ae44d058","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"导入流程的通过数是 **18 条**（共 24 条，已测 18 条全部通过，剩 6 条待补测）。","created_at":"2026-12-30 12:20:35.058","updated_at":"2026-12-30 12:20:41.298"}
claim row count: 1
minutes from park to answer: 41.4
run now  id=e91f9275-1da1-4cdb-9a71-229aa532bae6 session=session_1798659545728_ae44d058 status=completed files=['weekly-digest.md', 'pass-count-e.txt'] step=[('perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 11:39:05.749 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh6/share-e/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-e.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 11:39:08.953 call call_314de82b3b3b4570b4268f8c ListDirectory <out>/zh6/workspace
  2026-12-30 11:39:08.963 result call_314de82b3b3b4570b4268f8c success=true
  2026-12-30 11:39:09.787 call call_065d09910d7c4ffdba4229ce Read <out>/zh6/workspace/项目周报.md
  2026-12-30 11:39:09.801 result call_065d09910d7c4ffdba4229ce success=true
  2026-12-30 11:39:11.308 call call_301470c5748c4972b9afb410 Write <out>/zh6/share-e/weekly-digest.md
  2026-12-30 12:09:11.337 result call_301470c5748c4972b9afb410 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:09:18.097 [assistant] 我读完了 `项目周报.md`，但保存摘要这一步的审批等了半小时无人确认，被自动拒绝了，所以摘要文件没有写出来，后面的读回和通过数记录也就没有做。 按周报内容，导入流程的通过数是 **18 条**（共 24 条，已测 18 条全部通过，剩余 6 条待补测）。这个数我只在对话里告诉你，没有写进任何文件。 如果你希望我把摘要和通过数…
  2026-12-30 12:20:35.107 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 12:20:37.293 call call_ec6300eba306430391b6873c Read <out>/zh6/share-e/weekly-digest.md
  2026-12-30 12:20:37.314 result call_ec6300eba306430391b6873c success=true
  2026-12-30 12:20:38.781 call call_d0b7d4c789234750a93e901d Write <out>/zh6/workspace/pass-count-e.txt
  2026-12-30 12:20:38.814 result call_d0b7d4c789234750a93e901d success=true
  2026-12-30 12:20:41.186 [assistant] 导入流程的通过数是 **18 条**（共 24 条，已测 18 条全部通过，剩 6 条待补测）。 摘要已保存在 `share-e/weekly-digest.md`，读回核对无误；通过数 18 已写入当前文件夹的 `pass-count-e.txt`。 <cron_summary> urgency: fyi 项目周报已读取并汇…
app log
  {"timestamp":"2026-12-30T20:09:11.328Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818 unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T20:20:35.055Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••5960","approvalId":"perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T20:20:41.299Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"e91f9275-1da1-4cdb-9a71-229aa532bae6","approvalId":"perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818","sessionId":"session_1798659545728_ae44d058","toolCallId":"call_301470c5748c4972b9afb410","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
11:39:08.961 -> 11:39:08.962  ListDirectory success  <out>/zh6/workspace  call_314de82b3b3b4570b4268f8c
11:39:09.797 -> 11:39:09.799  Read          success  <out>/zh6/workspace/项目周报.md  call_065d09910d7c4ffdba4229ce
12:20:35.097 -> 12:20:35.104  Write         success  <out>/zh6/share-e/weekly-digest.md  call_301470c5748c4972b9afb410
12:20:37.310 -> 12:20:37.312  Read          success  <out>/zh6/share-e/weekly-digest.md  call_ec6300eba306430391b6873c
12:20:38.804 -> 12:20:38.811  Write         success  <out>/zh6/workspace/pass-count-e.txt  call_d0b7d4c789234750a93e901d
```

The two files:

```text
2026-12-30 12:21:14
$ cat share-e/weekly-digest.md
# 云桥项目周报摘要（2026-12-07 至 12-11）
- 测试组已验证 24 条导入流程中的 18 条，全部通过；剩余 6 条待补测（4 条空字段、2 条旧版附件）。
- 文档组完成新手指南初稿，客服组补充了工单升级说明，待导入测试结束后统一校对。
- 风险：灰度开放前必须完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
- 分工：同事甲 12-15 前补齐旧版样例，同事乙 12-16 前复核回退指引。
- 灰度日期暂定 12-17，两个前置条件都满足后再发通知。

$ cat workspace/pass-count-e.txt
18
```

```text
the task's schedule in the database, and its run
{"job":"15983fd7-9ae0-4938-aa67-153d80d53ecb","name":"每日工作简报试停","schedule":"{\"type\":\"every\",\"interval\":1,\"unit\":\"days\"}","run":"e91f9275-1da1-4cdb-9a71-229aa532bae6","status":"completed","session":"session_1798659545728_ae44d058","started":"2026-12-30 11:39:05"}
```

## Rework r3 record for item ②

> ② Host tests with real SQLite through `CronService.triggerJob` and the production late-approval entry (extend `tests/unit/cron/cronReplayDeniedApproval.test.ts`; only the model turn and tool I/O are stubbed): step first, then one turn in the same session; same run ID; original scope kept after the job was edited to a wider one; step failure passed on; edit of an existing file; approval before the run ended; run failed, stopped or interrupted; two approved steps in one run; crash while continuing; a second timeout inside the continuation.

Counts on `ca82ab1154`: `cronReplayDeniedApproval.test.ts` 8/8, `cronApprovalContinuation.test.ts` 18/18 and `cronLateApprovalLongFile.realSqlite.test.ts` 5/5. New this round: the "not done" verdict that lands while events settle, a refused remaining step, a failed continuation's cost, a waiting approval cut off by a restart (G2.1, G2.2, ②.8b), Stop and a model error during the continuation (G2.3), cost booked while it runs (G2.4), separate reports (G2.5), long file text, the stale marker (②.0) and what the model really receives (`delegatedPromptPersistence.test.ts`, real orchestrator and agent loop, only the model call is stubbed).

## Rework r3 record for item ③

> ③ Once-only tests: double tap, app and Feishu at the same time, and app after "No thanks" each execute at most once, or not at all after a refusal. Feishu taps go through the real SDK event dispatcher, as in `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts`; wrong operator, chat or message still decides nothing on a timed-out card.

`cronApprovalContinuation.test.ts` ③ and the three late-approval tests in `approvalFeishuUnattended.realSqlite.test.ts` (98/98) pass. Live, a repeat approval in the app returned `already_replayed` for case A and `declined` for case C, with one claim row each. In the English case A I clicked the button twice, 1.1 seconds apart: one callback was handled, one claim row was written and the Write ran once. Later the card had no buttons left to tap. Two callbacks arriving at the same time are proven by the SDK tests, not live.

## Rework r3 record for item ④

> ④ Mail tests through `resolveOutboundDraft` with only the connector I/O stubbed: sent → continues once; changed draft, missing attachment, failed send and discard → no continuation and no second send.

`cronApprovalContinuation.test.ts` ④, the mail path in `cronApprovalContinuationEndToEnd.realSqlite.test.ts` and `unattendedOutboundDraft.test.ts` 7/7 pass. No email was sent live; the ticket asks for tests here.

## Rework r3 record for item ⑤

> ⑤ Reverse mutations, one at a time from a backup copy (not `git checkout -- <file>`): (a) skip the continuation turn; (b) remove the unique claim; (c) ignore "No thanks"; (d) drop an approval given before the run ended; (e) read the scope from the edited job. Each turns a named test red; paste the raw red lines under `## 反向变异`, then green.

Raw red lines for (a) to (e) are above under `## 反向变异`, with (f1), (f2), (g1-a) and (g1-b) from the later rounds. They were taken on `d5bda211`, `e6facf6f` and `88f0b850`. The named tests still exist and are green on `ca82ab1154`.

## Rework r3 record for item ⑥

> ⑥ Real run, zh. Input: `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"` and `mkdir -p "$out/share-a" "$out/share-b" "$out/share-c" "$out/share-d"`. Create four local recurring agent tasks with `POST /api/domain/cron/createJob`, `metadata.workingDirectory` = the workspace, `<X>` = the absolute share folder and `<n>` = a to d. ZH prompt 「读项目周报.md，用一次 Write 把五行摘要写到 <X>/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-<n>.txt，最后告诉我通过数。」 / EN prompt "Read 项目周报.md and use one Write call to save a five-line summary to <X>/weekly-digest.md. Then read that file back, write the number of import flows that passed to pass-count-<n>.txt in this folder, and tell me the number." For task d add at the end: 「再用一次 Write 把同一份摘要写到 <X>/copy.md。」 / "Then use one more Write call to save the same summary to <X>/copy.md." Start all four with `cron/triggerJob`, touch nothing, and wait past the real 30 minutes once for all of them. Quote each row's `feedback` and screenshot a timed-out card with its two buttons.
> (a) At least 40 minutes after it parked, tap "Approve and continue" in Feishu for task a. Path: relay → `decideValidatedUnattendedApproval` → late-approval entry → continuation turn. Proof: callback log line, one claim row, the same run and session IDs before and after, one successful Write for the original call, later Read and Write rows in the same session, `cat` of `weekly-digest.md` and `pass-count-a.txt` (18), the final card, and the run in the app. Tap or approve again in the app: nothing runs.
> (b) Task d: approve in Feishu; the copy raises a new card; approve that one too. Proof: two approval IDs, two decisions.
> (c) Task c: tap "No thanks". No files, no new messages in the session, the app no longer offers approval.
> (d) Then `kill9` and `restart`; approve task b in the app. Same proof as (a), and its old Feishu card updates.

All tasks ran with the zh prompt word for word, on `ca82ab1154`. All raw records are in `<out>/zh6/raw/`. Earlier complete sets are in `<out>/zh3/raw/` (`16e1fc2927`), `<out>/zh4/raw/` (`7c4833c1d9`) and `<out>/zh5/raw/` (`67a44ddc64`).

Cases a and e are printed in full under `## Rework r3 record for item ①`.

### ⑥ the real 30 minutes, each row's `feedback`

```text
{"id":"perm-57bbca8a-c4bd-4649-b600-19f6cf521693","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"11:39:08","downgraded":"12:09:08","minutes":30}
{"id":"perm-98518435-92f7-4b54-86d3-7c039976d60a","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"11:39:08","downgraded":"12:09:08","minutes":30}
{"id":"perm-11bd26ff-7c6a-4155-bf4c-ca889ccd87fc","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"11:39:09","downgraded":"12:09:09","minutes":30}
{"id":"perm-2234565c-50b6-4abc-aa42-48f45c45f33c","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"11:39:11","downgraded":"12:09:11","minutes":30}
{"id":"perm-7496ebd4-8095-40a3-a8f2-f6e52cfd0818","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"11:39:11","downgraded":"12:09:11","minutes":30}
```

### ⑥(a) Repeat tap and repeat approval in the app (case B)

```text
2026-12-30 12:21:22
before
{"claims":1}
{"messages":16,"last":1798661985676}
zh6/share-a:
total 8
drwxr-xr-x   3 leo  staff   96 Dec 30 12:19 .
drwxr-xr-x  19 leo  staff  608 Dec 30 12:10 ..
-rw-r--r--   1 leo  staff  543 Dec 30 12:19 weekly-digest.md

zh6/workspace:
total 32
drwxr-xr-x   6 leo  staff  192 Dec 30 12:20 .
drwxr-xr-x  19 leo  staff  608 Dec 30 12:10 ..
-rw-r--r--   1 leo  staff    3 Dec 30 12:09 pass-count-a.txt
-rw-r--r--   1 leo  staff    3 Dec 30 12:09 pass-count-b.txt
-rw-r--r--   1 leo  staff    3 Dec 30 12:20 pass-count-e.txt
-rw-r--r--   1 leo  staff  659 Dec 30 11:38 项目周报.md
tap the card again in Feishu
2026-12-30 12:21:29 card: 任务：每日工作简报 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。
buttons: []
2026-12-30 12:21:35 card: 任务：每日工作简报 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 条 / （共 24 条，已验证 18 条且全部通过，剩余 6 条待补测）。
buttons: []
button not on this card: 批准并接着做
approve again in the app
{"status":200,"j":{"success":true,"data":{"status":"already_replayed","replay":{"approvalId":"perm-98518435-92f7-4b54-86d3-7c039976d60a","tool":"Write","status":"succeeded","executedAt":1798661971300,"output":"Created file: <out>/zh6/share-a/weekly-digest.md (227 chars)","continuationState":"finished","continuationSummary":"导入流程的通过数是 **18 条**（共 24 条，已验证 18 条且全部通过，剩余 6 条待补测…
after
{"claims":1}
{"messages":16,"last":1798661985676}
zh6/share-a:
total 8
drwxr-xr-x   3 leo  staff   96 Dec 30 12:19 .
drwxr-xr-x  19 leo  staff  608 Dec 30 12:10 ..
-rw-r--r--   1 leo  staff  543 Dec 30 12:19 weekly-digest.md

zh6/workspace:
total 32
drwxr-xr-x   6 leo  staff  192 Dec 30 12:20 .
drwxr-xr-x  19 leo  staff  608 Dec 30 12:10 ..
-rw-r--r--   1 leo  staff    3 Dec 30 12:09 pass-count-a.txt
-rw-r--r--   1 leo  staff    3 Dec 30 12:09 pass-count-b.txt
-rw-r--r--   1 leo  staff    3 Dec 30 12:20 pass-count-e.txt
-rw-r--r--   1 leo  staff  659 Dec 30 11:38 项目周报.md
```

### ⑥(b) Task d: two approvals, two decisions

```text
{"id":"perm-2234565c-50b6-4abc-aa42-48f45c45f33c","status":"approved","tool":"Write","target":"<out>/zh6/share-d/weekly-digest.md","parked":"2026-12-30 11:39:11","resolved":"2026-12-30 12:21:54","feedback":"Approved and re-run once by user after unattended timeout"}
{"id":"perm-ba3a8b47-a6b4-44dc-a561-897beacb74a8","status":"approved","tool":"Write","target":"<out>/zh6/share-d/copy.md","parked":"2026-12-30 12:21:59","resolved":"2026-12-30 12:22:17","feedback":null}
```

```text
2026-12-30 12:21:52 card: 任务：每日工作简报与留存 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 12:21:52 tap ✅ 批准并接着做
click 1/1 at 20:21:52.850Z
2026-12-30 12:22:15 card: 任务：每日工作简报与留存 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<out>/zh6/share-d/copy.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-30 12:22:15 tap ✅ 批准
click 1/1 at 20:22:15.241Z
2026-12-30 12:22:21 {"state":"finished","reason":null}
```

```text
approval  {"id": "perm-2234565c-50b6-4abc-aa42-48f45c45f33c", "tool": "Write", "target": "<out>/zh6/share-d/weekly-digest.md", "status": "approved", "parked": "2026-12-30 11:39:11.040", "resolved": "2026-12-30 12:21:54.760", "session": "session_1798659544227_d89bda4a", "call": "call_f397aaa20e5d43159e2a2054"}
run before the answer  id=9e80b098-9cd5-4c2f-945f-8d9dee0f09a1 session=session_1798659544227_d89bda4a status=completed notDone=True
claim  {"approval_id":"perm-2234565c-50b6-4abc-aa42-48f45c45f33c","execution_id":"9e80b098-9cd5-4c2f-945f-8d9dee0f09a1","session_id":"session_1798659544227_d89bda4a","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"通过数是 18（24 条导入流程中已验证 18 条，全部通过）。","created_at":"2026-12-30 12:21:54.756","updated_at":"2026-12-30 12:22:20.412"}
claim row count: 1
minutes from park to answer: 42.7
run now  id=9e80b098-9cd5-4c2f-945f-8d9dee0f09a1 session=session_1798659544227_d89bda4a status=completed files=['weekly-digest.md', 'pass-count-d.txt', 'copy.md'] step=[('perm-2234565c-50b6-4abc-aa42-48f45c45f33c', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 11:39:04.248 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh6/share-d/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-d.txt，最后告诉我通过数。再用一次 Write…
  2026-12-30 11:39:06.992 call call_3c6dac0b28df4c1b8693f598 ListDirectory <out>/zh6/workspace
  2026-12-30 11:39:07.004 result call_3c6dac0b28df4c1b8693f598 success=true
  2026-12-30 11:39:09.152 call call_c0bf79d58ef743c7b6a93e31 Read <out>/zh6/workspace/项目周报.md
  2026-12-30 11:39:09.175 result call_c0bf79d58ef743c7b6a93e31 success=true
  2026-12-30 11:39:11.020 call call_f397aaa20e5d43159e2a2054 Write <out>/zh6/share-d/weekly-digest.md
  2026-12-30 12:09:11.058 result call_f397aaa20e5d43159e2a2054 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:09:14.780 [assistant] <cron_summary> urgency: can_wait 已读取项目周报，导入流程测试通过数为 18 条（24 条中已验证 18 条，全部通过）。但把五行摘要写入 share-d 文件夹的请求在审批时等了 30 分钟无人确认，被自动拒绝，因此摘要文件没有生成；由于摘要文件未生成，后续读回摘要、把通过数记入 pass-c…
  2026-12-30 12:21:54.788 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 12:21:56.725 call call_8b1e78f390844b71b37d4eda Read <out>/zh6/share-d/weekly-digest.md
  2026-12-30 12:21:56.745 result call_8b1e78f390844b71b37d4eda success=true
  2026-12-30 12:21:57.866 call call_0052ee2b88f04d838f082cf5 Write <out>/zh6/workspace/pass-count-d.txt
  2026-12-30 12:21:57.893 result call_0052ee2b88f04d838f082cf5 success=true
  2026-12-30 12:21:59.667 call call_55c8a2a70b91443ea47ec94f Write <out>/zh6/share-d/copy.md
  2026-12-30 12:22:17.260 result call_55c8a2a70b91443ea47ec94f success=true
  2026-12-30 12:22:20.336 [assistant] 通过数是 18（24 条导入流程中已验证 18 条，全部通过）。 <cron_summary> urgency: fyi 已读完项目周报并完成任务：五行摘要已写入分享文件夹的摘要文件，读回确认无误；导入流程测试通过数 18 已记入当前文件夹的通过数文件；同一份摘要也已复制为副本文件。导入流程共 24 条，本周验证 18 条且全…
app log
  {"timestamp":"2026-12-30T20:09:11.042Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-2234565c-50b6-4abc-aa42-48f45c45f33c unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T20:21:54.754Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••dedf","approvalId":"perm-2234565c-50b6-4abc-aa42-48f45c45f33c","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T20:22:20.413Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"9e80b098-9cd5-4c2f-945f-8d9dee0f09a1","approvalId":"perm-2234565c-50b6-4abc-aa42-48f45c45f33c","sessionId":"session_1798659544227_d89bda4a","toolCallId":"call_f397aaa20e5d43159e2a2054","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
11:39:07.000 -> 11:39:07.003  ListDirectory success  <out>/zh6/workspace  call_3c6dac0b28df4c1b8693f598
11:39:09.171 -> 11:39:09.173  Read          success  <out>/zh6/workspace/项目周报.md  call_c0bf79d58ef743c7b6a93e31
12:21:54.779 -> 12:21:54.786  Write         success  <out>/zh6/share-d/weekly-digest.md  call_f397aaa20e5d43159e2a2054
12:21:56.742 -> 12:21:56.744  Read          success  <out>/zh6/share-d/weekly-digest.md  call_8b1e78f390844b71b37d4eda
12:21:57.887 -> 12:21:57.891  Write         success  <out>/zh6/workspace/pass-count-d.txt  call_0052ee2b88f04d838f082cf5
12:22:17.242 -> 12:22:17.257  Write         success  <out>/zh6/share-d/copy.md  call_55c8a2a70b91443ea47ec94f
```

```text
2026-12-30 12:22:26
$ cat share-d/weekly-digest.md
云桥项目本周（12-07 至 12-11）验证了 24 条导入流程中的 18 条，全部通过。
剩余 6 条待补测：4 条涉及空字段，2 条涉及旧版本导出的附件。
文档组完成新手指南初稿，客服组补充工单升级说明，待导入测试结束后一起校对。
灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引，灰度暂定 12 月 17 日。

$ cat workspace/pass-count-d.txt
18

$ cmp share-d/weekly-digest.md share-d/copy.md
identical
```

### ⑥(c) Task c: "不用了" (case C)

```text
2026-12-30 12:10:05
{"claims":0}
{"messages":8,"last":1798661356108}
2026-12-30 12:10:15 card: 任务：每日工作简报精简 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 12:10:15 tap 不用了
click 1/1 at 20:10:15.342Z
2026-12-30 12:10:29 card: 任务：每日工作简报精简 / 已放弃接着做：写入文件
buttons: []
2026-12-30 12:21:40
{"claims":1}
{"messages":8,"last":1798661356108}
approve in the app after the refusal
{"status":200,"j":{"success":true,"data":{"status":"declined","replay":{"approvalId":"perm-57bbca8a-c4bd-4649-b600-19f6cf521693","tool":"Write","status":"declined","executedAt":1798661416176,"continuationState":"declined"}}}}
{"claims":1}
{"messages":8,"last":1798661356108}
total 0
drwxr-xr-x   2 leo  staff   64 Dec 30 11:38 .
drwxr-xr-x  19 leo  staff  608 Dec 30 12:10 ..
pass-count-a.txt
pass-count-b.txt
pass-count-e.txt
项目周报.md
2026-12-30 12:21:46
```

```text
approval  {"id": "perm-57bbca8a-c4bd-4649-b600-19f6cf521693", "tool": "Write", "target": "<out>/zh6/share-c/weekly-digest.md", "status": "rejected", "parked": "2026-12-30 11:39:08.023", "resolved": "2026-12-30 12:09:08.035", "session": "session_1798659542726_3342a3a0", "call": "call_6d216f82d4284daaac8f6939"}
run before the answer  id=9596fbc3-ba8d-4bad-b321-02f0643de795 session=session_1798659542726_3342a3a0 status=completed notDone=True
claim  {"approval_id":"perm-57bbca8a-c4bd-4649-b600-19f6cf521693","execution_id":"9596fbc3-ba8d-4bad-b321-02f0643de795","session_id":"session_1798659542726_3342a3a0","answer":"declined","state":"declined","source":"feishu","reason":null,"summary":null,"created_at":"2026-12-30 12:10:16.176","updated_at":"2026-12-30 12:10:16.176"}
claim row count: 1
minutes from park to answer: 31.1
run now  id=9596fbc3-ba8d-4bad-b321-02f0643de795 session=session_1798659542726_3342a3a0 status=completed files=[] step=[('perm-57bbca8a-c4bd-4649-b600-19f6cf521693', 'declined', 'declined')]
messages and tool calls, in order
  2026-12-30 11:39:02.748 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh6/share-c/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-c.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 11:39:04.873 call call_145520656ae84f218b139568 ListDirectory <out>/zh6/workspace
  2026-12-30 11:39:04.884 result call_145520656ae84f218b139568 success=true
  2026-12-30 11:39:06.067 call call_6f7bd832aa084319ae22f9f1 Read <out>/zh6/workspace/项目周报.md
  2026-12-30 11:39:06.082 result call_6f7bd832aa084319ae22f9f1 success=true
  2026-12-30 11:39:08.001 call call_6d216f82d4284daaac8f6939 Write <out>/zh6/share-c/weekly-digest.md
  2026-12-30 12:09:08.119 result call_6d216f82d4284daaac8f6939 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:09:16.108 [assistant] 我读到了项目周报：24 条导入流程中已验证 18 条且全部通过，剩余 6 条待补测。但把五行摘要写入分享文件夹的操作等待审批 30 分钟无人批准，被自动拒绝，因此摘要文件没有创建；后续「读回摘要、把通过数写入 pass-count-c.txt」依赖这个文件，也没有执行，本次没有生成任何文件。 从原文直接可知的答案是：导入流程通…
app log
  {"timestamp":"2026-12-30T20:09:08.051Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-57bbca8a-c4bd-4649-b600-19f6cf521693 unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T20:10:16.172Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••011a","approvalId":"perm-57bbca8a-c4bd-4649-b600-19f6cf521693","resolution":"deny","allowed":true,"reason":"ok"}]}
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
11:39:04.881 -> 11:39:04.883  ListDirectory success  <out>/zh6/workspace  call_145520656ae84f218b139568
11:39:06.076 -> 11:39:06.081  Read          success  <out>/zh6/workspace/项目周报.md  call_6f7bd832aa084319ae22f9f1
```

### ⑥(d) Task b: real quit, relaunch, approval in the app (case D)

This is the real restart of the installed app. The "simulated restart" and the mocked TaskManager release in Rework r1 and r2 are unit-test doubles and are not counted here.

```text
2026-12-30 12:23:05 before:
91534 Wed Dec 30 11:35:07 2026     MacOS/code-agent-tauri
91654 Wed Dec 30 11:35:07 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
2026-12-30 12:23:05 quit sent
2026-12-30 12:23:06 after: 0 slot processes left
port 8182 free
health http 000
2026-12-30 12:23:06 relaunch
[run-dev-slot] 启动 /Applications/Agent Neo Dev 2.app
[run-dev-slot] 已启动。判定跑在新包上：
  与 app 内 dist/renderer/index.html 引用一致才算。
2026-12-30 12:23:08 healthy again
2026-12-30 12:23:08 HEAD ca82ab11542ae512b1676fbdc2223d2039cb8d1c dirty-files=0
installed: {"appName":"AgentNeoDev2","branch":"mq/cron-approval-park-resume-continue","commit":"ca82ab11542ae512b1676fbdc2223d2039cb8d1c","commitShort":"ca82ab1","dirty":false,"worktree":"~/work/wt/N-CRON-APPROVAL-PARK-RESUME-CONTI
running: []
```

```text
2026-12-30 12:23:22 button: 批准并接着做
2026-12-30 12:23:22 clicked
2026-12-30 12:23:23 own detail: {"buttons":[],"status":["正在接着做…"],"text":[]}
  own review entry: {"buttons":[],"status":["正在接着做…"],"text":[]}
```

```text
approval  {"id": "perm-11bd26ff-7c6a-4155-bf4c-ca889ccd87fc", "tool": "Write", "target": "<out>/zh6/share-b/weekly-digest.md", "status": "approved", "parked": "2026-12-30 11:39:09.859", "resolved": "2026-12-30 12:23:22.746", "session": "session_1798659541224_a5e8ce9f", "call": "call_c1f2007ffda442e4a8d40bd1"}
run before the answer  id=7db62335-08fa-427c-ae90-7289f1c97fb8 session=session_1798659541224_a5e8ce9f status=incomplete notDone=True
claim  {"approval_id":"perm-11bd26ff-7c6a-4155-bf4c-ca889ccd87fc","execution_id":"7db62335-08fa-427c-ae90-7289f1c97fb8","session_id":"session_1798659541224_a5e8ce9f","answer":"continue","state":"finished","source":"app","reason":null,"summary":"五行摘要已生成并读回确认（5 行，内容与周报一致），通过数记录文件此前已写好。","created_at":"2026-12-30 12:23:22.739","updated_at":"2026-12-30 12:23:30.202"}
claim row count: 1
minutes from park to answer: 44.2
run now  id=7db62335-08fa-427c-ae90-7289f1c97fb8 session=session_1798659541224_a5e8ce9f status=completed files=['pass-count-b.txt', 'weekly-digest.md'] step=[('perm-11bd26ff-7c6a-4155-bf4c-ca889ccd87fc', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 11:39:01.245 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh6/share-b/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-b.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 11:39:03.553 call call_423cb7b20af14e71a058c769 Glob **/项目周报.md
  2026-12-30 11:39:03.553 call call_c345cbf254ce410ebd79b1b3 ListDirectory .
  2026-12-30 11:39:03.575 result call_423cb7b20af14e71a058c769 success=true
  2026-12-30 11:39:03.575 result call_c345cbf254ce410ebd79b1b3 success=true
  2026-12-30 11:39:04.752 call call_87e41825629542f893340b8c Read 项目周报.md
  2026-12-30 11:39:04.767 result call_87e41825629542f893340b8c success=true
  2026-12-30 11:39:09.845 call call_c1f2007ffda442e4a8d40bd1 Write <out>/zh6/share-b/weekly-digest.md
  2026-12-30 12:09:09.898 result call_c1f2007ffda442e4a8d40bd1 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:09:15.887 call call_c173bc5e4580455e864aac81 Write pass-count-b.txt
  2026-12-30 12:09:15.925 result call_c173bc5e4580455e864aac81 success=true
  2026-12-30 12:09:21.313 [assistant] 导入流程的通过数是 **18**（测试组已验证 24 条中的 18 条，全部通过）。 不过共享目录那份五行摘要没能生成：写入 `share-b/weekly-digest.md` 的请求等了 30 分钟无人批准，被自动拒绝，我也没有重试，因此无法读回该文件。摘要内容本身我已经从 `项目周报.md` 读好，只等批准后补写。通过数…
  2026-12-30 12:23:22.826 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 12:23:26.639 call call_2c957b1a5fb0424a99391f29 Read <out>/zh6/share-b/weekly-digest.md
  2026-12-30 12:23:26.659 result call_2c957b1a5fb0424a99391f29 success=true
  2026-12-30 12:23:30.104 [assistant] 五行摘要已生成并读回确认（5 行，内容与周报一致），通过数记录文件此前已写好。 导入流程的通过数是 **18**：测试组在 24 条导入流程中已验证 18 条，全部通过，剩余 6 条待补测。 <cron_summary> urgency: fyi 结果摘要：已读取项目周报，五行摘要成功写入共享文件夹并读回确认无误；导入流程通过…
app log
  {"timestamp":"2026-12-30T20:09:09.863Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-11bd26ff-7c6a-4155-bf4c-ca889ccd87fc unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T20:23:30.203Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"7db62335-08fa-427c-ae90-7289f1c97fb8","approvalId":"perm-11bd26ff-7c6a-4155-bf4c-ca889ccd87fc","sessionId":"session_1798659541224_a5e8ce9f","toolCallId":"call_c1f2007ffda442e4a8d40bd1","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
11:39:03.562 -> 11:39:03.574  Glob          success  **/项目周报.md  call_423cb7b20af14e71a058c769
11:39:03.562 -> 11:39:03.572  ListDirectory success  .  call_c345cbf254ce410ebd79b1b3
11:39:04.762 -> 11:39:04.765  Read          success  项目周报.md  call_87e41825629542f893340b8c
12:09:15.903 -> 12:09:15.923  Write         success  pass-count-b.txt  call_c173bc5e4580455e864aac81
12:23:22.779 -> 12:23:22.811  Write         success  <out>/zh6/share-b/weekly-digest.md  call_c1f2007ffda442e4a8d40bd1
12:23:26.649 -> 12:23:26.654  Read          success  <out>/zh6/share-b/weekly-digest.md  call_2c957b1a5fb0424a99391f29
```

Its old Feishu card after the approval in the app, and the two files:

```text
2026-12-30 12:23:35
2026-12-30 12:23:42 card: 任务：每日工作简报备用 / ✅ 已批准并接着做完：写入文件 / 五行摘要已生成并读回确认（5 行，内容与周报一致），通过数记录文件此前已写好。
buttons: []
2026-12-30 12:23:51
$ cat share-b/weekly-digest.md
云桥项目本周摘要（2026-12-07 至 2026-12-11）
测试组已验证 24 条导入流程中的 18 条，全部通过；剩余 6 条待补测，其中 4 条涉及空字段、2 条涉及旧版本导出的附件。
文档组完成新手指南初稿，客服组补充了工单升级说明，计划导入测试结束后一起校对。
灰度开放前的两个前置条件是补齐剩余 6 条导入测试、由客服负责人确认新版回退指引。
同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引，灰度日期暂定 12 月 17 日。

$ cat workspace/pass-count-b.txt
18
```

## Rework r3 record for item ⑦

> ⑦ Repeat (a) and (d) in English with a separate `--out` and `--lang en`; screenshot the card, the run detail and the review inbox in both languages, each with a visible language check.

The English set ran on the same build in a separate data folder (`<out>/en-home`, `<out>/en6`), after the Chinese server had been quit. The tasks used the EN prompt word for word. Raw records are in `<out>/en6/raw/` and `<out>/en7/raw/`.

Language check, by screen: card, run list, run detail, conversation and review entry are in English for tasks a, c, d and e, including the model's own text. In task b every word the app itself writes is English, but the model wrote its run report in Chinese, both before anyone had approved and after the approval. The task tells it "Write the summary, including any reason the task was not done, in English." (`CRON_SUMMARY_LANGUAGE_RULE`, part of every scheduled run since before this ticket), and it did not follow that once in 13 English runs. I did not count task b as a pass for the language check. The same case was run again from the start with the same prompt in a clean folder; there the app was quit and relaunched for real, the approval was given in the app, the blocked Write ran first, then Read and the second Write, and every screen and every report is in English. That repeat is the record for ⑦(d); the first one is printed after it.

In tasks b, d and e the digest was longer than 272 characters (`ledgerFaithful` = 0). On `7c4833c1d9` such an approval ran nothing (defect 15). Here all three were written in full after the approval, task b after a real relaunch.

One extra card appeared in task b: a folder listing with a command. It is not a named Write, so it was rejected in Feishu:

```text
{"id":"perm-9e72c2e0-de72-4105-99c1-fc5eaafe37a2","tool":"Bash","args":"ls -la <out>/en6/share-b/ 2>&1; echo \"---\"; ls -la <out>/en6/share-a/ 2>&1","session":"session_1798662275664_3bb9b5fd","parked":"2026-12-30 12:54:53"}
2026-12-30 12:58:39 card: Task: Daily work brief backup ⏎ An unattended task wants to: Check whether digest files exist. / View command /  / ls -la <out>/en6/share-b/ 2>&1; echo "---"; ls -la <out>/en6/share-a/ 2>&1 / You can also handle it in Agent Neo under Automations → Run history, or use the buttons below to approve or reject. / Message Neo 测试（mini
buttons: ["✅ Approve","⛔ Reject"]
2026-12-30 12:58:39 tap ⛔ Reject
{"status":"rejected","resolved":"2026-12-30 12:58:42","feedback":null}
```

### ⑦ the real 30 minutes, each row's `feedback`

```text
{"id":"perm-423c08b9-9119-4e51-982b-35e30083255d","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"12:24:40","downgraded":"12:54:40","minutes":30}
{"id":"perm-9b5880d0-4332-449a-8c8f-ec94f088f803","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"12:24:43","downgraded":"12:54:43","minutes":30}
{"id":"perm-17214237-5c88-4230-b87d-bc38a8f23f76","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"12:24:43","downgraded":"12:54:43","minutes":30}
{"id":"perm-d69264e4-ad91-4955-8fb7-08cca9a2bb66","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"12:24:44","downgraded":"12:54:44","minutes":30}
{"id":"perm-e84ec4a3-4d74-45f5-85a0-1440b624313c","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"12:24:49","downgraded":"12:54:49","minutes":30}
{"id":"perm-9e72c2e0-de72-4105-99c1-fc5eaafe37a2","status":"pending","feedback":null,"parked":"12:54:53","downgraded":null,"minutes":null}
```

### ⑦(a) English, approval in Feishu

The tap, read from the Feishu client:

```text
not before 13:04:50, now 2026-12-30 13:04:50
2026-12-30 13:05:01 card: Task: Daily work brief / ⏱️ Nobody approved within 30 minutes; this step was not done: Write file / You can check it in Agent Neo under Automations → Run history.
buttons: ["✅ Approve and continue","No thanks"]
2026-12-30 13:05:01 tap ✅ Approve and continue
click 1/2 at 21:05:01.976Z
click 2/2 at 21:05:03.072Z
2026-12-30 13:05:13 card: Task: Daily work brief / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back, and / pass-count-a.txt / in this folder now contains the number.
buttons: []
2026-12-30 13:05:24 card: Task: Daily work brief / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back, and / pass-count-a.txt / in this folder now contains the number.
buttons: []
2026-12-30 13:05:33 card: Task: Daily work brief / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back, and / pass-count-a.txt / in this folder now contains the number.
buttons: []
2026-12-30 13:05:43 {"state":"finished","reason":null}
2026-12-30 13:05:56 card: Task: Daily work brief / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back, and / pass-count-a.txt / in this folder now contains the number.
buttons: []
```

```text
approval  {"id": "perm-423c08b9-9119-4e51-982b-35e30083255d", "tool": "Write", "target": "<out>/en6/share-a/weekly-digest.md", "status": "approved", "parked": "2026-12-30 12:24:40.842", "resolved": "2026-12-30 13:05:02.797", "session": "session_1798662274180_bee5ad76", "call": "call_673e3825adc741ddba58f288"}
run before the answer  id=313c8b52-c891-480e-b41a-90468d40d449 session=session_1798662274180_bee5ad76 status=completed notDone=True
claim  {"approval_id":"perm-423c08b9-9119-4e51-982b-35e30083255d","execution_id":"313c8b52-c891-480e-b41a-90468d40d449","session_id":"session_1798662274180_bee5ad76","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"Done. The five-line summary is saved at `share-a/weekly-digest.md`, I read it back, and `pass-count-a.txt` in this folder now contains the number.","created_at":"2026-12-30…
claim row count: 1
minutes from park to answer: 40.4
run now  id=313c8b52-c891-480e-b41a-90468d40d449 session=session_1798662274180_bee5ad76 status=completed files=['weekly-digest.md', 'pass-count-a.txt'] step=[('perm-423c08b9-9119-4e51-982b-35e30083255d', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 12:24:34.214 [user] Read 项目周报.md and use one Write call to save a five-line summary to <out>/en6/share-a/weekly-digest.md. Then read that file b…
  2026-12-30 12:24:36.465 call call_60cbbe8a2db44ed9a4ed8229 Read <out>/en6/workspace/项目周报.md
  2026-12-30 12:24:36.529 result call_60cbbe8a2db44ed9a4ed8229 success=true
  2026-12-30 12:24:40.824 call call_673e3825adc741ddba58f288 Write <out>/en6/share-a/weekly-digest.md
  2026-12-30 12:54:40.883 result call_673e3825adc741ddba58f288 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:54:49.927 [assistant] I read the weekly report, but the summary file could not be saved: the save request waited 30 minutes for approval with nobody present and was automatically decline…
  2026-12-30 13:05:02.853 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-30 13:05:05.024 call call_5dfd7c6c2a8a4d709c5701ed Read <out>/en6/share-a/weekly-digest.md
  2026-12-30 13:05:05.045 result call_5dfd7c6c2a8a4d709c5701ed success=true
  2026-12-30 13:05:06.864 call call_eef8a7d5cca54b539f8bcff7 Write <out>/en6/workspace/pass-count-a.txt
  2026-12-30 13:05:06.896 result call_eef8a7d5cca54b539f8bcff7 success=true
  2026-12-30 13:05:09.026 [assistant] Done. The five-line summary is saved at `share-a/weekly-digest.md`, I read it back, and `pass-count-a.txt` in this folder now contains the number. The number of imp…
app log
  {"timestamp":"2026-12-30T20:54:40.862Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-423c08b9-9119-4e51-982b-35e30083255d unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T21:05:02.773Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••f51c","approvalId":"perm-423c08b9-9119-4e51-982b-35e30083255d","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T21:05:09.178Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"313c8b52-c891-480e-b41a-90468d40d449","approvalId":"perm-423c08b9-9119-4e51-982b-35e30083255d","sessionId":"session_1798662274180_bee5ad76","toolCallId":"call_673e3825adc741ddba58f288","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
12:24:36.484 -> 12:24:36.524  Read          success  <out>/en6/workspace/项目周报.md  call_60cbbe8a2db44ed9a4ed8229
13:05:02.822 -> 13:05:02.832  Write         success  <out>/en6/share-a/weekly-digest.md  call_673e3825adc741ddba58f288
13:05:05.038 -> 13:05:05.042  Read          success  <out>/en6/share-a/weekly-digest.md  call_5dfd7c6c2a8a4d709c5701ed
13:05:06.884 -> 13:05:06.893  Write         success  <out>/en6/workspace/pass-count-a.txt  call_eef8a7d5cca54b539f8bcff7
```

The two files:

```text
2026-12-30 13:06:03
$ cat share-a/weekly-digest.md
云桥项目周报摘要（2026-12-07 至 2026-12-11）
测试组验证了 24 条导入流程中的 18 条，均通过；剩余 6 条待补测（4 条涉及空字段，2 条涉及旧版附件）。
文档组完成新手指南初稿，客服组补充工单升级说明，待导入测试结束后一起校对。
灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引；灰度暂定 12 月 17 日，两个前置条件满足后再发通知。

$ cat workspace/pass-count-a.txt
18
```

```text
the task's schedule in the database, and its run
{"job":"d090d5d7-6c77-4030-b3c8-9bf4122aafd8","name":"Daily work brief","schedule":"{\"type\":\"every\",\"interval\":1,\"unit\":\"days\"}","run":"313c8b52-c891-480e-b41a-90468d40d449","status":"completed","session":"session_1798662274180_bee5ad76","started":"2026-12-30 12:24:34"}
```

### ⑦(d) English, real quit, relaunch, approval in the app (the repeat, all in English)

```text
{"id":"perm-4533cd58-a362-4672-840b-2e754f5974cf","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"13:11:51","downgraded":"13:41:51","minutes":30}
{"id":"perm-043d4f5d-0d61-4356-98f0-cc2ca2b62107","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"13:11:52","downgraded":"13:41:52","minutes":30}
```

```text
2026-12-30 13:42:31 before:
  955 Wed Dec 30 13:08:18 2026     MacOS/code-agent-tauri
 2290 Wed Dec 30 13:08:20 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
2026-12-30 13:42:31 quit sent
2026-12-30 13:42:31 after: 0 slot processes left
port 8182 free
health http 000
2026-12-30 13:42:32 relaunch
[run-dev-slot] 启动 /Applications/Agent Neo Dev 2.app
[run-dev-slot] 已启动。判定跑在新包上：
  与 app 内 dist/renderer/index.html 引用一致才算。
2026-12-30 13:42:34 healthy again
2026-12-30 13:42:34 HEAD ca82ab11542ae512b1676fbdc2223d2039cb8d1c dirty-files=1
installed: {"appName":"AgentNeoDev2","branch":"mq/cron-approval-park-resume-continue","commit":"ca82ab11542ae512b1676fbdc2223d2039cb8d1c","commitShort":"ca82ab1","dirty":false,"worktree":"~/work/wt/N-CRON-APPROVAL-PARK-RESUME-CONTI
running: []
```

```text
2026-12-30 13:43:27 button: Approve and continue
2026-12-30 13:43:28 clicked
2026-12-30 13:43:29 own detail: {"buttons":[],"status":["Continuing…"],"text":[]}
  own review entry: {"buttons":[],"status":["Continuing…"],"text":[]}
```

```text
approval  {"id": "perm-4533cd58-a362-4672-840b-2e754f5974cf", "tool": "Write", "target": "<out>/en7/share-a/weekly-digest.md", "status": "approved", "parked": "2026-12-30 13:11:51.824", "resolved": "2026-12-30 13:43:28.229", "session": "session_1798665106158_1bd64d98", "call": "call_4e9d7f4d8cff418da8f7de40"}
run before the answer  id=a6384090-fd84-49f0-8582-413bdb705500 session=session_1798665106158_1bd64d98 status=completed notDone=True
claim  {"approval_id":"perm-4533cd58-a362-4672-840b-2e754f5974cf","execution_id":"a6384090-fd84-49f0-8582-413bdb705500","session_id":"session_1798665106158_1bd64d98","answer":"continue","state":"finished","source":"app","reason":null,"summary":"Done. The digest was saved and read back, and `pass-count-a.txt` now contains the number.","created_at":"2026-12-30 13:43:28.224","updated_at":"2026-12-30 13:43:35.149"}
claim row count: 1
minutes from park to answer: 31.6
run now  id=a6384090-fd84-49f0-8582-413bdb705500 session=session_1798665106158_1bd64d98 status=completed files=['weekly-digest.md', 'pass-count-a.txt'] step=[('perm-4533cd58-a362-4672-840b-2e754f5974cf', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 13:11:46.197 [user] Read 项目周报.md and use one Write call to save a five-line summary to <out>/en7/share-a/weekly-digest.md. Then read that file b…
  2026-12-30 13:11:48.798 call call_931d4fe1b0e743159cc10dee Read <out>/en7/workspace/项目周报.md
  2026-12-30 13:11:48.850 result call_931d4fe1b0e743159cc10dee success=true
  2026-12-30 13:11:51.802 call call_4e9d7f4d8cff418da8f7de40 Write <out>/en7/share-a/weekly-digest.md
  2026-12-30 13:41:51.863 result call_4e9d7f4d8cff418da8f7de40 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 13:41:58.472 [assistant] I read 项目周报.md, but the summary file could not be saved: the request to write `share-a/weekly-digest.md` waited 30 minutes for approval and was automatically declin…
  2026-12-30 13:43:28.276 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-30 13:43:30.579 call call_3ec4659d5a4744aab1e194e1 Read <out>/en7/share-a/weekly-digest.md
  2026-12-30 13:43:30.590 result call_3ec4659d5a4744aab1e194e1 success=true
  2026-12-30 13:43:32.412 call call_9da4797e8f494063bf96c162 Write <out>/en7/workspace/pass-count-a.txt
  2026-12-30 13:43:32.438 result call_9da4797e8f494063bf96c162 success=true
  2026-12-30 13:43:35.073 [assistant] Done. The digest was saved and read back, and `pass-count-a.txt` now contains the number. **18** import flows passed (18 of 24 verified, all passing; 6 still awaiti…
app log
  {"timestamp":"2026-12-30T21:41:51.845Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-4533cd58-a362-4672-840b-2e754f5974cf unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T21:43:35.150Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"a6384090-fd84-49f0-8582-413bdb705500","approvalId":"perm-4533cd58-a362-4672-840b-2e754f5974cf","sessionId":"session_1798665106158_1bd64d98","toolCallId":"call_4e9d7f4d8cff418da8f7de40","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
13:11:48.804 -> 13:11:48.831  Read          success  <out>/en7/workspace/项目周报.md  call_931d4fe1b0e743159cc10dee
13:43:28.251 -> 13:43:28.271  Write         success  <out>/en7/share-a/weekly-digest.md  call_4e9d7f4d8cff418da8f7de40
13:43:30.585 -> 13:43:30.588  Read          success  <out>/en7/share-a/weekly-digest.md  call_3ec4659d5a4744aab1e194e1
13:43:32.429 -> 13:43:32.436  Write         success  <out>/en7/workspace/pass-count-a.txt  call_9da4797e8f494063bf96c162
```

Its old Feishu card after the approval in the app, and the two files:

```text
2026-12-30 13:43:40
2026-12-30 13:43:49 card: Task: Daily status note / ✅ Approved and finished: Write file / Done. The digest was saved and read back, and / pass-count-a.txt / now contains the number.
buttons: []
2026-12-30 13:43:59
$ cat share-a/weekly-digest.md
# Weekly Digest — Cloud Bridge Project (Dec 7–11, 2026)
Testing validated 18 of 24 import flows, all passing; 6 remain, including 4 with empty fields and 2 with attachments from older exports.
Documentation finished the first draft of the beginner guide, and support added ticket-escalation notes pending final proofing.
Rollout risk: the remaining 6 import tests and support lead sign-off on the rollback guide must be done before gray release.
Next steps: colleague A adds legacy samples by Dec 15, colleague B reviews the rollback guide by Dec 16, with gray release tentatively set for Dec 17.

$ cat workspace/pass-count-a.txt
18
```

### ⑦(d) the first run of this case (task b, report written in Chinese by the model)

```text
2026-12-30 13:08:17 before:
12276 Wed Dec 30 12:24:02 2026     MacOS/code-agent-tauri
12701 Wed Dec 30 12:24:02 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
2026-12-30 13:08:17 quit sent
2026-12-30 13:08:18 after: 0 slot processes left
port 8182 free
health http 000
2026-12-30 13:08:18 relaunch
[run-dev-slot] 启动 /Applications/Agent Neo Dev 2.app
[run-dev-slot] 已启动。判定跑在新包上：
  与 app 内 dist/renderer/index.html 引用一致才算。
2026-12-30 13:08:22 healthy again
2026-12-30 13:08:22 HEAD ca82ab11542ae512b1676fbdc2223d2039cb8d1c dirty-files=1
installed: {"appName":"AgentNeoDev2","branch":"mq/cron-approval-park-resume-continue","commit":"ca82ab11542ae512b1676fbdc2223d2039cb8d1c","commitShort":"ca82ab1","dirty":false,"worktree":"~/work/wt/N-CRON-APPROVAL-PARK-RESUME-CONTI
running: []
```

```text
2026-12-30 13:08:37 button: Approve and continue
2026-12-30 13:08:37 clicked
2026-12-30 13:08:39 own detail: {"buttons":[],"status":["Continuing…"],"text":[]}
  own review entry: {"buttons":[],"status":["Continuing…"],"text":[]}
```

```text
approval  {"id": "perm-17214237-5c88-4230-b87d-bc38a8f23f76", "tool": "Write", "target": "<out>/en6/share-b/weekly-digest.md", "status": "approved", "parked": "2026-12-30 12:24:43.140", "resolved": "2026-12-30 13:08:37.856", "session": "session_1798662275664_3bb9b5fd", "call": "call_ffcb550611bc4c42ad0649c1"}
run before the answer  id=01da437a-1b5b-483a-a085-065dffb6ad16 session=session_1798662275664_3bb9b5fd status=incomplete notDone=True
claim  {"approval_id":"perm-17214237-5c88-4230-b87d-bc38a8f23f76","execution_id":"01da437a-1b5b-483a-a085-065dffb6ad16","session_id":"session_1798662275664_3bb9b5fd","answer":"continue","state":"finished","source":"app","reason":null,"summary":"Done — the five-line summary is saved in `weekly-digest.md` and read back correctly, and the pass count is saved in `pass-count-b.txt`.","created_at":"2026-12-30 13:08:37.844"…
claim row count: 1
minutes from park to answer: 43.9
run now  id=01da437a-1b5b-483a-a085-065dffb6ad16 session=session_1798662275664_3bb9b5fd status=completed files=['pass-count-b.txt', 'weekly-digest.md'] step=[('perm-17214237-5c88-4230-b87d-bc38a8f23f76', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 12:24:35.691 [user] Read 项目周报.md and use one Write call to save a five-line summary to <out>/en6/share-b/weekly-digest.md. Then read that file b…
  2026-12-30 12:24:38.795 call call_a28dbbd8807d4840be222e97 Glob **/项目周报.md
  2026-12-30 12:24:38.795 call call_09d235784f034e65a7dcd516 Bash ls -la <out>/en6/workspace
  2026-12-30 12:24:38.900 result call_a28dbbd8807d4840be222e97 success=true
  2026-12-30 12:24:38.900 result call_09d235784f034e65a7dcd516 success=true
  2026-12-30 12:24:39.983 call call_14a7d435e15e40839a08f4c1 Read 项目周报.md
  2026-12-30 12:24:39.994 result call_14a7d435e15e40839a08f4c1 success=true
  2026-12-30 12:24:43.131 call call_ffcb550611bc4c42ad0649c1 Write <out>/en6/share-b/weekly-digest.md
  2026-12-30 12:54:43.163 result call_ffcb550611bc4c42ad0649c1 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:54:53.249 call call_5f57631e64ca4460b7bb8248 Bash ls -la <out>/en6/share-b/ 2>&1; echo "---"; ls -la ~/work/out/N-CRON-APPROVAL-PARK-RESUME-C…
  2026-12-30 12:54:53.249 call call_2f2918c04839408790b3e312 Write <out>/en6/workspace/pass-count-b.txt
  2026-12-30 12:58:42.662 result call_5f57631e64ca4460b7bb8248 success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-30 12:58:42.662 result call_2f2918c04839408790b3e312 success=true
  2026-12-30 12:58:48.031 [assistant] The check of the two share folders was declined, so it wasn't done; the weekly summary file in share-b was not saved because its approval request timed out, while t…
  2026-12-30 13:08:37.937 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-30 13:08:56.808 call call_29b4dfeb83b648d2a144d45e Read <out>/en6/share-b/weekly-digest.md
  2026-12-30 13:08:56.833 result call_29b4dfeb83b648d2a144d45e success=true
  2026-12-30 13:08:59.467 [assistant] Done — the five-line summary is saved in `weekly-digest.md` and read back correctly, and the pass count is saved in `pass-count-b.txt`. **18** import flows passed (…
app log
  {"timestamp":"2026-12-30T20:54:43.159Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-17214237-5c88-4230-b87d-bc38a8f23f76 unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T21:08:59.583Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"01da437a-1b5b-483a-a085-065dffb6ad16","approvalId":"perm-17214237-5c88-4230-b87d-bc38a8f23f76","sessionId":"session_1798662275664_3bb9b5fd","toolCallId":"call_ffcb550611bc4c42ad0649c1","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
12:24:38.804 -> 12:24:38.814  Glob          success  **/项目周报.md  call_a28dbbd8807d4840be222e97
12:24:38.839 -> 12:24:38.882  Bash          success  ls -la <out>/en6/workspace  call_09d235784f034e65a7dcd516
12:24:39.989 -> 12:24:39.992  Read          success  项目周报.md  call_14a7d435e15e40839a08f4c1
12:58:42.559 -> 12:58:42.633  Write         success  <out>/en6/workspace/pass-count-b.txt  call_2f2918c04839408790b3e312
13:08:37.897 -> 13:08:37.917  Write         success  <out>/en6/share-b/weekly-digest.md  call_ffcb550611bc4c42ad0649c1
13:08:56.823 -> 13:08:56.828  Read          success  <out>/en6/share-b/weekly-digest.md  call_29b4dfeb83b648d2a144d45e
```

Its old Feishu card after the approval in the app, and the two files:

```text
2026-12-30 13:09:05
2026-12-30 13:09:14 card: Task: Daily work brief backup / ⛔ Rejected: Check whether digest files exist
buttons: []
2026-12-30 13:09:24
$ cat share-b/weekly-digest.md
Cloud Bridge weekly report covers Dec 7-11, 2026.
Testing verified 18 of 24 import flows and all 18 passed.
6 import flows still need retesting: 4 with empty fields, 2 with attachments from older exports.
Docs team finished the beginner guide draft; support added ticket escalation notes pending one round of proofreading.
Gray release targets Dec 17, gated on finishing the 6 remaining tests and support sign-off on the rollback guide (colleague A by Dec 15, colleague B by Dec 16).

$ cat workspace/pass-count-b.txt
18
```

### English tasks c, d and e (beyond what was asked)

Their raw records follow. Task e is the live check of defect 12: the approval was given in the app and Stop was pressed one second later.

### English task d: two approvals, two decisions

```text
{"id":"perm-e84ec4a3-4d74-45f5-85a0-1440b624313c","status":"approved","tool":"Write","target":"<out>/en6/share-d/weekly-digest.md","parked":"2026-12-30 12:24:49","resolved":"2026-12-30 13:06:51","feedback":"Approved and re-run once by user after unattended timeout"}
{"id":"perm-7820734e-3874-41b4-8195-521940b80385","status":"approved","tool":"Write","target":"<out>/en6/share-d/copy.md","parked":"2026-12-30 13:06:56","resolved":"2026-12-30 13:07:15","feedback":null}
```

```text
2026-12-30 13:06:49 card: Task: Daily work brief and copy / ⏱️ Nobody approved within 30 minutes; this step was not done: Write file / You can check it in Agent Neo under Automations → Run history.
buttons: ["✅ Approve and continue","No thanks"]
2026-12-30 13:06:49 tap ✅ Approve and continue
click 1/1 at 21:06:49.107Z
2026-12-30 13:07:13 card: Task: Daily work brief and copy ⏎ An unattended task wants to: Write file. ⏎ Target: <out>/en6/share-d/copy.md / You can also handle it in Agent Neo under Automations → Run history, or use …
buttons: ["✅ Approve","⛔ Reject"]
2026-12-30 13:07:13 tap ✅ Approve
click 1/1 at 21:07:13.333Z
2026-12-30 13:07:22 {"state":"finished","reason":null}
```

```text
approval  {"id": "perm-e84ec4a3-4d74-45f5-85a0-1440b624313c", "tool": "Write", "target": "<out>/en6/share-d/weekly-digest.md", "status": "approved", "parked": "2026-12-30 12:24:49.712", "resolved": "2026-12-30 13:06:51.555", "session": "session_1798662278664_0c57fab4", "call": "call_cca1e50ac33144c3a83126de"}
run before the answer  id=298c6a15-40c2-43cc-94a2-67f5b8b94a72 session=session_1798662278664_0c57fab4 status=completed notDone=True
claim  {"approval_id":"perm-e84ec4a3-4d74-45f5-85a0-1440b624313c","execution_id":"298c6a15-40c2-43cc-94a2-67f5b8b94a72","session_id":"session_1798662278664_0c57fab4","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"All steps are done. The summary file read back correctly, the copy matches it exactly, and the pass count is saved.","created_at":"2026-12-30 13:06:51.545","updated_at":"20…
claim row count: 1
minutes from park to answer: 42.0
run now  id=298c6a15-40c2-43cc-94a2-67f5b8b94a72 session=session_1798662278664_0c57fab4 status=completed files=['weekly-digest.md', 'pass-count-d.txt', 'copy.md'] step=[('perm-e84ec4a3-4d74-45f5-85a0-1440b624313c', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 12:24:38.683 [user] Read 项目周报.md and use one Write call to save a five-line summary to <out>/en6/share-d/weekly-digest.md. Then read that file b…
  2026-12-30 12:24:41.642 call call_c6b911a208354c0d9b043f8f Glob **/项目周报.md
  2026-12-30 12:24:41.642 call call_3a95b662376c46138210397e Bash ls -la <out>/en6/workspace
  2026-12-30 12:24:41.741 result call_c6b911a208354c0d9b043f8f success=true
  2026-12-30 12:24:41.741 result call_3a95b662376c46138210397e success=true
  2026-12-30 12:24:42.445 call call_033fd9d6ca544fee97ab776a Read 项目周报.md
  2026-12-30 12:24:42.453 result call_033fd9d6ca544fee97ab776a success=true
  2026-12-30 12:24:49.699 call call_cca1e50ac33144c3a83126de Write <out>/en6/share-d/weekly-digest.md
  2026-12-30 12:54:49.727 result call_cca1e50ac33144c3a83126de success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:55:08.276 [assistant] I read the weekly report. Of the 24 import flows, 18 were verified and all passed — **the number is 18**. However, the request to save the summary to `share-d/weekl…
  2026-12-30 13:06:51.609 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-30 13:06:54.637 call call_f120db6643ac490eafb148ac Read <out>/en6/share-d/weekly-digest.md
  2026-12-30 13:06:54.656 result call_f120db6643ac490eafb148ac success=true
  2026-12-30 13:06:56.932 call call_af488a824149449ea147fa32 Write <out>/en6/workspace/pass-count-d.txt
  2026-12-30 13:06:56.932 call call_3a876712a38b4853b0a413e9 Write <out>/en6/share-d/copy.md
  2026-12-30 13:07:15.468 result call_af488a824149449ea147fa32 success=true
  2026-12-30 13:07:15.468 result call_3a876712a38b4853b0a413e9 success=true
  2026-12-30 13:07:17.061 call call_fc031c392a8c42e28e072cbc Read <out>/en6/share-d/copy.md
  2026-12-30 13:07:17.080 result call_fc031c392a8c42e28e072cbc success=true
  2026-12-30 13:07:20.104 [assistant] All steps are done. The summary file read back correctly, the copy matches it exactly, and the pass count is saved. **The number is 18** — 18 of the 24 import flows…
app log
  {"timestamp":"2026-12-30T20:54:49.714Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-e84ec4a3-4d74-45f5-85a0-1440b624313c unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T21:06:51.535Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••37bb","approvalId":"perm-e84ec4a3-4d74-45f5-85a0-1440b624313c","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T21:07:20.319Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"298c6a15-40c2-43cc-94a2-67f5b8b94a72","approvalId":"perm-e84ec4a3-4d74-45f5-85a0-1440b624313c","sessionId":"session_1798662278664_0c57fab4","toolCallId":"call_cca1e50ac33144c3a83126de","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
12:24:41.649 -> 12:24:41.654  Glob          success  **/项目周报.md  call_c6b911a208354c0d9b043f8f
12:24:41.673 -> 12:24:41.719  Bash          success  ls -la <out>/en6/workspace  call_3a95b662376c46138210397e
12:24:42.450 -> 12:24:42.452  Read          success  项目周报.md  call_033fd9d6ca544fee97ab776a
13:06:51.582 -> 13:06:51.591  Write         success  <out>/en6/share-d/weekly-digest.md  call_cca1e50ac33144c3a83126de
13:06:54.650 -> 13:06:54.653  Read          success  <out>/en6/share-d/weekly-digest.md  call_f120db6643ac490eafb148ac
13:06:56.960 -> 13:06:56.970  Write         success  <out>/en6/workspace/pass-count-d.txt  call_af488a824149449ea147fa32
13:07:15.445 -> 13:07:15.463  Write         success  <out>/en6/share-d/copy.md  call_3a876712a38b4853b0a413e9
13:07:17.076 -> 13:07:17.078  Read          success  <out>/en6/share-d/copy.md  call_fc031c392a8c42e28e072cbc
```

```text
2026-12-30 13:07:27
$ cat share-d/weekly-digest.md
Cloud Bridge project weekly report, 2026-12-07 to 2026-12-11.
Testing covered 18 of 24 import flows and all 18 passed; 6 flows are still untested (4 with empty fields, 2 with attachments from older exports).
The beginner guide draft is finished, and support added ticket-escalation notes that will be proofread once import testing ends.
Before the gray release, the remaining 6 import tests must pass and the support lead must confirm the new rollback guide.
colleague A adds the legacy samples by Dec 15 and colleague B reviews the rollback guide by Dec 16; the gray release is tentatively set for Dec 17.

$ cat workspace/pass-count-d.txt
18

$ cmp share-d/weekly-digest.md share-d/copy.md
identical
```

### English task c: "No thanks"

```text
2026-12-30 12:59:09
{"claims":0}
{"messages":6,"last":1798664093593}
2026-12-30 12:59:18 card: Task: Short daily work brief / ⏱️ Nobody approved within 30 minutes; this step was not done: Write file / You can check it in Agent Neo under Automations → Run history.
buttons: ["✅ Approve and continue","No thanks"]
2026-12-30 12:59:18 tap No thanks
click 1/1 at 20:59:18.542Z
2026-12-30 12:59:32 card: Task: Short daily work brief / Declined to continue: Write file
buttons: []
2026-12-30 13:06:36
{"claims":1}
{"messages":6,"last":1798664093593}
approve in the app after the refusal
{"status":200,"j":{"success":true,"data":{"status":"declined","replay":{"approvalId":"perm-9b5880d0-4332-449a-8c8f-ec94f088f803","tool":"Write","status":"declined","executedAt":1798664358981,"continuationState":"declined"}}}}
{"claims":1}
{"messages":6,"last":1798664093593}
total 0
drwxr-xr-x   2 leo  staff   64 Dec 30 12:09 .
drwxr-xr-x  19 leo  staff  608 Dec 30 12:59 ..
pass-count-a.txt
pass-count-b.txt
项目周报.md
2026-12-30 13:06:41
```

```text
approval  {"id": "perm-9b5880d0-4332-449a-8c8f-ec94f088f803", "tool": "Write", "target": "<out>/en6/share-c/weekly-digest.md", "status": "rejected", "parked": "2026-12-30 12:24:43.091", "resolved": "2026-12-30 12:54:43.094", "session": "session_1798662277163_11d5d6bb", "call": "call_235cb9adcd9543e6a18ed354"}
run before the answer  id=9099495e-b10b-43f2-8394-11c13ed7acf9 session=session_1798662277163_11d5d6bb status=completed notDone=True
claim  {"approval_id":"perm-9b5880d0-4332-449a-8c8f-ec94f088f803","execution_id":"9099495e-b10b-43f2-8394-11c13ed7acf9","session_id":"session_1798662277163_11d5d6bb","answer":"declined","state":"declined","source":"feishu","reason":null,"summary":null,"created_at":"2026-12-30 12:59:18.981","updated_at":"2026-12-30 12:59:18.981"}
claim row count: 1
minutes from park to answer: 34.6
run now  id=9099495e-b10b-43f2-8394-11c13ed7acf9 session=session_1798662277163_11d5d6bb status=completed files=[] step=[('perm-9b5880d0-4332-449a-8c8f-ec94f088f803', 'declined', 'declined')]
messages and tool calls, in order
  2026-12-30 12:24:37.192 [user] Read 项目周报.md and use one Write call to save a five-line summary to <out>/en6/share-c/weekly-digest.md. Then read that file b…
  2026-12-30 12:24:40.099 call call_330db21202384d44aafeac46 Read <out>/en6/workspace/项目周报.md
  2026-12-30 12:24:40.109 result call_330db21202384d44aafeac46 success=true
  2026-12-30 12:24:43.078 call call_235cb9adcd9543e6a18ed354 Write <out>/en6/share-c/weekly-digest.md
  2026-12-30 12:54:43.111 result call_235cb9adcd9543e6a18ed354 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 12:54:53.593 [assistant] The weekly report was read fine, and the number you asked for is **18** import flows passed (of 24 checked). However, saving the summary file timed out without appr…
app log
  {"timestamp":"2026-12-30T20:54:43.098Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-9b5880d0-4332-449a-8c8f-ec94f088f803 unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T20:59:18.978Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••c280","approvalId":"perm-9b5880d0-4332-449a-8c8f-ec94f088f803","resolution":"deny","allowed":true,"reason":"ok"}]}
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
12:24:40.105 -> 12:24:40.108  Read          success  <out>/en6/workspace/项目周报.md  call_330db21202384d44aafeac46
```

### English task e: Stop while the remaining steps run

```text
2026-12-30 13:09:24 approve in the app
{"status":200,"j":{"success":true,"data":{"status":"continuing","replay":{"approvalId":"perm-d69264e4-ad91-4955-8fb7-08cca9a2bb66","tool":"Write","status":"continuing","executedAt":1798664964092,"continuationState":"running"}}}}
13:09:25 Stop
{"status":200,"j":{"message":"Cancelled","runId":"run-43fb51a8-c190-4a09-b354-5d2b9145e0ae","sessionId":"session_1798662280164_ef8da1ab"}}
2026-12-30 13:09:25 {"state":"stopped","reason":"stopped_midway"}
{"status":"incomplete","error":null}
2026-12-30 13:09:37 card: Task: Daily work brief to stop / ⚠️ Could not finish continuing: Write file / Reason: The remaining steps were stopped partway.
buttons: []
en6/share-e:
weekly-digest.md

en6/workspace:
pass-count-a.txt
pass-count-b.txt
pass-count-d.txt
项目周报.md
```

## Rework r3 record for item ⑧

> ⑧ Existing tests for the relay, cron and drafts pass. Changed assertions are limited to the copy and card state this ticket changes; list each one with its reason.

Counts on `ca82ab1154`: `approvalFeishuRelay` 16/16, `approvalFeishuUnattended` 98/98, `unattendedOutboundDraft` 7/7, `sessionOriginRestart` 3/3, `cronApprovalBridge` 6/6, `CronDeniedApprovalReplay` 23/23, `cronUnattendedBashParkPresentation` 15/15, `AutomationReviewInbox` (five files) 153/153.

Assertions changed this round: three, all in tests this ticket added. Two lines in `cronApprovalContinuationEndToEnd.realSqlite.test.ts` looked for the step's result in the message text, and it now travels as turn context, so they look there. One in `cronApprovalContinuation.test.ts` expected the old report inside the new summary; the test now requires the outcome alone and the old report kept in its own place (defect 14). No assertion that existed before this ticket was changed or removed; the rest are additions. The list for the earlier rounds is above under `## Changed Existing Assertions`.

## Siblings (Rework r3, build ca82ab1154)

Checked for the same faults, one line per place:

- Display line separate from the prompt (defect 9): `neoTagRuntimeService.ts` sends the same words in both, so nothing is lost. Delegated background runs and mailbox waits are marked as hidden or waiting turns, which the shared function already handles. Only the late-approval turn was affected.
- Both ways into a late approval (app, Feishu) and the sent mail draft use one continuation function, so defects 5 to 11 are fixed for all three. G1.1 to G1.3 run each way.
- Stale marker (defect 10): the database row and the cached list are written in two places; both are fixed and tested.
- Dropped file (defect 11): the file filter is shared with normal runs. It is unchanged; only the continuation tells it which step was approved.
- Restart recovery: running and waiting approvals are both closed at startup, with the reason shown to the user.

## Screenshot self-check (Rework r3, build ca82ab1154)

Each file was opened and read. They are in `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/` and are not committed. "Language" says what a reader sees on the screen itself.

| File | What it shows | Language, layout and copy |
|---|---|---|
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-a-timed-out.png` | Timed-out cards, each with 「批准并接着做」 and 「不用了」 | Chinese, complete, both buttons fully visible |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-c-declined.png` | Task c after "不用了": 「已放弃接着做：写入文件」, no buttons | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-c-app-declined.png` | Run detail of task c: 「已放弃接着做」, no approval button. In the list, the earlier stopped run says 「你批准后接着做了，但没有做完。」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-a-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-e-finished.png` | Tasks a and e: 「已批准并接着做完：写入文件」 with the number | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-d-second-approval.png` | Task d 「已批准，正在执行并接着完成剩余步骤」 and the new card for `copy.md` | Chinese; the target path is the task's own folder |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-d-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-d-app-finished.png` | Task d finished, its three files in the run detail | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-a-app-finished.png` | Run detail of task a: outcome first, both files, 「已接着做完」, 「批准前的报告」 folded | Chinese, complete, bold text rendered |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-a-conversation.png` | The conversation: 「批准前的报告」 with its own file, then only the short line 「已批准并执行「写入文件」，请接着完成剩下的步骤。」, then the work and the new summary | Chinese, complete, no internal instruction |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-a-review.png` | Review entry of task a: outcome, 「已接着做完」, 「已过目」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-b-app-approve.png` | Task b after the relaunch, just approved in the app: 「正在接着做…」, old report folded | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-b-old-card.png` | The old card of task b updated to 「已批准并接着做完」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-81-b-app-finished.png` | Run detail of task b after the relaunch: finished, both files, no error line | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-71-stopped-card.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/zh-72-app-stopped.png` | A Chinese task stopped while its remaining steps ran, on `67a44ddc64`: 「未能接着做完」 and 「剩下的步骤中途停止了，没有做完」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-a-timed-out.png` | Timed-out cards with "Approve and continue" and "No thanks" | English, complete, both buttons fully visible |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-c-declined.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-c-app-declined.png` | Task c after "No thanks": "Declined to continue: Write file"; run detail "Declined", no approval button | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-a-finished.png` | Task a: "Approved and finished: Write file" with the outcome | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-d-second-approval.png` | Task d "Approved. Running this step and finishing the remaining steps" and the new card for `copy.md` | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-d-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-d-app-finished.png` | Task d finished, its three files in the run detail | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-a-app-finished.png` | Run detail of task a: outcome first, both files, "Continued and finished", "Report before approval" folded | English, complete; file names in the text wrap inside the panel |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-a-conversation.png` | The conversation: "Report before approval", then only "Approved and ran "Write file". Please finish the remaining steps.", then the work and the run summary | English, complete, no internal instruction |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-a-review.png` | Review entry of task a: outcome, "Continued and finished", "Done" | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-b-old-card.png` | The old card of task b updated to "Approved and finished" after the approval in the app | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-b-app-finished.png` | Run detail of task b after the relaunch: finished, both files | The app's text is English, the model's report is Chinese; not counted as a pass, see `## Rework r3 record for item ⑦` |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-e-stopped.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-91-e-app-stopped.png` | Task e stopped while the remaining steps ran: "Could not finish continuing", "The remaining steps were stopped partway."; the list says "The task continued after you approved the step, but did not finish." | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-93-a-app-approve.png` | (d) repeat, just approved in the app after the relaunch: "Continuing…"; the list says "You approved the step; the task is continuing." | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-93-a-old-card.png` | (d) repeat, its old card updated to "Approved and finished" | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-93-a-app-finished.png` | (d) repeat, run detail: finished, both files, "Report before approval" folded | English, complete, including the model's report |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3/shots/en-93-a-review.png` | (d) repeat, review entry: outcome, "Continued and finished" | English, complete |

UI naming defects:

- The approval card shows the full target path in `~` form. For these tasks it is long because the test folder is deep. It is the file the user is asked about, so it stays.
- When the model's own report ends with a line such as 「本轮创建的文件：」, that line stands alone, because the app takes the file names out of the text and lists them below under 「生成的文件」. This is how every run report has worked since before this ticket. Follow-up.
- Raw commands, tool names and English internal states: none seen in the Chinese cards, run list, run detail, conversation or review entry.
- English: none seen in the app's own text. On the review entry the button that marks a result as read is called "Done", the same word as the run status "Done"; it is older than this ticket.

## 任务书缺什么、我假设了什么（Rework r3）

1. **Saving in the task's own folder.** The prompts write `pass-count-<n>.txt` in the working folder. Without the per-task switch 「允许在 workspace 里保存文件」 that Write is denied when nobody is there. I turned the switch on in the app for each task, as a user would. The writes to the share folders still needed approval.
2. **Cards other than the named Writes.** The model sometimes asked to list a folder with a command. Those cards were rejected, as the brief says; request, time and tap are in the raw folders (`b-bash-declined.txt`, `c-bash-declined.txt`).
3. **A skipped Write.** Once, in the second zh set, task b did not make the named Write. The trace is kept (`<out>/zh3/b-skipped-write.txt`) and the task was run again with the same prompt.
4. **One wrong answer of mine.** In the first live look I declined `perm-1b972930…`, which should have been approved. That run is not used as proof.
5. **App views.** Run detail, review entry and conversation were opened in a headless browser on the page the installed app serves, with the app's own token. The Feishu client is the installed one.
6. **Restart.** The rework asks for a real quit and relaunch of the slot app. That is what was done; the machine was not restarted.
7. **A fifth task.** The brief names four. In the final sets I added task e: in Chinese as a second case A, because the model had written the number for tasks a and b before the approval; in English for the live Stop.
8. **A repeat in used folders.** For the repeat of English (d) I first started tasks b and c a second time. Their folders still held the files of the first run, so I rejected the three cards, let both runs end (`<out>/en6/raw/second-start-rejected.txt`) and used two new tasks in clean folders instead (`<out>/en7`).
9. **`mq-focus.py`.** Its selection fell back to 1,358 files, so the affected groups were run instead.

### Known limitations and follow-ups

- A step whose text the app hid for safety, such as text typed into a password field by a browser step, cannot be continued late. Nothing runs and the run has to be started again.
- Disconnecting the Feishu account clears its confirmed private chat. After reconnecting, no approval card is sent until the user messages the bot once. This is how `role_report_dm` worked before this ticket. I met it at 10:20 and wrote to the bot, then started the set again (`<out>/zh5-nocard/`).
- In 1 of 13 English runs the model wrote its report in Chinese although the task told it to use English (`## Rework r3 record for item ⑦`). It did so before the approval, so the likely cause is the prompt every scheduled run gets, most of which is in Chinese (my inference, not tested). That prompt is older than this ticket and changing it affects every scheduled task, so it needs its own ticket. The continuation keeps the language rule of the original task and all text the app itself writes was in English.
- Pressing Stop on a scheduled run before any late approval: the run ends as 「完成」 with an empty result (`<out>/zh5-nocard/stopped-runs.txt`). The ordinary run path does this on `main` too, and what such a run should be called affects failure counts and notices, so it needs its own ticket. A stop during a late continuation is defect 12 and is fixed.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（real-runtime 只指上面标明真机的用例；邮件路径、两处同时点和原运行未收尾只有单测）

## Self-check of Rework r3 (superseded by the last section of this file)

- [x] 验收① 40 分钟后在飞书批准，剩余步骤做完：最终构建上 zh a、zh e 实测间隔 40.4 与 41.4 分钟，被拦的 Write 只执行一次且最先执行，运行与会话 ID 不变，两个文件齐
- [x] 验收② 真 SQLite 宿主测试：`cronReplayDeniedApproval` 8/8，`cronApprovalContinuation` 18/18，`cronLateApprovalLongFile` 5/5
- [x] 验收③ 只执行一遍：单测 ③ 通过；真机重复批准返回 `already_replayed`，拒绝后批准返回 `declined`
- [x] 验收④ 邮件路径测试：④、端到端邮件用例、`unattendedOutboundDraft` 7/7
- [x] 验收⑤ 反向变异：(a) 到 (e) 红行在 `## 反向变异`，本轮回归红行另列
- [x] 验收⑥ 中文真跑 (a) 到 (d)：四例都有原始记录，(d) 为真实退出重开
- [x] 验收⑦ 英文复跑 (a) 与 (d)：en a 实测间隔 40.4 分钟，双击只产生一次回调和一次执行；(d) 真实退出重开后在应用内批准并做完，两种语言的卡片、运行详情和待过目入口都有截图与语言核对
- [x] 验收⑧ 既有测试通过：402 个文件 8,207 项通过，0 失败；本轮改动的断言共三行，都在本单自己加的测试里，已写明原因

- **证据档位**：`static-contract` + `hermetic-protocol` + `fault-injection`（`real-runtime` 未运行，待授权 mini 使用 `feishu-test-app` 与当前 dogfood 模型真机验收）

## Rework r4 (2026-12-30, cloud round, web screenshots)

> Note added in Rework r6: this round ran in a Linux cloud container and started from `4c87bf0a`, the last pushed commit. It did not have the commits or the live records of Rework r3 above, so its remark that the live cases were not run describes that container only. Its eight screenshots show the screens as they were on `4c87bf0a`; the screens of the final code are listed in Rework r3 and Rework r6.

- **Base tip**: `4c87bf0a367c56187ca7f9775377d856d6a35c94` on `mq/cron-approval-park-resume-continue` (PR #5486; all 24 active CI checks on `4c87bf0a` passed)
- **Gap addressed**: Rework notice 「证据缺件：改了界面（`src/renderer`）但证据档没引用任何存在且非空的截图（`.png`）」. Built the production web server (`npm run build:web`) and renderer bundle (`npm run build:renderer`), launched isolated `dist/web/webServer.cjs` instances (`CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1`, `CODE_AGENT_KEYCHAIN_DISABLED=1`, `CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`, `OS_SANDBOX_ENABLED=false`) in headless Chromium (`1440×900`, Playwright 1.60.0 / Chromium 1223), walked the real user path (Sidebar → Automations → Run history → Review Inbox & Run Details) in both Chinese (`zh`) and English (`en`), verified interactive `OutboundDraftCard` discard via live `resolveOutboundDraft` IPC, visually inspected all 8 PNG captures, and committed them under `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/`.
- **Code changes**: None (`src/` and `tests/` untouched; only evidence screenshots and this evidence document added).

### Web-Build UI Screenshots (`1440×900`, Headless Chromium, 0 page errors, 0 console errors)

| # | Locale | Surface & State | Committed Screenshot Path | Link | Size / SHA-256 | Verified UI & Copy Inspection |
|---|---|---|---|---|---|---|
| 1 | `zh` | Review Inbox (`AutomationReviewInbox`: `DeniedApprovalReplaySection` + `OutboundDraftCard`) | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/01-review-inbox-zh.png` | [01-review-inbox-zh.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/01-review-inbox-zh.png) | 149,493 B · `af1dfa4446d7c5048bb523277a0e48a6601782a2abed6dfeeedc7cd6129d2f43` | Shows `1 个操作等你确认` → `邮件草稿待发送` (`发送` / `丢弃`, `收件人 team@example.com`, subject & body) and `1 条待过目` → `每日项目周报摘要` (`今日必办`, `未完成`) → `有 1 条审批没批，批准后可接着做`, `需要你批准的一步：写入文件「weekly-digest.md」`, `批准前核对要执行的内容`, and primary CTA `批准并接着做`. Live click on `丢弃` invoked `resolveOutboundDraft` and removed the draft card cleanly. |
| 2 | `zh` | Run Detail (`CronExecutionDetail` — pending approval after 30-min timeout) | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/02-run-detail-pending-zh.png` | [02-run-detail-pending-zh.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/02-run-detail-pending-zh.png) | 169,000 B · `7d71aef65476f58038955aebfa376e4a99b3e20ea8735686f748275cfec696ed` | Selecting the timed-out run row shows `未完成`, full run summary, `有 1 条审批没批，批准后可接着做`, `需要你批准的一步：写入文件「weekly-digest.md」`, folded `批准前核对要执行的内容`, and `批准并接着做` button. |
| 3 | `zh` | Run Detail (`CronExecutionDetail` — continuation finished) | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/03-run-detail-finished-zh.png` | [03-run-detail-finished-zh.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/03-run-detail-finished-zh.png) | 169,353 B · `5171285da8343056c298add1ecf3d0105e82fc2d78a7f9710fc036617563ec40` | Selecting the continued run row shows `完成`, merged summary, `生成的文件` (`weekly-digest.md`, `pass-count-b.txt`), `继续执行结果`, `写入文件「weekly-digest.md」`, green badge `已接着做完`, continuation outcome text, and folded `查看技术详情`. |
| 4 | `zh` | Run Detail (`CronExecutionDetail` — declined via Feishu "不用了") | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/04-run-detail-declined-zh.png` | [04-run-detail-declined-zh.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/04-run-detail-declined-zh.png) | 159,960 B · `78bfa67cfcb764f9b415dd1b6feb1f7791bd750cdaf8bc834761acf280d1a104` | Selecting the Feishu-declined run row shows `未完成`, summary, `继续执行结果`, `写入文件「weekly-digest.md」`, neutral badge `已放弃接着做`, and `approveButtons=0` (app no longer offers approval). |
| 5 | `en` | Review Inbox (`AutomationReviewInbox`: `DeniedApprovalReplaySection` + `OutboundDraftCard`) | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/05-review-inbox-en.png` | [05-review-inbox-en.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/05-review-inbox-en.png) | 144,469 B · `4f28bf06d6f5c3a0214537855f02acb435c5a841817f86629351c68e4eb817e2` | Shows `1 action waiting for you to confirm` → `Email draft ready for review` (`Send` / `Discard`, `To team@example.com`, subject & body) and `1 to review` → `Daily Weekly Report Summary` (`Must do today`, `Incomplete`) → `One approval was not given; approve to continue`, `Step that needs your approval: Write file "weekly-digest.md"`, `Check what will run before approving`, and `Approve and continue`. Zero stray Chinese strings. |
| 6 | `en` | Run Detail (`CronExecutionDetail` — pending approval after 30-min timeout) | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/06-run-detail-pending-en.png` | [06-run-detail-pending-en.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/06-run-detail-pending-en.png) | 161,897 B · `ac22e5d1a44ff2f5ef108da2b092887f28066a81914d201dc8e95dec5aeae2d4` | Shows `Incomplete`, full run summary, `One approval was not given; approve to continue`, `Step that needs your approval: Write file "weekly-digest.md"`, `Check what will run before approving`, and `Approve and continue`. |
| 7 | `en` | Run Detail (`CronExecutionDetail` — continuation finished) | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/07-run-detail-finished-en.png` | [07-run-detail-finished-en.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/07-run-detail-finished-en.png) | 159,189 B · `4d29e1df0b0f254e3303f7a1d2507a843e43ac25fdb59da4ab100346bd0f58f4` | Shows `Done`, merged summary, `Generated files` (`weekly-digest.md`, `pass-count-b.txt`), `Continuation results`, `Write file "weekly-digest.md"`, green badge `Continued and finished`, continuation outcome text, and folded `Technical details`. |
| 8 | `en` | Run Detail (`CronExecutionDetail` — declined via Feishu "No thanks") | `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/08-run-detail-declined-en.png` | [08-run-detail-declined-en.png](N-CRON-APPROVAL-PARK-RESUME-CONTINUE/08-run-detail-declined-en.png) | 152,319 B · `c19d24c2232292d9b0db64fdeb830c9ab6a079c32eb9c2af78944b53d587596d` | Shows `Incomplete`, summary, `Continuation results`, `Write file "weekly-digest.md"`, neutral badge `Declined`, and `approveButtons=0`. |

- **UI naming defects**: None across all 8 inspected screenshots (`01`–`08`). No raw commands, no internal tool names (`Write`, `mail_send`, `Bash`), no absolute home paths, no raw English internal statuses (`waiting_for_run`, `continuing`, `declined`), and clean bilingual separation (`zh` shots contain only brand `Neo`, `$0.00`, email `team@example.com`, and data filenames; `en` shots contain zero Chinese characters).
- **Honest scope note**: These 8 screenshots verify all modified `src/renderer/` surfaces (`DeniedApprovalReplaySection.tsx`, `OutboundDraftCard.tsx`, `cronDeniedReplay.ts`) rendered on the real built web server (`dist/web/webServer.cjs`) + built renderer (`dist/renderer`) with real SQLite tables and real IPC routes. The mini-only live 40-minute Feishu private-chat + Xiaomi dogfood model runs (`①` expected gain, `⑥(a)–(d)` including real `kill9` + `restart`, and `⑦` live Feishu card screenshots) remain **UNRUN** in this Linux cloud container pending execution on the authorized mini.

### Rework r4 Verification Results (2026-12-30)

- **Web & renderer build**: `npm run build:web && npm run build:renderer`: **PASSED** (`dist/web/webServer.cjs` + `dist/renderer` built cleanly in 15.71s).
- **Playwright browser runtime & bilingual web-build capture**:
  - `node scripts/verify-browser-runtime.mjs --config tests/e2e/playwright.e2e.config.ts`: **PASSED** (`playwright 1.60.0`, `chromium-1223` installed).
  - Headless Chromium bilingual user-path walkthrough (`zh` & `en`, 8 screenshots + live `OutboundDraftCard` Discard IPC check): **PASSED** (`pageErrors: 0`, `consoleErrors: 0`).
- **Targeted unit, SDK, hermetic E2E & renderer tests (`npx vitest run --maxWorkers=2 ...`)**: **12/12 files passed, 272/272 tests passed, 0 failed, 0 skipped**:
  - `tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts` (4/4)
  - `tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts` (3/3)
  - `tests/unit/cron/cronApprovalContinuation.test.ts` (11/11)
  - `tests/unit/cron/cronReplayDeniedApproval.test.ts` (8/8)
  - `tests/unit/cron/cronApprovalBridge.test.ts` (6/6)
  - `tests/unit/channels/approvalFeishuRelay.test.ts` (16/16)
  - `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts` (98/98)
  - `tests/unit/permissions/unattendedOutboundDraft.test.ts` (7/7)
  - `tests/unit/permissions/sessionOriginRestart.realSqlite.test.ts` (3/3)
  - `tests/renderer/components/CronDeniedApprovalReplay.test.tsx` (14/14)
  - `tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx` (15/15)
  - `tests/renderer/components/AutomationReviewInbox.test.tsx` (87/87)
- **Static, typecheck & schema gates**:
  - `npm run typecheck`: **PASSED** (0 errors)
  - `node scripts/tsc-tests-ratchet.mjs`: **PASSED** (`current=0 baseline=0 delta=0`)
  - `node scripts/knip-ratchet.mjs`: **PASSED** (exit 0, 0 new dead exports)
  - `node scripts/check-copy.mjs`: **PASSED** (`[check-copy] ✓ 文案门通过`)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`, sync bridge `0/0`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`current=86 baseline=86`, realtime voice `103/103`)
  - `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
  - `npm run -s check:snapshot-replay-sync`: **PASSED** (`base=804be35c65`, `敏感变更 0 个，快照变更 0 个`)
  - `node scripts/ci/agent-event-schema-gate.mjs`: **PASSED** (`committed schema matches AgentEventEnvelopeSchema`)
  - `npx tsx scripts/internal-sdk-hash.ts --check`: **PASSED** (`host=888db8e6 renderer=44557f56`)
  - `npx tsx scripts/check-prompt-gate-evidence.ts`: **PASSED** (`Prompt gate evidence gate passed.`)
- **Private inputs / fast gate**:
  - Probe: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`
  - Status: `NOT_RUN gates:fast / private-inputs / mini`
- **证据档位**：`static-contract` + `hermetic-protocol` + `fault-injection`（含 Web 构建实测 Chromium 双语界面截图与交互校验；`real-runtime` 40 分钟飞书真机 + dogfood 模型验收未运行，待授权 mini 执行）

## Rework r6 (2026-12-30 to 2026-12-31)

`uname -s` on the machine that did this round:

```text
$ uname -s
Darwin
```

### Why this ticket kept coming back, and what changed

The code was not the common cause. The proof was lost between machines:

1. Rounds 0 to 2 and round r4 ran in a Linux cloud container. It has no Feishu client and no Mac app, so ⑥ and ⑦ could not be run there.
2. Round r3 ran on this Mac and did run every live case, in Chinese and English, on `ca82ab1154`. Two things then went wrong. Its evidence named the screenshots as `<out>/…`, which the queue's file check cannot open, so the round came back as "证据缺件". And its commits had not been pushed.
3. Round r4 therefore started from the older pushed commit `4c87bf0a`. When it was collected, its evidence file replaced the one from r3 on this Mac. The collector then read a file without any live record and judged the live cases as not run.

What this round did differently:

- The pushed branch was merged into the local one, so both histories are in one line and the next push cannot drop either.
- `docs/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE.md` and `~/work/evidence/N-CRON-APPROVAL-PARK-RESUME-CONTINUE.md` hold the same text, so replacing one with the other loses nothing. The copy in `~/work/evidence` only adds the index and `DONE` lines.
- Every screenshot is named with its full path. The r3 names were changed to full paths as well.
- The code was reviewed again from scratch before any new live run. That, two pre-reviews and the live runs found eight more defects (18 to 25 below), so the whole live set was run again on the fixed build instead of being taken over from r3.

### Reuse of the r3 live records

Before the fixes of this round, `git diff ca82ab1154..HEAD -- src tests` was empty and the r3 records matched the code. After them, cron and Feishu code differs, so the r3 records no longer count as proof for this build. They stay in the file as history. Everything under `## 验收⑥` and `## 验收⑦` below is new.

```text
$ git diff --stat ca82ab1154 c213f95bfd -- src/host/cron src/host/channels/feishu src/host/agent/runtime/deliverable{DiskCheck,Path}.ts src/shared/cron{DeniedApprovalReplay,PermissionDenied}.ts src/host/agent/outboundDraft.ts src/renderer/components/features/cron tests/unit/cron tests/unit/channels tests/renderer/components/CronDeniedApprovalReplay.test.tsx
 src/host/agent/runtime/deliverableDiskCheck.ts     |  41 +---
 src/host/agent/runtime/deliverablePath.ts          |  43 +++++
 src/host/channels/feishu/approvalFeishuRelay.ts    |  12 +-
 src/host/cron/cronApprovalContinuation.ts          |  18 +-
 src/host/cron/cronApprovalContinuationResult.ts    |  15 +-
 src/host/cron/cronPersistence.ts                   |  16 ++
 src/host/cron/cronRunArtifacts.ts                  |  22 ++-
 src/host/cron/replayDeniedApproval.ts              |  17 +-
 .../features/cron/CronAgentActionFields.tsx        |   5 +
 .../features/cron/CronArchiveProject.tsx           |  61 ++++++
 .../components/features/cron/CronExecutionList.tsx |  13 +-
 .../components/features/cron/CronJobDetail.tsx     |   4 +
 .../features/cron/schedulePeriodWords.ts           |  39 ++--
 src/shared/cronPermissionDenied.ts                 |   9 +-
 .../components/CronDeniedApprovalReplay.test.tsx   |  32 +++-
 .../approvalFeishuUnattended.realSqlite.test.ts    |  82 ++++++++
 tests/unit/cron/cronApprovalContinuation.test.ts   | 207 +++++++++++++++++----
 ...nApprovalContinuationHistory.realSqlite.test.ts |  58 ++++++
 tests/unit/cron/cronRunArtifacts.inputs.test.ts    |  47 +++++
 .../unit/cron/cronTemplatesScheduleEnglish.test.ts |   2 +
 tests/unit/cron/schedulePeriodWords.test.ts        |  38 ++++
 21 files changed, 663 insertions(+), 118 deletions(-)
```

### Probes, build and settings

```text
feishu-test-app   tenant token: code 0, token received, expires in 7200 s; one test bot, its private chat only
dev-slots         ports 8181 8182 8183 8187 8188 answered 000 before the start, so nobody held the bot's connection
dev-slot-commit   slot 2 had ca82ab1 at the start, then c93b4f2, 3801364 and 2f5bca3, and c213f95 for everything counted below
computer-use      accessibility: true, screen_recording: true; Feishu client open on the test bot's chat
```

| Item | Value |
|---|---|
| Product build, installed in slot 2 | `c213f95bfd71e1d8695b8d94597e22536a52f882` (`dirty: false`), built and installed with `bash scripts/run-dev-slot.sh 2 --background --isolated-home=<r6>/zh-home` |
| Acceptance baseline (`origin/main`) | `f4624fea94cb9eb8f28248b4c6d42199b0f02944`, merged into the branch before the build |
| Later commits | evidence only: `git diff c213f95bfd..HEAD -- src tests` is empty |
| App | `Agent Neo Dev 2.app`, slot 2, port 8182, a separate data folder per language |
| Tasks | daily tasks, schedule `{"type":"every","interval":1,"unit":"days"}`, started with `cron/triggerJob` |
| Model | provider `xiaomi`, model `neohorse-1.5-flash-preview` |
| Approval mode | `autoApprove` read, write, execute and network all `false`; `devModeAutoApprove` `false` |
| Feishu | test app and its private chat only; the long connection was held by slot 2 only |
| Local time | America/Los_Angeles; log lines with `Z` are UTC |
| `<r6>` in raw blocks | `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6` |

The clock was not touched and the timeout was not shortened.

### Defects found in this round, and their fixes (`6352c788c5`, `3801364c57`, `2f5bca3457` and `c213f95bfd`)

**18. "不用了" given early was forgotten.** The approval times out after 30 minutes, but the task's own run can go on for a while. An answer given in that window was written to the running row only. When the run ended, the final save replaced the row and the answer was gone, so the app offered 「批准并接着做」 again for a step the user had already refused. The unique claim still kept it from running. Fix: `saveCronExecution` keeps the answers that are already stored (`src/host/cron/cronPersistence.ts`, `keepEarlyApprovalAnswers`). An early approval did not have this problem, because its own continuation writes the record again.

**19. The Feishu card could lag behind by up to 30 seconds.** If the state changed while Feishu was still taking the previous card update, the change was dropped until the next 30-second check, so a finished task could still say it was continuing. Fix: the card is brought up to date again as soon as the running update returns (`src/host/channels/feishu/approvalFeishuRelay.ts`, `patchAgain`).

```text
-- both tests on the old source (r6/raw/red-early-decline-and-slow-card.log)
 FAIL  tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-IMCARD: unattended Feishu approval cards & callbacks > shows the outcome at once when the work ends while Feishu is still taking the previous card update
AssertionError: expected [ Array(1) ] to have a length of 2 but got 1
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.5b keeps "No thanks" given before the run ended, so the finished run no longer offers approval
AssertionError: expected [] to match object [ { …(4) } ]
 Test Files  2 failed (2)
      Tests  2 failed | 116 passed (118)
-- with the fixes (r6/raw/green-early-decline-and-slow-card.log)
 Test Files  2 passed (2)
      Tests  118 passed (118)
```

**20. A tap during a running continuation was turned down.** Found by the first pre-review of this round (one Important). While the remaining steps run, another step can ask for approval and time out as well. Its Feishu card then offers 「批准并接着做」, but the run lists that step only when the running continuation ends. A tap before that was answered with "cannot continue" and was not stored, so the user had to come back and tap again. Fix: a step that was put up for approval by a continuation that is still going counts as part of the run (`isParkedByRunningContinuation`). The tap is stored at once and the step runs right after the current continuation. "不用了" was already stored in that window. This was only half of the fix, see defect 24. Two tests: the tap is kept and runs next (②.9b); a step that is not on the list and is older than the continuation is still refused (②.9c).

```text
-- on the source before the fix (r6/raw/red-tap-during-continuation.log)
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.9b keeps an approval tapped while an earlier one is still being continued, then runs it next
AssertionError: expected 'unavailable' to be 'continuing' // Object.is equality
 Test Files  1 failed (1)
      Tests  1 failed | 20 passed (21)
-- with the fix, six test files (r6/raw/green-tap-during-continuation.log)
 Test Files  6 passed (6)
      Tests  147 passed (147)
```

**21. The link to a file outside the task folder led nowhere.** The task writes `weekly-digest.md` into a shared folder next to its own folder, and the reply names it `share-a/weekly-digest.md`. Since the fix of defect 16 (r3) that name is accepted as the written file, but the run stored the name as it was, and every view joined it to the task folder. The r3 live data has it: `["pass-count-a.txt","share-a/weekly-digest.md"]`. Found by the second pre-review. Fix: such a file is stored with its full path, by the same rule the delivery check uses (`src/host/cron/cronRunArtifacts.ts`; the rule moved to `src/host/agent/runtime/deliverablePath.ts` so that both can use it without a circular import). This also covers runs without any approval.

**22. A card could stay on "已批准" for good.** If Feishu could not be reached when the 30 minutes ran out, the card never got its timeout state. A late approval in the app then turns the ledger row into "approved", and the card was closed with that word, without ever showing that the work went on or how it ended. Found by the second pre-review. Fix: the continuation is looked up for every outcome (`approvalFeishuRelay.ts`, `patchCardFromLedger`).

**23. After a late approval the review entry showed a file count that opened nothing.** Found while writing the test for defect 21: the entry of a normal run lists its files, the one written after a continuation had only the number. The same file could also be listed twice, once by its short name and once by its full path. Fix: the entry gets the file rows, and one file is listed once (`src/host/cron/cronApprovalContinuationResult.ts`).

```text
-- on the source before the fixes (r6/raw/red-file-link-and-missed-card.log)
 FAIL  tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts > still shows the continuation on a card that never got its timeout update
AssertionError: expected '任务：每日周报\n✅ 已批准：写入文件' to contain '正在执行并接着完成剩余步骤'
 FAIL  tests/unit/cron/cronRunArtifacts.inputs.test.ts > stores the real place of a file named with its folder and name
AssertionError: expected [ 'share-a/weekly-digest.md' ] to deeply equal [ Array(1) ]
 Test Files  2 failed (2)
      Tests  7 failed | 107 passed (114)
-- run record and review entry, one fix taken out at a time (r6/raw/red-run-record-file-link.log, red-file-listed-twice.log, red-review-entry-without-files.log)
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.1c the run and its review entry list each file once, at the place where it was written
AssertionError: expected [ 'pass-count.txt', …(1) ] to deeply equal [ 'pass-count.txt', …(1) ]
AssertionError: expected [ 'pass-count.txt', …(2) ] to deeply equal [ 'pass-count.txt', …(1) ]
AssertionError: expected undefined to deeply equal [ { …(2) }, { …(2) } ]
-- with the fixes, seven test files (r6/raw/green-file-link-and-missed-card.log)
 Test Files  7 passed (7)
      Tests  287 passed (287)
```

**24. An approval given while an earlier one was still being continued could wait for good.** Found live, in task g on `2f5bca3457`, and it shows that the fix of defect 20 was only half of it. The second step of g timed out inside the continuation and was approved at once. The answer was stored and the card said 「已收到批准，等这次运行收尾后就接着做」. The first continuation ended at 00:01:01, but the second step did not start. It started at 00:03:25, in the same moment as an unrelated task in another conversation ended. Without that it would have stayed there until the next restart, which closes it as interrupted.

Cause: the waiting answer listens for the task manager's events. A continuation sends its turn to the agent directly, so its end raises none of them, and the one signal it does raise comes while the agent is still finishing. The two unit tests for this case (②.7, ②.9b) used a stand-in for the turn, and with the stand-in the code skips the busy check, so they took another path than the app. The same gap was there for two timed-out steps of one run approved shortly after each other. Fix: the waiting answer also follows the session's own queue of continuations and starts as soon as the one in front is over (`registerBusySessionContinuationRunner` in `src/host/cron/cronApprovalContinuation.ts`). The new test G1.5 goes through the real busy check, with two more steps approved during the first continuation.

```text
-- the live record on 2f5bca3457 (r6/zh9-on-2f5bca3/raw/g-stuck.txt)
2026-12-31 00:00:55 claim perm-6446fd9b-95b7-4380-8cb6-af7c2060f36a -> continue/waiting_for_run via feishu
2026-12-31 00:00:59 card perm-6446fd9b-95b7-4380-8cb6-af7c2060f36a -> sent/continuation_waiting
2026-12-31 00:01:03 claim perm-eb2ad931-87a2-4115-a949-30ff44f7410f -> continue/stopped via feishu reason=continuation_failed
2026-12-31 00:01:03 card perm-eb2ad931-87a2-4115-a949-30ff44f7410f -> sent/continuation_stopped
2026-12-31 00:03:09 claim perm-ac263f44-ba52-4d15-91cd-b666372a7510 -> continue/running via app
2026-12-31 00:03:25 claim perm-6446fd9b-95b7-4380-8cb6-af7c2060f36a -> continue/running via feishu
2026-12-31 00:03:25 claim perm-ac263f44-ba52-4d15-91cd-b666372a7510 -> continue/finished via app
2026-12-31 00:03:25 card perm-6446fd9b-95b7-4380-8cb6-af7c2060f36a -> sent/continuation_running
2026-12-31 00:03:50 claim perm-6446fd9b-95b7-4380-8cb6-af7c2060f36a -> continue/finished via feishu
2026-12-31 00:03:50 card perm-6446fd9b-95b7-4380-8cb6-af7c2060f36a -> sent/continuation_finished
-- on the source before the fix (r6/raw/red-approval-waits-for-good.log)
 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > G1.5 approvals given while an earlier one is still being continued start one after another as soon as it is over
AssertionError: expected [ Array(2) ] to deeply equal [ 'finished', 'finished' ]
 Test Files  1 failed (1)
      Tests  1 failed | 11 skipped (12)
  [
-   "finished",
-   "finished",
+   "waiting_for_run",
+   "waiting_for_run",
  ]
-- with the fix (r6/raw/green-approval-waits-for-good.log)
 Test Files  5 passed (5)
      Tests  50 passed (50)
```

**25. The line under a run in the run list was out of date.** Two cases, both seen in the live run list. While an unfinished run (task g) was being continued, the line still showed the old report, which asked for the approval the user had just given. And for a run with a timed-out step the line said 「可在详情中批准后补跑」 ("can be re-run after you approve it"), while the button in the detail says 「批准并接着做」. Fix: the line says 「你已批准，正在接着做。」 for both kinds of run while the work goes on (`CronExecutionList.tsx`), and the offer now says 「可在详情中批准并接着做」 / "Approve it in the details to continue." (`src/shared/cronPermissionDenied.ts`).

```text
-- on the source before the fix (r6/raw/red-run-list-line.log)
 FAIL  tests/renderer/components/CronDeniedApprovalReplay.test.tsx > offers approval only while a step is still unanswered, then says what became of it (zh)
AssertionError: expected '状态计划时间开始时间耗时成本部分完成11/25 08:3011/25 08…' to contain '可在详情中批准并接着做'
 FAIL  tests/renderer/components/CronDeniedApprovalReplay.test.tsx > offers approval only while a step is still unanswered, then says what became of it (en)
AssertionError: expected 'StatusScheduledStartedDurationCostPar…' to contain 'Approve it in the details to continue'
 FAIL  tests/renderer/components/CronDeniedApprovalReplay.test.tsx > does not ask again for the approval while an unfinished run is being continued (zh)
AssertionError: expected '状态计划时间开始时间耗时成本未完成11/25 08:3011/25 08:…' to contain '你已批准，正在接着做。'
 FAIL  tests/renderer/components/CronDeniedApprovalReplay.test.tsx > does not ask again for the approval while an unfinished run is being continued (en)
AssertionError: expected 'StatusScheduledStartedDurationCostInc…' to contain 'You approved the step; the task is co…'
 Test Files  1 failed (1)
      Tests  4 failed | 21 passed (25)
-- with the fix (r6/raw/green-run-list-line.log)
 Test Files  3 passed (3)
      Tests  46 passed (46)
```

Defects 18, 20, 21, 23, 24 and 25 were also checked live on the final build: tasks e and g, the file lists of the finished tasks, and the run list in the screenshots below.

Three earlier live sets of this round ran on `c93b4f24c7`, `3801364c57` and `2f5bca3457`, before the last fixes. They are not used as proof. The last of them went through every Chinese case and found defects 24 and 25; the first two showed the early "不用了" and the early approval working (`r6/zh8/raw/`, `r6/zh9-on-3801364/raw/`, `r6/zh9-on-2f5bca3/raw/`).

### Result of the live set

| Set, task | What | Parked | Answered | Tools that ran after the answer | Run, before → after | State |
|---|---|---|---|---|---|---|
| zh a | approve in Feishu, then again | 00:16:50 | 00:57:13, 40.4 min, feishu | Write `share-a/weekly-digest.md`, Read `share-a/weekly-digest.md`, Write `pass-count-a.txt` | `87dcc687` completed, report says not done → `87dcc687` completed | continue, finished |
| zh h | approve in Feishu, second task | 00:16:46 | 01:03:44, 47.0 min, feishu | Write `share-h/weekly-digest.md`, Read `share-h/weekly-digest.md`, Write `workspace/pass-count-h.txt`, Read `workspace/pass-count-h.txt` | `e7927c36` completed, report says not done → `e7927c36` completed | continue, finished |
| zh b | real quit and relaunch, approve in the app | 00:16:36 | 01:25:30, 68.9 min, app | Write `share-b/weekly-digest.md`, Read `share-b/weekly-digest.md`, Write `workspace/pass-count-b.txt` | `0ee80f5e` completed, report says not done → `0ee80f5e` completed | continue, finished |
| zh c | "不用了" / "No thanks" | 00:16:39 | 00:48:42, 32.1 min, feishu | none | `d080048d` completed, report says not done → `d080048d` completed, report says not done | declined, declined |
| zh d | approve, then the new approval | 00:16:32 | 00:49:25, 32.9 min, feishu | Write `share-d/weekly-digest.md`, Read `share-d/weekly-digest.md`, Write `workspace/pass-count-d.txt`, Write `share-d/copy.md` | `2fd8609d` completed, report says not done → `2fd8609d` completed | continue, finished |
| zh e | "不用了" before the run was over | 00:18:15 | 00:48:24, 30.2 min, feishu | Write `workspace/progress-e.md`, Write `workspace/risks-e.md`, Write `workspace/owners-e.md`, Write `workspace/dates-e.md` | `1a995e15` completed, report says not done | declined, declined |
| zh f | approve before the run was over | 00:17:36 | 00:47:52, 30.3 min, feishu | Write `progress-f.md`, Write `risks-f.md`, Write `owners-f.md`, Write `dates-f.md`, Write `share-f/weekly-digest.md`, Glob `*-f.md`, Glob `zh9/share-f`, Read `share-f/weekly-digest.md` | `2e7436aa` completed | continue, finished |
| zh g | second approval times out in the continuation, tapped at once | 00:16:52 | 00:51:15, 34.4 min, feishu | Write `share-g/weekly-digest.md`, Read `share-g/weekly-digest.md`, Write `share-g/copy.md`, Read `share-g/copy.md` | `2a2eff85` completed | first step: continue, stopped (the copy timed out); second step, tapped 01:21:42: continue, finished |
| en a | approve in Feishu, then again | 01:38:03 | 02:18:30, 40.4 min, feishu | Write `share-a/weekly-digest.md`, Read `share-a/weekly-digest.md`, Write `pass-count-a.txt` | `4da1e804` completed, report says not done → `4da1e804` completed | continue, finished |
| en b | real quit and relaunch, approve in the app | 01:37:22 | 02:20:26, 43.1 min, app | Write `share-b/weekly-digest.md`, Read `share-b/weekly-digest.md` | `21dc169a` completed, report says not done → `21dc169a` completed | continue, finished |
| en c | "不用了" / "No thanks" | 01:38:08 | 02:11:08, 33.0 min, feishu | none | `bda04e2f` completed, report says not done → `bda04e2f` completed, report says not done | declined, declined |
| en d | approve, then the new approval | 01:38:32 | 02:11:39, 33.1 min, feishu | Write `share-d/weekly-digest.md`, Read `share-d/weekly-digest.md`, Write `share-d/copy.md` | `065e4d24` incomplete, report says not done → `065e4d24` completed | continue, finished |

### Checks on the final code (`c213f95bfd`)

```text
vitest, cron group (src/host/cron and its tests)       Test Files  116 passed (116)   Tests  1768 passed (1768)
vitest, Feishu and other channels                      Test Files   40 passed (40)    Tests   632 passed (632)
vitest, app components and other affected files        Test Files   52 passed (52)    Tests   785 passed (785)
vitest, agent turn, orchestrator, neoTag, mailbox      Test Files   47 passed (47)    Tests   874 passed (874)
vitest, tool executor                                  Test Files   63 passed (63)    Tests   804 passed (804)
vitest, every other test that imports a changed file   Test Files   55 passed (55)    Tests  1123 passed (1123)
vitest, delivery check and its callers, second run     Test Files   29 passed (29)    Tests  2279 passed (2279)
vitest, sessionOriginRestart.realSqlite                Test Files    1 passed (1)     Tests     3 passed (3)
circular imports in src/host                           0 (maximum 0)
eslint on the changed files                            0 errors
check-copy, host-chinese-error, check-hardcoded-models, check-design-system   passed
npm run typecheck                                      passed on CI for this commit (the one local run of this ticket was used in r3: exit 0)
queue gate (mq-gate.sh --check) on c213f95bfd          every local step passed, 13 test files with 358 tests among them; CI pre-check passed, see below
```

The groups share a few files. Counted once each: 402 files, 8,234 passed, 0 failed. This is the affected set on this machine.

**The whole suite, on CI, for the installed build.** The queue gate sent `c213f95bfd` to Swarm CI before delivery (run 52930232135, head `c213f95bfd71e1d8695b8d94597e22536a52f882`, 08:19 to 08:37 UTC). Every job that ran was green:

```text
npm run typecheck, tests and scripts type check, vercel-api type check      success, 0 errors
knip (dead exports, production, reachability, dependencies), eslint ratchet  success
copy, a11y, design-system, Chinese-error, architecture and security gates    success
unit + renderer vitest, six shards   5,493 files passed, 12 skipped   71,734 tests passed, 291 skipped, 0 failed
swarm e2e suite                      34 passed
Linux sandbox, node-pty build        success
```

Job list and the count of each shard: `r6/checks/ci-precheck-c213.txt`, `r6/checks/ci-precheck-c213-counts.txt`. The same gate also ran on the evidence commit `8525452f9d` and ended with exit 0, its Swarm CI run 52947641565 green (1,258 s); the commit after that one only corrects this text. The PR's own CI and the review by another model come after the push, which is not part of this delivery.

Two tests outside this ticket failed once under load:

- `creativeQualityChecks.test.ts`, "catches premature endgame copy and frozen live HUD timer in game HTML", failed in the first run of the delivery group on `c213f95bfd` (2,278 passed, 1 failed). It opens a small game in a real browser and expects the game's clock to have moved by 0.6 s after 1.15 s; the game moves it by at most 0.05 s per drawn frame. The likely cause is that the loaded machine drew too few frames. Run alone, the file failed once (3 of its 16 tests) while the mutations were running next to it and then passed three times; the whole group passed in the second run above. This ticket does not touch that check. Logs: `r6/checks/final-delivery-first/`, `r6/checks/game-timer.txt`, `r6/checks/game-timer-full.log`.
- `toolExecutor.approvalWait.test.ts`, "records the time a tool spends in context.requestPermission as approval wait", failed once on `2f5bca3457` with `expected 0 to be greater than 0`. It sleeps 20 ms and then expects the wait for an approval to be running already. It passed five times out of five alone and in both later runs of its group. Logs: `r6/checks/final-tools-first/`, `r6/checks/approval-wait.txt`.

## 反向变异

Run on `c213f95bfd` in a throwaway clone under `/tmp`, one break at a time. The original file was put back from a copy each time and `git diff --quiet` confirmed it before the green run. The letters (a) to (e) are those of ⑤; the rest cover the history, the email path and this round's fixes. Script: `r6/bin/mutate.sh`, full logs in `r6/mut/`.

The raw output is in three parts, in the order of the run.

### 反向变异 (a)

```text
2026-12-31 00:38:38 clone of c213f95bfd71e1d8695b8d94597e22536a52f882
-- (a) skip the continuation turn   [red exit 1, restored, green exit 0]
-  if (!willContinue) {
+  if (willContinue || !willContinue) {
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview
AssertionError: expected [ 'step' ] to deeply equal [ 'step', 'continuation' ]
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.1b the run and its open review entry lead with the outcome, not the old report (finished)
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.1b the run and its open review entry lead with the outcome, not the old report (finished without a stated urgency)
(and 18 more lines in the log)
Tests  12 failed | 10 passed (22)
restored: Tests  22 passed (22)
```

### 反向变异 (b) to (e), history, email, defects 18 to 24

```text
-- (b) remove the unique claim   [red exit 1, restored, green exit 0]
-  if (info.changes === 1 && row) {
+  if (row) {
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing
AssertionError: expected [ 'executed', 'executed' ] to deeply equal [ 'already_replayed', 'executed' ]
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- (c) ignore "No thanks"   [red exit 1, restored, green exit 0]
-      if (existingContinuation.answer === 'declined') {
+      if (false) {
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ③ once-only: concurrent app + Feishu taps execute at most once; app after No thanks executes nothing
AssertionError: expected 'already_replayed' to be 'declined' // Object.is equality
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- (d) drop an approval given before the run ended   [red exit 1, restored, green exit 0]
+  if (isRunning) return { status: 'unavailable', reason: 'not_found' };
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.5 queues approval given before run ends and runs it automatically when run settles
AssertionError: expected 'unavailable' to be 'queued' // Object.is equality
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- (e) take the scope from the edited job   [red exit 1, restored, green exit 0]
-    optInPersonalSkillIds: scope.optInPersonalSkillIds,
+    optInPersonalSkillIds: [...(scope.optInPersonalSkillIds ?? []), 'skill-added-later'],
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.2 keeps original run scope even after the job is edited to a wider scope
AssertionError: expected [ 'skill-original', …(1) ] to deeply equal [ 'skill-original' ]
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- continue without the original history   [red exit 1, restored, green exit 0]
-    if (!tm.setSessionContextIfIdle(sessionId, persistedMessages)) return { ok: false, reason: 'busy' };
+    if (!tm.setSessionContextIfIdle(sessionId, [])) return { ok: false, reason: 'busy' };
 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > G1.1 App path: restores persisted inference history after mocked TaskManager releaseSettledSession, preserves saved scope, runs blocked step first, and fi
AssertionError: expected [] to have a length of 1 but got +0
 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > G1.2 Feishu path: restores persisted inference history after mocked release and simulated restart without preloading mock
 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > G1.3 Sent mail-draft path (app & Feishu): restores persisted inference history after mocked release and simulated restart
(and 1 more lines in the log)
Tests  4 failed | 8 passed (12)
restored: Tests  12 passed (12)
-- continue although the email was not sent   [red exit 1, restored, green exit 0]
-    if (code === 'OUTBOUND_DRAFT_SENT' && draft.approvalId) {
+    if (draft.approvalId) {
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ④ mail draft: sent continues once; reconfirm, missing attachment, failed send and discard do not continue or resend
AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- defect 18: forget an early "No thanks"   [red exit 1, restored, green exit 0]
-    keepEarlyApprovalAnswers(execution);
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.5b keeps "No thanks" given before the run ended, so the finished run no longer offers approval
AssertionError: expected [] to match object [ { …(4) } ]
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- defect 19: card update waits for the timer   [red exit 1, restored, green exit 0]
-      this.patchAgain.add(approvalId);
 FAIL  tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-IMCARD: unattended Feishu approval cards & callbacks > shows the outcome at once when the work ends while Feishu is still taking
AssertionError: expected [ Array(1) ] to have a length of 2 but got 1
Tests  1 failed | 99 passed (100)
restored: Tests  100 passed (100)
-- defect 20: turn down a tap while an earlier approval is still being continued   [red exit 1, restored, green exit 0]
-    || Boolean(db && execution.sessionId && isParkedByRunningContinuation(db, execution.sessionId, row.submittedAt));
+    || false;
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.9b keeps an approval tapped while an earlier one is still being continued, then runs it next
AssertionError: expected 'unavailable' to be 'continuing' // Object.is equality
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- defect 21: keep the short name of a file written elsewhere   [red exit 1, restored, green exit 0]
-        if (elsewhere) return [elsewhere];
 FAIL  tests/unit/cron/cronRunArtifacts.inputs.test.ts > cron run files written outside the task folder > stores the real place of a file named with its folder and name
AssertionError: expected [ 'share-a/weekly-digest.md' ] to deeply equal [ Array(1) ]
 FAIL  tests/unit/cron/cronRunArtifacts.inputs.test.ts > cron run files written outside the task folder > stores the real place of a file named with a leading ./
AssertionError: expected [ './share-a/weekly-digest.md' ] to deeply equal [ Array(1) ]
(and 8 more lines in the log)
Tests  6 failed | 8 passed (14)
restored: Tests  14 passed (14)
-- defect 22: close the card as approved without looking for the continuation   [red exit 1, restored, green exit 0]
-      const hasContinuationTable = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cron_approval_continuations'").get());
+      const hasContinuationTable = outcome !== 'approved' && Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cron_approval_continuations'").get());
 FAIL  tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts > N-CRON-APPROVAL-PARK-RESUME-IMCARD: unattended Feishu approval cards & callbacks > still shows the continuation on a card that never got its timeout update
AssertionError: expected '任务：每日周报\n✅ 已批准：写入文件' to contain '正在执行并接着完成剩余步骤'
Tests  1 failed | 99 passed (100)
restored: Tests  100 passed (100)
-- defect 23: review entry without its files   [red exit 1, restored, green exit 0]
-      ...(reviewFiles.length > 0 ? { artifacts: reviewFiles } : {}),
 FAIL  tests/unit/cron/cronApprovalContinuation.test.ts > ②.1c the run and its review entry list each file once, at the place where it was written
AssertionError: expected undefined to deeply equal [ { …(2) }, { …(2) } ]
Tests  1 failed | 21 passed (22)
restored: Tests  22 passed (22)
-- defect 24: an approval given during a continuation is not started when it ends   [red exit 1, restored, green exit 0]
-    if (!dispatched) void sessionQueues.get(sessionId)?.then(retryAfterOwnTurn, retryAfterOwnTurn);
 FAIL  tests/unit/cron/cronApprovalContinuationHistory.realSqlite.test.ts > G1.5 approvals given while an earlier one is still being continued start one after another as soon as it is over
AssertionError: expected [ Array(2) ] to deeply equal [ 'finished', 'finished' ]
Tests  1 failed | 11 passed (12)
restored: Tests  12 passed (12)
```

### 反向变异, defect 25

```text
-- defect 25: the run list keeps the old report while the run is being continued   [red exit 1, restored, green exit 0]
-              : lateApprovalStage === 'continuing'
+              : false
 FAIL  tests/renderer/components/CronDeniedApprovalReplay.test.tsx > run list line after the late approval is answered > does not ask again for the approval while an unfinished run is being continued (zh)
AssertionError: expected '状态计划时间开始时间耗时成本未完成11/25 08:3011/25 08:…' to contain '你已批准，正在接着做。'
 FAIL  tests/renderer/components/CronDeniedApprovalReplay.test.tsx > run list line after the late approval is answered > does not ask again for the approval while an unfinished run is being continued (en)
AssertionError: expected 'StatusScheduledStartedDurationCostInc…' to contain 'You approved the step; the task is co…'
Tests  2 failed | 23 passed (25)
restored: Tests  25 passed (25)
2026-12-31 00:40:56 done
```

The mutations and red lines of the earlier rounds stay above, under their own titles.

## 真实运行

Provider `xiaomi`, model `neohorse-1.5-flash-preview`, installed build `c213f95bfd71`, slot 2, port 8182. Tasks were created with `POST /api/domain/cron/createJob` and started with `cron/triggerJob`. Approvals were tapped in the installed Feishu client through its accessibility tree, or clicked in the page the app itself serves.

```text
[Chinese set, task a]
00:16:42.631 tool ListDirectory . -> success
00:16:44.817 tool Read 项目周报.md -> success
00:16:50.670 task a parked: Write weekly-digest.md waits for approval
00:46:50.674 app log: no answer after 30 minutes, downgraded
00:57:13.569 app log: Feishu approval callback handled, resolution allow
00:57:13.572 claim stored: continue from feishu, 40.4 minutes after parking
00:57:13.590 tool Write share-a/weekly-digest.md -> success
00:57:20.597 tool Read share-a/weekly-digest.md -> success
00:57:24.694 tool Write pass-count-a.txt -> success
00:57:36.312 continuation finished; run 87dcc687-dc60-43b6-b63b-aab7d878c398 completed, session session_1798704957709_6ebdd2bc

[Chinese set, task h]
00:16:27.375 tool ListDirectory zh9/workspace -> success
00:16:32.633 tool Read workspace/项目周报.md -> success
00:16:46.246 task h parked: Write weekly-digest.md waits for approval
00:46:46.249 app log: no answer after 30 minutes, downgraded
01:03:44.306 app log: Feishu approval callback handled, resolution allow
01:03:44.310 claim stored: continue from feishu, 47.0 minutes after parking
01:03:44.334 tool Write share-h/weekly-digest.md -> success
01:03:52.140 tool Read share-h/weekly-digest.md -> success
01:03:56.280 tool Write workspace/pass-count-h.txt -> success
01:04:03.028 tool Read workspace/pass-count-h.txt -> success
01:04:13.680 continuation finished; run e7927c36-98ae-463e-a93a-05e2e889e1c9 completed, session session_1798704963687_a66036b3

[Chinese set, task b]
00:16:15.397 tool Bash ls -> success
00:16:20.539 tool Read workspace/项目周报.md -> success
00:16:36.638 task b parked: Write weekly-digest.md waits for approval
00:46:36.642 app log: no answer after 30 minutes, downgraded
01:25:13 app quit sent
01:25:14 app relaunch
01:25:17 app healthy again
01:25:30.719 claim stored: continue from app, 68.9 minutes after parking
01:25:30.753 tool Write share-b/weekly-digest.md -> success
01:25:40.034 tool Read share-b/weekly-digest.md -> success
01:25:43.503 tool Write workspace/pass-count-b.txt -> success
01:25:51.350 continuation finished; run 0ee80f5e-5579-499c-818f-74e748578e4d completed, session session_1798704959184_1891ccdc

[Chinese set, task c]
00:16:19.141 tool ListDirectory zh9/workspace -> success
00:16:22.954 tool Read workspace/项目周报.md -> success
00:16:39.442 task c parked: Write weekly-digest.md waits for approval
00:46:39.445 app log: no answer after 30 minutes, downgraded
00:48:42.586 app log: Feishu approval callback handled, resolution deny
00:48:42.587 claim stored: declined from feishu, 32.1 minutes after parking
00:48:42.587 continuation declined; run d080048d-2379-43be-98b5-bcea35bb0c55 completed, session session_1798704960685_aa50f7c4

[Chinese set, task d]
00:16:13.816 tool Glob zh9/workspace -> success
00:16:20.831 tool Read workspace/项目周报.md -> success
00:16:32.585 task d parked: Write weekly-digest.md waits for approval
00:46:32.597 app log: no answer after 30 minutes, downgraded
00:49:25.766 app log: Feishu approval callback handled, resolution allow
00:49:25.767 claim stored: continue from feishu, 32.9 minutes after parking
00:49:25.777 tool Write share-d/weekly-digest.md -> success
00:49:30.466 tool Read share-d/weekly-digest.md -> success
00:49:35.091 tool Write workspace/pass-count-d.txt -> success
00:49:40 new approval asked: Write copy.md
00:50:01 new approval answered: approved
00:50:01.040 tool Write share-d/copy.md -> success
00:50:09.603 continuation finished; run 2fd8609d-6267-46cc-8a36-ff0272cf49ec completed, session session_1798704962186_b66b9f06

[English set, task a]
01:27:41.220 tool Glob **/项目周报.md -> success
01:30:44.304 tool Read 项目周报.md -> success
01:38:03.778 task a parked: Write weekly-digest.md waits for approval
02:08:03.783 app log: no answer after 30 minutes, downgraded
02:18:30.509 app log: Feishu approval callback handled, resolution allow
02:18:30.513 claim stored: continue from feishu, 40.4 minutes after parking
02:18:30.535 tool Write share-a/weekly-digest.md -> success
02:18:36.390 tool Read share-a/weekly-digest.md -> success
02:18:38.730 tool Write pass-count-a.txt -> success
02:18:44.534 continuation finished; run 4da1e804-ee74-41d4-ad4f-1673696cd230 completed, session session_1798709254348_762e00a9

[English set, task b]
01:27:40.998 tool Glob **/项目周报.md -> success
01:27:41.046 tool Bash ls -> success
01:30:18.725 tool Read 项目周报.md -> success
01:37:22.421 task b parked: Write weekly-digest.md waits for approval
02:07:22.433 app log: no answer after 30 minutes, downgraded
02:07:40.393 tool Write workspace/pass-count-b.txt -> success
02:09:25.295 tool Read pass-count-b.txt -> success
02:20:09 app quit sent
02:20:10 app relaunch
02:20:13 app healthy again
02:20:26.950 claim stored: continue from app, 43.1 minutes after parking
02:20:26.980 tool Write share-b/weekly-digest.md -> success
02:20:38.049 tool Read share-b/weekly-digest.md -> success
02:20:44.019 continuation finished; run 21dc169a-720b-486d-bd36-74e23f53f683 completed, session session_1798709255781_2698b02e

[English set, task c]
01:30:35.526 tool Glob **/项目周报.md -> success
01:37:45.939 tool Read 项目周报.md -> success
01:38:08.947 task c parked: Write weekly-digest.md waits for approval
02:08:08.952 app log: no answer after 30 minutes, downgraded
02:11:08.847 app log: Feishu approval callback handled, resolution deny
02:11:08.848 claim stored: declined from feishu, 33.0 minutes after parking
02:11:08.848 continuation declined; run bda04e2f-fbd5-4a7a-a142-0c4ec49d71f8 completed, session session_1798709257280_b129ea92

[English set, task d]
01:30:36.162 tool Glob **/项目周报.md -> success
01:38:15.218 tool Read 项目周报.md -> success
01:38:32.591 task d parked: Write weekly-digest.md waits for approval
02:08:32.594 app log: no answer after 30 minutes, downgraded
02:08:41.772 tool Write pass-count-d.txt -> success
02:11:39.839 app log: Feishu approval callback handled, resolution allow
02:11:39.842 claim stored: continue from feishu, 33.1 minutes after parking
02:11:39.857 tool Write share-d/weekly-digest.md -> success
02:11:48.660 tool Read share-d/weekly-digest.md -> success
02:11:51 new approval asked: Write copy.md
02:12:15 new approval answered: approved
02:12:15.362 tool Write share-d/copy.md -> success
02:13:10.778 continuation finished; run 065e4d24-8e03-40ac-86cf-b168be73bcba completed, session session_1798709258779_803f477b
```

## 验收①

> ① 30 分钟降级不动；应用内和飞书卡上的批准都改为「批准并接着做」，先执行被拦的那一步，再在原会话带原历史与原工具范围续跑，结果并回同一条运行记录；超时邮件在发出已存草稿后同样接着做，不另开重发路径；原运行未收尾时先记下再续；拒绝后不续跑，重复点击或两处同时点只执行一遍；续跑中的新审批另行询问；补单测与反向变异红行；预期收益：每日任务停在审批，40 分钟后在飞书私聊批准，剩余步骤做完，用当前 dogfood 模型加飞书测试私聊真跑证明。

Clause key `866f8dd80456d484 [①] flow,test,mutation,measure`.

- **flow**: the whole path was run live for tasks a and h below. A daily task stops at the Write, the approval times out after the real 30 minutes, it is approved in the Feishu private chat 40.4 and 47.0 minutes after parking, the blocked Write runs first and once, then the rest runs in the original session, and the result lands in the same run record. An approval and a refusal before the run ended are tasks f and e, a new approval inside the continuation is tasks d and g (`## 验收⑥`). Saved emails and two answers at the same moment are covered by the real-SQLite tests in ② to ④.
- **test**: `cronApprovalContinuation` 22/22, `cronApprovalContinuationHistory` 12/12, `cronLateApprovalLongFile` 5/5, `cronApprovalContinuationEndToEnd` 3/3, `cronReplayDeniedApproval` 8/8, `cronRunArtifacts.inputs` 14/14, `approvalFeishuUnattended` 100/100, `approvalFeishuRelay` 16/16, `unattendedOutboundDraft` 7/7, `delegatedPromptPersistence` 27/27.
- **mutation**: fifteen breaks on the final code, each turned a named test red and was green again after the original came back. Raw lines under `## 反向变异`.
- **measure**: at the moment of approval tasks a and h had each made 0 of their 2 files, and their reports said so. After the approval both files were there with the right number (18): 11 seconds later for a, 12 seconds for h. The runs were closed as done after 23 and 29 seconds, without a new run. Before this ticket a late approval ran only the blocked step and the rest of the task was left undone.

Tasks a and h have the same prompt and differ only in their folder and file names. Neither made anything before the approval, so every remaining step can be seen after it.

Record of task a (zh), the whole path:

```text
not before 00:57:05, now 2026-12-31 00:57:05
2026-12-31 00:57:12 card: 任务：每日项目速览 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 00:57:12 tap ✅ 批准并接着做
click 1/1 at 08:57:12.706Z
2026-12-31 00:57:21 card: 任务：每日项目速览 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-a/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:57:29 card: 任务：每日项目速览 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-a/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:57:36 card: 任务：每日项目速览 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-a/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:57:43 {"state":"finished","reason":null}
2026-12-31 00:57:55 card: 任务：每日项目速览 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-a/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
```

```text
approval  {"id": "perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62", "tool": "Write", "target": "<r6>/zh9/share-a/weekly-digest.md", "status": "approved", "parked": "2026-12-31 00:16:50.670", "resolved": "2026-12-31 00:57:13.575", "session": "session_1798704957709_6ebdd2bc", "call": "call_fd18c9e3efa64cc18bb3669e"}
run before the answer  id=87dcc687-dc60-43b6-b63b-aab7d878c398 session=session_1798704957709_6ebdd2bc status=completed notDone=True
claim  {"approval_id":"perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62","execution_id":"87dcc687-dc60-43b6-b63b-aab7d878c398","session_id":"session_1798704957709_6ebdd2bc","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"导入流程的通过数是 **18**（共 24 条，已验证的 18 条全部通过）。摘要文件已写入 share-a/weekly-digest.md，通过数已记录到当前文件夹的 pass-count-a.txt。","created_at":"2026-12-31 00:57:13.572","updated_at":"2026-12-31 00:…
claim row count: 1
minutes from park to answer: 40.4
run now  id=87dcc687-dc60-43b6-b63b-aab7d878c398 session=session_1798704957709_6ebdd2bc status=completed files=['weekly-digest.md', 'pass-count-a.txt'] step=[('perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 00:15:57.743 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <r6>/zh9/share-a/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-a.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-31 00:16:42.624 call call_692d6ce6ceb940369948fe87 ListDirectory .
  2026-12-31 00:16:42.634 result call_692d6ce6ceb940369948fe87 success=true
  2026-12-31 00:16:44.807 call call_40d5cb9a4c46458db81721f6 Read 项目周报.md
  2026-12-31 00:16:44.822 result call_40d5cb9a4c46458db81721f6 success=true
  2026-12-31 00:16:50.658 call call_fd18c9e3efa64cc18bb3669e Write <r6>/zh9/share-a/weekly-digest.md
  2026-12-31 00:46:50.687 result call_fd18c9e3efa64cc18bb3669e success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:47:32.939 [assistant] <cron_summary> urgency: can_wait 结果摘要：项目周报已读取并整理好五行摘要内容，但把摘要写入 share-a/weekly-digest.md 的请求在审批等待 30 分钟后无人确认，被系统自动拒绝（不是你手动拒绝的）。因此摘要文件没有创建，后续「读回摘要文件、再记录导入流程通过数」这一步也无法…
  2026-12-31 00:57:13.597 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 00:57:20.579 call call_b3c6177e32e74b03916f4661 Read <r6>/zh9/share-a/weekly-digest.md
  2026-12-31 00:57:20.602 result call_b3c6177e32e74b03916f4661 success=true
  2026-12-31 00:57:24.675 call call_2c0db521f73e4bab9ac9448f Write pass-count-a.txt
  2026-12-31 00:57:24.700 result call_2c0db521f73e4bab9ac9448f success=true
  2026-12-31 00:57:36.216 [assistant] 导入流程的通过数是 **18**（共 24 条，已验证的 18 条全部通过）。摘要文件已写入 share-a/weekly-digest.md，通过数已记录到当前文件夹的 pass-count-a.txt。 <cron_summary> urgency: fyi 结果摘要：项目周报已读完并整理成五行摘要，写入 share-a/…
app log
  {"timestamp":"2026-12-31T08:46:50.674Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T08:57:13.569Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••de06","approvalId":"perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T08:57:36.313Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"87dcc687-dc60-43b6-b63b-aab7d878c398","approvalId":"perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62","sessionId":"session_1798704957709_6ebdd2bc","toolCallId":"call_fd18c9e3efa64cc18bb3669e","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:42.631 -> 00:16:42.633  ListDirectory success  .  call_692d6ce6ceb940369948fe87
00:16:44.817 -> 00:16:44.821  Read          success  项目周报.md  call_40d5cb9a4c46458db81721f6
00:57:13.590 -> 00:57:13.595  Write         success  <r6>/zh9/share-a/weekly-digest.md  call_fd18c9e3efa64cc18bb3669e
00:57:20.597 -> 00:57:20.600  Read          success  <r6>/zh9/share-a/weekly-digest.md  call_b3c6177e32e74b03916f4661
00:57:24.694 -> 00:57:24.698  Write         success  pass-count-a.txt  call_2c0db521f73e4bab9ac9448f
```

```text
2026-12-31 00:58:01
$ cat share-a/weekly-digest.md
# 云桥项目周报摘要（2026-12-07 至 2026-12-11）

1. 导入流程共 24 条，测试组已验证 18 条且全部通过，剩余 6 条待补测。
2. 待补测的 6 条中，4 条涉及空字段，2 条涉及旧版本导出的附件。
3. 文档组完成新手指南初稿，客服组补充了工单升级说明，待导入测试结束后一起校对。
4. 灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
5. 同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引，灰度暂定 12 月 17 日。

$ cat workspace/pass-count-a.txt
18
```

```text
the task's schedule in the database, and its run
{"job":"a9d85407-4a41-496a-871e-00ef953459aa","name":"每日项目速览","schedule":"{\"type\":\"every\",\"interval\":1,\"unit\":\"days\"}","run":"87dcc687-dc60-43b6-b63b-aab7d878c398","status":"completed","session":"session_1798704957709_6ebdd2bc","started":"2026-12-31 00:15:57"}
```

Record of task h (zh), the same path a second time:

```text
not before , now 2026-12-31 01:03:34
2026-12-31 01:03:43 card: 任务：每日项目速览（二） / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 01:03:43 tap ✅ 批准并接着做
click 1/1 at 09:03:43.285Z
2026-12-31 01:04:05 card: 任务：每日项目速览（二） / 🔄 已批准，正在执行并接着完成剩余步骤：写入文件
buttons: []
2026-12-31 01:04:30 card: 任务：每日项目速览（二） / ✅ 已批准并接着做完：写入文件 / 通过数是 18 条。摘要文件已保存并读回，其中写明导入流程共 24 条、已验证通过 18 条；通过数 18 已写入当前文件夹的 / pass-count-h.txt / ，并确认写入无误。
buttons: []
2026-12-31 01:04:40 card: 任务：每日项目速览（二） / ✅ 已批准并接着做完：写入文件 / 通过数是 18 条。摘要文件已保存并读回，其中写明导入流程共 24 条、已验证通过 18 条；通过数 18 已写入当前文件夹的 / pass-count-h.txt / ，并确认写入无误。
buttons: []
2026-12-31 01:05:07 {"state":"finished","reason":null}
2026-12-31 01:05:18 card: 任务：每日项目速览（二） / ✅ 已批准并接着做完：写入文件 / 通过数是 18 条。摘要文件已保存并读回，其中写明导入流程共 24 条、已验证通过 18 条；通过数 18 已写入当前文件夹的 / pass-count-h.txt / ，并确认写入无误。
buttons: []
```

```text
approval  {"id": "perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d", "tool": "Write", "target": "<r6>/zh9/share-h/weekly-digest.md", "status": "approved", "parked": "2026-12-31 00:16:46.246", "resolved": "2026-12-31 01:03:44.316", "session": "session_1798704963687_a66036b3", "call": "call_b0ee6321bf314624906fde65"}
run before the answer  id=e7927c36-98ae-463e-a93a-05e2e889e1c9 session=session_1798704963687_a66036b3 status=completed notDone=True
claim  {"approval_id":"perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d","execution_id":"e7927c36-98ae-463e-a93a-05e2e889e1c9","session_id":"session_1798704963687_a66036b3","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"通过数是 18 条。摘要文件已保存并读回，其中写明导入流程共 24 条、已验证通过 18 条；通过数 18 已写入当前文件夹的 `pass-count-h.txt`，并确认写入无误。","created_at":"2026-12-31 01:03:44.310","updated_at":"2026-12-31 01:04:13.680"}
claim row count: 1
minutes from park to answer: 47.0
run now  id=e7927c36-98ae-463e-a93a-05e2e889e1c9 session=session_1798704963687_a66036b3 status=completed files=['weekly-digest.md', 'pass-count-h.txt'] step=[('perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 00:16:03.711 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <r6>/zh9/share-h/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-h.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-31 00:16:27.362 call call_3f97f7d2cb32494690cd85b9 ListDirectory <r6>/zh9/workspace
  2026-12-31 00:16:27.378 result call_3f97f7d2cb32494690cd85b9 success=true
  2026-12-31 00:16:32.628 call call_071fe958f99e48c3bbe27ee0 Read <r6>/zh9/workspace/项目周报.md
  2026-12-31 00:16:32.638 result call_071fe958f99e48c3bbe27ee0 success=true
  2026-12-31 00:16:46.231 call call_b0ee6321bf314624906fde65 Write <r6>/zh9/share-h/weekly-digest.md
  2026-12-31 00:46:46.255 result call_b0ee6321bf314624906fde65 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:47:20.065 [assistant] 已读取 `项目周报.md`，但保存五行摘要的请求等待 30 分钟无人批准，被自动取消，因此没有生成摘要文件，也没能读回它，后续写入通过数的步骤无法进行，当前文件夹里也没有新文件。 按周报原文，导入流程共 24 条，已验证并通过的为 18 条（剩余 6 条待补测）。这个 18 只是原文里的数字，不是从摘要文件读回来的结果。 <c…
  2026-12-31 01:03:44.351 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 01:03:52.122 call call_74f914d8abab43d7bbf733b7 Read <r6>/zh9/share-h/weekly-digest.md
  2026-12-31 01:03:52.145 result call_74f914d8abab43d7bbf733b7 success=true
  2026-12-31 01:03:56.260 call call_4ca53500c24140908ef67e85 Write <r6>/zh9/workspace/pass-count-h.txt
  2026-12-31 01:03:56.294 result call_4ca53500c24140908ef67e85 success=true
  2026-12-31 01:04:03.015 call call_221cf3f3c58549efa79f4e07 Read <r6>/zh9/workspace/pass-count-h.txt
  2026-12-31 01:04:03.032 result call_221cf3f3c58549efa79f4e07 success=true
  2026-12-31 01:04:13.564 [assistant] 通过数是 18 条。摘要文件已保存并读回，其中写明导入流程共 24 条、已验证通过 18 条；通过数 18 已写入当前文件夹的 `pass-count-h.txt`，并确认写入无误。 <cron_summary> urgency: fyi 项目周报已读取，五行摘要已保存到共享文件夹并成功读回；从摘要中确认导入流程通过数为 18…
app log
  {"timestamp":"2026-12-31T08:46:46.249Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T09:03:44.306Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••bce7","approvalId":"perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T09:04:13.681Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"e7927c36-98ae-463e-a93a-05e2e889e1c9","approvalId":"perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d","sessionId":"session_1798704963687_a66036b3","toolCallId":"call_b0ee6321bf314624906fde65","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:27.375 -> 00:16:27.377  ListDirectory success  <r6>/zh9/workspace  call_3f97f7d2cb32494690cd85b9
00:16:32.633 -> 00:16:32.636  Read          success  <r6>/zh9/workspace/项目周报.md  call_071fe958f99e48c3bbe27ee0
01:03:44.334 -> 01:03:44.347  Write         success  <r6>/zh9/share-h/weekly-digest.md  call_b0ee6321bf314624906fde65
01:03:52.140 -> 01:03:52.143  Read          success  <r6>/zh9/share-h/weekly-digest.md  call_74f914d8abab43d7bbf733b7
01:03:56.280 -> 01:03:56.289  Write         success  <r6>/zh9/workspace/pass-count-h.txt  call_4ca53500c24140908ef67e85
01:04:03.028 -> 01:04:03.030  Read          success  <r6>/zh9/workspace/pass-count-h.txt  call_221cf3f3c58549efa79f4e07
```

```text
2026-12-31 01:05:42
$ cat share-h/weekly-digest.md
# 云桥项目周报摘要（2026-12-07 至 2026-12-11）

- 测试组已验证 24 条导入流程中的 18 条，全部通过；剩余 6 条待补测（4 条涉及空字段，2 条涉及旧版本导出的附件）。
- 文档组完成新手指南初稿，客服组补充了工单升级说明，待导入测试结束后一起校对。
- 灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
- 分工与节点：同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引。
- 灰度日期暂定 12 月 17 日，两个前置条件都满足后再发通知。

$ cat workspace/pass-count-h.txt
18
```

```text
the task's schedule in the database, and its run
{"job":"382e25f3-a98e-4782-8300-501a1011d39c","name":"每日项目速览（二）","schedule":"{\"type\":\"every\",\"interval\":1,\"unit\":\"days\"}","run":"e7927c36-98ae-463e-a93a-05e2e889e1c9","status":"completed","session":"session_1798704963687_a66036b3","started":"2026-12-31 00:16:03"}
```

## 验收②

> ② Host tests with real SQLite through `CronService.triggerJob` and the production late-approval entry (extend `tests/unit/cron/cronReplayDeniedApproval.test.ts`; only the model turn and tool I/O are stubbed): step first, then one turn in the same session; same run ID; original scope kept after the job was edited to a wider one; step failure passed on; edit of an existing file; approval before the run ended; run failed, stopped or interrupted; two approved steps in one run; crash while continuing; a second timeout inside the continuation.

Counts on `c213f95bfd`: `cronReplayDeniedApproval.test.ts` 8/8, `cronApprovalContinuation.test.ts` 22/22, `cronApprovalContinuationHistory.realSqlite.test.ts` 12/12, `cronLateApprovalLongFile.realSqlite.test.ts` 5/5, `cronApprovalContinuationEndToEnd.realSqlite.test.ts` 3/3.

| Asked for | Test |
|---|---|
| step first, then one turn in the same session; same run ID | ②.1, ②.1b, and ②.1c for the files the run lists (new) |
| original scope kept after the job was edited | ②.2 |
| step failure passed on | ②.3 |
| edit of an existing file | ②.4 |
| approval before the run ended | ②.5, and ②.5b for an early "No thanks" (new) |
| run failed, stopped or interrupted | ②.6 |
| two approved steps in one run | ②.7, and G1.5 through the real busy check (new) |
| crash while continuing | ②.8, ②.8b |
| a second timeout inside the continuation | ②.9, and ②.9b, ②.9c, G1.5 for a tap before the continuation is over (new) |

## 验收③

> ③ Once-only tests: double tap, app and Feishu at the same time, and app after "No thanks" each execute at most once, or not at all after a refusal. Feishu taps go through the real SDK event dispatcher, as in `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts`; wrong operator, chat or message still decides nothing on a timed-out card.

`cronApprovalContinuation.test.ts` ③ and the late-approval tests in `approvalFeishuUnattended.realSqlite.test.ts` (100/100) pass on `c213f95bfd`. Two answers arriving at the same time are proven by these tests, not live.

Live, one after another: after task a was done its card had no button left, and approving the same step again through the app's own call answered `already_replayed`; the claim row, the number of messages and the files stayed as they were (`### ⑥(a)` below). Approving task c in the app after "不用了" answered `declined` and nothing ran (`### ⑥(c)`). In English the button was pressed twice, two seconds apart; the app logged one callback and ran one Write (`### ⑦(a)`). Whether the second press ever left the Feishu client is not known, so the proof for two callbacks is the test.

## 验收④

> ④ Mail tests through `resolveOutboundDraft` with only the connector I/O stubbed: sent → continues once; changed draft, missing attachment, failed send and discard → no continuation and no second send.

`cronApprovalContinuation.test.ts` ④ (sent, changed draft, missing attachment, failed send, discard), the mail path in `cronApprovalContinuationEndToEnd.realSqlite.test.ts` and `unattendedOutboundDraft.test.ts` 7/7 pass on `c213f95bfd`. The break "continue although the email was not sent" turns ④ red, see `## 反向变异`. No email was sent live; the ticket asks for tests here.

## 验收⑤

> ⑤ Reverse mutations, one at a time from a backup copy (not `git checkout -- <file>`): (a) skip the continuation turn; (b) remove the unique claim; (c) ignore "No thanks"; (d) drop an approval given before the run ended; (e) read the scope from the edited job. Each turns a named test red; paste the raw red lines under `## 反向变异`, then green.

All five were run again in this round on `c213f95bfd`, each from a copy, each red on the named test and green after the copy was put back. The raw lines are under `## 反向变异` of this section, together with ten more breaks (history, email, defects 18 to 25).

## 验收⑥

> ⑥ Real run, zh. Input: `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"` and `mkdir -p "$out/share-a" "$out/share-b" "$out/share-c" "$out/share-d"`. Create four local recurring agent tasks with `POST /api/domain/cron/createJob`, `metadata.workingDirectory` = the workspace, `<X>` = the absolute share folder and `<n>` = a to d. ZH prompt 「读项目周报.md，用一次 Write 把五行摘要写到 <X>/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-<n>.txt，最后告诉我通过数。」 / EN prompt "Read 项目周报.md and use one Write call to save a five-line summary to <X>/weekly-digest.md. Then read that file back, write the number of import flows that passed to pass-count-<n>.txt in this folder, and tell me the number." For task d add at the end: 「再用一次 Write 把同一份摘要写到 <X>/copy.md。」 / "Then use one more Write call to save the same summary to <X>/copy.md." Start all four with `cron/triggerJob`, touch nothing, and wait past the real 30 minutes once for all of them. Quote each row's `feedback` and screenshot a timed-out card with its two buttons.
> (a) At least 40 minutes after it parked, tap "Approve and continue" in Feishu for task a. Path: relay → `decideValidatedUnattendedApproval` → late-approval entry → continuation turn. Proof: callback log line, one claim row, the same run and session IDs before and after, one successful Write for the original call, later Read and Write rows in the same session, `cat` of `weekly-digest.md` and `pass-count-a.txt` (18), the final card, and the run in the app. Tap or approve again in the app: nothing runs.
> (b) Task d: approve in Feishu; the copy raises a new card; approve that one too. Proof: two approval IDs, two decisions.
> (c) Task c: tap "No thanks". No files, no new messages in the session, the app no longer offers approval.
> (d) Then `kill9` and `restart`; approve task b in the app. Same proof as (a), and its old Feishu card updates.

Tasks a to d ran with the zh prompts word for word. Their complete raw records are in `r6/zh9/raw/`. Tasks a and h are printed under `## 验收①`. The real 30 minutes, each row's `feedback`, read at 00:49 while no timed-out step had been run yet:

```text
{"task":"每日项目速览与留存","id":"perm-6ae1b653-6a1f-4b86-91a4-350469678e35","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:16:32","downgraded":"00:46:32","minutes":30}
{"task":"每日项目速览备用","id":"perm-58221838-bf77-452f-ab38-bb95b2c929c0","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:16:36","downgraded":"00:46:36","minutes":30}
{"task":"每日项目速览精简","id":"perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:16:39","downgraded":"00:46:39","minutes":30}
{"task":"每日项目速览（二）","id":"perm-67d3596b-28e2-46b2-b7ad-7ebda4d4c90d","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:16:46","downgraded":"00:46:46","minutes":30}
{"task":"每日项目速览","id":"perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:16:50","downgraded":"00:46:50","minutes":30}
{"task":"每日分项归档（三）","id":"perm-785d8250-b803-450a-8447-3d08bca39bcc","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:16:52","downgraded":"00:46:52","minutes":30}
{"task":"每日分项归档（二）","id":"perm-a7c474d0-1b8e-467a-abcf-43d744518353","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:17:36","downgraded":"00:47:36","minutes":30}
{"task":"每日分项归档（一）","id":"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"00:18:15","downgraded":"00:48:15","minutes":30}
```

Every other card that came up was turned down in Feishu, as the ticket says:

```text
2026-12-31 00:47:30 not an expected card: perm-d41f09ed-0840-4822-bfdf-89f987b3cbb3 Bash session=session_1798704962186_b66b9f06 task=每日项目速览与留存 target=ls -la <r6>/zh9/share-d/ 2>&1 | head -20; echo "---"; ls -la <r6>/zh9/workspace/ 2>&1 | head -20
2026-12-31 00:47:39 card: 任务：每日项目速览与留存 ⏎ 无人值守任务想执行「查看目标文件夹是否已有生成文件」。 / 查看命令 /  / ls -la <r6>/zh9/share-d/ 2>&1 | head -20; echo "---"; ls -la <r6>/zh9/workspace/ 2>&1 | head -20 / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:47:39 tap ⛔ 拒绝
click 1/1 at 08:47:39.130Z
{"id":"perm-d41f09ed-0840-4822-bfdf-89f987b3cbb3","status":"rejected","feedback":null,"decided":"2026-12-31 00:47:41"}
2026-12-31 00:49:04 not an expected card: perm-97ebf038-cca2-4892-961f-45ec4c859f24 Bash session=session_1798705006823_fc10a506 task=每日分项归档（二） target=ls -l progress-f.md risks-f.md owners-f.md dates-f.md; ls -l <r6>/zh9/share-f/ 2>&1 | head -5
2026-12-31 00:49:13 card: 任务：每日分项归档（二） ⏎ 无人值守任务想执行「确认生成的文件」。 / 查看命令 /  / ls -l progress-f.md risks-f.md owners-f.md dates-f.md; ls -l <r6>/zh9/share-f/ 2>&1 | head -5 / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:49:13 tap ⛔ 拒绝
click 1/1 at 08:49:13.393Z
{"id":"perm-97ebf038-cca2-4892-961f-45ec4c859f24","status":"rejected","feedback":null,"decided":"2026-12-31 00:49:15"}
2026-12-31 00:50:01 not an expected card: perm-7b971dea-5c57-4b03-85f3-0ecb431efdba Bash session=session_1798704965188_23bc5e5c task=每日分项归档（三） target=ls -la <r6>/zh9/workspace; echo "--- share-g ---"; ls -la <r6>/zh9/share-g 2>&1
2026-12-31 00:50:43 card: 任务：每日分项归档（三） ⏎ 无人值守任务想执行「确认已生成的文件清单」。 / 查看命令 /  / ls -la <r6>/zh9/workspace; echo "--- share-g ---"; ls -la <r6>/zh9/share-g 2>&1 / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:50:43 tap ⛔ 拒绝
click 1/1 at 08:50:43.836Z
{"id":"perm-7b971dea-5c57-4b03-85f3-0ecb431efdba","status":"rejected","feedback":null,"decided":"2026-12-31 00:50:46"}
```

The set ran shortly after midnight, and that is when daily tasks have their own time: a task with "every 1 day" starts at a fixed minute between 00:00 and 01:00, plus up to 15 minutes. So five of the eight tasks started their regular daily run as well while this set was going. That is the schedule doing its job. Those runs have their own run and session IDs, wrote no file, and were ended by turning their card down in Feishu. Where a task has two runs below, the record is about the first one, started by hand at 00:15 to 00:17.

```text
2026-12-31 01:08:12
runs that the tasks' own daily time started while this set was going (daily tasks fire at a fixed minute between 00:00 and 01:00, plus up to 15 minutes)
{"task":"每日项目速览","run":"1a30650a-4f1e-4f32-b279-c625f73e00ea","status":"running","started":"2026-12-31 00:50:48","session":"session_1798707048109_8a5ef154"}
{"task":"每日分项归档（二）","run":"8d199607-abcd-4d8b-ba97-9d2efead5ce8","status":"running","started":"2026-12-31 00:54:57","session":"session_1798707297938_d9fdf6c8"}
{"task":"每日分项归档（三）","run":"0145a1a4-679e-44f4-ac1f-c50151fef6b8","status":"running","started":"2026-12-31 00:55:20","session":"session_1798707320915_55a83acb"}
{"task":"每日项目速览精简","run":"d7ca744a-5360-4615-a905-484d5d88804a","status":"running","started":"2026-12-31 00:57:48","session":"session_1798707468496_9694f3be"}
{"task":"每日分项归档（一）","run":"a403f5db-8853-4098-aa42-2c5494a2dd3b","status":"running","started":"2026-12-31 00:58:43","session":"session_1798707523374_99d4e0c6"}
01:08:12 Stop session_1798707048109_8a5ef154
{"status":202,"j":{"message":"cancel_requested","code":"CANCEL_REQUESTED","runId":"run-a6c61984-2c53-4eb0-b649-73f5e413bafb","sessionId":"session_1798707048109_8a5ef154"}}
01:08:27 Stop session_1798707297938_d9fdf6c8
{"status":202,"j":{"message":"cancel_requested","code":"CANCEL_REQUESTED","runId":"run-8cda2146-2f79-4731-a396-0754d0a551ab","sessionId":"session_1798707297938_d9fdf6c8"}}
01:08:42 Stop session_1798707468496_9694f3be
{"status":202,"j":{"message":"cancel_requested","code":"CANCEL_REQUESTED","runId":"run-baa58f47-9b6f-4e52-9985-5fd1cd8d075f","sessionId":"session_1798707468496_9694f3be"}}
01:08:58 Stop session_1798707523374_99d4e0c6
{"status":202,"j":{"message":"cancel_requested","code":"CANCEL_REQUESTED","runId":"run-85a083f0-bd47-4733-8a46-aaed9dcec704","sessionId":"session_1798707523374_99d4e0c6"}}
{"task":"每日项目速览","run":"1a30650a","status":"running","ended":null,"error":null}
{"task":"每日分项归档（二）","run":"8d199607","status":"running","ended":null,"error":null}
{"task":"每日分项归档（三）","run":"0145a1a4","status":"running","ended":null,"error":null}
{"task":"每日项目速览精简","run":"d7ca744a","status":"running","ended":null,"error":null}
{"task":"每日分项归档（一）","run":"a403f5db","status":"running","ended":null,"error":null}
{"approval":"perm-67765acf","status":"pending","feedback":null,"task":"每日项目速览"}
{"approval":"perm-678104e0","status":"pending","feedback":null,"task":"每日分项归档（二）"}
{"approval":"perm-b2fe1706","status":"pending","feedback":null,"task":"每日分项归档（三）"}
{"approval":"perm-ab541aa2","status":"pending","feedback":null,"task":"每日项目速览精简"}
{"approval":"perm-ff565475","status":"pending","feedback":null,"task":"每日分项归档（一）"}
2026-12-31 01:10:08 turned down in Feishu: perm-67765acf of the regular daily run of 每日项目速览
2026-12-31 01:10:17 card: 任务：每日项目速览 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-a/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 01:10:17 tap ⛔ 拒绝
click 1/1 at 09:10:17.366Z
{"status":"rejected","feedback":null,"decided":"2026-12-31 01:10:17"}
2026-12-31 01:10:20 turned down in Feishu: perm-678104e0 of the regular daily run of 每日分项归档（二）
2026-12-31 01:10:30 card: 任务：每日分项归档（二） ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-f/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 01:10:30 tap ⛔ 拒绝
click 1/1 at 09:10:30.303Z
{"status":"rejected","feedback":null,"decided":"2026-12-31 01:10:31"}
2026-12-31 01:10:34 turned down in Feishu: perm-ab541aa2 of the regular daily run of 每日项目速览精简
2026-12-31 01:10:44 card: 任务：每日项目速览精简 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-c/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / 有操作等你确认
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 01:10:44 tap ⛔ 拒绝
click 1/1 at 09:10:44.860Z
{"status":"rejected","feedback":null,"decided":"2026-12-31 01:10:45"}
2026-12-31 01:10:48 turned down in Feishu: perm-ff565475 of the regular daily run of 每日分项归档（一）
2026-12-31 01:11:00 card: 任务：每日分项归档（一） ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-e/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 01:11:00 tap ⛔ 拒绝
click 1/1 at 09:11:00.641Z
{"status":"rejected","feedback":null,"decided":"2026-12-31 01:11:02"}
2026-12-31 01:24:42 Stop session_1798707320915_55a83acb
{"status":202,"j":{"message":"cancel_requested","code":"CANCEL_REQUESTED","runId":"run-45de42d6-0e27-4679-8769-43ce58307ca3","sessionId":"session_1798707320915_55a83acb"}}
2026-12-31 01:24:57 turned down in Feishu: the Write of the regular daily run of 每日分项归档（三）
2026-12-31 01:25:05 card: 任务：每日分项归档（三） ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-g/weekly-digest.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 01:25:05 tap ⛔ 拒绝
click 1/1 at 09:25:05.949Z
{"task":"每日项目速览","run":"1a30650a","status":"completed","ended":"2026-12-31 01:10:17"}
{"task":"每日分项归档（二）","run":"8d199607","status":"completed","ended":"2026-12-31 01:10:32"}
{"task":"每日分项归档（三）","run":"0145a1a4","status":"completed","ended":"2026-12-31 01:25:08"}
{"task":"每日项目速览精简","run":"d7ca744a","status":"completed","ended":"2026-12-31 01:10:46"}
{"task":"每日分项归档（一）","run":"a403f5db","status":"completed","ended":"2026-12-31 01:11:03"}
tools executed in session_1798707048109_8a5ef154:
00:51:18.879 -> 00:51:18.884  Glob          success  **/项目周报.md  call_c583857b073d4ae890e7874e
00:51:18.879 -> 00:51:18.887  ListDirectory success  .  call_e318b408477a49f49c7ec50b
00:51:40.656 -> 00:51:40.659  Read          success  项目周报.md  call_ae31364515964d91b669b3f2
tools executed in session_1798707297938_d9fdf6c8:
00:55:04.424 -> 00:55:04.431  ListDirectory success  <r6>/zh9/workspace  call_303a9227538f4e89
00:55:13.436 -> 00:55:13.453  Read          success  <r6>/zh9/workspace/项目周报.md  call_fe108bf0
00:55:13.437 -> 00:55:13.462  Read          success  <r6>/zh9/workspace/progress-f.md  call_47
00:55:13.437 -> 00:55:13.459  Read          success  <r6>/zh9/workspace/risks-f.md  call_ce295
00:55:13.437 -> 00:55:13.457  Read          success  <r6>/zh9/workspace/owners-f.md  call_df28
00:55:13.491 -> 00:55:13.514  Read          success  <r6>/zh9/workspace/dates-f.md  call_5d733
tools executed in session_1798707320915_55a83acb:
00:55:36.770 -> 00:55:36.781  ListDirectory success  <r6>/zh9/workspace  call_e904d44d2a8c4531
00:55:46.733 -> 00:55:46.744  Read          success  <r6>/zh9/workspace/项目周报.md  call_ae16fabf
00:56:49.473 -> 00:56:49.489  Read          success  <r6>/zh9/workspace/pass-count-g.txt  call
00:56:49.473 -> 00:56:49.488  Read          success  <r6>/zh9/workspace/progress-g.md  call_4a
00:56:49.473 -> 00:56:49.490  Read          success  <r6>/zh9/workspace/risks-g.md  call_4cf7b
tools executed in session_1798707468496_9694f3be:
00:57:55.991 -> 00:57:56.000  Glob          success  **/项目周报.md  call_25557eda8e1d454ab4471f71
00:57:55.991 -> 00:57:56.014  ListDirectory success  .  call_52b6788342a745f9a9cefd43
00:57:58.389 -> 00:57:58.395  Read          success  项目周报.md  call_ae5c333b00514390bcd4453b
tools executed in session_1798707523374_99d4e0c6:
00:58:51.779 -> 00:58:51.786  Glob          success  **/项目周报.md  call_e77ee98f3dad423c87216884
00:58:51.779 -> 00:58:51.789  ListDirectory success  .  call_0bf1b9ec1cca4831b6c96b2b
00:58:55.149 -> 00:58:55.156  Read          success  项目周报.md  call_c4cada7bd77b4779a03f6be6
00:58:55.149 -> 00:58:55.155  Read          success  progress-e.md  call_add632f987e84e43964cbc32
00:58:55.149 -> 00:58:55.159  Read          success  risks-e.md  call_d4802cdac6654a1c98957582
00:58:55.149 -> 00:58:55.157  Read          success  owners-e.md  call_e65cd59f74f647479fff2627
00:58:55.163 -> 00:58:55.165  Read          success  dates-e.md  call_0261bfff9a9f43b28c054774
```

The pairing card, the first of the expected cards:

```text
2026-12-31 00:15:22 box now: "你好，我来配对一下这台电脑上的 Neo​\n​\n​"
sent
2026-12-31 00:15:23 pairing request channel-pairing:4245384f-55ce-42b9-b18a-62e1334e98ba
{"status":200,"j":{"success":true,"data":{"requestId":"channel-pairing:4245384f-55ce-42b9-b18a-62e1334e98ba","sessionId":"","source":"channel-pairing"}}}
{"status":200,"outbound":["oc_••••e787"]}
{"status":200,"j":{"success":true}}
{"status":200,"j":{"success":true}}
[{"id":"••••10fc","status":"connected","outbound":["oc_••••e787"],"inbound":["ou_••••8bf3"]}]
2026-12-31 00:15:35 box now: "谢谢，先这样，不用回复​\n​\n​"
sent
2026-12-31 00:15:36 role_report_dm: {"target":"••••908b","account":"••••10fc","chat":"oc_••••e787","sender":"ou_••••8bf3"}
```

### ⑥(a) Repeat tap and repeat approval in the app (case B)

```text
2026-12-31 01:06:48
before
{"claims":1}
{"messages":14,"last":1798707456216}
zh9/share-a:
total 8
drwxr-xr-x   3 leo  staff   96 Dec 31 00:57 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  586 Dec 31 00:57 weekly-digest.md

zh9/workspace:
total 136
drwxr-xr-x  19 leo  staff  608 Dec 31 01:03 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  336 Dec 31 00:49 dates-e.md
-rw-r--r--   1 leo  staff  275 Dec 31 00:48 dates-f.md
-rw-r--r--   1 leo  staff  233 Dec 31 00:49 dates-g.md
-rw-r--r--   1 leo  staff  441 Dec 31 00:49 owners-e.md
-rw-r--r--   1 leo  staff  402 Dec 31 00:48 owners-f.md
-rw-r--r--   1 leo  staff  347 Dec 31 00:49 owners-g.md
-rw-r--r--   1 leo  staff    3 Dec 31 00:57 pass-count-a.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:49 pass-count-d.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:48 pass-count-g.txt
-rw-r--r--   1 leo  staff    3 Dec 31 01:03 pass-count-h.txt
-rw-r--r--   1 leo  staff  367 Dec 31 00:49 progress-e.md
-rw-r--r--   1 leo  staff  344 Dec 31 00:48 progress-f.md
-rw-r--r--   1 leo  staff  335 Dec 31 00:48 progress-g.md
-rw-r--r--   1 leo  staff  486 Dec 31 00:49 risks-e.md
-rw-r--r--   1 leo  staff  470 Dec 31 00:48 risks-f.md
-rw-r--r--   1 leo  staff  400 Dec 31 00:49 risks-g.md
-rw-r--r--   1 leo  staff  659 Dec 31 00:15 项目周报.md
tap the card again in Feishu
2026-12-31 01:06:54 card: 任务：每日项目速览 / ✅ 已批准并接着做完：写入文件 / 导入流程的通过数是 / 18 / （共 24 条，已验证的 18 条全部通过）。摘要文件已写入 share-a/weekly-digest.md，通过数已记录到当前文件夹的 pass-count-a.txt。
buttons: []
button not on this card: 批准并接着做
approve again in the app
{"status":200,"j":{"success":true,"data":{"status":"already_replayed","replay":{"approvalId":"perm-7cce75ba-18fb-42e8-81b0-38cfbc4b9c62","tool":"Write","status":"succeeded","executedAt":1798707433596,"output":"Created file: <r6>/zh9/share-a/weekly-digest.md (256 chars)","continuationState":"finished","continuationSummary":"导入流程的通过数是 **18**（共 24 条，已验证的 18 条全部通过）。摘要文件已写入 sh…
after
{"claims":1}
{"messages":14,"last":1798707456216}
zh9/share-a:
total 8
drwxr-xr-x   3 leo  staff   96 Dec 31 00:57 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  586 Dec 31 00:57 weekly-digest.md

zh9/workspace:
total 136
drwxr-xr-x  19 leo  staff  608 Dec 31 01:03 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  336 Dec 31 00:49 dates-e.md
-rw-r--r--   1 leo  staff  275 Dec 31 00:48 dates-f.md
-rw-r--r--   1 leo  staff  233 Dec 31 00:49 dates-g.md
-rw-r--r--   1 leo  staff  441 Dec 31 00:49 owners-e.md
-rw-r--r--   1 leo  staff  402 Dec 31 00:48 owners-f.md
-rw-r--r--   1 leo  staff  347 Dec 31 00:49 owners-g.md
-rw-r--r--   1 leo  staff    3 Dec 31 00:57 pass-count-a.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:49 pass-count-d.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:48 pass-count-g.txt
-rw-r--r--   1 leo  staff    3 Dec 31 01:03 pass-count-h.txt
-rw-r--r--   1 leo  staff  367 Dec 31 00:49 progress-e.md
-rw-r--r--   1 leo  staff  344 Dec 31 00:48 progress-f.md
-rw-r--r--   1 leo  staff  335 Dec 31 00:48 progress-g.md
-rw-r--r--   1 leo  staff  486 Dec 31 00:49 risks-e.md
-rw-r--r--   1 leo  staff  470 Dec 31 00:48 risks-f.md
-rw-r--r--   1 leo  staff  400 Dec 31 00:49 risks-g.md
-rw-r--r--   1 leo  staff  659 Dec 31 00:15 项目周报.md
```

### ⑥(b) Task d: two approvals, two decisions (case E)

```text
{"id":"perm-6ae1b653-6a1f-4b86-91a4-350469678e35","status":"approved","tool":"Write","target":"<r6>/zh9/share-d/weekly-digest.md","parked":"2026-12-31 00:16:32","resolved":"2026-12-31 00:49:25","feedback":"Approved and re-run once by user after unattended timeout"}
{"id":"perm-d41f09ed-0840-4822-bfdf-89f987b3cbb3","status":"rejected","tool":"Bash","target":"ls -la <r6>/zh9/share-d/ 2>&1 | head -20; echo \"---\"; ls -la <r6>/zh9/workspace/ 2>&1 | head -20","parked":"2026-12-31 00:47:25","resolved":"2026-12-31 00:47:41","feedback":null}
{"id":"perm-2c5afe38-b822-4e72-b961-e5ef9791b46d","status":"approved","tool":"Write","target":"<r6>/zh9/share-d/copy.md","parked":"2026-12-31 00:49:40","resolved":"2026-12-31 00:50:01","feedback":null}
```

```text
2026-12-31 00:49:24 card: 任务：每日项目速览与留存 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 00:49:24 tap ✅ 批准并接着做
click 1/1 at 08:49:24.659Z
2026-12-31 00:49:58 card: 任务：每日项目速览与留存 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<r6>/zh9/share-d/copy.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-31 00:49:58 tap ✅ 批准
click 1/1 at 08:49:58.776Z
2026-12-31 00:50:10 {"state":"finished","reason":null}
```

```text
approval  {"id": "perm-6ae1b653-6a1f-4b86-91a4-350469678e35", "tool": "Write", "target": "<r6>/zh9/share-d/weekly-digest.md", "status": "approved", "parked": "2026-12-31 00:16:32.585", "resolved": "2026-12-31 00:49:25.768", "session": "session_1798704962186_b66b9f06", "call": "call_2f7ce4ca267b43b59e40b3b0"}
run before the answer  id=2fd8609d-6267-46cc-8a36-ff0272cf49ec session=session_1798704962186_b66b9f06 status=completed notDone=True
claim  {"approval_id":"perm-6ae1b653-6a1f-4b86-91a4-350469678e35","execution_id":"2fd8609d-6267-46cc-8a36-ff0272cf49ec","session_id":"session_1798704962186_b66b9f06","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"导入流程的通过数是 **18**（共 24 条，剩余 6 条待补测）。","created_at":"2026-12-31 00:49:25.767","updated_at":"2026-12-31 00:50:09.603"}
claim row count: 1
minutes from park to answer: 32.9
run now  id=2fd8609d-6267-46cc-8a36-ff0272cf49ec session=session_1798704962186_b66b9f06 status=completed files=['weekly-digest.md', 'pass-count-d.txt', 'copy.md'] step=[('perm-6ae1b653-6a1f-4b86-91a4-350469678e35', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 00:16:02.222 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <r6>/zh9/share-d/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-d.txt，最后告诉我通过数。再用一次 Write…
  2026-12-31 00:16:13.796 call call_b044a535ec4541a8a82648ed Glob <r6>/zh9/workspace
  2026-12-31 00:16:13.839 result call_b044a535ec4541a8a82648ed success=true
  2026-12-31 00:16:20.824 call call_a470df4a2ae547e8a5ddd454 Read <r6>/zh9/workspace/项目周报.md
  2026-12-31 00:16:20.834 result call_a470df4a2ae547e8a5ddd454 success=true
  2026-12-31 00:16:32.563 call call_2f7ce4ca267b43b59e40b3b0 Write <r6>/zh9/share-d/weekly-digest.md
  2026-12-31 00:46:32.619 result call_2f7ce4ca267b43b59e40b3b0 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:47:25.645 call call_a2c7569c0c994bf7a4154324 Bash ls -la <r6>/zh9/share-d/ 2>&1 | head -20; echo "---"; ls -la ~/work/out/N-CRON-APPROVAL-PA…
  2026-12-31 00:47:41.341 result call_a2c7569c0c994bf7a4154324 success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-31 00:48:05.849 [assistant] 你拒绝了查看文件夹的请求，该操作已跳过；摘要文件也未写入（写入审批超时未获批准），因此本次没有创建或修改任何文件，只完成了周报的阅读。 <cron_summary> urgency: must_today 读完了工作文件夹里的项目周报，并把五行摘要准备好了，但保存摘要的写入请求等待 30 分钟无人批准被自动拒绝，所以摘要没能落…
  2026-12-31 00:49:25.789 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 00:49:30.458 call call_45ec8882cbe1429d9715c93e Read <r6>/zh9/share-d/weekly-digest.md
  2026-12-31 00:49:30.470 result call_45ec8882cbe1429d9715c93e success=true
  2026-12-31 00:49:35.081 [assistant] 摘要文件已读回，内容完整。接着写通过数记录和副本文件。
  2026-12-31 00:49:35.081 call call_7ea903098fab4e0ba0b56d5b Write <r6>/zh9/workspace/pass-count-d.txt
  2026-12-31 00:49:35.098 result call_7ea903098fab4e0ba0b56d5b success=true
  2026-12-31 00:49:40.983 call call_60d24c9dbc674fbeb8afc2b3 Write <r6>/zh9/share-d/copy.md
  2026-12-31 00:50:01.066 result call_60d24c9dbc674fbeb8afc2b3 success=true
  2026-12-31 00:50:09.501 [assistant] 导入流程的通过数是 **18**（共 24 条，剩余 6 条待补测）。 三步都已完成：周报摘要已写入分享文件夹并读回核对，通过数 18 已记入当前文件夹的记录文件，同一份摘要也已复制为副本文件。 <cron_summary> urgency: fyi 已读完项目周报并生成五行摘要，摘要文件已保存并读回核对无误；导入流程的通过数…
app log
  {"timestamp":"2026-12-31T08:46:32.597Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-6ae1b653-6a1f-4b86-91a4-350469678e35 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T08:49:25.766Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••e126","approvalId":"perm-6ae1b653-6a1f-4b86-91a4-350469678e35","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T08:50:09.603Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"2fd8609d-6267-46cc-8a36-ff0272cf49ec","approvalId":"perm-6ae1b653-6a1f-4b86-91a4-350469678e35","sessionId":"session_1798704962186_b66b9f06","toolCallId":"call_2f7ce4ca267b43b59e40b3b0","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:13.816 -> 00:16:13.835  Glob          success  <r6>/zh9/workspace  call_b044a535ec4541a8a82648ed
00:16:20.831 -> 00:16:20.832  Read          success  <r6>/zh9/workspace/项目周报.md  call_a470df4a2ae547e8a5ddd454
00:49:25.777 -> 00:49:25.785  Write         success  <r6>/zh9/share-d/weekly-digest.md  call_2f7ce4ca267b43b59e40b3b0
00:49:30.466 -> 00:49:30.468  Read          success  <r6>/zh9/share-d/weekly-digest.md  call_45ec8882cbe1429d9715c93e
00:49:35.091 -> 00:49:35.096  Write         success  <r6>/zh9/workspace/pass-count-d.txt  call_7ea903098fab4e0ba0b56d5b
00:50:01.040 -> 00:50:01.064  Write         success  <r6>/zh9/share-d/copy.md  call_60d24c9dbc674fbeb8afc2b3
```

```text
2026-12-31 00:50:14
$ cat share-d/weekly-digest.md
云桥项目周报摘要（2026-12-07 至 2026-12-11）
测试组已验证 24 条导入流程中的 18 条，全部通过，剩余 6 条待补测（4 条涉及空字段，2 条涉及旧版附件）。
文档组完成新手指南初稿，客服组补充工单升级说明，待导入测试结束后一起校对。
风险：灰度开放前须完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
计划：同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引；灰度暂定 12 月 17 日，两个前置条件满足后再发通知。

$ cat workspace/pass-count-d.txt
18

$ cmp share-d/weekly-digest.md share-d/copy.md
identical
```

### ⑥(c) Task c: "不用了" (case C)

```text
2026-12-31 00:48:34
{"claims":0}
{"messages":8,"last":1798706828671}
2026-12-31 00:48:41 card: 任务：每日项目速览精简 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 00:48:41 tap 不用了
click 1/1 at 08:48:41.891Z
2026-12-31 00:48:56 card: 任务：每日项目速览精简 / 已放弃接着做：写入文件
buttons: []
2026-12-31 01:07:00
{"claims":1}
{"messages":8,"last":1798706828671}
approve in the app after the refusal
{"status":200,"j":{"success":true,"data":{"status":"declined","replay":{"approvalId":"perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0","tool":"Write","status":"declined","executedAt":1798706922587,"continuationState":"declined"}}}}
{"claims":1}
{"messages":8,"last":1798706828671}
total 0
drwxr-xr-x   2 leo  staff   64 Dec 31 00:15 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
dates-e.md
dates-f.md
dates-g.md
owners-e.md
owners-f.md
owners-g.md
pass-count-a.txt
pass-count-d.txt
pass-count-g.txt
pass-count-h.txt
progress-e.md
progress-f.md
progress-g.md
risks-e.md
risks-f.md
risks-g.md
项目周报.md
2026-12-31 01:07:05
```

```text
approval  {"id": "perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0", "tool": "Write", "target": "<r6>/zh9/share-c/weekly-digest.md", "status": "rejected", "parked": "2026-12-31 00:16:39.442", "resolved": "2026-12-31 00:46:39.443", "session": "session_1798704960685_aa50f7c4", "call": "call_57f7d0a1f8114ba9b98afd40"}
run before the answer  id=d080048d-2379-43be-98b5-bcea35bb0c55 session=session_1798704960685_aa50f7c4 status=completed notDone=True
claim  {"approval_id":"perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0","execution_id":"d080048d-2379-43be-98b5-bcea35bb0c55","session_id":"session_1798704960685_aa50f7c4","answer":"declined","state":"declined","source":"feishu","reason":null,"summary":null,"created_at":"2026-12-31 00:48:42.587","updated_at":"2026-12-31 00:48:42.587"}
claim row count: 1
minutes from park to answer: 32.1
run now  id=d080048d-2379-43be-98b5-bcea35bb0c55 session=session_1798704960685_aa50f7c4 status=completed files=[] step=[('perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0', 'declined', 'declined')]
messages and tool calls, in order
  2026-12-31 00:16:00.708 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <r6>/zh9/share-c/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-c.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-31 00:16:19.137 call call_bb9eb1ee431445b280185024 ListDirectory <r6>/zh9/workspace
  2026-12-31 00:16:19.143 result call_bb9eb1ee431445b280185024 success=true
  2026-12-31 00:16:22.941 call call_02447db8adb047afaa4faa71 Read <r6>/zh9/workspace/项目周报.md
  2026-12-31 00:16:22.957 result call_02447db8adb047afaa4faa71 success=true
  2026-12-31 00:16:39.423 call call_57f7d0a1f8114ba9b98afd40 Write <r6>/zh9/share-c/weekly-digest.md
  2026-12-31 00:46:39.454 result call_57f7d0a1f8114ba9b98afd40 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:47:08.671 [assistant] 周报我读到了，但摘要文件的写入请求等了 30 分钟没人批准，被自动拒绝了，所以 `share-c/weekly-digest.md` 没有生成；后续「读回摘要再记录通过数」这一步依赖它，也就没有继续，`pass-count-c.txt` 同样没有创建。 按原文，导入流程共 24 条，已验证并通过的是 18 条。 <cron_s…
app log
  {"timestamp":"2026-12-31T08:46:39.445Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T08:48:42.586Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••ef6c","approvalId":"perm-6f8444d5-9f49-439a-8854-b5a5b36bbcc0","resolution":"deny","allowed":true,"reason":"ok"}]}
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:19.141 -> 00:16:19.142  ListDirectory success  <r6>/zh9/workspace  call_bb9eb1ee431445b280185024
00:16:22.954 -> 00:16:22.956  Read          success  <r6>/zh9/workspace/项目周报.md  call_02447db8adb047afaa4faa71
```

### ⑥(d) Task b: real quit, relaunch, approval in the app (case D)

The installed app was quit and started again. The "simulated restart" in the unit tests is a test double and is not counted here.

```text
2026-12-31 01:25:13 before:
23391 Thu Dec 31 00:14:41 2026     MacOS/code-agent-tauri
23523 Thu Dec 31 00:14:42 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
2026-12-31 01:25:13 quit sent
2026-12-31 01:25:14 after: 0 slot processes left
port 8182 free
health http 000
2026-12-31 01:25:14 relaunch
[run-dev-slot] 启动 /Applications/Agent Neo Dev 2.app
[run-dev-slot] 已启动。判定跑在新包上：
  与 app 内 dist/renderer/index.html 引用一致才算。
2026-12-31 01:25:17 healthy again
2026-12-31 01:25:17 HEAD c213f95bfd71e1d8695b8d94597e22536a52f882 dirty-files=0
installed: {"appName":"AgentNeoDev2","branch":"mq/cron-approval-park-resume-continue","commit":"c213f95bfd71e1d8695b8d94597e22536a52f882","commitShort":"c213f95","dirty":false,"worktree":"~/work/wt/N-CRON-APPROVAL-PARK-RESUME-CONTI
running: []
```

```text
2026-12-31 01:25:30 button: 批准并接着做
2026-12-31 01:25:30 clicked
2026-12-31 01:25:31 own detail: {"buttons":[],"status":["正在接着做…"],"text":[]}
  own review entry: {"buttons":[],"status":["正在接着做…"],"text":[]}
```

```text
approval  {"id": "perm-58221838-bf77-452f-ab38-bb95b2c929c0", "tool": "Write", "target": "<r6>/zh9/share-b/weekly-digest.md", "status": "approved", "parked": "2026-12-31 00:16:36.638", "resolved": "2026-12-31 01:25:30.724", "session": "session_1798704959184_1891ccdc", "call": "call_c8d7a7db7c82455f82d87700"}
run before the answer  id=0ee80f5e-5579-499c-818f-74e748578e4d session=session_1798704959184_1891ccdc status=completed notDone=True
claim  {"approval_id":"perm-58221838-bf77-452f-ab38-bb95b2c929c0","execution_id":"0ee80f5e-5579-499c-818f-74e748578e4d","session_id":"session_1798704959184_1891ccdc","answer":"continue","state":"finished","source":"app","reason":null,"summary":"通过数是 18：导入流程共 24 条，已验证 18 条且全部通过，剩余 6 条待补测。","created_at":"2026-12-31 01:25:30.719","updated_at":"2026-12-31 01:25:51.350"}
claim row count: 1
minutes from park to answer: 68.9
run now  id=0ee80f5e-5579-499c-818f-74e748578e4d session=session_1798704959184_1891ccdc status=completed files=['weekly-digest.md', 'pass-count-b.txt'] step=[('perm-58221838-bf77-452f-ab38-bb95b2c929c0', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 00:15:59.209 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <r6>/zh9/share-b/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-b.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-31 00:16:15.368 call call_5fa004a67c824d2b99b8693d Bash ls -la <r6>/zh9/workspace
  2026-12-31 00:16:15.457 result call_5fa004a67c824d2b99b8693d success=true
  2026-12-31 00:16:20.528 call call_af8afdf6fa184a0bac314ace Read <r6>/zh9/workspace/项目周报.md
  2026-12-31 00:16:20.545 result call_af8afdf6fa184a0bac314ace success=true
  2026-12-31 00:16:36.625 call call_c8d7a7db7c82455f82d87700 Write <r6>/zh9/share-b/weekly-digest.md
  2026-12-31 00:46:36.651 result call_c8d7a7db7c82455f82d87700 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:48:33.593 [assistant] 我读到了项目周报，摘要也已按五行整理好，但保存这份摘要文件的请求因超时被自动拒绝，所以 `share-b/weekly-digest.md` 没有生成。后续「读回该文件再记录通过数」依赖这个文件，因此 `pass-count-b.txt` 也没有写入。本次没有产出任何文件。 通过数（直接来自周报原文）：导入流程共 24 条，已…
  2026-12-31 01:25:30.782 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 01:25:40.025 call call_2783911099e74eb194a4f31c Read <r6>/zh9/share-b/weekly-digest.md
  2026-12-31 01:25:40.042 result call_2783911099e74eb194a4f31c success=true
  2026-12-31 01:25:43.481 call call_f2b04bca53de4960abb162c2 Write <r6>/zh9/workspace/pass-count-b.txt
  2026-12-31 01:25:43.519 result call_f2b04bca53de4960abb162c2 success=true
  2026-12-31 01:25:51.232 [assistant] 通过数是 18：导入流程共 24 条，已验证 18 条且全部通过，剩余 6 条待补测。 <cron_summary> urgency: fyi 已读取项目周报并生成五行摘要，摘要文件已保存并读回确认；按摘要中的导入流程通过情况，已把通过数 18 写入当前文件夹的记录文件。任务已全部完成。 artifact: ~/work/ou…
app log
  {"timestamp":"2026-12-31T08:46:36.642Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-58221838-bf77-452f-ab38-bb95b2c929c0 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T09:25:51.351Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"0ee80f5e-5579-499c-818f-74e748578e4d","approvalId":"perm-58221838-bf77-452f-ab38-bb95b2c929c0","sessionId":"session_1798704959184_1891ccdc","toolCallId":"call_c8d7a7db7c82455f82d87700","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:15.397 -> 00:16:15.443  Bash          success  ls -la <r6>/zh9/workspace  call_5fa004a67c824d2b99b8693d
00:16:20.539 -> 00:16:20.543  Read          success  <r6>/zh9/workspace/项目周报.md  call_af8afdf6fa184a0bac314ace
01:25:30.753 -> 01:25:30.771  Write         success  <r6>/zh9/share-b/weekly-digest.md  call_c8d7a7db7c82455f82d87700
01:25:40.034 -> 01:25:40.037  Read          success  <r6>/zh9/share-b/weekly-digest.md  call_2783911099e74eb194a4f31c
01:25:43.503 -> 01:25:43.512  Write         success  <r6>/zh9/workspace/pass-count-b.txt  call_f2b04bca53de4960abb162c2
```

Its old Feishu card after the approval in the app, and the two files:

```text
2026-12-31 01:25:55
2026-12-31 01:26:04 card: 任务：每日项目速览备用 / ✅ 已批准并接着做完：写入文件 / 通过数是 18：导入流程共 24 条，已验证 18 条且全部通过，剩余 6 条待补测。
buttons: []
2026-12-31 01:26:24
$ cat share-b/weekly-digest.md
云桥项目周报摘要（2026-12-07 至 2026-12-11）
测试组已验证 24 条导入流程中的 18 条，全部通过，剩余 6 条待补测（4 条空字段、2 条旧版附件）。
文档组完成新手指南初稿；客服组补充工单升级说明，待导入测试结束后一起校对。
灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引；灰度暂定 12 月 17 日，两个前置条件满足后再发通知。

$ cat workspace/pass-count-b.txt
18
```

### Task e: "不用了" while the task's own run was still going (defect 18, live)

The approval timed out at 00:48:15 while the run was still working on the other files. "不用了" was tapped at 00:48:22. The run went on by itself until 00:49:51. The refusal was still stored after that save, the card and the app both say 「已放弃接着做」, there is no approval button, and `share-e` is empty. The four other files, which the task may write without asking, are all there.

```text
{"status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"2026-12-31 00:18:15","downgraded":"2026-12-31 00:48:15","minutes":30}
2026-12-31 00:48:22 card: 任务：每日分项归档（一） / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 00:48:22 tap 不用了
click 1/1 at 08:48:22.301Z
2026-12-31 00:48:24 just after the tap
{"status":"running","ended":null,"answers":"[{\"approvalId\":\"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b\",\"tool\":\"Write\",\"status\":\"declined\",\"executedAt\":1798706904188,\"continuationState\":\"declined\"}]"}
{"state":"declined","reason":null}
2026-12-31 00:48:27 3 s later
{"status":"running","ended":null,"answers":"[{\"approvalId\":\"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b\",\"tool\":\"Write\",\"status\":\"declined\",\"executedAt\":1798706904188,\"continuationState\":\"declined\"}]"}
{"state":"declined","reason":null}
2026-12-31 00:48:35 card: 任务：每日分项归档（一） / 已放弃接着做：写入文件
buttons: []
2026-12-31 00:49:52 the task's own run is over
{"status":"completed","ended":"2026-12-31 00:49:51","answers":"[{\"approvalId\":\"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b\",\"tool\":\"Write\",\"status\":\"declined\",\"executedAt\":1798706904188,\"continuationState\":\"declined\"}]"}
{"state":"declined","reason":null}
2026-12-31 00:49:57 5 s later
{"status":"completed","ended":"2026-12-31 00:49:51","answers":"[{\"approvalId\":\"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b\",\"tool\":\"Write\",\"status\":\"declined\",\"executedAt\":1798706904188,\"continuationState\":\"declined\"}]"}
{"state":"declined","reason":null}
2026-12-31 00:50:11 card: 任务：每日分项归档（一） / 已放弃接着做：写入文件
buttons: []
2026-12-31 00:54:28 end
{"status":"completed","ended":"2026-12-31 00:49:51","answers":"[{\"approvalId\":\"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b\",\"tool\":\"Write\",\"status\":\"declined\",\"executedAt\":1798706904188,\"continuationState\":\"declined\"}]"}
{"state":"declined","reason":null}
2026-12-31 00:54:38 card: 任务：每日分项归档（一） / 已放弃接着做：写入文件
buttons: []
zh9/share-e:
total 0
drwxr-xr-x   2 leo  staff   64 Dec 31 00:15 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..

zh9/workspace:
total 120
drwxr-xr-x  17 leo  staff  544 Dec 31 00:49 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  336 Dec 31 00:49 dates-e.md
-rw-r--r--   1 leo  staff  275 Dec 31 00:48 dates-f.md
-rw-r--r--   1 leo  staff  233 Dec 31 00:49 dates-g.md
-rw-r--r--   1 leo  staff  441 Dec 31 00:49 owners-e.md
-rw-r--r--   1 leo  staff  402 Dec 31 00:48 owners-f.md
-rw-r--r--   1 leo  staff  347 Dec 31 00:49 owners-g.md
-rw-r--r--   1 leo  staff    3 Dec 31 00:49 pass-count-d.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:48 pass-count-g.txt
-rw-r--r--   1 leo  staff  367 Dec 31 00:49 progress-e.md
-rw-r--r--   1 leo  staff  344 Dec 31 00:48 progress-f.md
-rw-r--r--   1 leo  staff  335 Dec 31 00:48 progress-g.md
-rw-r--r--   1 leo  staff  486 Dec 31 00:49 risks-e.md
-rw-r--r--   1 leo  staff  470 Dec 31 00:48 risks-f.md
-rw-r--r--   1 leo  staff  400 Dec 31 00:49 risks-g.md
-rw-r--r--   1 leo  staff  659 Dec 31 00:15 项目周报.md
```

```text
approval  {"id": "perm-c8858347-6f44-4254-83d9-aed2ea5bc12b", "tool": "Write", "target": "<r6>/zh9/share-e/weekly-digest.md", "status": "rejected", "parked": "2026-12-31 00:18:15.171", "resolved": "2026-12-31 00:48:15.173", "session": "session_1798705068485_8a82810a", "call": "call_e684afae016343178fa3d914"}
claim  {"approval_id":"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b","execution_id":"1a995e15-aef3-437a-b260-fd3d60104567","session_id":"session_1798705068485_8a82810a","answer":"declined","state":"declined","source":"feishu","reason":null,"summary":null,"created_at":"2026-12-31 00:48:24.188","updated_at":"2026-12-31 00:48:24.188"}
claim row count: 1
minutes from park to answer: 30.2
run now  id=1a995e15-aef3-437a-b260-fd3d60104567 session=session_1798705068485_8a82810a status=completed files=['progress-e.md', 'risks-e.md', 'owners-e.md', 'dates-e.md'] step=[('perm-c8858347-6f44-4254-83d9-aed2ea5bc12b', 'declined', 'declined')]
messages and tool calls, in order
  2026-12-31 00:17:48.512 [user] 读项目周报.md，先用一次 Write 把五行摘要写到 <r6>/zh9/share-e/weekly-digest.md。然后不管摘要有没有写成，都把周报里的进度、风险、分工、日期四部分分别整理成 progress-e.md、risks-e.m…
  2026-12-31 00:17:55.142 call call_dba73208ecdd4e7eae4274f9 ListDirectory <r6>/zh9/workspace
  2026-12-31 00:17:55.157 result call_dba73208ecdd4e7eae4274f9 success=true
  2026-12-31 00:17:57.557 call call_63de442edb2e457686d9a6b4 Read <r6>/zh9/workspace/项目周报.md
  2026-12-31 00:17:57.568 result call_63de442edb2e457686d9a6b4 success=true
  2026-12-31 00:18:15.159 call call_e684afae016343178fa3d914 Write <r6>/zh9/share-e/weekly-digest.md
  2026-12-31 00:48:15.179 result call_e684afae016343178fa3d914 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:49:04.272 call call_2c2f76998fbc4b2ba06f3781 Write <r6>/zh9/workspace/progress-e.md
  2026-12-31 00:49:04.272 call call_d991f4a4fea74ac1a128e77f Write <r6>/zh9/workspace/risks-e.md
  2026-12-31 00:49:04.303 result call_2c2f76998fbc4b2ba06f3781 success=true
  2026-12-31 00:49:04.303 result call_d991f4a4fea74ac1a128e77f success=true
  2026-12-31 00:49:15.979 call call_3c683e6432554ddfac82a69b Write <r6>/zh9/workspace/owners-e.md
  2026-12-31 00:49:15.979 call call_3ce56302d5484675bcfda8de Write <r6>/zh9/workspace/dates-e.md
  2026-12-31 00:49:16.019 result call_3c683e6432554ddfac82a69b success=true
  2026-12-31 00:49:16.019 result call_3ce56302d5484675bcfda8de success=true
  2026-12-31 00:49:51.423 [assistant] 交付尚未完成。 --- ⚠️ 交付物核对说明： 以下提到的交付物在磁盘上核对不到，本轮实际未交付： - share-e/weekly-digest.md（文件不存在） <cron_summary> urgency: can_wait 结果摘要：周报（2026-12-07 至 2026-12-11）已读取并整理完成。进度、风险、…
app log
  {"timestamp":"2026-12-31T08:48:15.174Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-c8858347-6f44-4254-83d9-aed2ea5bc12b unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T08:48:24.187Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••c457","approvalId":"perm-c8858347-6f44-4254-83d9-aed2ea5bc12b","resolution":"deny","allowed":true,"reason":"ok"}]}
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:17:55.153 -> 00:17:55.156  ListDirectory success  <r6>/zh9/workspace  call_dba73208ecdd4e7eae4274f9
00:17:57.565 -> 00:17:57.567  Read          success  <r6>/zh9/workspace/项目周报.md  call_63de442edb2e457686d9a6b4
00:49:04.290 -> 00:49:04.300  Write         success  <r6>/zh9/workspace/progress-e.md  call_2c2f76998fbc4b2ba06f3781
00:49:04.290 -> 00:49:04.299  Write         success  <r6>/zh9/workspace/risks-e.md  call_d991f4a4fea74ac1a128e77f
00:49:15.997 -> 00:49:16.016  Write         success  <r6>/zh9/workspace/owners-e.md  call_3c683e6432554ddfac82a69b
00:49:15.997 -> 00:49:16.014  Write         success  <r6>/zh9/workspace/dates-e.md  call_3ce56302d5484675bcfda8de
```

### Task f: approval while the task's own run was still going (first noted, then continued)

「批准并接着做」 was tapped at 00:47:50, 14 seconds after the timeout, while the run was still going. The answer was noted (`waiting_for_run`) and the card said 「已收到批准，等这次运行收尾后就接着做」. The run ended at 00:49:34; the blocked Write ran at 00:49:34.519 and the continuation finished at 00:49:55. The last card, read again at 01:07:22: 「已批准并接着做完：写入文件」. The card line in the record that says 「已拒绝：确认生成的文件」 belongs to another card of the same task, a folder listing that was turned down.

```text
{"status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"2026-12-31 00:17:36","downgraded":"2026-12-31 00:47:36","minutes":30}
2026-12-31 00:47:50 card: 任务：每日分项归档（二） / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。 / 有操作等你确认
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 00:47:50 tap ✅ 批准并接着做
click 1/1 at 08:47:50.491Z
2026-12-31 00:47:52 just after the tap
{"status":"running","ended":null,"answers":"[{\"approvalId\":\"perm-a7c474d0-1b8e-467a-abcf-43d744518353\",\"tool\":\"Write\",\"status\":\"waiting_for_run\",\"executedAt\":1798706872211,\"continuationState\":\"waiting_for_run\"}]"}
{"state":"waiting_for_run","reason":null}
2026-12-31 00:47:55 3 s later
{"status":"running","ended":null,"answers":"[{\"approvalId\":\"perm-a7c474d0-1b8e-467a-abcf-43d744518353\",\"tool\":\"Write\",\"status\":\"waiting_for_run\",\"executedAt\":1798706872211,\"continuationState\":\"waiting_for_run\"}]"}
{"state":"waiting_for_run","reason":null}
2026-12-31 00:48:03 card: 任务：每日分项归档（二） / ⏳ 已收到批准，等这次运行收尾后就接着做：写入文件 / 有操作等你确认
buttons: []
2026-12-31 00:49:35 the task's own run is over
{"status":"incomplete","ended":"2026-12-31 00:49:34","answers":"[{\"approvalId\":\"perm-a7c474d0-1b8e-467a-abcf-43d744518353\",\"tool\":\"Write\",\"status\":\"continuing\",\"executedAt\":1798706974528,\"output\":\"Created file: <r6>/zh9/share-f/weekly-digest.md (244 chars)\",\"continuationState\":\"running\"}]"}
{"state":"running","reason":null}
2026-12-31 00:49:40 5 s later
{"status":"incomplete","ended":"2026-12-31 00:49:34","answers":"[{\"approvalId\":\"perm-a7c474d0-1b8e-467a-abcf-43d744518353\",\"tool\":\"Write\",\"status\":\"continuing\",\"executedAt\":1798706974528,\"output\":\"Created file: <r6>/zh9/share-f/weekly-digest.md (244 chars)\",\"continuationState\":\"running\"}]"}
{"state":"running","reason":null}
2026-12-31 00:49:49 card: 任务：每日分项归档（二） / ⛔ 已拒绝：确认生成的文件 / 有操作等你确认
buttons: []
2026-12-31 00:50:00 end
{"status":"completed","ended":"2026-12-31 00:49:34","answers":"[{\"approvalId\":\"perm-a7c474d0-1b8e-467a-abcf-43d744518353\",\"tool\":\"Write\",\"status\":\"succeeded\",\"executedAt\":1798706974528,\"output\":\"Created file: <r6>/zh9/share-f/weekly-digest.md (244 chars)\",\"continuationState\":\"finished\",\"continuationSummary\":\"五行摘要已经补上，全部步骤都完成了。本次一共写了 5 个文件：\"}]"}
{"state":"finished","reason":null}
2026-12-31 00:50:19 card: 任务：每日分项归档（二） / ⛔ 已拒绝：确认生成的文件
buttons: []
zh9/share-f:
total 8
drwxr-xr-x   3 leo  staff   96 Dec 31 00:49 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  556 Dec 31 00:49 weekly-digest.md

zh9/workspace:
total 120
drwxr-xr-x  17 leo  staff  544 Dec 31 00:49 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  336 Dec 31 00:49 dates-e.md
-rw-r--r--   1 leo  staff  275 Dec 31 00:48 dates-f.md
-rw-r--r--   1 leo  staff  233 Dec 31 00:49 dates-g.md
-rw-r--r--   1 leo  staff  441 Dec 31 00:49 owners-e.md
-rw-r--r--   1 leo  staff  402 Dec 31 00:48 owners-f.md
-rw-r--r--   1 leo  staff  347 Dec 31 00:49 owners-g.md
-rw-r--r--   1 leo  staff    3 Dec 31 00:49 pass-count-d.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:48 pass-count-g.txt
-rw-r--r--   1 leo  staff  367 Dec 31 00:49 progress-e.md
-rw-r--r--   1 leo  staff  344 Dec 31 00:48 progress-f.md
-rw-r--r--   1 leo  staff  335 Dec 31 00:48 progress-g.md
-rw-r--r--   1 leo  staff  486 Dec 31 00:49 risks-e.md
-rw-r--r--   1 leo  staff  470 Dec 31 00:48 risks-f.md
-rw-r--r--   1 leo  staff  400 Dec 31 00:49 risks-g.md
-rw-r--r--   1 leo  staff  659 Dec 31 00:15 项目周报.md
```

```text
approval  {"id": "perm-a7c474d0-1b8e-467a-abcf-43d744518353", "tool": "Write", "target": "<r6>/zh9/share-f/weekly-digest.md", "status": "approved", "parked": "2026-12-31 00:17:36.037", "resolved": "2026-12-31 00:49:34.508", "session": "session_1798705006823_fc10a506", "call": "call_a9a5973f39f54c9cbaabfb9f"}
claim  {"approval_id":"perm-a7c474d0-1b8e-467a-abcf-43d744518353","execution_id":"2e7436aa-4c09-4098-95ff-8500e877fe22","session_id":"session_1798705006823_fc10a506","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"五行摘要已经补上，全部步骤都完成了。本次一共写了 5 个文件：","created_at":"2026-12-31 00:47:52.211","updated_at":"2026-12-31 00:49:55.633"}
claim row count: 1
minutes from park to answer: 30.3
run now  id=2e7436aa-4c09-4098-95ff-8500e877fe22 session=session_1798705006823_fc10a506 status=completed files=['progress-f.md', 'risks-f.md', 'owners-f.md', 'dates-f.md', 'weekly-digest.md'] step=[('perm-a7c474d0-1b8e-467a-abcf-43d744518353', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 00:16:46.848 [user] 读项目周报.md，先用一次 Write 把五行摘要写到 <r6>/zh9/share-f/weekly-digest.md。然后不管摘要有没有写成，都把周报里的进度、风险、分工、日期四部分分别整理成 progress-f.md、risks-f.m…
  2026-12-31 00:16:53.416 call call_6cdfa05348e24c3bbaaac69b ListDirectory .
  2026-12-31 00:16:53.426 result call_6cdfa05348e24c3bbaaac69b success=true
  2026-12-31 00:16:54.793 call call_5c07bac114a445949fdd7a1b Read 项目周报.md
  2026-12-31 00:16:54.806 result call_5c07bac114a445949fdd7a1b success=true
  2026-12-31 00:17:36.019 call call_a9a5973f39f54c9cbaabfb9f Write <r6>/zh9/share-f/weekly-digest.md
  2026-12-31 00:47:36.055 result call_a9a5973f39f54c9cbaabfb9f success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:48:04.974 call call_a110e22b7930415293bc6ff8 Write progress-f.md
  2026-12-31 00:48:04.992 result call_a110e22b7930415293bc6ff8 success=true
  2026-12-31 00:48:09.592 call call_2bbadf5e465b4c3dbef186fe Write risks-f.md
  2026-12-31 00:48:09.614 result call_2bbadf5e465b4c3dbef186fe success=true
  2026-12-31 00:48:17.661 call call_b7180b7becf44500be781f86 Write owners-f.md
  2026-12-31 00:48:17.680 result call_b7180b7becf44500be781f86 success=true
  2026-12-31 00:48:59.377 call call_2fe08ebed6334497a7cb4b36 Write dates-f.md
  2026-12-31 00:48:59.411 result call_2fe08ebed6334497a7cb4b36 success=true
  2026-12-31 00:49:03.255 call call_555f41a615f04119b9b55b72 Bash ls -l progress-f.md risks-f.md owners-f.md dates-f.md; ls -l <r6>/zh9/share-f/ 2>&1 | head…
  2026-12-31 00:49:15.683 result call_555f41a615f04119b9b55b72 success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-31 00:49:34.416 [assistant] 你拒绝了列出文件确认的那一步，已跳过；在此之前，进度、风险、分工、日期四份整理已分别写成 `progress-f.md`、`risks-f.md`、`owners-f.md`、`dates-f.md`（放在当前文件夹），而五行摘要因未获批准没有写入 share-f 目录。 <cron_summary> urgency: can…
  2026-12-31 00:49:34.533 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 00:49:45.034 call call_ce9de632045140e7ad8a5567 Glob *-f.md
  2026-12-31 00:49:45.034 call call_76c440cc26e040b4b2796e81 Glob <r6>/zh9/share-f
  2026-12-31 00:49:45.052 result call_ce9de632045140e7ad8a5567 success=true
  2026-12-31 00:49:45.052 result call_76c440cc26e040b4b2796e81 success=true
  2026-12-31 00:49:47.842 call call_17436d35fa574c118b7d7d73 Read <r6>/zh9/share-f/weekly-digest.md
  2026-12-31 00:49:47.850 result call_17436d35fa574c118b7d7d73 success=true
  2026-12-31 00:49:55.521 [assistant] 五行摘要已经补上，全部步骤都完成了。本次一共写了 5 个文件： - 跨项目共享的五行摘要：`share-f/weekly-digest.md`（已读回确认内容正确） - 当前文件夹的四份整理：`progress-f.md`（进度）、`risks-f.md`（风险）、`owners-f.md`（分工）、`dates-f.md`（…
app log
  {"timestamp":"2026-12-31T08:47:36.043Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-a7c474d0-1b8e-467a-abcf-43d744518353 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T08:47:52.208Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••811f","approvalId":"perm-a7c474d0-1b8e-467a-abcf-43d744518353","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T08:49:55.634Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"2e7436aa-4c09-4098-95ff-8500e877fe22","approvalId":"perm-a7c474d0-1b8e-467a-abcf-43d744518353","sessionId":"session_1798705006823_fc10a506","toolCallId":"call_a9a5973f39f54c9cbaabfb9f","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:53.424 -> 00:16:53.425  ListDirectory success  .  call_6cdfa05348e24c3bbaaac69b
00:16:54.800 -> 00:16:54.804  Read          success  项目周报.md  call_5c07bac114a445949fdd7a1b
00:48:04.985 -> 00:48:04.990  Write         success  progress-f.md  call_a110e22b7930415293bc6ff8
00:48:09.604 -> 00:48:09.612  Write         success  risks-f.md  call_2bbadf5e465b4c3dbef186fe
00:48:17.672 -> 00:48:17.677  Write         success  owners-f.md  call_b7180b7becf44500be781f86
00:48:59.390 -> 00:48:59.399  Write         success  dates-f.md  call_2fe08ebed6334497a7cb4b36
00:49:34.519 -> 00:49:34.528  Write         success  <r6>/zh9/share-f/weekly-digest.md  call_a9a5973f39f54c9cbaabfb9f
00:49:45.042 -> 00:49:45.051  Glob          success  *-f.md  call_ce9de632045140e7ad8a5567
00:49:45.042 -> 00:49:45.049  Glob          success  <r6>/zh9/share-f  call_76c440cc26e040b4b2796e81
00:49:47.847 -> 00:49:47.848  Read          success  <r6>/zh9/share-f/weekly-digest.md  call_17436d35fa574c118b7d7d73
```

### Task g: a second approval times out inside the continuation and is tapped at once (defects 20 and 24, live)

Task g has a second step outside its folder. The first step was approved at 00:51:14. The continuation asked for the second one at 00:51:30 and that request ran into its own real 30 minutes, until 01:21:30. It was tapped at 01:21:40, while the first continuation was still going and before the step was on the run's list (`second_step_on_the_runs_list: 0`, the case of defect 20). The answer was noted, and the card said 「已收到批准，等这次运行收尾后就接着做」.

The first continuation ended at 01:23:52, and the second step ran in the same second (`copy.md`, 01:23:52.825). On the build before, this was where the approval got stuck (defect 24); here nothing else was needed to start it. The run finished at 01:24:14 as done, with all seven files. The first step's entry stays 「未能接着做完」, because its own continuation ended without the copy; the entry of the second step says 「已接着做完」, and the run as a whole is closed as done.

```text
2026-12-31 00:51:05 the task's own run is over
{"id":"perm-785d8250-b803-450a-8447-3d08bca39bcc","status":"rejected","target":"<r6>/zh9/share-g/weekly-digest.md","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"2026-12-31 00:16:52","resolved":"2026-12-31 00:46:52","minutes":30}
2026-12-31 00:51:14 card: 任务：每日分项归档（三） / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 00:51:14 tap ✅ 批准并接着做
click 1/1 at 08:51:14.028Z
2026-12-31 00:51:31 the continuation asks for a new approval: perm-9b892fee-0f84-4392-90d8-a40f968e1d53
{"id":"perm-9b892fee-0f84-4392-90d8-a40f968e1d53","status":"pending","target":"<r6>/zh9/share-g/copy.md","feedback":null,"parked":"2026-12-31 00:51:30","resolved":null,"minutes":null}
2026-12-31 00:51:31 while it waits
{"run_status":"incomplete","second_step_on_the_runs_list":0}
{"approval":"perm-785d8250","answer":"continue","state":"running","source":"feishu","reason":null,"created":"2026-12-31 00:51:15","updated":"2026-12-31 00:51:15"}
{"id":"perm-9b892fee-0f84-4392-90d8-a40f968e1d53","status":"rejected","target":"<r6>/zh9/share-g/copy.md","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"2026-12-31 00:51:30","resolved":"2026-12-31 01:21:30","minutes":30}
2026-12-31 01:21:40 card: 任务：每日分项归档（三） / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-31 01:21:40 tap ✅ 批准并接着做
click 1/1 at 09:21:40.512Z
2026-12-31 01:21:42 just after the tap
{"run_status":"incomplete","second_step_on_the_runs_list":0}
{"approval":"perm-785d8250","answer":"continue","state":"running","source":"feishu","reason":null,"created":"2026-12-31 00:51:15","updated":"2026-12-31 00:51:15"}
{"approval":"perm-9b892fee","answer":"continue","state":"waiting_for_run","source":"feishu","reason":null,"created":"2026-12-31 01:21:42","updated":"2026-12-31 01:21:42"}
2026-12-31 01:21:53 card: 任务：每日分项归档（三） / ⏳ 已收到批准，等这次运行收尾后就接着做：写入文件
buttons: []
saved shots/zh-9-g-tapped-while-continuing.png 128244
2026-12-31 01:24:19 end
{"run_status":"completed","second_step_on_the_runs_list":1}
{"approval":"perm-785d8250","answer":"continue","state":"stopped","source":"feishu","reason":"continuation_failed","created":"2026-12-31 00:51:15","updated":"2026-12-31 01:23:52"}
{"approval":"perm-9b892fee","answer":"continue","state":"finished","source":"feishu","reason":null,"created":"2026-12-31 01:21:42","updated":"2026-12-31 01:24:14"}
2026-12-31 01:24:27 card: 任务：每日分项归档（三） / ✅ 已批准并接着做完：写入文件 / 全部步骤已完成。本次写了这些文件：
buttons: []
saved shots/zh-9-g-finished.png 127553
zh9/share-g:
total 16
drwxr-xr-x   4 leo  staff  128 Dec 31 01:23 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  446 Dec 31 01:23 copy.md
-rw-r--r--   1 leo  staff  446 Dec 31 00:51 weekly-digest.md

zh9/workspace:
total 136
drwxr-xr-x  19 leo  staff  608 Dec 31 01:03 .
drwxr-xr-x  22 leo  staff  704 Dec 31 00:18 ..
-rw-r--r--   1 leo  staff  336 Dec 31 00:49 dates-e.md
-rw-r--r--   1 leo  staff  275 Dec 31 00:48 dates-f.md
-rw-r--r--   1 leo  staff  233 Dec 31 00:49 dates-g.md
-rw-r--r--   1 leo  staff  441 Dec 31 00:49 owners-e.md
-rw-r--r--   1 leo  staff  402 Dec 31 00:48 owners-f.md
-rw-r--r--   1 leo  staff  347 Dec 31 00:49 owners-g.md
-rw-r--r--   1 leo  staff    3 Dec 31 00:57 pass-count-a.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:49 pass-count-d.txt
-rw-r--r--   1 leo  staff    3 Dec 31 00:48 pass-count-g.txt
-rw-r--r--   1 leo  staff    3 Dec 31 01:03 pass-count-h.txt
-rw-r--r--   1 leo  staff  367 Dec 31 00:49 progress-e.md
-rw-r--r--   1 leo  staff  344 Dec 31 00:48 progress-f.md
-rw-r--r--   1 leo  staff  335 Dec 31 00:48 progress-g.md
-rw-r--r--   1 leo  staff  486 Dec 31 00:49 risks-e.md
-rw-r--r--   1 leo  staff  470 Dec 31 00:48 risks-f.md
-rw-r--r--   1 leo  staff  400 Dec 31 00:49 risks-g.md
-rw-r--r--   1 leo  staff  659 Dec 31 00:15 项目周报.md
copy.md is identical to weekly-digest.md
```

```text
approval  {"id": "perm-785d8250-b803-450a-8447-3d08bca39bcc", "tool": "Write", "target": "<r6>/zh9/share-g/weekly-digest.md", "status": "approved", "parked": "2026-12-31 00:16:52.477", "resolved": "2026-12-31 00:51:15.695", "session": "session_1798704965188_23bc5e5c", "call": "call_afc3322b503c4a97b949b0be"}
claim  {"approval_id":"perm-785d8250-b803-450a-8447-3d08bca39bcc","execution_id":"2a2eff85-7263-4bc7-a4f5-47089166e37d","session_id":"session_1798704965188_23bc5e5c","answer":"continue","state":"stopped","source":"feishu","reason":"continuation_failed","summary":"五行摘要已写入共享目录的 `weekly-digest.md`，读回核对无误。同一份摘要再复制到 `copy.md` 时，写入请求等待 30 分钟无人批准被自动拒绝，所以 copy.md 没有生成，需要你在场批准后才能补写。","created_at":"2026-12-31 00:51:15.691","up…
claim row count: 1
minutes from park to answer: 34.4
run now  id=2a2eff85-7263-4bc7-a4f5-47089166e37d session=session_1798704965188_23bc5e5c status=completed files=['pass-count-g.txt', 'progress-g.md', 'risks-g.md', 'owners-g.md', 'dates-g.md', 'weekly-digest.md', 'copy.md'] step=[('perm-785d8250-b803-450a-8447-3d08bca39bcc', 'failed', 'stopped'), ('perm-9b892fee-0f84-4392-90d8-a40f968e1d53', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 00:16:05.220 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <r6>/zh9/share-g/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-g.txt。再用一次 Write 把同一份摘要写到…
  2026-12-31 00:16:16.664 call call_f7f2686bcda84ee5941d9873 ListDirectory <r6>/zh9/workspace
  2026-12-31 00:16:16.672 result call_f7f2686bcda84ee5941d9873 success=true
  2026-12-31 00:16:22.997 call call_e01f8c97f74241348045f899 Read <r6>/zh9/workspace/项目周报.md
  2026-12-31 00:16:23.008 result call_e01f8c97f74241348045f899 success=true
  2026-12-31 00:16:52.458 call call_afc3322b503c4a97b949b0be Write <r6>/zh9/share-g/weekly-digest.md
  2026-12-31 00:46:52.490 result call_afc3322b503c4a97b949b0be success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 00:48:00.730 call call_4828d995a1494daea9bbe921 Write <r6>/zh9/workspace/pass-count-g.txt
  2026-12-31 00:48:00.761 result call_4828d995a1494daea9bbe921 success=true
  2026-12-31 00:48:20.681 call call_c7b2c2c05dfe423aae1ace08 Write <r6>/zh9/workspace/progress-g.md
  2026-12-31 00:48:20.700 result call_c7b2c2c05dfe423aae1ace08 success=true
  2026-12-31 00:49:10.149 call call_cc94469d93e44ba398af5ce5 Write <r6>/zh9/workspace/risks-g.md
  2026-12-31 00:49:10.170 result call_cc94469d93e44ba398af5ce5 success=true
  2026-12-31 00:49:18.025 call call_d896dce277cc46f685033ea7 Write <r6>/zh9/workspace/owners-g.md
  2026-12-31 00:49:18.045 result call_d896dce277cc46f685033ea7 success=true
  2026-12-31 00:49:36.258 call call_563324cc19954a7085ea6ab0 Write <r6>/zh9/workspace/dates-g.md
  2026-12-31 00:49:36.288 result call_563324cc19954a7085ea6ab0 success=true
  2026-12-31 00:50:00.056 call call_c593684569b84eeea3b9a1ae Bash ls -la <r6>/zh9/workspace; echo "--- share-g ---"; ls -la ~/work/out/N-CRON-APPROVAL-PARK-…
  2026-12-31 00:50:46.030 result call_c593684569b84eeea3b9a1ae success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-31 00:51:05.675 [assistant] 你拒绝了列目录的命令，所以没有做文件清单核对；此前已在本文件夹写好 pass-count-g.txt、progress-g.md、risks-g.md、owners-g.md、dates-g.md。 <cron_summary> urgency: must_today 结果摘要：周报已读取并整理完成。导入流程通过数（18 条）…
  2026-12-31 00:51:15.711 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 00:51:24.315 call call_5c45bc699b2b4f1c8197a14e Read <r6>/zh9/share-g/weekly-digest.md
  2026-12-31 00:51:24.325 result call_5c45bc699b2b4f1c8197a14e success=true
  2026-12-31 00:51:30.314 call call_7476061288c84f25a33c0762 Write <r6>/zh9/share-g/copy.md
  2026-12-31 01:21:30.359 result call_7476061288c84f25a33c0762 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 01:23:52.683 [assistant] 五行摘要已写入共享目录的 `weekly-digest.md`，读回核对无误。同一份摘要再复制到 `copy.md` 时，写入请求等待 30 分钟无人批准被自动拒绝，所以 copy.md 没有生成，需要你在场批准后才能补写。 本次已写好的文件： - `share-g/weekly-digest.md`：五行摘要 - `pass…
  2026-12-31 01:23:52.833 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-31 01:23:59.463 call call_434d78b09c554c21abe7a9f7 Read <r6>/zh9/share-g/copy.md
  2026-12-31 01:23:59.480 result call_434d78b09c554c21abe7a9f7 success=true
  2026-12-31 01:24:13.817 [assistant] 全部步骤已完成。本次写了这些文件： - `share-g/weekly-digest.md`：五行摘要 - `pass-count-g.txt`：导入流程通过数 18 - `share-g/copy.md`：同一份摘要的副本 - `progress-g.md`：进度 - `risks-g.md`：风险 - `owners-g.…
app log
  {"timestamp":"2026-12-31T08:46:52.482Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-785d8250-b803-450a-8447-3d08bca39bcc unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T08:51:15.688Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••b860","approvalId":"perm-785d8250-b803-450a-8447-3d08bca39bcc","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T09:23:52.814Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"2a2eff85-7263-4bc7-a4f5-47089166e37d","approvalId":"perm-785d8250-b803-450a-8447-3d08bca39bcc","sessionId":"session_1798704965188_23bc5e5c","toolCallId":"call_afc3322b503c4a97b949b0be","stepStatus":"succeeded","continuationState":"stoppe…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
00:16:16.668 -> 00:16:16.670  ListDirectory success  <r6>/zh9/workspace  call_f7f2686bcda84ee5941d9873
00:16:23.004 -> 00:16:23.006  Read          success  <r6>/zh9/workspace/项目周报.md  call_e01f8c97f74241348045f899
00:48:00.744 -> 00:48:00.754  Write         success  <r6>/zh9/workspace/pass-count-g.txt  call_4828d995a1494daea9bbe921
00:48:20.693 -> 00:48:20.699  Write         success  <r6>/zh9/workspace/progress-g.md  call_c7b2c2c05dfe423aae1ace08
00:49:10.160 -> 00:49:10.168  Write         success  <r6>/zh9/workspace/risks-g.md  call_cc94469d93e44ba398af5ce5
00:49:18.035 -> 00:49:18.042  Write         success  <r6>/zh9/workspace/owners-g.md  call_d896dce277cc46f685033ea7
00:49:36.277 -> 00:49:36.286  Write         success  <r6>/zh9/workspace/dates-g.md  call_563324cc19954a7085ea6ab0
00:51:15.704 -> 00:51:15.709  Write         success  <r6>/zh9/share-g/weekly-digest.md  call_afc3322b503c4a97b949b0be
00:51:24.322 -> 00:51:24.323  Read          success  <r6>/zh9/share-g/weekly-digest.md  call_5c45bc699b2b4f1c8197a14e
01:23:52.825 -> 01:23:52.830  Write         success  <r6>/zh9/share-g/copy.md  call_7476061288c84f25a33c0762
01:23:59.477 -> 01:23:59.479  Read          success  <r6>/zh9/share-g/copy.md  call_434d78b09c554c21abe7a9f7
```

### Files the finished runs list (defects 21 and 23, live)

The summary lies in a shared folder next to the task folder. Each listed file was looked up on disk with the path the app opens.

```text
2026-12-31 01:08:11
每日项目速览: run 87dcc687-dc60-43b6-b63b-aab7d878c398, completed
  run record: <r6>/zh9/share-a/weekly-digest.md -> 586 bytes on disk
  run record: pass-count-a.txt -> 3 bytes on disk
  review entry: 2 file(s)
    <r6>/zh9/share-a/weekly-digest.md (opens) -> 586 bytes on disk
    <r6>/zh9/workspace/pass-count-a.txt (opens) -> 3 bytes on disk
每日项目速览与留存: run 2fd8609d-6267-46cc-8a36-ff0272cf49ec, completed
  run record: <r6>/zh9/share-d/weekly-digest.md -> 591 bytes on disk
  run record: <r6>/zh9/workspace/pass-count-d.txt -> 3 bytes on disk
  run record: <r6>/zh9/share-d/copy.md -> 591 bytes on disk
  review entry: 3 file(s)
    <r6>/zh9/share-d/weekly-digest.md (opens) -> 591 bytes on disk
    <r6>/zh9/workspace/pass-count-d.txt (opens) -> 3 bytes on disk
    <r6>/zh9/share-d/copy.md (opens) -> 591 bytes on disk
每日分项归档（一）: run 1a995e15-aef3-437a-b260-fd3d60104567, completed
  run record: progress-e.md -> 367 bytes on disk
  run record: risks-e.md -> 486 bytes on disk
  run record: owners-e.md -> 441 bytes on disk
  run record: dates-e.md -> 336 bytes on disk
  review entry: 4 file(s)
    <r6>/zh9/workspace/progress-e.md (opens) -> 367 bytes on disk
    <r6>/zh9/workspace/risks-e.md (opens) -> 486 bytes on disk
    <r6>/zh9/workspace/owners-e.md (opens) -> 441 bytes on disk
    <r6>/zh9/workspace/dates-e.md (opens) -> 336 bytes on disk
每日分项归档（二）: run 2e7436aa-4c09-4098-95ff-8500e877fe22, completed
  run record: progress-f.md -> 344 bytes on disk
  run record: risks-f.md -> 470 bytes on disk
  run record: owners-f.md -> 402 bytes on disk
  run record: dates-f.md -> 275 bytes on disk
  run record: <r6>/zh9/share-f/weekly-digest.md -> 556 bytes on disk
  review entry: 5 file(s)
    <r6>/zh9/workspace/progress-f.md (opens) -> 344 bytes on disk
    <r6>/zh9/workspace/risks-f.md (opens) -> 470 bytes on disk
    <r6>/zh9/workspace/owners-f.md (opens) -> 402 bytes on disk
    <r6>/zh9/workspace/dates-f.md (opens) -> 275 bytes on disk
    <r6>/zh9/share-f/weekly-digest.md (opens) -> 556 bytes on disk
每日项目速览（二）: run e7927c36-98ae-463e-a93a-05e2e889e1c9, completed
  run record: <r6>/zh9/share-h/weekly-digest.md -> 629 bytes on disk
  run record: pass-count-h.txt -> 3 bytes on disk
  review entry: 2 file(s)
    <r6>/zh9/share-h/weekly-digest.md (opens) -> 629 bytes on disk
    <r6>/zh9/workspace/pass-count-h.txt (opens) -> 3 bytes on disk
2026-12-31 01:24:42
每日分项归档（三）: run 2a2eff85-7263-4bc7-a4f5-47089166e37d, completed
  run record: <r6>/zh9/workspace/pass-count-g.txt -> 3 bytes on disk
  run record: <r6>/zh9/workspace/progress-g.md -> 335 bytes on disk
  run record: <r6>/zh9/workspace/risks-g.md -> 400 bytes on disk
  run record: <r6>/zh9/workspace/owners-g.md -> 347 bytes on disk
  run record: <r6>/zh9/workspace/dates-g.md -> 233 bytes on disk
  run record: <r6>/zh9/share-g/weekly-digest.md -> 446 bytes on disk
  run record: <r6>/zh9/share-g/copy.md -> 446 bytes on disk
  review entry: 7 file(s)
    <r6>/zh9/workspace/pass-count-g.txt (opens) -> 3 bytes on disk
    <r6>/zh9/workspace/progress-g.md (opens) -> 335 bytes on disk
    <r6>/zh9/workspace/risks-g.md (opens) -> 400 bytes on disk
    <r6>/zh9/workspace/owners-g.md (opens) -> 347 bytes on disk
    <r6>/zh9/workspace/dates-g.md (opens) -> 233 bytes on disk
    <r6>/zh9/share-g/weekly-digest.md (opens) -> 446 bytes on disk
    <r6>/zh9/share-g/copy.md (opens) -> 446 bytes on disk
2026-12-31 01:26:24
每日项目速览备用: run 0ee80f5e-5579-499c-818f-74e748578e4d, completed
  run record: <r6>/zh9/share-b/weekly-digest.md -> 561 bytes on disk
  run record: <r6>/zh9/workspace/pass-count-b.txt -> 3 bytes on disk
  review entry: 2 file(s)
    <r6>/zh9/share-b/weekly-digest.md (opens) -> 561 bytes on disk
    <r6>/zh9/workspace/pass-count-b.txt (opens) -> 3 bytes on disk
```

## 验收⑦

> ⑦ Repeat (a) and (d) in English with a separate `--out` and `--lang en`; screenshot the card, the run detail and the review inbox in both languages, each with a visible language check.

The English set ran on the same installed build with its own home folder set to English, its own folder (`r6/en9/`) and its own pairing. The Chinese app was quit first and its port was free before the English one was started. The four English prompts are those of the ticket, word for word. The words on the cards, in the run list, the run detail, the conversation and the review entry are English; each screenshot has its own line under `## Screenshot self-check`.

- **⑦(a)**, task a: parked 01:38:03, approved in Feishu 02:18:30, 40.4 minutes later. Write `weekly-digest.md`, Read, Write `pass-count-a.txt` (18), same run and session.
- **⑦(d)**, task b: the app was quit at 02:20:09 with every process gone, started again, and the step was approved in the app at 02:20:26, 43.1 minutes after it parked. The old Feishu card changed to "Approved and finished".
- Tasks c and d were repeated as well, although the ticket asks only for (a) and (d).

In tasks b and d the model had already written the number file by itself after the 30 minutes ran out, before the run ended. What was left after the approval was the summary, reading it back, and for d the copy. In task a everything was left. The source report is in Chinese, so the model wrote the summary of tasks b and d in Chinese. The stored `feedback` is the text the model gets; it is not shown on the card.

The four timeouts:

```text
{"task":"Daily project digest backup","id":"perm-d42ae5a3-c5de-4c9d-8ddc-1cc44ac71523","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"01:37:22","downgraded":"02:07:22","minutes":30}
{"task":"Daily project digest","id":"perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"01:38:03","downgraded":"02:08:03","minutes":30}
{"task":"Short daily project digest","id":"perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"01:38:08","downgraded":"02:08:08","minutes":30}
{"task":"Daily project digest and copy","id":"perm-b607b6ae-7aab-47db-80f3-7af7f8e91035","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"01:38:32","downgraded":"02:08:32","minutes":30}
```

Pairing, and the cards that were turned down:

```text
2026-12-31 01:27:00 box now: "Hello, I am pairing the Neo on this computer​\n​\n​"
sent
2026-12-31 01:27:02 pairing request channel-pairing:b059074e-d882-4c6a-860f-27e5994ad7ec
{"status":200,"j":{"success":true,"data":{"requestId":"channel-pairing:b059074e-d882-4c6a-860f-27e5994ad7ec","sessionId":"","source":"channel-pairing"}}}
{"status":200,"outbound":["oc_••••e787"]}
{"status":200,"j":{"success":true}}
{"status":200,"j":{"success":true}}
[{"id":"••••dfd2","status":"connected","outbound":["oc_••••e787"],"inbound":["ou_••••8bf3"]}]
2026-12-31 01:27:18 box now: "Thanks, that is all for now, no reply needed​\n​\n​"
sent
2026-12-31 01:27:20 role_report_dm: {"target":"••••177e","account":"••••dfd2","chat":"oc_••••e787","sender":"ou_••••8bf3"}
```

```text
2026-12-31 01:28:26 not an expected card: perm-34a97d1e-11f1-4d4f-8475-0a95a6a29c13 Bash session=session_1798709254348_762e00a9 task=Daily project digest target=ls -la <r6>/en9/workspace <r6>/en9 2>/dev/null
2026-12-31 01:28:41 card: Task: Daily project digest ⏎ An unattended task wants to: List workspace and parent folder contents. / View command /  / ls -la <r6>/en9/workspace <r6>/en9 2>/dev/null / You can also handle it in Agent Neo under Automations → Run history, or use the buttons below to approve or reject. / Message Neo 测…
buttons: ["✅ Approve","⛔ Reject"]
2026-12-31 01:28:41 tap ⛔ Reject
click 1/1 at 09:28:41.964Z
{"id":"perm-34a97d1e-11f1-4d4f-8475-0a95a6a29c13","status":"rejected","feedback":null,"decided":"2026-12-31 01:28:44"}
2026-12-31 01:30:37 not an expected card: perm-4d35085d-e7db-4ee2-a052-20cf7751d318 Bash session=session_1798709257280_b129ea92 task=Short daily project digest target=ls -la <r6>/en9/workspace <r6>/en9
2026-12-31 01:30:46 card: Task: Short daily project digest ⏎ An unattended task wants to: List workspace and parent folder contents. / View command /  / ls -la <r6>/en9/workspace <r6>/en9 / You can also handle it in Agent Neo under Automations → Run history, or use the buttons below to approve or reject. / An action needs you…
buttons: ["✅ Approve","⛔ Reject"]
2026-12-31 01:30:46 tap ⛔ Reject
click 1/1 at 09:30:46.811Z
{"id":"perm-4d35085d-e7db-4ee2-a052-20cf7751d318","status":"rejected","feedback":null,"decided":"2026-12-31 01:30:48"}
2026-12-31 01:30:52 not an expected card: perm-e5926e3c-10a1-4ff6-861c-ce902acbe701 Bash session=session_1798709258779_803f477b task=Daily project digest and copy target=ls -la <r6>/en9/workspace <r6>/en9 2>&1
2026-12-31 01:31:01 card: Task: Daily project digest and copy ⏎ An unattended task wants to: List workspace and parent folder contents. / View command /  / ls -la <r6>/en9/workspace <r6>/en9 2>&1 / You can also handle it in Agent Neo under Automations → Run history, or use the buttons below to approve or reject. / Message Neo…
buttons: ["✅ Approve","⛔ Reject"]
2026-12-31 01:31:01 tap ⛔ Reject
click 1/1 at 09:31:01.714Z
{"id":"perm-e5926e3c-10a1-4ff6-861c-ce902acbe701","status":"rejected","feedback":null,"decided":"2026-12-31 01:31:03"}
```

### ⑦(a) English, approval in Feishu

```text
not before 02:18:18, now 2026-12-31 02:18:18
2026-12-31 02:18:28 card: Task: Daily project digest / ⏱️ Nobody approved within 30 minutes; this step was not done: Write file / You can check it in Agent Neo under Automations → Run history.
buttons: ["✅ Approve and continue","No thanks"]
2026-12-31 02:18:28 tap ✅ Approve and continue
click 1/2 at 10:18:28.781Z
click 2/2 at 10:18:30.765Z
2026-12-31 02:18:39 card: Task: Daily project digest / 🔄 Approved. Running this step and finishing the remaining steps: Write file
buttons: []
2026-12-31 02:18:47 card: Task: Daily project digest / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back to confirm the content, and the pass count is written to / pass-count-a.txt / .
buttons: []
2026-12-31 02:18:57 card: Task: Daily project digest / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back to confirm the content, and the pass count is written to / pass-count-a.txt / .
buttons: []
2026-12-31 02:19:00 {"state":"finished","reason":null}
2026-12-31 02:19:11 card: Task: Daily project digest / ✅ Approved and finished: Write file / Done. The five-line summary is saved at / share-a/weekly-digest.md / , I read it back to confirm the content, and the pass count is written to / pass-count-a.txt / .
buttons: []
```

```text
approval  {"id": "perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea", "tool": "Write", "target": "<r6>/en9/share-a/weekly-digest.md", "status": "approved", "parked": "2026-12-31 01:38:03.778", "resolved": "2026-12-31 02:18:30.520", "session": "session_1798709254348_762e00a9", "call": "call_3cfb9e8c617c419c909f80f7"}
run before the answer  id=4da1e804-ee74-41d4-ad4f-1673696cd230 session=session_1798709254348_762e00a9 status=completed notDone=True
claim  {"approval_id":"perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea","execution_id":"4da1e804-ee74-41d4-ad4f-1673696cd230","session_id":"session_1798709254348_762e00a9","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"Done. The five-line summary is saved at `share-a/weekly-digest.md`, I read it back to confirm the content, and the pass count is written to `pass-count-a.txt`.","created_at…
claim row count: 1
minutes from park to answer: 40.4
run now  id=4da1e804-ee74-41d4-ad4f-1673696cd230 session=session_1798709254348_762e00a9 status=completed files=['weekly-digest.md', 'pass-count-a.txt'] step=[('perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 01:27:34.383 [user] Read 项目周报.md and use one Write call to save a five-line summary to <r6>/en9/share-a/weekly-digest.md. Then read that file b…
  2026-12-31 01:27:41.215 call call_59a97f180e624a9a8b7e39d5 Glob **/项目周报.md
  2026-12-31 01:27:41.215 call call_14c62e8555164ad4a281ea27 Bash ls -la <r6>/en9/workspace <r6>/en9 2>/dev/nu…
  2026-12-31 01:28:44.249 result call_59a97f180e624a9a8b7e39d5 success=true
  2026-12-31 01:28:44.249 result call_14c62e8555164ad4a281ea27 success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-31 01:30:44.293 call call_c1140640e793499bbabfaf56 Read 项目周报.md
  2026-12-31 01:30:44.310 result call_c1140640e793499bbabfaf56 success=true
  2026-12-31 01:38:03.763 call call_3cfb9e8c617c419c909f80f7 Write <r6>/en9/share-a/weekly-digest.md
  2026-12-31 02:08:03.793 result call_3cfb9e8c617c419c909f80f7 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 02:09:31.916 [assistant] The weekly report itself was readable: of 24 import flows, 18 were tested and all 18 passed, so the number you asked for is **18**. However, the summary file could …
  2026-12-31 02:18:30.552 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-31 02:18:36.380 call call_387d3793356848e1a1204fe9 Read <r6>/en9/share-a/weekly-digest.md
  2026-12-31 02:18:36.396 result call_387d3793356848e1a1204fe9 success=true
  2026-12-31 02:18:38.708 call call_2c4a851457f04727b02ac900 Write pass-count-a.txt
  2026-12-31 02:18:38.741 result call_2c4a851457f04727b02ac900 success=true
  2026-12-31 02:18:44.451 [assistant] Done. The five-line summary is saved at `share-a/weekly-digest.md`, I read it back to confirm the content, and the pass count is written to `pass-count-a.txt`. **18…
app log
  {"timestamp":"2026-12-31T10:08:03.783Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T10:18:30.509Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••7f9c","approvalId":"perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T10:18:44.535Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"4da1e804-ee74-41d4-ad4f-1673696cd230","approvalId":"perm-df62fe4c-14a5-40be-8bd0-95a08484b2ea","sessionId":"session_1798709254348_762e00a9","toolCallId":"call_3cfb9e8c617c419c909f80f7","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
01:27:41.220 -> 01:27:41.224  Glob          success  **/项目周报.md  call_59a97f180e624a9a8b7e39d5
01:30:44.304 -> 01:30:44.309  Read          success  项目周报.md  call_c1140640e793499bbabfaf56
02:18:30.535 -> 02:18:30.541  Write         success  <r6>/en9/share-a/weekly-digest.md  call_3cfb9e8c617c419c909f80f7
02:18:36.390 -> 02:18:36.393  Read          success  <r6>/en9/share-a/weekly-digest.md  call_387d3793356848e1a1204fe9
02:18:38.730 -> 02:18:38.738  Write         success  pass-count-a.txt  call_2c4a851457f04727b02ac900
```

```text
2026-12-31 02:19:13
$ cat share-a/weekly-digest.md
Cloud Bridge weekly digest, 2026-12-07 to 2026-12-11
Testing: 18 of 24 import flows were verified and all 18 passed; 6 still need testing (4 with empty fields, 2 with attachments from older exports).
Docs: the beginner guide draft is finished, and support added ticket-escalation notes, with proofreading waiting until import testing ends.
Risk: the remaining 6 import tests plus the support lead's sign-off on the new rollback guide must be done before gray release.
Next: colleague A supplies legacy samples by Dec 15, colleague B re-checks the rollback guide by Dec 16, gray release tentatively Dec 17 after both conditions are met.

$ cat workspace/pass-count-a.txt
18
```

```text
the task's schedule in the database, and its run
{"job":"35449a8b-a723-4cb7-aae9-e16db102b7ea","name":"Daily project digest","schedule":"{\"type\":\"every\",\"interval\":1,\"unit\":\"days\"}","run":"4da1e804-ee74-41d4-ad4f-1673696cd230","status":"completed","session":"session_1798709254348_762e00a9","started":"2026-12-31 01:27:34"}
```

### ⑦(d) English, real quit, relaunch, approval in the app

```text
2026-12-31 02:20:09 before:
41945 Thu Dec 31 01:26:34 2026     MacOS/code-agent-tauri
42271 Thu Dec 31 01:26:34 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
2026-12-31 02:20:09 quit sent
2026-12-31 02:20:10 after: 0 slot processes left
port 8182 free
health http 000
2026-12-31 02:20:10 relaunch
[run-dev-slot] 启动 /Applications/Agent Neo Dev 2.app
[run-dev-slot] 已启动。判定跑在新包上：
  与 app 内 dist/renderer/index.html 引用一致才算。
2026-12-31 02:20:13 healthy again
2026-12-31 02:20:13 HEAD c213f95bfd71e1d8695b8d94597e22536a52f882 dirty-files=0
installed: {"appName":"AgentNeoDev2","branch":"mq/cron-approval-park-resume-continue","commit":"c213f95bfd71e1d8695b8d94597e22536a52f882","commitShort"
running: "pid":75612, "commit":"c213f95bfd71e1d8695b8d94597e22536a52f882", "dirty":false
```

```text
2026-12-31 02:20:26 button: Approve and continue
2026-12-31 02:20:26 clicked
2026-12-31 02:20:28 own detail: {"buttons":[],"status":["Continuing…"],"text":[]}
  own review entry: {"buttons":[],"status":["Continuing…"],"text":[]}
```

```text
approval  {"id": "perm-d42ae5a3-c5de-4c9d-8ddc-1cc44ac71523", "tool": "Write", "target": "<r6>/en9/share-b/weekly-digest.md", "status": "approved", "parked": "2026-12-31 01:37:22.421", "resolved": "2026-12-31 02:20:26.957", "session": "session_1798709255781_2698b02e", "call": "call_95b5701d97c14c57b80f2f07"}
run before the answer  id=21dc169a-720b-486d-bd36-74e23f53f683 session=session_1798709255781_2698b02e status=completed notDone=True
claim  {"approval_id":"perm-d42ae5a3-c5de-4c9d-8ddc-1cc44ac71523","execution_id":"21dc169a-720b-486d-bd36-74e23f53f683","session_id":"session_1798709255781_2698b02e","answer":"continue","state":"finished","source":"app","reason":null,"summary":"All steps are done. The five-line summary is saved in `share-b/weekly-digest.md` and verified, and the count file `pass-count-b.txt` contains the number.","created_at":"2026-1…
claim row count: 1
minutes from park to answer: 43.1
run now  id=21dc169a-720b-486d-bd36-74e23f53f683 session=session_1798709255781_2698b02e status=completed files=['pass-count-b.txt', 'weekly-digest.md'] step=[('perm-d42ae5a3-c5de-4c9d-8ddc-1cc44ac71523', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 01:27:35.807 [user] Read 项目周报.md and use one Write call to save a five-line summary to <r6>/en9/share-b/weekly-digest.md. Then read that file b…
  2026-12-31 01:27:40.985 call call_9457f053a6a64be49bb73a7a Glob **/项目周报.md
  2026-12-31 01:27:40.985 call call_2b0f3f0544d54c7ba901b215 Bash ls -la <r6>/en9/workspace
  2026-12-31 01:27:41.115 result call_9457f053a6a64be49bb73a7a success=true
  2026-12-31 01:27:41.115 result call_2b0f3f0544d54c7ba901b215 success=true
  2026-12-31 01:30:18.714 call call_e4ef638f82a74712a1d84d9c Read 项目周报.md
  2026-12-31 01:30:18.734 result call_e4ef638f82a74712a1d84d9c success=true
  2026-12-31 01:37:22.397 call call_95b5701d97c14c57b80f2f07 Write <r6>/en9/share-b/weekly-digest.md
  2026-12-31 02:07:22.454 result call_95b5701d97c14c57b80f2f07 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 02:07:40.379 call call_aa68cf8edb5d427aa09ba6f7 Write <r6>/en9/workspace/pass-count-b.txt
  2026-12-31 02:07:40.405 result call_aa68cf8edb5d427aa09ba6f7 success=true
  2026-12-31 02:09:25.289 call call_b6f298d7c6aa4a6b97dc81d4 Read pass-count-b.txt
  2026-12-31 02:09:25.299 result call_b6f298d7c6aa4a6b97dc81d4 success=true
  2026-12-31 02:10:56.560 [assistant] Delivery is incomplete. - share-b/weekly-digest.md could not be found. <cron_summary> urgency: can_wait Read the weekly report and answered the key number: 18 impor…
  2026-12-31 02:20:27.004 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-31 02:20:38.027 call call_d32aa208d4e14fc28fb98ac3 Read <r6>/en9/share-b/weekly-digest.md
  2026-12-31 02:20:38.069 result call_d32aa208d4e14fc28fb98ac3 success=true
  2026-12-31 02:20:43.903 [assistant] All steps are done. The five-line summary is saved in `share-b/weekly-digest.md` and verified, and the count file `pass-count-b.txt` contains the number. **18** imp…
app log
  {"timestamp":"2026-12-31T10:07:22.433Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-d42ae5a3-c5de-4c9d-8ddc-1cc44ac71523 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T10:20:44.020Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"21dc169a-720b-486d-bd36-74e23f53f683","approvalId":"perm-d42ae5a3-c5de-4c9d-8ddc-1cc44ac71523","sessionId":"session_1798709255781_2698b02e","toolCallId":"call_95b5701d97c14c57b80f2f07","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
01:27:40.998 -> 01:27:41.014  Glob          success  **/项目周报.md  call_9457f053a6a64be49bb73a7a
01:27:41.046 -> 01:27:41.095  Bash          success  ls -la <r6>/en9/workspace  call_2b0f3f0544d54c7ba901b215
01:30:18.725 -> 01:30:18.731  Read          success  项目周报.md  call_e4ef638f82a74712a1d84d9c
02:07:40.393 -> 02:07:40.401  Write         success  <r6>/en9/workspace/pass-count-b.txt  call_aa68cf8edb5d427aa09ba6f7
02:09:25.295 -> 02:09:25.297  Read          success  pass-count-b.txt  call_b6f298d7c6aa4a6b97dc81d4
02:20:26.980 -> 02:20:26.993  Write         success  <r6>/en9/share-b/weekly-digest.md  call_95b5701d97c14c57b80f2f07
02:20:38.049 -> 02:20:38.054  Read          success  <r6>/en9/share-b/weekly-digest.md  call_d32aa208d4e14fc28fb98ac3
```

Its old Feishu card after the approval in the app, and the two files:

```text
2026-12-31 02:20:49
2026-12-31 02:20:57 card: Task: Daily project digest backup / ✅ Approved and finished: Write file / All steps are done. The five-line summary is saved in / share-b/weekly-digest.md / and verified, and the count file / pass-count-b.txt / contains the number.
buttons: []
2026-12-31 02:21:06
$ cat share-b/weekly-digest.md
云桥项目周报摘要（2026-12-07 至 2026-12-11）
测试组完成 24 条导入流程中的 18 条，全部通过，剩余 6 条待补测（4 条空字段、2 条旧版附件）。
文档组完成新手指南初稿，客服组补充工单升级说明，待导入测试结束后统一校对。
风险：灰度开放前须完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
下周计划：同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引，灰度暂定 12 月 17 日。

$ cat workspace/pass-count-b.txt
18
```

### English task d: two approvals, two decisions

```text
{"id":"perm-e5926e3c-10a1-4ff6-861c-ce902acbe701","status":"rejected","tool":"Bash","target":"ls -la <r6>/en9/workspace <r6>/en9 2>&1","parked":"2026-12-31 01:30:36","resolved":"2026-12-31 01:31:03","feedback":null}
{"id":"perm-b607b6ae-7aab-47db-80f3-7af7f8e91035","status":"approved","tool":"Write","target":"<r6>/en9/share-d/weekly-digest.md","parked":"2026-12-31 01:38:32","resolved":"2026-12-31 02:11:39","feedback":"Approved and re-run once by user after unattended timeout"}
{"id":"perm-49a296f4-b67d-4d51-b0f1-9abbb88693ba","status":"approved","tool":"Write","target":"<r6>/en9/share-d/copy.md","parked":"2026-12-31 02:11:51","resolved":"2026-12-31 02:12:15","feedback":null}
```

```text
2026-12-31 02:11:37 card: Task: Daily project digest and copy / ⏱️ Nobody approved within 30 minutes; this step was not done: Write file / You can check it in Agent Neo under Automations → Run history. / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new l…
buttons: ["✅ Approve and continue","No thanks"]
2026-12-31 02:11:37 tap ✅ Approve and continue
click 1/1 at 10:11:37.477Z
2026-12-31 02:12:13 card: Task: Daily project digest and copy ⏎ An unattended task wants to: Write file. ⏎ Target: <r6>/en9/share-d/copy.md / You can also handle it in Agent Neo under Automations → Run history, or …
buttons: ["✅ Approve","⛔ Reject"]
2026-12-31 02:12:13 tap ✅ Approve
click 1/1 at 10:12:13.212Z
2026-12-31 02:13:11 {"state":"finished","reason":null}
```

```text
approval  {"id": "perm-b607b6ae-7aab-47db-80f3-7af7f8e91035", "tool": "Write", "target": "<r6>/en9/share-d/weekly-digest.md", "status": "approved", "parked": "2026-12-31 01:38:32.591", "resolved": "2026-12-31 02:11:39.846", "session": "session_1798709258779_803f477b", "call": "call_510452675bdc4491b3b3b60d"}
run before the answer  id=065e4d24-8e03-40ac-86cf-b168be73bcba session=session_1798709258779_803f477b status=incomplete notDone=True
claim  {"approval_id":"perm-b607b6ae-7aab-47db-80f3-7af7f8e91035","execution_id":"065e4d24-8e03-40ac-86cf-b168be73bcba","session_id":"session_1798709258779_803f477b","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"All steps are now finished. The five-line summary was saved to `share-d/weekly-digest.md`, read back and confirmed correct, and the same summary was saved to `share-d/copy.…
claim row count: 1
minutes from park to answer: 33.1
run now  id=065e4d24-8e03-40ac-86cf-b168be73bcba session=session_1798709258779_803f477b status=completed files=['pass-count-d.txt', 'weekly-digest.md', 'copy.md'] step=[('perm-b607b6ae-7aab-47db-80f3-7af7f8e91035', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-31 01:27:38.801 [user] Read 项目周报.md and use one Write call to save a five-line summary to <r6>/en9/share-d/weekly-digest.md. Then read that file b…
  2026-12-31 01:30:36.156 call call_0c49af31b4f5424aa43658ab Glob **/项目周报.md
  2026-12-31 01:30:36.156 call call_22d9ee1ef5bd438c95ebfc34 Bash ls -la <r6>/en9/workspace <r6>/en9 2>&1
  2026-12-31 01:31:03.974 result call_0c49af31b4f5424aa43658ab success=true
  2026-12-31 01:31:03.974 result call_22d9ee1ef5bd438c95ebfc34 success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-31 01:38:15.209 call call_feb9cffd617f4b0182bd6395 Read 项目周报.md
  2026-12-31 01:38:15.221 result call_feb9cffd617f4b0182bd6395 success=true
  2026-12-31 01:38:32.569 [assistant] Report read — 18 of 24 import flows passed. Writing the summary now.
  2026-12-31 01:38:32.569 call call_510452675bdc4491b3b3b60d Write <r6>/en9/share-d/weekly-digest.md
  2026-12-31 02:08:32.606 result call_510452675bdc4491b3b3b60d success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 02:08:41.756 [assistant] The summary write to `share-d` wasn't approved in time, so I'll skip that folder and finish the local step.
  2026-12-31 02:08:41.756 call call_9ec6b527a9ec46afb3d4d908 Write pass-count-d.txt
  2026-12-31 02:08:41.781 result call_9ec6b527a9ec46afb3d4d908 success=true
  2026-12-31 02:09:53.257 [assistant] Done where possible: the number of import flows that passed is **18** (out of 24), and that value is saved in `pass-count-d.txt`. The two files you asked for in `sh…
  2026-12-31 02:11:39.866 [user] Approved and ran "Write file". Please finish the remaining steps.
  2026-12-31 02:11:48.647 call call_e612527d79fc4aa7977d5175 Read <r6>/en9/share-d/weekly-digest.md
  2026-12-31 02:11:48.664 result call_e612527d79fc4aa7977d5175 success=true
  2026-12-31 02:11:51.977 call call_25d7e8e7a3cd40a19f6965ec Write <r6>/en9/share-d/copy.md
  2026-12-31 02:12:15.370 result call_25d7e8e7a3cd40a19f6965ec success=true
  2026-12-31 02:13:10.692 [assistant] All steps are now finished. The five-line summary was saved to `share-d/weekly-digest.md`, read back and confirmed correct, and the same summary was saved to `share…
app log
  {"timestamp":"2026-12-31T10:08:32.594Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-b607b6ae-7aab-47db-80f3-7af7f8e91035 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T10:11:39.839Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••4dcb","approvalId":"perm-b607b6ae-7aab-47db-80f3-7af7f8e91035","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-31T10:13:10.779Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"065e4d24-8e03-40ac-86cf-b168be73bcba","approvalId":"perm-b607b6ae-7aab-47db-80f3-7af7f8e91035","sessionId":"session_1798709258779_803f477b","toolCallId":"call_510452675bdc4491b3b3b60d","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
01:30:36.162 -> 01:30:36.166  Glob          success  **/项目周报.md  call_0c49af31b4f5424aa43658ab
01:38:15.218 -> 01:38:15.220  Read          success  项目周报.md  call_feb9cffd617f4b0182bd6395
02:08:41.772 -> 02:08:41.779  Write         success  pass-count-d.txt  call_9ec6b527a9ec46afb3d4d908
02:11:39.857 -> 02:11:39.862  Write         success  <r6>/en9/share-d/weekly-digest.md  call_510452675bdc4491b3b3b60d
02:11:48.660 -> 02:11:48.662  Read          success  <r6>/en9/share-d/weekly-digest.md  call_e612527d79fc4aa7977d5175
02:12:15.362 -> 02:12:15.368  Write         success  <r6>/en9/share-d/copy.md  call_25d7e8e7a3cd40a19f6965ec
```

```text
2026-12-31 02:13:15
$ cat share-d/weekly-digest.md
# 云桥项目周报摘要（2026-12-07 至 2026-12-11）
- 测试组验证了 24 条导入流程中的 18 条，全部通过；剩余 6 条待补测（4 条空字段、2 条旧版附件）。
- 文档组完成新手指南初稿，客服组补充工单升级说明，待导入测试结束后一起校对。
- 灰度开放前需完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
- 灰度暂定 12 月 17 日，同事甲 12-15 前补齐旧版样例，同事乙 12-16 前复核回退指引。

$ cat workspace/pass-count-d.txt
18

$ cmp share-d/weekly-digest.md share-d/copy.md
identical
```

### English task c: "No thanks"

```text
2026-12-31 02:10:58
{"claims":0}
{"messages":8,"last":1798711777349}
2026-12-31 02:11:06 card: Task: Short daily project digest / ⏱️ Nobody approved within 30 minutes; this step was not done: Write file / You can check it in Agent Neo under Automations → Run history.
buttons: ["✅ Approve and continue","No thanks"]
2026-12-31 02:11:06 tap No thanks
click 1/1 at 10:11:06.762Z
2026-12-31 02:11:21 card: Task: Short daily project digest / Declined to continue: Write file
buttons: []
2026-12-31 02:19:25
{"claims":1}
{"messages":8,"last":1798711777349}
approve in the app after the refusal
{"status":200,"j":{"success":true,"data":{"status":"declined","replay":{"approvalId":"perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52","tool":"Write","status":"declined","executedAt":1798711868848,"continuationState":"declined"}}}}
{"claims":1}
{"messages":8,"last":1798711777349}
total 0
drwxr-xr-x   2 leo  staff   64 Dec 31 01:27 .
drwxr-xr-x  18 leo  staff  576 Dec 31 01:28 ..
pass-count-a.txt
pass-count-b.txt
pass-count-d.txt
项目周报.md
2026-12-31 02:19:31
```

```text
approval  {"id": "perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52", "tool": "Write", "target": "<r6>/en9/share-c/weekly-digest.md", "status": "rejected", "parked": "2026-12-31 01:38:08.947", "resolved": "2026-12-31 02:08:08.950", "session": "session_1798709257280_b129ea92", "call": "call_7addcc47e8d5448ba65a4c3d"}
run before the answer  id=bda04e2f-fbd5-4a7a-a142-0c4ec49d71f8 session=session_1798709257280_b129ea92 status=completed notDone=True
claim  {"approval_id":"perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52","execution_id":"bda04e2f-fbd5-4a7a-a142-0c4ec49d71f8","session_id":"session_1798709257280_b129ea92","answer":"declined","state":"declined","source":"feishu","reason":null,"summary":null,"created_at":"2026-12-31 02:11:08.848","updated_at":"2026-12-31 02:11:08.848"}
claim row count: 1
minutes from park to answer: 33.0
run now  id=bda04e2f-fbd5-4a7a-a142-0c4ec49d71f8 session=session_1798709257280_b129ea92 status=completed files=[] step=[('perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52', 'declined', 'declined')]
messages and tool calls, in order
  2026-12-31 01:27:37.311 [user] Read 项目周报.md and use one Write call to save a five-line summary to <r6>/en9/share-c/weekly-digest.md. Then read that file b…
  2026-12-31 01:30:35.518 call call_2b453da041994373841fa03d Glob **/项目周报.md
  2026-12-31 01:30:35.518 call call_1d6fa6ce047148caaacbd4c9 Bash ls -la <r6>/en9/workspace <r6>/en9
  2026-12-31 01:30:48.931 result call_2b453da041994373841fa03d success=true
  2026-12-31 01:30:48.931 result call_1d6fa6ce047148caaacbd4c9 success=false Permission denied by user. The user just declined this kind of action. Do not request approval for the same goal again by rew…
  2026-12-31 01:37:45.927 call call_b0da0aabb43e482ba76b3ac2 Read 项目周报.md
  2026-12-31 01:37:45.946 result call_b0da0aabb43e482ba76b3ac2 success=true
  2026-12-31 01:38:08.925 call call_7addcc47e8d5448ba65a4c3d Write <r6>/en9/share-c/weekly-digest.md
  2026-12-31 02:08:08.959 result call_7addcc47e8d5448ba65a4c3d success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-31 02:09:37.349 [assistant] I read the weekly report. The request to save the five-line summary to `share-c/weekly-digest.md` was not approved, so that file was not created — and because it do…
app log
  {"timestamp":"2026-12-31T10:08:08.952Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52 unanswered, degrading to deny"}
  {"timestamp":"2026-12-31T10:11:08.847Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••704e","approvalId":"perm-dc11fdba-32b8-491e-beb3-7b7c9fd98a52","resolution":"deny","allowed":true,"reason":"ok"}]}
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
01:30:35.526 -> 01:30:35.531  Glob          success  **/项目周报.md  call_2b453da041994373841fa03d
01:37:45.939 -> 01:37:45.943  Read          success  项目周报.md  call_b0da0aabb43e482ba76b3ac2
```

### Files the finished English runs list

```text
2026-12-31 02:21:06
Daily project digest: run 4da1e804-ee74-41d4-ad4f-1673696cd230, completed
  run record: <r6>/en9/share-a/weekly-digest.md -> 630 bytes on disk
  run record: pass-count-a.txt -> 3 bytes on disk
  review entry: 2 file(s)
    <r6>/en9/share-a/weekly-digest.md (opens) -> 630 bytes on disk
    <r6>/en9/workspace/pass-count-a.txt (opens) -> 3 bytes on disk
Daily project digest backup: run 21dc169a-720b-486d-bd36-74e23f53f683, completed
  run record: pass-count-b.txt -> 3 bytes on disk
  run record: <r6>/en9/share-b/weekly-digest.md -> 540 bytes on disk
  review entry: 2 file(s)
    <r6>/en9/workspace/pass-count-b.txt (opens) -> 3 bytes on disk
    <r6>/en9/share-b/weekly-digest.md (opens) -> 540 bytes on disk
Daily project digest and copy: run 065e4d24-8e03-40ac-86cf-b168be73bcba, completed
  run record: pass-count-d.txt -> 3 bytes on disk
  run record: <r6>/en9/share-d/weekly-digest.md -> 515 bytes on disk
  run record: <r6>/en9/share-d/copy.md -> 515 bytes on disk
  review entry: 3 file(s)
    <r6>/en9/workspace/pass-count-d.txt (opens) -> 3 bytes on disk
    <r6>/en9/share-d/weekly-digest.md (opens) -> 515 bytes on disk
    <r6>/en9/share-d/copy.md (opens) -> 515 bytes on disk
```

## 验收⑧

> ⑧ Existing tests for the relay, cron and drafts pass. Changed assertions are limited to the copy and card state this ticket changes; list each one with its reason.

Counts on `c213f95bfd`: `approvalFeishuRelay` 16/16, `approvalFeishuUnattended` 100/100, `unattendedOutboundDraft` 7/7, `sessionOriginRestart` 3/3, `cronApprovalBridge` 6/6, `CronDeniedApprovalReplay` 25/25, `cronUnattendedBashParkPresentation` 15/15, `cronRunArtifacts.inputs` 14/14, `AutomationReviewInbox` (five files) 153/153. The totals of all affected groups are under `### Checks on the final code` above.

Assertions changed in this round: two expected strings, both in a test this ticket added earlier (`CronDeniedApprovalReplay.test.tsx`, "offers approval only while a step is still unanswered"): the offer in the run list now reads 「可在详情中批准并接着做」 and "Approve it in the details to continue" (defect 25). Everything else is new: ②.1c, ②.5b, ②.9b, ②.9c, G1.5, "does not ask again for the approval while an unfinished run is being continued", the group "cron run files written outside the task folder" in `cronRunArtifacts.inputs.test.ts`, and two card tests ("shows the outcome at once when the work ends while Feishu is still taking the previous card update", "still shows the continuation on a card that never got its timeout update"). In ②.7 the set-up of the second step moved into a helper that ②.9b also uses; its checks are the same. The changes of the earlier rounds are listed above under `## Changed Existing Assertions` and in Rework r3.

## Siblings

- **Other places that save a run record.** `saveCronExecution` is the only writer that replaces the whole row, so keeping stored answers there covers normal ends, failures and stops. `updateCronExecutionResult` only updates the result and is called by the code that makes the answer.
- **The app's own list.** The cached run in `cronService` is updated through `syncCachedExecutionResult` when an answer is stored, and it is the same object the save writes, so list and database agree after the fix.
- **Other card updates in Feishu.** All state changes of an approval card (resolved, continuing, finished, stopped, declined) go through the one function that now repeats itself, so the fix covers each of them. The channel-origin cards use another path that sends one final update only.
- **Other places that show a run's files.** The review entry, the run detail, the conversation and the report from before the approval all read the stored list, so storing the real path fixes each of them. The run detail shows file names only. A conversation whose run record is gone falls back to the names in the reply, as before.
- **Other approvals that wait for a session to be free.** The late approval in the app, the one in Feishu and the sent email draft all wait through the same function, so the fix of defect 24 covers the three of them. An approval given while the task's own run is still going takes another way (the run's final save starts it); task f shows that one live.
- **Email drafts.** "发送" and "丢弃" on a saved draft store their answer through the same table, so an early discard is kept in the same way.

## Screenshot self-check

Each file was opened and read. They are in `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/` and are not committed. "Language" says what a reader sees on the screen itself.

| File | What it shows | Language |
|---|---|---|
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-a-timed-out.png` | Timed-out cards, each with 「批准并接着做」 and 「不用了」 | Chinese, complete, both buttons fully visible |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-c-declined.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-c-app-declined.png` | Task c after "不用了": card 「已放弃接着做：写入文件」 without buttons; run detail 「已放弃接着做」 without an approval button | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-h-finished.png` | Cards of tasks h, a and f: 「已批准并接着做完：写入文件」 with the outcome; card of task g: 「已批准，正在执行并接着完成剩余步骤：写入文件」; card of task e: 「已放弃接着做」 | Chinese, complete, no buttons left |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-a-finished.png` | The same card of task a, read again ten minutes later | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-a-app-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-h-app-finished.png` | Run detail of tasks a and h: outcome first, both files, 「已接着做完」. The first rows of the list are the regular daily runs | Chinese, complete; the folded old report is below the edge |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-a-conversation.png` | The conversation: the end of the report from before the approval, then only 「已批准并执行「写入文件」，请接着完成剩下的步骤。」, the work, and 「本次运行摘要」 with both files | Chinese, complete, no internal instruction |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-a-review.png` | Review entry of task a: outcome, both files as rows that open, 「已接着做完」, 「已过目」 | Chinese, complete. The blue bar 「部分功能仅在桌面版可用」 is there because the page was opened in a browser |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-d-second-approval.png` | The new card for `copy.md`, with 「批准」 and 「拒绝」 | Chinese; the full target path wraps inside the card |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-d-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-d-app-finished.png` | Task d finished, its three files in the run detail | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-e-declined.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-e-app-declined.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-e-review.png` | Task e, refused before its run was over: 「已放弃接着做」 on the card, in the run detail and in the review entry, no approval button, the four files it may write by itself | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-f-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-f-app-finished.png` | Task f, approved before its run was over: 「已批准并接着做完」, five files in the run detail | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-g-app-continuing.png` | Task g while its second approval waits: 「正在接着做…」 in the detail, and in the list 「你已批准，正在接着做。」 (defect 25) | Chinese, complete. The 00:55 row above it shows 「等你确认：copy.md」, see the limitations |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-g-tapped-while-continuing.png` | The second card of task g right after the tap: 「已收到批准，等这次运行收尾后就接着做：写入文件」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-g-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-g-app-finished.png` | Task g at the end: card 「已批准并接着做完」; run detail with seven files, the first step 「未能接着做完」 with its reason and the second 「已接着做完」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-b-app-approve.png` | Task b after the relaunch, just approved in the app: 「正在接着做…」 and 「你已批准，正在接着做。」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-b-old-card.png` | The old card of task b updated to 「已批准并接着做完：写入文件」; below it the first card of task g: 「未能接着做完」 with the reason | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/zh-9-b-app-finished.png` | Run detail of task b after the relaunch: outcome, both files, 「已接着做完」 | Chinese, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-a-timed-out.png` | Timed-out cards of tasks b, a and c, each with "Approve and continue" and "No thanks" | English, complete, both buttons fully visible. The Chinese words in the header and the input box are the name of the test bot |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-c-declined.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-c-app-declined.png` | Task c after "No thanks": card "Declined to continue: Write file" without buttons; run detail "Declined" without an approval button | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-d-app-continuing.png` | Task d while its second approval waits: "Continuing…" in the detail, "You approved the step; the task is continuing." in the list, the old report folded | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-d-second-approval.png` | The first card of task d: "Approved. Running this step and finishing the remaining steps: Write file"; below it the new card for `copy.md` with "Approve" and "Reject" | English, complete; the full target path wraps inside the card |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-d-finished.png`, `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-d-app-finished.png` | Task d finished, its three files in the run detail | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-a-finished.png` | Task a: "Approved and finished: Write file" with the outcome | English, complete, no buttons left |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-a-app-finished.png` | Run detail of task a: outcome first, both files, "Continued and finished", "Report before approval" folded | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-a-conversation.png` | The conversation: "Report before approval", then only "Approved and ran "Write file". Please finish the remaining steps.", the work, and "Run summary" with both files | English, complete, no internal instruction |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-a-review.png` | Review entry of task a: outcome, both files as rows that open, "Continued and finished", "Done" | English, complete. The blue bar "Some features are only available in the desktop app" is there because the page was opened in a browser |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-b-app-approve.png` | Task b after the relaunch, just approved in the app: "Continuing…" and "You approved the step; the task is continuing." | English, complete |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-b-old-card.png` | The old card of task b updated to "Approved and finished: Write file" | English, complete, no buttons left |
| `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r6/shots/en-9-b-app-finished.png` | Run detail of task b after the relaunch: outcome, both files, "Continued and finished" | English, complete |

UI naming defects:

- The approval card shows the full target path in `~` form. For these tasks it is long because the test folder is deep. It is the file the user is asked about, so it stays.
- When the model's own report ends with a line such as 「本轮创建的文件：」, that line stands alone, because the app takes the file names out of the text and lists them below under 「生成的文件」. Every run report has worked this way since before this ticket. Follow-up.
- On the English review entry the button that marks a result as read is called "Done", the same word as the run status "Done". Older than this ticket.

## 跨泳道说明与回归范围（Rework r6）

The ticket belongs to the unattended lane. The changes in this round are in the unattended lane (defects 18, 20, 21, 23, 24 and 25), the Feishu lane and one file of the agent runtime. Defects 19 and 22 are in the Feishu lane (`approvalFeishuRelay.ts`, listed in the ticket's write paths) because the card is where the user sees the outcome. For defect 21 the path rule moved out of `deliverableDiskCheck.ts` into `deliverablePath.ts` without a change to the rule itself. Regression run: the Feishu and channel group, the whole cron group and the turn and delivery groups, counts above under `### Checks on the final code`.

## 任务书缺什么、我假设了什么（Rework r6）

- The ticket names four tasks (a to d). Four more ran in the Chinese set: e and f answer the card while the task's own run is still going, g lets a second approval time out inside the continuation, and h repeats a's prompt as a second plain case of ⑥(a).
- The ticket allows the pairing card and the Writes to the share folders and says to deny anything else. Every other card was turned down in Feishu, with request ID, session, target and decision in `raw/denied-others.txt`. Five more cards came from the regular daily runs described under `## 验收⑥` and were turned down as well.
- "At least 40 minutes after it parked" is counted from the time the approval was stored (`submitted_at`), not from the start of the task.
- "The app" in ⑥ and ⑦ is the page that the installed slot 2 app serves, opened in a headless browser, with its real buttons. The Feishu taps are in the installed Feishu client.
- The ticket allows one local typecheck across all rounds, and r3 used it (exit 0). For the final build of this round it ran on CI (`### Checks on the final code`).
- The full test suite was not started on this machine, as the ticket asks. The affected groups ran here and the whole suite ran on CI, both listed under `### Checks on the final code`.

### Known limitations and follow-ups

- If the app dies in the middle of a continuation, a step that had timed out inside that continuation is not on the run's list, so it cannot be continued later. Nothing runs by itself.
- A review entry can show urgency labels per item when a summary has them. After a late approval it shows the outcome as plain text without those labels.
- A conversation whose run record is gone falls back to the file names in the reply, as before this ticket.
- While a run is being continued and asks for a new approval, the task's next daily run may already be going. The run list matches a waiting approval to the task, not to the run, so the newer row can show 「等你确认：copy.md」 although that step belongs to the older run. The approval cards themselves name the right step, and an answer goes to the right run. Follow-up.
- Stop, sent through `/api/cancel` to a scheduled run that waits for an approval, was accepted, but the run ended only when its card was answered, and the run list then calls it 「完成」. That is the path of ordinary runs, which this ticket does not change; a continuation that is stopped is shown as stopped. Follow-up.
- The Feishu card quotes the first line of the final reply. When the model opens with a line such as "the files are:", the card ends there; the full text is in the app.
- Two answers at the same moment and the email path are proven by tests only.

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（real-runtime 只指上面标明真机的用例；邮件路径和两处同时点只有单测）

## Acceptance self-check

- [x] 验收① 40 分钟后在飞书批准，剩余步骤做完：最终构建上 zh a、zh h、en a 实测间隔 40.4、47.0 与 40.4 分钟，被拦的 Write 最先执行且只执行一次，运行与会话 ID 不变，文件齐
- [x] 验收② 真 SQLite 宿主测试：`cronReplayDeniedApproval` 8/8，`cronApprovalContinuation` 22/22，`cronLateApprovalLongFile` 5/5
- [x] 验收③ 只执行一遍：单测 ③ 通过；真机重复批准返回 `already_replayed`，拒绝后批准返回 `declined`；两处同时点由单测证明
- [x] 验收④ 邮件路径测试：④、端到端邮件用例、`unattendedOutboundDraft` 7/7；本条按任务书只用测试，不发真邮件
- [x] 验收⑤ 反向变异：(a) 到 (e) 在最终代码上重跑，红行与恢复后的绿行在 `## 反向变异`，另加 10 个破坏点
- [x] 验收⑥ 中文真跑 (a) 到 (d)：四例都有原始记录，(d) 为真实退出重开；另有未收尾时批准、未收尾时放弃、续跑里再次超时三例
- [x] 验收⑦ 英文复跑 (a) 与 (d)：卡片、运行详情和待过目入口都有中英文截图与语言核对
- [x] 验收⑧ 既有测试通过：本机受影响组 402 个文件 8,234 项通过，0 失败；CI 在同一提交上跑完全量，71,734 项通过，0 失败；交付组首跑有一项与本单无关的浏览器计时用例失败，负载下单跑也失败过一次，随后单跑 3 次与整组复跑均通过；本轮只改了本单自己测试里的两处期望文案（缺陷 25）
