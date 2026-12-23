# 专家面板与启动编排卡片交互重构

## Summary
重构任务团队（Task Team）在右侧「专家」面板与左侧对话流里的协作呈现，解决信息架构倒挂、角色命名失真、模型元信息重复刷屏、编排卡片裸露原始提示词以及日志可读性差的问题：

1. **右栏三页签分治（`SessionAgentsPanel.tsx` / `SessionTeamRecordView.tsx` / `TeamHistory.tsx` / `teamReadingStore.ts`）**：
   - 顶部常驻分段进度条、交付计数与同构模型单次汇总徽章（异构模型或待命/未记录成员仍逐行标明，加载前不猜测）。
   - 待审批启动、成员 `待你审批`、置顶 `退回修改` 与记录缺失告警常驻页签上方，不随切换隐藏。
   - 默认进入「交付与成员」页签，按已交付 / 进行中与待命 / 已取消分组，支持内联展开预览 `finalOutput` 及点入完整成员对话；新增「协作流」页签呈现阶段与交接关系；「活动日志」页签收起 2×2 筛选墙为单行搜索 + 分类芯片 + 可折叠高级筛选，同时保留原帖跳转、返回阅读位置、首次未读、滚动位置恢复与跨会话隔离。
2. **业务角色名全链路对齐（`teamProgress.ts` / `MemberConversationView.tsx` / `agentTeamDurableLaunch.ts` / `shared/contract/swarm.ts`）**：
   - 优先展示 `explicitName`（含旁观成员），底层角色类型与只读/可写权限退作副标签；`SwarmLaunchTaskPreview` 对称透传可选 `explicitName`。
3. **左侧启动历史卡与底栏摘要重构（`LaunchRequestCard.tsx` / `SessionMemberBar.tsx`）**：
   - 已处理启动卡展示紧凑角色分工与状态表，停止态与交付进度以轻量中性胶囊收进卡片头；点击已批准成员直达右侧「专家」面板并高亮定位；原始提示词收进次级折叠抽屉。
   - 任务团队折叠底栏改用人类可读交付/执行摘要并附「查看团队 / 查看交付」入口。
4. **i18n 与棘轮收敛（`teamRecord.ts` / `decisionCard.ts` / `swarmDecisionCard.ts` / `expert.ts`）**：
   - 全部用户可见文案补齐中英文并通过 `check-copy`；降低 `handWrittenPillNowrapBaseline.json`（`LaunchRequestCard.tsx` `4 -> 0`）与 `renderer-cjk-expanded-baseline.json`。

## Test plan
- 受影响单测与组件测试 12 文件 356 项全绿（0 失败、0 跳过）：
  - `tests/renderer/components/teamRecordPanel.test.tsx`（35/35，保留全部 29 项既有契约并新增 6 项三页签/业务名/同构与异构模型/真实 `SwarmTraceWriter` metadata 投影内联预览/同会话双团队历史运行切换与高亮隔离测试）
  - `tests/unit/agent/swarmTraceWriter.test.ts`（10/10）
  - `tests/renderer/components/sessionAgentsPanel.test.tsx`（126/126）
  - `tests/renderer/components/sessionMemberBar.test.tsx`（59/59）
  - `tests/renderer/components/permissionCard.buttonHierarchy.test.tsx`（27/27）
  - `tests/renderer/components/handWrittenPillNowrapRatchet.test.ts`（26/26）
  - `tests/renderer/components/decisionSlot.teamWake.test.tsx`（24/24）
  - `tests/renderer/components/traceNodeRenderer.launchRequest.test.ts`（17/17）
  - `tests/unit/agent/swarmLaunchApproval.test.ts`（13/13）
  - `tests/renderer/components/swarmMutationScope.test.tsx`（10/10）
  - `tests/renderer/components/solidFillContrast.test.ts`（6/6）
  - `tests/renderer/components/teamLaunchReveal.test.tsx`（3/3）
- 静态与类型门：`npm run typecheck`、`node scripts/check-copy.mjs`、`node scripts/check-design-system.mjs`、`npm run lint:knip-dependency-gate`、`eslint` 18 文件 0 错 0 警告。
- 真实渲染界面验证：Vite + Playwright Chromium 在 1280×820（380px 右栏）亮暗双主题下验证三页签切换、内联产物预览、左侧分工表高亮联动、零水平溢出、零胶囊折行、零控制台报错。

## 反向变异
临时禁用 `src/renderer/stores/teamReadingStore.ts` 中 `jump()` 自动切到 `'logs'` 页签的更新（`activeTabs: putBounded(activeTabs, key, 'logs')` 改为 `activeTabs`），运行 `npx vitest run tests/renderer/components/teamRecordPanel.test.tsx`，4 项跳转与跨页签用例立即变红：

```text
FAIL  tests/renderer/components/teamRecordPanel.test.tsx > keeps a multicast return outstanding until revision, return first true
FAIL  tests/renderer/components/teamRecordPanel.test.tsx > keeps a multicast return outstanding until revision, return first false
AssertionError: expected 'false' to be 'true' // Object.is equality
FAIL  tests/renderer/components/teamRecordPanel.test.tsx > opens the same member again from the panel after following its original post
AssertionError: expected 'false' to be 'true' // Object.is equality
FAIL  tests/renderer/components/teamRecordPanel.test.tsx > defaults to Deliverables & Members tab, groups cancelled members, toggles inline deliverable preview, and navigates Flow & Logs tabs
AssertionError: expected 'false' to be 'true' // Object.is equality
Test Files  1 failed (1)
     Tests  4 failed | 29 passed (33)
```

恢复改动后复跑：`33 passed (33)`。

## 测试证据
**证据档位**

- [x] static-contract
- [x] hermetic-protocol
- [x] fault-injection
- [x] real-runtime
