# N-QA26-07-CRON-ACK

- 调研快照 `2fb79fd2906472d925b18849926333b365353f0d`。实际 `git fetch origin main` 后从 `c28f9579136dc4ca913b4befc68a37386861d0bf` 建分支。
- 被测代码提交 `6411670201d67277626f5c02954d6ed0d18fca02`，树 `856eec35be3aea26285068091f4830c14b34f097`。
- 证据档位为 static-contract、hermetic-protocol、fault-injection。real-runtime 仅覆盖隔离 WebServer 与 Chromium 的运行详情展示。通道是本地模拟收件箱。

## 验收条件对照

| 条件 | 命令与观察 |
| --- | --- |
| AC-1 | 下方定向 Vitest 命令运行 SQLite 发送端和独立 SQLite 收件箱。注入收件落盘后抛错、收件落盘后返回超时、以及收到 ACK 后写入 `pushed` 被 SQLite trigger 拒绝。逐例关闭并重新打开发送端数据库，从持久层加载任务定义和执行记录，再调用生产投递入口。另测发送前帐号不可用、发送前占位写库失败、观察模式及未配置通道。 |
| AC-2 | 定向 Vitest 三个未知结果用例均按同轮键由 1 条保持在 1 条，预期为 1。执行状态仍是 `completed`，结果原样保留，推送状态为 `delivery-unconfirmed`。无通道和观察模式各为 0 次外发，前者无推送状态，后者为 `observe-mode`，两者均无推送错误。浏览器用例通过真实运行历史读取，显示「送达未确认，请先查看收件会话。」、保留「完成」和结果正文，无通用失败重跑按钮。 |
| AC-3 | 下方基线和变异命令触发实际第二次收件写入。收件表允许同一键多条记录，以 `SELECT count(*) ... WHERE delivery_key = ?` 判定。基线三个故障均实测 2 条，变异为 2 条，恢复为 1 条。并发重放同一轮也只写 1 条。 |
| AC-4 | 定向 Vitest 正反例均经过生产 `deliverCronResultToChannel`。发送前帐号不可用或占位写库失败时为 0 条，恢复后第一次发送为 1 条，收到 ACK 并写库时报告 `pushed`。只有未确认结果时保留 `delivery-unconfirmed`，同轮重放保留原运行记录和 1 条收件。 |

定向命令与实际计数

```sh
npx vitest run tests/unit/cron/cronResultDelivery.test.ts tests/unit/cron/cronService.test.ts
npm run typecheck
node scripts/check-copy.mjs
git diff --check
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

- Vitest 2 个文件，121 通过，0 失败，0 跳过。类型检查、变更文件 ESLint、文案检查和差异检查均通过。
- 队列收据路径解析为 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。模型可见变更说明见 `docs/prompt-changes/N-QA26-07-CRON-ACK.md`。队列负责提示词评测和收据。
- 浏览器命令如下。临时配置扩展仓库 `tests/e2e/playwright.e2e.config.ts`，保持 WebServer 构建与配置，指定 `/usr/bin/chromium`、`headless: true` 和隔离的输出目录。运行设置独立 `HOME`、`CODE_AGENT_E2E_HOME`、`CODE_AGENT_E2E_DATA_DIR` 和 `TMPDIR`，并设置 `CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 E2E_DISABLE_VIDEO=1 E2E_WEB_PORT=21628`。初次因缺 `pty.node`，WebServer 启动退出 1。执行 `npm rebuild node-pty --foreground-scripts` 后重跑。预检通过，1 通过，0 失败，0 跳过。结束后 `ss -ltnp 'sport = :21628'` 无监听，本单 Chromium 和 WebServer 进程已退出。

```sh
CHROME_PATH=/usr/bin/chromium npm run verify:browser-runtime -- --channel chrome --require-system-chrome
npx playwright test --config /workspace/scratch/cron-ack/playwright.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts -g 'completed cron run explains' --retries=0
```

## 反向变异

在当前基线保持产品实现原样，只加入首批 5 个回归用例，运行 `npx vitest run tests/unit/cron/cronResultDelivery.test.ts -t 'receipt recovery'`。观察模式通过，三个回执故障均产生 2 条，同轮已确认但去重历史写入失败的对照也错误重发。定向过滤跳过了其余既有用例。

```text
Tests  4 failed | 1 passed | 64 skipped (69)
AssertionError: expected 2 to be 1 // Object.is equality
- 1
+ 2
AssertionError: expected true to be false // Object.is equality
```

修复后临时针对测试轮关闭出站占位和已有投递状态检查，再运行 `npx vitest run tests/unit/cron/cronResultDelivery.test.ts -t 'throws after delivery'`。假通道再次写入相同的键，收件计数断言变红。恢复原文件并用 `cmp` 核对，原命令变绿。

```text
AssertionError: expected 2 to be 1 // Object.is equality
- 1
+ 2
Tests  1 failed | 70 skipped (71)

Tests  1 passed | 70 skipped (71)
```

## Acceptance self-check

- 所有通道消息使用本地假接收器。浏览器使用禁用的任务和种入的历史记录。真实发信 0，付费模型调用 0。
- `PROMPT_RECEIPTS=1 npm run gates:fast` 在 Cloud 的 `inputs` 步骤失败，缺少 `NEO_EVAL_ANSWERS_DIR` 对应答案目录或兄弟仓的 `code-agent-private-archive/eval`。后续快门步骤未执行，交下游有私有输入的环境完成。原始门输出为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=b25d1263-45b8-4946-880d-3e2f860c626c`。全量 Swarm 未运行，本次只运行受影响的浏览器用例。
- 飞书来源证据为仓内 `feishuChannel.ts` 的发送契约和异常捕获。连接器可能把超时转为 `success: false`，通用 `SendMessageResult` 没有查询回执能力或可靠的拒绝分类。故障用例覆盖抛出及返回超时。飞书发送键由独立工单处理。

## 任务书缺什么、我假设了什么

- 保证范围是同一 cron 执行 ID。开始新的任务轮次会产生另一个 ID，并沿用任务既有的跨轮内容去重。已持久化旧执行的 `pushed` 可被同轮重放识别。
- 当前通道契约无法确认无 ACK 的投递。进程可能在占位后、发出请求前崩溃，这个窗口也保留「送达未确认」，等待用户查看接收会话。
- 回归通过关库和重新打开模拟发送端重启。服务进程被强制终止的全链路场景未运行。执行尚未结算时沿用产品现有的中断状态处理。
- 社区对照只采用任务书给出的失败条件，夹具不依赖远端数据。
