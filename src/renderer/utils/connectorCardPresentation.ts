import { MCP_OAUTH_REGISTRATION_REJECTED_ERROR, MCP_SIGN_IN_REQUIRED_ERROR_PREFIX } from '@shared/ipc/schemas/mcp';
import type { WorkbenchMcpRegistryItem } from './workbenchCapabilityRegistry';
import type { zh } from '../i18n/zh';

type ConnectorCardStatusLabels = (typeof zh)['settings']['mcp']['grid']['cardStatus'];
type ConnectorCardConnectionState = WorkbenchMcpRegistryItem['lifecycle']['connectionState'];

/** 唯一的"已连接"判据：徽标、顶部计数、状态点、断开按钮共用。 */
export function isConnectorCardConnected(
  server: WorkbenchMcpRegistryItem,
  connectionState: ConnectorCardConnectionState,
): boolean {
  return server.enabled && connectionState === 'connected';
}

export function countConnectedMcpServers(
  servers: readonly WorkbenchMcpRegistryItem[],
  installingServerIds: ReadonlySet<string> = new Set(),
): number {
  return servers.filter((server) => isConnectorCardConnected(
    server,
    installingServerIds.has(server.id) ? 'connecting' : server.lifecycle.connectionState,
  )).length;
}

function getStatusLabel(
  server: WorkbenchMcpRegistryItem,
  labels: ConnectorCardStatusLabels,
  connectionState: ConnectorCardConnectionState,
): string {
  if (connectionState === 'connecting') return labels.connecting;
  if (!server.enabled) return labels.disabled;
  if (isConnectorCardConnected(server, connectionState)) return labels.connected;

  switch (connectionState) {
    case 'lazy':
      return labels.connectsWhenNeeded;
    case 'error':
      return labels.connectionFailed;
    default:
      return labels.notConnected;
  }
}

/** host 的稳定错误码换成用户文案；其余错误原样（存量）。 */
export function localizeMcpServerError(
  error: string | undefined,
  labels: ConnectorCardStatusLabels,
): string | undefined {
  if (error?.startsWith(MCP_SIGN_IN_REQUIRED_ERROR_PREFIX)) return labels.signInRequired;
  return error === MCP_OAUTH_REGISTRATION_REJECTED_ERROR ? labels.registrationRejected : error;
}

export function getConnectorCardPresentation(
  server: WorkbenchMcpRegistryItem,
  labels: ConnectorCardStatusLabels,
  options?: {
    connectionState?: ConnectorCardConnectionState;
    displayName?: string;
  },
): { statusLabel: string; description?: string; title: string } {
  const connectionState = options?.connectionState ?? server.lifecycle.connectionState;
  const description = server.description || localizeMcpServerError(server.error, labels) || undefined;
  const title = [options?.displayName || server.label, description].filter(Boolean).join('\n');

  return {
    statusLabel: getStatusLabel(server, labels, connectionState),
    description,
    title,
  };
}
