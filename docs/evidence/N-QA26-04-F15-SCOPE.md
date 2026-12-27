# N-QA26-04-F15-SCOPE

## Rework r2 (2026-12-26)

开工 `git fetch origin main mq/qa26-04-f15-scope` 取得主线 `c28f9579136dc4ca913b4befc68a37386861d0bf`、返修起点 `b7d4d9866ed4930a910fbcf092c6ee4318f0bd20`，共同祖先 `397d6468ec7f653fdb098912a0ecb19976e659f2`。沿用原分支。仅增强测试，保留 cronFlow.ts 的终态判定。被测提交见下文。

## 验收条件对照

AC-1 至 AC-4 及每次单点变异均在 Cloud 运行同一命令。设置 `F15_SCOPE_TRACE=1` 输出手动触发、fetch 清单和判定记录。证据档位为 hermetic-protocol 和 fault-injection。

```sh
npx vitest run --maxWorkers=2 tests/unit/scripts/e2eCoreCronFlowScope.test.ts tests/unit/scripts/e2eCoreCronFlow.test.ts
```

| 条款 | 预期与实测 |
| --- | --- |
| AC-1 | world 预置同名 job-old、job-twin 及外部 running、近期完成的他任务。创建被拒、无响应、两次成功各跑 1 例，均无法认领 ID，预期和实测均为 0 触发、0 fetch。 |
| AC-2 | 正常场景仅 job-new → run-cur → sess-cur → perm-cur，触发 1、审批 1。连续清理 2 次只删 job-new 1 次，listJobs 0 次，旧任务保留。 |
| AC-3 | 外部 perm-ext、近期 perm-recent、旧同名 perm-oldname / perm-twin、同任务旧轮 perm-prev 各 0 审批。job-old、job-twin 各 0 触发、0 删除。下列 G1、G2 分别拦截旧轮误批和同名误触发。 |
| AC-4 | 实跑 f15.steps[1..3] 和 cleanup，页面响应与 readDb 内存快照共享状态。提前退出 0 写入，创建后中断仅删 1 次。无响应且新增两轮无法唯一归属，0 审批。成功落盘延迟仍只发 1 次，业务拒绝后重试共 2 次。 |

### 恢复后的调用清单

```text
[F15 trace] normal + external running + recent other job + old round + same-name old jobs + repeated cleanup
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]","/api/domain/cron/deleteJob {\"payload\":{\"jobId\":\"job-new\"}}"]
[F15 trace] trigger response pins run-cur ahead of run-prev approval
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]"]
[F15 trace] trigger response pins run-cur, run-dup ignored
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]","/api/domain/cron/deleteJob {\"payload\":{\"jobId\":\"job-new\"}}"]
[F15 trace] foreign triggerJob response (run-twin/job-twin) before own
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]","/api/domain/cron/deleteJob {\"payload\":{\"jobId\":\"job-new\"}}"]
[F15 trace] perm-cur still waiting in the snapshot after a successful allow
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]"]
[F15 trace] first allow rejected with success:false, retried on next poll
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]","/api/agent/permission-response [\"perm-cur\",\"allow\",\"sess-cur\"]"]
[F15 trace] two fresh runs without trigger response
  triggers: ["job-new"]
  calls: ["/api/domain/cron/deleteJob {\"payload\":{\"jobId\":\"job-new\"}}"]
[F15 trace] creation not proven: rejected create
  triggers: []
  calls: []
[F15 trace] creation not proven: no create response
  triggers: []
  calls: []
[F15 trace] creation not proven: two create successes
  triggers: []
  calls: []
[F15 trace] early exit
  triggers: []
  calls: []
[F15 trace] interrupted after create
  triggers: []
  calls: ["/api/domain/cron/deleteJob {\"payload\":{\"jobId\":\"job-new\"}}"]
```

## 反向变异

返修前在 b7d4d9866e 上各自断开一次，两次均漏检，退出码均为 0，输出均为 `Tests  27 passed (27)`。更新测试后逐一重复，每次从独立的原始备份 cp 恢复并用 cmp 核对，未叠加变异。两次红测退出码均为 1，恢复退出码均为 0。

### G1 执行 ID

仅将 `mine.find((e) => String(e.id) === pinned)` 换成 `mine.find(() => true)`。同一任务旧轮排在首位，triggerJob 已返回 run-cur。以下为原始输出节选。

```text
[F15 trace] trigger response pins run-cur ahead of run-prev approval
  triggers: ["job-new"]
  calls: ["/api/agent/permission-response [\"perm-prev\",\"allow\",\"sess-prev\"]"]
AssertionError: perm-prev: expected 1 to be +0 // Object.is equality
AssertionError: perm-cur: expected +0 to be 1 // Object.is equality
      Tests  1 failed | 27 passed (28)
 Test Files  2 passed (2)
      Tests  28 passed (28)
```

### G2 任务行 ID

仅从行选择器移除 `[data-job-id=${JSON.stringify(jobId)}]`。页面替身依照 .first() 选中首条同名任务，执行记录和响应均使用实际选中 ID。以下为原始输出节选。

```text
AssertionError: expected [ 'job-old' ] to deeply equal [ 'job-new' ]

- Expected
+ Received

  [
-   "job-new",
+   "job-old",
  ]
      Tests  7 failed | 21 passed (28)
 Test Files  2 passed (2)
      Tests  28 passed (28)
```

## Acceptance self-check

- 验收① 通过。三种无法确证创建的场景均无手动触发和后续写入。
- 验收② 通过。正常请求和删除清单逐项相等，重复清理无新增调用。
- 验收③ 通过。见反向变异 G1（旧轮误批，1 红）和 G2（旧行误触发，7 红）。恢复后各 28 绿。
- 验收④ 通过。12 个隔离场景记录如上，另 16 个终态测试保留。

## Cloud 本地检查与 CI

测试提交 `342d969e0bcdf27b93be62b3a02ed960359014ea`。因快门要求包含主线基线，再执行 `git merge origin/main`，被测合并提交 `4856ef60d6a1bf990587ebd3cd66a07f13aea21c`。两版 F15 文件相同，均执行 `npm run typecheck` 退出 0、上列 Vitest 命令 2 文件 28 通过、0 失败、0 跳过。随后仅提交证据。

两次 `npm run gates:fast` 均退出 1，inputs 之后的门均未执行。两处默认的 `code-agent-private-archive/eval` 私有答案目录都不存在，resolveAnswerSideRoot 无可用输入（NEO_EVAL_ANSWERS_DIR）。未伪造私档。按 Cloud 规则交付草稿，待 mini / CI 补齐。

```text
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=06811ee2-05dd-477d-89b5-d27cb2ef568a
✗ gates:fast FAILED: FAIL: private inputs missing. receipt=0ee85f85-13a1-41fa-8ed5-ae3a76342e28
```

GitHub CI 待定，未运行全仓测试。施工规则排除 mini 的 mq-focus.py、mq-gate.sh 和交付命令。本次无产品 UI 或模型可见改动，未运行 Playwright、提示词评测、真实消息或付费模型。

## 任务书缺什么、我假设了什么

返修分支及开工主线均无指定证据文件，无法追加到原 r1 文本。此处新建云端证据，仅报告本次实测。以模拟 jobs 数组顺序代表列表顺序，失去 ID 限定时首个同名行为 job-old。触发清单记录手动点击，fetch 清单记录审批与删除，创建和触发响应由页面替身产生。
