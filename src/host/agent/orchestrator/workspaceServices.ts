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
  sessionWork?: LSPOwnerWork | null,
): Promise<void> {
  const ownerId = sessionId ? lspOwnerIdForSession(sessionId) : null;
  const work = sessionWork ?? beginLSPOwnerWork(ownerId);
  return (async () => {
    try {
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

/**
 * 串到 setWorkingDirectory 的 workspace-services 链上。LSP work token 必须在
 * enqueue 这一刻创建，而不是等链排空到 initializeLSP 才创建——归档/删除可以
 * 落在排队窗口内，晚创建就等于没有可作废对象。
 */
export function enqueueWorkspaceServices(
  chain: Promise<unknown>,
  workingDirectory: string,
  sessionId: string | null,
): Promise<unknown> {
  const ownerId = sessionId ? lspOwnerIdForSession(sessionId) : null;
  const sessionWork = beginLSPOwnerWork(ownerId);
  return chain.then(() => Promise.all([
    initializeLSP(workingDirectory, undefined, sessionId, sessionWork),
    updateSkillWatcher(workingDirectory),
  ]));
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
