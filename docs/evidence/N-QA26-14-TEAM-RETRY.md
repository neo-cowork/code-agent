# N-QA26-14-TEAM-RETRY — Guard persisted team retries against duplicate execution

PR validation · Linux · Node v24.22.3 · code-agent 0.35.0 · Vitest 5.1.2
- Fetched origin/main `8758cfd3f0a8500cc17fa57dcdd618c42db75d12`. Runs R, G, V and S use test commit `b27f27e2569e1bf3323baa5e807e77474f4e6d7d`. R adds the temporary change below. Delivery adds documentation only.
- T = `tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts`. C = `src/host/agent/parallelAgentCoordinator.ts`. Run IDs are local log labels. Numbered excerpts below preserve raw file line numbers from the sandbox.
- T:14–16 uses `createScopedSwarmAgentId` with session `session`, run/tree `team` and local IDs `first` and `target`. In the tables X means exactly `swarm-agent.v1.c2Vzc2lvbg.dGVhbQ.dGVhbQ.dGFyZ2V0`. Counts in order are executeParallel, executor.execute, markNodeDispatched, markNodeTerminal.

## 验收条件对照

### ① b0fc5691fdd92cea · storage

> 让已持久化的节点分别处于 failed、cancelled、blocked、完成、运行中、允许恢复状态。
>
> ① Persisted nodes must separately represent failed, cancelled, blocked, completed, running and recovery-allowed states. Use dispatched with a requires_review decision for durable running, and dispatched with a read-only retry_safe decision for recovery. Also retry during a real held invocation after its executor signals entry.

PASS V rows 1–5, 7–8 below. Each row writes a structured clone under Map key `team`. T:27–80,82–121 construct the checkpoint, read it through controller.getState and check the actual buildAgentTeamRecoveryDecision against the specified classification. T:122–144 initialize a fresh coordinator, restore that checkpoint once and compare both IDs, definitions, statuses, results, resultRef and completedNodeResultRefs against the independent seed. The prior success has output `original:<first scoped ID>` and `agent-team-result:<first scoped ID>-original`. Its reuse_completed decision populates getCompletedTasks through `src/host/agent/parallelAgentDurableRecovery.ts:44–46`. The completed row restores both successes. T:164–176 reads back the terminal update under the same key.

### ② 26c31be223d94f85 · runtime

> 对照 retryTask 各分支，核错误类型、保留成功引用、禁止重复派发，允许恢复者只派一次。
>
> ② Check each retryTask branch, error type, preserved success references, no duplicate dispatch and exactly one permitted recovery.
> - Assert Error with the exact message and ID. Missing definition and active controller give “Task definition not found” and “Task is still running” respectively, including the colon and ID. Ordinary dispatched gives LOGICAL_RUN_STILL_RUNNING, completed LOGICAL_RUN_ALREADY_COMPLETED, and the three terminal cases LOGICAL_RUN_ALREADY_TERMINAL with parenthesized status.
> - Rejections must not re-enter execution, touch references or cause another executor call, dispatch or terminal write. Compare the restored success through getCompletedTasks as well as durable fields. Do not accept a generic rejection or an adapter-only failure.
> - Recovery must return the requested successful result with one executor call and zero fresh dispatch marks. Retry again after settlement and assert no second call and the precise rejection for the controller's observed status. Keep the missing-result invariant separate from eligibility. Test “Retry did not produce a task result” by filtering the requested ID from the real execution return in its own boundary-fault case. No altered results in the matrix.

PASS V. Entry `retryTask(X)` at C:1072–1100 except for the absent ID. T:145–162 compares call deltas and independent before/after snapshots of the complete store and cache. Every eligibility rejection below matched Error and the exact string, with zero additional calls in all four counters and unchanged snapshots. C:852–874,423,503–504 bind recovery to dispatched nodes, track active execution and consume the recovery permission. The controller permits writes so an adapter exception cannot satisfy a guard assertion.

| V row | Input status / decision | Expected | Observed | Assertions | Raw V line |
|---|---|---|---|---|---|
| 1 | failed / failed | LOGICAL_RUN_ALREADY_TERMINAL: X (failed) | PASS exact | T:192,198 | 157 |
| 2 | cancelled / cancelled | LOGICAL_RUN_ALREADY_TERMINAL: X (cancelled) | PASS exact | T:193,198 | 158 |
| 3 | blocked / failed | LOGICAL_RUN_ALREADY_TERMINAL: X (blocked) | PASS exact | T:194,198 | 159 |
| 4 | completed / reuse_completed | LOGICAL_RUN_ALREADY_COMPLETED: X | PASS exact, both cached | T:195,198 | 160 |
| 5 | dispatched Write / requires_review | LOGICAL_RUN_STILL_RUNNING: X | PASS exact | T:196,198 | 161 |
| 6 | retryTask(absent) | Task definition not found: absent | PASS exact | T:201–205 | 162 |
| 7 | dispatched Read / retry_safe, then completed | success X, output retried:X, then LOGICAL_RUN_ALREADY_COMPLETED: X | PASS exact, 1/1/0/1 total | T:164–176,207–212 | 163 |
| 8 | same recovery held at executor entry | Task is still running: X | PASS exact at 1/1/0/0, finally released and awaited, success 1/1/0/1 | T:214–232 | 179 |
| 9 | same recovery, filter X after successful graph return | Retry did not produce a task result: X | PASS exact Error, 1/1/0/1, terminal result persisted | T:234–246 | 180 |

### ③ 67b2cb6c2f4e1405 · test

> 把某个终态误设为可执行应使对应参数化测试转红。
>
> ③ Making one terminal state executable must turn the corresponding parameterized test red. Back up the coordinator outside the tree, temporarily remove blocked alone from its terminal guard, run the focused test, capture the named failing row, restore the backup even on failure and rerun green. Paste raw red lines under `## 反向变异`, reference them here and show zero runtime diff.

PASS R:46,50–51,87–88 and G:5–6 in 反向变异. V row 3 confirms the restored case by name.

### ④ a0be75aaed5e1752 · runtime

> 建议在PR验证。记录所测版本、输入、逐项通过或失败证据和未跑项，复用 src/host/agent/parallelAgentCoordinator.ts#L1078。
>
> ④ Target change-review validation. Record tested revision, inputs and raw per-item pass/fail evidence, totals and anything unrun. Exercise the original coordinator guard, not a copy.

PASS local V and S below. C:1078 checks the live abort controller. C:1094–1100 enters the graph and locates the requested result. Only V row 9 changes the returned array. IPC acknowledgement at `src/host/ipc/swarm.ipc.ts:643` cannot establish settlement. Downstream checks remain open.

### ⑤

> ⑤ Expected gain: maintainers catch an accidental second team execution or loss of the first successful result before integration.

PASS for this regression suite. R:50–75 exposes duplicate execution. V rows 1–8 enforce reference and cache preservation at T:152–176. No production behavior change.

## 反向变异

R and G ran `npx vitest run --maxWorkers=2 tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts`. A mktemp backup outside the tree and an EXIT trap protected C. Only C:1089 changed, from `['failed', 'cancelled', 'blocked']` to `['failed', 'cancelled']`. R blob `1ff09384ff90f97183ccb592b335d682be91b96e`. Expected one failing blocked row, observed exit 1.

R /tmp/qa-red
```
    46	     × rejects blocked before execution 28ms
    50	 FAIL  tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects blocked before execution
    51	AssertionError: promise resolved "{ success: true, …(11) }" instead of rejecting
    65	+   "output": "retried:swarm-agent.v1.c2Vzc2lvbg.dGVhbQ.dGVhbQ.dGFyZ2V0",
    66	+   "role": "explore",
    67	+   "startTime": 1798560513644,
    68	+   "success": true,
    69	+   "taskId": "swarm-agent.v1.c2Vzc2lvbg.dGVhbQ.dGVhbQ.dGFyZ2V0",
    75	 ❯ Object.rejectWithoutEffects tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts:157:23
    87	 Test Files  1 failed (1)
    88	      Tests  1 failed | 8 passed (9)
    89	   Start at  16:08:25
    90	   Duration  8.35s (transform 51%, import 47%, tests 1%)
```
G /tmp/qa-green after restoration, expected nine passes, observed exit 0
```
     5	 Test Files  1 passed (1)
     6	      Tests  9 passed (9)
     7	   Start at  16:08:36
     8	   Duration  10.85s (transform 58%, import 40%, tests 1%)
```
Backup cmp succeeded. `git diff --exit-code origin/main -- src` returned 0 with no output. Restored C blob `318f3f9e43f23f390aa21afa4b0fddf192078abd`.

## Acceptance self-check

### Passed

- [x] V — `npx vitest run tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts tests/unit/agent/parallelAgentCoordinator.test.ts tests/unit/agent/agentTeamDurableRecovery.test.ts --reporter=verbose --maxWorkers=2`. Expected all three suites green. Observed 82 passed, 0 failed, 0 skipped including the nine above. Repeated runs are excluded from this total.
- [x] V /tmp/qa-review
```
   157	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects failed before execution 9ms
   158	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects cancelled before execution 3ms
   159	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects blocked before execution 5ms
   160	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects completed before execution 4ms
   161	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects running before execution 4ms
   162	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects a missing definition 13ms
   163	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > recovers a read-only dispatch once and rejects the settled retry 49ms
   179	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects an active retry after executor entry 50ms
   180	 ✓ tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects a missing result after real execution 440ms
   182	 Test Files  3 passed (3)
   183	      Tests  82 passed (82)
   184	   Start at  16:09:33
   185	   Duration  9.09s (import 51%, transform 38%, tests 9%, setup 1%)
```
- [x] S — `npx eslint tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts`, `wc -l` (<1,000), `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs`, `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`, `npm run typecheck`. Expected exit 0 for each. Both ratchets passed without baseline edits. Root typecheck covers src (tsconfig.json:25).
- [x] S /tmp/qa-checks
```
     1	eslint exit=0
     2	247 tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts
     3	[host-chinese-error-ratchet] 扫描 602 个 host 源文件
     4	[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
     5	[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
     6	[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
     7	[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
     8	[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
     9	[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
    10	[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
    11	docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
    12
    13	> code-agent@0.35.0 typecheck
    14	> node node_modules/typescript7/bin/tsc --noEmit
    15
    16	typecheck exit=0
```

### Failed runs and recovery

- R failed intentionally as detailed above. No remaining public check failures.
- F /tmp/qa-first:72–84,97–101,114–118,132. Initial focused verbose run on the fetched baseline with test blob `8731a76e85cdc227e45b7dece96ef82b00e81565` used unscoped target. Expected rows 7–9 to pass. Recovery returned success false, the held retry received LOGICAL_RUN_STILL_RUNNING and the fault wrapper had no successful result to filter. Scoped registration requires matching IDs (`src/host/agent/spawnGuard.ts:330–336`). One fixture repair with scoped IDs brought all three to green (V:163,179–180).
```
    72	 FAIL  tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > recovers a read-only dispatch once and rejects the settled retry
    73	AssertionError: expected { success: false, output: '', …(10) } to match object { taskId: 'target', …(2) }
    97	 FAIL  tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects an active retry after executor entry
   100	Expected: "Task is still running: target"
   101	Received: "LOGICAL_RUN_STILL_RUNNING: target"
   114	 FAIL  tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts > retryTask from a persisted team checkpoint > rejects a missing result after real execution
   117	Expected: "Retry did not produce a task result: target"
   118	Received: "expected [ { success: false, …(11) } ] to deep equally contain ObjectContaining{…}"
   132	      Tests  3 failed | 6 passed (9)
```
- Bootstrap on baseline, /tmp/retry-ci.log:17 — `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org` during ONNX install. Used .agents/environment.json cloud fallback `npm ci --ignore-scripts --replace-registry-host=always` and `npm run rebuild-native:system`. /tmp/team-install:17 — `[rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3`.

### Unrun and pending

- [ ] Probe P, baseline repository root, stdout line 1 below. `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
```
MISSING
NOT_RUN gates:fast / private-inputs / mini
```
- [ ] Full fast gate on delivered HEAD and mini focus pending. The mini helper is absent. `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/agent tests/unit/agent/parallelAgentCoordinator.retryTask.test.ts tests/unit/agent/parallelAgentCoordinator.test.ts tests/unit/agent/agentTeamDurableRecovery.test.ts` was not run. V directly exercised the three files.
- [ ] Final HEAD CI typecheck, PR review and queue prompt gate pending. CI proves only explicit jobs. No manual receipt edits or prompt evaluation.
- Excluded Playwright and browser verification (no UI, renderer or interaction change), full repository tests, live providers, SQLite persistence and IPC. No claims about those paths.

## 任务书缺什么、我假设了什么

The isolated store uses a per-row Map and cloned checkpoints. It models dispatch and terminal writes without adapter contention. The executor is controlled at the public port. Graph scheduling, recovery classification, spawn registration and coordinator guards run normally. The held invocation uses the permitted recovery path to check active-controller precedence. Build instructions govern the tracked evidence and draft delivery. No prompt content, version, runtime, baselines or existing tests changed.
