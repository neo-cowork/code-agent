# N-FIX-ENV-RESUME-GOAL-SNAPSHOT-DROPPED

Linux x64 Cloud，Node v24.22.3，code-agent 0.35.0，Vitest 5.1.2，better-sqlite3 13.0.3。启动时 origin/main 为 3f98fd847bf85fc9322f2981497d9b4b4e4277b3。生产修复 ac46f3421，最终测试构建 743e845044b34c32b64200ccba6b281a3fb1e9d6。后续提交只包含文档。下文使用本地运行编号，原始日志摘录按文件名和原行号保存在本页。CI 尚待执行，不能代表本地未跑项。

- E = tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts，runId env-run，sessionId env-session，source env-source。
- D = tests/unit/host/runtime/durableGoalContinuation.test.ts，runId goal-run，各例使用独立 SQLite 仓库，source goal-source。
- B = 3f98fd847 加回归断言，09:03:34，red1。G = 743e84504 恢复后的 finalgreen。M1 / M1L / M2 见反向变异。
- 证据档位为 static-contract、hermetic-protocol、fault-injection。Linux 跑真实宿主代码、SQLite、TaskManager、orchestrator 和 AgentLoop。权限助手、联网探针及模型响应为模拟。没有 macOS 设备、原生应用操作或真实网络切换结果。

## 验收条件对照

### c70af24923255b39 [①] device

> src/host/app/envBlockedContinuation.ts 的默认 continueLoop（约 162-197 行，即未传 input.ports 的分支）在停车检查点的 descriptor.goalState 存在时，把它作为 goalRecoverySnapshot 传给 resumeExistingDurableRun，写法与 src/host/app/nativeRecoveryHost.ts 的 347、450 行一致

> 1. From the default environment route with no injected ports assert the checkpoint's entire pending goal state reaches resumeExistingDurableRun unchanged, including original contract, source ID, metadata and same run. Keep the explicit recovery branch green and prove one continuation.

G 通过宿主断言，设备待验。src/host/app/envBlockedContinuation.ts:162–183 对齐 src/host/app/nativeRecoveryHost.ts:347,450。E:168–181,185–224,232–270 在 Notes 任务拒绝后授权，期望默认和显式各续一次。实测两例均保留同一 run、source、desktopVerification=unverified 及完整 pending 快照。原始行见 G 的两条 ② 和 COMPLETED。未更改审批、探针或目录策略。

### 8645c6058b9c8285 [②] test

> tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts 中「② goal (default route)」用例同样断言续跑收到的 goalRecoverySnapshot.contract 等于原目标合同，并删掉说明默认路径漏传的注释；改前该断言失败（收到 undefined），改后通过

> 2. Remove the obsolete omission comment. In “② goal (default route)” require goalRecoverySnapshot.contract equal to the original, just as in the native ports case. Run before editing production and paste the undefined failure, then the passing result. Keep all permission probe, timing, no-extra-user and zero-manual-continue assertions.

B 和 M1 失败，G 通过。E:228–270 保留拒绝时不续跑、静默权限探测、授权后超时上限、一次调用及零新增用户消息、零手点断言。旧注释已删。原始行见 B、M1、G。B 的 completed 与 undefined 同时出现。

### 16070c74824603ba [③] test

> 默认路径续跑后，实际构建 AgentLoop 的配置带原目标合同，已用轮数和 token 预算沿用停车前的数值，不从零开始；用测试断言，不能只凭运行状态变为 completed

> 3. Through continueParkedDurableRun and the default environment path drive actual TaskManager, orchestrator and AgentLoop construction. Use a real checkpoint with a distinct review condition, finite limits and nonzero usage, e.g. recordTurn(3) and snapshot(90,60,30,1200) within budget. Stub external permission and model I/O only. A spy must delegate to real construction.
>    Capture the resulting configuration, first resumed iteration and totals after runtime initialization before fresh usage. Assert contract equality, 3 spent turns, 90 total tokens split 60/30, no reset or double count and carried elapsed time. Assert the next budget boundary at the remaining allowance, including a case where the original review condition is unsatisfied. A completed fixture or options spy alone fails.

G 通过。D:42–88,145–251 保存 Inspect the report，要求 Cite the signed audit number.，限 6 轮、100 tokens、60000 ms。D:170–175 调用 super(config)，D:176–198 在 ModelRouter 返回前读取真实 RunStatsState、TurnTraceRecorder 和 getGoalRecoverySnapshot。原合同与配置相等，已用 3 轮和 1200 ms，首轮 4，90=60+30。模型答 No evidence found. 没有签字审计号。新增 6+4 后第 5 轮达到 100，唯一 goal_complete 为 aborted，未记为 met。见 G READ 和 M1L/M2。覆盖的是预算兜底，没有调用真实评审模型。

### 652ed1a375bc9e46 [④] test

> 非目标任务经默认路径续跑时不传 goalRecoverySnapshot，断网续跑仍带 recoveredWorkingDirectory，现有相关用例通过

> 4. For a non-goal default resume assert the option is absent with an own-property check. For offline resume test with and without goal, verify recoveredWorkingDirectory, start hook, one continuation and unchanged workspace. Check a second park charges only new usage and a duplicate signal cannot start another loop. Simulate the offline checkpoint and recovery probe without disconnecting the host.

G 通过。E:268–269 和 D:226–229 检查 Object.hasOwn 为 false。D:161–246 的 offline 模拟探针先 red 再 green，期望 red 时不启动、green 后启动一次。实测有无目标均保留目录、启动钩子和实际工作目录。模型调用中再发同一信号返回 alreadyContinuing，一次构造。repark 在新增 3+2 后触发 QuotaWaitSuspendError，真实第二次停车 waiting/quota_wait，pending 原合同、4 轮、95=63+32。见 G plain、repark 与 READ。

### efe2956320b6397e [⑤] test

> 检查 src/host/app/durableRunContinuation.ts 约 226-233 行的另一处续跑调用：停车检查点带 goalState 时是否同样漏传，是则一并修复并补用例，否则在交付说明里写明理由

> 5. Prove the non-environment omission with a parked native model checkpoint such as quota wait, then verify the same full snapshot after fixing it. Test a plain stop with prefix unchanged, malformed or terminal goal safety, and no snapshot on ordinary continuation. Document the separate branch and outcomes.

B、M2 证明独立调用漏传。G 通过。src/host/app/durableRunContinuation.ts:141–150,237–248 在重置重试次数前校验 descriptor、快照和 pending 状态。D:99–143 的 quota_wait 精确比对完整状态。普通 user_stop 保留 1. first，只有 sourceMessageId 的旧检查点继续，均不带目标属性。负数、met、缺失状态和无效 workspace 均拒绝，保持 waiting，零 reset 和零 resume。唤醒审批与重试策略未改。

### dca39e54e182b1c5 [⑥] measure

> Expected gain: 目标任务在授权或联网恢复后仍按原目标、验收条件和预算续做，不会退化成普通对话后被误记为完成

> 6. Expected gain: after permission or connectivity returns the user retains the original goal, acceptance condition and remaining budget, avoiding false completion as plain chat. Demonstrate both routes with the production-entry assertions in 2–5 and raw before/after counter values.

同一输入各跑一次，窗口从停靠到首个模型请求前，再观察新增 10 tokens 后的预算判定。M1L 和 M2 每次仅移除相应转发。G 使用相同 D budget 用例。两条路径首请求保留合同及用量从 0/2 变为 2/2，未满足条件时按剩余预算中止 2/2。权限入口另按 E 的默认目标用例比较 B 与 G，合同保留从 0/1 到 1/1。样本不代表线上误报率。

| 路径 | 未转发时首轮 / 总量 (入+出) | 恢复后首轮 / 总量 (入+出) | 下一边界 |
|---|---|---|---|
| offline | 1 / 0 (0+0) | 4 / 90 (60+30) | 5 / 100 (66+34) aborted |
| quota_wait | 1 / 0 (0+0) | 4 / 90 (60+30) | 5 / 100 (66+34) aborted |

### 7

> 7. Back up both fixes. Remove only the default forwarding and run the named default case in tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts. Restore from backup, then remove only the sibling forwarding and run tests/unit/host/runtime/durableGoalContinuation.test.ts. Paste raw failures under ## 反向变异, reference them here, restore from copies without checkout and rerun green.

见反向变异 M1、M1L、M2 及恢复后的 G。

## 反向变异

### B 改生产前的失败与通过

`npx vitest run tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts tests/unit/host/runtime/durableGoalContinuation.test.ts --reporter=verbose`。最初 8 例中 5 失败、3 通过、0 跳过。下列原行号对应改生产之前的测试版本。

red1

```text
60: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > plain stop retains its list prefix without a goal option 12ms
78: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ① slash finishes the same run without another user turn or manual Continue 629ms
81:② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
91: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (native ports) finishes the same run without another user turn or manual Continue 197ms
95: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot
96:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
130:+ Received:
131:undefined
133: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:81:59
143: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses malformed goal before resetting retry allowance
144: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses terminal goal before resetting retry allowance
145: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses missing goal before resetting retry allowance
146:AssertionError: promise resolved "{ runId: 'goal-run' }" instead of rejecting
157: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:103:49
167: FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue
168:AssertionError: expected undefined to deeply equal { …(7) }
181:+ Received:
182:undefined
184: ❯ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts:263:55
196:      Tests  5 failed | 3 passed (8)
```

### M1 和 M1L

从 d05855b24 复制两处生产文件到临时备份，单删 src/host/app/envBlockedContinuation.ts:180 的条件展开。M1 用 `npx vitest run tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts -t '② goal \(default route\)' --reporter=verbose`。1 失败，过滤 2 例。M1L 在相同单行变异下用 743e84504 的 D 追加 `-t 'env_blocked resumes.*budget'`，1 失败，过滤 10 例。两个版本的生产文件和 E 相同，D 后一版对统计实例增加类型检查。

m1

```text
17:② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
24: FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue
25:AssertionError: expected undefined to deeply equal { …(7) }
38:+ Received:
39:undefined
41: ❯ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts:263:55
53:      Tests  1 failed | 2 skipped (3)
54:   Start at  09:09:07
```


m1live

```text
671:env_blocked READ {"iteration":1,"total":0,"input":0,"output":0}
1979: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (budget)
1980:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
2014:+ Received:
2015:undefined
2017: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:231:41
2029:      Tests  1 failed | 10 skipped (11)
2030:   Start at  09:09:48
```

### M2

复制备份恢复默认文件后，在 743e84504 仅删除 src/host/app/durableRunContinuation.ts:243 的目标选项展开，保留校验和 prefix。`npx vitest run tests/unit/host/runtime/durableGoalContinuation.test.ts --reporter=verbose`。2 失败、9 通过、0 跳过。

m2

```text
2676:quota_wait READ {"iteration":1,"total":0,"input":0,"output":0}
8743: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot
8744:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8778:+ Received:
8779:undefined
8781: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:105:59
8791: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > quota_wait resumes once with preserved workspace and accounting (budget)
8792:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8826:+ Received:
8827:undefined
8829: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:231:41
8841:      Tests  2 failed | 9 passed (11)
8842:   Start at  09:10:28
```

### G 恢复后通过

从备份复制回第二个文件，两个 cmp 和 git diff --exit-code 均为 0，mutations.log 末行为 RESTORED。未使用 checkout 还原。下列 finalgreen 行号覆盖全部新增或强化用例。READ 中无 goal 的 env_blocked 第 1 轮是 plain 对照。前两组第 4、5 轮按 offline 和 quota_wait 的顺序排列，最后一组是 repark。

```sh
npx vitest run tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts tests/unit/host/runtime/durableGoalContinuation.test.ts tests/unit/host/runtime/quotaWaitPark.test.ts tests/unit/host/app/nativeRecoveryHost.test.ts tests/agent/agentOrchestrator.test.ts tests/unit/host/runtime/envResumeCalendar.test.ts tests/unit/host/runtime/envResumePark.test.ts tests/unit/host/app/stopAlwaysPark.test.ts --maxWorkers=2 --reporter=verbose
```

finalgreen

```text
62: ✓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > 工作目录管理 > forwards the durable goal recovery snapshot into the resumed AgentLoop 23ms
85: ✓ tests/unit/host/app/nativeRecoveryHost.test.ts > application Native model continuation ports > passes the durable goal snapshot into the adopted live loop 52ms
226: ↓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > morning brief save-draft role mail tool gate > keeps mail_send for a role that really declares mail with the connector enabled
229: ↓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > morning brief save-draft role mail tool gate > leaves a non-save-draft mail prompt for a role without declared tools untouched
397: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot 226ms
398: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > plain stop retains its list prefix without a goal option 13ms
399: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > continues a source-only checkpoint without a goal option 9ms
400: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses malformed goal before resetting retry allowance 11ms
401: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses terminal goal before resetting retry allowance 7ms
402: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses missing goal before resetting retry allowance 25ms
403: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses invalid descriptor goal before resetting retry allowance 8ms
981:env_blocked READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1492}}
2288:env_blocked READ {"iteration":5,"total":100,"input":66,"output":34,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"aborted","inactiveTurns":2,"abortReason":"达到 token 预算上限 100，目标未达成","completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":100,"inputTokensUsed":66,"outputTokensUsed":34,"wallClockElapsedMs":1943}}
2701: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (budget) 2454ms
2982:quota_wait READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1383}}
4290:quota_wait READ {"iteration":5,"total":100,"input":66,"output":34,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"aborted","inactiveTurns":2,"abortReason":"达到 token 预算上限 100，目标未达成","completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":100,"inputTokensUsed":66,"outputTokensUsed":34,"wallClockElapsedMs":1665}}
4666: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > quota_wait resumes once with preserved workspace and accounting (budget) 860ms
4981:env_blocked READ {"iteration":1,"total":0,"input":0,"output":0}
6428: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (plain) 920ms
6757:env_blocked READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1553}}
8059:env_blocked READ {"iteration":5,"total":95,"input":63,"output":32,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":2,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":95,"inputTokensUsed":63,"outputTokensUsed":32,"wallClockElapsedMs":2456}}
9269: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (repark) 2796ms
9336:① slash COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
9341: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ① slash finishes the same run without another user turn or manual Continue 735ms
9344:② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
9349: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue 1016ms
9352:② goal (native ports) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
9353: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (native ports) finishes the same run without another user turn or manual Continue 243ms
```

## 本地检查

G 核心用例 14 通过，相关回归 147 通过、2 跳过。按文件统计，E 3、D 11、quotaWaitPark 3、nativeRecoveryHost 14、agentOrchestrator 102（另跳过上述两例，tests/agent/agentOrchestrator.test.ts:2831,2857）、envResumeCalendar 9、envResumePark 12、stopAlwaysPark 7。失败 0。

finalgreen

```text
9482: Test Files  8 passed (8)
9483:      Tests  161 passed | 2 skipped (163)
9484:   Start at  09:11:09
9485:   Duration  148.54s (import 64%, transform 25%, tests 11%, setup 1%)
```

- `npx eslint src/host/app/envBlockedContinuation.ts src/host/app/durableRunContinuation.ts tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts tests/unit/host/runtime/durableGoalContinuation.test.ts`
- `node scripts/host-chinese-error-ratchet.mjs` 和 `node scripts/attention-budget-ratchet.mjs`
- `npm run typecheck`

以上命令在恢复后的 743e84504 顺序运行。ESLint 无输出，checksfinal 中 PASS 是脚本在命令返回 0 后输出的标记。

checksfinal

```text
1:TEST_PASS
2:ESLINT_PASS
3:[host-chinese-error-ratchet] 扫描 602 个 host 源文件
4:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
5:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
6:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
7:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
8:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
9:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
10:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
12:> code-agent@0.35.0 typecheck
13:> node node_modules/typescript7/bin/tsc --noEmit
15:TYPECHECK_PASS
```

## 未运行或待验

- 私有输入仅在仓库根执行一次 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`。stdout 第 1 行为 `MISSING`。
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] mini 上的 `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/host/runtime tests/unit/host/app tests/agent tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts tests/unit/host/runtime/durableGoalContinuation.test.ts tests/unit/host/runtime/quotaWaitPark.test.ts tests/unit/host/app/nativeRecoveryHost.test.ts tests/agent/agentOrchestrator.test.ts tests/unit/host/runtime/envResumeCalendar.test.ts` 在 Cloud 无脚本，按云端规则不依赖 mini 路径。六个指定文件全部在 G 直接运行。未推断整个目录的 CI 覆盖。
- [ ] macOS 权限、原生 Notes 操作和 Darwin 专属项待本机。Linux 没有切换机器网络。没有 UI、renderer、交互代码变更，Playwright 不适用。
- [ ] 提交后 CI、队列 prompt gate、mini 完整门均待验。仅以具体 job 实际执行项为准。未合并。
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 的 stdout 第 1 行为 `docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json`。版本和回执未修改。说明见 [prompt-changes](../prompt-changes/N-FIX-ENV-RESUME-GOAL-SNAPSHOT-DROPPED.md)。

## Acceptance self-check

- [x] 1、2 默认与显式权限恢复同一 run，一次调用，完整状态及原合同，改前红改后绿。
- [x] 3 构造真实循环，首次模型调用前读数、耗时继承及预算边界。
- [x] 4 非目标属性缺席、offline 目录与钩子、二次停车和去重。
- [x] 5 quota、普通停靠、部分检查点及坏状态拒绝。
- [x] 6 两条生产入口的定量对照，限上述封闭样本。
- [x] 7 两个独立反向变异、备份恢复、复跑。
- [ ] 设备、mini 和 CI 见上。

## 任务书缺什么、我假设了什么

默认权限入口使用原有助手夹具验证授权信号到 task 边界。真实循环用 offline 模型检查点驱动同一默认分支，避免依赖 macOS 权限。重复信号选在首次模型请求仍在执行时注入。第二次停车用模型额度挂起，真实存储读回。使用 goalState 或 isGoalRun 标识潜在目标，坏状态在重试重置之前拒绝。普通仅带来源的检查点照常续跑。测试计数不含 M1/M1L 的过滤项，未将开发中的重复运行相加。

安装时普通 npm ci 的 ONNX 安装脚本报 `getaddrinfo EAI_AGAIN api.nuget.org`，按 .agents/environment.json 使用 `npm ci --ignore-scripts --replace-registry-host=always` 和 `npm run rebuild-native:system`，Node-API smoke 通过。早期测试接线诊断出现 SQLite 未启用和缺少会话导致的保存超时，最终用 WEB_MODE 与真实会话。修复后初次联合运行 try1 为 10 通过、2 失败，SQLite JSON 不保存未设置的 verifyCommand 键。对合同独立使用 toEqual、保留所有实值断言后 try2 为 14 通过。ESLint 的 no-this-alias 和可选测试类型检查的 TS18046 分别以绑定读取方法和实例收窄修正。测试环境 Electron Notification 不可用，日志有捕获的通知告警，未验桌面通知。

额外诊断曾在变异期间限制内存并发运行，过慢后主动终止，不计成绩。恢复后的 743e84504 串行执行 `node node_modules/typescript7/bin/tsc -p tsconfig.tests.json --noEmit`，零诊断，ts-restored 第 1 行记录退出码 0。

## 返修 68a5c7ef-ee6a-40c2-8236-211edd9b9c4a

沿用上文逐字条款、E/D 路径和 run ID。PR #5483 从 9c3c965693902527bf2818c6e0a27a1cebb33abb 继续，origin/main 仍为 3f98fd847bf85fc9322f2981497d9b4b4e4277b3。以下 R1、R2、G5483、C5483、T5483 均以 00baba332d6ed303435f16e96d82b1c5b1ea505c 为测试构建，Linux x64、Node v24.22.3、Vitest 5.1.2。日志名是本轮命令的输出文件名，摘录前缀为原行号。证据档位为 static-contract、hermetic-protocol、fault-injection。

### 验收条件对照增量

D:253–272 新增同一参数化测试。先写入真实 SQLite native model 检查点，再用含 earlier、goal-source 两条用户消息的历史触发 continueParkedDurableRun。未注入恢复端口，任务接收端用 spy 隔离。两种原因均要求只调用一次、session 和 goal-run 不变、历史完整、选中 goal-source 及其 desktopVerification=unverified 元数据、交付完整 pending 快照。D:261 先核对落盘输入，D:270 单独校验转发结果。

| 条款 | 预期与实测（通过） | 原始输出 |
|---|---|---|
| c70af24923255b39 ① | env_blocked 经 src/host/app/envBlockedContinuation.ts:180 满足上述全部断言。Linux 模拟权限助手的默认和显式路径各续一次，原生设备待验 | G5483:9281,9339–9351 |
| 8645c6058b9c8285 ② | E:228–270 合同相等，1100 ms，新增用户和手动继续均为 0。移除后合同为 undefined | G5483:9339,9348，R1:2089–2106 |
| 16070c74824603ba ③ | D:161–250 真实构造及初始化后两路均继承 3 轮、90 tokens 和至少 1200 ms。未提供签名审计编号，耗尽剩余 10 tokens 后均 aborted | G5483:968,2275,2971,4279,4477,4847 |
| 652ed1a375bc9e46 ④ | 非目标无自有属性，offline 两种任务工作目录及启动回调正确，重复信号无第二次构造。二次停车 90→95，60/30→63/32 | G5483:4477,4971,6746,7999,8049,9280,9331–9337 |
| efe2956320b6397e ⑤ | quota_wait 独立经过 src/host/app/durableRunContinuation.ts:237–246，同样选中正确请求和完整状态。普通停止前缀、仅 source、四种拒绝均符合预期 | G5483:822–828,9282，R2:8831–8869 |
| dca39e54e182b1c5 ⑥ | 每路每版本各 1 次 budget，窗口为停车至首次模型调用前，随后观察预算边界。首轮保留原预算由 0/2 到 2/2，迭代 1→4，总量 0→90，输入/输出 0/0→60/30 | R1:672，R2:2655，G5483:968,2275,2971,4279 |
| ⑦ | 两次单行变异均只破坏对应参数，备份恢复后两参数均绿 | 下列反向变异，G5483:9281–9282 |

### 反向变异增量（预期失败）

R1 先复制两份生产文件备份，仅删 envBlockedContinuation.ts:180。运行 `npx vitest run "$E" "$D" -t '② goal \(default route\)|parked goal handoff|env_blocked resumes once.*budget' --maxWorkers=2 --reporter=verbose`。3 失败、1 通过、12 被过滤。

```text
644:② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
672:env_blocked READ {"iteration":1,"total":0,"input":0,"output":0}
1954: × tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once 14ms
1956: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once 5ms
1993: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (budget)
1994:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
2028:+ Received:
2029:undefined
2031: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:231:41
2041: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once
2042:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
2076:+ Received:
2077:undefined
2079: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:270:43
2089: FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue
2090:AssertionError: expected undefined to deeply equal { …(7) }
2103:+ Received:
2104:undefined
2106: ❯ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts:263:55
2118:      Tests  3 failed | 1 passed | 12 skipped (16)
2119:   Start at  09:56:32
```

R2 从副本恢复默认路径，仅删 durableRunContinuation.ts:243。运行 `npx vitest run "$D" --reporter=verbose`。3 失败、10 通过、0 跳过。

```text
2655:quota_wait READ {"iteration":1,"total":0,"input":0,"output":0}
8715: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once 24ms
8716: × tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once 7ms
8735: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot
8736:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8770:+ Received:
8771:undefined
8773: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:105:59
8783: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > quota_wait resumes once with preserved workspace and accounting (budget)
8784:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8818:+ Received:
8819:undefined
8821: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:231:41
8831: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once
8832:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8866:+ Received:
8867:undefined
8869: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:270:43
8881:      Tests  3 failed | 10 passed (13)
8882:   Start at  09:56:53
```

### 恢复后通过

从副本恢复，两个 cmp 和 git diff --exit-code 均成功，输出 RESTORED。G5483 复用上文 G 的八文件完整命令。核心 16/16，合计 163 通过、0 失败、2 跳过。

```text
229: ↓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > morning brief save-draft role mail tool gate > keeps mail_send for a role that really declares mail with the connector enabled
232: ↓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > morning brief save-draft role mail tool gate > leaves a non-save-draft mail prompt for a role without declared tools untouched
822: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot 14ms
823: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > plain stop retains its list prefix without a goal option 6ms
824: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > continues a source-only checkpoint without a goal option 5ms
825: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses malformed goal before resetting retry allowance 6ms
826: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses terminal goal before resetting retry allowance 4ms
827: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses missing goal before resetting retry allowance 4ms
828: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses invalid descriptor goal before resetting retry allowance 4ms
968:env_blocked READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1335}}
2275:env_blocked READ {"iteration":5,"total":100,"input":66,"output":34,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"aborted","inactiveTurns":2,"abortReason":"达到 token 预算上限 100，目标未达成","completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":100,"inputTokensUsed":66,"outputTokensUsed":34,"wallClockElapsedMs":1514}}
2971:quota_wait READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1250}}
4279:quota_wait READ {"iteration":5,"total":100,"input":66,"output":34,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"aborted","inactiveTurns":2,"abortReason":"达到 token 预算上限 100，目标未达成","completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":100,"inputTokensUsed":66,"outputTokensUsed":34,"wallClockElapsedMs":1323}}
4477: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (budget) 582ms
4847: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > quota_wait resumes once with preserved workspace and accounting (budget) 293ms
4971:env_blocked READ {"iteration":1,"total":0,"input":0,"output":0}
6746:env_blocked READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1257}}
7999: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (plain) 296ms
8049:env_blocked READ {"iteration":5,"total":95,"input":63,"output":32,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":2,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":95,"inputTokensUsed":63,"outputTokensUsed":32,"wallClockElapsedMs":1327}}
9280: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (repark) 268ms
9281: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once 23ms
9282: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once 7ms
9331:① slash COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
9337: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ① slash finishes the same run without another user turn or manual Continue 159ms
9339:② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
9348: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue 109ms
9350:② goal (native ports) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
9351: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (native ports) finishes the same run without another user turn or manual Continue 107ms
9480: Test Files  8 passed (8)
9481:      Tests  163 passed | 2 skipped (165)
9482:   Start at  09:57:03
9483:   Duration  23.02s (import 63%, transform 23%, tests 14%)
```

C5483 依次为上文的单次私有输入探针、receipt-path、四文件 ESLint、两条棘轮和 npm run typecheck。T5483 另跑 `node node_modules/typescript7/bin/tsc -p tsconfig.tests.json --noEmit`。PASS 为退出 0 后输出的标记。

```text
1:MISSING
2:docs/eval/prompt-receipts/85e5648e8ad8f0449e06f19ad3756eb00c366e37cd54d89530427b1acf3c33f2.json
3:ESLINT_PASS
4:[host-chinese-error-ratchet] 扫描 602 个 host 源文件
5:[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
6:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
7:[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
8:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
9:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
10:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
11:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
13:> code-agent@0.35.0 typecheck
14:> node node_modules/typescript7/bin/tsc --noEmit
16:TYPECHECK_PASS
```

```text
1:TEST_TYPES_PASS
```

### Acceptance self-check 增量

- [x] ①–⑦ 的宿主断言和两处单行变异已复跑。生产文件和原提示影响说明保持原样。
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] mini mq-focus、完整门、真实 macOS 权限与 Notes、两项 Darwin 邮件测试未运行。无交互或 UI 改动，Playwright 不适用。
- [ ] 最终 HEAD 的 CI、队列 prompt gate 待验，仅按各 job 明确要求计证。未手动生成 receipt。

### 任务书缺什么、我假设了什么（增量）

收集器只列出两处路径，未指定识别算法。采用同一测试的两项独立输入和相互对照的变异，保留原有真实循环测试。收集器重新登记结果待下游确认。首次 npm ci 的 ONNX 安装报 `getaddrinfo EAI_AGAIN api.nuget.org`，按 .agents/environment.json 禁用安装脚本后重装并执行 npm run rebuild-native:system，SQLite smoke 通过。

## PR #5483 CI 返修记录

### 历史失败与合入基线

[52523735878 attempt 2 / job 164558940726](https://github.com/neo-cowork/code-agent/actions/runs/52523735878/job/164558940726) 在 316f37d58199dfd26504396afffe59d53ede14d5 的 Unit + renderer vitest (shard 2/6) 失败。GitHub 注释第 238576 行为 `Process completed with exit code 1.`。inventory 与 non-toggleable 两项失败来自返修单，原日志下载返回 Forbidden，未取得原断言行。

核对开放 PR、分支 mq/fix-env-resume-goal-snapshot-dropped 及远端 tip 后从第一父提交 1751ef34d880b4234d1c926786f84b7e04db8efb 快进至上述 collector 提交。合入 origin/main deed91c1d0319a9167e062b16c35dbd77d942770。下列日志均来自合并构建 5b20c4cde6e988c81e0110b3d384d346f37e4111，Linux x64，Node v24.22.3。git merge-base --is-ancestor 确认 3ebb299f0b 和 10a7ada28a 在此次 main 和合并构建上均返回 0，在 collector 上均返回 1。本单四个代码及测试文件、提示影响说明及原证据与第一父提交逐字相同，随后只追加证据。未自行改时间、信任逻辑或产品代码。

### 验收条件对照增量

沿用原文逐字条款、E（env-run）、D（goal-run）及输入。以下行号指 repair-green，原始摘录保留文件名和行号。证据档位为 static-contract、hermetic-protocol、fault-injection。

| 条款 | 预期及实测 | 行号 |
|---|---|---|
| c70af24923255b39 ① | Notes 权限模拟后默认与显式路径各一次，原来源、元数据、完整 pending 目标均匹配。设备待验 | 700,770–772,9032 |
| 8645c6058b9c8285 ② | E:263 默认合同相等，1100 ms，无额外用户消息或手动继续。删转发后收到 undefined | 700,771–772，repair-r1:2112–2129 |
| 16070c74824603ba ③ | D:161–250 真实循环继承审计编号条件、3 轮、90 tokens、至少 1200 ms，未满足条件时再用 10 即 aborted | 727,2043,2709,2737,4045,5998 |
| 652ed1a375bc9e46 ④ | 普通任务无目标属性，离线目录、启动钩子、单次构造与重复信号检查通过。二次停车只增 3+2 | 582–583,4735,6511,7764,7814,9031 |
| efe2956320b6397e ⑤ | quota_wait 完整快照，停止前缀和 source-only 保留，四类坏状态均拒绝 | 125–131,5998,9033 |
| dca39e54e182b1c5 ⑥ | 每路每版本各一次 budget，从停车到首次推理前，保留预算由 0/2 到 2/2。首轮 1→4，0/0→60/30，随后 66/34 达上限 | repair-r1:698，repair-r2:2686，恢复后 727,2043,2737,4045 |
| ⑦ | 两次单行变异分别使对应参数失败，另一参数通过。恢复后均通过 | 下方原始输出及 9032–9033 |

### 反向变异复验（预期失败）

复制两文件后按上文 R1、R2 原命令复跑。仅删除 envBlockedContinuation.ts:180 后 3 失败、1 通过、12 过滤。复制恢复再仅删 durableRunContinuation.ts:243 后 3 失败、10 通过。最后从副本恢复，两次 cmp 及 git diff --exit-code 通过，输出 RESTORED。

repair-r1

```text
698:env_blocked READ {"iteration":1,"total":0,"input":0,"output":0}
1979: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once 5ms
2016: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (budget)
2017:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
2052:undefined
2054: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:231:41
2064: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once
2065:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
2100:undefined
2102: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:270:43
2112: FAIL  tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue
2113:AssertionError: expected undefined to deeply equal { …(7) }
2127:undefined
2129: ❯ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts:263:55
2140: Test Files  2 failed (2)
2141:      Tests  3 failed | 1 passed | 12 skipped (16)
2142:   Start at  19:41:17
2143:   Duration  8.40s (import 54%, transform 41%, tests 5%)
```

repair-r2

```text
2686:quota_wait READ {"iteration":1,"total":0,"input":0,"output":0}
8759: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once 7ms
8765: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot
8766:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8801:undefined
8803: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:105:59
8813: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > quota_wait resumes once with preserved workspace and accounting (budget)
8814:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8849:undefined
8851: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:231:41
8861: FAIL  tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once
8862:AssertionError: expected undefined to deeply equal { contract: { …(7) }, …(16) }
8897:undefined
8899: ❯ tests/unit/host/runtime/durableGoalContinuation.test.ts:270:43
8910: Test Files  1 failed (1)
8911:      Tests  3 failed | 10 passed (13)
8912:   Start at  19:41:27
8913:   Duration  8.59s (import 44%, transform 41%, tests 15%)
```

### 通过的本地检查

两次使用同一命令，分别在变异前和恢复后运行，每次 191 通过、0 失败、2 Darwin 跳过。capabilityCenterService.test.ts 16/16，过期前 1 ms 的清单及不可切换项均通过，过期时和过期后拒绝安装（源码 421–422、1236、1254–1255、1272–1273，repair-green:9347,9357–9360）。actResumeIntegration.test.ts 8/8（9256–9319），E 与 D 共 16/16。

```sh
npx vitest run tests/unit/services/capabilities/capabilityCenterService.test.ts tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts tests/unit/host/runtime/durableGoalContinuation.test.ts tests/unit/host/runtime/quotaWaitPark.test.ts tests/unit/host/app/nativeRecoveryHost.test.ts tests/agent/agentOrchestrator.test.ts tests/unit/host/runtime/envResumeCalendar.test.ts tests/unit/host/runtime/envResumePark.test.ts tests/unit/host/app/stopAlwaysPark.test.ts --maxWorkers=2 --reporter=verbose
```

repair-tests

```text
9591: Test Files  10 passed (10)
9592:      Tests  191 passed | 2 skipped (193)
9593:   Start at  19:40:33
9594:   Duration  31.35s (import 60%, transform 25%, tests 14%)
```

repair-green

```text
125: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > quota wait retains the entire pending native model snapshot 16ms
126: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > plain stop retains its list prefix without a goal option 5ms
127: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > continues a source-only checkpoint without a goal option 5ms
128: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses malformed goal before resetting retry allowance 6ms
129: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses terminal goal before resetting retry allowance 7ms
130: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses missing goal before resetting retry allowance 4ms
131: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > non-environment parked continuation > refuses invalid descriptor goal before resetting retry allowance 6ms
582:① slash COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
583: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ① slash finishes the same run without another user turn or manual Continue 226ms
700:② goal (default route) COMPLETED {"runId":"env-run","elapsedMs":1100,"newUsers":0,"manualContinues":0}
727:env_blocked READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1315}}
770:② goal (native ports) COMPLETED {"runId":"env-run","elapsedMs":1050,"newUsers":0,"manualContinues":0}
771: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (default route) finishes the same run without another user turn or manual Continue 137ms
772: ✓ tests/unit/host/runtime/envResumeCuaHelperEntry.test.ts > helper accessibility auto-continue from stored entry messages > ② goal (native ports) finishes the same run without another user turn or manual Continue 79ms
2043:env_blocked READ {"iteration":5,"total":100,"input":66,"output":34,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"aborted","inactiveTurns":2,"abortReason":"达到 token 预算上限 100，目标未达成","completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":100,"inputTokensUsed":66,"outputTokensUsed":34,"wallClockElapsedMs":1430}}
2709: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (budget) 553ms
2737:quota_wait READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1249}}
4045:quota_wait READ {"iteration":5,"total":100,"input":66,"output":34,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"aborted","inactiveTurns":2,"abortReason":"达到 token 预算上限 100，目标未达成","completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":100,"inputTokensUsed":66,"outputTokensUsed":34,"wallClockElapsedMs":1320}}
4735:env_blocked READ {"iteration":1,"total":0,"input":0,"output":0}
5998: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > quota_wait resumes once with preserved workspace and accounting (budget) 233ms
6511:env_blocked READ {"iteration":4,"total":90,"input":60,"output":30,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":1,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":3,"replyEvidence":[],"tokensUsed":90,"inputTokensUsed":60,"outputTokensUsed":30,"wallClockElapsedMs":1243}}
7764: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (plain) 180ms
7814:env_blocked READ {"iteration":5,"total":95,"input":63,"output":32,"goal":{"contract":{"goal":"Inspect the report","reviewCondition":"Cite the signed audit number.","tokenBudget":100,"maxTurns":6,"wallClockBudgetMs":60000,"allowSwarm":true},"status":"pending","inactiveTurns":2,"completionRequested":false,"swarmTokensUsed":0,"gateFailureCounts":{"1":0,"2":0},"verificationDegraded":false,"turnsCompleted":4,"replyEvidence":["No evidence found."],"tokensUsed":95,"inputTokensUsed":63,"outputTokensUsed":32,"wallClockElapsedMs":1294}}
9031: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > live goal recovery > env_blocked resumes once with preserved workspace and accounting (repark) 195ms
9032: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via env_blocked forwards the checkpoint and its matching source exactly once 9ms
9033: ✓ tests/unit/host/runtime/durableGoalContinuation.test.ts > parked goal handoff via quota_wait forwards the checkpoint and its matching source exactly once 5ms
9136: ↓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > morning brief save-draft role mail tool gate > keeps mail_send for a role that really declares mail with the connector enabled
9146: ↓ tests/agent/agentOrchestrator.test.ts > AgentOrchestrator > morning brief save-draft role mail tool gate > leaves a non-save-draft mail prompt for a role without declared tools untouched
9256: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > accessibility: diagnosis stays passive, one click grants and resumes the parked run 226ms
9267: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > screenCapture: diagnosis stays passive, one click grants and resumes the parked run 200ms
9282: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > automation: diagnosis stays passive, one click grants and resumes the parked run 162ms
9289: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > calendars: diagnosis stays passive, one click grants and resumes the parked run 114ms
9296: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > automation: a system dialog allowed after the wait that started at parking had ended still resumes the run 149ms
9301: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > automation: a card clicked shortly before that wait ends gets a wait of its own for the system dialog 147ms
9317: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > automation: a run parked on an unanswered dialog gets a wait of its own too, replacing the one still running 172ms
9319: ✓ tests/unit/host/permissions/envAssist/actResumeIntegration.test.ts > automation: a refusal that lands after the bridge gave up waiting is still a fresh refusal 124ms
9345: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > runs cleanup after a mock throws 4ms
9346: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > starts after the throwing mock fixture with clean state 1ms
9347: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > builds a local inventory without leaking secrets 14ms
9348: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > derives Marvis assessment profiles after inventory aggregation 4ms
9349: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > loads project curated registry templates as read-only available cards 18ms
9350: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks MCP draft generation when registry trust metadata is missing, mismatched, or expired 34ms
9351: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > includes trusted remote capability registry items in inventory 8ms
9352: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > filters revoked signed remote capability registry items before inventory and draft install 6ms
9353: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > ignores unsigned, expired, and bad-signature remote capability registries 7ms
9354: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > delegates enablement to existing services instead of installing remote templates 27ms
9355: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > generates a disabled MCP draft without enabling or connecting it 21ms
9356: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > generates remote MCP capability drafts as disabled local drafts only 7ms
9357: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks the same shipped MCP draft at the exact expiry boundary 3ms
9358: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template at expiry 3ms
9359: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template after expiry 2ms
9360: ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects non-toggleable capability actions before they reach runtime services 5ms
9609: Test Files  10 passed (10)
9610:      Tests  191 passed | 2 skipped (193)
9611:   Start at  19:41:36
9612:   Duration  27.12s (import 63%, transform 20%, tests 17%)
```

依次列出 npm run typecheck、单次私有输入探针、npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path、上文四文件 ESLint 和两条 node 棘轮。PASS 由命令退出 0 后打印。

repair-checks

```text
2:> code-agent@0.35.0 typecheck
3:> node node_modules/typescript7/bin/tsc --noEmit
5:TYPECHECK_PASS
```

repair-static

```text
1:MISSING
2:docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
3:ESLINT_PASS
4:[host-chinese-error-ratchet] 扫描 607 个 host 源文件
5:[host-chinese-error-ratchet] 中文 error 字面量 current=130 baseline=146
6:[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
7:[host-chinese-error-ratchet] ✓ 低于基线 16 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
8:[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
9:[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
10:[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
11:[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
```

### Acceptance self-check 与未运行项

- [x] ①–⑦ 宿主回归、两项历史失败对应测试、过期边界、权限集成及变异恢复通过。
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] mini mq-focus、完整门、macOS 设备与 Darwin 两例待验。最终 HEAD 的 CI 与队列 prompt gate 待验，按 job 明确执行项计证。

### 任务书缺什么、我假设了什么（CI 返修）

本次只同步上游修复，沿用原模型可见影响说明。无本单 UI 或交互代码变化，Playwright 不适用。未运行队列门或改写 receipt。
