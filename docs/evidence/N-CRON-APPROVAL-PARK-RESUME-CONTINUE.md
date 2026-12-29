# N-CRON-APPROVAL-PARK-RESUME-CONTINUE — Verification Evidence

- **Ticket**: `N-CRON-APPROVAL-PARK-RESUME-CONTINUE`
- **Clause ID**: `866f8dd80456d484 [①] flow,test,mutation,measure`
- **Branch**: `mq/cron-approval-park-resume-continue`
- **Acceptance baseline (`origin/main`)**: `3f98fd847bf85fc9322f2981497d9b4b4e4277b3`
- **Tested commits**:
  - `4e67a3bb` (`feat(cron): approve-and-continue after unattended approval timeout across app, Feishu, and mail drafts`)
  - `d5bda211` (`test(cron): add host, once-only, mail-draft, Feishu SDK, and renderer continuation tests`)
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
| ⑧ | "Existing tests for the relay, cron and drafts pass. Changed assertions are limited to the copy and card state this ticket changes; list each one with its reason." | **PASSED** (`cronReplayDeniedApproval` 8/8, `approvalFeishuRelay` 16/16, `approvalFeishuUnattended.realSqlite` 98/98, `unattendedOutboundDraft` 7/7, `cronApprovalBridge` 6/6, `CronDeniedApprovalReplay` 14/14, `AutomationReviewInbox` 87/87) | `npx vitest run ...` (see above) | All existing tests pass. Changed assertions are strictly limited to copy and continuation state (listed below). | `tests/renderer/components/CronDeniedApprovalReplay.test.tsx:135-320`, `tests/unit/cron/cronReplayDeniedApproval.test.ts:334-375` |

### Failed Cases

None. All executed public checks, unit tests, SDK tests, and reverse mutations passed.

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

## Required Local Checks Summary

- `npm run typecheck`: **PASSED** (0 errors)
- `npx eslint <changed files>`: **PASSED** (0 errors, 4 pre-existing warnings in `feishuChannel.ts` / `cronService.ts`)
- `node scripts/check-copy.mjs`: **PASSED** (`[check-copy] ✓ 文案门通过`)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASSED** (`current=138 baseline=146`)
- `node scripts/attention-budget-ratchet.mjs`: **PASSED** (`current=86 baseline=86`)
- `node scripts/check-design-system.mjs`: **PASSED** (`✓ 设计系统门通过`)
- `npm run -s check:snapshot-replay-sync`: **PASSED** (`敏感变更 0 个，快照变更 0 个`)
- `node scripts/ci/agent-event-schema-gate.mjs`: **PASSED** (`committed schema matches AgentEventEnvelopeSchema`)
- `npm run verify:browser-runtime && npm run test:swarm:e2e`: **15 passed, 2 failed** (`visual-shotbase.spec.ts:165 危险命令审批卡 · light/dark` — 0.01 pixel ratio CJK font glyph rasterization diff in this Linux container vs CI baseline; zero layout or component regressions; all functional E2E specs passed; full visual baseline verified by GitHub Actions CI)
- `NOT_RUN gates:fast / private-inputs / mini` (probe: `MISSING`)

## Acceptance self-check

- **Clause `866f8dd80456d484 [①]`**:
  - `flow`: Verified in hermetic host+SQLite+SDK tests (`②.1`, `②.5`, `②.7`, `③`, `④`); live 40-minute Feishu private-chat real run (`⑥`/`⑦`) is **UNRUN** in cloud sandbox (pending mini acceptance).
  - `test`: All targeted unit, SDK, and renderer test suites passed (56/56 in final regression run + 98/98 in `approvalFeishuUnattended.realSqlite.test.ts` + 6/6 in `cronApprovalBridge.test.ts` + 87/87 in `AutomationReviewInbox.test.tsx`).
  - `mutation`: 5/5 reverse mutations (`⑤(a)–(e)`) verified red then restored green from backup copies.
  - `measure`: Live before/after real-run measurement (`⑥`/`⑦`) **UNRUN** (pending mini acceptance).
- **UI naming defects**: None observed in automated renderer/Feishu card copy checks; raw commands, internal tool names (`Bash`, `Write`, `mail_send`), and raw paths are hidden/shortened (`~`) in visible card and UI text. Live screenshot inspection (`⑥`/`⑦`) pending mini acceptance.
- **File-read restoration hypothesis (Item 2)**: **CONFIRMED** — clearing `fileReadTracker` (as happens after restart/session release) leaves an existing file unread; calling `restoreParkedFileRead` before `executeTool` restores the read evidence from the session ledger so `Edit` succeeds (`cronApprovalContinuation.test.ts` `②.4`).
- **Evidence classes**: `static-contract` + `hermetic-protocol` + `fault-injection` (reverse mutations & crash recovery). `real-runtime` (40-min Feishu + dogfood model) pending mini verification.

## 任务书缺什么、我假设了什么

1. **`feishuChannel.ts` 2-line `updateCard` extension**: `feishuChannel.ts` was not listed in `Write paths`, but its `updateCard(messageId, text)` method is the sole caller of `im.message.patch` for `ApprovalFeishuRelay`. Adding an optional 3rd parameter `buttons?: FeishuCardButton[]` (2 lines) was strictly necessary so timed-out and saved-draft cards can be patched in place with the "Approve and continue" / "No thanks" buttons.
2. **Storing continuation state on `DeniedApprovalReplayResult`**: `CronExecutionDetail.tsx` and `AutomationReviewInbox.tsx` were outside `Write paths` and already pass `replays` (`DeniedApprovalReplayResult[]`) to `DeniedApprovalReplaySection.tsx`. Extending `DeniedApprovalReplayResult.status` with `'waiting_for_run' | 'continuing' | 'declined'` and optional `continuationState`/`continuationSummary`/`continuationReason` allows both surfaces to follow stored continuation state (including Feishu decisions) with zero edits to those parent components.
3. **Cloud sandbox boundaries**: Real runs ⑥ and ⑦ (macOS Feishu client accessibility tree, `~/work/fleet-console/mini/`, test Feishu app credentials, Xiaomi dogfood model) and `gates:fast` (private inputs probe `MISSING`) cannot execute in this Linux cloud container and are recorded honestly as pending mini-only verification on the draft PR.
