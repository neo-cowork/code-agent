// ============================================================================
// LSP / SkillWatcher workspace services（从 agentOrchestrator.ts 逐字搬出，
// N-MAXLINES-MINEFIELD-2-FU1-S2）。async、非阻塞，调用方自行串链排空。
// ============================================================================

import { createLogger } from '../../services/infra/logger';

const logger = createLogger('AgentOrchestrator');

export function initializeLSP(
  workspaceRoot: string,
  workspaceFolders: string[] = [workspaceRoot],
  sessionId?: string | null,
): Promise<void> {
  return import('../../lsp').then(async ({ initializeLSPManager, lspOwnerIdForSession }) => {
    try {
      // 管理器按规范化工作区+语言复用：同一会话重复点火只是刷新 owner 活性，
      // 不再像旧全局单例那样每次 shutdown 重建（FB-3909 的泄漏源）。属主键是
      // 会话级 `session:<id>`——close/archive/delete 按它精确释放；无会话上下文
      // 时退 manual 属主，靠空闲回收兜底。
      const ownerId = sessionId ? lspOwnerIdForSession(sessionId) : undefined;
      await initializeLSPManager(workspaceRoot, workspaceFolders, { ownerId });
      logger.info('LSP initialized for workspace:', workspaceRoot);
    } catch (error) {
      logger.warn('LSP initialization failed (non-blocking)', { error });
    }
  }).catch((error: unknown) => logger.warn('Failed to import LSP module', { error }));
}

export function updateSkillWatcher(workingDirectory: string): Promise<void> {
  return import('../../services/skills').then(async ({ getSkillWatcher }) => {
    try {
      const watcher = getSkillWatcher();
      if (watcher.isInitialized()) {
        await watcher.updateProjectDirectory(workingDirectory);
        logger.debug('SkillWatcher updated for workspace:', workingDirectory);
      }
    } catch (error) {
      logger.warn('SkillWatcher update failed (non-blocking)', { error });
    }
  }).catch((error: unknown) => logger.warn('Failed to import skills module', { error }));
}
