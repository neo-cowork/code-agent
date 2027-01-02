# ADR-097：主模型层原生多模态输入（PDF / 音频）与动态推理预算

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=A, D4=A，全按推荐）
- 单号：N-MULTIMODAL-INPUT-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：支持 `pdf_file_input` 的模型在单文件 `<= 10 MiB` 且页数 `<= 32` 页时走原生 file part；超阈值自动回落 `read_pdf` 文本提取 + 按需页面转图。
- **D2 = A（按推荐）**：用户主动上传的短音频附件（`<= 10 MiB` / 5 分钟内）对支持音频输入的模型直传原生 audio part；长会议录音继续走本地 Whisper 分段转写。
- **D3 = A（按推荐）**：默认开启「自动思考深度」（用户可在模型设置切换固定档 `low / medium / high`）；并在 turn trace 中记录每轮生效档位与原因。
- **D4 = A（按推荐）**：沿用现有附件持久化合同——原始二进制不入 SQLite 消息表，仅在发往模型的请求视图按路径读取并内联 base64，落盘消息仅保存引用路径与摘要元数据。

## 背景与现状锚点

目前主对话模型适配层对非图片多模态输入与思考深度控制明显落后于 2026–2027 旗舰模型能力：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | `MessageContent` 仅支持 `'text' | 'image' | 'thinking' | 'compaction'`，无原生 PDF / 音频 / 视频内容块 | `src/host/model/types.ts:13-25` |
| 2 | `providerRuntimeCapabilities.ts` 将 `pdf_file_input` 明确标为 `unsupported`，所有 PDF 附件只能靠 `pdftotext` 抽纯文本，丢失图表、表格版式与扫描件信息 | `src/host/model/providerRuntimeCapabilities.ts:119`、`src/host/agent/messageHandling/converter.ts` |
| 3 | 音频附件仅支持本地 Whisper 转文字，无法把原始音频喂给支持原生音频理解的模型（丢失语气、停顿、多说话人声学特征） | `src/host/tools/modules/network/localSpeechToText.ts` |
| 4 | 思考深度（`reasoning_effort` / `thinkingBudget`）为静态配置，未按任务复杂度或纠错轮次动态升降档 | `src/host/model/adapters/aiSdkVendorCompat.ts:156-284`、`src/host/model/adaptiveRouter.ts` |
| 5 | `applyAnthropicCacheBreakpoints` 仅检查 `config.provider` 是否在 `['anthropic', 'claude']` 内，遗漏了使用 `protocol: 'claude'` 的自定义/中转 provider | `src/host/model/adapters/aiSdkAdapter.ts:486,505` vs `src/host/model/adapters/aiSdkVendorCompat.ts:286-292` |

## 方案对比

- **方案 A（推荐）：按能力矩阵分流——支持原生多模态的 provider 走 AI SDK `file` part，不支持的自动沿既有工具链降级；同时加轻量化动态推理预算器**
  - PDF：在能力矩阵标明 `pdf_file_input` 支持的 provider/模型（如 Anthropic Claude、Google Gemini、OpenAI Responses 等）在页数/体积阈值内直接走原生 file part；超阈值或不支持的模型自动回落 `read_pdf` / 页面栅格化。
  - 音频：支持原生音频输入的模型（Gemini / Omni 系列）直接传 `audio` file part；不支持的模型自动回落 Whisper 转写文本。
  - 动态推理预算：在 `modelDecision.ts` / `conversationRuntime.ts` 基于已有的复杂度评分与当前步骤阶段（闲聊/只读查询 → `low`；规划/复杂合成/验证失败自修轮 → `high`）自动调节 effort，用户显式设定始终覆盖自动值。
  - 同步修补 `applyAnthropicCacheBreakpoints` 改为按 `isAnthropicAdapterConfig` 判断协议，覆盖所有自定义 Claude 协议渠道。
- **方案 B：全量统一走前置工具解析，不接模型原生多模态**
  - 不采纳：图表密集型 PDF/财报/扫描合同丢失关键视觉信息，体验落后一线竞品一整代。

## Decision needed

### 1. [原生 PDF 边界] 原生直传与工具解析的切换阈值
- 选项 A（推荐）：支持 `pdf_file_input` 的模型在单文件 `<= 10 MiB` 且页数 `<= 32` 页时走原生 file part；超过阈值自动回落 `read_pdf` 文本提取 + 按需页面转图（防止单附件撑爆上下文与账单）。
- 选项 B：仅按体积 `<= 20 MiB` 判断，不检查页数。

### 2. [原生音频范围] 首发支持哪些场景？
- 选项 A（推荐）：用户主动上传的短音频附件（`<= 10 MiB` / 5 分钟内）对支持音频输入的模型直传原生 audio part；长会议录音继续走本地 Whisper 分段转写。
- 选项 B：暂只上原生 PDF，原生音频推后到下波。

### 3. [动态推理预算] 升降档策略与默认开关
- 选项 A（推荐）：默认开启「自动思考深度」（用户可在模型设置切换固定档 `low / medium / high`）；普通短问/纯查文件用 `low`，复杂多步/规划/交付物自修轮自动升 `high`，并在 turn trace 中记录每轮生效档位与原因。
- 选项 B：仅在 `adaptive` 路由模式下开启，固定模型保持静默不升降档。

### 4. [持久化脱敏] 原始二进制不入 SQLite 消息表
- 选项 A（推荐）：沿用现有附件持久化合同——仅在发往模型的请求视图按路径读取并内联 base64，落盘消息仅保存引用路径与摘要元数据，防止 SQLite 膨胀（对齐 `ARCHITECTURE.md` §12 附件行）。

## 不变量与边界

1. **replay 安全**：切到不支持原生 PDF/音频的模型续跑同一会话时，`modelReplaySanitizer.ts` 必须自动把原生 file part 降级替换为文本摘要占位（与现有图片降级 `[Image omitted]` 同形），绝不报 400 崩会话。
2. **文件边界守卫**：读取附件内联前必须通过既有工作区/附件存储路径校验，禁止借模型输出路径越权读任意文件。
3. **不破坏缓存前缀**：自定义 Claude 协议渠道开启 cache breakpoint 时沿用既有 2-breakpoint 策略，且在 provider 返回不支持 `cache_control` 的 400 时自动降级重试并记住负缓存。

## 后续施工刀拆分（拍板后放行）

1. **`N-MULTIMODAL-S1`**：扩展 `MessageContent`、`aiSdkAdapter`、`modelCapabilityMatrix` 与 `modelReplaySanitizer`，落地原生 PDF & 短音频分流与不支持模型自动降级。
2. **`N-MULTIMODAL-S2`**：落地动态推理预算控制器（含 turn trace 留痕与用户显式档位优先），并修复自定义 Claude 协议 provider 的 cache breakpoint 判定。
