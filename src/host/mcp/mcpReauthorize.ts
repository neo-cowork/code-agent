// ============================================================================
// mcpReauthorize —— 聊天卡「重新授权」的宿主动作
// ============================================================================
// 作废 tokens（保留 client 注册）→ 重连触发与首次连接相同的授权流，并把 403 声明缺的
// scope 并进授权 URL（见 mcpScopeUpgrade）→ 等授权完成后按连接态回报。
// 授权被拒 / 超时：返回 success:false + 原因，卡片保留失败态让用户重试，不自动重试。
// fromChatCard（只有 env-assist 登录过期卡经 reauthorizeLoginTarget 传）：无 scope 升级且
// issuer 与用户同意过的一致时，不再弹 App 内授权确认框，直接开浏览器（ADR-090 §8 附注）。
// ============================================================================

import { MCP_REFRESH_REJECTED_ERROR } from './mcpErrors';
import { getMcpOAuthCoordinator } from './mcpOAuthCoordinator';
import { McpOAuthProvider } from './mcpOAuthProvider';
import { setMcpScopeUpgradeHint } from './mcpScopeUpgrade';
import { isHttpStreamableConfig } from './types';
import type { MCPClient } from './mcpClient';

export async function reauthorizeMcpServer(
  client: MCPClient,
  serverName: string,
  requiredScope?: string,
  options: { fromChatCard?: boolean } = {},
): Promise<{ success: boolean; error?: string }> {
  const state = client.getServerState(serverName);
  if (!state || !isHttpStreamableConfig(state.config) || state.config.auth !== 'oauth') {
    return { success: false, error: `MCP server "${serverName}" is not configured for OAuth` };
  }
  const serverIdentity = client.getServerIdentity(serverName);
  if (!serverIdentity) return { success: false, error: `MCP server "${serverName}" identity is unavailable` };

  const provider = new McpOAuthProvider({
    serverIdentity,
    serverName,
    redirectUrl: () => 'http://127.0.0.1/oauth-management',
    state: () => 'oauth-management',
    onRedirectToAuthorization: () => {
      throw new Error('OAuth management provider cannot start authorization');
    },
  });
  const coordinator = getMcpOAuthCoordinator();
  // Read the consented issuer before the tokens are dropped.
  if (options.fromChatCard) {
    coordinator.markCardReauthorization(serverIdentity, { storedIssuer: provider.authorizationServerIssuer(), requiredScope });
  }
  try {
    provider.invalidateCredentials('tokens');
    setMcpScopeUpgradeHint(serverIdentity, requiredScope);
    const reconnected = await client.reconnect(serverName);
    await client.waitForPendingOAuthAuthorization(serverName);
    if (client.isConnected(serverName)) return { success: true };
    setMcpScopeUpgradeHint(serverIdentity, undefined);
    return { success: false, error: reconnected.error ?? 'authorization was not completed' };
  } finally {
    if (options.fromChatCard) coordinator.clearCardReauthorization(serverIdentity);
  }
}

/**
 * Silent OAuth recovery: reconnect keeping existing client registration and refresh token,
 * without opening a browser. Returns a distinguishable reason when skipped or failed.
 */
export async function silentReconnectMcpServer(
  client: MCPClient,
  serverName: string,
): Promise<{ success: boolean; reason?: string; error?: string }> {
  const state = client.getServerState(serverName);
  if (!state?.config.enabled) return { success: false, reason: 'server_unavailable' };
  if (!isHttpStreamableConfig(state.config) || state.config.auth !== 'oauth') {
    return { success: false, reason: 'not_oauth' };
  }
  const serverIdentity = client.getServerIdentity(serverName);
  if (!serverIdentity) return { success: false, reason: 'identity_unavailable' };
  // The tool transport already attempted refresh. Silent mode retains the
  // stored pair, so its presence alone does not justify replaying invalid_grant.
  if (state.error === MCP_REFRESH_REJECTED_ERROR) return { success: false, reason: 'refresh_failed' };
  const tokens = new McpOAuthProvider({
    serverIdentity,
    serverName,
    redirectUrl: () => 'http://127.0.0.1/oauth-management',
    state: () => 'oauth-management',
    onRedirectToAuthorization: () => {
      throw new Error('silent recovery cannot start interactive authorization');
    },
  }).tokens();
  if (!tokens?.refresh_token) {
    const refreshRejected = typeof state.error === 'string' && /invalid[_ ]grant|refresh/i.test(state.error);
    return { success: false, reason: refreshRejected ? 'refresh_failed' : 'no_refresh_token' };
  }
  try {
    await client.disconnect(serverName);
    await client.connect(state.config, undefined, { interactiveOAuth: false });
    return client.isConnected(serverName) ? { success: true } : { success: false, reason: 'not_connected' };
  } catch (error) {
    return { success: false, reason: 'refresh_failed', error: error instanceof Error ? error.message : String(error) };
  }
}
