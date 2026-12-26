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
