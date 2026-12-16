# ADR-093：「本次任务内允许」授权按用户指令作用域管理

> 2026-12-15 补充：审批卡不再给「本次任务内允许」。能记住的操作发 `allow_standing` 长期记住，可在设置里撤销；强制确认、删除、外发只管一次。`allow_run` 的作用域规则不变，仍由自动化收件箱使用。

- 状态：**已接受（方案 B，2026-11-28，爸拍板）**
- 单号：N-PERM-RUN-GRANT-SCOPE-WHOLE-USER-INSTRUCTION

## 背景

审批卡选项「本次任务内允许」（英文 `Allow for this task`，说明 `Similar operations won't ask again until this task finishes`）在 host 侧铸造 `run` 档工具授权（`toolGrantStore`）。此前该档位仅按 `sessionId` 建键，并在任意一次 `RunFinalizer.finalizeRun` 结束时按 `clearToolRunGrants(this.ctx.sessionId)` 整会话清空。

当用户一句话触发后台委派（`delegate_task` → `SessionCommandCenter.spawn` 派出的 `session-work-*` 后台运行）时，会出现两类与卡片承诺不符的回归：

1. 前台运行先回一句「后台仍在执行」并结束，触发整会话清空，导致同一后台运行里的下一条同类命令再次弹卡；
2. 同一句话派出两个后台运行，在第一个后台运行里点「本次任务内允许」后，若第一个后台运行或前台运行先结束，第二个后台运行仍会弹卡。

爸 2026-11-28 拍板口径（方案 B，原话）：

> 「用户又不懂运行，用户需要的是解决任务，当然是这句话派出的所有运行」

## 方案

- 方案 A（会话级，对齐 openai/codex `ApprovalStore`）：授权活到会话结束。不采纳：会跨到用户的下一句话，违背「任务结束恢复询问」。
- 方案 B（指令级，采纳）：作用域对应发起根运行的那条用户消息，同句派出的全部运行（含后台排队与并发运行）共享同一授权作用域；最后一个成员运行结束时才清空。
- 方案 C（派生时把父运行授权复制给子运行）：不采纳：子运行里后铸造的授权传不回父运行和已派出的兄弟后台运行。

## 决策与作用域规则

1. **作用域键（Scope Key）**：
   - 由真实用户消息发起的根运行：`message:<发起该根运行的用户消息 id>`。
   - 经 `SessionCommandCenter.spawn` 准入的后台运行（包括 `queued` 排队态）：沿 `parentRunId` 继承父运行的作用域；后台运行自身生成的合成委派消息（`isMeta: true`）不得覆盖已继承的作用域。
   - 无用户消息起点的运行（定时任务 cron、心跳 heartbeat、崩溃恢复 recovery、后台终态触发的隐藏前台唤醒 foreground wake）：退回 `run:<runId>`，与 `src/host/security/denialRegistry.ts` 的 `resolveGoalEntry` 使用同一把边界尺子（「同一句话里拒了 X」与「同一句话里允许了 Y」边界一致）。
2. **生命周期与释放**：
   - `SessionCommandCenter.spawn` 准入（`started` / `queued`）即登记成员，因此排队中的后台任务同样保活所属作用域。
   - 单个运行在 `RunFinalizer.finalizeRun` 结束时仅把自己从作用域中移除；仅当该作用域剩余成员数为 0 时，才清空该作用域下的 `run` 档授权。
   - 未启动就被取消（或启动前失败）的后台任务在 `SessionCommandCenter.settle` 时释放成员身份，防止空占作用域。
   - 缺失 `runId` 的运行在 `finalizeRun` 时保持既有的整会话清空并记录带独立 `reason` 的 warning（fail-closed，可追溯）。
3. **消费与兄弟卡收口**：
   - `recordHumanGrant`（`allow_run` 分支）按请求所属运行解析作用域铸权。
   - `resolvePreAskGrant` 按当前运行已绑定作用域优先匹配，不命中则按 `sourceMessageId` / `runId` 推导作用域，不跨作用域匹配。
   - `settleSiblingsCoveredByGrant` 仅对命中同一作用域（或 session / 24h 档）的兄弟挂起卡自动放行，不触碰其他用户指令的挂起卡。
4. **授权台账兼容**：
   - `src/host/permissions/grantLedger.ts` 的条目 `id` 与展示形状不变：同一 `(sessionId, tool, target)` 合并展示为一行；在设置页撤销该行时，同步从该会话的全部作用域中移除该授权。

## 边界

- **找不到活动父运行时独立计入子运行**：仅继承同会话已登记的父运行作用域。请求缺少运行身份时，本次批准不铸造 run 档授权。
- **不跨到下一句用户指令**：同会话收到新的用户消息时生成新的 `message:<新消息 id>` 作用域；即使上一句话的后台运行仍在执行，新指令也不会命中上一句话的 `run` 档授权。
- **不跨会话**：不同 `sessionId` 的作用域与授权桶完全隔离，永远互不匹配。
- **不改变其他档位与默认策略**：`session` 档、`24h` 档、外部长期授权（`standingGrants`）、应用授权、浏览器站点授权以及所有默认审批/安全档位均保持不变。
- **`allow_run` 永不写入持久化 `exec-policy` 前缀规则**：点「本次任务内允许」（以及由此自动放行的同作用域兄弟卡）跳过 `ExecPolicyStore.learnFromApproval`，避免把「任务内临时允许」静默放大成跨句、跨会话的永久放行规则；其他应答路径的 `exec-policy` 学习行为保持不变。
- **无用户消息起点的运行保持单 run 作用域**：cron、heartbeat、recovery、foreground wake 均落 `run:<runId>`，绝不继承或共享上一条用户消息的授权。
- **卡片文案不变**：现有文案「本次任务内允许 / 这轮任务里同类操作不再询问，任务结束恢复询问」与本决策完全一致。

## 设计依据

- OpenWorkBuddy v0.18.1（10-30 发布说明）：临时审批按账号与任务隔离，权限卡明确授权范围。
- openai/codex `codex-rs/core/src/tools/sandboxing.rs` `ApprovalStore`（挂于 `SessionServices`，会话级跨轮次）：作为过宽反例排除。
- 仓内先例 `src/host/security/denialRegistry.ts` `resolveGoalEntry`：`message:<sourceMessageId>` 与 `run:<runId>` 回退规则。
