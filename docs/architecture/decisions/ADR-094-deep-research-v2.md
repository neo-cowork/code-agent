# ADR-094：深度研究引擎 V2（多跳浏览 · 工具融合 · 论断级引文核验）

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=A, D4=A，全按推荐）
- 单号：N-DR-V2-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`
- 前置：Wave 0 `N-DR-BUGFIX-CANCEL-MODEL`（PR #5586，修通 `DeepResearchMode` 取消生命周期与 `modelConfig` 透传）

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：以渐进式循环为主干收口为单一研究引擎，移除未接线的 `SemanticResearchOrchestrator` 平行入口。
- **D2 = A（按推荐）**：分两档预算——`standard`（最多 4 轮 / 24 搜索 / 36 页 / 单页 12K 字符 / 5 分钟）与 `deep`（最多 8 轮 / 50 搜索 / 80 页 / 单页 16K 字符 / 12 分钟），共享任务 Token 上限并支持中途取消与部分报告收尾。
- **D3 = A（按推荐）**：白名单只读工具族（`WebSearch`、`WebFetch`、`academic_search`、`read_pdf`、`youtube_transcript`、受限无头页面抓取、受限只读数据处理脚本）。
- **D4 = A（按推荐）**：核验失败的论断降级标注「待核实」并剔除伪造 `[srcN]`，报告末尾显式列出冲突信源与未核验项。

## 背景与现状锚点

当前仓内并存两套研究编排器，但线上只有较浅的固定流水线在跑，深度与 2026–2027 主流 Deep Research（多跳追引文、跨模态/PDF/学术源、代码统计验证、论断级核验）存在 1.5–2 代差距：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | 进阶级引擎 `SemanticResearchOrchestrator` + `ProgressiveResearchLoop` 已实现但完全未接线，`checkAndRunSemanticResearch` 全仓零调用 | `src/host/agent/orchestrator/researchRunner.ts:84`、`src/host/agent/agentOrchestrator.ts:103` |
| 2 | 线上 `DeepResearchMode` 为固定 3 阶段流水线，默认上限 `maxSteps = 5`、`maxSearchPerStep = 3`、`maxFetchPerSearch = 3`，每页正文硬截断 `3000` 字符 | `src/host/research/researchPlanner.ts:191`、`src/host/research/researchExecutor.ts:158-160` |
| 3 | Reflection 最多 2 轮，但输入被硬截断到 `allContent.substring(0, 8000)`，后半段发现对反思评估器完全不可见 | `src/host/research/researchExecutor.ts:297,714` |
| 4 | `ResearchExecutor` 硬编码仅调 `WebSearch` + `WebFetch`，不追页内引文链接，也不调用仓内已有的 `academic_search`、`read_pdf`、`youtube_transcript` 或无头浏览器渲染 | `src/host/research/researchExecutor.ts:556-605` |
| 5 | `executeProcessingStep` 是空壳 stub，直接转发给纯文本 LLM `executeAnalysisStep`，无法做确定性数值统计与数据清洗 | `src/host/research/researchExecutor.ts:684-692` |
| 6 | `reconcileCitations` 仅校验 `[srcN]` 下标是否落在 `1..sources.length` 并重排，不做论断到原文的事实蕴含校验或矛盾披露 | `src/host/research/reportGenerator.ts:134-188` |

## 方案对比

- **方案 A（推荐）：收敛为单一渐进式研究引擎（融合 `ProgressiveResearchLoop` 与 `DeepResearchMode`），删掉双轨分叉**
  - 统一由一个 `ResearchLoop` 承载「假设规划 → 多源检索（Web + 学术 + PDF + JS 渲染兜底）→ 结构化事实卡片提取 → 引文多跳跟进 → 确定性数据处理 → 论断级引文核验 → 报告合成」。
  - 优点：一套状态机、一套取消/预算/进度事件契约、一套评测夹具；消除反思截断盲区（反思消费结构化事实卡片与覆盖度缺口，不再喂裸 8000 字拼接串）。
- **方案 B：保留 `DeepResearchMode` 仅调大常量（步数/截断长度）**
  - 缺点：仍无法多跳追引文、无法融合多源工具、仍存在两套并存代码（死代码继续腐烂）。

## Decision needed

### 1. [架构] 单引擎收口还是保留双轨？
- 选项 A（推荐）：以渐进式循环为主干收口为单一引擎，移除未接线的 `SemanticResearchOrchestrator` 平行入口。
- 选项 B：仅保留 `DeepResearchMode` 并扩参，删除 `ProgressiveResearchLoop`。

### 2. [预算] 默认研究深度与成本护栏
- 选项 A（推荐）：分两档——`standard`（最多 4 轮迭代 / 24 次搜索 / 36 页正文 / 单页 12K 字符 / 墙钟 5 分钟）与 `deep`（最多 8 轮 / 50 次搜索 / 80 页正文 / 单页 16K 字符 / 墙钟 12 分钟），共享任务 Token 上限并支持中途取消与部分报告收尾。
- 选项 B：仅提供单一高预算档。

### 3. [工具融合] 允许研究引擎调用哪些已有只读工具？
- 选项 A（推荐）：白名单只读工具族：`WebSearch`、`WebFetch`、`academic_search`、`read_pdf`、`youtube_transcript`、受限无头页面抓取（JS 渲染页兜底）、受限只读数据处理脚本（经 `scriptRuntime` 沙箱，无写盘/无出网）。
- 选项 B：只扩充 `academic_search` 和 `read_pdf`，暂不接浏览器渲染与数据处理。

### 4. [核验] 论断级引文核验失败时的处置
- 选项 A（推荐）：对关键数据/结论句执行小模型或规则+原文片段核对；核验失败的论断降级标注「待核实」并剔除伪造 `[srcN]`，报告末尾显式列出冲突信源与未核验项（遵循 `PRODUCT.md` 证据优先原则）。
- 选项 B：核验失败直接打回整篇报告重写（最多 1 次）。

## 不变量与边界

1. **只读隔离**：研究管线默认不获得工作区写权限或外发权限，仅输出报告文本/约定路径产物。
2. **模型与取消一等化**：所有阶段（规划、检索提取、反思、核验、成稿）必须遵守调用方 `modelConfig` 与 `AbortSignal`，取消后 1 秒内停止派发新搜索/推理。
3. **诚实退化**：无信源或核验器不可用时明确标示，不得伪造 `[srcN]` 或冒充已核验。

## 后续施工刀拆分（拍板后放行）

1. **`N-DR-V2-S1`**：收口单一渐进式研究引擎，移除 3000/8000 字符硬截断，接入 `academic_search` / `read_pdf` / 页内引文追跳与结构化事实提取。
2. **`N-DR-V2-S2`**：接入沙箱化数据处理步骤与论断级引文核验/冲突信源披露，补齐离线回归夹具与反向变异测试。
