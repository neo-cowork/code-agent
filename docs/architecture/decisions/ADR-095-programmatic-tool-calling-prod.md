# ADR-095：程序化工具调用（PTC / `run_code` 与 `workflow`）生产启用合同

- 状态：**已接受**（2027-01-02 拍板：D1=B 覆盖推荐 [首发包含只读本地+只读联网 WebSearch/WebFetch], D2=A, D3=A, D4=A）
- 单号：N-PTC-PROD-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`

## 决策记录（2027-01-02 拍板）

- **D1 = B（覆盖推荐）**：`run_code` 生产首发白名单即包含只读本地工具（`Glob`、`Read`、`Grep`、`list_directory`、`read_document`）+ 只读联网工具（`WebSearch`、`WebFetch`）。
- **D2 = A（按推荐）**：仅在 macOS / Linux 且 OS 沙箱探针可用时自动注册为可搜索/按任务提示加载工具；Windows 或沙箱不可用时自动隐藏并退回普通工具。
- **D3 = A（按推荐）**：脚本内每一次 `tools.<name>()` 强制经宿主 `ToolExecutor` 与既有 `readOnlyRoots` / `deniedReadRoots` 校验（零绕过），维持 `interactiveScript.ts` 60s / 64 calls / 32 KiB 输出上限。
- **D4 = A（按推荐）**：同步放开 `workflow` 的 `tools.*` 通道对已批准 workflow run 默认开启，并更新 schema 引导文案。

## 背景与现状锚点

Agent Neo 在 `src/host/agent/scriptRuntime/` 已经建设了两套高安全隔离的 JS 执行底座（Node `--permission` + OS 沙箱 + AST 确定性校验 + SQLite 可续跑调用日志 + 内存/CPU/并发硬上限），但生产采用率接近 0%：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | 同步 PTC 工具 `run_code` 被 `isolatedProgramTest()` 写死仅在 `NODE_ENV === 'test' && VITEST === 'true' && CODE_AGENT_PTC_ENABLED === 'test'` 下可见 | `src/host/tools/programmaticDeclaration.ts:21-24`、`src/host/agent/runtime/contextAssembly/programmaticToolPlan.ts:29-31` |
| 2 | `run_code` 目前仅给 2 个只读工具（`Glob`、`Read`）写了分页适配器 | `src/host/tools/programmaticDeclaration.ts:8-11,33-49` |
| 3 | 异步 `workflow` 的 `tools.<name>()` 通道默认关闭（须显式 `CODE_AGENT_PTC_ENABLED=1`），否则子进程拿到的 `tools` 是空冻结对象 | `src/host/tools/modules/multiagent/workflow.schema.ts:90-92`、`src/host/tools/modules/multiagent/workflow.ts:90-91` |
| 4 | `workflow.schema.ts` 提示词明确劝阻模型不要在普通多步任务里使用它（仅在用户点名 workflow 时才用） | `src/host/tools/modules/multiagent/workflow.schema.ts:11` |
| 5 | `processKernel.ts` 依赖 macOS Seatbelt 或 Linux `bwrap`，Windows 平台直接抛出不支持错误 | `src/host/agent/scriptRuntime/processKernel.ts:87-105` |

结果是大量多文件扫描、批量抽取、跨文档聚合任务仍退化为十几次传统串行 JSON Tool Calling，浪费轮次、墙钟与 Token，同时频繁撞到前台 brain 8/30 轮硬上限。

## 方案对比

- **方案 A（推荐）：分两阶段生产启用——先开放只读同步 `run_code` 为默认可用能力，再逐步放开 `workflow` PTC**
  - Phase 1：解除 `run_code` 仅测试态门控，在 macOS / Linux 上默认面向「批量只读探索/聚合」开放白名单工具（`Glob`、`Read`、`Grep`、`list_directory`、`read_document`、`web_search`、`web_fetch`），不涉及写盘或外发，审批摩擦为零，单次调用即可完成 10–50 次读/过滤/聚合。
  - Phase 2：按配置默认开启 `workflow` 的 `tools.*` 通道并更新提示词，允许复杂批量编排自动选用，并沿用既有 `ToolExecutor` 审批与写隔离边界。
- **方案 B：一步把所有写工具放进 `run_code`**
  - 不采纳：脚本内写操作与交互审批暂停/续跑语义复杂，初期放大安全与恢复面。

## Decision needed

### 1. [工具面] `run_code` 生产首发白名单范围
- 选项 A（推荐）：仅只读本地工具（`Glob`、`Read`、`Grep`、`list_directory`、`read_document`），全部免审批且无外部副作用；联网检索工具作为第二批。
- 选项 B：首发即包含只读本地 + 只读联网（`WebSearch`、`WebFetch`）。

### 2. [触发策略] `run_code` 是否默认进入核心/预加载工具面
- 选项 A（推荐）：仅在 macOS / Linux 且 OS 沙箱探针可用时自动注册为可搜索/按任务提示加载工具；Windows 或沙箱不可用时自动隐藏并退回普通工具（诚实降级，不报错）。
- 选项 B：先通过设置页实验开关 opt-in，收集 2 周真实遥测后再默认开启。

### 3. [权限与预算] 脚本内工具调用的权限与计量口径
- 选项 A（推荐）：脚本内每一次 `tools.<name>()` 仍强制经宿主 `ToolExecutor` 与既有 `readOnlyRoots` / `deniedReadRoots` 校验（零绕过），`run_code` 继承当前 run 的 token/时间/单轮调用上限（维持 `interactiveScript.ts` 60s / 64 calls / 32 KiB 输出上限）。
- 选项 B：放宽 `run_code` 单次输出上限到 64 KiB。

### 4. [异步 `workflow`] 是否放开 `CODE_AGENT_PTC_ENABLED` 默认值
- 选项 A（推荐）：先落地 `run_code` 拿高频收益，同时将 `workflow` 的 `tools.*` 通道对已批准的 workflow run 默认开启，并将 schema 中的“禁止普通多步任务使用”改为“适合批量扇出/可续跑多代理流水线”。
- 选项 B：`workflow` 保持现状，只推进同步 `run_code`。

## 不变量与边界

1. **沙箱不可用绝不裸跑**：Node `--permission` + OS 沙箱（Seatbelt / bwrap）任一不可用时，`run_code` / `workflow` 必须 fail-closed 隐藏或拒绝执行，绝不回落到无隔离 `eval` / `child_process`。
2. **工具权限唯一裁决点不变**：脚本内所有 RPC 工具调用必须经过 `ToolExecutor`（`AGENTS.md` §5.7 / `ARCHITECTURE.md` §14）。
3. **可观测性**：遥测记录 `ptc_invocations`、`ptc_inner_calls` 与 `ptc_fallback_reason`，供后续对比传统串行工具调用的轮次与成本收益。

## 后续施工刀拆分（拍板后放行）

1. **`N-PTC-PROD-S1`**：解除 `isolatedProgramTest()` 限制，补齐只读工具分页适配器（`Grep`、`list_directory`、`read_document`），接入沙箱可用性探针（Windows 自动隐藏）与遥测。
2. **`N-PTC-PROD-S2`**：按拍板口径放开 `workflow` PTC 默认通道、更新 schema 引导文案，补齐跨平台降级与权限边界单测。
