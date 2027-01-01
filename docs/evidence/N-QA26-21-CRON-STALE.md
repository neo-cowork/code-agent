# N-QA26-21-CRON-STALE Evidence

- **Branch**: `mq/qa26-21-cron-stale`
- **Acceptance baseline (`origin/main`)**: `2eefcad274cab679e5428434b06f519ee60ac024`
- **Runtime**: Linux x86_64, Node `v24.15.0`, npm `11.12.1`, Vitest `5.1.2`
- **Production diff**: `git diff -- src/ docs/` → empty (zero production edits)
- **Changed test files**:
  - `tests/integration/agent/cronStaleApproval.test.ts` (661 lines)
  - `tests/integration/agent/cronLoginPauseRoute.test.tsx` (482 lines)
- **Continuity guide reference**: `docs/architecture/task-continuity.md` (lines 13, 31, 39, 43)
- **证据档位**：`hermetic-protocol` + `fault-injection` + `real-runtime`（真实临时文件 SQLite 生产 schema、真实 `SessionRepository`/`PendingApprovalRepository`/`CronService`/`enforceBrowserLoginWallStop`/`notificationService`、jsdom 挂载 `useCronOsNotification`；不含桌面壳 Tauri 原生窗口/真实登录态/外部通道发送）

## Evidence by clause

| Clause ID | Tag | Mode | Input / Entry Point | Expected vs Observed | Raw File & Line | Status |
|---|---|---|---|---|---|---|
| `dcbf8f9c3785f69e` | [①] | flow | `tests/integration/agent/cronStaleApproval.test.ts` (`BOOT_TIME = 2026-12-30T12:00:00.000Z`, `DAY_MS = 86_400_000`) + `tests/integration/agent/cronLoginPauseRoute.test.tsx` (`FIXTURE_ORIGIN_A = http://127.0.0.1:41234`, `MAX_CONSECUTIVE_LOGIN_WALL_STOPS = 3`) | Mixed ordinary + cron approvals cross 24h boundary (`24h - 1ms`, `24h`, `24h + 1ms`) across DB close/reopen + `runStartupMaintenance` + `hydrateApprovalGatesAtBoot`. Login-wall stops 1 & 2 stay unpaused (`enabled: true`, schedule intact), reopen DB + restart `CronService`, stop 3 pauses with `enabled: true` and schedule intact. **Observed**: all assertions passed. | `tests/integration/agent/cronStaleApproval.test.ts:281-634`, `tests/integration/agent/cronLoginPauseRoute.test.tsx:333-384` | PASSED |
| `6e5add57f58103f2` | [②] | runtime | `hydrateApprovalGatesAtBoot`, `resumeSurvivingParkedApproval` (including scheduled branch `decideWakeApproval`), `SessionAutomationService.listParkedApprovals`, `getVoidedApprovalReason`, `useCronOsNotification` | Ordinary surviving rows execute once with original temp cwd; ineligible fresh rows reject with `args_unavailable` (and cwd suffix when missing); boundary/overdue rows of either origin reject with `expired_after_restart_24h`; fresh terminal cron runs reject with `run_ended_after_restart` (excluded from inbox voided list per `toVoidedInboxItem`, returned by `getVoidedApprovalReason`); late/repeated approvals stay rejected with 0 extra executions. Emitted pause `NOTIFICATION_SHOW` payload matches `exec3A.id` / `exec3A.sessionId` / `jobA.id`; clicking it after a newer decoy opens `exec3A.sessionId` once. **Observed**: all assertions passed. | `tests/integration/agent/cronStaleApproval.test.ts:444-659`, `tests/integration/agent/cronLoginPauseRoute.test.tsx:385-448`, `src/host/services/sessionAutomation/sessionAutomationService.ts:966` | PASSED |
| `0e889221d2687c51` | [③] | runtime | Direct reinvocation of `settleCronLoginWallPause(jobA.id, exec3A, false, pauseHooks, ...)`, restart with backdated execution history + tick while paused, second click on same notification ID, second independent job `jobB` (`http://127.0.0.1:41235`) | Blanket restoration mutation caught by `actualPendingIds` / `expectedPendingIds` ID-set failure; duplicate pause notice mutation caught by `jobAHostNotices.map(n => n.code)` raw host-call count failure (`notifyTaskComplete` spied before throttling/dedupe). Reinvoke returns `false`, tick skips while paused, ordinary reminder (`CRON_LOGIN_WALL_STOP`) suppressed on stop 3, repeat click ignored, `jobB` still emits its own pause notice and routes to `exec3B.sessionId`. **Observed**: all assertions passed; both reverse mutations failed red. | `tests/integration/agent/cronLoginPauseRoute.test.tsx:385-481`, `src/host/agent/parkedApprovalSurvival.ts:155-160`, `src/host/cron/cronLoginWallPause.ts:229` | PASSED |
| `b81f67997817025a` | [④] | runtime | Focused integration validation + existing continuity suites + `typecheck` + `eslint` + ratchets | Recorded revision, exact matrix rows/timestamps/IDs/closure reasons, notification counts, navigation calls, passed/failed/unrun items against `docs/architecture/task-continuity.md`. | This file + Vitest run summaries below | PASSED |

## 验收条件对照

- **①**「Park normal and scheduled requests together before expiry. Cross the validity window and restart. Include ages of 24h minus 1 ms, exactly 24h and plus 1 ms at boot. Separately drive consecutive login stops through the product threshold. Verify two do not pause, reopen, then the third pauses with schedule and enabled flag intact.」
  - **Result**: PASS
  - **Proof**:
    - `tests/integration/agent/cronStaleApproval.test.ts` seeds 12 rows on a file-backed production-schema SQLite DB (`BOOT_TIME = 2026-12-30T12:00:00.000Z`, `DAY_MS = 86_400_000`, `HOUR_MS = 3_600_000`):
      - `req-mix1-norm-minus1` (`requestedAt = BOOT_TIME - 86_399_999`): `pending` → `重启前发起 · Bash`
      - `req-mix1-norm-fresh` (`requestedAt = BOOT_TIME - 7_200_000`): `pending` → `重启前发起 · Bash`
      - `req-mix1-norm-exact24h` (`requestedAt = BOOT_TIME - 86_400_000`): `rejected` (`Auto-rejected after restart: expired_after_restart_24h`)
      - `req-mix1-norm-plus1` (`requestedAt = BOOT_TIME - 86_400_001`): `rejected` (`Auto-rejected after restart: expired_after_restart_24h`)
      - `req-mix1-norm-missing` (`requestedAt = BOOT_TIME - 3_600_000`): `rejected` (`Auto-rejected after restart: args_unavailable`)
      - `req-mix1-norm-altered` (`requestedAt = BOOT_TIME - 3_600_000`): `rejected` (`Auto-rejected after restart: args_unavailable`)
      - `req-mix1-norm-nocwd` (`requestedAt = BOOT_TIME - 3_600_000`): `rejected` (`Auto-rejected after restart: args_unavailable (session working directory unavailable)`)
      - `req-mix1-norm-prior` (`requestedAt = BOOT_TIME - 3_600_000`): `rejected` (`Auto-rejected after restart: args_unavailable`)
      - `req-mix1-cron-fresh` (`requestedAt = BOOT_TIME - 7_200_000`, `origin.kind = 'cron'`): `rejected` (`Auto-rejected after restart: run_ended_after_restart`)
      - `req-mix1-cron-minus1` (`requestedAt = BOOT_TIME - 86_399_999`, `origin.kind = 'cron'`): `rejected` (`Auto-rejected after restart: run_ended_after_restart`)
      - `req-mix1-cron-exact24h` (`requestedAt = BOOT_TIME - 86_400_000`, `origin.kind = 'cron'`): `rejected` (`Auto-rejected after restart: expired_after_restart_24h`)
      - `req-mix1-cron-plus1` (`requestedAt = BOOT_TIME - 86_400_001`, `origin.kind = 'cron'`): `rejected` (`Auto-rejected after restart: expired_after_restart_24h`)
    - Closes and reopens SQLite DB with fresh repositories/services; freezes wall time via `vi.useFakeTimers()` + `vi.setSystemTime(BOOT_TIME)`.
    - `tests/integration/agent/cronLoginPauseRoute.test.tsx` drives Job A (`Billing check A`, `http://127.0.0.1:41234`, `*/5 * * * *`) through `CronService.runScheduledJob` + real `enforceBrowserLoginWallStop`: stops 1 & 2 leave `isCronJobLoginWallPaused === false`, `enabled === true`, schedule unchanged; after DB close/reopen and `CronService` restart, stop 3 pauses with `enabled === true`, schedule intact, `nextRunAt === undefined`, `reason: 'login_wall'`, `executionId === exec3A.id`.

- **②**「Judge ordinary approvals by age and original invocation. A fresh matching call with no result survives and executes once on approval. Vary missing call, altered arguments, unresolved directory and prior result separately. Verify rejected status and args_unavailable for ineligible fresh cases, expired_after_restart_24h at and beyond the boundary for either origin. Include a fresh terminal scheduled run with no rejoinable wake. Expect run_ended_after_restart. Late or repeated approval must leave rejected rows non-actionable, with no execution, new run or resumed work. Compare per-ID rows and result records, allowing recorded closure evidence. Notifications must return to the originating record. Match persisted pause execution ID to the settlement and its session and job to the emitted pause notification. Pass that actual show event through the mounted hook, deliver a notification-clicked event for its ID after a newer decoy from another session and assert the original session opens once. No hand-built replacement notification.」
  - **Result**: PASS
  - **Proof**:
    - Repeat boot is idempotent (`boot2.survived === 2`, `boot2.parked === 0`, single `重启前发起 · ` prefix).
    - `resumeSurvivingParkedApproval` on `req-mix1-norm-minus1` returns `{ handled: true, status: 'executed' }`, executes once in its real temp working directory, writes tool result to ledger; second call returns `{ handled: false }` with total `executed.length === 1`.
    - Late/repeated `allow` on all 10 rejected rows: ordinary rows return `{ handled: false }`, cron rows enter `decideWakeApproval` and return `{ handled: true, status: 'lost_race' }`; status, feedback, and ledger message count stay unchanged, `executed.length === 1`.
    - Direct pre-hydrate call to `resumeSurvivingParkedApproval` on `req-direct-cron-ended` returns `{ handled: true, status: 'closed', reason: 'run_ended_after_restart' }`; repeated call returns `{ handled: true, status: 'lost_race' }`; `executed.length === 0`.
    - Inbox projection matches production `toVoidedInboxItem`: `pending` = `['req-mix1-norm-fresh', 'req-mix1-norm-minus1']`; `voided` = 8 non-`run_ended_after_restart` rejected rows; `getVoidedApprovalReason` returns `PARKED_APPROVAL_CLOSURE_SENTENCES.runEndedAfterRestart` for `mix1-cron-fresh` and `mix1-cron-minus1`.
    - `CRON_EXECUTION_SETTLED` matches `{ sessionId: exec3A.sessionId, executionId: exec3A.id, status: 'paused' }`; emitted real `NOTIFICATION_SHOW` event matches `{ jobId: jobA.id, sessionId: exec3A.sessionId, code: 'CRON_LOGIN_WALL_PAUSED', siteOrigin: 'http://127.0.0.1:41234', failure: true }`. Passed verbatim into mounted `useCronOsNotification`, followed by decoy `decoy-newer-notif` (`decoy-other-session`); clicking `actualPauseEventA.id` calls `openSession` once with `exec3A.sessionId`.

- **③**「Catch blanket restoration or a duplicate reminder for one pause. Reinvoke settleCronLoginWallPause against the already paused job with that same execution, then restart and tick while paused. Count exactly one pause-coded host call before downstream delivery throttling or click deduplication, no ordinary reminder on stop three, no extra execution. Distinguish earlier ordinary reminders. Check a second click on the same ID is ignored. A different job reaching its threshold must still notify.」
  - **Result**: PASS
  - **Proof**:
    - `notifySpy = vi.spyOn(notificationService, 'notifyTaskComplete')` spies without replacing the real service.
    - `jobAHostNotices.map(n => n.code)` equals `['CRON_LOGIN_WALL_STOP', 'CRON_LOGIN_WALL_PAUSED']` (round 1 ordinary reminder, round 2 cooldown-suppressed, round 3 pause notice only — no ordinary reminder on stop 3).
    - Direct reinvocation of `settleCronLoginWallPause(jobA.id, exec3A, false, pauseHooks, Date.now())` returns `false`, pause-coded host call count remains `1`, paused settlement count remains `1`.
    - After restart with backdated `started_at`/`scheduled_at` and scheduled tick while paused: log shows `skipped: paused after login wall`, `afterRestartPatchA.calls() === 0`, execution count stays `3`, pause-coded host call count remains `1`.
    - Second `notification-clicked` on `actualPauseEventA.id` keeps `openSession` call count at `1`.
    - Independent Job B (`Inventory check B`, `http://127.0.0.1:41235`) pauses on stop 3 with its own `CRON_LOGIN_WALL_PAUSED` host call and `NOTIFICATION_SHOW` event; total pause-coded job IDs = `[jobA.id, jobB.id]`; clicking routes call #2 to `exec3B.sessionId`.
    - Both reverse mutations caught (see `## 反向变异`).

- **④**「Run focused integration validation against the continuity guide. Record revision, input rows and times, per-item results with raw reasons, IDs, notification counts and navigation calls, and anything unrun.」
  - **Result**: PASS (see `## Required checks and counts` and `## Unrun / Pending checks`).

- **⑤**「Expected gain: regression tests prevent an old approval from restarting ended work and catch repeat alerts or navigation to the wrong conversation.」
  - **Result**: Covered by both new integration specs and confirmed via both reverse mutations.

- **⑥**「Reverse mutations independently with external backups. In “mixed restart” temporarily admit every row through the survival guard. In “single pause route” duplicate the pause notification call. Require the respective ID set and raw count assertions to fail, paste red lines under `## 反向变异` and reference them here. Restore each backup in finally, verify zero production diff and rerun green.」
  - **Result**: PASS (see `## 反向变异` below).

## 反向变异

Each mutation used an independent external backup in a temp dir outside the repository, restored inside `finally`.

### Mutation 1 — “mixed restart”: temporarily admit every row through `classifyParkedToolApprovalForSurvival`
- **Target**: `src/host/agent/parkedApprovalSurvival.ts` (early `return { survive: true, ... }` right after payload object check)
- **Command**: `npx vitest run --maxWorkers=2 tests/integration/agent/cronStaleApproval.test.ts tests/integration/agent/cronLoginPauseRoute.test.tsx` (exit code `1`)
- **Raw failing output**:
```text
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 2 passed (3)

 FAIL  tests/integration/agent/cronStaleApproval.test.ts > N-QA26-21-CRON-STALE mixed restart approval matrix > applies exact 24h boundary, invocation integrity, and cron-origin closure across restart and repeat boot
AssertionError: expected [ 'req-mix1-cron-exact24h', …(11) ] to deeply equal [ 'req-mix1-norm-fresh', …(1) ]

- Expected
+ Received

  [
+   "req-mix1-cron-exact24h",
+   "req-mix1-cron-fresh",
+   "req-mix1-cron-minus1",
+   "req-mix1-cron-plus1",
+   "req-mix1-norm-altered",
+   "req-mix1-norm-exact24h",
    "req-mix1-norm-fresh",
    "req-mix1-norm-minus1",
+   "req-mix1-norm-missing",
+   "req-mix1-norm-nocwd",
+   "req-mix1-norm-plus1",
+   "req-mix1-norm-prior",
  ]

 ❯ tests/integration/agent/cronStaleApproval.test.ts:460:30
    458|     const actualPendingIds = repo.listByKindAndStatus('tool_approval',…
    459|     const actualRejectedIds = repo.listByKindAndStatus('tool_approval'…
    460|     expect(actualPendingIds).toEqual(expectedPendingIds);
       |                              ^
```
- **Defense-in-depth note**: the second test (`closes a fresh pending terminal cron row directly through the scheduled resume branch`) still passed under Mutation 1 because `decideWakeApproval` checks `verdict.wake?.sessionId !== sessionId` and independently rejects when no wake exists.
- **Restored**: backup copied back in `finally`; verified `git diff -- src/ docs/` empty.

### Mutation 2 — “single pause route”: duplicate `notifyCronJobLoginWallPaused` call
- **Target**: `src/host/cron/cronLoginWallPause.ts:229` (duplicated `notifyCronJobLoginWallPaused(paused, execution, loginWall.siteOrigin);`)
- **Command**: `npx vitest run --maxWorkers=2 tests/integration/agent/cronStaleApproval.test.ts tests/integration/agent/cronLoginPauseRoute.test.tsx` (exit code `1`)
- **Raw failing output**:
```text
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 2 passed (3)

 FAIL  tests/integration/agent/cronLoginPauseRoute.test.tsx > N-QA26-21-CRON-STALE login-wall pause threshold, idempotency, and notification click routing > pauses on stop 3 after reopen, emits exactly one pause event routed to the originating session, and still notifies a second job
AssertionError: expected [ 'CRON_LOGIN_WALL_STOP', …(2) ] to deeply equal [ 'CRON_LOGIN_WALL_STOP', …(1) ]

- Expected
+ Received

  [
    "CRON_LOGIN_WALL_STOP",
    "CRON_LOGIN_WALL_PAUSED",
+   "CRON_LOGIN_WALL_PAUSED",
  ]

 ❯ tests/integration/agent/cronLoginPauseRoute.test.tsx:387:48
    385|     // Count host calls BEFORE downstream delivery throttling or click…
    386|     const jobAHostNotices = hostNotices().filter((n) => n.jobId === jo…
    387|     expect(jobAHostNotices.map((n) => n.code)).toEqual([
       |                                                ^
```
- **Restored**: backup copied back in `finally`; verified `git diff -- src/ docs/` empty.

### Post-restoration rerun
- **Command**: `npx vitest run --maxWorkers=2 tests/integration/agent/cronStaleApproval.test.ts tests/integration/agent/cronLoginPauseRoute.test.tsx tests/unit/agent/parkedApprovalCronOrigin.hydrate.test.ts tests/unit/agent/parkedApprovalSurvival.hydrate.test.ts tests/unit/agent/wakeRejoin.realSqlite.test.ts tests/unit/cron/cronLoginWallPause.realSqlite.test.ts tests/renderer/hooks/useCronOsNotification.clickRoute.test.tsx`
- **Result**: `Test Files 7 passed (7)`, `Tests 106 passed (106)`, `Duration 117.53s`

## Required checks and counts

| Check | Result | Raw Summary |
|---|---|---|
| `git diff -- src/ docs/` | PASS | Empty (zero production edits) |
| `wc -l` | PASS | `661 tests/integration/agent/cronStaleApproval.test.ts`, `482 tests/integration/agent/cronLoginPauseRoute.test.tsx` (both < 1,000 lines) |
| `npx eslint tests/integration/agent/cronStaleApproval.test.ts tests/integration/agent/cronLoginPauseRoute.test.tsx` | PASS | Exit code `0`, 0 errors/warnings |
| `node scripts/host-chinese-error-ratchet.mjs` | PASS | `中文 error 字面量 current=138 baseline=146`, `内联中文 current=0 baseline=0` |
| `node scripts/attention-budget-ratchet.mjs` | PASS | `本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103 tolerance=±10%` |
| `npm run typecheck` | PASS | `node node_modules/typescript7/bin/tsc --noEmit` exit code `0` |
| Focused Vitest suite (7 files) | PASS | `cronStaleApproval.test.ts` (2), `cronLoginPauseRoute.test.tsx` (1), `parkedApprovalCronOrigin.hydrate.test.ts` (6), `parkedApprovalSurvival.hydrate.test.ts` (15), `wakeRejoin.realSqlite.test.ts` (34), `cronLoginWallPause.realSqlite.test.ts` (7), `useCronOsNotification.clickRoute.test.tsx` (41) → **7/7 files, 106/106 tests passed** |

## Unrun / Pending checks

- `NOT_RUN gates:fast / private-inputs / mini` — private input probe returned `MISSING`:
  - Probe: `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING` (exit code `0`).
- `NOT_RUN python3 -I ~/work/fleet-console/mini/bin/mq-focus.py ...` — Mac mini local wrapper path is absent in this Linux cloud sandbox; ran all 7 listed Vitest files directly instead.
- `NOT_RUN` Playwright E2E (`verify:browser-runtime` / `test:swarm:e2e`) — zero production renderer/host/UI files changed; test-only PR.
- Pending downstream CI: full `swarm-ci` / `gates:fast` / macOS native notification delivery checks on the pushed HEAD.

## Acceptance self-check

- [x] ① Mixed normal + cron restart matrix covers `24h - 1ms`, `24h`, `24h + 1ms`; login-wall threshold verified as 2 unpaused → reopen → 3 paused with `enabled` and schedule intact.
- [x] ② Ordinary approval cases (matching fresh, missing call, altered args, missing cwd, prior result, boundary/overdue) and terminal cron run (`run_ended_after_restart`) verified per-ID in DB, inbox, `getVoidedApprovalReason`, and ledger; late/repeated approvals stay rejected with 0 extra executions; actual emitted pause `NOTIFICATION_SHOW` routes once to originating session after a newer decoy.
- [x] ③ Reinvoking `settleCronLoginWallPause`, restart + backdated tick while paused, repeat click on same ID, ordinary-vs-pause reminder separation, and independent second job alerting all verified.
- [x] ④ Revision, inputs, timestamps, IDs, closure reasons, notification counts, navigation calls, and unrun checks recorded against `docs/architecture/task-continuity.md`.
- [x] ⑤ Regression coverage added in the two requested write paths only (no edits to existing suites or production code).
- [x] ⑥ Both independent reverse mutations executed with external backups, raw red lines captured above, restored in `finally`, zero production diff confirmed, and rerun green.

## 任务书缺什么、我假设了什么

- **生产 schema 外键**：参考测试 `tests/unit/cron/cronLoginWallPause.realSqlite.test.ts` 使用简化表结构，`cron_executions.session_id` 无外键；本单按要求使用完整生产 `applySchema`，因此 `runThroughRealLoginWallGate` 同步向 `sessions` 表插入真实记录以满足 `FOREIGN KEY (session_id) REFERENCES sessions(id)`。
- **收件箱灰行过滤口径**：`toVoidedInboxItem`（`src/host/services/sessionAutomation/sessionAutomationService.ts:966`）明确将 `run_ended_after_restart` 排除出 `listParkedApprovals()` 灰行列表，仅通过 `getVoidedApprovalReason(sessionId)` 展示；测试同时断言了这两条真实契约（与既有 `parkedApprovalCronOrigin.hydrate.test.ts` 一致）。
- **反向变异断言顺序**：将 `cronStaleApproval.test.ts` 中的 `actualPendingIds` / `actualRejectedIds` 断言置于 `await vi.waitFor(...)` 之前，确保全放行变异第一时间在 ID 集合断言上报错而非先停在 `parkedRuns.length` 计数上。
- **云端环境差异**：`resolveAnswerSideRoot` 探测返回 `MISSING`，按施工环境规则跳过 `gates:fast` 并以 draft PR 交付；`~/work/fleet-console/mini/bin/mq-focus.py` 不存在，改用等价 `npx vitest run --maxWorkers=2 <7 个指定测试文件>` 执行。
- **证据文件提交规则**：按 `Build environment` 段要求将 `docs/evidence/N-QA26-21-CRON-STALE.md` 随同测试文件一并提交到 `mq/qa26-21-cron-stale`，且不包含 `DONE ... <sha>` 行。
