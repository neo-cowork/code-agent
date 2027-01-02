# ADR-098：混合知识库 RAG 与跨端记忆同步

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=A, D4=A，全按推荐）
- 单号：N-HYBRID-MEMORY-RAG-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：本地 FTS5 必选 + 向量双后端可选（优先支持复用 `onnxruntime-node` 的本地多语小模型按需下载，同时支持兼容 OpenAI Embeddings 接口的远程服务；均未配置时诚实回落纯 FTS5 BM25）。
- **D2 = A（按推荐）**：会话启动保持轻注入（已 pin 元数据 + 资料库目录计数），同时向模型暴露 `library_search` 混合检索工具按需召回 Top-K 分块。
- **D3 = A（按推荐）**：设置页拆出两个独立显式 opt-in 开关（默认均关）：①「同步我的记忆、角色与技能」（不含原始文档二进制与聊天原文）；②「同步完整对话记录」。所有写入严格保留远端 `updated_at`。
- **D4 = A（按推荐）**：清理无调用的 `CaptureService.setVectorStore` 死接口；记忆写入命中 `supersedes` 且目标非手写保护卡时自动软归档旧卡（写审计日志），手写卡仍沿用 `manualMemoryGuard` 进 `candidate` 队列。

## 背景与现状锚点

Neo 曾显式替换旧 13K 行向量系统为本地 File-as-Memory（平铺 Markdown + `INDEX.md` + SQLite FTS5 trigram BM25）。该路线在“轻量透明、人类可读”上有优势，但在大资料库检索、语义召回与跨端延续性上落后当前主流产品（ChatGPT Work / Claude Cowork 统一记忆与知识库检索）约 2 个代际：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | 记忆索引 `INDEX.md` 硬截断 200 行，召回仅靠 FTS5 trigram BM25 + 分词子串打分，全仓文本记忆与文档检索**零向量/语义能力** | `src/host/lightMemory/indexLoader.ts:4,86-92`、`src/host/memory/memoryEntryRuntime.ts:605-623`、`src/host/memory/memoryEntryScoring.ts:16-103` |
| 2 | Supabase `vector_documents` / `match_vectors`（`pgvector`）与 `CaptureService.setVectorStore()` 全仓零调用（死代码） | `supabase/migrations/20240115000000_init_sync_tables.sql:268-347`、`src/host/services/knowledge/captureService.ts:33-35` |
| 3 | 资料库（Library）刻意不上 embedding，只支持单文件（≤50MB）抽纯文本写 `.extracted/<id>.md`，不支持批量目录入库；`LibraryRepository.listItems()` **连 FTS5 都没有**，只做 `tags LIKE '%...%'`；会话中只能靠用户手动 pin | `src/host/services/library/libraryIngest.ts:12,68-175`、`src/host/services/core/repositories/LibraryRepository.ts:116-142`、`src/host/agent/runtime/contextAssembly/libraryPins.ts:30-84` |
| 4 | 记忆中 `supersedes` 仅写单字符串字段、不自动归档旧卡；无实体/关系归并能力 | `src/host/lightMemory/durableFactWriter.ts:35-43` |
| 5 | `SyncService.startAutoSync()` 因“对话正文上云需明确隐私许可”被有意未接线；且即便手动同步，也只同步 `sessions/messages` 与单向拉取 `user_preferences`，**完全不同步** Light Memory、SQLite `memories`、Library、Roles、Skills | `src/host/services/sync/syncService.ts:184-192,297-545` |
| 6 | 仓内已存在 `onnxruntime-node`（按需下载的 optional 资产，用于声纹与相册人脸聚类），但未用于文本向量检索 | `package.json:256`、`src/host/services/voice/speakerEmbedding.ts:156` |

## 方案对比

- **方案 A（推荐）：保留 Markdown 为人类可读真源，叠加“可重建的本地混合索引（SQLite FTS5 + 可选轻量向量）+ 批量分块资料库 + 分层隐私跨端同步”**
  - **存储分层**：Markdown 文件与原始文档仍为真源；SQLite 承载派生分块表（`library_chunks` + `library_chunks_fts` + 轻量向量列），删库可全量重建，不重走旧 13K 行重型架构老路。
  - **混合检索**：FTS5 BM25 始终兜底（零外部依赖、零首包膨胀）；当用户安装 optional 本地小模型（复用 `onnxruntime-node`）或显式配置远程 Embedding provider 时启用 RRF 混合重排（BM25 + Cosine）。
  - **资料库升级**：支持文件夹批量导入、增量变更检测（mtime + sha256）、带页码/段落锚点的分块检索工具，模型可在未手动 pin 时按需检索整个项目资料库。
  - **同步拆分**：将「轻记忆 / 角色 / 技能 / 资料库元数据同步」与「完整聊天正文同步」拆成两个独立显式 opt-in 开关，避免因聊天正文隐私顾虑卡死整个跨端记忆体验。
- **方案 B：全面迁移到云端 Supabase `pgvector` 强依赖模式**
  - 不采纳：违背本地优先定位（`PRODUCT.md` §2.4），离线不可用且把用户私密本地文档正文强行推上云。

## Decision needed

### 1. [检索底座] 向量能力采用本地 optional ONNX 还是远程 Embedding API？
- 选项 A（推荐）：**本地 FTS5 必选 + 向量双后端可选**——优先支持复用 `onnxruntime-node` 的本地多语小模型（按需下载，不进首发安装包），同时允许用户配置兼容 OpenAI Embeddings 接口的远程服务；两者都未配置时诚实回落纯 FTS5 BM25（仍比当前 `tags LIKE` 强一代）。
- 选项 B：仅接入远程 Embedding API，不引入本地文本 ONNX 模型。

### 2. [资料库召回] 自动语义召回 vs 显式工具检索
- 选项 A（推荐）：**会话启动保持轻注入（仅已 pin 元数据 + 资料库目录计数），同时向模型暴露 `library_search` 混合检索工具**，在用户提及项目资料/历史文档时按需召回 Top-K 分块（带文件+行号/页码溯源），不把大段 chunk 盲塞进首轮系统提示破坏 KV Cache。
- 选项 B：每轮用户消息都在 `contextAssembly` 自动跑混合检索并注入 Top-5 分块。

### 3. [跨端同步隐私边界] 同步开关拆分与默认态
- 选项 A（推荐）：设置页拆出两个独立开关（均默认关闭，登录向导/设置页显式告知）：①「同步我的记忆、角色与技能」（仅同步脱敏后的 Light Memory Markdown、角色 L0/L1 配置、自建技能与 Library 元数据，**不含原始文档二进制与聊天原文**）；②「同步完整对话记录」（复用既有 `sessions/messages` 链路）。所有写入严格保留远端 `updated_at`（`AGENTS.md` §5.2）。
- 选项 B：合并为一个全局同步开关。

### 4. [旧代码与冲突处置] `pgvector` 迁移、`CaptureService.setVectorStore` 与 `supersedes`
- 选项 A（推荐）：清理无调用的 `CaptureService.setVectorStore` 死接口；记忆写入命中 `supersedes` 且目标非手写保护卡时自动软归档旧卡（写审计日志），手写卡仍沿用 `manualMemoryGuard` 进 `candidate` 队列。
- 选项 B：保留 `CaptureService.setVectorStore` 改为接入新本地混合索引。

## 不变量与边界

1. **真源不漂移**：Light Memory 的 `.md` 文件仍是唯一真源，SQLite FTS/向量表只是可丢弃重建的派生索引。
2. **DB 时间戳纪律**：所有同步写入 `updated_at` 必须接受可选远端时间戳参数，禁止 `Date.now()` 覆盖（`AGENTS.md` §5.2）。
3. **敏感信息边界**：上云的派生记忆/元数据必须经过 `sensitiveDataGuard` 脱敏，绝不把凭据或原始本地文件路径泄漏到云端表。
4. **不膨胀默认安装包**：本地文本 Embedding 模型与 `onnxruntime-node` 维持按需下载，不得推高默认 Tauri 发行包体积。

## 后续施工刀拆分（拍板后放行）

1. **`N-HYBRID-RAG-S1`**：新增 `library_chunks` + `library_chunks_fts`（SQLite FTS5）与可选向量 RRF 混合检索器，暴露 `library_search` 工具，替换 `LibraryRepository` 的 `tags LIKE` 裸查并清理死代码。
2. **`N-HYBRID-RAG-S2`**：支持批量目录/多文档增量入库（PDF/DOCX/XLSX/MD/代码）与精确页码/段落溯源卡片。
3. **`N-MEMORY-SYNC-S1`**：落地拆分后的显式 opt-in `SyncService` 自动同步，补齐 Light Memory / Roles / Skills / Library 元数据双向同步与 `supersedes` 自动软归档。
