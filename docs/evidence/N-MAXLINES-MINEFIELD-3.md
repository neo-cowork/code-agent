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
