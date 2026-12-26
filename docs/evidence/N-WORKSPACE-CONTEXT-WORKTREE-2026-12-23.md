# 协作空间上下文管理、独立工作副本与记忆治理（P0 + P1 + P2）

## 改动范围

1. **P0 · 移除一级「本任务不用记忆」按钮 + 空间记忆策略 + 上下文溯源条 + 多源规则发现**
   - 移除 `InputAddMenu.tsx` 底部常驻 `input-add-memory-chip`，保留 `+` 菜单内单次会话跳过记忆选项。
   - 新增协作空间级 `memory_policy`（`default` / `space_only` / `isolated`），贯通 DB 迁移、Repository（支持显式 `updatedAt`）、Service、IPC、空间设置弹窗与运行时读写门禁，并补齐 `agentLoop.ts` 持久化角色读写遗漏检查。
   - 新增顶部可折叠 `ContextProvenanceBar.tsx`，向普通用户开放单条记忆屏蔽（复用 `suppressedMemoryEntryIds`）。
   - 扩展 `agentsDiscovery.ts` 与 `agentsHooks.ts`，支持多源 `WorkspaceScope` 信任目录聚合扫描 `AGENTS.md` / `CLAUDE.md`。

2. **P1 + P2.1 · 仓库与普通文件夹 Worktree 物理隔离 + 变更审阅合入 + 终端目录重绑**
   - 新增 `session_worktrees` 表、`sessions.execution_mode` 列、`WorktreeRepository`、`WorkspaceWorktreeService` 与对称 IPC 域 `domain:worktree`。
   - 支持纯 Git 仓库会话独立副本执行（含最大 2 层父子血缘与受信任 `.neo/worktree-setup.sh` 钩子）、普通文件夹空间挂载多仓隔离副本（Orca 模式）、结构化 Diff 审阅、安全合回分支/应用至原目录（冲突自动回滚并标记 `conflict`）、放弃清理及终端目录重绑。
   - 新增非程序员文案 `src/renderer/i18n/worktree.ts`、`worktreeStore.ts`、`ProjectWorktreesSection.tsx`、`WorktreeReviewModal.tsx` 及 `ProjectComposer.tsx` 执行模式切换。

3. **P2.2 · 并行可写团队成员自动隔离 + 结构化消息 + 已完成成员原地续跑**
   - 并行团队可写成员自动隔离至独立 git worktree 并幂等登记至 `WorkspaceWorktreeService`（只读成员保持共享目录零开销），支持从 `SessionAgentsPanel` 直接打开 `WorktreeReviewModal` 审阅与合入。
   - 扩展 `AgentMessageType` 支持 `question` / `merge_ready` / `handoff`，保留 `InputSanitizer` 与不可信边界封装。
   - 支持已完成（`done`）成员原地唤醒续跑，复用上下文与保留工作副本并保持只读工具限制。

## 实测结果

- 集成定向回归（21 文件）：`511 passed, 0 failed, 0 skipped`；跨模块串联补充后 3 文件复测 `143 passed, 0 failed, 0 skipped`。
- 静态与契约门禁全绿：`npm run typecheck`、`node scripts/check-copy.mjs`、`node scripts/renderer-cjk-literal-ratchet.mjs`、`node scripts/host-chinese-error-ratchet.mjs`、`node scripts/ci/host-user-copy-cjk-ratchet.mjs`、`node scripts/ci/user-visible-leak.mjs`、`npm run lint:knip-dependency-gate`。
- 本机未执行完整桌面打包与 E2E，全量验证以 PR CI 为准。

## 反向变异

临时注释 `src/host/memory/memoryEntryScoring.ts` 中 `scopeMatches` 的 `allowedScopes` 过滤行，运行 `npx vitest run tests/unit/memory/spaceMemoryPolicy.test.ts`：
- 1 failed | 4 passed (5)
- `FAIL tests/unit/memory/spaceMemoryPolicy.test.ts > scopeMatches with allowedScopes (space_only) > blocks global entries when allowedScopes excludes global while permitting matching project/session entries`
- `AssertionError: expected true to be false // Object.is equality`

恢复代码后重跑同一测试文件：`5 passed, 0 failed, 0 skipped`。

证据档位：hermetic-unit + real-git-integration + fault-injection + static-contract
