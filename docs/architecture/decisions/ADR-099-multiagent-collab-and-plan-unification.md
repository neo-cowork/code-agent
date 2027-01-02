# ADR-099：多 Agent 真协作升级与规划状态单一真源

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=A, D4=A，全按推荐）
- 单号：N-MULTIAGENT-COLLAB-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`
- 相关：[ADR-067](./ADR-067-peer-message-provenance-and-laundering-guard.md)（peer 消息来源铸造与防洗白闸）、[ADR-072](./ADR-072-cross-session-coordination.md)（跨会话协调协议）

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：共享产物黑板对所有 `ParallelAgentCoordinator` / 组队运行默认开启；受控 Peer 消息仅在显式组队/Team Recipe（`peerCollab: true`）中启用，普通单次 `spawn_agent` 维持最小工具面。
- **D2 = A（按推荐）**：SQLite `TaskStore` 为唯一写真源；`TaskListManager` 退化为只读事件投影并逐步移除双写；`PlanningService` 仅保留 `findings.md` / `errors.md` 与钩子引擎，`task_plan.md` 改为从 `TaskStore` 单向导出。
- **D3 = A（按推荐）**：清理零调用的 `ExecutionMonitor` / `FeasibilityChecker` 死模块，将偏离/连续失败检测收敛到既有 `hooksEngine` + `DoomLoopGuard` 单一体系。
- **D4 = A（按推荐）**：允许 Team Recipe 配置 `maxCorrectionRounds`（默认 `1`，上限 `3`），并允许写权限作者在独立 worktree 中直接修改后由只读 reviewer 复审（保留 SHA-256 revision 绑定）。

## 背景与现状锚点

Neo 已具备成熟的 Hub-and-Spoke DAG 调度（`ParallelAgentCoordinator` / `GraphRunner` / `SpawnGuard` / worktree 隔离），但在多 Agent 真协作深度、规划统一性与外部引擎一等公民化上仍落后当前市场约 1 个代际：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | `TeammateService` 虽实现了邮箱与广播，但 `SUBAGENT_DISABLED_TOOLS` 将 `teammate`、`send_input`、`agent_message`、`wait_agent` 等从**所有子代理**硬剥离，并行子代理之间完全无法 Peer-to-Peer 问答或交接 | `src/host/agent/spawnGuardModel.ts:270-287`、`src/host/agent/spawnGuard.ts:838`、`src/host/agent/teammate/teammateService.ts:78-350` |
| 2 | `SharedContext` 并非实时共享黑板，而是子任务结束后靠英文子串启发式（`output.includes('found')` 截前 500 字符）粗暴提取，再静态拼入下游 `systemPrompt`；并行中的兄弟代理互相看不见中间产物 | `src/host/agent/parallelAgentCoordinator.ts:510-512,663-692` |
| 3 | 唯一的多角色审校循环 `teamCheck.ts` 锁死 `author -> review -> lead` 3 层、只读工具且最多 1 轮修正 | `src/host/agent/teamCheck.ts:140-193` |
| 4 | 内部规划状态分裂为 **3 套互不打通的系统**：Markdown `PlanningService`（`task_plan.md`）、SQLite `TaskStore`、内存单例 `TaskListManager`；同时 `ExecutionMonitor` 与 `FeasibilityChecker` 为零调用死代码 | `src/host/planning/planningService.ts`、`src/host/services/planning/taskStore.ts`、`src/host/agent/taskList/index.ts`、`src/host/planning/executionMonitor.ts` |
| 5 | 外部 CLI 引擎（`codex_cli` / `claude_code` / `kimi_code` 等）在能力矩阵中被标为不支持图片输入、PDF、`stop_abort` 与 `stream_idle_timeout`，作为子代理运行时仅返回扁平文本（`toolsUsed: []`, `iterations: 1`） | `src/host/model/providerRuntimeCapabilities.ts:131-153`、`src/host/agent/externalEngineSubagentExecutor.ts:26-101` |
| 6 | 后台子代理（`BackgroundSubagentDurableLedger`）重启后全部判 `interrupted-by-restart`（`recoverable: false`），无法断点续跑 | `src/host/agent/spawnGuardModel.ts:216-223` |

## 方案对比

- **方案 A（推荐）：以“共享实时产物黑板 + 受控 Peer 问答 + SQLite `TaskStore` 单一真源 + 外部引擎护栏补齐”渐进升级，全链路守住 ADR-067 防洗白边界**
  - **共享产物黑板（Artifact Blackboard）**：按 `teamRunId` / `sessionId` 提供结构化键值+产物引用表（`publish_finding` / `read_board`），取代英文子串抓取，支持中文、版本序号、路径指针与 worktree 产物声明，并行子代理可实时读写只读事实。
  - **受控 P2P 通道**：在明确声明 `peerCollab: true` 的团队运行中，向子代理开放只读/协商型 `agent_message(to, kind: 'query' | 'finding' | 'handoff')`，严格绑定 ADR-067 provenance envelope——任何 peer 起源的写/执行意图仍强制走人工审批卡与否认指纹阻断，绝不扩权。
  - **规划单一真源**：以 SQLite `TaskStore` 为唯一权威真源；`task_plan.md` 降级为按需导出的可读投影，内存 `TaskListManager` 改为订阅 `TaskStore` 的薄视图层；清理零调用的 `ExecutionMonitor` / `FeasibilityChecker` 或仅保留实际接线的偏离检测逻辑。
  - **外部 CLI 引擎升级**：统一补齐 `AbortSignal` 真实子进程终止（进程组 SIGTERM → SIGKILL）、流空闲超时看门狗、以及通过本地临时文件路径传递图片上下文。
- **方案 B：彻底放开子代理全权限 P2P 与自由抢单**
  - 不采纳：无 provenance 与写入锁约束会导致多代理互相覆写文件与权限洗白风险。

## Decision needed

### 1. [黑板与 P2P 开放范围] 默认开启还是仅限显式团队运行？
- 选项 A（推荐）：**共享产物黑板对所有 `ParallelAgentCoordinator` / 组队运行默认开启**（纯数据共享、零扩权）；**受控 Peer 消息仅在显式组队/Team Recipe（`peerCollab: true`）中启用**，普通单次 `spawn_agent` 维持最小工具面。
- 选项 B：所有多子代理运行一律开放受控 Peer 消息。

### 2. [规划收口] 三套任务系统的去留策略
- 选项 A（推荐）：**SQLite `TaskStore` 为唯一写真源**；`TaskListManager` 退化为只读事件投影并在下个周期移除双写；`PlanningService` 仅保留 `findings.md` / `errors.md` 与钩子引擎，`task_plan.md` 改为从 `TaskStore` 单向导出。
- 选项 B：保留 `task_plan.md` 为主、反向同步回 `TaskStore`（不推荐：Markdown 解析易漂移，难以承载父子依赖与证据门）。

### 3. [死代码处置] `ExecutionMonitor` 与 `FeasibilityChecker`
- 选项 A（推荐）：清理零调用的 `ExecutionMonitor` / `FeasibilityChecker` 死模块，将真正需要的偏离/连续失败检测收敛到既有 `hooksEngine` + `DoomLoopGuard` 单一体系（降 knip 债、避免双套检测器打架）。
- 选项 B：重新接线 `ExecutionMonitor` 到主循环。

### 4. [审校循环] `teamCheck.ts` 是否放开可配置轮次？
- 选项 A（推荐）：允许 Team Recipe 配置 `maxCorrectionRounds`（默认仍为 `1`，上限 `3`），并允许写权限作者在独立 worktree 中直接修改后由只读 reviewer 复审（保留 SHA-256 revision 绑定）。
- 选项 B：保持 1 轮只读不变。

## 不变量与边界

1. **ADR-067 权限防洗白红线不松动**：所有跨代理消息必须由宿主铸造 `provenance` 信封，peer 起源触发的写/外发动作必须经过人工确认卡，永不可通过“让兄弟代理代写”绕过审批。
2. **写冲突隔离**：并行子代理写入同一工作区时必须经 worktree 隔离或既有 `SerialWriteGate` 串行化，黑板只存元数据与文件引用、不绕过写边界。
3. **外部 CLI 权限钳制不放宽**：非隔离 worktree 下外部子代理维持 `read_only` 钳制（`externalEngineSubagentExecutor.ts:103-116`）。

## 后续施工刀拆分（拍板后放行）

1. **`N-PLAN-UNIFY-S1`**：收口 `TaskStore` 为单一规划真源，消除 `TaskListManager` 双写漂移，按拍板处置 `ExecutionMonitor` / `FeasibilityChecker`。
2. **`N-SWARM-COLLAB-S1`**：落地结构化实时共享产物黑板（替换 `SharedContext` 英文子串截取）与受控 Peer 协作通道（接 ADR-067 provenance），支持可配置 `teamCheck` 轮次。
3. **`N-SWARM-EXT-ENGINE-S1`**：为外部 CLI 引擎补齐真实 `stop_abort`、`stream_idle_timeout`、本地图片附件透传与结构化摘要回传（需本机真机 CLI 实测验收）。
