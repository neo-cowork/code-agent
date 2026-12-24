// ============================================================================
// Permission and Data Boundary Contract
// ============================================================================

import {
  permissionBoundaryCopyEn,
  permissionBoundaryCopyZh,
  permissionBoundaryDefaultConnectorName,
} from '../i18n/permissionBoundaryCopy';

export type PermissionBoundaryId =
  | 'file.project_read'
  | 'file.project_write'
  | 'file.external_read'
  | 'file.external_write'
  | 'connector.external_write'
  | 'command.shell'
  | 'network.web_request'
  | 'mcp.server_tool'
  | 'memory.local'
  | 'desktop.screen_capture'
  | 'desktop.accessibility'
  | 'desktop.audio.microphone'
  | 'desktop.audio.system'
  | 'provider.api_key'
  | 'channel.connector'
  | 'telemetry.diagnostic'
  | 'plugin.extension'
  | 'browser.relay';

export interface PermissionBoundary {
  id: PermissionBoundaryId;
  title: string;
  trigger: string;
  dataAccess: string[];
  storage: string;
  cloud: string;
  redaction: string;
  revoke: string;
  sensitivity: 'low' | 'medium' | 'high';
}

export interface PermissionBoundaryRef {
  id: PermissionBoundaryId;
  reason?: string;
  reasonEn?: string;
  /** 外部写回边界用于把通用模板解析成具体系统名称。 */
  connectorName?: string;
  connectorNameEn?: string;
}

// 边界 id 的声明顺序就是 PERMISSION_BOUNDARY_IDS 和列表的顺序。
const PERMISSION_BOUNDARY_SENSITIVITY: Record<PermissionBoundaryId, PermissionBoundary['sensitivity']> = {
  'file.project_read': 'medium',
  'file.project_write': 'medium',
  'file.external_read': 'high',
  'file.external_write': 'high',
  'connector.external_write': 'high',
  'command.shell': 'high',
  'network.web_request': 'high',
  'mcp.server_tool': 'high',
  'memory.local': 'high',
  'desktop.screen_capture': 'high',
  'desktop.accessibility': 'high',
  'desktop.audio.microphone': 'high',
  'desktop.audio.system': 'high',
  'provider.api_key': 'high',
  'channel.connector': 'high',
  'telemetry.diagnostic': 'high',
  'plugin.extension': 'high',
  'browser.relay': 'high',
};

function composeRegistry(copyTable: typeof permissionBoundaryCopyZh): Record<PermissionBoundaryId, PermissionBoundary> {
  const ids = Object.keys(PERMISSION_BOUNDARY_SENSITIVITY) as PermissionBoundaryId[];
  return Object.fromEntries(ids.map((id) => {
    const copy = copyTable[id];
    const boundary: PermissionBoundary = {
      id,
      title: copy.title,
      trigger: copy.trigger,
      dataAccess: copy.dataAccess,
      storage: copy.storage,
      cloud: copy.cloud,
      redaction: copy.redaction,
      revoke: copy.revoke,
      sensitivity: PERMISSION_BOUNDARY_SENSITIVITY[id],
    };
    return [id, boundary];
  })) as Record<PermissionBoundaryId, PermissionBoundary>;
}

/** 中文文案的边界表（不带语言参数的调用方读到的就是它）。文案在 src/shared/i18n/permissionBoundaryCopy.ts。 */
export const PERMISSION_BOUNDARY_REGISTRY: Record<PermissionBoundaryId, PermissionBoundary> =
  composeRegistry(permissionBoundaryCopyZh);

// 英文表与中文表同样按 id 收全，取英文时不回落中文。
const PERMISSION_BOUNDARY_REGISTRY_EN: Record<PermissionBoundaryId, PermissionBoundary> =
  composeRegistry(permissionBoundaryCopyEn);

export const PERMISSION_BOUNDARY_IDS = Object.keys(PERMISSION_BOUNDARY_REGISTRY) as PermissionBoundaryId[];

export function isPermissionBoundaryId(value: unknown): value is PermissionBoundaryId {
  return typeof value === 'string' && value in PERMISSION_BOUNDARY_REGISTRY;
}

function fillConnectorName(boundary: PermissionBoundary, connectorName: string): PermissionBoundary {
  const replace = (value: string) => value.replaceAll('{connector}', connectorName);
  return {
    ...boundary,
    title: replace(boundary.title),
    trigger: replace(boundary.trigger),
    dataAccess: boundary.dataAccess.map(replace),
    storage: replace(boundary.storage),
    cloud: replace(boundary.cloud),
    redaction: replace(boundary.redaction),
    revoke: replace(boundary.revoke),
  };
}

export function getPermissionBoundary(
  id: PermissionBoundaryId | undefined,
  options?: { language?: 'zh' | 'en'; connectorName?: string },
): PermissionBoundary | undefined {
  if (!id) return undefined;
  const language = options?.language === 'en' ? 'en' : 'zh';
  const boundary = (language === 'en' ? PERMISSION_BOUNDARY_REGISTRY_EN : PERMISSION_BOUNDARY_REGISTRY)[id];
  const connectorName = options?.connectorName ?? (id === 'connector.external_write'
    ? permissionBoundaryDefaultConnectorName[language]
    : undefined);
  return connectorName ? fillConnectorName(boundary, connectorName) : boundary;
}

export function listPermissionBoundaries(): PermissionBoundary[] {
  return PERMISSION_BOUNDARY_IDS.map((id) => getPermissionBoundary(id) ?? PERMISSION_BOUNDARY_REGISTRY[id]);
}
