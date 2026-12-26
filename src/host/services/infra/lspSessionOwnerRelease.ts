// ============================================================================
// LSP 会话属主释放 glue——从 sessionManager.ts 搬出（它顶着 max-lines 上限）
// ============================================================================

import { createLogger } from './logger';
import { invalidateLSPOwnerWork } from '../../lsp/lspOwnerWork';
import { lspOwnerIdForSession } from '../../lsp/ownerKeys';

const logger = createLogger('SessionManager');

/**
 * 会话终局释放它持有的 LSP 工作区引用（FB-3909）。best-effort：
 * LSP 模块未初始化或释放失败都不许阻断会话删除/归档主链。
 */
export function releaseLspOwnerBestEffort(sessionId: string, reason: 'session-deleted' | 'session-archived' | 'session-close'): Promise<void> {
  const invalidated = invalidateLSPOwnerWork(lspOwnerIdForSession(sessionId));
  if (invalidated > 0) {
    logger.info('Invalidated outstanding LSP workspace work', { sessionId, reason, count: invalidated });
  }
  return import('../../lsp').then(({ releaseLSPWorkspaceOwner }) =>
    releaseLSPWorkspaceOwner(lspOwnerIdForSession(sessionId), reason),
  ).catch((error: unknown) => {
    logger.warn('LSP owner release failed (non-blocking)', {
      sessionId,
      reason,
      message: error instanceof Error ? error.message : String(error),
    });
  });
}
