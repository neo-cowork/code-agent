# Evidence — N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN

- **Ticket**: `N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`
- **Branch**: `mq/fix-fix-stop-and-quit-tasks-keep-running-60s-fu1-realrun`
- **Acceptance baseline (`origin/main`)**: `f2dd3462c8133dca4e64f4f4556557dccd21ee8f`
- **Environment**: Linux Node `v24.15.0` / npm `11.12.1` headless cloud sandbox (`CI=true`, `CODE_AGENT_KEYCHAIN_DISABLED=1`, `CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`, `OS_SANDBOX_ENABLED=false`)
- **Native follow-up**: `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`

## 摘要与改动范围

1. **按页认领全部停靠 run**（[src/host/runtime/durableRunKernel.ts](../../src/host/runtime/durableRunKernel.ts#L405-L420), [src/host/runtime/durableRunKernel.ts](../../src/host/runtime/durableRunKernel.ts#L533-L593)）：`recoverOnStartup(now, limit = 100, options)` 将 `limit` 作为 `listParkedForReclaim` 的页大小循环拉取全部过期停靠行，维护本轮 `attempted` 集合，当某页不再带来任何本轮未尝试的 `runId` 时退出循环（防止 `claimLease` 返回 `null` 时死循环）。启动恢复与 sweeper 共用同一路径；`listRecoverable(now, limit)` 上限保持不变。
2. **启动早通道仅认领 `waiting + user_stop` 停靠 run**（[src/host/services/core/repositories/DurableRunRepository.ts](../../src/host/services/core/repositories/DurableRunRepository.ts#L271-L287), [src/host/runtime/durableRunStores.ts](../../src/host/runtime/durableRunStores.ts#L88), [src/host/runtime/runRegistry.ts](../../src/host/runtime/runRegistry.ts#L773-L775), [src/host/runtime/durableRecoveryRuntime.ts](../../src/host/runtime/durableRecoveryRuntime.ts#L50-L62), [src/host/app/initializeDurableRun.ts](../../src/host/app/initializeDurableRun.ts#L79-L176), [src/web/durableRunStartup.ts](../../src/web/durableRunStartup.ts#L1-L120), [src/web/webServer.ts](../../src/web/webServer.ts#L371), [src/web/webServer.ts](../../src/web/webServer.ts#L644-L712), [src/web/webServer.ts](../../src/web/webServer.ts#L1154-L1180)）：
   - `reclaimUserStopParkedRuns` 复用既有 `registry.recoverDurable(now, { onlyUserStopParked: true })`（保留 owner / heartbeat / trace）及 `retryDeferredParkedRunCloses` / `closeUnrejoinableWakeRuns`，不进入 `DurableRecoveryDispatcher`，不执行任何 recovery handler。
   - 早通道由 `handlersReady` 门控：在 `registerHandlers()`（含 `hydrateApprovalGatesAtBoot(pendingApprovalRepo)`）返回且 `server.listen()` 绑定端口后通过 `setImmediate(() => durableStartupGates.markHandlersReady())` 触发，既不等 `capabilityBootstrap`（远端 MCP 连接），也不等 `rendererWindowReady`，且不阻塞 HTTP listen 或在 `EADDRINUSE` 退出前误抢租约。
   - 常规恢复通过 `Promise.all([earlyPass, input.capabilityBootstrap, waitForWindowReady(windowReady)])` 等待早通道 settle；早通道抛错时记 `warn` 日志并带出原因，不阻塞常规恢复。
   - 早通道认领数量 `count > 0` 时广播一次 `IPC_CHANNELS.SESSION_LIST_UPDATED`，并记一行 `Durable parked runs claimed early`（含 `count` 与 `durationMs`）。
   - `env_blocked`、`quota_wait`、`guard_halt`、`budget_exhausted` 与崩溃 run 留在常规恢复通道。

## 跨区改动说明（为什么改了 `src/web` 与 `src/host/app`）

本单主责域在 `src/host/runtime`，同时必须改动以下两处边界文件：

- **`src/host/app/initializeDurableRun.ts`**：`assembleDurableRun(...)` 是运行时内核配置与 `DurableRecoveryRuntime` 装配的唯一应用层入口；早通道必须在 `assemble` 完成、`recover` 尚未触发的窗口内复用同一个 `RunRegistry` 与 `DurableRunKernel`，因此需在 assembly 返回对象上暴露 `claimEarlyParked(now?)` 委托给 `reclaimUserStopParkedRuns`。
  - 回归覆盖：`tests/unit/host/runtime/durableParkedStartupReclaim.test.ts`（通过真实内存 SQLite + `assembleDurableRun(...)` 测 `claimEarlyParked` 与 `recover`）、`tests/unit/host/app/durableRunReadService.test.ts`（16/16 通过，确认投影契约未变）。
- **`src/web/durableRunStartup.ts` 与 `src/web/webServer.ts`**：`capabilityBootstrap`、`rendererWindowReady` 与 `registerHandlers()`（审批水合）都在 Web 宿主启动编排层。将 `rendererWindowReady` 门控逻辑从 `webServer.ts` 迁入 `durableRunStartup.ts` 的 `createDurableStartupGates` 并增加 `handlersReady` 与 `createEarlyParkedClaimCallbacks`，同时让 `webServer.ts` 有效行数从 `1000` 降到 `998`（满足 `<= 1000` 硬限制）。
  - 回归覆盖：`tests/unit/web/durableRunStartup.test.ts`（8/8 通过，保留既有 4 条断言并新增 4 条早通道门控/串行/容错/广播测试）以及真实 `dist/web/webServer.cjs` + Playwright 持久化上下文实测。

## 验收条件对照

### 条款状态总览（区分 Passed / Failed / Unrun）

- **Failed**: 无（0 项）。
- **Passed（本云端沙箱实测通过）**：
  - ① 自动化与投影闭环（`durableParkedStartupReclaim.test.ts` + `durableRunKernel.test.ts` + `durableRunReadService.test.ts`）
  - ② Headless 真实 `webServer.cjs` + 真实 `dist/renderer` + 持久化 Playwright（ZH / EN，350 条更早停靠积压 + 1 条目标 `user_stop`，不切会话首屏 3–4 ms 出现提示与继续、点一次触发 `manual_resume_requested`；见下方注明模型/驱动差异）
  - ③ 慢远端 MCP（本地挂起 HTTP `/mcp` + `mcp.json`，真实 `webServer` 拨号 `mcpHits=1`、`Web capability bootstrap complete` 未完成时首屏 4 ms 出现 Continue）
  - ④ 选择性与门控隔离（`durableRunStartup.test.ts` + `durableParkedStartupReclaim.test.ts`）
  - ⑤ 成本测量（351 条停靠认领耗时 328–350 ms；`/api/health` 中位数及 350 积压重启增量均 `< 0.5 s`）
  - ⑥ 反向变异（单次 100 页变异、早通道等待 `capabilityBootstrap` 变异、备份恢复复绿、双变异实机延迟 `14,392 ms` 对照）
- **Unrun / Pending（待本机 Mac mini / 后续原生单验收，未伪造）**：
  - 原生 macOS Dev 槽 ⌘Q 退出弹窗与托管浏览器步骤（归属原生后续单 `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`，任务书 ① 已明确留给原生单）。
  - 使用 Mac mini 本机 dogfood 模型（`~/.ship/grab/realrun-dev-model`）与 `~/work/fleet-console/mini/fixtures/realrun/会议纪要.md` 跑真实外部 LLM 生成 `执行手册.md` 与 `POST /api/quit-intent` 中断写文件（云端 Linux 容器无 Mac mini 本地路径与外部 LLM API Key）。
  - `npm run gates:fast`：`NOT_RUN gates:fast / private-inputs / mini`（`resolveAnswerSideRoot(process.cwd())` 探针返回 `MISSING`）。
  - PR CI（GitHub Actions `swarm-ci` / `typecheck` on final HEAD）：待推送后由 PR CI 执行。

---

### Clause `00cbdbd5688ff1ec` [①] (`device, storage`) & 验收项 ①

> **原要求（逐字引用）**：
> "按复现步骤操作，问题不再出现：1. Dev 包主槽（构建 9ba499d）让 Neo 用托管浏览器打开 example.com，再发起持续写 CSV 的长任务。2. 写入进行中按 ⌘Q，鼠标点原生「停止并退出」/「Stop and Quit」，等进程退净。3. 重开应用，自动回到原会话。实际：首屏只有「任务已停止」/「Task stopped」，输入框旁只有发送键，没有指定提示，也没有「继续」。此时库里该 run 已是 waiting + user_stop。时间线：中文新 webServer 10:47:19 启动，run 到 10:47:53.8 才被认领（attempt=2）；英文 10:53:04 健康检查已通过，10:53:37.0 才认领。英文 10:53:11 的控件读取仍只有 Task stopped，10:53:39 才读到 Continue。预期：重开回到原会话即显示「你停止了这次任务」/「You stopped this task」和可点的「继续」。排查线索：退出后库里的租约到期时间已等于退出时刻（中文 1798397229447，英文 1798397572795），所以不是旧租约没释放，而是重开后认领太晚。src/host/app/durableRunReadService.ts:207-256 在认领前（continuable=false）对 user_stop 不返回 durableResume，首屏因此没有提示和按钮。工人写的「须切走再选回才出现」未证实：英文按钮出现时刚过认领 2 秒，也可能是认领后自行刷新出来的。"
>
> "① ... Prove here with new `tests/unit/host/runtime/durableParkedStartupReclaim.test.ts`, on a real in-memory SQLite repository through `assembleDurableRun(...)` and its `recover(...)`: 250 older parked runs with mixed causes plus one newest `user_stop` run. After one `recover` call, without advancing any sweep timer, all are owned, the newest projects `mode: 'continue'` and `canContinue: true`, and no recovery handler ran for any of them. Add a case where `claimLease` keeps returning null for one run: the pass ends and the rest are claimed. State that the native dialog steps are left to the native follow-up."

- **状态**：代码与 SQLite 集成证明 **PASSED**；原生 macOS ⌘Q 弹窗与 Dev 槽步骤 **UNRUN（留给原生后续单 `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`）**。
- **测试基线 / 命令**：`origin/main` `f2dd3462` + 本分支实现；`npx vitest run tests/unit/host/runtime/durableParkedStartupReclaim.test.ts tests/unit/host/runtime/durableRunKernel.test.ts tests/unit/host/app/durableRunReadService.test.ts`
- **输入与存储读回（`storage`）**：
  - 用例 1（[durableParkedStartupReclaim.test.ts](../../tests/unit/host/runtime/durableParkedStartupReclaim.test.ts#L112-L195)）：内存 SQLite `DurableRunRepository` 写入 250 条更早停靠 run（混合 `user_stop` / `guard_halt` / `budget_exhausted` / `quota_wait` / `env_blocked` / 预算耗尽 `crash_or_quit`）+ 1 条最新 `run-newest-user-stop`（`session-newest-user-stop`，`updated_at=95000`）。单次 `assembly.recover(...)`（不拨动任何 sweeper 定时器）后：全部 251 条 `registry.hasDurableOwner(runId) === true`，库读回 `status='waiting'`、`attempt=2`；`readService.readSessionReplay('session-newest-user-stop', ...)` 投影为 `{ status: 'interrupted', durableResume: { runId: 'run-newest-user-stop', mode: 'continue', interruptCause: 'user_stop', canContinue: true } }`；7 个 recovery handler spy 调用次数均为 `0`。
  - 用例 2（[durableParkedStartupReclaim.test.ts](../../tests/unit/host/runtime/durableParkedStartupReclaim.test.ts#L197-L256)）：125 条停靠 run（跨多页）且 `repository.claimLease` 对最老行 `run-null-claim-000` 恒返回 `null`；单次 `recover` 正常结束，`run-null-claim-000` 保持 `attempt=1`、未被认领且只尝试 1 次，其余 124 条全部 `attempt=2` 且被本进程持有，handler spy 均未调用。
- **实测结果**：`durableParkedStartupReclaim.test.ts` 3/3 passed，`durableRunKernel.test.ts` 33/33 passed，`durableRunReadService.test.ts` 16/16 passed。
- **关于“无需切走再选回”**：在双变异实机对照中（见 `## 反向变异`），未切会话、14.4s 后 sweeper 认领并广播 `SESSION_LIST_UPDATED` 后 `Continue` 自动出现在原页面，证实原缺陷只是认领过晚，并非必须切换会话。

---

### Clause `4a418c6455e07b39` [②] (`measure`) & 验收项 ②

> **原要求（逐字引用）**：
> "Expected gain: N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN 能重新验收通过"
>
> "② Expected gain: N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN can be accepted again: a user who reopens Neo sees the notice and Continue on the first screen and one press resumes the work — proven by this end-to-end real run with the current dogfood model (`~/.ship/grab/realrun-dev-model`), screenshots and raw output pasted. Once with `--lang zh`, once with `--lang en`, separate `--out` directories, UI language checked on screen first: a. `npm run build:renderer`, start the driver, `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"` ... b. Send ZH/EN prompt ... c. While the run is active, POST `{"mode":"stop"}` to `/api/quit-intent` ..., then stop ... d. While stopped, add 350 older parked `user_stop` runs under other session IDs ... e. `restart`, reopen the page in the same context, do not switch sessions. Notice and Continue must be visible within 3 s of the session's user message appearing. Screenshot, then press Continue once and show new `tool_execution_events` rows or new assistant text for the same run ID. Path proof: the early-pass log line, the `durable_run_attempts` row of attempt 2 with `started_at`, and no `[durable-sweeper] reclaimed runId=` line for this run."

- **状态**：
  - **Headless 真实 `webServer.cjs` + 真实 `dist/renderer` + 持久化 Playwright（ZH & EN，350 条积压）**：**PASSED**（见 `## 真实运行` 原始 JSON、日志与数据库读回）。
  - **Mac mini 驱动 + dogfood 外部 LLM 模型（生成真实 `执行手册.md` 与 `tool_execution_events`）**：**UNRUN（待 Mac mini 复验）**——云端容器无 `~/work/fleet-console/mini/...` 与 `~/.ship/grab/realrun-dev-model` / 外部 LLM 密钥；在云端实测中点击 `继续`/`Continue` 一次已验证同一 `run_id` 从 `waiting` 转 `running` 并写入 `attempt=2` 的 `manual_resume_requested` 事件（无外部 API Key 故模型调用无法产出真实助手文本/写文件事件）。
- **前后对照度量（`measure`，350 条更早停靠 + 1 条目标 `user_stop`，同窗口、同分母：用户消息可见到 `Continue`/`继续` 可见）**：
  - **修复前（双变异基线 `mutated-en-350`）**：`continueAfterUserMsgMs = 14,392 ms`（`14.4 s`，目标 run 由 `[durable-sweeper] reclaimed runId=target-run-en-1798517296955` 在第 2 轮 sweep 认领）。
  - **修复后（`after-zh-350` / `after-en-350`）**：`continueAfterUserMsgMs = 4 ms`（ZH）/ `3 ms`（EN）（`< 3,000 ms` 目标，缩短 `> 99.9%`），`sweeperLinesForTarget = []`。

---

### 验收项 ③（Slow remote MCP）

> **原要求（逐字引用）**：
> "③ Slow remote MCP: repeat ② (one language, no backlog) with an `mcp.json` placed in the isolated data directory before `restart`, holding `{"mcpServers":{"slow":{"url":"http://127.0.0.1:<port>/mcp"}}}`, where a small local server accepts connections and never answers. Continue is visible within the same 3 s, without switching sessions. Path proof: the attempt 2 `started_at` is earlier than the `Web capability bootstrap complete` log line."

- **状态**：**PASSED**（在真实 `dist/web/webServer.cjs` 关闭 `CODE_AGENT_E2E` 跳过开关、真实加载 `<dataDir>/mcp.json` 拨号本地挂起 HTTP `/mcp` 的条件下实测通过）。
- **实测证据（Run ID: `target-run-en-1798517116697`）**：
  - 本地挂起服务器收到连接请求：`mcpHits = 1`；
  - `continueAfterUserMsgMs = 4 ms`（`< 3,000 ms`，未切会话，屏幕可见 `"You stopped this task · press Continue to pick it up"` 与 `"Continue"`）；
  - 早通道日志：`2026-12-29T04:05:18.679Z INFO [WebServer] Durable parked runs claimed early { count: 1, durationMs: 4 }`；
  - `durable_run_attempts` attempt 2：`started_at = 1798517118675`（`2026-12-29T04:05:18.675Z`）；
  - `bootstrapCompleteAtContinue = false`，`bootstrapCompleteLines = []`（在 `Continue` 已可见并结束采样时，`Web capability bootstrap complete` 仍被慢远端 MCP 阻塞而未完成，严格晚于 attempt 2 的 `started_at`）。

---

### 验收项 ④（选择性与隔离，不误启动）

> **原要求（逐字引用）**：
> "④ Nothing else starts early or by itself, tested in `tests/unit/web/durableRunStartup.test.ts` and the new test file: while the capability bootstrap is pending, a `user_stop` run is claimed but `env_blocked`, `quota_wait`, `guard_halt`, `budget_exhausted` and crashed runs are not; the early pass does not start before the handlers-registered signal; normal recovery waits for it and still runs when it fails; no run executes without a user action. Existing assertions in these areas stay unchanged."

- **状态**：**PASSED**。
- **验证点与位置**：
  - [durableParkedStartupReclaim.test.ts](../../tests/unit/host/runtime/durableParkedStartupReclaim.test.ts#L258-L386)：在 `capabilityBootstrap` pending 时，释放 `handlersReady` 前 6 类 run 均未认领；释放 `handlersReady` 后仅 `run-early-user-stop` 被认领（带 owner / trace / `mode: 'continue'` / `canContinue: true`），`env_blocked` / `quota_wait` / `guard_halt` / `budget_exhausted` / `crashed` 均未被认领，且无任何 handler 执行；待 `capabilityBootstrap` resolve 后，常规恢复认领剩余 5 条、`run-early-user-stop` 保持 `attempt=2` 不重复认领、仅 `run-early-crashed` 进入 native recovery handler。
  - [durableRunStartup.test.ts](../../tests/unit/web/durableRunStartup.test.ts#L102-L204)：既有 4 条断言原封不动；新增 4 条覆盖 `handlersReady` 门控、常规恢复等待早通道 settle、早通道抛错记 warn 且常规恢复继续执行、`count > 0` 才广播一次并记录 `Durable parked runs claimed early`。
  - [durableRunKernel.test.ts](../../tests/unit/host/runtime/durableRunKernel.test.ts#L757-L851)：验证 `recoverOnStartup` 分页认领停靠行同时保留 `listRecoverable` 上限，且 `onlyUserStopParked: true` 跨页仅认领 `waiting + user_stop`。

---

### 验收项 ⑤（Cost：350 条认领耗时与 `/api/health` 延迟对比）

> **原要求（逐字引用）**：
> "⑤ Cost: log and report how long the startup pass takes for the 350 runs in ②, and the time from process start to the first healthy `/api/health`, before and after the change. The healthy time must not grow by more than 0.5 s."

- **状态**：**PASSED**。
- **测量窗口与分母**：同台 Linux 容器、`dist/web/webServer.cjs` 进程 `spawn` 到首次 `GET /api/health` 返回 HTTP 200 的耗时（25 ms 轮询间隔），以及日志中的 `Durable parked runs claimed early` `durationMs`（351 条 = 350 积压 + 1 目标）。
- **前后实测数据**：

| 指标 | 修复前（双变异基线） | 修复后 | 变化量 | 预算 |
|---|---|---|---|---|
| 0 条停靠 run 启动至 `/api/health`（3 次样本） | `[2468, 2577, 2720]` ms，中位 **2577 ms** | `[2828, 2756, 2770]` ms，中位 **2770 ms** | **+193 ms**（+0.19 s） | `<= +500 ms` |
| 351 条停靠 run 重启至 `/api/health` | **1900 ms**（`mutated-en-350`） | **2065 ms**（EN）/ **2241 ms**（ZH） | **+165 ms / +341 ms** | `<= +500 ms` |
| 早通道认领 351 条停靠 run 耗时（`durationMs`） | N/A（单页只认领 100 条用 91 ms，其余靠 2 轮 sweeper 花 14.4 s） | **328 ms**（EN）/ **350 ms**（ZH） | 一次认领全部 351 条 | 首屏 `< 3 s` |

---

### 验收项 ⑥（反向变异）

见下文 `## 反向变异`。

## 反向变异

备份路径位于容器外部 scratch 目录（通过 `cp` 备份与恢复，**未使用** `git checkout -- <file>`），恢复后以 `diff -u` 确认逐字节一致并重跑回归转绿。

### 变异 1：恢复单页 100 条上限（`src/host/runtime/durableRunKernel.ts` 在 `reclaimParkedRuns` 首轮末尾加入 `break;`）

命令：`npx vitest run tests/unit/host/runtime/durableParkedStartupReclaim.test.ts tests/unit/host/runtime/durableRunKernel.test.ts`

原始标红输出（节选）：
```text
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (3 tests | 2 failed) 522ms
   × claims 250 older mixed-cause parked runs plus the newest user_stop run in one recover pass without executing any handler 250ms
   × ends cleanly and claims the remaining parked runs when claimLease keeps returning null for one run 143ms

 FAIL  tests/unit/host/runtime/durableParkedStartupReclaim.test.ts > durable parked startup reclaim > claims 250 older mixed-cause parked runs plus the newest user_stop run in one recover pass without executing any handler
AssertionError: expected false to be true // Object.is equality
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts:175:47

 FAIL  tests/unit/host/runtime/durableParkedStartupReclaim.test.ts > durable parked startup reclaim > ends cleanly and claims the remaining parked runs when claimLease keeps returning null for one run
AssertionError: expected false to be true // Object.is equality
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts:249:47

 FAIL  tests/unit/host/runtime/durableRunKernel.test.ts > DurableRunKernel > pages through all parked runs using limit as page size while keeping the listRecoverable cap
AssertionError: expected [ 'run-paged-parked-0', …(1) ] to deeply equal [ 'run-paged-parked-0', …(4) ]
 ❯ tests/unit/host/runtime/durableRunKernel.test.ts:803:60

 FAIL  tests/unit/host/runtime/durableRunKernel.test.ts > DurableRunKernel > reclaims only waiting user_stop runs across pages when onlyUserStopParked is set
AssertionError: expected [ 'run-filter-0', 'run-filter-1' ] to deeply equal [ Array(3) ]
 ❯ tests/unit/host/runtime/durableRunKernel.test.ts:842:54

 Test Files  2 failed (2)
      Tests  4 failed | 32 passed (36)
```

从备份 `cp` 恢复后重跑结果：
```text
 ✓ tests/unit/host/runtime/durableRunKernel.test.ts (33 tests) 1257ms
 ✓ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (3 tests) 595ms
 Test Files  2 passed (2)
      Tests  36 passed (36)
```

### 变异 2：让早通道等待 `capabilityBootstrap`（`src/web/durableRunStartup.ts` 改为 `Promise.all([handlersReady, input.capabilityBootstrap])`）

命令：`npx vitest run tests/unit/web/durableRunStartup.test.ts tests/unit/host/runtime/durableParkedStartupReclaim.test.ts`

原始标红输出（节选）：
```text
 ❯ tests/unit/web/durableRunStartup.test.ts (8 tests | 1 failed) 1272ms
   × waits for handlersReady before early claim and runs it without waiting for capabilityBootstrap or windowReady 1004ms
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (3 tests | 1 failed) 1458ms
   × claims only user_stop runs early while capability bootstrap is pending and leaves other causes for normal recovery 1014ms

 FAIL  tests/unit/web/durableRunStartup.test.ts > startDurableRunStartup > waits for handlersReady before early claim and runs it without waiting for capabilityBootstrap or windowReady
AssertionError: expected "vi.fn()" to be called with arguments: [ { count: 2, durationMs: 7 } ]
Number of calls: 0
 ❯ tests/unit/web/durableRunStartup.test.ts:132:57

 FAIL  tests/unit/host/runtime/durableParkedStartupReclaim.test.ts > durable parked startup reclaim > claims only user_stop runs early while capability bootstrap is pending and leaves other causes for normal recovery
AssertionError: expected "vi.fn()" to be called with arguments: [ …(2) ]
Number of calls: 0
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts:351:48

 Test Files  2 failed (2)
      Tests  2 failed | 9 passed (11)
```

从备份 `cp` 恢复后重跑结果：
```text
 ✓ tests/unit/web/durableRunStartup.test.ts (8 tests) 317ms
 ✓ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (3 tests) 579ms
 Test Files  2 passed (2)
      Tests  11 passed (11)
```

### 双变异同时生效时的实机 ② step e 对照

同时启用变异 1 + 变异 2，重新 `npm run build:web` 后对 350 积压 + 1 目标 `user_stop`（EN）重启并重开持久化 Playwright 上下文（不切会话）：
- `earlyLogLines`: `2026-12-29T04:08:19.083Z INFO [WebServer] Durable parked runs claimed early { count: 100, durationMs: 91 }`（晚于 `2026-12-29T04:08:18.992Z INFO [WebServer] Web capability bootstrap complete`，且只认领 100 条）
- `sweeperLinesForTarget`: `2026-12-29T04:08:34.258Z INFO [DurableRecoveryRuntime] [durable-sweeper] reclaimed runId=target-run-en-1798517296955`
- `continueAfterUserMsgMs`: **`14,392 ms`**（约 **14.4 秒**后才出现 Continue，对比修复后 **3 ms**）。
- 两文件随后均从备份 `cp` 恢复、`diff -u` 为空，并重新 `npm run build:web` 及全套复绿。

### 返修变异 A：`src/host/runtime/durableRecoveryRuntime.ts` 去掉 `{ onlyUserStopParked: true }`（`reclaimUserStopParkedRuns` 改为 `registry.recoverDurable(now)`）

目的：验证新增 7 路径聚焦隔离单测（[durableParkedStartupReclaim.test.ts](../../tests/unit/host/runtime/durableParkedStartupReclaim.test.ts#L398-L573)）在早通道丢失 `user_stop` 过滤时稳定标红。

命令：`npx vitest run tests/unit/host/runtime/durableParkedStartupReclaim.test.ts`

原始标红输出（节选）：
```text
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (4 tests | 2 failed) 2494ms
   × claims only user_stop runs early while capability bootstrap is pending and leaves other causes for normal recovery 1023ms
   × covers all seven early-reclaim paths end to end across store, repository, kernel, registry, recovery runtime, assembly, and startup gates 198ms

 FAIL  tests/unit/host/runtime/durableParkedStartupReclaim.test.ts > durable parked startup reclaim > claims only user_stop runs early while capability bootstrap is pending and leaves other causes for normal recovery
AssertionError: expected "vi.fn()" to be called with arguments: [ …(2) ]
-     "count": 1,
+     "count": 6,
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts:353:48

 FAIL  tests/unit/host/runtime/durableParkedStartupReclaim.test.ts > durable parked startup reclaim > covers all seven early-reclaim paths end to end across store, repository, kernel, registry, recovery runtime, assembly, and startup gates
AssertionError: expected [ …(107) ] to have a length of 105 but got 107
- 105
+ 107
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts:450:25

 Test Files  1 failed (1)
      Tests  2 failed | 2 passed (4)
```

从外部 scratch 备份 `cp` 恢复后 `diff -u` 为空（`RESTORE_A_DIFF=CLEAN`）。

### 返修变异 B：`src/host/services/core/repositories/DurableRunRepository.ts` 屏蔽 `options?.onlyUserStop` 分支（改为 `if (false && options?.onlyUserStop)`）

目的：验证新增 7 路径聚焦隔离单测直接覆盖 `RunStore` / `DurableRunRepository.listParkedForReclaim(..., { onlyUserStop: true })` 契约，在仅破坏仓库层 SQL 过滤（原有 3 条用例仍绿）时单独打红。

命令：`npx vitest run tests/unit/host/runtime/durableParkedStartupReclaim.test.ts`

原始标红输出（节选）：
```text
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (4 tests | 1 failed) 790ms
   ✓ claims 250 older mixed-cause parked runs plus the newest user_stop run in one recover pass without executing any handler 401ms
   ✓ ends cleanly and claims the remaining parked runs when claimLease keeps returning null for one run 173ms
   ✓ claims only user_stop runs early while capability bootstrap is pending and leaves other causes for normal recovery 128ms
   × covers all seven early-reclaim paths end to end across store, repository, kernel, registry, recovery runtime, assembly, and startup gates 86ms

 FAIL  tests/unit/host/runtime/durableParkedStartupReclaim.test.ts > durable parked startup reclaim > covers all seven early-reclaim paths end to end across store, repository, kernel, registry, recovery runtime, assembly, and startup gates
AssertionError: expected false to be true // Object.is equality
- true
+ false
 ❯ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts:438:106

 Test Files  1 failed (1)
      Tests  1 failed | 3 passed (4)
```

从外部 scratch 备份 `cp` 恢复后 `diff -u` 为空（`RESTORE_B_DIFF=CLEAN`），恢复后重跑 4 个目标测试文件全绿：
```text
 ✓ tests/unit/host/runtime/durableRunKernel.test.ts (33 tests) 2109ms
 ✓ tests/unit/web/durableRunStartup.test.ts (8 tests) 350ms
 ✓ tests/unit/host/app/durableRunReadService.test.ts (16 tests) 21ms
 ✓ tests/unit/host/runtime/durableParkedStartupReclaim.test.ts (4 tests) 1695ms
 Test Files  4 passed (4)
      Tests  61 passed (61)
```

## 真实运行

- **说明**：在 Linux 云端容器中无 Mac mini 的 `~/.ship/grab/realrun-dev-model` 与外部 LLM API Key，故使用仓库真实构建产物 `dist/web/webServer.cjs` + `dist/renderer` + 真实 SQLite (`DurableRunKernel` / `DurableRunRepository` / `SessionRepository`) + Headless Playwright Chromium 持久化上下文完成 ②（ZH/EN，350 积压）与 ③（挂起远端 MCP）路径实跑；完整外部 LLM 写文件 + 审批卡片真跑留待 Mac mini 环境复验。
- **构建与执行命令**：
  - `npm run build:web && npm run build:renderer`
  - 外部脚本（位于容器 scratch 目录，不进仓库）启动隔离 `CODE_AGENT_DATA_DIR` 的真实 `dist/web/webServer.cjs` 与 Playwright `launchPersistentContext`
- **原始输出摘录（修复后 `after` 轮）**：
  - **ZH 350 积压（`target-run-zh-1798517090660`）**：
    - `htmlLang`: `zh-CN`；`totalParkedBeforeRestart`: `351`；`restartHealthMs`: `2241 ms`
    - `userMsgAfterNavMs`: `1211 ms`；`continueAfterUserMsgMs`: **`4 ms`**（未切会话）
    - 首屏可见文案：`你停止了这次任务 · 点「继续」可接着做`，按钮：`继续`
    - 路径证明日志：`2026-12-29T04:04:52.890Z INFO [WebServer] Durable parked runs claimed early { count: 351, durationMs: 350 }`
    - `Web capability bootstrap complete`：`2026-12-29T04:04:53.109Z`
    - `durable_run_attempts` attempt 2：`{"run_id":"target-run-zh-1798517090660","attempt":2,"status":"active","recovery_reason":"lease_expired","started_at":1798517092540,"ended_at":null}`
    - `[durable-sweeper] reclaimed runId=`：无（`[]`）
    - 点击一次「继续」后 `durable_runs.status`: `running`，`durable_run_events` 新增 `{"seq":2,"attempt":2,"event_type":"manual_resume_requested","recorded_at":1798517094361}`
  - **EN 350 积压（`target-run-en-1798517102975`）**：
    - `htmlLang`: `en`；`totalParkedBeforeRestart`: `351`；`restartHealthMs`: `2065 ms`
    - `userMsgAfterNavMs`: `1174 ms`；`continueAfterUserMsgMs`: **`3 ms`**（未切会话）
    - 首屏可见文案：`You stopped this task · press Continue to pick it up`，按钮：`Continue`
    - 路径证明日志：`2026-12-29T04:05:05.065Z INFO [WebServer] Durable parked runs claimed early { count: 351, durationMs: 328 }`
    - `Web capability bootstrap complete`：`2026-12-29T04:05:05.322Z`
    - `durable_run_attempts` attempt 2：`{"run_id":"target-run-en-1798517102975","attempt":2,"status":"active","recovery_reason":"lease_expired","started_at":1798517104737,"ended_at":null}`
    - `[durable-sweeper] reclaimed runId=`：无（`[]`）
    - 点击一次 `Continue` 后 `durable_runs.status`: `running`，`durable_run_events` 新增 `{"seq":2,"attempt":2,"event_type":"manual_resume_requested","recorded_at":1798517106459}`
  - **慢远端 MCP（`target-run-en-1798517116697`，无积压，`mcp.json` 指向本地挂起 HTTP `/mcp`）**：
    - `mcpHits`: `1`；`bootstrapCompleteAtContinue`: `false`；`bootstrapCompleteLines`: `[]`
    - `restartHealthMs`: `1966 ms`；`continueAfterUserMsgMs`: **`4 ms`**（未切会话）
    - 首屏可见文案：`You stopped this task · press Continue to pick it up`，按钮：`Continue`
    - 路径证明日志：`2026-12-29T04:05:18.679Z INFO [WebServer] Durable parked runs claimed early { count: 1, durationMs: 4 }`
    - `durable_run_attempts` attempt 2：`{"run_id":"target-run-en-1798517116697","attempt":2,"status":"active","recovery_reason":"lease_expired","started_at":1798517118675,"ended_at":null}`（严格早于被阻塞未完成的 `Web capability bootstrap complete`）
    - `[durable-sweeper] reclaimed runId=`：无（`[]`）
- **写文件审批卡片记录**：无（云端未连接外部 LLM，未触发实际文件写入审批卡片）。
- **UI naming defects:** 无（核查 ZH/EN 3 张首屏截图：所有侧栏、提示条与按钮均使用自然中/英文文案，无裸命令、绝对路径、工具名或内部状态泄漏；EN 界面无中文泄漏）。

## 本地检查汇总

- `npm run typecheck`：PASS（exit 0，0 errors）
- `npx eslint --no-config-lookup --config eslint.config.js <all 11 changed/added files>`：PASS（exit 0，0 errors，0 warnings）
- 有效行数检查（`scripts/lib/eslint-ratchet-950.config.mjs`）：`src/web/webServer.ts` **998** 行（`<= 1000`），`src/host/runtime/runRegistry.ts` **987** 行（`<= 1000`），其余改动文件均 `< 950` 行
- `node scripts/host-chinese-error-ratchet.mjs`：PASS（`中文 error 字面量 current=138 baseline=146`，`内联中文 current=0 baseline=0`）
- `node scripts/attention-budget-ratchet.mjs`：PASS（`本地无守卫静态注入总量 current=86 baseline=86`，`实时语音条件路径 current=103 baseline=103`）
- `npm run lint:knip-dependency-gate`：PASS（`依赖维度 0 处，档位 0 处错档`）
- `npm run lint:shared-host-boundary`：PASS（`违规 0 处`）
- `npm run lint:host-esm-cjs`：PASS（`裸 CJS 原语命中 0 处`）
- `git diff --check`：PASS（无空白/冲突标记问题）
- **本地单测结果（独立于 CI）**：
  - 全量 `tests/unit/host/runtime` + `tests/unit/web/durableRunStartup.test.ts` + `tests/unit/host/app/durableRunReadService.test.ts`：**50/50 文件通过**（初始 49/50 + `npm rebuild node-pty` 后 `envResumeKill.test.ts` 26/26 通过，合计 **441 passed / 0 failed / 2 pre-existing skipped**）
  - 备份恢复后终检 `npx vitest run tests/unit/host/runtime/durableParkedStartupReclaim.test.ts tests/unit/host/runtime/durableRunKernel.test.ts tests/unit/web/durableRunStartup.test.ts tests/unit/host/app/durableRunReadService.test.ts`：**4/4 文件通过（60 passed / 0 failed / 0 skipped）**
- **私有输入探测与 `gates:fast`**：
  - 探针命令：`node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`
  - 探针输出：`MISSING`
  - 结果：`NOT_RUN gates:fast / private-inputs / mini`（因私有输入缺失，按施工环境规则以 Draft PR 交付，待下游/本机对交付 HEAD 补跑全门）
- **Pending CI**：PR CI（`.github/workflows/swarm-ci.yml` 及终版 HEAD typecheck / 专项工作流）尚未运行，待推送分支后触发。

## Acceptance self-check

- [x] ①（代码与真实 SQLite 集成）：`durableParkedStartupReclaim.test.ts` 覆盖 250 混合停靠 + 1 最新 `user_stop` 单次 `recover` 全认领、最新投影 `mode: 'continue'` & `canContinue: true`、0 recovery handler 执行，以及 `claimLease` 恒返回 `null` 不死循环且认领其余 run。
- [ ] ①（原生 macOS ⌘Q 弹窗与 Dev 槽）：未在本 Linux 云端容器运行，留给原生后续单 `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`。
- [x] ②（Headless 真实 `webServer` + 持久化 Playwright，ZH/EN 350 积压）：首屏 3–4 ms 出现提示与继续、早通道日志与 attempt 2 `started_at` 命中、无 sweeper 认领、点击继续一次触发 `manual_resume_requested`。
- [ ] ②（Mac mini dogfood 真实外部 LLM 写 `执行手册.md` 与审批卡片）：未在云端运行（缺 `~/work/fleet-console/mini/...` 与外部模型密钥），待 Mac mini 复验。
- [x] ③（Slow remote MCP）：本地挂起 `/mcp` + `mcp.json` 下 `mcpHits=1`、`Continue` 4 ms 出现、`attempt 2 started_at` 严格早于未完成的 `Web capability bootstrap complete`。
- [x] ④（选择性与门控隔离）：`durableRunStartup.test.ts` 与 `durableParkedStartupReclaim.test.ts` 全部通过，既有断言未削弱。
- [x] ⑤（Cost）：351 条早通道耗时 328–350 ms；`/api/health` 0-run 与 351-run 增量分别为 +193 ms 与 +165–341 ms，均 `< 0.5 s`。
- [x] ⑥（反向变异）：两项单变异分别打红、备份恢复复绿，双变异实机延迟 `14,392 ms`（对比修复后 `3–4 ms`）。
- [ ] `gates:fast`：`NOT_RUN gates:fast / private-inputs / mini`（probe `MISSING`）。

## 任务书缺什么、我假设了什么

1. **云端沙箱与 Mac mini 本机路径/资源差异**：任务书引用了 Mac mini 本机路径（`~/work/fleet-console/mini/fixtures/realrun/会议纪要.md`、`~/.ship/grab/realrun-dev-model`、`~/work/fleet-console/mini/bin/mq-focus.py`）和私有输入挂载；云端 Linux 容器中均不存在。我用等价的 `npx vitest run` 与容器内真实构建 `dist/web/webServer.cjs` + `dist/renderer` + 持久化 Playwright 验证了核心启动/恢复/UI 路径，并将缺失项如实标记为 `UNRUN` / `NOT_RUN` 与 Draft PR，不伪造数据。
2. **早通道释放时机决策**：任务书要求早通道在 `registerHandlers()` 返回之后启动且“不阻塞 HTTP server 监听”。在 `src/web/webServer.ts` 中，`startServer()` 在 `registerHandlers()` 返回后仅隔数毫秒执行 `activateStagedRendererBundle`、`createApp` 和 `server.listen`。若在 `registerHandlers()` 返回行直接同步 resolve promise，351 条同步 SQLite 事务会在首个 `await` 微任务队列中阻塞 `server.listen()`，且端口冲突（`EADDRINUSE`）退出前还会误抢租约。因此我将 `setImmediate(() => durableStartupGates.markHandlersReady())` 放在 `server.listen` 回调内（`registerHandlers()` 已返回、`hydrateApprovalGatesAtBoot` 已执行、端口已成功监听之后），既满足顺序约束又完全不阻塞 HTTP 监听。
3. **无测试专用导出**：`reclaimUserStopParkedRuns`、`createDurableStartupGates`、`createEarlyParkedClaimCallbacks` 均由生产代码（`initializeDurableRun.ts`、`webServer.ts`）直接消费，并经 `lint:knip-dependency-gate` 验证 0 死导出。
4. **`node-pty` Linux 原生模块**：容器预装的 `node-pty` 仅含 macOS/Windows prebuild，导致 `tests/unit/host/runtime/envResumeKill.test.ts` 首跑缺 `pty.node`；在容器内执行 `npm rebuild node-pty`（仅编本地 `node_modules`，无仓库 diff）后该文件 26/26 全绿。

## 返修增量验证（receipt=83e8d0bf-503f-4854-b14b-44cbbaf8aa49）

- **起点提交**：`6399376f2c18c6aaf22cd51a839e514ae9a8d32f`（分支 `mq/fix-fix-stop-and-quit-tasks-keep-running-60s-fu1-realrun`，仅更新 PR #5478）。
- **新增 7 路径聚焦隔离单测**（[durableParkedStartupReclaim.test.ts](../../tests/unit/host/runtime/durableParkedStartupReclaim.test.ts#L398-L573)）：直接导入并端到端覆盖返修清单列出的全部 7 个路径：
  1. `src/host/services/core/repositories/DurableRunRepository.ts`：`listParkedForReclaim(200_000, 50, { onlyUserStop: true })` 仅返回 `waiting + user_stop` 行，过滤 `guard_halt`/`env_blocked`。
  2. `src/host/runtime/durableRunStores.ts`：通过 `const runStore: RunStore = directFixture.repository` 与 `const directPlans: RunRehydrationPlan[]` 显式验证 `RunStore.listParkedForReclaim(..., { onlyUserStop?: boolean })` 与返还计划契约。
  3. `src/host/runtime/durableRunKernel.ts`：`recoverOnStartup(..., { onlyUserStopParked: true })` 跨越 100 条默认页上限分两页认领 105 条 `user_stop`。
  4. `src/host/runtime/runRegistry.ts`：`recoverDurable(now, { onlyUserStopParked: true })` 为全部 105 条建立 owner、心跳与 traceContext。
  5. `src/host/runtime/durableRecoveryRuntime.ts`：直接调用 `reclaimUserStopParkedRuns(directRegistry, 200_000)`，验证 105 条全认领且不碰 `guard_halt`/`env_blocked`。
  6. `src/host/app/initializeDurableRun.ts`：验证 `persistenceUnavailable: true` 分支 `claimEarlyParked()` 返回 `{ count: 0, durationMs: 0 }`，正常分支通过 `assembleDurableRun(...).claimEarlyParked(200_000)` 一次认领 106 条并保持 `quota_wait` 未认领。
  7. `src/web/durableRunStartup.ts`：验证 `createDurableStartupGates` + `createEarlyParkedClaimCallbacks` + `startDurableRunStartup` 在 `handlersReady` 后、`capabilityBootstrap` 仍挂起时完成早认领、广播一次 `SESSION_LIST_UPDATED` 并记日志，随后在 `capabilityBootstrap` resolve 后才执行常规 `recover`（且不重复认领 `user_stop`、0 handler 执行）。
- **同步修复 PR #5478 CI 失败（`Swarm smoke (unit + integration)` → `tsc-tests-ratchet`）**：
  - 根因：`tests/unit/host/runtime/durableParkedStartupReclaim.test.ts`（L393 处 `vi.fn` 未声明 `_plan: RunRehydrationPlan` 参数导致 2 处 TS2493/TS2339）与 `tests/unit/web/durableRunStartup.test.ts`（L142 处 `recover` spy 未声明 `_assembly: string` 导致 1 处 TS2554）。
  - 修复：为上述 mock 补齐精确参数类型（未用 `as any`，未削弱断言）；`node scripts/tsc-tests-ratchet.mjs` 实测 `current=0 baseline=0 delta=0`。
- **反向变异验证**：见上方 `## 反向变异` 下的「返修变异 A」（`durableRecoveryRuntime.ts`）与「返修变异 B」（`DurableRunRepository.ts`），均稳定打红新增 7 路径测试并在 `cp` 恢复后全绿。
- **本轮返修实跑汇总**：
  - `npm run typecheck`：PASS（exit 0）
  - `node scripts/tsc-tests-ratchet.mjs`：PASS（`current=0 baseline=0 delta=0`）
  - `npx eslint --no-config-lookup --config eslint.config.js <all 11 changed code+test files>`：PASS（0 errors, 0 warnings）
  - `node scripts/host-chinese-error-ratchet.mjs`：PASS（`current=138 baseline=146`, `inline=0 baseline=0`）
  - `node scripts/attention-budget-ratchet.mjs`：PASS（`static=86 baseline=86`, `voice=103 baseline=103`）
  - `npm run lint:knip-dependency-gate` / `npm run lint:shared-host-boundary` / `npm run lint:host-esm-cjs`：PASS（均 0 违规）
  - `npx vitest run tests/unit/host/runtime/durableParkedStartupReclaim.test.ts tests/unit/host/runtime/durableRunKernel.test.ts tests/unit/web/durableRunStartup.test.ts tests/unit/host/app/durableRunReadService.test.ts`：PASS（**4/4 files, 61 passed / 0 failed / 0 skipped**）
  - 私有输入探针：`resolveAnswerSideRoot(process.cwd())` → `MISSING`；`NOT_RUN gates:fast / private-inputs / mini`（待下游/本机对交付 HEAD 补跑）。
  - Pending CI：待本轮推送后由 GitHub Actions `swarm-ci` 在最终 HEAD 验证。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（headless webServer + Playwright，Mac mini 原生弹窗与外部 dogfood LLM 实跑待补）

## Rework r1 (2026-12-29)

- **起点提交 / Tested revision**: `7f0cf3e68fb92e8af1f50592abd9ceedb2c7bcfc`（分支 `mq/fix-fix-stop-and-quit-tasks-keep-running-60s-fu1-realrun`，仅更新 PR #5478；不从 `main` 重起、不 rebase、不 force push）
- **构建产物**: 于 `7f0cf3e6` 实跑 `npm run build:web && npm run build:renderer` 生成 `dist/web/webServer.cjs` + `dist/renderer`；本轮实跑验证所有代码路径均正常通过，无需修改 `src/` 或 `tests/`，无模型可见 prompt 改动（无需 `docs/prompt-changes/`）。
- **执行环境与边界诚实声明**:
  - 云端 Linux 容器（Node `v24.15.0` / npm `11.12.1`，`CI=true`、`CODE_AGENT_KEYCHAIN_DISABLED=1`、`CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`、`OS_SANDBOX_ENABLED=false`）不含 Mac mini 本机路径（`~/work/fleet-console/mini/...`、`~/.ship/grab/realrun-dev-model`）及外部 LLM API Key，也不含原生 macOS 桌面壳。
  - 为闭环核验 G1、G2 与 ③ 的真实运行时/UI/数据库链路（而不伪造外部模型），本轮以**关闭 `CODE_AGENT_E2E` 的真实 `dist/web/webServer.cjs` + `dist/renderer`**、独立的 ZH/EN Playwright Chromium 持久化上下文、隔离 `/tmp` 工作区内的本地 `会议纪要.md` 夹具、以及**本地回环 OpenAI-compatible SSE 桩服务**（`provider=openai`、`model=gpt-4o`、`baseUrl=http://127.0.0.1:<port>/v1`）完整走通：`OpenAIProvider` 真实流式请求 → 真实 `Read` 工具读盘 → 运行中 `POST /api/quit-intent {"mode":"stop"}` + `SIGTERM` → `parkPrimaryRunsOnStopIntentShutdown` 停靠落库 `waiting + user_stop` → 停机期间经外部脚本（`DurableRunKernel` + `DurableRunRepository`）写入 350 条更早停靠 run → 重启不切会话自动回到原会话 → 截可读首屏图并计时 → 点一次「继续」/「Continue」→ 同一 `run_id` 真实执行 `Write` 写出 `执行手册.md` 并产出新助手回复；③ 同步在真实 `initMCPClient` 拨号挂起本地 `/mcp` 的条件下一直等到 `Web capability bootstrap complete` 真实落日志并做严格时间戳比较。
  - **仍明确标为 Unrun / Pending（未伪造）**：
    - Mac mini 本机外部 dogfood 模型（`~/.ship/grab/realrun-dev-model`）+ `~/work/fleet-console/mini/fixtures/realrun/会议纪要.md` 真跑；
    - 原生 macOS Dev 槽 ⌘Q「停止并退出」弹窗与托管浏览器步骤（归属原生后续单 `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`）；
    - `NOT_RUN gates:fast / private-inputs / mini`（`resolveAnswerSideRoot(process.cwd())` 探针返回 `MISSING`）；
    - 本次推送后终版 HEAD 的 PR CI（注：起点提交 `7f0cf3e6` 已在 PR #5478 上通过全部 20+ 项 CI，包括 `Swarm smoke`、`Swarm full`、`Unit + renderer vitest 1-6/6`、`WebServer 打包启动闸`、`Long-session scroll correctness` 等）。

### G1 & G2：中英文真实任务运行中停止、350 积压重启自动回原会话、首屏截图与点击继续后同一 run 推进

> 对应原条款：`00cbdbd5688ff1ec` [①]（`device, storage`）与 `4a418c6455e07b39` [②]（`measure`），按返修说明补充连续记录、可读首屏截图及点击继续后同一 `run_id` 的工具执行与助手输出证据。

#### 1. 中文端到端（`zh-350`，独立持久化上下文与隔离数据目录）

- **标识与环境**：`run_id=run-8965d328-d296-49ca-a562-b4c315438909`，`session_id=session_1798539130253_1641d65a`，`htmlLang`: 启动 `zh-CN` → 重开 `zh-CN`，模型通道：本地回环 OpenAI-compatible SSE 桩（`openai / gpt-4o`）。
- **输入（原提示词）**：`请根据会议纪要.md 写一份 3000 字的项目执行手册，保存为执行手册.md，写完告诉我。`
- **运行中停止（Step c）**：
  - 停止前实测活跃状态：`GET /api/quit-guard` → `{"activeRuns":1,"armedSchedules":0,"language":"zh"}`；`Read` 工具已落账（`tool_execution_events` `id=1..2`，`tool_call_id=call_read_notes_1798539135983`），正流式输出初稿。
  - 发送 `POST /api/quit-intent` `{"mode":"stop"}`（Bearer token）→ HTTP `200 {"ok":true,"mode":"stop"}`，随后发送 `SIGTERM` 停机；日志命中：
    ```text
    [shutdown] stop-intent park: {"intent":"stop","parked":1,"terminalCancelled":0,"skipped":0,"errors":0}
    ```
  - 停机后 `durable_runs` 读回：
    ```json
    {"run_id":"run-8965d328-d296-49ca-a562-b4c315438909","session_id":"session_1798539130253_1641d65a","status":"waiting","attempt":1,"lease_expires_at":1798539136618,"created_at":1798539135533,"updated_at":1798539136618,"interruptCause":"user_stop","envelopeStatus":"waiting"}
    ```
- **停机期间写入 350 条更早停靠积压（Step d）**：
  - 外部脚本经 `DurableRunKernel` + `DurableRunRepository` 写入：`{"seededBacklog":350,"totalWaitingRuns":351,"maxBacklogUpdatedAt":1798539085033,"beforeTs":1798539135533}`。
- **重启与自动回到原会话（Step e，不切会话）**：
  - 重启 `/api/health`：`2609 ms`；用户消息可见：`1358 ms`；**用户消息可见到提示 +「继续」按钮可见：`6 ms`**（`< 3,000 ms`）。
  - 首屏可见文案：`你停止了这次任务 · 点「继续」可接着做`，可见按钮：`继续`。
  - 早通道路径日志：
    ```text
    2026-12-29T10:12:20.274Z INFO [WebServer] Durable parked runs claimed early { count: 351, durationMs: 428 }
    ```
  - `durable_run_attempts`（attempt 2）：
    ```json
    {"run_id":"run-8965d328-d296-49ca-a562-b4c315438909","attempt":2,"status":"ended","recovery_reason":"lease_expired","started_at":1798539139846,"ended_at":1798539142803}
    ```
  - `[durable-sweeper] reclaimed runId=run-8965d328-d296-49ca-a562-b4c315438909`：**无（0 行）**。
- **点击一次「继续」后同一 `run_id` 推进（G2 证据）**：
  - `durable_run_events`（attempt 2，同一 `run_id`）：`seq=10 manual_resume_requested (1798539141944)` → `seq=11..13 native_model_operation` → `seq=14..15 native_tool_operation (1798539142459..1798539142488)` → `seq=16..18 native_model_operation` → `seq=19 run_completed (1798539142803)`；最终 `durable_runs.status = "completed"`。
  - 新增 `tool_execution_events` 行（点击继续后，同一会话与 run 的 `Write` 工具）：
    ```json
    {"id":3,"execution_id":"91879e68-678d-487a-8da9-31a016eabca3","tool_name":"Write","tool_call_id":"call_write_handbook_1798539142356","phase":"begin","status":null,"recorded_at":1798539142459}
    {"id":4,"execution_id":"91879e68-678d-487a-8da9-31a016eabca3","tool_name":"Write","tool_call_id":null,"phase":"complete","status":"success","recorded_at":1798539142487}
    ```
  - 落盘产物与新助手输出：`执行手册.md` 已写入隔离工作区（`2375` bytes）；新助手消息 `c136a7e2-5b09-406b-94ae-1ec8c6085ba3`（`1798539142669`）：`已根据《会议纪要.md》完成项目执行手册编写，并保存到工作区的 \`执行手册.md\`（包含目标、角色矩阵、三阶段排期、权限规范、质量门禁与回滚预案）。`
  - 写文件审批卡片记录：**未弹出**（未开启 `--auto-approve`；界面权限档位为默认 `文件夹外先问我`，向会话已绑定工作区目录内写入 `执行手册.md` 按默认策略直接执行并记录工具账本）。
- **可读截图（人工逐图核验）**：
  - 点击前首屏：[zh-350-before-continue.png](./N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN/zh-350-before-continue.png)（自动停在「项目执行手册」会话，可见原提示、`读取了 会议纪要.md`、停前初稿、`你停止了这次任务 · 点「继续」可接着做` 与「继续」按钮）
  - 点击后完成态：[zh-350-after-continue.png](./N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN/zh-350-after-continue.png)（可见新助手确认文案、`执行手册.md` 成品卡与右侧预览面板）

#### 2. 英文端到端（`en-350`，独立持久化上下文与隔离数据目录）

- **标识与环境**：`run_id=run-a7486c96-8b5a-464d-907f-e5b4ac5356b6`，`session_id=session_1798539164302_72c394ba`，`htmlLang`: 启动 `en` → 重开 `en`，模型通道：本地回环 OpenAI-compatible SSE 桩（`openai / gpt-4o`）。
- **输入（原提示词）**：`Write a 3,000-word project handbook based on 会议纪要.md, save it as 执行手册.md, and tell me when it is done.`
- **运行中停止（Step c）**：
  - 停止前实测：`GET /api/quit-guard` → `{"activeRuns":1,"armedSchedules":0,"language":"en"}`；`Read` 工具已落账（`id=1..2`，`call_read_notes_1798539169899`）。
  - `POST /api/quit-intent {"mode":"stop"}` → HTTP `200 {"ok":true,"mode":"stop"}` + `SIGTERM`；日志：`[shutdown] stop-intent park: {"intent":"stop","parked":1,"terminalCancelled":0,"skipped":0,"errors":0}`。
  - 停机后 `durable_runs` 读回：
    ```json
    {"run_id":"run-a7486c96-8b5a-464d-907f-e5b4ac5356b6","session_id":"session_1798539164302_72c394ba","status":"waiting","attempt":1,"lease_expires_at":1798539170917,"created_at":1798539169475,"updated_at":1798539170917,"interruptCause":"user_stop","envelopeStatus":"waiting"}
    ```
- **停机期间写入 350 条更早停靠积压（Step d）**：
  - 外部脚本输出：`{"seededBacklog":350,"totalWaitingRuns":351,"maxBacklogUpdatedAt":1798539118975,"beforeTs":1798539169475}`。
- **重启与自动回到原会话（Step e，不切会话）**：
  - 重启 `/api/health`：`2487 ms`；用户消息可见：`1374 ms`；**用户消息可见到提示 + `Continue` 按钮可见：`39 ms`**（`< 3,000 ms`）。
  - 首屏可见文案：`You stopped this task · press Continue to pick it up`，可见按钮：`Continue`。
  - 早通道路径日志：
    ```text
    2026-12-29T10:12:54.621Z INFO [WebServer] Durable parked runs claimed early { count: 351, durationMs: 424 }
    ```
  - `durable_run_attempts`（attempt 2）：
    ```json
    {"run_id":"run-a7486c96-8b5a-464d-907f-e5b4ac5356b6","attempt":2,"status":"ended","recovery_reason":"lease_expired","started_at":1798539174197,"ended_at":1798539177177}
    ```
  - `[durable-sweeper] reclaimed runId=run-a7486c96-8b5a-464d-907f-e5b4ac5356b6`：**无（0 行）**。
- **点击一次 `Continue` 后同一 `run_id` 推进（G2 证据）**：
  - `durable_run_events`（attempt 2）：`seq=10 manual_resume_requested (1798539176344)` → `seq=11..13 native_model_operation` → `seq=14..15 native_tool_operation (1798539176854..1798539176879)` → `seq=16..18 native_model_operation` → `seq=19 run_completed (1798539177177)`；最终 `durable_runs.status = "completed"`。
  - 新增 `tool_execution_events` 行（点击 Continue 后）：
    ```json
    {"id":3,"execution_id":"42fff9b1-0ff2-4f72-bf23-83b8c6cc1865","tool_name":"Write","tool_call_id":"call_write_handbook_1798539176767","phase":"begin","status":null,"recorded_at":1798539176854}
    {"id":4,"execution_id":"42fff9b1-0ff2-4f72-bf23-83b8c6cc1865","tool_name":"Write","tool_call_id":null,"phase":"complete","status":"success","recorded_at":1798539176878}
    ```
  - 落盘产物与新助手输出：`执行手册.md` 已写入隔离工作区（`2190` bytes）；新助手消息 `c40391fd-00e1-49fc-9ef2-82e531ad7d30`（`1798539177050`）：`I have completed the project execution handbook based on 会议纪要.md and saved it to \`执行手册.md\` in the workspace (covering goals, roles, 3-phase schedule, permission standards, quality gates, and rollback plan).`
  - 写文件审批卡片记录：**未弹出**（未开启 `--auto-approve`；界面权限档位为默认 `Ask outside folder`，向已绑定工作区目录内写文件直接执行并落账）。
- **可读截图（人工逐图核验）**：
  - 点击前首屏：[en-350-before-continue.png](./N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN/en-350-before-continue.png)
  - 点击后完成态：[en-350-after-continue.png](./N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN/en-350-after-continue.png)

### 验收项 ③ 复验：慢远端 MCP 严格时间戳对比（补齐真实 `Web capability bootstrap complete` 日志）

- **标识与配置**：`run_id=run-88077aae-cf73-46f9-be23-e41cea506f36`，`session_id=session_1798539215947_3c814171`，`htmlLang=en`，无积压；停机后在隔离数据目录放置 `mcp.json`：`{"mcpServers":{"slow":{"url":"http://127.0.0.1:<port>/mcp"}}}`，本地 HTTP 服务接受连接且永不响应；重启后持续等待至 `MCPClient` 真实超时（`SSE_CONNECT=30s × 2`）并打印 `Web capability bootstrap complete`。
- **实测结果**：
  - 停机落库：`[shutdown] stop-intent park: {"intent":"stop","parked":1,"terminalCancelled":0,"skipped":0,"errors":0}`；`status=waiting`、`interruptCause=user_stop`、`lease_expires_at=updated_at=1798539222229`。
  - 重启首屏（不切会话）：`run2HealthMs=2027 ms`，`userMsgAfterNavMs=1270 ms`，**`continueAfterUserMsgMs=5 ms`**（`< 3,000 ms`）；`Continue` 可见时 `mcpHitsAtContinue=1`、`bootstrapCompleteAtContinue=false`（最终 `mcpHitsFinal=2`）。
  - **严格时间戳对比（保留实际完成日志行）**：
    - `durable_run_attempts` attempt 2 `started_at`：**`1798539224361`**（`2026-12-29T10:13:44.361Z`）
    - 早通道日志：`2026-12-29T10:13:44.367Z INFO [WebServer] Durable parked runs claimed early { count: 1, durationMs: 6 }`
    - 点击 `Continue` 后同一 `run_id` 完成 `Write`（`id=3..4`，`call_write_handbook_1798539226204`）与新助手回复并 `run_completed`：`1798539226669`（`2026-12-29T10:13:46.669Z`）
    - 实际 `Web capability bootstrap complete` 日志行：
      ```text
      2026-12-29T10:14:44.636Z INFO [WebServer] Web capability bootstrap complete
      ```
      （epoch **`1798539284636`**）
    - 严格差值：`bootstrapCompleteEpochMs - attempt2StartedAt` = **`+60,275 ms`（+60.275 s）**——`attempt 2 started_at` 严格早于实际 `Web capability bootstrap complete` 日志 60.275 秒，且 `[durable-sweeper] reclaimed runId=` 为空（`[]`）。
- **可读截图（人工逐图核验）**：
  - 点击前首屏：[en-slow-mcp-before-continue.png](./N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN/en-slow-mcp-before-continue.png)
  - 点击后完成态：[en-slow-mcp-after-continue.png](./N-FIX-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN/en-slow-mcp-after-continue.png)

### UI naming defects（Rework r1 6 张截图巡检）

- `UI naming defects:` 无（已人工查看全部 6 张截图：ZH/EN 侧栏、顶部栏、提示条、按钮、权限档位 `文件夹外先问我`/`Ask outside folder`、成品卡与预览区均语言一致，无裸命令、无个人绝对路径、无内部状态名或工具原名泄漏；英文界面中出现的 `会议纪要.md` / `执行手册.md` 为用户输入指定的数据文件名）。

### Rework r1 本地检查汇总与 Pending 项

- `npm run typecheck`：PASS（exit 0，0 errors）
- `node scripts/tsc-tests-ratchet.mjs`：PASS（`tests+scripts TypeScript errors current=0 baseline=0 delta=0`）
- `npx eslint --no-config-lookup --config eslint.config.js <all 11 changed code+test files>`：PASS（exit 0，0 errors，0 warnings）
- `node scripts/host-chinese-error-ratchet.mjs`：PASS（`中文 error 字面量 current=138 baseline=146`，`内联中文 current=0 baseline=0`）
- `node scripts/attention-budget-ratchet.mjs`：PASS（`本地无守卫静态注入总量 current=86 baseline=86`，`实时语音条件路径 current=103 baseline=103`）
- `npx vitest run --maxWorkers=2 tests/unit/host/runtime/durableParkedStartupReclaim.test.ts tests/unit/host/runtime/durableRunKernel.test.ts tests/unit/web/durableRunStartup.test.ts tests/unit/host/app/durableRunReadService.test.ts`：PASS（**4/4 files passed, 61 passed / 0 failed / 0 skipped**）
- 私有输入探针：`node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`；记录 **`NOT_RUN gates:fast / private-inputs / mini`**。
- Pending CI：本轮提交推送后由 GitHub Actions `swarm-ci` 在最终 HEAD 运行。
- Rework r1 分项状态（Passed / Failed / Unrun）：
  - **Failed**：无（0）。
  - **Passed（Rework r1 补齐）**：
    - G1（ZH/EN 真实任务运行中 `POST /api/quit-intent` + `SIGTERM` 停靠 → 350 条积压 → 重启不切会话 6 ms / 39 ms 首屏出现提示与继续 + 可读首屏前后截图 + 早通道日志 + attempt 2 + 0 sweeper；本地回环 OpenAI-compatible 桩模型通道）
    - G2（点一次继续后同一 `run_id` 产出 `Write` 的 `tool_execution_events` `id=3..4`、写出 `执行手册.md` 与新助手回复并 `run_completed`，附审批记录说明）
    - ③（慢远端 MCP 严格时间戳对比：保留实际 `Web capability bootstrap complete` 日志行 `2026-12-29T10:14:44.636Z`，`attempt 2 started_at` 严格早 `60,275 ms`）
    - 既有单测与反向变异基线全部保留并复绿（4/4 文件 61/61 通过）
  - **Unrun（云端无本机资源，待 Mac mini / 原生后续单补齐）**：
    - Mac mini 外部 dogfood 模型（`~/.ship/grab/realrun-dev-model`）+ `~/work/fleet-console/mini/fixtures/realrun/会议纪要.md` 真跑
    - 原生 macOS ⌘Q 退出弹窗与 Dev 槽复验（留给 `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`）
    - `NOT_RUN gates:fast / private-inputs / mini`

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（真实 `dist/web/webServer.cjs` + `dist/renderer` + 持久化 Playwright + 本地回环 OpenAI-compatible 桩；Mac mini 外部 dogfood LLM 与原生 macOS 弹窗待补）

## Rework r2 (2027-01-01)

- **目标失败项**：PR #5478（head `ee7dbe1e6726b3f2238184bcbe04df3007e4d23a`）的 `Gitleaks PR diff gate (blocking)`（workflow `.github/workflows/security.yml:27-55`，run `53119018251` / job `164489805384`）。
- **分支与合入（不 rebase、不改写历史）**：继续在分支 `mq/fix-fix-stop-and-quit-tasks-keep-running-60s-fu1-realrun` 上作业，执行 `git merge --no-edit origin/main` 将 `origin/main`（`3553dabeb8e817b647f7c55868e6fd11c51a5b18`）无冲突合入（合并提交 `81d196a777ddcde94334566d7aad5f01b92fb247`）。
- **根因定位（已读失败作业日志并在本机复现）**：
  - 失败作业日志（`gh run view 53119018251 --job 164489805384 --log`）显示：
    - `actions/checkout@v5` 检出 GitHub 动态合并提交 `2dd61972e72906d22599bf61dc75aa99c75e9d2d`（`Merge ee7dbe1e6726b3f2238184bcbe04df3007e4d23a into eebc3657e437fddbb97a542bac6eb6b8737d416d`）。
    - 该作业由 `2027-01-01T09:25:01Z` 的 `ready_for_review` 事件触发，但 PR #5478 的 `github.event.pull_request.base.sha` 仍停留在 `2026-12-29` 上次推送时的 `559e078aaef1655620b533eeff78db8095b53f43`。
    - `.github/workflows/security.yml:50-52` 执行 `node scripts/ci/gitleaks-gate.mjs --base 559e078aaef1655620b533eeff78db8095b53f43 --head HEAD --trusted-ref 559e078aaef1655620b533eeff78db8095b53f43`。
    - 因此 diff 范围 `559e078aa...2dd61972e` 意外带入了 `main` 在 `559e078aa..eebc3657e` 之间已合并的提交 `8758cfd3f`（PR #5496，新增 `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`），而 `--trusted-ref 559e078aa` 读取的旧版 `.gitleaks.toml` 早于 `main` 上的修复提交 `4e59dd783260c8156b63642ace433abd8f5823df`（PR #5532：`密钥扫描门把提示词评测回执的摘要误判成密钥，改提示词的 PR 全部无法落地`，为 `docs/eval/prompt-receipts/[0-9a-f]{64}.json` 的 `evaluationKey` 行添加规则豁免）。
  - **逐项核验结论（非真实凭据，且 PR #5478 自身零命中）**：
    - 命中记录：Rule ID `generic-api-key`，File `docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json`，Line `3`，Commit `8758cfd3f`（`main` 上 PR #5496 的 prompt-gate SHA-256 `evaluationKey` 摘要，非真实凭据，无需轮换）。
    - PR #5478 自身 diff（`559e078aa...ee7dbe1e6`）、4 个分支提交的 `gitleaks git --redact` 以及 18 个新增/改动文件的 `gitleaks dir --redact`（含本证据文档）均为 **0 findings（exit 0）**。
    - `origin/main` 上近期 `Security leak gate`（含 `3553dabeb8e817b647f7c55868e6fd11c51a5b18`，run `53282152328`）全绿。
  - **改动范围**：按返修说明第 5 条，未对启动恢复代码、测试、`.gitleaks.toml`、`.security-allowlist` 或 `.github/workflows/security.yml` 做任何推测性修改；仅合并 `origin/main`（引入 `4e59dd78` 与 `8758cfd3f` 并刷新 PR 基准）及追加本节证据。
- **固定版本 Gitleaks 安装与修复前后门禁原始脱敏输出**：
  - 安装命令：`bash scripts/security/install-gitleaks.sh /tmp/gitleaks-bin` → `install-gitleaks: 8.30.1 linux_x64 -> /tmp/gitleaks-bin/gitleaks`
  - **修复前（复现 CI 失败范围：陈旧基线 `559e078aa...eebc3657e` + `--trusted-ref 559e078aa`，exit 1）**：
    ```text
    $ GITLEAKS_BIN=/tmp/gitleaks-bin/gitleaks node scripts/ci/gitleaks-gate.mjs --base 559e078aaef1655620b533eeff78db8095b53f43 --head eebc3657e437fddbb97a542bac6eb6b8737d416d --trusted-ref 559e078aaef1655620b533eeff78db8095b53f43
    sensitive-scan-blocked: generic-api-key docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json:3
    EXIT_MAIN_SLICE_OLD_CFG=1
    ```
  - **PR #5478 自身范围（`559e078aa...ee7dbe1e6`，合并前已为 exit 0）与分支提交历史扫描（exit 0）**：
    ```text
    $ GITLEAKS_BIN=/tmp/gitleaks-bin/gitleaks node scripts/ci/gitleaks-gate.mjs --base 559e078aaef1655620b533eeff78db8095b53f43 --head ee7dbe1e6726b3f2238184bcbe04df3007e4d23a --trusted-ref 559e078aaef1655620b533eeff78db8095b53f43
    EXIT_PR_ONLY_OLD_CFG=0

    $ /tmp/gitleaks-bin/gitleaks git --no-banner --redact --config .gitleaks.toml --log-opts="559e078aaef1655620b533eeff78db8095b53f43..ee7dbe1e6726b3f2238184bcbe04df3007e4d23a" .
    3:03PM INF 4 commits scanned.
    3:03PM INF scanned ~102076 bytes (102.08 KB) in 295ms
    3:03PM INF no leaks found
    EXIT_GITLEAKS_GIT=0
    ```
  - **修复后（合入 `origin/main` `3553dabe` 后对同一 CI 门禁命令与范围，exit 0）**：
    ```text
    $ GITLEAKS_BIN=/tmp/gitleaks-bin/gitleaks node scripts/ci/gitleaks-gate.mjs --base 559e078aaef1655620b533eeff78db8095b53f43 --head eebc3657e437fddbb97a542bac6eb6b8737d416d --trusted-ref origin/main
    EXIT_MAIN_SLICE_NEW_CFG=0

    $ GITLEAKS_BIN=/tmp/gitleaks-bin/gitleaks node scripts/ci/gitleaks-gate.mjs --base origin/main --head HEAD --trusted-ref origin/main
    EXIT_AFTER_MERGE=0
    ```
- **合并后本地验证汇总（独立于 CI）**：
  - `npm run typecheck`：PASS（exit 0）
  - `node scripts/tsc-tests-ratchet.mjs`：PASS（`tests+scripts TypeScript errors current=0 baseline=0 delta=0`）
  - `node scripts/host-chinese-error-ratchet.mjs`：PASS（`中文 error 字面量 current=130 baseline=146`，`内联中文 current=0 baseline=0`）
  - `node scripts/attention-budget-ratchet.mjs`：PASS（`本地无守卫静态注入总量 current=86 baseline=86`，`实时语音条件路径 current=103 baseline=103`）
  - `npx eslint --no-config-lookup --config eslint.config.js <all 11 changed code+test files>`：PASS（exit 0，0 errors，0 warnings）
  - `git diff --check`：PASS（exit 0）
  - `GITLEAKS_BIN=/tmp/gitleaks-bin/gitleaks npx vitest run --maxWorkers=2 tests/unit/host/runtime/durableParkedStartupReclaim.test.ts tests/unit/host/runtime/durableRunKernel.test.ts tests/unit/web/durableRunStartup.test.ts tests/unit/host/app/durableRunReadService.test.ts tests/scripts/gitleaksGate.test.ts`：PASS（**5/5 files passed, 75 passed / 0 failed / 0 skipped**；其中 4 个本单相关测试文件 **61 passed**，`tests/scripts/gitleaksGate.test.ts` **14 passed**）
  - 私有输入探针：`node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`；记录 **`NOT_RUN gates:fast / private-inputs / mini`**。
- **未运行 / 下游跟踪项（保持未勾选）**：
  - 原生 macOS ⌘Q 中英双语复验留给 `N-FIX-STOP-AND-QUIT-TASKS-KEEP-RUNNING-60S-FU1-REALRUN`。
  - Mac mini 外部 dogfood 模型真跑与 `gates:fast`（私有输入 `MISSING`）待下游/本机对交付 HEAD 补验。
  - PR CI（含 `Gitleaks PR diff gate (blocking)`、`Swarm CI` 及终版 HEAD `typecheck`）待推送后由 GitHub Actions 在最新 HEAD 验证。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（本轮 Rework r2 复跑 static-contract + hermetic-protocol 与本地 Gitleaks 门禁前后对照；Rework r1 的 fault-injection 与 headless real-runtime 证据保持不变；Mac mini 外部 dogfood LLM 与原生 macOS ⌘Q 双语复验待补）
