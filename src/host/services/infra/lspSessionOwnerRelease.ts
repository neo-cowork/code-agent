// ============================================================================
// LSP 会话属主释放 glue——从 sessionManager.ts 搬出（它顶着 max-lines 上限）
// ============================================================================

import { createLogger } from './logger';

const logger = createLogger('SessionManager');

/**
 * 会话终局释放它持有的 LSP 工作区引用（FB-3909）。best-effort：
 * LSP 模块未初始化或释放失败都不许阻断会话删除/归档主链。
 */
export function releaseLspOwnerBestEffort(sessionId: string, reason: 'session-deleted' | 'session-archived'): void {
  void import('../../lsp').then(({ releaseLSPWorkspaceOwner, lspOwnerIdForSession }) =>
    releaseLSPWorkspaceOwner(lspOwnerIdForSession(sessionId), reason),
  ).catch((error: unknown) => {
    logger.warn('LSP owner release failed (non-blocking)', {
      sessionId,
      reason,
      message: error instanceof Error ? error.message : String(error),
    });
  });
}
