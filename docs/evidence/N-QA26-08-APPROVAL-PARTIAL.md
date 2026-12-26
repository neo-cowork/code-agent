# N-QA26-08-APPROVAL-PARTIAL

调研快照 `2fb79fd2906472d925b18849926333b365353f0d`。实际获取的 `origin/main` 基线为 `c28f9579136dc4ca913b4befc68a37386861d0bf`。被测代码提交为 `3064c2af79487b5e0997beb254941859fe65d605`，后续证据提交仅补本文。证据档位为 static-contract + hermetic-protocol + fault-injection。

以下命令简写以仓库根目录为工作目录，使用 `CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false PROMPT_RECEIPTS=1`。没有发送真实消息或调用付费模型。

```bash
recovered=tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts
npx vitest run "$recovered" -t 'partial parallel approval recovery'
npx vitest run "$recovered" \
  tests/unit/agent/parkedApprovalResume.test.ts \
  tests/unit/agent/parkedApprovalResumeGrant.test.ts \
  tests/unit/agent/parkedApprovalResume.workingDirectory.test.ts \
  tests/unit/agent/parkedApprovalSurvival.hydrate.test.ts \
  tests/unit/agent/parkedApprovalHydration.test.ts \
  tests/unit/agent/parkedApprovalRestartPrefixMigration.realSqlite.test.ts \
  tests/unit/database/startupMaintenance.orphanToolCallClosure.test.ts \
  tests/unit/agent/parkedApprovalCronOrigin.hydrate.test.ts
```

## 验收条件对照

| 条件 | 预期及实测判据 |
| --- | --- |
| AC-1 | `keeps each decision bound to its request` 两种顺序。A 先写时首轮 `parked=1 / survived=0`。B 先作废时首轮 `parked=1 / survived=1`，A 仍可批准。新 B 发起后再次关闭并打开同一 SQLite，仅新 B 仍 pending，`parked=0 / survived=1`。两种顺序下旧 B 均在启动时被拒。 |
| AC-2 | 两种顺序各读取三个审批行和三个结果。A approved / success，旧 B rejected / failure，新 B approved / success。两次真实的合成追加写调用分别携带 A 和新 B 的会话、run、调用 ID、文件路径及正文。计数 A=1、旧 B=0、新 B=1，两个文件分别只含 `A\\n`、`new B\\n`。新 B 批准之前重投旧 B 仍只返回 `handled: false`，新 B 保持 pending。 |
| AC-3 | `rejects swapped call references without closing the other call` 互换 A/B 请求行指向的调用引用，两个坏行均拒绝，跨调用结果写入 0 次，两个文件均不存在。两条主流程重复投递 A、旧 B 和已批准的新 B，不产生额外结果或写入。独立 SQLite 连接还验证启动快照无法复活已认领的行。 |
| AC-4 | 同一目标命令覆盖原有显式拒绝、过期后迟到点击、无有效参数的兜底、目录访问 fail-closed 和崩溃窗口不重放。负例见下一节。 |

## 反向变异

保持新增测试，先在基线生产代码上执行第一条命令。以下为原始输出摘录（选跑 4 个新增测试，其余 21 个因名称过滤未执行）。

```text
Tests  4 failed | 21 skipped (25)
× rejects swapped call references without closing the other call
-   "parked": 2,
-   "survived": 0,
+   "parked": 0,
+   "survived": 2,
× does not restore a pending row from a stale boot snapshot
-   "status": "approved",
+   "status": "pending",
× keeps each decision bound to its request (A executes before boot=true)
-   "parked": 1,
-   "survived": 0,
+   "parked": 0,
+   "survived": 1,
× keeps each decision bound to its request (A executes before boot=false)
-   "parked": 1,
-   "survived": 1,
+   "parked": 0,
+   "survived": 2,
```

修复后临时仅移除 hydrate 对拒绝结果归属的 `hasConsistentParkedApprovalRef(payload)` 守卫，运行 `npx vitest run "$recovered" -t 'rejects swapped call'`。两行都 rejected，结果端口却实际收到两条错误闭合结果，断言拦下了该变异。

```text
AssertionError: expected [ { …(5) }, { …(5) } ] to deeply equal []
+     "id": "assistant-recovered-waiting:denied-tool-result:call-b",
+     "id": "assistant-recovered-waiting:denied-tool-result:call-recovered-waiting",
    313|       expect(persisted).toEqual([]);
      Tests  1 failed | 24 skipped (25)
```

还原守卫后使用完整目标命令复测。首轮目标测试发现一个历史夹具将 `sleep 31` 的调用配上 `sleep 30` 的请求指纹。修正这个本应幸存的夹具后重新检查，原断言保持原样。

```text
 Test Files  9 passed (9)
      Tests  100 passed (100)
```

## Acceptance self-check

- `npm run typecheck` 退出码 0。目标测试 9 份文件、100 通过、0 失败、0 跳过。

- `npm run gates:fast` 停在 inputs 阶段。原始错误为 `FAIL: private inputs missing`。缺少 `resolveAnswerSideRoot` 所需的私有评测答案根目录 `code-agent-private-archive/eval`（或由 `NEO_EVAL_ANSWERS_DIR` 配置的等效目录）。后续快门子项未执行。
- 本次只改 Host 恢复、回归测试和证据文档，浏览器 E2E 与预检不适用，未启动浏览器。未运行全量测试。
- `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` 返回 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。沿用现有回执，未运行队列的 prompt gate。

## 任务书缺什么、我假设了什么

- 变更后的 B 以新工具调用和新请求模拟正常重试。旧点击只携原请求 ID。重启模拟清空进程内 registry 并重新打开真实 SQLite。合成文件写入和结果端口只接触临时数据。
- 夹具结果行由生产恢复逻辑生成，通过 SQL 端口持久化并回读。完整系统启动时，先运行的 startup maintenance 也可能为不可恢复调用写入中断结果，后续 hydrate 沿用已有结果。

## Rework

### Rework r1

返修从远端原分支 `ee0324f3ba044c0e1e15ac6dfa2612cb85557b77` 续作。此次 fetch 的 `origin/main` 为 `cf373bb54f4a578d77ac69defe6a11899f952011`。被测测试代码提交 `dda97b91ab26f18819a5dc5ba74d3a28a7813f11`。原有两个顺序手工插入新 B，引用交换例只改 argsRef。现在两个顺序都走生产申请入口，另增两例交换请求 ID。原生产代码通过新例，未发现需要扩大修复的缺陷。

证据档位为 hermetic-protocol + fault-injection。沿用上文环境变量，HOME 和 XDG_DATA_HOME 指向临时目录。命令如下。

```bash
recovered=tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts
npx vitest run --maxWorkers=2 tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts -t 'partial parallel approval recovery' --reporter=verbose
npm run typecheck
npx vitest run --maxWorkers=2 tests/unit/agent/parkedApproval{Resume.recoveredRun.realSqlite,Resume,Resume.workingDirectory,ResumeGrant,Closure.realSqlite,Hydration}.test.ts
npm run gates:fast
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

#### 验收条件对照（r1）

- **1 / G1**。上面两条 Vitest 命令的 `keeps each decision bound to its request through requestPermission`（true、false）。首启失效 1，幸存分别为 0、1。A 执行后仅追加新 B 的助手调用，断线模式下调用 OrchestratorPermissionIsland.requestPermission。事件产生 1 个全新 ID，SQLite 仅读到 1 条 pending，核对 session、run、call-b-new、argsRef 和新参数指纹。丢弃计时器模拟进程死亡，清 registry、关库重开后失效 0、幸存 1。旧点击均未接手，新 B 经 resumeSurvivingParkedApproval 执行 1 次，重放 0 次。
- **2**。同两例逐项符合预期。3 条审批 approved/rejected/approved，旧 B 整行不变。3 条 SQLite 工具结果 A 成功、旧 B 失败、新 B 成功。合成追加写参数逐次比对，A=1、旧 B=0、新 B=1。文件分别只有 `A\n`、`new B\n`。
- **3 / G2**。同两条命令的 `rejects exchanged request IDs`（true、false）。A 已执行且 B 待批时将 B 的 deny 投给 A，旧 B 因 args_unavailable 被拒且 A 待批时将 A 的 allow 投给 B。两项结束后每例再交换投递两个方向。6 次均返回 handled=false。每次前后按 ID 读两条审批、读全部工具结果、检查两文件存在性及内容，变化均为 0。两例最终各有 A 成功、B 失败各 1 条，A 写 1 次，B 写 0 次、文件不存在。原调用引用冲突例和 A 重放断言保留。
- **4**。六文件命令含拒绝、启动默认拒绝、24h 外迟到点击及 25h 过期行收口。未放宽授权或过期规则。反例实测如下。

#### 反向变异（r1）

局部命令原状 6 通过。备份两个源文件后，在 parkedApprovalResume.ts 调用 resumeWithPorts 前，把已终结 ID 的点击错误转投第一条待批工具审批。同时在 approvalLedgerRow.ts 将落库指纹替换为 wrong-fingerprint。G2 两例分别错误拒绝 B、错误批准 A。G1 先执行 A 的顺序捕获坏指纹，另一顺序在旧 B 点击错误执行 A 时提前失败。以下为原始输出摘行。

```text
 FAIL  tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > rejects exchanged request IDs (A executes first=true)
AssertionError: expected { Object (rows, results, ...) } to deeply equal { Object (rows, results, ...) }
+       "success": false,
-       "status": "pending",
+       "status": "rejected",
 FAIL  tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > rejects exchanged request IDs (A executes first=false)
AssertionError: expected { Object (rows, results, ...) } to deeply equal { Object (rows, results, ...) }
+       "success": true,
-       "status": "pending",
+       "status": "approved",
 FAIL  tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > keeps each decision bound to its request through requestPermission (A executes before boot=true)
AssertionError: expected { …(15) } to match object { …(7) }
+   "argsFingerprint": "wrong-fingerprint",
 FAIL  tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > keeps each decision bound to its request through requestPermission (A executes before boot=false)
AssertionError: expected { handled: true, …(2) } to deeply equal { handled: false }
+   "status": "executed",
      Tests  4 failed | 2 passed | 21 skipped (27)
```

从备份复制还原，`git diff --exit-code -- src/host/agent/parkedApprovalResume.ts src/host/agent/approvalLedgerRow.ts` 退出 0。原命令复测，21 例仅因 -t 过滤。末两行为六文件无过滤结果。

```text
 ✓ tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > rejects exchanged request IDs (A executes first=true) 397ms
 ✓ tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > rejects exchanged request IDs (A executes first=false) 424ms
 ✓ tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > keeps each decision bound to its request through requestPermission (A executes before boot=true) 531ms
 ✓ tests/unit/agent/parkedApprovalResume.recoveredRun.realSqlite.test.ts > 重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor） > partial parallel approval recovery > keeps each decision bound to its request through requestPermission (A executes before boot=false) 214ms
 Test Files  1 passed (1)
      Tests  6 passed | 21 skipped (27)
 Test Files  6 passed (6)
      Tests  79 passed (79)
```

#### Siblings

webServer 启动调用 hydrateApprovalGatesAtBoot，由 Hydration、Closure.realSqlite 与本次双重启覆盖。webPermissionResponseHandler 直接恢复，agentAppService 经 kickSurvivingParkedApprovalResume 恢复，两者也调用 closeDeadParkedApproval。Resume、ResumeGrant、workingDirectory 和 Closure 验证共用判定与收口，未跑 Web/应用入口端到端。approvalRequestDetails 的 computeLedgerArgsSurvival 与本次申请共用，未跑完整工具请求装饰链。startupMaintenance 的 listSurvivingParkedToolCallIds 沿用上一轮 orphanToolCallClosure 证据。roleWakeStartupRecovery、wakeApprovalDecision 的分类调用及 parkedApprovalRunClosure、sessionAutomationService、outboundDraft、replayDeniedApproval、steerSupersedeRegistry 的解析、文案或哈希调用仅核对源码，未逐个跑集成。

#### Acceptance self-check（r1）

- Node v24.22.3。初装 onnxruntime-node 遇到 `getaddrinfo EAI_AGAIN api.nuget.org`，依赖回滚期间预跑未能加载模块。按云端配置用 `npm ci --ignore-scripts --replace-registry-host=always --prefer-offline --no-audit` 和 `npm run rebuild-native:system` 恢复，SQLite smoke 通过。
- typecheck 退出 0。目标 6 文件，79 通过、0 失败、0 跳过。快门原文 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=18674a8a-2505-4cfa-b17e-c6b442918c6d`。scripts/gates-fast.mjs 的 resolveAnswerSideRoot 找不到 code-agent-private-archive/eval 或 NEO_EVAL_ANSWERS_DIR 对应私有输入，后续子项未执行，待下游补验。未跑全量或 CI。本次仅测试和证据，无 UI 改动，未启动浏览器、未跑浏览器预检和 E2E。
- receipt-path 仍为 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。本轮无新增模型可见变化，沿用原说明，未运行 prompt gate 或修改回执。
- 开工及交付前 `gh pr view 5434 --json isDraft,state,headRefOid` 均显示 OPEN、isDraft=false，已可评审，无需重复 ready。只更新原 PR。

#### 任务书缺什么、我假设了什么（r1）

恢复协议只提供 requestId 和 response，无法从一个有效待批 ID 推断点击者心中的另一项。以不同决定区分来源，测试终态 ID 不得转投待批项或改写已结束项。使用临时文件 SQLite、合成工具和通知替身，模拟重启没有启动独立操作系统进程。无付费模型或真实消息。
