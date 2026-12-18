// ============================================================================
// LSP Module - Language Server Protocol Integration
// ============================================================================

export {
  LSPServer,
  LSPServerManager,
  defaultLSPConfigs,
  initializeLSPManager,
  getLSPManager,
  getLSPManagerForFile,
  releaseLSPWorkspaceOwner,
  shutdownLSPManager,
  lspOwnerIdForSession,
  stopLSPWorkspaceIdleReaper,
  checkLSPServerInstalled,
} from './manager';
export { lspLanguageKey } from './server';

export type { LSPServerConfig, LSPServerState, LSPDiagnostic } from './manager';
