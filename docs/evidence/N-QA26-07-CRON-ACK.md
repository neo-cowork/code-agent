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

## Rework r2 (2026-12-26)

`git fetch origin main mq/qa26-07-cron-ack` 得到 main `c28f9579136dc4ca913b4befc68a37386861d0bf`，返修从现有 PR #5425 的 `34d859af73ce3da413a6c692b32676b8285c5843` 继续，无 rebase 或合并。下述实测替代首轮「只重开数据库」和「手填完成状态」的局限。

### 验收条件对照（r2）

下表 U、B、M 分别对应定向单测、浏览器、变异命令。证据档位为 static-contract、hermetic-protocol、fault-injection、real-runtime。真实运行限本地 SQLite、定时服务、WebServer 和 Chromium。外部通道和 agent 输出均用本地替身。

| 条款 | 预期与实测 |
| --- | --- |
| AC-1 / G1 | U、B 从 CronService.createJob → runScheduledJob → executeJob 进入正常定时 agent。两张本地工单生成交接摘要。独立 SQLite 收件箱提交 INSERT，sendMessage 的 Promise 永不完成。U 在此处关闭服务、关库并新建服务，B 的 send 进程在这里退出，recover 进程复用两个数据库，执行 CronService.initialize 和真实启动扫描。没有等待 ACK 或执行原任务的 finally。帐号未配置、占位更新被拒均为 0 条，排障后各为 1 条。 |
| AC-2 / G2 | U、B 期望同一运行 ID 收件 1 条，重启且再次调用产品投递后实测 1 条。历史 1 轮，completed，保留 sessionId、完成时间、摘要「QA-17 已验收，QA-23 待复核」和 delivery-unconfirmed。无目标与观察模式分别没有推送码、记录 observe-mode，均为 0 条、无错误。 |
| AC-3 | M 的收件表没有唯一约束。相同键第二次 INSERT 后 SELECT count(*) 为 2，断言失败。从备份恢复后为 1。 |
| AC-4 / G3 | U 覆盖落盘后抛错、返回超时、ACK 写库失败、ACK 挂起与并发。预期和实测均为每键 1 条，无回执的同轮重放不报成功。已知发送前失败可在恢复后首发，有回执才记 pushed。无真实发信、无付费模型。 |

### 反向变异（r2）

在返修起点仅加入重启测试，执行 `npx vitest run tests/unit/cron/cronService.test.ts -t 'recovers a scheduled handoff'`，收件已提交，启动后断言原始节选如下。紧接着的绿色输出来自修复后的同一命令，之后又加入 shell 对照并跑 U。

```text
[CronService] Marked 1 stale running execution(s) as interrupted
AssertionError: expected { …(16) } to match object { …(6) }
    "pushNote": "delivery-unconfirmed",
-   "result": {
-     "digest": {
-       "summary": "QA-17 已验收，QA-23 待复核",
-     },
-   },
+   "result": undefined,
    "sessionId": "cron-agent-session-1",
-   "status": "completed",
+   "status": "interrupted",
Tests  1 failed | 50 skipped (51)

Tests  1 passed | 50 skipped (51)
```

M 使用 `cp` 备份 src/host/cron/cronResultDelivery.ts，临时让 receipt-run 绕过 previous 和 beforeSend 两道检查，运行 `npx vitest run tests/unit/cron/cronResultDelivery.test.ts -t 'throws after delivery'`。从备份复制回原路径并 `cmp` 一致，重跑同命令。过滤产生的 skipped 仅限定向红绿对照。

```text
AssertionError: expected 2 to be 1 // Object.is equality
- 1
+ 2
1126|       expect(receiptCount()).toBe(1);
Tests  1 failed | 70 skipped (71)

Tests  1 passed | 70 skipped (71)
```

### 入口核对与范围

- src/host/cron/cronService.ts 的 agent 分支保留原投递正文与静默判定，等完整结果组装后再投递。首轮及 retryExecution 通过 settleLocalCronAction 只结算一次，复用 applyCronRunOutcome 的费用和 incomplete 判定。手动、事件、心跳的本地 agent 复用此分支。U 的 snapshot、预算、终态和服务测试覆盖相关行为。
- cronPersistence.ts 的 reserveCronResultPush 在同一条有条件 UPDATE 中保存本地终态、完整结果、会话、时间、重试与成本及未确认标记。启动仍将真正未完成的 running 行判为中断。U 以本地 shell 的 echo ok 验证共享非 agent 入口，恢复 stdout 且同轮 1 条。webhook、维护、正常 role-wake 同一调用点，未逐个运行外部动作。取消或中断的 wake、demonstration 不走此推送，tool 和 ipc 直接拒绝。非 agent 退避重试原无单独推送，不扩展行为。
- cronCloudRuntime.ts 先 persistExecution 再 onCompleted，云端已结算轮只需占位。U 覆盖云运行和幽灵行恢复，未连接云服务。共享 CRON_PUSH_NOTES 通过真实数据库写回读出与未知值过滤测试，CronExecutionPushNote 覆盖中文卡片。没有改飞书连接器、审批或模型契约。
- 本轮仅保证同一运行 ID。占位后尚未真正发送即退出，仍保守显示未确认。没有回执查询契约，不能保证通道端恰好一次。外发后的自动化桥接、通知和次数上限等 finally 副作用未新增补偿。

### Acceptance self-check（r2）

本地命令如下。初装 `npm ci --replace-registry-host=always` 的 onnxruntime-node 访问 api.nuget.org 报 EAI_AGAIN，未装好依赖时的 Vitest 启动报 ERR_MODULE_NOT_FOUND，均不计入红例。依 .agents/environment.json 用 `npm ci --ignore-scripts --replace-registry-host=always && npm run rebuild-native:system && npm rebuild node-pty --foreground-scripts` 恢复。

```bash
# U
npx vitest run tests/unit/cron/{cronService,cronResultDelivery,cronExecutionCostPersistence,cronPersistence,cronRunCostMeter,cronRunTerminalStatusPersistence,cronAgentSnapshot,cronAgentFlatFeeBudgetWarn,cronCloudRuntime,cronCloudGhostExecutions.realSqlite}.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx --maxWorkers=2
npm run typecheck
npx eslint src/host/cron/{cronService,cronPersistence,cronRunCostMeter}.ts tests/unit/cron/{cronService,cronExecutionCostPersistence}.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx tests/e2e/cronDetailHeaderScroll.spec.ts
git diff --check
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
PROMPT_RECEIPTS=1 npm run gates:fast
# B
CHROME_PATH=/usr/bin/chromium npm run verify:browser-runtime -- --channel chrome --require-system-chrome
npx playwright test --config tests/e2e/ack.temp.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts -g 'completed cron run explains' --retries=0
ss -ltnp 'sport = :21628'
```

B 使用临时配置继承 tests/e2e/playwright.e2e.config.ts，保留 Web 和 renderer 构建，覆盖 reporter 为 list，outputDir 指向临时目录，headless 为 true，launchOptions.executablePath 为 /usr/bin/chromium。隔离 HOME、TMPDIR、CODE_AGENT_E2E_HOME、CODE_AGENT_E2E_DATA_DIR、CRON_DETAIL_SCREENSHOT_DIR。设置 CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false CODE_AGENT_E2E_LOCAL_AGENT_MODEL=1 E2E_DISABLE_VIDEO=1 E2E_WEB_PORT=21628。第一次跨库导入会话失败 `SqliteError: table sessions has 30 columns but 26 values were supplied`，改为显式选取会话列。Web 库导入已停用的测试任务和原样运行行，未在浏览器夹具指定任何执行状态、结果或推送码。

- 类型检查通过。提示词说明已追加，解析到 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`，未运行评测或编辑收据。
- 快门原文 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=d5cd8436-bf8b-4f9e-b13c-ce7f9ef5a89a`。Cloud 无 NEO_EVAL_ANSWERS_DIR 或兄弟仓 code-agent-private-archive/eval，后续步骤未运行。按施工环境保留草稿，私有输入门交下游。未运行 mini 的 mq-focus.py、mq-gate.sh 或全仓检查。
- CI 单列。返修前 #5425 的 [Unit + renderer vitest (shard 1/6)](https://github.com/neo-cowork/code-agent/actions/runs/51960559648/job/160653306683) 报 `Process completed with exit code 1.`。gh run view --log-failed 和 jobs API 的日志下载返回 Forbidden，无法归因。按 .github/workflows/swarm-ci.yml 展开失败步骤如下，未在本地跑全分片。新提交 CI 以 PR 为准。

```bash
node scripts/ci/vitest-with-flake-ledger.mjs --job "Unit + renderer vitest shard 1" -- npx vitest run tests/unit tests/renderer \
  --shard=1/6 --retry=1 \
  --exclude 'tests/unit/tools/modules/network/webSearch.test.ts' \
  --exclude 'tests/unit/agent/goalVerifyGate.test.ts' \
  --exclude 'tests/unit/permissions/writebackEdit.test.ts' \
  --exclude 'tests/unit/runtime/runtimeAssetStatus.test.ts' \
  --exclude 'tests/unit/security/commandSafety.approvalDecisionGaps.test.ts' \
  --exclude 'tests/integration/delegate-reminders/delegateRemindersCreateFaultInjection.test.ts' \
  --exclude 'tests/integration/sandbox/bubblewrapWrap.test.ts'
```

### 本地结果与截图

- 被测提交 `1cab6a755416a0b15cfb42fc6b615ad9a2d0dd78`，树 `0861d2b78df4b46ce05bfdc6e0e90a3ba40f00be`。之后只追加证据和截图。U 实测 `Test Files  11 passed (11)`、`Tests  212 passed (212)`，0 失败、0 跳过。ESLint 0 错误，cronService.ts 现有非空断言 2 条警告。差异检查通过。
- B 实测 `1 passed (3.0m)`，0 失败、0 跳过。Web 数据库只读核查 `SELECT id,status,push_note,json_extract(result,'$.digest.summary') FROM cron_executions` 返回唯一行 `27ff3bad-1005-4bd9-9e7c-b7e42d241286 | completed | delivery-unconfirmed | QA-17 已验收，QA-23 待复核`。截图自检确认历史一行与详情都显示「完成」，结果推送区显示「送达未确认，请先查看收件会话。」，正文完整，无失败重跑按钮。上方配置提示源自隔离 Web 未配置真实通道。WebServer 和 Chromium 已退出，端口无监听，进程表仅剩已退出待回收的 Z 状态项。
- [恢复后的运行详情](N-QA26-07-CRON-ACK.png)，1440 × 1080，SHA-256 `a735d7145ad1432279e12753a02546d51ed4f3a1a860bc47a82ae5e40ea14b65`。

### 任务书缺什么、我假设了什么（r2）

没有指定交接数据和调度频率，使用两张虚构工单与每三小时的本地任务，直接调用生产 tick 入口，不等待墙钟。接收端以测试边界可见的执行 ID 关联收件行，无通道幂等假设。发送进程结束前调用服务 shutdown 并关闭数据库，原投递始终挂起，没有使用 SIGKILL。Web 只读取复制的恢复行，未连接外部帐号。

## Rework r3 · auto 执行记录对照

远端 main 为 `cf373bb54f4a578d77ac69defe6a11899f952011`，共同祖先 `c28f9579136dc4ca913b4befc68a37386861d0bf`。从 #5425 的 `c8cc1b042a242d651492969f8cea72c91d4c25d3` 续修，复测代码提交 `042e96c2131c687836b605733842887aaca8b08b`。保留 r2 产品实现及截图。

CronService 在执行前写 running，agent 分支调用 settleLocalCronAction 后才投递。cronResultDelivery 的 beforeSend 要求同任务的执行对象，cronPersistence 的 reserveCronResultPush 有条件更新已有行。旧夹具传空 Map 和不存在的 ID，正确触发拒发。正例现在使用真实 SQLite schema、saveCronExecution 和相同的结算方法，空 Map 重放验证持久化读取。另测缺行拒发。未改生产、审批、连接器或模型可见内容。

### 命令（r3）

```bash
# R
npx vitest run tests/unit/cron/cronObserveMode.test.ts
# T
npx vitest run tests/unit/cron/{cronService,cronResultDelivery,cronObserveMode}.test.ts --maxWorkers=2
# U3
npx vitest run tests/unit/cron/{cronService,cronResultDelivery,cronObserveMode,cronExecutionCostPersistence,cronPersistence,cronRunCostMeter,cronRunTerminalStatusPersistence,cronAgentSnapshot,cronAgentFlatFeeBudgetWarn,cronCloudRuntime,cronCloudGhostExecutions.realSqlite}.test.ts tests/renderer/components/CronExecutionPushNote.test.tsx --maxWorkers=2
# M3
npx vitest run tests/unit/cron/ackMutation.temp.test.ts -t 'throws after delivery'
# B3 沿用 r2 的隔离变量及临时配置
CHROME_PATH=/usr/bin/chromium npm run verify:browser-runtime -- --channel chrome --require-system-chrome
npx playwright test --config tests/e2e/ack.temp.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts -g 'completed cron run explains' --retries=0
npm run typecheck
npx eslint tests/unit/cron/cronObserveMode.test.ts
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
PROMPT_RECEIPTS=1 npm run gates:fast
```

### 验收条件对照（r3）

| 条件 | 命令和档位 | 预期与实测一致 |
| --- | --- | --- |
| AC-1 | T、U3、B3 · fault-injection、real-runtime | agent 和 shell 各在收件落盘、ACK 挂起时重启。各恢复 1 条完成记录，重放后每键 1 条。账号不可用、占位写失败各 0 条，解除故障后各 1 条。观察模式 0 条，would_act 1 条。 |
| AC-2 | T、U3、B3 · hermetic-protocol、real-runtime | auto 首发及空缓存重放合计 1 次，参数精确为 account-uuid、oc_group、收到，决策标签未外发，台账 0 条，运行 completed、推送 pushed。未配置目标 0 条且无推送错误。恢复后的 UI 显示完成、原摘要和送达未确认，失败操作 0 个。 |
| AC-3 | M3、T · fault-injection | 无唯一约束的独立 SQLite 收件箱按 delivery_key 计数，故意丢失占位后 2 条触发失败，恢复后 1 条。 |
| AC-4 | T、U3、B3 · fault-injection、real-runtime | 无执行记录时 0 次，查询仍为空。收件后抛错、超时返回、ACK 写库失败三组各重启重放，均为 1 条，completed 与 delivery-unconfirmed 并存；并发重放也仅 1 条。 |

### 反向变异（r3）

R 原分支红线与 T 修复后原始输出如下。新增缺记录对照 1 项。

```text
AssertionError: expected "vi.fn()" to be called with arguments: [ 'account-uuid', 'oc_group', '收到' ]
Number of calls: 0
 ❯ tests/unit/cron/cronObserveMode.test.ts:205:38
      Tests  1 failed | 10 passed (11)

 Test Files  3 passed (3)
      Tests  135 passed (135)
```

M3 将 cronResultDelivery.test.ts 复制到同目录临时文件，在读取 beforeRetry 后仅对临时发送库执行 `UPDATE cron_executions SET push_note = NULL WHERE id = ?`，绑定 receipt-run，调用原 replay。再用原文件覆盖副本并重复命令，随后移除副本。过滤仅用于变异对照。

```text
AssertionError: expected 2 to be 1 // Object.is equality
    1127|       expect(receiptCount()).toBe(1);
      Tests  1 failed | 70 skipped (71)
      Tests  1 passed | 70 skipped (71)
```

### Acceptance self-check（r3）

- T 3 文件 135 通过。U3 原 11 文件加 cronObserveMode，`Test Files  12 passed (12)`，`Tests  224 passed (224)`，均 0 失败、0 跳过。编排报告为 222/223，本轮独立复现使用 R。typecheck 和定向 ESLint 均退出 0。
- B3 系统 Chromium 预检通过，`1 passed (2.2m)`，0 失败、0 跳过。两次独立进程执行 send 和 recover。Web 库只读查 cron_executions 仅 1 行，`4e4ddd5a-4303-44e0-8aec-e1501ec4c773 | completed | delivery-unconfirmed | QA-17 已验收，QA-23 待复核`。端口 21628 无监听，WebServer 退出，Chromium 仅余两个 Z 状态项。
- 只解析回执路径 `docs/eval/prompt-receipts/b1af60352df5ed5f63be897b995755d16e6429e8a22562b3720a9bc82ec8bc0b.json`。未运行提示词评测或手改回执。
- `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=651dc0c6-ae74-46a8-9e73-0751bc25f6e4`。inputs 阶段缺 NEO_EVAL_ANSWERS_DIR 或兄弟仓 code-agent-private-archive/eval，后续阶段未执行。保留原草稿，由具备私有输入的环境补验。未跑全仓 CI 或无关 E2E。

### 任务书缺什么、我假设了什么（r3）

沿用 r2 的模拟通道、隔离 HOME、临时数据和本地模型。首次 npm ci --replace-registry-host=always 在 onnxruntime-node 安装时遇到 getaddrinfo EAI_AGAIN api.nuget.org，改按 .agents/environment.json 使用 npm ci --ignore-scripts --replace-registry-host=always，再执行 npm run rebuild-native:system 与 npm rebuild node-pty --foreground-scripts。未连接真实收件端，不能据此推断平台自身去重能力。

## Rework

### r4 · 完成后的结果推送错误

从 origin/mq/qa26-07-cron-ack 的 628a70eeff6a250370489af52bdbb6e70350f18a 续作。fetch 同时取得 origin/main 22d23ad8b856a0e53682ebb0aeef059a94531059。未合入或重置分支。被测代码提交 75be2c4c50874e3fcff90fca11e42c1528ed779c。

cronResultDelivery.ts 在外发前失败时写入既有错误行，未设置 pushNote。CronExecutionDetail.tsx 过去会将其交给运行失败分类。现在宿主和界面共享持久化前缀，只有 completed、无推送备注且错误以该前缀开头才显示推送失败，保留技术详情，不给出重跑操作。未改投递、飞书或模型行为。

### 命令（r4）

```bash
# R4 先在原实现执行，再在修复后执行
npx vitest run tests/renderer/components/CronExecutionPushNote.test.tsx tests/unit/cron/cronService.test.ts -t 'distinguishes a pre-send|recovers a scheduled'
# U4
npx vitest run tests/unit/cron/{cronService,cronResultDelivery,cronObserveMode,cronExecutionCostPersistence,cronPersistence,cronRunCostMeter,cronRunTerminalStatusPersistence,cronAgentSnapshot,cronAgentFlatFeeBudgetWarn,cronCloudRuntime,cronCloudGhostExecutions.realSqlite}.test.ts tests/renderer/components/{CronExecutionPushNote,cronFailurePlain}.test.tsx --maxWorkers=2
# M4 临时副本按 M3 清除本轮占位，之后覆盖为原文件再跑，最后移除
npx vitest run tests/unit/cron/ackMutation.temp.test.ts -t 'throws after delivery'
# B4 沿用 B3 临时配置和隔离环境
CHROME_PATH=/usr/bin/chromium npm run verify:browser-runtime -- --channel chrome --require-system-chrome
npx playwright test --config tests/e2e/ack.temp.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts -g 'completed cron run explains' --retries=0
npm run typecheck
node scripts/check-copy.mjs
npx eslint $(git diff --name-only -- src tests)
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
PROMPT_RECEIPTS=1 npm run gates:fast
```

### 验收条件对照（r4）

| 条件 | 命令和证据档位 | 预期与实测 |
| --- | --- | --- |
| AC-1 | U4、B4 · fault-injection | 收件已写、ACK 挂起时重启，agent 和 shell 各恢复 1 条完成记录。重启后另建 offline 账号任务，走 runScheduledJob 和产品投递方法，收件箱仍仅原键 1 条，新增 0 条。观察档 0 外发。 |
| AC-2 | R4、U4、B4 · real-runtime | Web 库只读查询两行均 completed，原键 delivery-unconfirmed，离线任务 push_note 为 NULL，错误为结果推送失败。重新打开历史，完成徽标和摘要保留，推送错误与运行失败分开。未配置和观察模式均无推送错误。 |
| AC-3 | M4、U4 · fault-injection | 按键查独立 SQLite 收件箱，去掉占位后 2 条被拦，恢复后 1 条。 |
| AC-4 | R4、U4、B4 · hermetic-protocol、fault-injection | 收件后抛错、超时和 ACK 持久化故障，重启重放各 1 条且为未确认。发送前失败先 0 条，账号恢复后 1 条且 pushed。真实执行失败仍按运行失败展示。 |

### 反向变异（r4）

原实现 R4 和修复后的同命令，以及 M4 的收件箱对照。过滤只用于红绿对照，U4 未过滤。

```text
Expected: "运行已完成，但结果推送失败。"
Received: "运行失败"
Expected: "The run completed, but the result could not be sent."
Received: "The run failed."
      Tests  2 failed | 2 passed | 60 skipped (64)
      Tests  4 passed | 60 skipped (64)

AssertionError: expected 2 to be 1 // Object.is equality
      Tests  1 failed | 70 skipped (71)
      Tests  1 passed | 70 skipped (71)
```

### Acceptance self-check（r4）

- U4 共 13 文件 272 通过，0 失败、0 跳过。typecheck、定向 ESLint 和文案检查退出 0。滚动调整后另跑 npx eslint tests/e2e/cronDetailHeaderScroll.spec.ts 通过。
- B4 预检通过，系统 Chromium 无头运行，1 passed (1.5m)，0 失败、0 跳过。第一次中文已匹配新文案但视口断言报 `Received: viewport ratio 0`。保留断言，按真实使用滚动到详情卡片，换全新数据目录重跑。1440×900 逐张核对临时 cron-presend-zh.png 和 cron-presend-en.png，完成 / Done、上列新文案和「QA-17 已验收，QA-23 待复核」同屏可见，运行失败操作 0 个。丢 ACK 另验原有 1440×1080 场景。21628 无监听，WebServer 和浏览器退出，仅剩 4 个 Chromium Z 项。
- 仅解析 docs/eval/prompt-receipts/ec893aa81c83098af9860f97eaa99663edb56015c09716cc61fea3e77c7dd279.json，未跑提示词评测或改动回执。
- `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=56ff9af2-79fc-4e31-9f8a-64e8de647f35`。inputs 阶段无 NEO_EVAL_ANSWERS_DIR 或兄弟仓 code-agent-private-archive/eval，后续未执行。保留原草稿，待具备私有资料的环境补验。未跑全仓 CI。

### 任务书缺什么、我假设了什么（r4）

未访问本机归档，按反馈文案和尺寸使用仓内定向 Playwright 场景。使用 B3 的隔离 HOME、临时数据、模拟通道、本地模型，未发真实消息。npm ci 下载 npmmirror 返回 403，停止后按仓内云端配置执行 npm ci --ignore-scripts --replace-registry-host=always、npm run rebuild-native:system 和 npm rebuild node-pty --foreground-scripts。安装期间的预检提示缺 Playwright，安装完成后预检通过。

## 返修 r5 · 持久化错误标识

拉取 origin/main 为 4d9c79d8136f21c1643c61b20244d5cf44f41605。核对 #5425 远端和分支起点均为 5d41b675c82616f9d299bfa7dff153598a605f9b。被测提交 263ef83be2e756351c6ef0ddb98fb130ba1e70b6。

主线原本写入「结果推送失败：」。按 src/shared/i18n/storedLabels.ts 的持久化标识约定保留相同字节，宿主写入、重试成功清理和详情识别共用标识。文案仍由 cronPushNotes 的 zh/en 提供。完成且无 pushNote 才匹配离线失败，未确认优先，新增反例把同样的错误原文给 failed 运行。未迁移历史记录，未修改门、基线、豁免或连接器。

### 命令（r5）

```bash
# C5
node scripts/ci/renderer-cjk-expanded-ratchet.mjs
node scripts/renderer-cjk-literal-ratchet.mjs
node scripts/ci/host-user-copy-cjk-ratchet.mjs
node scripts/host-chinese-error-ratchet.mjs
node scripts/check-copy.mjs
npm run gate:internal-text-leak
npm run typecheck
npx eslint $(git diff --name-only 5d41b675c 263ef83be -- src tests)
# U5
npx vitest run tests/unit/cron/{cronService,cronResultDelivery,cronObserveMode,cronExecutionCostPersistence,cronPersistence,cronRunCostMeter,cronRunTerminalStatusPersistence,cronAgentSnapshot,cronAgentFlatFeeBudgetWarn,cronCloudRuntime,cronCloudGhostExecutions.realSqlite}.test.ts tests/renderer/components/{CronExecutionPushNote,cronFailurePlain}.test.tsx --maxWorkers=2
# M5 临时副本只在 restartSender() 后对该运行执行 UPDATE cron_executions SET push_note = NULL WHERE id = ?
npx vitest run tests/unit/cron/ackMutation.temp.test.ts -t 'throws after delivery'
npx vitest run tests/unit/cron/cronResultDelivery.test.ts -t 'throws after delivery'
# B5 沿用 r2 的临时配置、隔离变量和端口，CHROME_PATH=/usr/bin/chromium
npm run verify:browser-runtime -- --channel chrome --require-system-chrome && npx playwright test --config tests/e2e/ack.temp.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts -g 'completed cron run explains' --retries=0
PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
PROMPT_RECEIPTS=1 npm run gates:fast
```

## 验收条件对照

| 条件 | 命令与档位 | r5 预期和实测一致 |
| --- | --- | --- |
| AC-1 | U5、B5 · fault-injection | 模拟收件写入后 ACK 挂起，send 和 recover 分进程。agent、shell 重启后同轮各 1 条。离线发送前失败 0 条，观察模式 0 条。 |
| AC-2 | U5、B5 · real-runtime | 按运行键查独立 SQLite 收件箱，原键 1 条。只读核对 Web 库两行均 completed，8b2db24d 开头的运行是 delivery-unconfirmed，1b54c56b 开头的运行 push_note 为 NULL，error 原文为「结果推送失败：channel account "offline" is not configured」。两行均保留「QA-17 已验收，QA-23 待复核」。未配置目标、观察模式均无错误。 |
| AC-3 | M5、U5 · fault-injection | 临时测试副本丢失占位后通过真实方法重放，按键 COUNT 得 2，原断言拒绝。未变异时 1。 |
| AC-4 | C5、U5、B5 · hermetic-protocol、fault-injection、real-runtime | 收件后抛错、超时和写 ACK 失败各 1 条，重启仍未确认。发送前失败恢复账号后 1 条且 pushed。中英文组件用同一错误原文核对 completed、未确认、failed 三种展示，failed 分别显示「运行失败」和 “The run failed.”。 |

## 反向变异

C5 原分支与修复后同一命令。M5 仅定向红绿对照用 -t，U5 未过滤。未改产品数据。

```text
[renderer-cjk-expanded-ratchet] ✗ src/shared/constants/cronErrors.ts:26:48 [CRON_RESULT_PUSH_FAILURE_PREFIX] '结果推送失败：' current=1 > baseline=0 请移入 src/renderer/i18n/
[renderer-cjk-expanded-ratchet] ✓ 290 条与基线一致
AssertionError: expected 2 to be 1 // Object.is equality
      Tests  1 failed | 70 skipped (71)
      Tests  1 passed | 70 skipped (71)
```

## Acceptance self-check

- U5 13 文件 272 通过，B5 系统 Chromium 预检通过，定向无头用例 1 passed (2.6m)，两组均 0 失败、0 跳过。21628 无监听，WebServer 和 Chromium 均退出，进程表仍有 Z 项。
- [中文离线](N-QA26-07-CRON-ACK-r5-presend-zh.png)和[英文离线](N-QA26-07-CRON-ACK-r5-presend-en.png)为 1440×900，完成徽标、推送失败说明和摘要同屏，失败操作 0 个。[丢回执重启](N-QA26-07-CRON-ACK-r5-recovered.png)为 1440×1080，可见未确认提示与摘要。上方账号提示来自隔离环境。
- C5 全部退出 0，renderer literal 84/84、host user copy 1279/1279，内部文案泄漏新增 0。只解析 docs/eval/prompt-receipts/ec893aa81c83098af9860f97eaa99663edb56015c09716cc61fea3e77c7dd279.json，未运行提示词评测或编辑回执。
- 快门原文 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=92007bee-28da-4879-8ccc-a6d592a51869`。缺少 NEO_EVAL_ANSWERS_DIR 或兄弟仓 code-agent-private-archive/eval，inputs 后各项未执行，保留原草稿待下游补验。未跑全仓 CI。

## 任务书缺什么、我假设了什么

沿用 r4 的场景和临时配置，浏览器实测未确认与离线失败，运行失败由真实详情组件在两种语言下验证。仅使用隔离 HOME、临时数据库、模拟通道与本地测试模型，真实发信和付费模型调用均为 0。首次 npm ci --replace-registry-host=always 因 ONNX 下载 api.nuget.org EAI_AGAIN 失败，按仓库云端配置用 npm ci --ignore-scripts --replace-registry-host=always、npm run rebuild-native:system、npm rebuild node-pty --foreground-scripts 恢复。

## 返修 r6 · 主线执行器合入

原验证提交 263ef83be2e756351c6ef0ddb98fb130ba1e70b6。git fetch origin main mq/qa26-07-cron-ack 后显式抓取功能分支跟踪引用，按原 PR 头切出同名分支。git merge --ff-only origin/mq/qa26-07-cron-ack 已最新。git merge --no-commit origin/main 后被测合并提交为 923031dcef916695308dfb8028d9e4ee7a6845ea，双亲依次为 bd43eec2c508cf907b8ab682850f6b914cbea718 和 92fe2a50ade5a200e40df2712e188bf09c30ba05。两次 git merge-base --is-ancestor 均通过。

唯一冲突在 src/host/cron/cronService.ts 的导入和 executeAction。保留主线 cronActionExecutor、cronJobLoader 及测试。直接沿用即时投递回调，重启后仍有未确认占位，但运行被判中断且摘要丢失。此症状与重复写收件箱分别验证。服务层暂存回调，等主线执行器返回完整结果后先结算再调用投递。未改 agent.ts、PROMPT_VERSION、飞书连接器或门禁。

```bash
git diff --name-only 263ef83be 923031dce -- $(git diff --name-only origin/main 923031dce -- src tests)
git diff --name-only 263ef83be 923031dce -- src/host/cron src/renderer/components/features/cron src/renderer/i18n/cronPushNotes.ts src/shared/contract/cron.ts src/shared/i18n/storedLabels.ts
# R6
npx vitest run tests/unit/cron/cronService.test.ts -t 'recovers a scheduled handoff via agent'
# M6
npx vitest run tests/unit/cron/ackMutation.temp.test.ts -t 'throws after delivery'
npx vitest run tests/unit/cron/cronResultDelivery.test.ts -t 'throws after delivery'
# U6
npx vitest run tests/unit/cron/{cronService,cronResultDelivery,cronObserveMode,cronExecutionCostPersistence,cronPersistence,cronRunCostMeter,cronRunTerminalStatusPersistence,cronAgentSnapshot,cronAgentFlatFeeBudgetWarn,cronCloudRuntime,cronCloudGhostExecutions.realSqlite,cronServiceCroner11Schedule}.test.ts tests/renderer/components/{CronExecutionPushNote,cronFailurePlain}.test.tsx tests/unit/host/maxlinesExtractionDelegation.test.ts --maxWorkers=2
# B6 同 r5 的隔离环境和临时配置，每次新建目录
npm run verify:browser-runtime -- --channel chrome --require-system-chrome && npx playwright test --config tests/e2e/ack.temp.config.ts tests/e2e/cronDetailHeaderScroll.spec.ts -g 'completed cron run explains' --retries=0
```

第一条仅列 cronService.ts，第二条另列主线抽出的两个模块。AC-1、2、4 经服务层，详情和共享字段未变，仍重新运行浏览器。AC-3 的投递与收件夹具相同，也重跑变异。

## 反向变异

R6 先用主线即时回调，再用合并实现。M6 在临时测试副本的 beforeRetry 读取后调用 SQLite 的 UPDATE cron_executions SET push_note = NULL WHERE id = ?，仅绑定 receipt-run，随后走原 replay。删掉副本后跑原文件。以下跳过数来自 -t 过滤。

```text
+   "result": undefined,
-   "status": "completed",
+   "status": "interrupted",
      Tests  1 failed | 51 skipped (52)
      Tests  1 passed | 51 skipped (52)

AssertionError: expected 2 to be 1 // Object.is equality
- 1
+ 2
    1127|       expect(receiptCount()).toBe(1);
      Tests  1 failed | 70 skipped (71)
      Tests  1 passed | 70 skipped (71)
```

## 验收条件对照

| 条件 | 命令和档位 | r6 预期与实测一致 |
| --- | --- | --- |
| AC-1 | R6、U6、B6 · fault-injection | 独立 SQLite 收件落盘且 ACK 永久挂起，agent 与 shell 重启重放各 1 条，恢复后各 1 轮完成。B6 分进程 send / recover。账号离线和占位写失败各 0 条，观察 0 条。 |
| AC-2 | U6、B6 · real-runtime | 只读查询 Web 库 cron_executions 的 id、status、push_note、error 和 result.digest.summary 共 2 行。97d5d000 开头的运行 completed、delivery-unconfirmed、无错误，55536d55 开头的运行 completed、NULL、结果推送失败：channel account "offline" is not configured。两行均有「QA-17 已验收，QA-23 待复核」。无目标、观察均无错误，前者无推送码，后者 observe-mode。显式静默 quiet-watch-round 和 notify-quiet-round 保留各自代码，外发 0 次。 |
| AC-3 | M6、U6 · fault-injection | 无唯一约束的独立收件表按 delivery_key 执行 COUNT，清空占位后实际 2 条触发断言，恢复后 1 条，并发重放 1 条。 |
| AC-4 | U6、B6 · hermetic-protocol、fault-injection、real-runtime | 收件后抛错、返回超时、写 pushed 失败三例各 1 → 1，仍未确认。发送前失败恢复账号或解除写入故障各 0 → 1，收到 ACK 后 pushed。详情未确认提示先查会话，离线失败显示中英文推送错误，运行失败操作 0 个。 |

## Acceptance self-check

- 依 .agents/environment.json 执行 npm ci --ignore-scripts --replace-registry-host=always、npm run rebuild-native:system 和 npm rebuild node-pty --foreground-scripts。U6 实测 Test Files 15 passed (15)，Tests 289 passed (289)，含主线调度和委托用例，0 失败、0 跳过。npm run typecheck、node scripts/check-copy.mjs、git diff --check 均通过。npx eslint src/host/cron/cronService.ts 为 0 错误，既有非空断言警告 2 条。
- B6 首次与类型检查等并行，cronDetailHeaderScroll.spec.ts:309 的子进程报 spawnSync ETIMEDOUT。未改超时或断言，重建隔离 HOME、临时数据和输出目录后预检通过，系统 Chromium 无头 1 passed (1.9m)，0 失败、0 跳过。ss -ltnp 'sport = :21628' 无监听，WebServer 退出，Chromium 只余 4 个 Z 项。[恢复 1440×1080](N-QA26-07-CRON-ACK-r6-recovered.png)、[中文离线 1440×900](N-QA26-07-CRON-ACK-r6-presend-zh.png)、[英文离线 1440×900](N-QA26-07-CRON-ACK-r6-presend-en.png)。
- PROMPT_RECEIPTS=1 npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path 得 docs/eval/prompt-receipts/1d23c8d154efd78a072bc6df8dd23239d25b304f7932b531e2995419e07564a5.json。沿用大写工单说明路径。未运行提示词评测，未手改收据。
- PROMPT_RECEIPTS=1 npm run gates:fast 原文为 `✗ gates:fast FAILED: FAIL: private inputs missing. receipt=9e6a2901-f76b-488f-8d55-82efc7bacd73`。inputs 缺 NEO_EVAL_ANSWERS_DIR 或 code-agent-private-archive/eval，后续步骤未执行。沿用 #5425 草稿，交具备私有输入的环境补验。未跑全仓 CI。

## 任务书缺什么、我假设了什么

沿用 r5 的同轮执行 ID、模拟接收器、本地 agent 输出和隔离 Web 模型。真实发信 0、付费模型 0。通道没有回执查询契约，未确认只提示查收，不能证明远端恰好投递一次。合并后仅追加说明、证据与截图。
