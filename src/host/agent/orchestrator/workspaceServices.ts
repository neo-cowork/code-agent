// ============================================================================
// LSP / SkillWatcher workspace services（从 agentOrchestrator.ts 逐字搬出，
// N-MAXLINES-MINEFIELD-2-FU1-S2）。async、非阻塞，调用方自行串链排空。
// ============================================================================

import { createLogger } from '../../services/infra/logger';
import {
  beginLSPOwnerWork,
  finishLSPOwnerWork,
  type LSPOwnerWork,
} from '../../lsp/lspOwnerWork';
import { lspOwnerIdForSession } from '../../lsp/ownerKeys';

const logger = createLogger('AgentOrchestrator');

function logInvalidatedLspWork(workspaceRoot: string, sessionId: string | null | undefined): void {
  logger.info('LSP initialization skipped: session workspace work invalidated', {
    workspaceRoot,
    sessionId: sessionId ?? null,
  });
}

export function initializeLSP(
  workspaceRoot: string,
  workspaceFolders: string[] = [workspaceRoot],
  sessionId?: string | null,
  waitForBeforeStart?: Promise<unknown> | null,
): Promise<void> {
  const ownerId = sessionId ? lspOwnerIdForSession(sessionId) : null;
  // 在调用当下（等待前序 workspaceServicesChain 排空前）同步登记 work 令牌：
  // 归档/删除若落在前序初始化尚未完成的排队窗口内，也能直接作废本次激活。
  const work: LSPOwnerWork | null = beginLSPOwnerWork(ownerId);
  return (async () => {
    try {
      if (waitForBeforeStart) {
        try {
          await waitForBeforeStart;
        } catch {
          // 前序任务异常已在各自内部消化，不阻断后续队列推进或作废收敛。
        }
      }
      if (work?.cancelled) {
        logInvalidatedLspWork(workspaceRoot, sessionId);
        return;
      }
      let lspModule: typeof import('../../lsp');
      try {
        lspModule = await import('../../lsp');
      } catch (error) {
        logger.warn('Failed to import LSP module', { error });
        return;
      }
      // 动态 import 本身也是一段可交织窗口：会话在窗口内归档/删除时，
      // 不许继续进入 acquisition 重新挂上属主。
      if (work?.cancelled) {
        logInvalidatedLspWork(workspaceRoot, sessionId);
        return;
      }
      try {
        // 管理器按规范化工作区+语言复用：同一会话重复点火只是刷新 owner 活性，
        // 不再像旧全局单例那样每次 shutdown 重建（FB-3909 的泄漏源）。属主键是
        // 会话级 `session:<id>`——close/archive/delete 按它精确释放；无会话上下文
        // 时退 manual 属主，靠空闲回收兜底。
        const initialization = lspModule.initializeLSPManager(workspaceRoot, workspaceFolders, { ownerId: ownerId ?? undefined });
        // initializeLSPManager 的同步段必然先登记 pending acquisition 或条目 owner，
        // 从这一刻起归档/删除由 workspaceLifecycle 的释放路径覆盖；令牌只补
        // 「排队/动态 import，尚未进入 acquisition」的前段窗口。
        finishLSPOwnerWork(work);
        await initialization;
        logger.info('LSP initialized for workspace:', workspaceRoot);
      } catch (error) {
        logger.warn('LSP initialization failed (non-blocking)', { error });
      }
    } finally {
      finishLSPOwnerWork(work);
    }
  })();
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
