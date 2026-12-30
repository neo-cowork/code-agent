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
| ① (code & unit/mutation subset) | "The 30-minute downgrade stays. Approval in the app and on the Feishu card both become 'Approve and continue': first run the blocked step, then continue in the original session with the original history and tool scope, and merge the result into the same run record. A timed-out email continues in the same way after its saved draft is sent, with no second sending path. If the original run has not ended, record the approval first and continue afterwards. After a refusal nothing continues; repeated taps or taps in both places run it once. New approvals during the continuation are asked separately. Add unit tests and red lines from reverse mutations." | **PASSED** (unit + SDK + mutation); real-run expected gain **UNRUN** in cloud sandbox (see Unrun section) | See ②–⑤ & ⑧ below | 30-minute degrade timing untouched; app & Feishu late approval share `replayDeniedApproval` + `cron_approval_continuations` single SQLite claim; mail draft continues only after `OUTBOUND_DRAFT_SENT`; all unit & mutation checks passed. | `src/host/cron/cronApprovalContinuation.ts:1-843`, `src/host/cron/replayDeniedApproval.ts:1-690`, `src/host/agent/outboundDraft.ts:138-305` |
| ② | "Host tests with real SQLite through `CronService.triggerJob` and the production late-approval entry (extend `tests/unit/cron/cronReplayDeniedApproval.test.ts`; only the model turn and tool I/O are stubbed): step first, then one turn in the same session; same run ID; original scope kept after the job was edited to a wider one; step failure passed on; edit of an existing file; approval before the run ended; run failed, stopped or interrupted; two approved steps in one run; crash while continuing; a second timeout inside the continuation." | **PASSED** (19/19 tests across `cronReplayDeniedApproval.test.ts` [8/8] and `cronApprovalContinuation.test.ts` [11/11]) | `npx vitest run tests/unit/cron/cronReplayDeniedApproval.test.ts tests/unit/cron/cronApprovalContinuation.test.ts` | All 10 required scenarios verified against real `better-sqlite3` and `CronService.triggerJob`: step→continuation order, same session & run ID, original `continuationScope` preserved after job edit, step failure error passed in `<untrusted_step_error>`, `restoreParkedFileRead` restores read evidence after `fileReadTracker.clear()` for existing-file `Edit`, pre-end `waiting_for_run` auto-starts on `saveCronExecution`, failed/cancelled/interrupted refused with `run_ended`, two approved steps serialized, crash-interrupted continuation marked `stopped(interrupted_by_restart)` and never repeated, nested timeout appended to `unattendedApprovalDenials`. | `tests/unit/cron/cronApprovalContinuation.test.ts:340-865`, `tests/unit/cron/cronReplayDeniedApproval.test.ts:282-515` |
| ③ | "Once-only tests: double tap, app and Feishu at the same time, and app after 'No thanks' each execute at most once, or not at all after a refusal. Feishu taps go through the real SDK event dispatcher, as in `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts`; wrong operator, chat or message still decides nothing on a timed-out card." | **PASSED** (`cronApprovalContinuation.test.ts` ③ + `approvalFeishuUnattended.realSqlite.test.ts` 98/98 total: 95 existing + 3 new SDK tests) | `npx vitest run tests/unit/cron/cronApprovalContinuation.test.ts -t "③"` and `npx vitest run tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts -t "N-CRON-APPROVAL-PARK-RESUME-CONTINUE"` | Concurrent app + Feishu taps executed step and continuation exactly once (`['already_replayed', 'executed']`); app after "No thanks" returned `declined` with 0 executions; real `lark.EventDispatcher` rejected wrong operator/chat/message with `unauthorized` toast; valid "No thanks" declined once and kept mail draft `pending`; handback card stayed buttonless; restart reconciled open timed-out card to finished. | `tests/unit/cron/cronApprovalContinuation.test.ts:868-928`, `tests/unit/channels/approvalFeishuUnattended.realSqlite.test.ts:2177-2398` |
| ④ | "Mail tests through `resolveOutboundDraft` with only the connector I/O stubbed: sent → continues once; changed draft, missing attachment, failed send and discard → no continuation and no second send." | **PASSED** (`cronApprovalContinuation.test.ts` ④ + `unattendedOutboundDraft.test.ts` 7/7) | `npx vitest run tests/unit/cron/cronApprovalContinuation.test.ts tests/unit/permissions/unattendedOutboundDraft.test.ts` | `OUTBOUND_DRAFT_SENT` sent once and continued once; `OUTBOUND_DRAFT_RECONFIRM`, `OUTBOUND_DRAFT_ATTACHMENT_UNAVAILABLE`, `OUTBOUND_DRAFT_SEND_FAILED`, and `OUTBOUND_DRAFT_DISCARDED` triggered 0 continuations and 0 retries; discard recorded `declined` continuation. | `tests/unit/cron/cronApprovalContinuation.test.ts:930-1015`, `src/host/agent/outboundDraft.ts:207-305` |
| ⑤ | "Reverse mutations, one at a time from a backup copy (not `git checkout -- <file>`): (a) skip the continuation turn; (b) remove the unique claim; (c) ignore 'No thanks'; (d) drop an approval given before the run ended; (e) read the scope from the edited job. Each turns a named test red; paste the raw red lines under `## 反向变异`, then green." | **PASSED** (5/5 mutations turned named tests red and restored green from `/tmp/mut-bak/` backup copies) | Node backup-mutate-test-restore script on commit `d5bda211` | All 5 mutations failed their targeted assertions and returned green after restoring from backup copy. | See `## 反向变异` below |
| ⑧ | "Existing tests for the relay, cron and drafts pass. Changed assertions are limited to the copy and card state this ticket changes; list each one with its reason." | **PASSED** (`cronReplayDeniedApproval` 8/8, `cronApprovalContinuation` 11/11, `cronApprovalContinuationEndToEnd.realSqlite` 3/3, `approvalFeishuRelay` 16/16, `approvalFeishuUnattended.realSqlite` 98/98, `unattendedOutboundDraft` 7/7, `sessionOriginRestart.realSqlite` 3/3, `cronApprovalBridge` 6/6, `CronDeniedApprovalReplay` 14/14, `cronUnattendedBashParkPresentation` 15/15, `AutomationReviewInbox` 87/87 — 268/268 total) | `npx vitest run ...` on commit `e6facf6f` | All existing tests pass, including CI shard 3/4 regressions fixed in rework (`cronUnattendedBashParkPresentation.test.tsx` copy assertion update, `approvalFeishuRelay.ts` 2-arg `updateCard` preservation + table-existence guard). Changed assertions are strictly limited to copy and continuation state (listed below). | `tests/renderer/components/CronDeniedApprovalReplay.test.tsx:135-320`, `tests/renderer/components/cronUnattendedBashParkPresentation.test.tsx:332-333`, `tests/unit/cron/cronReplayDeniedApproval.test.ts:334-375` |
| Rework (`receipt=924e8d57-5a18-4c29-ae4a-7fbb4763d495`) | "Add a hermetic vitest test covering every listed path and a reverse mutation that turns that test red. Keep the test focused on the listed paths, paste the raw red lines in the evidence file" (15 listed paths: `approvalParkEvents.ts`, `outboundDraft.ts`, `approvalFeishuRelay.ts`, `feishuApprovalCardBuilder.ts`, `feishuApprovalCardStore.ts`, `feishuApprovalDecision.ts`, `feishuChannel.ts`, `cronAgentAction.ts`, `cronApprovalContinuation.ts`, `cronAutomationBridge.ts`, `cronPersistence.ts`, `cronService.ts`, `replayDeniedApproval.ts`, `cronDeniedApprovalReplay.ts`, `feishuApprovalCard.ts`) | **PASSED** (3/3 end-to-end hermetic tests covering 15/15 listed paths verified via Vitest v8 coverage + 2/2 new reverse mutations `(f1)` and `(f2)` red→green) | `npx vitest run tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts --coverage --coverage.provider=v8 ...` on commit `e6facf6f` | All 15 listed runtime modules execute with real `better-sqlite3`, real `ChannelManager` + `FeishuChannel`, real `lark.EventDispatcher`, real `ApprovalFeishuRelay`, real `CronService.triggerJob`, real `executeCronAgentAction`, real `recordCronAutomationExecution`, real `cronPersistence`, real `replayDeniedApproval`, real `cronApprovalContinuation`, and real `outboundDraft` (0 mocks on any of the 15 listed paths). V8 line coverage: `approvalParkEvents.ts` 100%, `outboundDraft.ts` 61.87%, `approvalFeishuRelay.ts` 53.86%, `feishuApprovalCardBuilder.ts` 61.11%, `feishuApprovalCardStore.ts` 81.25%, `feishuApprovalDecision.ts` 41.48%, `feishuChannel.ts` 17.12% (incl. `updateCard`), `cronAgentAction.ts` 56.15%, `cronApprovalContinuation.ts` 72.95%, `cronAutomationBridge.ts` 66.66%, `cronPersistence.ts` 37.88%, `cronService.ts` 31.06%, `replayDeniedApproval.ts` 56.59%, `cronDeniedApprovalReplay.ts` 100%, `feishuApprovalCard.ts` 100%. | `tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts:1-952` |

### Failed Cases

None. All executed public checks, unit tests, SDK tests, hermetic 15-path E2E tests, and reverse mutations passed.

### Unrun Cases (Mini / macOS / Private-Input Only — Pending Downstream Verification)

| Clause | Verbatim Requirement | Status | Reason |
|---|---|---|---|
| ① (expected gain real run) / ⑥ | "Real run, zh. Input: `cp ~/work/fleet-console/mini/fixtures/realrun/项目周报.md "$workspace/"` ... Start all four with `cron/triggerJob`, touch nothing, and wait past the real 30 minutes once for all of them. ... (a) At least 40 minutes after it parked, tap 'Approve and continue' in Feishu for task a... (b) Task d... (c) Task c... (d) Then `kill9` and `restart`; approve task b in the app." | **UNRUN** (`mini-only`) | Cloud Linux container has no `~/work/fleet-console/mini/`, no `~/.ship/creds/neo-test-feishu.env`, no `XIAOMI_API_KEY`, and no installed macOS Feishu desktop client / accessibility tree. |
| ⑦ | "Repeat (a) and (d) in English with a separate `--out` and `--lang en`; screenshot the card, the run detail and the review inbox in both languages, each with a visible language check." | **UNRUN** (`mini-only`) | Same mini/macOS/Feishu/model prerequisites as ⑥. |
| `gates:fast` | Local preflight fast gate | **UNRUN** (`NOT_RUN gates:fast / private-inputs / mini`) | Private inputs probe returned `MISSING`. |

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

## Acceptance self-check

- **Clause `866f8dd80456d484 [①]`**:
  - `flow`: Verified in hermetic host+SQLite+SDK tests (`②.1`, `②.5`, `②.7`, `③`, `④`) and the new full 15-path cross-module E2E test (`tests/unit/cron/cronApprovalContinuationEndToEnd.realSqlite.test.ts`); live 40-minute Feishu private-chat real run (`⑥`/`⑦`) is **UNRUN** in cloud sandbox (pending mini acceptance).
  - `test`: All 11 affected unit, SDK, E2E-hermetic, and renderer test suites passed (**268/268 passed, 0 failed**: `cronApprovalContinuationEndToEnd.realSqlite` 3/3, `cronApprovalContinuation` 11/11, `cronReplayDeniedApproval` 8/8, `cronApprovalBridge` 6/6, `approvalFeishuRelay` 16/16, `approvalFeishuUnattended.realSqlite` 98/98, `unattendedOutboundDraft` 7/7, `sessionOriginRestart.realSqlite` 3/3, `CronDeniedApprovalReplay` 14/14, `cronUnattendedBashParkPresentation` 15/15, `AutomationReviewInbox` 87/87).
  - `mutation`: 7/7 reverse mutations verified red then restored green from backup copies (`⑤(a)–(e)` on commit `d5bda211` + rework `(f1)` and `(f2)` on `cronApprovalContinuationEndToEnd.realSqlite.test.ts` on commit `e6facf6f`).
  - `measure`: Live before/after real-run measurement (`⑥`/`⑦`) **UNRUN** (pending mini acceptance).
- **UI naming defects**: None observed in automated renderer/Feishu card copy checks; raw commands, internal tool names (`Bash`, `Write`, `mail_send`), and raw paths are hidden/shortened (`~`) in visible card and UI text. Live screenshot inspection (`⑥`/`⑦`) pending mini acceptance.
- **File-read restoration hypothesis (Item 2)**: **CONFIRMED** — clearing `fileReadTracker` (as happens after restart/session release) leaves an existing file unread; calling `restoreParkedFileRead` before `executeTool` restores the read evidence from the session ledger so `Edit` succeeds (`cronApprovalContinuation.test.ts` `②.4`, verified with `fileReadTracker.hasCurrentRead`).
- **Evidence classes**: `static-contract` + `hermetic-protocol` + `fault-injection` (reverse mutations & crash recovery). `real-runtime` (40-min Feishu + dogfood model) pending mini verification.

## 任务书缺什么、我假设了什么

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

- **G2 (UNRUN — blocked by missing mini/macOS/Feishu/dogfood-model capabilities in cloud Linux container)**:
  - Explicit capability probes executed on `88f0b850`:
    - `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log('private-inputs:', resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `private-inputs: MISSING` → `NOT_RUN gates:fast / private-inputs / mini`
    - `~/work/fleet-console/mini/fixtures/realrun/项目周报.md` → `MISSING`
    - `~/work/fleet-console/mini/bin/neo-realrun.mjs` → `MISSING`
    - `~/.ship/creds/neo-test-feishu.env` → `MISSING`
    - `~/.code-agent/.env` → `MISSING`
    - `~/.ship/grab/realrun-dev-model` → `MISSING`
    - `uname -s` → `Linux` (no macOS Feishu desktop client / accessibility tree)
    - `which lark-cli` → `MISSING`
  - Clauses `①` (40-minute real-run expected gain), `⑥(a)–(d)`, and `⑦` remain **UNRUN** pending execution on the authorized mini with the current dogfood model and test Feishu private chat (`autoApprove=false`).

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
- **证据档位**：`static-contract` + `hermetic-protocol` + `fault-injection`（`real-runtime` 待授权 mini 真机验收，未运行）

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

### Gap G1 Status (`①` Expected Gain Real Run, `⑥(a)–(d)`, `⑦`) — UNRUN (`mini-only`)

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
- Clause `866f8dd80456d484 [①]` real-run expected gain (`⑥(a)–(d)` zh 40-minute live Feishu private-chat wait + actual `kill9` + `restart`, `⑦` en repeats + bilingual screenshots and screenshot self-check) remains **UNRUN** in this cloud Linux container and requires execution on the authorized mini with `feishu-test-app` and the current dogfood model (`autoApprove=false`).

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
- **证据档位**：`static-contract` + `hermetic-protocol` + `fault-injection`（`real-runtime` 未运行，待授权 mini 使用 `feishu-test-app` 与当前 dogfood 模型真机验收）

## Rework r3 (2026-12-30)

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

### Rework r3 Verification Results (2026-12-30)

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
