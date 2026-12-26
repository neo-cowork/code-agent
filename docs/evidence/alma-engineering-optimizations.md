# Alma 工程优化集成（Streams A / B / C / D）

## Summary

在最新 `origin/main`（`bc46386535`，已领先原 `fd2aa8016d`）上按序集成 4 条独立验证过的工程优化分支，共 6 个提交：

1. **Stream A · ThreadStateLedger 与会话快照护栏（`9117ef8ef6`，源自 `2fe68a755c`）**
   - 新增 `src/renderer/stores/threadStateLedger.ts` 及 `SendKey` 身份追踪、`VanishGuard`、reset 广播护栏。
   - 接入 `closeFinishedRunState.ts`、`foreignTurnLiveStateGuard.ts`、`sessionSnapshotMerge.ts`、`sessionStore.ts`、`sessionStoreBroadcasts.ts`、`terminalRunGuardStore.ts`。
   - 新增 `tests/renderer/stores/threadStateLedger.test.ts`、`tests/renderer/stores/threadStateLedger.fence.test.ts`。

2. **Stream B · ActiveToolSet 与 `TOOL_COMPANIONS` 不变量引擎（`9bb1727c79`，源自 `91dc34765b`）**
   - 新增 `src/host/tools/activeToolSet.ts`（伴随工具传递闭包、策略保真、UTF-16 字典序稳定输出）。
   - 接入 `src/host/tools/dispatch/toolDefinitions.ts` 与 `src/host/agent/runtime/contextAssembly/inference.ts`。
   - 新增 `tests/unit/tools/activeToolSet.test.ts`（自 `tests/host/tools/` 移入既有 CI 分片目录）。

3. **Stream C · Hook AsyncLocalStorage 隔离与安全门不变量（`7331ad20de` / `bbd6d05a36`，源自 `c3d8951042` / `e37f6d5407`）**
   - 新增 `src/host/hooks/hookIsolation.ts`，接入 `builtinHookExecutor.ts`、`hookExecutionEngine.ts`、`hookManager.ts`、`index.ts`。
   - 新增 `tests/unit/hooks/hookIsolation.test.ts`（含显式类型化 hoisted mocks，自 `tests/host/hooks/` 移入既有 CI 分片目录）。

4. **Stream D · 上下文压缩生命周期 / 缺口审计 / 轻记忆水位 / 回复噪声护栏（`55d3dfa554` / `f98709ee72`，源自 `6b08445b5b` / `9a566ea686`）**
   - 新增 `src/host/context/compactionLifecycle.ts`、`src/host/context/compactionGapAudit.ts`、`src/host/lightMemory/extractionGuard.ts`（`replyNoiseGuard.ts` 待后续接入真实回复消费者再单独立项，已自本 PR 移除）。
   - 接入 `compactModel.ts`、`compactionService.ts`、`consolidation.ts`，并保留单次关闭 tracker、收紧真实 POSIX/Node errno 正则、早期跳过显式标记 `outcome: 'skipped'`。
   - 新增 `tests/unit/context/compactionLifecycleAndGapAudit.test.ts`、`tests/unit/lightMemory/consolidationGuard.test.ts`（自 `tests/host/` 移入既有 CI 分片目录）。

### 冲突与漂移处理（相对 `origin/main` `bc46386535`）

- `src/host/tools/dispatch/toolDefinitions.ts`：保留 `origin/main`（`007577ab7f`）在 MCP 定义中排除 `SCRIPT_RUNTIME.PROGRAMMATIC_PARENT` 的安全约束，同时接入 `resolveActiveToolSet` 与 `projectActiveToolDefinitions`（在 `deferredCatalog` 收集和最终 `mcpDefinitions` 过滤两侧均排除同名 MCP 工具）。
- `src/host/context/compactModel.ts`：保留 `origin/main` 的 `outputLimit`（`resolveModelMaxOutputTokens` / `RETRY_MAX_TOKENS`）计算，并保留 Stream D 的 `signal?.aborted` 前置中断检查与 `signal` 透传。
- `src/host/context/compactionService.ts`：保留 `origin/main` 的 `outputLimit` 透传与 `!retriedOutput` 条件，并保留 Stream D 的 `signal` 透传与修复重试前的 `signal?.aborted` 检查。
- `foreignTurnLiveStateGuard.ts`、`sessionStore.ts`、`builtinHookExecutor.ts`、`hookExecutionEngine.ts`、`hookManager.ts` 均干净自动合并。
- `src/renderer/stores/sessionStore.ts`：合并后触发 ESLint `max-lines`（`1004/1000`）；收紧 `switchSession` 内 `hydrateSessionSnapshotMessages` 调用的冗余中间变量，降至 `996/1000`，`eslint` 0 error / 0 warning。
- **PR #5360 审查与 CI 返修（2 CI + 5 Important）**：
  1. 将 4 个新增 `tests/host/**` 测试移入 CI 全覆盖目录 `tests/unit/**`，修复 `tests/scripts/swarmCiTestSelection.test.ts`。
  2. `src/renderer/stores/threadStateLedger.ts`：`reconcileHydrationSnapshot` 改为在 `mergeOutbox` 之前执行 `applyVanishGuard`，避免复活已被 DB 接收的本地失败发送错误卡，修复 `useAgentIPC.failedOutbox.test.tsx`。
  3. `src/host/tools/dispatch/toolDefinitions.ts` + `src/host/tools/modules/search/toolSearch.ts` + `src/host/services/toolSearch/toolSearchService.ts`：抽取 `resolveDeferredActiveToolSet` 并在 `readDeferredToolInjectionSchemas` 支持 `{ expandCompanions: true }`（严格计算 `afterActive \ beforeActive` 差集，且 `beforeLoaded` 仅取已通过预算校验的 `getCommittedDeferredTools()`，防止双向伴随工具并发加载互相遮蔽预算）；无论关键词自动注入还是显式 `select:<tool>` 均按完整新增闭包计量预算。当显式选择单项工具自身未超上限而自动展开伴随工具导致超限时，登记 `suppressCompanionExpansion`（并在 `unloadDeferredTool` / `releaseSession` / `resetLoadedTools` 中清理）使实际下发与预算校验严格一致；`singleInjectionCeiling.test.ts` 与并发双向伴随测试全绿。
  4. `src/renderer/stores/threadStateLedger.ts`、`sessionStoreBroadcasts.ts`、`foreignTurnLiveStateGuard.ts`、`closeFinishedRunState.ts`、`terminalRunGuardStore.ts`：移除生产写入端不存在的 `optimistic-` / `fromNewChatPreview` 与 `reason: 'reset'` 死分支，对齐真实生产事件与消息身份。
  5. `src/host/lightMemory/consolidation.ts`：新增 `safeConsolidationErrorCode` 仅向审计 JSONL 写入稳定错误码/类别（不落原始 HTTP 响应体）；仅在最终审计追加成功后才计算 `markedConsolidated`，并补齐 pending/final 审计追加失败时的 `outcome: 'failed'`、`skipReason`、`applied: false`、`markedConsolidated: false`。
- **生产可达性收口（Knip strict production profile）**：
  - 移除暂未接入生产消费方的 `src/shared/utils/replyNoiseGuard.ts` 与 `tests/shared/replyNoiseGuard.test.ts`。
  - `src/host/hooks/hookIsolation.ts` 的 `runWithHookIsolation` 接入 `src/host/testing/judge/postLaunchJudge.ts`（`mode: 'isolated', reason: 'post_launch_judge'`），并清理仅测试使用的内部导出。
  - `src/host/context/compactionLifecycle.ts` 删除未使用的 `compactionLifecycleTracker`，在 `compactionService.ts` 接入 `classifyCompactionOutcome` 与 `shouldTripCompactionFailureBreaker`。
  - `src/host/lightMemory/extractionGuard.ts` 的 `evaluateExtractionWatermark` 接入 `consolidation.ts`。
  - `src/renderer/stores/sessionStore.ts` 显式透传 `mergeSnapshotWithLiveTail` 进 `hydrateSessionSnapshotMessages`，清理 `threadStateLedger.ts` 与 `activeToolSet.ts` 仅测试使用的导出并改由生产公开接口覆盖测试。

## Test plan

严格串行执行（`GOMAXPROCS=2`、`--maxWorkers=2`）：

- **新增测试套件（7 文件，80/80 通过，7.40s）**：
  - `npx vitest run --maxWorkers=2 tests/renderer/stores/threadStateLedger.test.ts tests/renderer/stores/threadStateLedger.fence.test.ts tests/unit/tools/activeToolSet.test.ts tests/unit/hooks/hookIsolation.test.ts tests/unit/context/compactionLifecycleAndGapAudit.test.ts tests/unit/lightMemory/consolidationGuard.test.ts`
- **既有受影响套件（30 文件，417/417 通过，13.28s）**：
  - `tests/renderer/stores/sessionSnapshotMerge*.test.ts`、`tests/unit/hooks`、`tests/unit/context/compactionService*.test.ts`、`tests/unit/lightMemory/consolidation.test.ts`、`tests/unit/protocol/toolDefinitions.test.ts`、`tests/unit/tools/toolDefinitions.deferredSummary.test.ts`、`tests/unit/plugins/pluginRegistry.toolSearchIntegration.test.ts`、`tests/unit/services/toolSearchService.test.ts`、`tests/unit/services/toolSearchExplore.test.ts`、`tests/unit/tools/modules/search/toolSearch.test.ts`
- **静态与契约门禁**：
  - `GOMAXPROCS=2 npm run check:tool-output-schemas`：PASS（`169 schema declarations`, `168 unique tool names`, `159 files`, `0 missing`）
  - `GOMAXPROCS=2 npm run check:context-overhead`：PASS（`systemPrompt=5719/5731`, `deferredBlock=808/808`, `toolDefs=5687/5712`, 15 项专家模式均未超基线）
  - `GOMAXPROCS=2 npm run typecheck`：exit 0
  - `GOMAXPROCS=2 node scripts/tsc-tests-ratchet.mjs`：PASS（`current=0 baseline=0 delta=0`）
  - `GOMAXPROCS=2 npm run gates:fast -- --regressions <regressions-json>`：随本提交后补跑并由 verifier-host 复核回执。

## 反向变异

临时注释 `src/host/tools/activeToolSet.ts` 第 204 行 `activeSet.add(companion);`（破坏伴随工具传递闭包），执行 `npx vitest run --maxWorkers=2 tests/host/tools/activeToolSet.test.ts`，9 项用例立即变红（含循环保护、允许/拒绝清单、确定性排序与 `getLoadedDeferredToolDefinitions` 集成）：

```text
 ❯ tests/host/tools/activeToolSet.test.ts (15 tests | 9 failed) 5361ms
 FAIL  tests/host/tools/activeToolSet.test.ts > resolveActiveToolSet > keeps alwaysActive tools in the active set and expands their companions
AssertionError: expected [ 'ToolSearch', 'enter_plan_mode' ] to deeply equal [ 'ToolSearch', …(2) ]
 FAIL  tests/host/tools/activeToolSet.test.ts > resolveActiveToolSet > supports expandActiveToolCompanions and projectActiveToolDefinitions helpers
AssertionError: expected [ 'Read', 'terminal_write' ] to deeply equal [ 'Read', 'terminal_read', …(2) ]
 FAIL  tests/host/tools/activeToolSet.test.ts > getLoadedDeferredToolDefinitions companion integration > auto-expands required companions for loaded deferred tools in deterministic wire order
AssertionError: expected [ 'Task', 'terminal_write' ] to deeply equal [ 'Task', 'task_output', …(3) ]
 FAIL  tests/host/tools/activeToolSet.test.ts > getLoadedDeferredToolDefinitions companion integration > keeps core tools out of deferred definitions and avoids duplicate emission
AssertionError: expected [ 'tmeetRecordList' ] to deeply equal [ Array(2) ]
 Test Files  1 failed (1)
      Tests  9 failed | 6 passed (15)
```

恢复第 204 行后重跑同一命令：`Test Files 1 passed (1)`, `Tests 15 passed (15)`（944ms）。

## 测试证据

**证据档位**

- [x] static-contract
- [x] hermetic-protocol
- [x] fault-injection
