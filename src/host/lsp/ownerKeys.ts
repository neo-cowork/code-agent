// ============================================================================
// LSP owner keys — leaf module, zero imports
// ============================================================================
// orchestrator（静态）与 sessionManager / workspaceLifecycle（动态）共用同一个
// 属主键格式。放叶子模块是为了让 agentOrchestrator 这类大文件不必为一个小工具
// 函数静态引入整个 lsp 依赖图（循环风险）。
// ============================================================================

/** 会话级 LSP 属主键。close/archive/delete 三个释放钩子按这个键精确释放。 */
export function lspOwnerIdForSession(sessionId: string): string {
  return `session:${sessionId}`;
}
