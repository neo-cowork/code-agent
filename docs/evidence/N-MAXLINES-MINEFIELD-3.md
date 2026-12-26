# N-MAXLINES-MINEFIELD-3 Evidence

- **Ticket**: `N-MAXLINES-MINEFIELD-3`
- **Branch**: `mq/maxlines-minefield-3`
- **Acceptance baseline (`origin/main`)**: `c28f9579136dc4ca913b4befc68a37386861d0bf`
- **Code commits (one file per commit)**:
  - `4a924911` `refactor(task): move queue, background run launch and orchestrator factory out of TaskManager`
  - `b259054d` `refactor(agent): move runNormalMode and standard loop helpers out of agentOrchestrator`
  - `108a05ae` `refactor(cron): move executeAction and database job loading/reconciliation out of cronService`
- **Environment**: Linux cloud sandbox, Node `v24.15.0`, npm `11.12.1`, 4 CPUs.

## Scope Justification (Outside Lane Directories)

The ticket explicitly names `src/host/task/TaskManager.ts`, `src/host/agent/agentOrchestrator.ts`, and `src/host/cron/cronService.ts`. No files under `.github/workflows/`, `eslint.config.js`, `scripts/`, or existing test files were modified.

Regression range checked:
- `src/host/task/`: all 37 test files in `tests/unit/task`
- `src/host/cron/`: all 112 test files in `tests/unit/cron` (plus `cronService.topology.contract.test.ts`)
- `src/host/agent/`: all 7 test files in `tests/agent` + all 25 test files in `tests/unit/agent` importing `TaskManager`, `agentOrchestrator`, or `cronService`
- External importers: all 31 test files in `tests/unit/services/commandCenter` and `tests/unit/web`, plus all 67 remaining test files matching `grep -rlE "/(TaskManager|agentOrchestrator|cronService)['\"]" tests` (excluding the JSON fixture `tests/eval/diffbench/fixtures/pure-add-5000.json`).

## 验收条件对照

① **`src/host/task/TaskManager.ts`, `src/host/agent/agentOrchestrator.ts` and `src/host/cron/cronService.ts` are each at 900 effective lines or fewer, read from `effectiveLines` of `node scripts/architecture-debt-report.mjs --json --skip-eslint`; the numbers before and after are in the evidence file.**
- **Result**: PASS
- **Before** (`node scripts/architecture-debt-report.mjs --json --skip-eslint --max-lines 1 --limit 100000` on `c28f9579`):
  - `src/host/task/TaskManager.ts`: `physicalLines=1492`, `effectiveLines=1000`
  - `src/host/agent/agentOrchestrator.ts`: `physicalLines=1243`, `effectiveLines=998`
  - `src/host/cron/cronService.ts`: `physicalLines=1347`, `effectiveLines=996`
- **After** (`node scripts/architecture-debt-report.mjs --json --skip-eslint`):
  - `src/host/task/TaskManager.ts`: `physicalLines=1361`, `effectiveLines=893` (`overEffectiveLimit=false`, **-107** effective lines)
  - `src/host/agent/agentOrchestrator.ts`: `physicalLines=1073`, `effectiveLines=845` (`overEffectiveLimit=false`, **-153** effective lines)
  - `src/host/cron/cronService.ts`: `physicalLines=1150`, `effectiveLines=826` (`overEffectiveLimit=false`, **-170** effective lines)
  - `totalOverThreshold=104` (unchanged threshold)

② **Pure move: behaviour and public exports unchanged; no exemption added, no change to the max-lines threshold or the architecture-debt gate; every new file is at 900 effective lines or fewer; the unit tests for task, agent and cron and the typecheck are green.**
- **Result**: PASS (with two pre-existing Linux failures and one transient clock-tick flake documented below; `origin/main` parity verified for the two integration failures)

### Block → New File → Lines

| Source file | Moved block(s) | New file | Physical lines | Effective lines |
|---|---|---|---:|---:|
| `src/host/task/TaskManager.ts` | `enqueueTask`, `removeFromQueue`, `updateQueuePositions` | `src/host/task/taskManagerQueue.ts` | 127 | 93 |
| `src/host/task/TaskManager.ts` | `startBackgroundTask` | `src/host/task/taskManagerBackgroundRun.ts` | 115 | 98 |
| `src/host/task/TaskManager.ts` | `createOrchestrator`, `isBackgroundApprovalDetached` | `src/host/task/taskManagerOrchestrator.ts` | 76 | 65 |
| `src/host/agent/agentOrchestrator.ts` | `runNormalMode` | `src/host/agent/orchestrator/normalModeRunner.ts` | 172 | 154 |
| `src/host/agent/agentOrchestrator.ts` | `automaticEffort` selection, routing resolution logging/notice, session memory preference reading | `src/host/agent/orchestrator/standardLoopHelpers.ts` | 115 | 99 |
| `src/host/cron/cronService.ts` | `executeAction` | `src/host/cron/cronActionExecutor.ts` | 123 | 103 |
| `src/host/cron/cronService.ts` | `loadJobsFromDatabase`, `reconcileJobsFromDatabase`, `cronDefinitionFingerprint`, `rowCloudJobId` | `src/host/cron/cronJobLoader.ts` | 180 | 157 |

All 7 new files are well under 900 effective lines (max is 157).

### Export Lines Before vs After

- `src/host/task/TaskManager.ts`: **EXACTLY IDENTICAL**
- `src/host/agent/agentOrchestrator.ts`: **EXACTLY IDENTICAL**
- `src/host/cron/cronService.ts`: same set of exports; the only diff on an `^export ` line is removing the trailing private statement ` const execAsync = promisify(exec);` that previously shared line 102 with `export { computeCronFireJitterMs } from './cronExecutionPolicy';`:
  ```diff
  -export { computeCronFireJitterMs } from './cronExecutionPolicy'; const execAsync = promisify(exec);
  +export { computeCronFireJitterMs } from './cronExecutionPolicy';
  ```

### `git diff --stat origin/main..HEAD` (code commits)

```text
 src/host/agent/agentOrchestrator.ts                | 226 +++--------------
 src/host/agent/orchestrator/normalModeRunner.ts    | 171 +++++++++++++
 src/host/agent/orchestrator/standardLoopHelpers.ts | 114 +++++++++
 src/host/cron/cronActionExecutor.ts                | 122 ++++++++++
 src/host/cron/cronJobLoader.ts                     | 179 ++++++++++++++
 src/host/cron/cronService.ts                       | 267 +++------------------
 src/host/task/TaskManager.ts                       | 217 ++++-------------
 src/host/task/taskManagerBackgroundRun.ts          | 114 +++++++++
 src/host/task/taskManagerOrchestrator.ts           |  75 ++++++
 src/host/task/taskManagerQueue.ts                  | 126 ++++++++++
 10 files changed, 1007 insertions(+), 604 deletions(-)
```

No changes to `eslint.config.js`, `scripts/`, `.github/workflows/`, or existing test files.

### `git diff --color-moved=dimmed-zebra --color-moved-ws=allow-indentation-change` Summary

Parsed ANSI output across `origin/main..HEAD`:
- `moved_del=453`, `moved_add=453` (lines verified byte-for-byte moved ignoring indentation)
- `plain_del=151`, `plain_add=554`

Remaining non-moved differences explained:
1. New file banners, imports, and `export interface *Deps` parameter contracts in the 7 new modules.
2. `this.<field>` / `this.<method>` inside moved bodies rewritten to `deps.<field>` / `deps.<method>` (mutable/live references like `waitingQueue`, `queueTimeouts`, `sessionStates`, `backgroundRuns`, `jobs`, `executions`, `workingDirectory`, `sessionId`, `semaphore`, `config.queueTimeout`, `isInitialized`, `jobsReconcileInFlight` are read through `deps` or getters at the moment of use, never snapshotted before an `await`).
3. Short delegating methods left on `TaskManager`, `AgentOrchestrator`, and `CronService` so all mocked/spied private methods stay on the class:
   - `TaskManager`: `handleAgentEvent`, `persistEventToSession`, `getOrCreateOrchestrator`, `trackEventHandling` (plus `startBackgroundTask`, `enqueueTask`, `removeFromQueue`, `updateQueuePositions`, `createOrchestrator`).
   - `AgentOrchestrator`: `runNormalMode`, `runStandardAgentLoop`, `applyTurnSystemContext`, `resolveTurnRouting`, `resolveExplicitAgentRouting`, `pendingSteerMessages`, `setExecutionTopology`, `interruptAndContinue` (CJK preserved).
   - `CronService`: `executeAction`, `loadJobsFromDatabase`, `reconcileJobsFromDatabase`, `runScheduledJob`, `notifyWakeOnJobCompleted`, `createJob` (CJK preserved).
4. `cronActionExecutor.ts` accepts an `executeDemo` callback so it never imports `cronDemoAction.ts` or `cronService.ts` (avoiding transitive circular dependency via `cronDemoAction.ts` `import type { CronService }`).
5. Unused imports removed from the three source files, plus `const execAsync = promisify(exec);` moved to `cronActionExecutor.ts`.
6. Overlap regions untouched: `TaskManager.resumeExistingDurableRun` & `executeTask` (#5296), `agentOrchestrator.ts` `auxiliaryRun, telemetryTurnSource: options?.telemetryTurnSource,` (#5378).

③ **Reverse mutation: delete one moved-out export, the callers go red, restore, green. Back up the file first, paste the raw red lines of the typecheck or of a named test, and restore from the backup copy, not with `git checkout -- <file>`. Do this once for each of the three source files.**
- **Result**: PASS (see `## 反向变异` below)

④ **Expected gain: the next worker who adds a few lines to one of these three files can merge without splitting unrelated code first, because each has at least 100 lines of room.**
- **Result**: PASS — remaining room below 1000 effective lines:
  - `src/host/task/TaskManager.ts`: `1000 - 893 = 107` effective lines
  - `src/host/agent/agentOrchestrator.ts`: `1000 - 845 = 155` effective lines
  - `src/host/cron/cronService.ts`: `1000 - 826 = 174` effective lines

## 反向变异

Each file was backed up to `/tmp/mut_bak/<file>.bak` via `cp -p`, mutated by removing `export` and renaming the exported function so callers fail compilation, verified red with `npm run -s typecheck`, restored via `cp -p <bak> <file>` (verified with `diff -u` → `RESTORE_EXACT_MATCH=OK`), and verified green with `npm run -s typecheck`.

1. **`TaskManager.ts` → `src/host/task/taskManagerQueue.ts` (removed export `updateTaskManagerQueuePositions`)**
   ```text
   src/host/task/TaskManager.ts(58,62): error TS2305: Module '"./taskManagerQueue"' has no exported member 'updateTaskManagerQueuePositions'.
   src/host/task/taskManagerQueue.ts(50,3): error TS2552: Cannot find name 'updateTaskManagerQueuePositions'. Did you mean '_MUTATED_updateTaskManagerQueuePositions'?
   src/host/task/taskManagerQueue.ts(110,3): error TS2552: Cannot find name 'updateTaskManagerQueuePositions'. Did you mean '_MUTATED_updateTaskManagerQueuePositions'?
   MUT_RED_RC=1
   RESTORE_EXACT_MATCH=OK
   MUT_GREEN_RC=0
   ```

2. **`agentOrchestrator.ts` → `src/host/agent/orchestrator/standardLoopHelpers.ts` (removed export `selectAutomaticEffort`)**
   ```text
   src/host/agent/agentOrchestrator.ts(70,67): error TS2305: Module '"./orchestrator/standardLoopHelpers"' has no exported member 'selectAutomaticEffort'.
   MUT_RED_RC=1
   RESTORE_EXACT_MATCH=OK
   MUT_GREEN_RC=0
   ```

3. **`cronService.ts` → `src/host/cron/cronJobLoader.ts` (removed export `loadCronJobsFromDatabase`)**
   ```text
   src/host/cron/cronService.ts(36,10): error TS2305: Module '"./cronJobLoader"' has no exported member 'loadCronJobsFromDatabase'.
   src/host/cron/cronService.ts(1074,23): error TS7006: Parameter 'loaded' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1075,20): error TS7006: Parameter 'job' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1075,25): error TS7006: Parameter 'cloudJobId' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1076,21): error TS7006: Parameter 'definition' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1077,25): error TS7006: Parameter 'jobId' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1078,25): error TS7006: Parameter 'definition' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1078,37): error TS7006: Parameter 'scheduledAt' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1078,50): error TS7006: Parameter 'nextRunAt' implicitly has an 'any' type.
   src/host/cron/cronService.ts(1078,61): error TS7006: Parameter 'missedReason' implicitly has an 'any' type.
   MUT_RED_RC=1
   RESTORE_EXACT_MATCH=OK
   MUT_GREEN_RC=0
   ```

## Local Check Results

- **`npm run typecheck`** (`node node_modules/typescript7/bin/tsc --noEmit`): PASS (exit 0, 0 errors). CI typecheck on final HEAD: pending (will run on PR).
- **`npx eslint <changed files>`**:
  - `src/host/task/TaskManager.ts`, `taskManagerQueue.ts`, `taskManagerBackgroundRun.ts`, `taskManagerOrchestrator.ts`: 0 errors, 0 warnings.
  - `src/host/agent/agentOrchestrator.ts`, `orchestrator/normalModeRunner.ts`, `orchestrator/standardLoopHelpers.ts`: 0 errors, 3 pre-existing warnings (`@typescript-eslint/no-non-null-assertion` on untouched lines 433, 953, 955).
  - `src/host/cron/cronService.ts`, `cronActionExecutor.ts`, `cronJobLoader.ts`: 0 errors, 2 pre-existing warnings (`@typescript-eslint/no-non-null-assertion` on untouched lines 537, 910).
- **`bash scripts/check-circular-deps.sh`** (run staged before each of the 3 commits):
  - Commit 1 (`TaskManager`): `circular deps: 0/0 ✓`
  - Commit 2 (`agentOrchestrator`): `circular deps: 0/0 ✓`
  - Commit 3 (`cronService`): `circular deps: 0/0 ✓`
- **`node scripts/host-chinese-error-ratchet.mjs`**:
  - `中文 error 字面量 current=146 baseline=146`
  - `同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0`
  - `✓ 等于基线，通过（未新增）`
- **`node scripts/attention-budget-ratchet.mjs`**:
  - `本地无守卫静态注入总量 current=86 baseline=86`
  - `实时语音条件路径 current=103 baseline=103 tolerance=±10%`
  - `✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线`
- **`node scripts/ci/host-user-copy-cjk-ratchet.mjs`**:
  - `汇总：files=258/258 targets=1280/1280`
  - `✓ 等于基线，通过（未新增）`
- **`npm run -s check:snapshot-replay-sync`**:
  - `[snapshot-replay-sync-gate] ✓ 快照基线与模型可见行为面同步（base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全）`
- **Additional non-private checks from `scripts/gates-fast.mjs`**:
  - `bash scripts/check-provider-symmetry.sh --quiet`: `OK`
  - `node scripts/shell-fail-loud-lint.mjs`: `扫描 48 个 .sh 文件，命中 0 处（基线上限 0） ✓ 通过`
  - `node scripts/ci/check-no-direct-app-exec.mjs`: `扫描 486 个脚本，命中 19 处，其中白名单外 0 处 ✓ 通过`
  - `node scripts/ci/shared-host-boundary.mjs`: `扫描 2442 个目标源文件，违规 0 处 ✓ 通过`
  - `node scripts/ci/user-visible-leak.mjs`: `PASS scanned 2442 files; 0 baseline hits`
  - `bash scripts/check-prompt-version-bump.sh --base origin/main --head HEAD`: `OK`
  - `bash scripts/check-hardcoded-models.sh --file <10 changed ts files>`: all 10 `✓ 检查通过，无违规`
  - `node scripts/tsc-tests-ratchet.mjs`: `tests+scripts TypeScript errors current=0 baseline=0 delta=0 ✓ 等于基线，通过（未新增）`
- **`npm run gates:fast`**: **UNAVAILABLE in cloud sandbox** (fails at `inputs` gate before running any checks because the external private archive repo `../code-agent-private-archive/eval` is not mounted in this environment):
  ```text
  ✗ gates:fast FAILED: FAIL: private inputs missing. receipt=40a35aef-2c09-43c4-8910-70e11dc6184f
  ```
- **Vitest runs (`--maxWorkers=2 --reporter=dot --silent=true`)**:
  - Note: `~/work/fleet-console/mini/bin/mq-focus.py` is a local Mac mini script unavailable in the Linux cloud sandbox. Running all 4 directories together (`tests/unit/agent` alone has 492 files) exceeded the 10-minute command timeout, so suites were run in focused batches covering all files in `tests/unit/task`, `tests/unit/cron`, `tests/agent`, and every test file importing `TaskManager`, `agentOrchestrator`, or `cronService`.
  - **Batch 1** (`tests/unit/task`, `tests/agent`, `tests/unit/cron/cronService.topology.contract.test.ts`, 25 `tests/unit/agent` importer files): `75 passed | 1 failed (76)`, `3012 passed | 1 failed | 2 skipped (3015)`.
    - The single failure `tests/unit/task/backgroundRequestedWriteBoundedBaseline.test.tsx > delegate_task empty final bound=true > complete` passed on isolated rerun (`7 passed | 14 skipped`) and again in the full file rerun in Batch 2 (`113/113` files green) — Linux coarse-clock-tick flake.
  - **Batch 2** (`tests/unit/task/backgroundRequestedWriteBoundedBaseline.test.tsx` + all 112 files in `tests/unit/cron`): `113 passed (113)`, `1677 passed (1677)`.
  - **Batch 3** (31 importer files in `tests/unit/services/commandCenter` and `tests/unit/web`): `31 passed (31)`, `471 passed (471)`.
  - **Batch 4** (67 remaining importer test files across `tests/`): `65 passed | 2 failed (67)`, `890 passed | 3 failed (893)`.
    - Both failing files were re-run directly on `origin/main` (`c28f9579`) and failed identically:
      - `tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts`: 2/2 failed on both branch and `origin/main` (`RC_REMINDERS=1`, `fault-injection model did not receive reminders_create`).
      - `tests/integration/web/ptcRequests.test.ts > preserves the closed web request byte for byte at HTTP egress in shadow mode`: failed on both branch and `origin/main` (`RC_PTC_WEB=1`, `TypeError: fetch failed / connect ECONNREFUSED 127.0.0.1`). The other 7 cases (including `desktop`, which imports `TaskManager`) passed.

- **Noticed / out of scope**:
  - Pre-existing `user-visible-leak` warnings to tighten baseline in `src/renderer/i18n/capabilityHub.ts`.
  - Pre-existing `@typescript-eslint/no-non-null-assertion` warnings in untouched lines of `agentOrchestrator.ts` and `cronService.ts`.
  - Pre-existing `TypeError: tasks is not iterable` logged during `delegateRemindersCreateFaultInjection.test.ts` on both branch and `origin/main` (from `src/host/services/planning/taskStore.ts:98`).
  - Pre-existing Linux failure in `tests/integration/web/ptcRequests.test.ts` (`web` case ECONNREFUSED on both branch and `origin/main`).

## Acceptance self-check

- [x] ① All three files <= 900 effective lines (`893`, `845`, `826`), before/after recorded.
- [x] ② Pure move: exports identical (minus trailing private statement on `cronService.ts` line 102), no changes to `eslint.config.js` / `scripts/` / `.github/workflows/` / existing tests, all 7 new files <= 900 effective lines (`65`–`157`), typecheck green, ratchets green, circular deps `0/0`, snapshot replay sync green.
- [x] ③ Reverse mutation performed for all three source files with backup, raw red `TS2305` output, exact backup restore, and green typecheck.
- [x] ④ Each source file now has >= 100 effective lines of headroom below 1000 (`107`, `155`, `174`).
- [ ] `npm run gates:fast`: blocked in cloud sandbox by missing external private archive `../code-agent-private-archive/eval`; all non-private checks inside `gates:fast` were run directly and passed.
- [ ] Full `tests/unit/agent` (492 files): only the 25 files importing the three targets plus `tests/agent` (7 files) were run locally due to the 10-minute command timeout. Authoritative full CI runs on the PR.

## 任务书缺什么、我假设了什么

1. **Missing `~/work/fleet-console/mini/bin/mq-focus.py`**: Cloud Linux sandbox does not have Mac mini local scripts. Substituted `npx vitest run --maxWorkers=2 --reporter=dot --silent=true` across `tests/unit/task`, `tests/unit/cron`, `tests/agent`, and all importer test files.
2. **Missing `../code-agent-private-archive/eval`**: `npm run gates:fast` fails immediately on its `inputs` gate in the cloud sandbox. Ran every non-private gate from `scripts/gates-fast.mjs` directly instead and recorded the exact `gates:fast` receipt (`40a35aef-2c09-43c4-8910-70e11dc6184f`) honestly.
3. **Full `tests/unit/agent` runtime**: With 492 files, running all of `tests/unit/agent` with `--maxWorkers=2` exceeded the 10-minute command timeout. Ran all 25 `tests/unit/agent` files that import `TaskManager`, `agentOrchestrator`, or `cronService` plus all 7 files in `tests/agent`; the remaining unrelated agent tests are left to PR CI.
4. **`cronService.ts` line 102**: `export { computeCronFireJitterMs } from './cronExecutionPolicy'; const execAsync = promisify(exec);` shared one line. Dropping the unused `execAsync` statement changes the text of that line while leaving the export statement itself identical.
5. **Pre-existing failures on `origin/main`**: `delegateRemindersCreateFaultInjection.test.ts` (2 tests) and `ptcRequests.test.ts` (`web` case) were verified failing identically on `origin/main` (`c28f9579`) and are not regressions from this refactor.

---

## Rework r1 — Hermetic Vitest Coverage & Reverse Mutation (`receipt=57e5e171-4cfc-4ce9-ae1a-61aa44442e57`)

### Gap Addressed

The collector could not automatically register the 10 changed source paths because PR #5436 initially added no `.test.ts` file:
1. `src/host/agent/agentOrchestrator.ts`
2. `src/host/agent/orchestrator/normalModeRunner.ts`
3. `src/host/agent/orchestrator/standardLoopHelpers.ts`
4. `src/host/cron/cronActionExecutor.ts`
5. `src/host/cron/cronJobLoader.ts`
6. `src/host/cron/cronService.ts`
7. `src/host/task/TaskManager.ts`
8. `src/host/task/taskManagerBackgroundRun.ts`
9. `src/host/task/taskManagerOrchestrator.ts`
10. `src/host/task/taskManagerQueue.ts`

### New Hermetic Vitest File

Added `tests/unit/host/maxlinesExtractionDelegation.test.ts` (no existing test files modified; all 10 listed source paths imported unmocked and executed hermetically with only external leaf infrastructure mocked):

| Listed Path | Exercised Coverage in `tests/unit/host/maxlinesExtractionDelegation.test.ts` |
|---|---|
| `src/host/task/TaskManager.ts` | `TaskManager.enqueueTask`, `removeFromQueue`, `createOrchestrator`, `startBackgroundTask`, `'event'` emission |
| `src/host/task/taskManagerQueue.ts` | `enqueueTaskManagerTask`, `removeTaskManagerFromQueue`, `updateTaskManagerQueuePositions` (both via `TaskManager` and direct) |
| `src/host/task/taskManagerOrchestrator.ts` | `createTaskManagerOrchestrator` (real `AgentOrchestrator` creation via `TaskManager.createOrchestrator` + uninitialized guard) |
| `src/host/task/taskManagerBackgroundRun.ts` | `startTaskManagerBackgroundRun` (via `TaskManager.startBackgroundTask` lifecycle & cleanup + uninitialized guard) |
| `src/host/agent/agentOrchestrator.ts` | Real `AgentOrchestrator` construction & `runNormalMode` delegation preserving instance hooks (`applyTurnSystemContext`, `runStandardAgentLoop`) |
| `src/host/agent/orchestrator/normalModeRunner.ts` | `runNormalMode` normal path, `sessionStateManager` / `toolSearchService` / `telemetry` cleanup, and structured error event + rethrow path |
| `src/host/agent/orchestrator/standardLoopHelpers.ts` | `selectAutomaticEffort` (explicit override & automatic analysis), `announceRoutingResolution` (matched + null), `readSessionMemoryPreferences` (default, cloned list, error fallback) |
| `src/host/cron/cronService.ts` | Real `CronService` delegation of `executeAction`, `loadJobsFromDatabase`, and `reconcileJobsFromDatabase` |
| `src/host/cron/cronActionExecutor.ts` | `executeCronAction` across `tool`, `ipc`, `demonstration` (missing `executionId` & direct `executeDemo` session recording), and `agent` |
| `src/host/cron/cronJobLoader.ts` | `loadCronJobsFromDatabase` (invalid row skip, `cloud_job_id`, expired one-time disable/persist/missed) & `reconcileCronJobsFromDatabase` (update, add, delete + execution cleanup, uninitialized no-op) |

### 反向变异（Rework r1 — Vitest 回归测试变红验证）

Each mutated file was backed up via `cp -p` to `/tmp/mut_rework_bak/<file>.bak`, mutated in place, verified **RED** with `NO_COLOR=1 npx vitest run tests/unit/host/maxlinesExtractionDelegation.test.ts`, restored byte-for-byte via `cp -p` (not `git checkout -- <file>`, confirmed with `diff -u` → `RESTORE_EXACT_MATCH=OK`), and verified **GREEN** (`9 passed (9)`).

1. **`TaskManager.ts` → `src/host/task/taskManagerQueue.ts` (skipped `updateTaskManagerQueuePositions(deps)` inside `removeTaskManagerFromQueue`)**
   ```text
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts (9 tests | 2 failed) 96ms
      ❯ TaskManager + taskManagerQueue + taskManagerOrchestrator + taskManagerBackgroundRun (4)
        × delegates queue ordering, removal, and cancellation via TaskManager and taskManagerQueue 19ms
        × updates queue positions directly in taskManagerQueue helpers 4ms

   FAIL  tests/unit/host/maxlinesExtractionDelegation.test.ts > N-MAXLINES-MINEFIELD-3 hermetic delegation & extracted modules > TaskManager + taskManagerQueue + taskManagerOrchestrator + taskManagerBackgroundRun > delegates queue ordering, removal, and cancellation via TaskManager and taskManagerQueue
   AssertionError: expected 2 to be 1 // Object.is equality
   - Expected
   + Received
   - 1
   + 2
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts:270:65

   FAIL  tests/unit/host/maxlinesExtractionDelegation.test.ts > N-MAXLINES-MINEFIELD-3 hermetic delegation & extracted modules > TaskManager + taskManagerQueue + taskManagerOrchestrator + taskManagerBackgroundRun > updates queue positions directly in taskManagerQueue helpers
   AssertionError: expected 2 to be 1 // Object.is equality
   - Expected
   + Received
   - 1
   + 2
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts:310:60

   Test Files  1 failed (1)
        Tests  2 failed | 7 passed (9)
   MUT_RED_RC=1
   RESTORE_EXACT_MATCH=OK
   ```

2. **`agentOrchestrator.ts` → `src/host/agent/orchestrator/normalModeRunner.ts` (passed raw `content` instead of `executionContent` to `deps.runStandardAgentLoop`)**
   ```text
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts (9 tests | 1 failed) 90ms
      ❯ AgentOrchestrator + normalModeRunner + standardLoopHelpers (3)
        × delegates AgentOrchestrator.runNormalMode through normalModeRunner and preserves instance hooks 12ms

   FAIL  tests/unit/host/maxlinesExtractionDelegation.test.ts > N-MAXLINES-MINEFIELD-3 hermetic delegation & extracted modules > AgentOrchestrator + normalModeRunner + standardLoopHelpers > delegates AgentOrchestrator.runNormalMode through normalModeRunner and preserves instance hooks
   AssertionError: expected 'Draft outline' to be '[ctx] Draft outline' // Object.is equality
   Expected: "[ctx] Draft outline"
   Received: "Draft outline"
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts:457:42

   Test Files  1 failed (1)
        Tests  1 failed | 8 passed (9)
   MUT_RED_RC=1
   RESTORE_EXACT_MATCH=OK
   ```

3. **`cronService.ts` → `src/host/cron/cronJobLoader.ts` (skipped `deps.executions.delete(jobId)` inside `reconcileCronJobsFromDatabase`)**
   ```text
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts (9 tests | 1 failed) 111ms
      ❯ CronService + cronActionExecutor + cronJobLoader (2)
        × delegates CronService.loadJobsFromDatabase and reconcileJobsFromDatabase to cronJobLoader 14ms

   FAIL  tests/unit/host/maxlinesExtractionDelegation.test.ts > N-MAXLINES-MINEFIELD-3 hermetic delegation & extracted modules > CronService + cronActionExecutor + cronJobLoader > delegates CronService.loadJobsFromDatabase and reconcileJobsFromDatabase to cronJobLoader
   AssertionError: expected true to be false // Object.is equality
   - Expected
   + Received
   - false
   + true
    ❯ tests/unit/host/maxlinesExtractionDelegation.test.ts:678:54

   Test Files  1 failed (1)
        Tests  1 failed | 8 passed (9)
   MUT_RED_RC=1
   RESTORE_EXACT_MATCH=OK
   ```

Restored green verification:
```text
 ✓ tests/unit/host/maxlinesExtractionDelegation.test.ts (9 tests) 85ms
 Test Files  1 passed (1)
      Tests  9 passed (9)
FINAL_GREEN_RC=0
```

### Rework r1 Verification Summary

- `npx vitest run tests/unit/host/maxlinesExtractionDelegation.test.ts`: **1 passed (1), 9 passed (9), 0 failed, 0 skipped**.
- `npx eslint tests/unit/host/maxlinesExtractionDelegation.test.ts`: **0 errors, 0 warnings**.
- `node scripts/tsc-tests-ratchet.mjs`: `tests+scripts TypeScript errors current=0 baseline=0 delta=0 ✓ 等于基线，通过（未新增）`.
- `npm run typecheck`: PASS (0 errors). CI typecheck on final HEAD: pending (will run after push to PR #5436).
- `gates:fast` contract verification (`selectTests` + `validateFiles` + `validateReport` with `tests/unit/host/maxlinesExtractionDelegation.test.ts` registering all 10 changed source paths):
  - `SELECT_TESTS_OK {"files":["tests/renderer/stores/swarmStore.test.ts","tests/unit/agentEventSchemas.test.ts","tests/unit/host/maxlinesExtractionDelegation.test.ts","tests/unit/security/commandSafety.relativeDelete.test.ts"],"matchedRules":[],"packages":[],"testsTypecheck":true}`
  - `VALIDATE_REPORT_OK {"files":4,"tests":72,"passed":72,"hash":"e63710f184d1d4695bd2b23f4398abfff096aade87ad1f4e7aca2a06a434dc2a"}`
- `npm run gates:fast`: still blocked in Linux cloud sandbox by missing external private archive `../code-agent-private-archive/eval` (`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=b1502a1b-ce82-42b0-afca-d9d583ea1478`).
- Ratchets re-verified green: `host-chinese-error-ratchet` (146/146), `attention-budget-ratchet` (86/86, 103/103), `host-user-copy-cjk-ratchet` (258/258, 1280/1280), `check:snapshot-replay-sync` (0 sensitive changes), `shared-host-boundary` (0 violations), `user-visible-leak` (0 baseline hits), `check-provider-symmetry.sh` (OK), `shell-fail-loud-lint` (0/0), `check-no-direct-app-exec` (0 outside whitelist), `check-prompt-version-bump.sh` (OK).
- Line counts re-verified unchanged: `TaskManager.ts` `893`, `agentOrchestrator.ts` `845`, `cronService.ts` `826`; all 7 extracted modules `65`–`157` effective lines.

证据档位：static-contract + hermetic-protocol
（纯重构与受控依赖单元测试，未涉及真实外部 LLM / 网络 / 原生桌面进程；全量 CI 套件随 PR #5436 在 GitHub Actions 运行。）

---

## Rework r2 (2026-12-26)

### Gap Addressed (G1 — Acceptance ②)

> G1 — Acceptance ②: "②只做纯搬移：行为和公开导出不变，不加白名单、不改 max-lines 阈值和 architecture-debt 门，搬出的新文件各自 ≤900 有效行，task、agent、cron 相关单测和 typecheck 全绿" — 【条款②】agent 相关单测缺绿灯证据。只跑了 tests/unit/agent 中直接导入三个原文件的 25 个文件，漏掉搬出的路由事件路径对应的 routingResolvedEvent.test.ts，最终提交也未附该项 CI 结果。

No production code or existing test files were modified in r2 (pure evidence gap; code HEAD remains identical to `43512f89cc35b9c1f5dbfc1e905424089d6993dc`). All prior mutation, diff, export-parity, and line-count proofs remain valid and preserved above.

### Local Explicit Batches Covering Missed Agent & Moved-Call Tests

`~/work/fleet-console/mini/bin/mq-focus.py` is unavailable in the Linux cloud sandbox, so affected agent tests missed by the direct-import filter were identified by tracing every helper call in the extracted modules (including `buildRoutingResolvedEventData` in `src/host/agent/orchestrator/standardLoopHelpers.ts:80,90`, `taskComplexityAnalyzer`, `sessionMemoryPolicy`, `agentNotice`, `agentRequirementsAnalyzer`, `autoAgentRunner`, `spawnDenialTimeout`, `toolSearchService`, `errorClassifier`, `modelErrorDiagnostics`, `sessionTitlePlaceholder`, `sessionStateManager`, and `telemetry`) and run locally in explicit `--maxWorkers=2` batches:

#### 1. Batch A — Missed agent, orchestrator, routing, effort, memory & auto-agent tests (28 files)

Command:
```bash
NO_COLOR=1 npx vitest run --maxWorkers=2 \
  tests/unit/agent/routingResolvedEvent.test.ts \
  tests/unit/agent/routingToolPolicy.test.ts \
  tests/unit/agent/agentRequirementsAnalyzer.test.ts \
  tests/unit/agent/autoAgentCoordinator.test.ts \
  tests/unit/agent/autoAgentDurableRuntime.lease.test.ts \
  tests/unit/agent/autoAgentOrchestrator.realRegistry.test.ts \
  tests/unit/agent/autoAgentRunner.durable.test.ts \
  tests/unit/agent/autoAgentRunner.telemetry.test.ts \
  tests/unit/agent/effortControls.golden.test.ts \
  tests/unit/agent/effortControls.passthrough.test.ts \
  tests/unit/agent/contextAssembly.effortControls.test.ts \
  tests/unit/agent/agentLoop.memoryOff.test.ts \
  tests/unit/agent/agentLoop.turnSystemContext.test.ts \
  tests/unit/agent/runtime/sessionStartMemoryGate.test.ts \
  tests/unit/agent/runtime/dutyFirstRoleRoute.test.ts \
  tests/unit/agent/goalNoticePersistence.test.ts \
  tests/unit/agent/orchestrator/dagManager.test.ts \
  tests/unit/agent/orchestrator/modelConfigResolver.test.ts \
  tests/unit/agent/orchestratorDagSync.test.ts \
  tests/unit/agent/orchestratorGoalSeed.test.ts \
  tests/unit/agent/conversationRuntime.startupCancel.test.ts \
  tests/unit/agent/conversationRuntime.test.ts \
  tests/unit/agent/conversationRuntime.turnScaffoldConsumers.test.ts \
  tests/unit/agent/parentRunLease.test.ts \
  tests/unit/agent/telemetryAdapterFailureIsolation.test.ts \
  tests/unit/planning/taskComplexityAnalyzer.test.ts \
  tests/unit/host/maxlinesExtractionDelegation.test.ts \
  tests/agent/agentOrchestrator.test.ts
```

Raw per-file results & summary (exit 0):
```text
 ✓ tests/unit/agent/conversationRuntime.test.ts (128 tests) 2533ms
 ✓ tests/agent/agentOrchestrator.test.ts (104 tests | 2 skipped) 2711ms
 ✓ tests/unit/agent/conversationRuntime.turnScaffoldConsumers.test.ts (12 tests) 462ms
 ✓ tests/unit/host/maxlinesExtractionDelegation.test.ts (9 tests) 99ms
 ✓ tests/unit/agent/autoAgentCoordinator.test.ts (22 tests) 78ms
 ✓ tests/unit/agent/conversationRuntime.startupCancel.test.ts (3 tests) 8084ms
 ✓ tests/unit/agent/runtime/dutyFirstRoleRoute.test.ts (6 tests) 464ms
 ✓ tests/unit/agent/parentRunLease.test.ts (11 tests) 153ms
 ✓ tests/unit/agent/agentLoop.turnSystemContext.test.ts (8 tests) 136ms
 ✓ tests/unit/agent/autoAgentRunner.durable.test.ts (9 tests) 76ms
 ✓ tests/unit/agent/autoAgentDurableRuntime.lease.test.ts (5 tests) 119ms
 ✓ tests/unit/agent/agentLoop.memoryOff.test.ts (9 tests) 95ms
 ✓ tests/unit/agent/orchestrator/modelConfigResolver.test.ts (21 tests) 37ms
 ✓ tests/unit/agent/autoAgentOrchestrator.realRegistry.test.ts (4 tests) 130ms
 ✓ tests/unit/agent/routingToolPolicy.test.ts (19 tests) 19ms
 ✓ tests/unit/agent/autoAgentRunner.telemetry.test.ts (2 tests) 14ms
 ✓ tests/unit/agent/effortControls.passthrough.test.ts (6 tests) 17ms
 ✓ tests/unit/agent/orchestrator/dagManager.test.ts (28 tests) 17ms
 ✓ tests/unit/agent/routingResolvedEvent.test.ts (6 tests) 10ms
 ✓ tests/unit/agent/orchestratorGoalSeed.test.ts (3 tests) 14ms
 ✓ tests/unit/agent/runtime/sessionStartMemoryGate.test.ts (3 tests) 11ms
 ✓ tests/unit/agent/orchestratorDagSync.test.ts (4 tests) 11ms
 ✓ tests/unit/agent/effortControls.golden.test.ts (1 test) 159ms
 ✓ tests/unit/agent/telemetryAdapterFailureIsolation.test.ts (1 test) 10ms
 ✓ tests/unit/agent/agentRequirementsAnalyzer.test.ts (3 tests) 22ms
 ✓ tests/unit/agent/contextAssembly.effortControls.test.ts (3 tests) 9ms
 ✓ tests/unit/planning/taskComplexityAnalyzer.test.ts (3 tests) 10ms
 ✓ tests/unit/agent/goalNoticePersistence.test.ts (20 tests) 97201ms
 Test Files  28 passed (28)
      Tests  451 passed | 2 skipped (453)
   Duration  146.92s (tests 45%, transform 35%, import 20%)
```

#### 2. Batch B — Additional moved-call dependency tests (23 files)

Command:
```bash
NO_COLOR=1 npx vitest run --maxWorkers=2 --reporter=verbose --silent=true \
  tests/unit/agent/agentLoop.test.ts \
  tests/unit/agent/agentLoop.serviceTier.test.ts \
  tests/unit/agent/deferredToolSessionOwners.test.ts \
  tests/unit/agent/inference.modelDecision.test.ts \
  tests/unit/agent/contextAssembly.test.ts \
  tests/unit/agent/contextAssembly.originalRecall.test.ts \
  tests/unit/agent/contextAssembly.thinkingEvent.test.ts \
  tests/unit/agent/messageProcessor.deferredAutoExecute.test.ts \
  tests/unit/agent/messageProcessorTelemetry.test.ts \
  tests/unit/agent/planModeToolVisibility.test.ts \
  tests/unit/agent/programmaticToolPlan.test.ts \
  tests/unit/agent/sessionToolLifecycle.test.ts \
  tests/unit/agent/runtime/sessionRecoveryRunGate.test.ts \
  tests/unit/agent/runtime/runFinalizer.autoAdvance.test.ts \
  tests/unit/services/toolSearchService.test.ts \
  tests/unit/model/errorClassifier.test.ts \
  tests/shared/modelErrorDiagnostics.test.ts \
  tests/unit/taskManagerErrorPayload.test.ts \
  tests/unit/shared/sessionTitlePlaceholder.recoveryNotice.test.ts \
  tests/unit/shared/sessionTitleShape.test.ts \
  tests/unit/web/agentRouter.test.ts \
  tests/renderer/utils/routingDegradation.test.ts \
  tests/renderer/components/agentNoticeToast.test.ts
```

Per-file pass counts & raw summary (exit 0):
```text
 ✓ tests/renderer/components/agentNoticeToast.test.ts (11 passed)
 ✓ tests/renderer/utils/routingDegradation.test.ts (7 passed)
 ✓ tests/shared/modelErrorDiagnostics.test.ts (14 passed)
 ✓ tests/unit/agent/agentLoop.serviceTier.test.ts (9 passed)
 ✓ tests/unit/agent/agentLoop.test.ts (24 passed)
 ✓ tests/unit/agent/contextAssembly.originalRecall.test.ts (16 passed)
 ✓ tests/unit/agent/contextAssembly.test.ts (67 passed)
 ✓ tests/unit/agent/contextAssembly.thinkingEvent.test.ts (2 passed)
 ✓ tests/unit/agent/deferredToolSessionOwners.test.ts (2 passed)
 ✓ tests/unit/agent/inference.modelDecision.test.ts (19 passed)
 ✓ tests/unit/agent/messageProcessor.deferredAutoExecute.test.ts (17 passed)
 ✓ tests/unit/agent/messageProcessorTelemetry.test.ts (2 passed)
 ✓ tests/unit/agent/planModeToolVisibility.test.ts (9 passed)
 ✓ tests/unit/agent/programmaticToolPlan.test.ts (7 passed)
 ✓ tests/unit/agent/runtime/runFinalizer.autoAdvance.test.ts (4 passed)
 ✓ tests/unit/agent/runtime/sessionRecoveryRunGate.test.ts (2 passed)
 ✓ tests/unit/agent/sessionToolLifecycle.test.ts (23 passed)
 ✓ tests/unit/model/errorClassifier.test.ts (61 passed)
 ✓ tests/unit/services/toolSearchService.test.ts (51 passed)
 ✓ tests/unit/shared/sessionTitlePlaceholder.recoveryNotice.test.ts (185 passed)
 ✓ tests/unit/shared/sessionTitleShape.test.ts (39 passed)
 ✓ tests/unit/taskManagerErrorPayload.test.ts (2 passed)
 ✓ tests/unit/web/agentRouter.test.ts (207 passed)

 Test Files  23 passed (23)
      Tests  780 passed | 3 skipped (783)
   Start at  22:52:35
   Duration  71.43s (import 50%, transform 33%, tests 15%, environment 1%, setup 1%)
```

#### 3. Key Required Regression Files Verification (5 files)

Command:
```bash
NO_COLOR=1 npx vitest run --maxWorkers=2 \
  tests/unit/agent/routingResolvedEvent.test.ts \
  tests/unit/task/TaskManager.persistence.test.ts \
  tests/agent/agentOrchestrator.test.ts \
  tests/unit/cron/cronService.test.ts \
  tests/unit/host/maxlinesExtractionDelegation.test.ts
```

Raw results (exit 0):
```text
 ✓ tests/unit/cron/cronService.test.ts (50 tests) 2312ms
 ✓ tests/unit/task/TaskManager.persistence.test.ts (27 tests) 281ms
 ✓ tests/agent/agentOrchestrator.test.ts (104 tests | 2 skipped) 2319ms
 ✓ tests/unit/agent/routingResolvedEvent.test.ts (6 tests) 11ms
 ✓ tests/unit/host/maxlinesExtractionDelegation.test.ts (9 tests) 82ms

 Test Files  5 passed (5)
      Tests  194 passed | 2 skipped (196)
   Start at  22:54:02
   Duration  24.58s (import 50%, transform 37%, tests 12%, setup 1%)
```

### GitHub Actions CI Evidence on Code HEAD `43512f89cc35b9c1f5dbfc1e905424089d6993dc`

All code and test files in PR #5436 are unchanged since `43512f89cc35b9c1f5dbfc1e905424089d6993dc` (r2 adds only this evidence section). Authoritative CI run [`51998407350`](https://github.com/neo-cowork/code-agent/actions/runs/51998407350) (`Swarm CI (ADR-010)`) passed across all 6 Vitest shards (covering 100% of `tests/unit/agent` [492 files], `tests/agent`, `tests/unit/task`, `tests/unit/cron`, and `tests/unit/host/maxlinesExtractionDelegation.test.ts`), smoke typechecks, and full E2E:

- **`Swarm smoke (unit + integration)`** (`job/160772684028`): `SUCCESS`
  - `node node_modules/typescript7/bin/tsc --noEmit`: PASS (0 errors)
  - `node scripts/tsc-tests-ratchet.mjs`: `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0 ✓ 等于基线，通过（未新增）`
  - `npm --prefix vercel-api run typecheck`: PASS
- **`Unit + renderer vitest (shard 1/6)`** (`job/160773214351`): `SUCCESS` — `Test Files 904 passed | 3 skipped (907)`, `Tests 10505 passed | 38 skipped (10543)` (includes `✓ tests/agent/agentOrchestrator.test.ts (104 tests | 2 skipped)`)
- **`Unit + renderer vitest (shard 2/6)`** (`job/160773214397`): `SUCCESS` — `Test Files 905 passed | 2 skipped (907)`, `Tests 11851 passed | 37 skipped (11888)` (includes `✓ tests/unit/cron/cronService.test.ts (50 tests)`)
- **`Unit + renderer vitest (shard 3/6)`** (`job/160773214342`): `SUCCESS` — `Test Files 907 passed (907)`, `Tests 9810 passed | 16 skipped (9826)`
- **`Unit + renderer vitest (shard 4/6)`** (`job/160773214403`): `SUCCESS` — `Test Files 905 passed | 2 skipped (907)`, `Tests 12921 passed | 50 skipped (12971)` (includes `✓ tests/unit/agent/routingResolvedEvent.test.ts (6 tests) 7ms`)
- **`Unit + renderer vitest (shard 5/6)`** (`job/160773214377`): `SUCCESS` — `Test Files 905 passed | 2 skipped (907)`, `Tests 9931 passed | 59 skipped (9990)`
- **`Unit + renderer vitest (shard 6/6)`** (`job/160773214435`): `SUCCESS` — `Test Files 905 passed | 2 skipped (907)`, `Tests 13310 passed | 82 skipped (13392)`
- **Combined 6-shard Vitest total**: **5,431 passed | 11 skipped (5,442) files, 68,328 passed | 282 skipped (68,610) tests, 0 failed**.
- **`Swarm full (smoke + e2e)`** (`job/160773214387`): `SUCCESS`
- **`Linux bubblewrap integration`** (`job/160772646941`): `SUCCESS`
- **Additional PR gates on `43512f89`**: `Repository Structure Gate` (`51998407326`), `WebServer Boot Gate` (`51998407380`), `Security leak gate` (`51998407391`), `Long-session Scroll Gate` (`51998407360`) — all `SUCCESS`.
- **CI on new r2 evidence commit HEAD**: `pending` (triggers automatically after push to PR #5436; production/test tree is byte-for-byte identical to `43512f89`).

### Refreshed Local Checks (r2)

- **`npm run typecheck`**: PASS (exit 0, 0 errors).
- **`node scripts/tsc-tests-ratchet.mjs`**: `[tsc-tests-ratchet] tests+scripts TypeScript errors current=0 baseline=0 delta=0 ✓ 等于基线，通过（未新增）`.
- **`npx eslint`** (all 11 changed TS files): 0 errors, 5 pre-existing warnings (`@typescript-eslint/no-non-null-assertion` on untouched lines of `agentOrchestrator.ts` and `cronService.ts`).
- **`node scripts/host-chinese-error-ratchet.mjs`**: PASS (`current=146 baseline=146`, bridge `0/0`).
- **`node scripts/attention-budget-ratchet.mjs`**: PASS (`current=86 baseline=86`, voice `103/103`).
- **`node scripts/ci/host-user-copy-cjk-ratchet.mjs`**: PASS (`files=258/258 targets=1280/1280`).
- **`npm run -s check:snapshot-replay-sync`**: PASS (`base=c28f957913，敏感变更 0 个，快照变更 0 个（渲染 0，持久 0），用例 8 条，三层旁路 write-file 齐全`).
- **`node scripts/architecture-debt-report.mjs --json --skip-eslint --max-lines 1 --limit 100000`**: unchanged (`TaskManager.ts=893`, `agentOrchestrator.ts=845`, `cronService.ts=826`; all 7 extracted modules `65`–`157` effective lines).
- **`npm run gates:fast`**: still blocked in Linux cloud sandbox by missing external private archive `../code-agent-private-archive/eval` (`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=eb0925d8-1613-4a90-86a3-92db9bc37e67`).
- **Council suggested checks note**: Pure mechanical code move with no change to turn-resource scoping or persistence write order (`normalModeRunner.ts` preserves exact `sessionId`-keyed `finally` cleanup order; `cronJobLoader.ts` preserves exact DB load/reconcile/persist order); existing persistence and turn-lifecycle regression tests (`TaskManager.persistence.test.ts`, `agentOrchestrator.test.ts`, `conversationRuntime*.test.ts`, `goalNoticePersistence.test.ts`, `maxlinesExtractionDelegation.test.ts`) all passed.

证据档位：static-contract + hermetic-protocol
（纯重构与受控依赖单元测试及 PR 全量 6 分片 Vitest CI 绿灯；未涉及真实外部 LLM / 网络 / 原生桌面进程。）
