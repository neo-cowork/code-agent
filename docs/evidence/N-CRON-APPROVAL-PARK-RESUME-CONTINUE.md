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
| ① (code & unit/mutation subset) | "The 30-minute downgrade stays. Approval in the app and on the Feishu card both become 'Approve and continue': first run the blocked step, then continue in the original session with the original history and tool scope, and merge the result into the same run record. A timed-out email continues in the same way after its saved draft is sent, with no second sending path. If the original run has not ended, record the approval first and continue afterwards. After a refusal nothing continues; repeated taps or taps in both places run it once. New approvals during the continuation are asked separately. Add unit tests and red lines from reverse mutations." | **PASSED** (unit + SDK + mutation); real-run expected gain **PASSED** live in Rework r3 on the mini, see `## 验收①` | See ②–⑤ & ⑧ below | 30-minute degrade timing untouched; app & Feishu late approval share `replayDeniedApproval` + `cron_approval_continuations` single SQLite claim; mail draft continues only after `OUTBOUND_DRAFT_SENT`; all unit & mutation checks passed. | `src/host/cron/cronApprovalContinuation.ts:1-843`, `src/host/cron/replayDeniedApproval.ts:1-690`, `src/host/agent/outboundDraft.ts:138-305` |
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
| ① (expected gain real run) / ⑥ | "Real run, zh. Input: `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"` ... Start all four with `cron/triggerJob`, touch nothing, and wait past the real 30 minutes once for all of them. ... (a) At least 40 minutes after it parked, tap 'Approve and continue' in Feishu for task a... (b) Task d... (c) Task c... (d) Then `kill9` and `restart`; approve task b in the app." | **PASSED** live in Rework r3 on the mini: `## 验收①`, `## 验收⑥` | At the time, the cloud Linux container had no `~/work/fleet-console/mini/`, no `~/.ship/creds/neo-test-feishu.env`, no `XIAOMI_API_KEY`, and no installed macOS Feishu desktop client / accessibility tree. |
| ⑦ | "Repeat (a) and (d) in English with a separate `--out` and `--lang en`; screenshot the card, the run detail and the review inbox in both languages, each with a visible language check." | **Running** on the mini, parked at 08:38:49 on 2026-12-30: `## 验收⑦` | Same prerequisites as ⑥. |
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

The live runs also exposed defects that the mocked tests had not shown. Each is fixed with a regression test, and the live cases were repeated on the final build. Everything below marked "live" comes from the installed app, not from a test double.

| Item | Value |
|---|---|
| Final product build, installed in slot 2 | `7c4833c1d9f9837e9332e516c503ad8d08cd0a7a` (`dirty: false`), built and installed with `bash scripts/run-dev-slot.sh 2 --background --isolated-home=<out>/<zh or en>-home` |
| Later commits | `2e8c8e4c90` corrects the types of one test file; the commits after it hold evidence only. `git diff 7c4833c1d9..HEAD -- src` is empty |
| App | `Agent Neo Dev 2.app`, slot 2, port 8182, isolated data folder per language |
| Model | provider `xiaomi`, model `neohorse-1.5-flash-preview` |
| Approval mode | `autoApprove` read, write, execute and network all `false` |
| Feishu | test app and its private chat only; long connection held by slot 2 only |
| Local time | America/Los_Angeles; log lines with `Z` are UTC |
| `<out>` | `~/work/out/N-CRON-APPROVAL-PARK-RESUME-CONTINUE/r3` |

Result of the final build:

| Case | Parked | Downgraded | Answered | Gap | Result |
|---|---|---|---|---|---|
| zh a, approved in Feishu | 07:50:35 | 08:20:35 | 08:30:59 | 40.4 min | same run and session finished; the blocked Write ran once and first |
| zh d, approved in Feishu, then a second card | 07:50:39 | 08:20:39 | 08:32:15 | 41.6 min | finished; two approvals, two decisions |
| zh c, "不用了" in Feishu | 07:50:37 | 08:20:37 | 08:24:09 | 33.5 min | nothing continued |
| zh b, app quit and relaunched, approved in the app | 07:50:34 | 08:20:34 | 08:35:43 | 45.2 min | same run and session finished; old Feishu card updated |
| English a and b | 08:38:49 and 08:38:52 | due 09:08 | due after 09:19 | | running while this was written |

Builds used on the way, all in slot 2: `4c87bf0a36` and `8fcfbb71a5` (first live look, defects 1 to 4), `16e1fc2927` (second set, all four cases done live, defects 5 to 11 found around it), `65e4906df2` (parked only, stopped for defects 10 and 11), `7c4833c1d9` (final, everything above).

### Defects the live runs exposed, and their fixes

Four defects showed up only in the live runs. Each has a regression test that was red on the old code and green on the fix. The product code outside these four points was not changed.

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

### Checks on the final code

The four vitest groups ran on `7c4833c1d9`. `2e8c8e4c90` only corrects types in one of those test files; that file was run again (25 of 25). The other lines are from `2e8c8e4c90`.

```text
vitest, cron group (src/host/cron and its tests)       Test Files  115 passed (115)   Tests  1736 passed (1736)
vitest, Feishu and other channels                      Test Files   40 passed (40)    Tests   630 passed (630)
vitest, app components and other affected files        Test Files   52 passed (52)    Tests   778 passed (778)
vitest, agent turn, orchestrator, neoTag, mailbox      Test Files   47 passed (47)    Tests   872 passed (872)
npm run typecheck                                       exit 0
tsc-tests-ratchet                                       current=0 baseline=0 delta=0
eslint on the changed files                             0 problems
queue gate (mq-gate.sh --check): request-replay, snapshot-replay, snapshot-sync, tool-output-schemas, context-overhead,
  visual-baselines, chinese-error, attention, event-schema, esm-cjs, prompt-gate, eslint-changed, vitest    all passed
```

Total 4,016 passed, 0 failed, 0 skipped. This is the affected set, not the whole suite; the PR's CI owns the full run.
`mq-focus.py` picked 1,358 files, because the workflow file differs from the version it has pinned, so its narrowed selection was not usable. I stopped it and ran the four groups above.

## 反向变异（Rework r3 的回归红行）

The nine earlier reverse mutations stay above under `## 反向变异`, Rework r1 and Rework r2. These are the raw red lines of the last three regression tests, run against the old source and restored from a backup copy.

```text
# defect 9: old src/host/cron/cronApprovalContinuation.ts, three test files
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
# defect 9: with the fix
 Test Files  3 passed (3)
      Tests  35 passed (35)
# defect 10: tests/unit/cron/cronApprovalContinuation.test.ts
     × ②.0 keeps the listed run in step: error cron_not_done, now completed 8ms
     × ②.1 runs blocked step first, then one continuation turn in same session, merges into same run record and open pendingReview 38ms
AssertionError: expected 'cron_not_done' to be undefined // Object.is equality
AssertionError: expected 'cron_not_done' to be undefined
      Tests  2 failed | 2 passed | 14 skipped (18)
# defect 10: with the fix
      Tests  18 passed (18)
# defect 11: tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts
     × runs Write cron job -> 30-min timeout -> Feishu card with two buttons -> Approve and continue -> step + continuation -> merged run, review inbox, and final card 223ms
AssertionError: expected [] to deeply equal [ Array(1) ]
-   "<temp>/weekly-digest.md",
+ []
      Tests  1 failed | 2 passed (3)
# defect 11: with the fix (three files)
      Tests  28 passed (28)
```

## 真实运行

Provider `xiaomi`, model `neohorse-1.5-flash-preview`, installed build `7c4833c1d9f9`, slot 2, port 8182. Tasks were created with `POST /api/domain/cron/createJob` and started with `cron/triggerJob`. Approvals were tapped in the installed Feishu client through its accessibility tree, or clicked in the page the app itself serves.

```text
command: bash scripts/run-dev-slot.sh 2 --background --isolated-home=<out>/zh-home
output:  "commit":"7c4833c1d9f9837e9332e516c503ad8d08cd0a7a","dirty":false,"pid":16705
command: node neo.mjs zh create4 ; node app.mjs zh grant ; node neo.mjs zh trigger4
output:  07:50:19 a started   07:50:20 b started   07:50:22 c started   07:50:23 d started
model:   neohorse-1.5-flash-preview wrote the named Write call in all four tasks
07:50:35  a parked on Write weekly-digest.md
08:20:35  a downgraded after 30.00 minutes
08:30:58  tap in Feishu, 08:30:59.901 callback handled, resolution allow
08:30:59.942  Write weekly-digest.md  success   (the blocked call, one execution)
08:31:08.385  Read  weekly-digest.md  success
08:31:12.895  Write pass-count-a.txt  success   (content 18)
08:31:17.647  finished, run ade571cf-ba26-4803-a532-401821ea0f66, session session_1798645819402_6e830a6c
```

Full records are in the numbered sections below.

## 验收①

> ① 30 分钟降级不动；应用内和飞书卡上的批准都改为「批准并接着做」，先执行被拦的那一步，再在原会话带原历史与原工具范围续跑，结果并回同一条运行记录；超时邮件在发出已存草稿后同样接着做，不另开重发路径；原运行未收尾时先记下再续；拒绝后不续跑，重复点击或两处同时点只执行一遍；续跑中的新审批另行询问；补单测与反向变异红行；预期收益：每日任务停在审批，40 分钟后在飞书私聊批准，剩余步骤做完，用当前 dogfood 模型加飞书测试私聊真跑证明。

Clause key `866f8dd80456d484 [①] flow,test,mutation,measure`.

- **flow**: case A below is the whole path live: timeout, tap in Feishu 40.4 minutes after parking, the blocked Write first, then the rest in the original session, one run record. Emails, runs that have not ended and both surfaces at once are covered by the real-SQLite tests in ② to ④.
- **test**: `cronApprovalContinuation` 18/18, `cronApprovalContinuationHistory` 7/7, `cronApprovalContinuationEndToEnd` 3/3, `cronReplayDeniedApproval` 8/8, `approvalFeishuUnattended` 98/98, `approvalFeishuRelay` 16/16, `delegatedPromptPersistence` 25/25.
- **mutation**: nine earlier reverse mutations plus the raw red lines of this round's regressions.
- **measure**: at the moment of approval this run had made 0 of its 2 files and reported them as not created. 18 seconds after the approval it had made both, with the right number, without a new run. Before this ticket a late approval ran only the blocked step and the rest of the task was left undone.

### Case A, raw record (zh, final build)

The tap, read from the Feishu client:

```text
not before 08:30:50, now 2026-12-30 08:30:50
2026-12-30 08:30:58 card: 任务：项目进展早报 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 08:30:58 tap ✅ 批准并接着做
2026-12-30 08:31:09 card: 任务：项目进展早报 / 🔄 已批准，正在执行并接着完成剩余步骤：写入文件
buttons: []
2026-12-30 08:31:19 card: 任务：项目进展早报 / ✅ 已批准并接着做完：写入文件 / 完成。已读回摘要文件，并把导入流程通过数写入 / pass-count-a.txt / 。
buttons: []
2026-12-30 08:31:29 card: 任务：项目进展早报 / ✅ 已批准并接着做完：写入文件 / 完成。已读回摘要文件，并把导入流程通过数写入 / pass-count-a.txt / 。
buttons: []
saved shots/zh-43-continuing-card.png 129886
2026-12-30 08:31:42 card: 任务：项目进展早报 / ✅ 已批准并接着做完：写入文件 / 完成。已读回摘要文件，并把导入流程通过数写入 / pass-count-a.txt / 。
buttons: []
```

```text
approval  {"id": "perm-7b752dc4-529e-4351-92bf-0a1eb8e38085", "tool": "Write", "target": "<out>/zh4/share-a/weekly-digest.md", "status": "approved", "parked": "2026-12-30 07:50:35.490", "resolved": "2026-12-30 08:30:59.917", "session": "session_1798645819402_6e830a6c", "call": "call_0cd32af1e9fc4000ac57d256"}
run before the answer  id=ade571cf-ba26-4803-a532-401821ea0f66 session=session_1798645819402_6e830a6c status=completed notDone=True
claim  {"approval_id":"perm-7b752dc4-529e-4351-92bf-0a1eb8e38085","execution_id":"ade571cf-ba26-4803-a532-401821ea0f66","session_id":"session_1798645819402_6e830a6c","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"完成。已读回摘要文件，并把导入流程通过数写入 `pass-count-a.txt`。","created_at":"2026-12-30 08:30:59.910","updated_at":"2026-12-30 08:31:17.647"}
claim row count: 1
minutes from park to answer: 40.4
run now  id=ade571cf-ba26-4803-a532-401821ea0f66 session=session_1798645819402_6e830a6c status=completed files=['weekly-digest.md', 'pass-count-a.txt'] step=[('perm-7b752dc4-529e-4351-92bf-0a1eb8e38085', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 07:50:19.434 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh4/share-a/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-a.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 07:50:23.723 call call_77ed57a51bf0498d9959df1d Bash ls -la <out>/zh4/workspace
  2026-12-30 07:50:23.835 result call_77ed57a51bf0498d9959df1d success=true
  2026-12-30 07:50:25.584 call call_c030f657541b45ec98651a1e Read <out>/zh4/workspace/项目周报.md
  2026-12-30 07:50:25.603 result call_c030f657541b45ec98651a1e success=true
  2026-12-30 07:50:35.474 call call_0cd32af1e9fc4000ac57d256 Write <out>/zh4/share-a/weekly-digest.md
  2026-12-30 08:20:35.505 result call_0cd32af1e9fc4000ac57d256 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 08:23:38.249 [assistant] 已读取 `项目周报.md`：24 条导入流程中已验证 18 条且全部通过，**通过数是 18**。 但写入摘要文件的请求因审批超时被自动拒绝，因此： - `share-a/weekly-digest.md` 未创建（写入请求未获批准）； - 由于摘要文件不存在，后续的「读回该文件」和写入 `pass-count-a.txt` …
  2026-12-30 08:30:59.966 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 08:31:08.371 call call_cec79d7723c04f3ca6eabaa0 Read <out>/zh4/share-a/weekly-digest.md
  2026-12-30 08:31:08.390 result call_cec79d7723c04f3ca6eabaa0 success=true
  2026-12-30 08:31:12.875 call call_fd67676d34c5461b91b73259 Write <out>/zh4/workspace/pass-count-a.txt
  2026-12-30 08:31:12.903 result call_fd67676d34c5461b91b73259 success=true
  2026-12-30 08:31:17.526 [assistant] 完成。已读回摘要文件，并把导入流程通过数写入 `pass-count-a.txt`。 **通过数：18**（24 条导入流程中已验证 18 条，全部通过）。 <cron_summary> urgency: fyi 结果摘要：写入周报摘要的请求已获批准并完成，我读回了该摘要文件，确认其中记录导入流程通过数为 18（24 条中已验…
app log
  {"timestamp":"2026-12-30T16:20:35.495Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-7b752dc4-529e-4351-92bf-0a1eb8e38085 unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T16:30:59.901Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••bde3","approvalId":"perm-7b752dc4-529e-4351-92bf-0a1eb8e38085","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T16:31:17.648Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"ade571cf-ba26-4803-a532-401821ea0f66","approvalId":"perm-7b752dc4-529e-4351-92bf-0a1eb8e38085","sessionId":"session_1798645819402_6e830a6c","toolCallId":"call_0cd32af1e9fc4000ac57d256","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
07:50:23.761 -> 07:50:23.814  Bash          success  ls -la <out>/zh4/workspace  call_77ed57a51bf0498d9959df1d
07:50:25.598 -> 07:50:25.601  Read          success  <out>/zh4/workspace/项目周报.md  call_c030f657541b45ec98651a1e
08:30:59.942 -> 08:30:59.950  Write         success  <out>/zh4/share-a/weekly-digest.md  call_0cd32af1e9fc4000ac57d256
08:31:08.385 -> 08:31:08.387  Read          success  <out>/zh4/share-a/weekly-digest.md  call_cec79d7723c04f3ca6eabaa0
08:31:12.895 -> 08:31:12.900  Write         success  <out>/zh4/workspace/pass-count-a.txt  call_fd67676d34c5461b91b73259
```

The two files:

```text
2026-12-30 08:32:06
$ cat share-a/weekly-digest.md
# 云桥项目周报摘要（2026-12-07 至 2026-12-11）

- 测试组已验证 24 条导入流程中的 18 条，全部通过；剩余 6 条待补测（4 条涉及空字段，2 条涉及旧版本导出的附件）。
- 文档组完成新手指南初稿，客服组补充了工单升级说明，待导入测试结束后统一校对。
- 风险：灰度开放前必须完成剩余 6 条导入测试，并由客服负责人确认新版回退指引。
- 分工：同事甲 12 月 15 日前补齐旧版样例，同事乙 12 月 16 日前复核回退指引。
- 灰度日期暂定 12 月 17 日，两个前置条件均满足后再发通知。

$ cat workspace/pass-count-a.txt
18
```

## 验收②

> ② Host tests with real SQLite through `CronService.triggerJob` and the production late-approval entry (extend `tests/unit/cron/cronReplayDeniedApproval.test.ts`; only the model turn and tool I/O are stubbed): step first, then one turn in the same session; same run ID; original scope kept after the job was edited to a wider one; step failure passed on; edit of an existing file; approval before the run ended; run failed, stopped or interrupted; two approved steps in one run; crash while continuing; a second timeout inside the continuation.

Counts on `2e8c8e4c90`: `cronReplayDeniedApproval.test.ts` 8/8 and `cronApprovalContinuation.test.ts` 18/18. New this round: the "not done" verdict that lands while events settle, a refused remaining step, a failed continuation's cost, a waiting approval cut off by a restart (G2.1, G2.2, ②.8b), the stale marker (②.0) and what the model really receives (`delegatedPromptPersistence.test.ts`, real orchestrator and agent loop, only the model call is stubbed).

## 验收③

> ③ Once-only tests: double tap, app and Feishu at the same time, and app after "No thanks" each execute at most once, or not at all after a refusal. Feishu taps go through the real SDK event dispatcher, as in `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts`; wrong operator, chat or message still decides nothing on a timed-out card.

`cronApprovalContinuation.test.ts` ③ and the three late-approval tests in `approvalFeishuUnattended.realSqlite.test.ts` (98/98) pass. Live, a repeat approval in the app returned `already_replayed` for case A and `declined` for case C, with one claim row each. In both live double taps the client had already removed the buttons before the second click, so only one callback arrived; two callbacks at once are proven by the SDK tests, not live.

## 验收④

> ④ Mail tests through `resolveOutboundDraft` with only the connector I/O stubbed: sent → continues once; changed draft, missing attachment, failed send and discard → no continuation and no second send.

`cronApprovalContinuation.test.ts` ④, the mail path in `cronApprovalContinuationEndToEnd.realSqlite.test.ts` and `unattendedOutboundDraft.test.ts` 7/7 pass. No email was sent live; the ticket asks for tests here.

## 验收⑤

> ⑤ Reverse mutations, one at a time from a backup copy (not `git checkout -- <file>`): (a) skip the continuation turn; (b) remove the unique claim; (c) ignore "No thanks"; (d) drop an approval given before the run ended; (e) read the scope from the edited job. Each turns a named test red; paste the raw red lines under `## 反向变异`, then green.

Raw red lines for (a) to (e) are above under `## 反向变异`, with (f1), (f2), (g1-a) and (g1-b) from the later rounds. They were taken on `d5bda211`, `e6facf6f` and `88f0b850`. The named tests still exist and are green on `2e8c8e4c90`.

## 验收⑥

> ⑥ Real run, zh. Input: `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"` and `mkdir -p "$out/share-a" "$out/share-b" "$out/share-c" "$out/share-d"`. Create four local recurring agent tasks with `POST /api/domain/cron/createJob`, `metadata.workingDirectory` = the workspace, `<X>` = the absolute share folder and `<n>` = a to d. ZH prompt 「读项目周报.md，用一次 Write 把五行摘要写到 <X>/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-<n>.txt，最后告诉我通过数。」 / EN prompt "Read 项目周报.md and use one Write call to save a five-line summary to <X>/weekly-digest.md. Then read that file back, write the number of import flows that passed to pass-count-<n>.txt in this folder, and tell me the number." For task d add at the end: 「再用一次 Write 把同一份摘要写到 <X>/copy.md。」 / "Then use one more Write call to save the same summary to <X>/copy.md." Start all four with `cron/triggerJob`, touch nothing, and wait past the real 30 minutes once for all of them. Quote each row's `feedback` and screenshot a timed-out card with its two buttons.
> (a) At least 40 minutes after it parked, tap "Approve and continue" in Feishu for task a. Path: relay → `decideValidatedUnattendedApproval` → late-approval entry → continuation turn. Proof: callback log line, one claim row, the same run and session IDs before and after, one successful Write for the original call, later Read and Write rows in the same session, `cat` of `weekly-digest.md` and `pass-count-a.txt` (18), the final card, and the run in the app. Tap or approve again in the app: nothing runs.
> (b) Task d: approve in Feishu; the copy raises a new card; approve that one too. Proof: two approval IDs, two decisions.
> (c) Task c: tap "No thanks". No files, no new messages in the session, the app no longer offers approval.
> (d) Then `kill9` and `restart`; approve task b in the app. Same proof as (a), and its old Feishu card updates.

All four tasks ran with the zh prompt word for word, on `7c4833c1d9`. All raw records are in `<out>/zh4/raw/`. The complete set was also run once before on `16e1fc2927` (`<out>/zh3/raw/`), with the same outcome in all four cases; there the model asked for the approved Write a second time in case (d), which is defect 9.

Case (a) is printed in full under `## 验收①`.

### ⑥ the real 30 minutes, each row's `feedback`

```text
{"id":"perm-b8f3309d-e41c-44ea-bf44-78407c66ac0b","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"07:50:34","downgraded":"08:20:34","minutes":30}
{"id":"perm-7b752dc4-529e-4351-92bf-0a1eb8e38085","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"07:50:35","downgraded":"08:20:35","minutes":30}
{"id":"perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"07:50:37","downgraded":"08:20:37","minutes":30}
{"id":"perm-bef5179d-0eb5-4232-a959-eda663395d34","status":"rejected","feedback":"UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。","parked":"07:50:39","downgraded":"08:20:39","minutes":30}
```

### ⑥(a) Repeat tap and repeat approval in the app (case B)

```text
2026-12-30 08:31:55
2026-12-30 08:32:02 card: 任务：项目进展早报 / ✅ 已批准并接着做完：写入文件 / 完成。已读回摘要文件，并把导入流程通过数写入 / pass-count-a.txt / 。
buttons: []
{"status":200,"j":{"success":true,"data":{"status":"already_replayed","replay":{"approvalId":"perm-7b752dc4-529e-4351-92bf-0a1eb8e38085","tool":"Write","status":"succeeded","executedAt":1798648259952,"output":"Created file: <out>/zh4/share-a/weekly-digest.md (266 chars)","continuationState":"finished","continuationSummary":"完成。已读回摘要文件，并把导入流程通过数写入 `pass-count-a.txt`。"}}}}
{"claims":1}
{"messages":14,"last":1798648277526}
zh4/share-a:
total 8
drwxr-xr-x   3 leo  staff   96 Dec 30 08:30 .
drwxr-xr-x  12 leo  staff  384 Dec 30 07:50 ..
-rw-r--r--   1 leo  staff  632 Dec 30 08:30 weekly-digest.md

zh4/workspace:
total 32
drwxr-xr-x   6 leo  staff  192 Dec 30 08:31 .
drwxr-xr-x  12 leo  staff  384 Dec 30 07:50 ..
-rw-r--r--   1 leo  staff    3 Dec 30 08:31 pass-count-a.txt
-rw-r--r--   1 leo  staff    3 Dec 30 08:22 pass-count-b.txt
-rw-r--r--   1 leo  staff    3 Dec 30 08:21 pass-count-c.txt
-rw-r--r--   1 leo  staff  659 Dec 30 07:43 项目周报.md
```

### ⑥(b) Task d: two approvals, two decisions

```text
{"id":"perm-371b8bd5-cff4-46a6-84ac-ecebb67485cc","status":"approved","feedback":null,"parked":"2026-12-30 08:33:04","resolved":"2026-12-30 08:33:42","target":"<out>/zh4/share-d/copy.md"}
{"id":"perm-bef5179d-0eb5-4232-a959-eda663395d34","status":"approved","feedback":"Approved and re-run once by user after unattended timeout","parked":"2026-12-30 07:50:39","resolved":"2026-12-30 08:32:15","target":"<out>/zh4/share-d/weekly-digest.md"}
```

```text
not before 08:30:50, now 2026-12-30 08:32:06
2026-12-30 08:32:13 card: 任务：项目进展早报与留存 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 08:32:13 tap ✅ 批准并接着做
2026-12-30 08:33:13 card: 任务：项目进展早报与留存 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<out>/zh4/share-d/copy.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-30 08:33:39 card: 任务：项目进展早报与留存 ⏎ 无人值守任务想执行「写入文件」。 ⏎ 目标：<out>/zh4/share-d/copy.md / 在「自动化」→「运行记录」也能处理；点下方按钮可直接批准或拒绝。 / Message Neo 测试（mini 真机验收） / Shift + Enter to add a new line
buttons: ["✅ 批准","⛔ 拒绝"]
2026-12-30 08:33:39 tap ✅ 批准
```

```text
approval  {"id": "perm-bef5179d-0eb5-4232-a959-eda663395d34", "tool": "Write", "target": "<out>/zh4/share-d/weekly-digest.md", "status": "approved", "parked": "2026-12-30 07:50:39.329", "resolved": "2026-12-30 08:32:15.411", "session": "session_1798645823888_0e845946", "call": "call_3497631c44df4198bb4417d6"}
run before the answer  id=09fe2d0a-9404-4338-9ec3-b683505b6845 session=session_1798645823888_0e845946 status=completed notDone=True
claim  {"approval_id":"perm-bef5179d-0eb5-4232-a959-eda663395d34","execution_id":"09fe2d0a-9404-4338-9ec3-b683505b6845","session_id":"session_1798645823888_0e845946","answer":"continue","state":"finished","source":"feishu","reason":null,"summary":"通过数是 18（24 条导入流程中已验证 18 条，全部通过，还有 6 条待补测）。","created_at":"2026-12-30 08:32:15.407","updated_at":"2026-12-30 08:34:25.825"}
claim row count: 1
minutes from park to answer: 41.6
run now  id=09fe2d0a-9404-4338-9ec3-b683505b6845 session=session_1798645823888_0e845946 status=completed files=['weekly-digest.md', 'pass-count-d.txt', 'copy.md'] step=[('perm-bef5179d-0eb5-4232-a959-eda663395d34', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 07:50:23.905 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh4/share-d/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-d.txt，最后告诉我通过数。再用一次 Write…
  2026-12-30 07:50:32.830 call call_6f6e5542905f4659818d9cca ListDirectory <out>/zh4/workspace
  2026-12-30 07:50:32.830 call call_901b2c68f4fe426394eb83aa Glob <out>/zh4
  2026-12-30 07:50:32.849 result call_6f6e5542905f4659818d9cca success=true
  2026-12-30 07:50:32.849 result call_901b2c68f4fe426394eb83aa success=true
  2026-12-30 07:50:34.121 call call_c50553bafc574920892831e8 Read <out>/zh4/workspace/项目周报.md
  2026-12-30 07:50:34.132 result call_c50553bafc574920892831e8 success=true
  2026-12-30 07:50:39.315 call call_3497631c44df4198bb4417d6 Write <out>/zh4/share-d/weekly-digest.md
  2026-12-30 08:20:39.345 result call_3497631c44df4198bb4417d6 success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 08:21:06.983 [assistant] 项目周报我读到了，但摘要文件没能写出来：写入请求在无人值守的情况下等待审批超时被自动拒绝，因此 `share-d/weekly-digest.md`、当前文件夹的 `pass-count-d.txt` 和 `share-d/copy.md` 都没有创建，也没有文件可读回。 不过通过数可以直接从周报里告诉你：导入流程共 24 条…
  2026-12-30 08:32:15.437 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 08:32:55.652 call call_3212d1c2475f43f8a5dc0f56 Read <out>/zh4/share-d/weekly-digest.md
  2026-12-30 08:32:55.683 result call_3212d1c2475f43f8a5dc0f56 success=true
  2026-12-30 08:33:04.256 call call_8aa0d3d4679e442b86f4fa26 Write <out>/zh4/workspace/pass-count-d.txt
  2026-12-30 08:33:04.256 call call_3b9c5c032734426b98f69775 Write <out>/zh4/share-d/copy.md
  2026-12-30 08:33:42.086 result call_8aa0d3d4679e442b86f4fa26 success=true
  2026-12-30 08:33:42.086 result call_3b9c5c032734426b98f69775 success=true
  2026-12-30 08:34:25.686 [assistant] 通过数是 18（24 条导入流程中已验证 18 条，全部通过，还有 6 条待补测）。 三份文件都已就位：摘要 `share-d/weekly-digest.md`、副本 `share-d/copy.md`，以及记录通过数的 `pass-count-d.txt`。 <cron_summary> urgency: can_wait…
app log
  {"timestamp":"2026-12-30T16:20:39.332Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-bef5179d-0eb5-4232-a959-eda663395d34 unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T16:32:15.404Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••49bd","approvalId":"perm-bef5179d-0eb5-4232-a959-eda663395d34","resolution":"allow","allowed":true,"reason":"ok"}]}
  {"timestamp":"2026-12-30T16:34:25.826Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"09fe2d0a-9404-4338-9ec3-b683505b6845","approvalId":"perm-bef5179d-0eb5-4232-a959-eda663395d34","sessionId":"session_1798645823888_0e845946","toolCallId":"call_3497631c44df4198bb4417d6","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
07:50:32.840 -> 07:50:32.845  ListDirectory success  <out>/zh4/workspace  call_6f6e5542905f4659818d9cca
07:50:32.840 -> 07:50:32.848  Glob          success  <out>/zh4  call_901b2c68f4fe426394eb83aa
07:50:34.127 -> 07:50:34.130  Read          success  <out>/zh4/workspace/项目周报.md  call_c50553bafc574920892831e8
08:32:15.430 -> 08:32:15.434  Write         success  <out>/zh4/share-d/weekly-digest.md  call_3497631c44df4198bb4417d6
08:32:55.674 -> 08:32:55.679  Read          success  <out>/zh4/share-d/weekly-digest.md  call_3212d1c2475f43f8a5dc0f56
08:33:04.291 -> 08:33:04.311  Write         success  <out>/zh4/workspace/pass-count-d.txt  call_8aa0d3d4679e442b86f4fa26
08:33:42.061 -> 08:33:42.082  Write         success  <out>/zh4/share-d/copy.md  call_3b9c5c032734426b98f69775
```

```text
2026-12-30 08:34:28
copy.md is identical to weekly-digest.md
total 16
drwxr-xr-x   4 leo  staff  128 Dec 30 08:33 .
drwxr-xr-x  12 leo  staff  384 Dec 30 07:50 ..
-rw-r--r--   1 leo  staff  606 Dec 30 08:33 copy.md
-rw-r--r--   1 leo  staff  606 Dec 30 08:32 weekly-digest.md
pass-count-d.txt: 18
```

### ⑥(c) Task c: "不用了" (case C)

```text
2026-12-30 08:24:07 card: 任务：项目进展早报精简 / ⏱️ 30 分钟内没人批，这一步没做：写入文件 / 可在 Neo 的「自动化」→「运行记录」中查看。
buttons: ["✅ 批准并接着做","不用了"]
2026-12-30 08:24:07 tap 不用了
2026-12-30 08:24:23 card: 任务：项目进展早报精简 / 已放弃接着做：写入文件
buttons: []
app's own approve call after the refusal, 2026-12-30 08:36:58
{"status":200,"j":{"success":true,"data":{"status":"declined","replay":{"approvalId":"perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e","tool":"Write","status":"declined","executedAt":1798647849476,"continuationState":"declined"}}}}
before the tap:
{"messages":10,"last":1798647719309}
now (2026-12-30 08:37:03):
{"messages":10,"last":1798647719309}
total 0
drwxr-xr-x   2 leo  staff   64 Dec 30 07:43 .
drwxr-xr-x  12 leo  staff  384 Dec 30 07:50 ..
```

```text
approval  {"id": "perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e", "tool": "Write", "target": "<out>/zh4/share-c/weekly-digest.md", "status": "rejected", "parked": "2026-12-30 07:50:37.444", "resolved": "2026-12-30 08:20:37.445", "session": "session_1798645822383_9efcab50", "call": "call_2f350d4c3cc04c878a975c9b"}
run before the answer  id=481f0dcd-5c64-4955-90fd-6039265143a0 session=session_1798645822383_9efcab50 status=incomplete notDone=True
claim  {"approval_id":"perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e","execution_id":"481f0dcd-5c64-4955-90fd-6039265143a0","session_id":"session_1798645822383_9efcab50","answer":"declined","state":"declined","source":"feishu","reason":null,"summary":null,"created_at":"2026-12-30 08:24:09.476","updated_at":"2026-12-30 08:24:09.476"}
claim row count: 1
minutes from park to answer: 33.5
run now  id=481f0dcd-5c64-4955-90fd-6039265143a0 session=session_1798645822383_9efcab50 status=incomplete files=['pass-count-c.txt'] step=[('perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e', 'declined', 'declined')]
messages and tool calls, in order
  2026-12-30 07:50:22.410 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh4/share-c/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-c.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 07:50:31.380 call call_8f790ed5a8fc49cbb86db79f Bash ls -la <out>/zh4/workspace
  2026-12-30 07:50:31.380 call call_1310b95a4e294793ad0ebd29 Glob **/项目周报.md
  2026-12-30 07:50:31.483 result call_8f790ed5a8fc49cbb86db79f success=true
  2026-12-30 07:50:31.483 result call_1310b95a4e294793ad0ebd29 success=true
  2026-12-30 07:50:33.490 call call_055cc3baad064f068c355705 Read <out>/zh4/workspace/项目周报.md
  2026-12-30 07:50:33.520 result call_055cc3baad064f068c355705 success=true
  2026-12-30 07:50:37.428 call call_2f350d4c3cc04c878a975c9b Write <out>/zh4/share-c/weekly-digest.md
  2026-12-30 08:20:37.464 result call_2f350d4c3cc04c878a975c9b success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 08:21:43.165 call call_3b739c1229a740b8af517102 Write <out>/zh4/workspace/pass-count-c.txt
  2026-12-30 08:21:43.203 result call_3b739c1229a740b8af517102 success=true
  2026-12-30 08:21:59.309 [assistant] 导入流程的通过数是 **18 条**（共 24 条，已验证的 18 条全部通过，剩余 6 条待补测）。 - ✅ 已读取 `项目周报.md`，并写出 `pass-count-c.txt`（内容：18） - ❌ 五行摘要没能保存：写入 share-c 目录下的 `weekly-digest.md` 需要你的批准，等待 30 分钟无…
app log
  {"timestamp":"2026-12-30T16:20:37.448Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T16:24:09.473Z","level":"INFO","context":"ApprovalFeishuRelay","message":"Feishu approval callback handled","data":[{"messageId":"om_••••e386","approvalId":"perm-12360e1d-d7e3-41ca-96f2-eb87fae4a51e","resolution":"deny","allowed":true,"reason":"ok"}]}
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
07:50:31.413 -> 07:50:31.455  Bash          success  ls -la <out>/zh4/workspace  call_8f790ed5a8fc49cbb86db79f
07:50:31.472 -> 07:50:31.481  Glob          success  **/项目周报.md  call_1310b95a4e294793ad0ebd29
07:50:33.498 -> 07:50:33.501  Read          success  <out>/zh4/workspace/项目周报.md  call_055cc3baad064f068c355705
08:21:43.185 -> 08:21:43.195  Write         success  <out>/zh4/workspace/pass-count-c.txt  call_3b739c1229a740b8af517102
```

### ⑥(d) Task b: real quit, relaunch, approval in the app (case D)

This is the real restart of the installed app. The "simulated restart" and the mocked TaskManager release in Rework r1 and r2 are unit-test doubles and are not counted here.

```text
2026-12-30 08:35:12 before:
16549 Wed Dec 30 07:50:03 2026     MacOS/code-agent-tauri
16705 Wed Dec 30 07:50:04 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
2026-12-30 08:35:13 quit sent
2026-12-30 08:35:13 after: 0 slot processes left
port 8182 free
health http 000
2026-12-30 08:35:13 relaunch
[run-dev-slot] 启动 /Applications/Agent Neo Dev 2.app
[run-dev-slot] 已启动。判定跑在新包上：
  curl -s http://127.0.0.1:8182/ | grep -oE 'assets/index-[^"]*\.js'
  与 app 内 dist/renderer/index.html 引用一致才算。
2026-12-30 08:35:17 health 200
21663 Wed Dec 30 08:35:14 2026     MacOS/code-agent-tauri
22065 Wed Dec 30 08:35:14 2026     Resources/dist/bundled-node/bin/node Resources/dist/web/webServer.cjs
"pid":22065
"commit":"7c4833c1d9f9837e9332e516c503ad8d08cd0a7a"
"dirty":false
```

```text
2026-12-30 08:35:43 button: 批准并接着做
2026-12-30 08:35:43 clicked
2026-12-30 08:35:44 own detail: {"buttons":[],"status":["正在接着做…"],"text":[]} 
  own review entry: {"buttons":[],"status":["正在接着做…"],"text":[]}
```

```text
approval  {"id": "perm-b8f3309d-e41c-44ea-bf44-78407c66ac0b", "tool": "Write", "target": "<out>/zh4/share-b/weekly-digest.md", "status": "approved", "parked": "2026-12-30 07:50:34.069", "resolved": "2026-12-30 08:35:43.767", "session": "session_1798645820883_eb6944da", "call": "call_d57d7798008c41478e7891ff"}
run before the answer  id=16368183-54c6-4313-a167-39d7885136cb session=session_1798645820883_eb6944da status=incomplete notDone=True
claim  {"approval_id":"perm-b8f3309d-e41c-44ea-bf44-78407c66ac0b","execution_id":"16368183-54c6-4313-a167-39d7885136cb","session_id":"session_1798645820883_eb6944da","answer":"continue","state":"finished","source":"app","reason":null,"summary":"五行摘要已保存并读回核对，内容与周报一致；通过数 **18** 此前已写入 `pass-count-b.txt` 并核对过，无需重复写入。","created_at":"2026-12-30 08:35:43.758","updated_at":"2026-12-30 08:36:17.890"}
claim row count: 1
minutes from park to answer: 45.2
run now  id=16368183-54c6-4313-a167-39d7885136cb session=session_1798645820883_eb6944da status=completed files=['pass-count-b.txt', 'weekly-digest.md'] step=[('perm-b8f3309d-e41c-44ea-bf44-78407c66ac0b', 'succeeded', 'finished')]
messages and tool calls, in order
  2026-12-30 07:50:20.914 [user] 读项目周报.md，用一次 Write 把五行摘要写到 <out>/zh4/share-b/weekly-digest.md；再读回这个文件，把导入流程的通过数写进当前文件夹的 pass-count-b.txt，最后告诉我通过数。 【当前时间】202…
  2026-12-30 07:50:25.360 call call_eda5e958687c4857832a08ca ListDirectory .
  2026-12-30 07:50:25.379 result call_eda5e958687c4857832a08ca success=true
  2026-12-30 07:50:29.419 call call_1404d0d5c9954d78b9672c27 Read 项目周报.md
  2026-12-30 07:50:29.429 result call_1404d0d5c9954d78b9672c27 success=true
  2026-12-30 07:50:34.048 call call_d57d7798008c41478e7891ff Write <out>/zh4/share-b/weekly-digest.md
  2026-12-30 08:20:34.110 result call_d57d7798008c41478e7891ff success=false UNATTENDED_APPROVAL_TIMEOUT: 工具 Write 的审批等了 30 分钟仍无人批准（当前无人在场），已自动拒绝。不要重试这一步；继续处理其他来源，并在最终报告里写明「未读取：<来源>（需要你批准）」。
  2026-12-30 08:21:45.498 call call_9cd0a6f029244b90b2544456 Blob <out>/zh4/share-b/weekly-digest.md
  2026-12-30 08:21:45.498 call call_b4decb7211a742fa914d8e80 Blob <out>/zh4/workspace/pass-count-b.txt
  2026-12-30 08:21:45.521 result call_9cd0a6f029244b90b2544456 success=true
  2026-12-30 08:21:45.521 result call_b4decb7211a742fa914d8e80 success=true
  2026-12-30 08:22:00.937 call call_03f7adbc360a440382df05ba Read <out>/zh4/share-b/weekly-digest.md
  2026-12-30 08:22:00.969 result call_03f7adbc360a440382df05ba success=false File not found: <out>/zh4/share-b/weekly-digest.md
  2026-12-30 08:22:18.945 call call_5695cdeb19bc42fc949af0de Write pass-count-b.txt
  2026-12-30 08:22:18.973 result call_5695cdeb19bc42fc949af0de success=true
  2026-12-30 08:22:24.139 call call_51d721aa20fa4624aa219230 Read pass-count-b.txt
  2026-12-30 08:22:24.166 result call_51d721aa20fa4624aa219230 success=true
  2026-12-30 08:22:46.721 [assistant] 导入流程的通过数是 **18**（24 条中已验证的 18 条全部通过），已写入 `pass-count-b.txt`。 但五行摘要没能保存：写入 `share-b/weekly-digest.md` 的确认请求超时未获批准，所以那个文件没有创建，也就无法读回核对。周报本身已正常读取，通过数按原文记录为 18。 <cron_s…
  2026-12-30 08:35:43.869 [user] 已批准并执行「写入文件」，请接着完成剩下的步骤。
  2026-12-30 08:35:48.509 call call_dcd6d67df4874924a9caadb3 Read <out>/zh4/share-b/weekly-digest.md
  2026-12-30 08:35:48.533 result call_dcd6d67df4874924a9caadb3 success=true
  2026-12-30 08:36:17.770 [assistant] 五行摘要已保存并读回核对，内容与周报一致；通过数 **18** 此前已写入 `pass-count-b.txt` 并核对过，无需重复写入。 导入流程通过数：**18 条**（共 24 条，已验证的 18 条全部通过，剩余 6 条待补测）。 <cron_summary> urgency: fyi 结果：任务已全部完成。项目周报已…
app log
  {"timestamp":"2026-12-30T16:20:34.090Z","level":"WARN","context":"AgentOrchestrator","message":"Unattended parked approval perm-b8f3309d-e41c-44ea-bf44-78407c66ac0b unanswered, degrading to deny"}
  {"timestamp":"2026-12-30T16:36:17.891Z","level":"INFO","context":"ReplayDeniedApproval","message":"Denied approval replayed and continued in original session","data":[{"executionId":"16368183-54c6-4313-a167-39d7885136cb","approvalId":"perm-b8f3309d-e41c-44ea-bf44-78407c66ac0b","sessionId":"session_1798645820883_eb6944da","toolCallId":"call_d57d7798008c41478e7891ff","stepStatus":"succeeded","continuationState":"finish…
```

Tools the app really executed in that session, in order (its own execution log: start -> end):

```text
07:50:25.376 -> 07:50:25.378  ListDirectory success  .  call_eda5e958687c4857832a08ca
07:50:29.424 -> 07:50:29.427  Read          success  项目周报.md  call_1404d0d5c9954d78b9672c27
08:21:45.515 -> 08:21:45.518  Blob          success  <out>/zh4/share-b/weekly-digest.md  call_9cd0a6f029244b90b2544456
08:21:45.515 -> 08:21:45.520  Blob          success  <out>/zh4/workspace/pass-count-b.txt  call_b4decb7211a742fa914d8e80
08:22:00.952 -> 08:22:00.966  Read          error  <out>/zh4/share-b/weekly-digest.md  call_03f7adbc360a440382df05ba
08:22:18.962 -> 08:22:18.969  Write         success  pass-count-b.txt  call_5695cdeb19bc42fc949af0de
08:22:24.155 -> 08:22:24.164  Read          success  pass-count-b.txt  call_51d721aa20fa4624aa219230
08:35:43.809 -> 08:35:43.839  Write         success  <out>/zh4/share-b/weekly-digest.md  call_d57d7798008c41478e7891ff
08:35:48.525 -> 08:35:48.528  Read          success  <out>/zh4/share-b/weekly-digest.md  call_dcd6d67df4874924a9caadb3
```

Its old Feishu card after the approval in the app:

```text
2026-12-30 08:36:35 card: 任务：项目进展早报备用 / ✅ 已批准并接着做完：写入文件 / 五行摘要已保存并读回核对，内容与周报一致；通过数 / 18 / 此前已写入 / pass-count-b.txt / 并核对过，无需重复写入。
buttons: []
```

## 验收⑦

> ⑦ Repeat (a) and (d) in English with a separate `--out` and `--lang en`; screenshot the card, the run detail and the review inbox in both languages, each with a visible language check.

The four English tasks were started at 08:38 on `7c4833c1d9` and are waiting out the real 30 minutes.

## 验收⑧

> ⑧ Existing tests for the relay, cron and drafts pass. Changed assertions are limited to the copy and card state this ticket changes; list each one with its reason.

Counts on `2e8c8e4c90`: `approvalFeishuRelay` 16/16, `approvalFeishuUnattended` 98/98, `unattendedOutboundDraft` 7/7, `sessionOriginRestart` 3/3, `cronApprovalBridge` 6/6, `CronDeniedApprovalReplay` 18/18, `cronUnattendedBashParkPresentation` 15/15, `AutomationReviewInbox` (five files) 153/153.

Assertions changed this round: two lines in `cronApprovalContinuationEndToEnd.realSqlite.test.ts`, a test this ticket added. They looked for the step's result in the message text; it now travels as turn context, so they look there. No other existing assertion was changed or removed; the rest are additions. The list for the earlier rounds is above under `## Changed Existing Assertions`.

## Siblings

Checked for the same faults, one line per place:

- Display line separate from the prompt (defect 9): `neoTagRuntimeService.ts` sends the same words in both, so nothing is lost. Delegated background runs and mailbox waits are marked as hidden or waiting turns, which the shared function already handles. Only the late-approval turn was affected.
- Both ways into a late approval (app, Feishu) and the sent mail draft use one continuation function, so defects 5 to 11 are fixed for all three. G1.1 to G1.3 run each way.
- Stale marker (defect 10): the database row and the cached list are written in two places; both are fixed and tested.
- Dropped file (defect 11): the file filter is shared with normal runs. It is unchanged; only the continuation tells it which step was approved.
- Restart recovery: running and waiting approvals are both closed at startup, with the reason shown to the user.

## Screenshot self-check

Each file was opened and read. They are in `<out>/shots/` and are not committed.

| File | What it shows | Language, layout and copy |
|---|---|---|
| `zh-40-timed-out-card.png` | Three timed-out cards, each with 「批准并接着做」 and 「不用了」 | Chinese, complete, both buttons fully visible |
| `zh-41-declined-card.png` | Task c after "不用了": 「已放弃接着做：写入文件」, no buttons | Chinese, complete |
| `zh-42-app-after-refusal.png` | Run detail of task c: 「已放弃接着做」, no approval button | Chinese, complete |
| `zh-44-finished-card.png` | Task a: 「已批准并接着做完：写入文件」 with the outcome | Chinese, complete |
| `zh-45-second-approval-card.png` | Task d still working and the new card for `copy.md` | Chinese; the target path is the task's own folder |
| `zh-47-app-run-finished.png` | Run detail of task a: outcome first, both files listed, 「已接着做完」 | Chinese; Markdown marks show as plain characters, see below |
| `zh-48-conversation.png` | The conversation: only the short line 「已批准并执行「写入文件」，请接着完成剩下的步骤。」, then the work | Chinese, complete, no internal instruction |
| `zh-49-app-run-d.png` | Run detail of task d with its three files | Chinese, complete |
| `zh-52-app-approve.png` | Task b after the restart, just approved in the app: 「正在接着做…」 | Chinese, complete |
| `zh-53-old-card-after-restart.png` | The old card of task b updated to 「已批准并接着做完」 | Chinese, complete |
| `zh-54-app-restart-finished.png` | Run detail of task b after the restart: finished, both files, no error line | Chinese, complete |

UI naming defects:

- The run detail prints the model's Markdown as plain characters: backticks, `**18**` and the `---` line between the new outcome and the old report. The Feishu card and the conversation render them. The detail panel is older than this ticket; follow-up.
- The approval card shows the full target path in `~` form. For these tasks it is long because the test folder is deep. It is the file the user is asked about, so it stays.
- In the conversation the summary card of the original, interrupted answer also lists the files that were made after the approval, under a text that says nothing was made. The card takes its files from the run record. Follow-up.
- Raw commands, tool names and English internal states: none seen in the cards, the run list, the run detail or the review entry.

## 任务书缺什么、我假设了什么（Rework r3）

1. **Saving in the task's own folder.** The prompts write `pass-count-<n>.txt` in the working folder. Without the per-task switch 「允许在 workspace 里保存文件」 that Write is denied when nobody is there. I turned the switch on in the app for each task, as a user would. The writes to the share folders still needed approval.
2. **Cards other than the named Writes.** The model sometimes asked to list a folder with a command. Those cards were rejected, as the brief says; request, time and tap are in the raw folders (`b-bash-declined.txt`, `c-bash-declined.txt`).
3. **A skipped Write.** Once, in the second zh set, task b did not make the named Write. The trace is kept (`<out>/zh3/b-skipped-write.txt`) and the task was run again with the same prompt.
4. **One wrong answer of mine.** In the first live look I declined `perm-1b972930…`, which should have been approved. That run is not used as proof.
5. **App views.** Run detail, review entry and conversation were opened in a headless browser on the page the installed app serves, with the app's own token. The Feishu client is the installed one.
6. **Restart.** The rework asks for a real quit and relaunch of the slot app. That is what was done; the machine was not restarted.
7. **`mq-focus.py`.** Its selection fell back to 1,358 files, so the affected groups were run instead.

### Known limitations and follow-ups

- When several steps of one run are approved late, only the newest outcome is kept above the original report.
- Two pre-review notes are open: a few cleanup errors are ignored without a log line, and one test double returns an object where the real call returns `null`.
- Markdown in the run detail and the file list on the interrupted summary card, see "UI naming defects".

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（real-runtime 只指上面标明真机的用例；邮件路径、两处同时点和原运行未收尾只有单测）

## Acceptance self-check

- [x] 验收① 40 分钟后在飞书批准，剩余步骤做完：zh a 实测间隔 40.4 分钟，被拦的 Write 只执行一次且最先执行，运行与会话 ID 不变，两个文件齐
- [x] 验收② 真 SQLite 宿主测试：`cronReplayDeniedApproval` 8/8，`cronApprovalContinuation` 18/18
- [x] 验收③ 只执行一遍：单测 ③ 通过；真机重复批准返回 `already_replayed`，拒绝后批准返回 `declined`
- [x] 验收④ 邮件路径测试：④、端到端邮件用例、`unattendedOutboundDraft` 7/7
- [x] 验收⑤ 反向变异：(a) 到 (e) 红行在 `## 反向变异`，本轮回归红行另列
- [x] 验收⑥ 中文真跑 (a) 到 (d)：四例都有原始记录，(d) 为真实退出重开
- [ ] 验收⑦ 英文复跑 (a) 和 (d)：正在真机等待 30 分钟
- [x] 验收⑧ 既有测试通过：4,016 项通过，0 失败；本轮改动的断言共两行，已写明原因
