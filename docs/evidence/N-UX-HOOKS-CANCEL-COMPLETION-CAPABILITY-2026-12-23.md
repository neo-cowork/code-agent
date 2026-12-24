# Agent Neo 后台任务、自动规则、取消态与角色能力门禁综合优化

## 问题背景

来自实机 dogfood 反馈的四类联动问题：

1. **自动规则（Hooks）噪音与跨 run 混排**：全部通过的 hook 也在对话里平铺 5~6 行技术阶段词；非阻塞超时标为红色 `1 个出错` 且缺少设置页直达入口；前台交接 `Stop` 与后台任务启动 `UserPromptSubmit` 混入同一张卡片。
2. **假「任务已完成」Snackbar 闪现消失 +「正在整理回复…」残影**：后台委派任务仍在运行时，前台交接结束或内部子代理结束触发顶层完成通知，且 `TaskNotice` 在首帧渲染后才被 `useEffect` 清掉；同时 `delegate_task` 交接后 `turnBusySignal` 回退成 `text-caret` 残留「正在整理回复…」。
3. **取消态报错红 + 8 处重复「已取消」+ 按钮漂移 + 字号断层**：右栏取消态使用红点红字及「你停止了这次执行」；后台列表对「已取消」加删除线并复读「原因：任务已取消。」；聊天卡片下方重复输出「这个后台任务已取消。」并残留过期预告「接下来我会直接操作…」；`查看详情`/`重试` 用 `variant="ghost"` 造成左边缘缩进漂移与主次不明；`MemorySourceChip` 硬编码 `text-[10px]` 与相邻 `14px`/`12px` 断层。
4. **桌面操作任务误派内容角色「青禾」**：提示词含「完善 TextEdit 里已打开的模拟文稿…直接用电脑操作」时，路由或 `spawn_agent` 将任务派给了无 `computer_use` 权限的 `青禾`，导致空转早退。

## 核心改动

- **Hooks 体验与隔离**：`HookExecutionBanner.tsx` 正常全部通过默认静默，非阻塞超时改黄色 warning + 温和提示 + 一键跳设置页；`conversationRuntime.ts` 抑制 `auxiliaryRun`/`meta` 前台 hook 广播并补齐启动 `turnId`；`turnTimelineProjection.ts` 封口时间窗防跨 run 吞并。
- **取消态、按钮与字号**：`outcomeWords.ts`、`OverviewRunHeader.tsx`、`RunWorkbenchCards.tsx`、`taskRailPresentation.ts` 改中性灰、去删除线与同义复读并折叠同名重复取消；`DelegationReceipt.tsx`、`GuiTakeoverDisclosureRows.tsx`、`backgroundReceiptProjection.ts`、`SessionMemberBar.tsx` 隐藏终态过期预告与重复正文，重做左对齐有界主次按钮并隐藏历史废重试；`MemorySourceChip.tsx`、`ThinkingDigestBanner.tsx`、`ToolHeader.tsx`、`TraceNodeRenderer.tsx` 统一元信息行至 `text-xs leading-5`。
- **完成通知闸门与交接态**：`backgroundSettlementHold.ts`、`runTerminalConclusion.ts`、`backgroundTaskTerminal.ts`、`backgroundWakeCompletionNotice.ts` 在存在活跃后台子任务或前台仅做 `delegate_task` 交接时阻断顶层完成通知；`taskNoticeStore.ts`、`TaskNotice.tsx`、`useCronOsNotification.ts` 同步过滤当前会话及仍有活跃后台任务的会话；`turnBusySignal.ts`、`useBusySignal.ts` 识别已接受/排队/复用的 `delegate_task` 交接态以清掉「正在整理回复…」。
- **角色能力预检**：新增 `src/host/routing/roleCapabilityGate.ts`，接入 `routingService.ts`、`agentRoutingResolver.ts`、`spawnSingleAgent.ts`、`spawnAgent.ts`，在自动路由及单/并行子代理派发前拦截无桌面操作工具的角色承接显式电脑操作任务。

## 反向变异

在 `src/host/routing/roleCapabilityGate.ts` 中临时将 `checkRoleCapabilityForTask` 短路为恒返回 `{ compatible: true }`，执行 `npx vitest run tests/unit/routing/roleCapabilityGate.test.ts --reporter=verbose`，验证回归测试能准确捕获退化（原始失败输出）：

```text
 × tests/unit/routing/roleCapabilityGate.test.ts > roleCapabilityGate > detects the exact RR241 TextEdit desktop operation prompt and rejects 青禾 8ms
 × tests/unit/routing/roleCapabilityGate.test.ts > RoutingService & resolveAgentRouting capability gate > never auto-routes RR241 desktop prompt to 青禾 even when keywords match, while still routing normal writing tasks to 青禾 6ms
 × tests/unit/routing/roleCapabilityGate.test.ts > RoutingService & resolveAgentRouting capability gate > resolveAgentRouting returns null for RR241 desktop prompt and returns 青禾 for normal writing prompt 2ms
 FAIL  tests/unit/routing/roleCapabilityGate.test.ts > roleCapabilityGate > detects the exact RR241 TextEdit desktop operation prompt and rejects 青禾
AssertionError: expected true to be false // Object.is equality
```

随后 `git checkout -- src/host/routing/roleCapabilityGate.ts` 恢复实现并重跑，29/29 全部恢复通过。

## 验证记录

- 联合 30 个回归测试文件（含新增 `hookCrossRunIsolation.test.ts`、`roleCapabilityGate.test.ts`、`spawnAgent.capabilityGate.test.ts`）：30/30 文件、597/597 用例通过。
- `npm run typecheck`：0 errors。
- 变更源文件 ESLint（`--max-warnings=0`）：0 errors, 0 warnings。
- 仓库门禁：`lint:renderer-cjk-literal-ratchet`、`lint:renderer-zh-default-ratchet`、`lint:host-chinese-error-ratchet`、`lint:host-user-copy-cjk-ratchet`、`lint:shared-host-boundary`、`gate:internal-text-leak` 全部通过。
- `npm run build:renderer`：通过。
