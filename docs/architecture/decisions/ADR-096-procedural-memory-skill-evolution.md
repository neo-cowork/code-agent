# ADR-096：程序性记忆与技能自进化闭环

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=A, D4=A，全按推荐）
- 单号：N-SKILL-EVOLVE-ADR（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：用复合键 `taskClass + canonicalToolSequence + deliverableKind` 替代 `buildDistillPatternKey` 的逐字哈希，命中 `>= 2` 不同会话且均成功时触发小模型 `reviewConversationForSkill()` 生成草稿。
- **D2 = A（按推荐）**：接通 `distillScheduler` 与 `dreamScheduler` 为本地低优先级后台任务（遵循静默时段，仅产出待审草稿/dry-run 建议，绝不静默覆写用户手写记忆或自动装技能），设置页提供显式开关。
- **D3 = A（按推荐）**：非演示类技能草稿晋升前强制过静态契约校验，并在 `.history/` 保留最近 5 个版本（含 SHA-256 与变更来源）支持 diff/回滚。
- **D4 = A（按推荐）**：明确归档或清理零调用的云端 `evolutionPersistence.ts` / `evolution_*` 死路径，保持本地优先演进单一真源。

## 背景与现状锚点

Neo 已有失败日志（`failureJournal.ts`）、对话评审草稿队列（`conversationReview.ts` / `skillDraftQueue.ts`）、上线后投票软退场（`skillEvidenceLifecycle.ts`）以及 6 阶段工作流蒸馏器（`distillService.ts`），但在真实使用中“越用越聪明”的闭环几乎处于断路状态：

| # | 现状事实 | 源码出处 |
|---|---|---|
| 1 | `buildDistillPatternKey()` 将最近几条用户原始消息转小写拼接（仅把数字换 `#`）当去重键，要求跨 `>= 2` 会话命中同一键才触发 `reviewConversationForSkill()`、跨 `>= 3` 会话才允许晋升——真实用户极少跨会话打出逐字一致的句子 | `src/host/services/skills/learningPipeline.ts:41-48,166-175`、`src/host/services/skills/skillDraftQueue.ts:654-701` |
| 2 | 6 阶段确定性蒸馏器 `distillScheduler.ts` 与 7 天对话整理 `dreamScheduler.ts` 均被有意未接线，仅支持手动斜杠命令 | `src/host/services/skills/distillScheduler.ts:4-14`、`src/host/services/memory/dreamScheduler.ts:4-16` |
| 3 | 除录制演示（`origin === 'demonstration'`）有 `trial.json` 试跑回执外，其余自动生成的技能草稿没有任何执行/契约验证，且 `roleSkillHistory.ts` 仅保留 1 份历史备份 | `src/host/services/skills/skillDraftQueue.ts:521-548`、`src/host/services/roleAssets/roleSkillHistory.ts:63-94` |
| 4 | 云端自进化持久化服务 `evolutionPersistence.ts` 与 Supabase `evolution_*` 表全仓零调用 | `src/host/services/infra/evolutionPersistence.ts`、`supabase/migrations/20260118000000_evolution_tables.sql` |

## 方案对比

- **方案 A（推荐）：基于「任务类 + 工具序列签名 + 轻量语义聚类」触发技能草稿，补齐前置验证与多版本回滚，保持人工确认晋升**
  - 用结构化特征键 `(taskClass, normalizedToolSignature, deliverableKind)` 叠加现有 `capabilityGapDetector` 聚类结果替代逐字消息哈希；
  - 技能草稿晋升前新增确定性静态契约校验 + 可选轻量只读/夹具试跑；
  - 接通本地定时 `distill`（默认干跑/仅生成草稿，绝不静默安装），多版本历史保留最近 5 版支持一键回滚。
- **方案 B：全自动无人工确认静默安装技能**
  - 不采纳：违背安全与用户知情边界，一旦提炼出过拟合或错误规则会污染后续所有会话。

## Decision needed

### 1. [触发机制] 用什么替代 `buildDistillPatternKey` 的逐字哈希？
- 选项 A（推荐）：复合键 `taskClass + canonicalToolSequence + deliverableKind`（零额外 LLM 成本即可稳定跨会话聚合同类任务），命中 `>= 2` 不同会话且均成功时触发小模型 `reviewConversationForSkill()` 生成草稿。
- 选项 B：引入小模型对每轮会话先生成规范化意图标签再聚类（召回更宽，但每轮增加 1 次小模型调用）。

### 2. [自动化排程] `distillScheduler` 与 `dreamScheduler` 是否重新接线？
- 选项 A（推荐）：接通为本地低优先级后台任务（遵循静默时段、仅产出待审草稿/dry-run 建议，**绝不静默覆写用户手写记忆或自动装技能**），设置页提供显式开关（默认开启草稿生成 / 记忆整理保持 `DRY_RUN_DEFAULT` 待确认）。
- 选项 B：继续仅保留手动 `/distill` 与 `/dream`，只修在线 `learningPipeline` 触发键。

### 3. [验证与版本] 非演示类技能草稿的晋升门槛与历史深度
- 选项 A（推荐）：晋升前强制过静态契约校验（必需工具存在、`[IF ...]` 适用边界明确、安全扫描通过、不引用具体绝对路径/个人敏感词），并在 `.history/` 保留最近 5 个版本（含 SHA-256 与变更来源）支持 diff/回滚。
- 选项 B：增加沙箱回放试跑作为硬门槛（实现更重，可留作二期）。

### 4. [死代码处置] `evolutionPersistence.ts` 去留
- 选项 A（推荐）：明确归档或清理零调用的云端 `evolution_*` 死路径，保持本地优先演进单一真源（减少维护噪音与 knip 债）。
- 选项 B：保留以备未来多端策略同步。

## 不变量与边界

1. **绝不暗中扩权**：自动生成的技能草稿不得借 `allowed-tools` 扩大写/外发权限，安全扫描 `scanSkillContent` 保持 fail-closed。
2. **人工确认门不撤**：任何自动提炼的技能必须进 `skill-drafts/` 经用户确认才生效；已上线技能继续受 `skillEvidenceLifecycle` 负面投票自动软退场约束。
3. **无敏感信息入草稿**：草稿必须过 `sensitiveDataGuard`，禁止携带绝对家目录路径、邮箱、Token 或具体个人名。

## 后续施工刀拆分（拍板后放行）

1. **`N-SKILL-EVOLVE-S1`**：替换 `buildDistillPatternKey` 为结构化任务/工具签名聚类；按拍板口径接通 `distillScheduler` / `dreamScheduler`（草稿/只读建议模式）并补齐跨措辞召回单测。
2. **`N-SKILL-EVOLVE-S2`**：补齐技能草稿静态契约检验与 5 版本历史回滚（`roleSkillHistory.ts` / `skillDraftQueue.ts`），清理或归档死代码。
