import type {
  ConnectorPresetAction,
  ConnectorPresetLevel,
  ConnectorPresetRule,
  SetConnectorPresetRequest,
} from '../../shared/contract/connectorPresets';
import { NATIVE_CONNECTOR_IDS } from '../../shared/constants/misc';
import { NATIVE_CONNECTOR_TOOL_NAMES } from '../../shared/contract/workbenchTools';
import type { ConfigService } from '../services/core/configService';
import { isConnectorPresetEligible, isNativeReadOnlyConnectorTool } from './connectorToolAccess';

const nativeTools = new Map<string, string>(
  NATIVE_CONNECTOR_IDS.flatMap((id) => (NATIVE_CONNECTOR_TOOL_NAMES[id] ?? []).map((tool) => [tool, id])),
);

export function listConnectorPresets(connectorId: string, config: ConfigService): ConnectorPresetAction[] {
  const { allow, deny } = config.getSettings().permissions;
  return [...nativeTools].filter(([, id]) => id === connectorId).map(([tool]) => ({
    tool,
    group: isNativeReadOnlyConnectorTool(tool) ? 'view' : 'change',
    allowOffered: isConnectorPresetEligible(tool),
    level: deny?.includes(tool) ? 'block' : allow?.includes(tool) ? 'allow' : 'ask',
  }));
}

export function listSavedConnectorPresetRules(config: ConfigService): { tool: string; rule: ConnectorPresetRule }[] {
  const permissions = config.getSettings().permissions;
  return (['allow', 'deny'] as const).flatMap((rule) => [...new Set(permissions[rule])]
    .filter((tool) => nativeTools.has(tool))
    .map((tool) => ({ tool, rule })));
}

const pendingWrites = new WeakMap<ConfigService, Promise<boolean>>();

function updatePreset(
  config: ConfigService,
  tool: string,
  level: ConnectorPresetLevel,
  revoke?: ConnectorPresetRule,
): Promise<boolean> {
  const write = (pendingWrites.get(config) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const { allow = [], deny = [] } = config.getSettings().permissions;
    if (revoke && !(revoke === 'allow' ? allow : deny).includes(tool)) return false;

    const nextAllow = allow.filter((rule) => rule !== tool);
    // Revoking an Allow row must preserve an independent Block. Revoking a
    // Block clears any shadowed Allow so the action returns to Ask.
    const nextDeny = revoke === 'allow' ? deny : deny.filter((rule) => rule !== tool);
    if (level === 'allow') nextAllow.push(tool);
    if (level === 'block') nextDeny.push(tool);
    await config.updateSettings({ permissions: { allow: nextAllow, deny: nextDeny } });
    return true;
  });
  pendingWrites.set(config, write);
  return write;
}

export async function setConnectorPreset(
  { connectorId, tool, level }: SetConnectorPresetRequest,
  config: ConfigService,
): Promise<ConnectorPresetAction[]> {
  if (!connectorId || nativeTools.get(tool) !== connectorId) {
    throw Object.assign(new Error('INVALID_CONNECTOR_PRESET'), { code: 'INVALID_CONNECTOR_PRESET' });
  }
  if (level === 'allow' && !isConnectorPresetEligible(tool)) {
    throw Object.assign(new Error('protected_action'), { code: 'protected_action' });
  }
  await updatePreset(config, tool, level);
  return listConnectorPresets(connectorId, config);
}

export function revokeConnectorPresetRule(tool: string, rule: string, config: ConfigService): Promise<boolean> {
  if (!nativeTools.has(tool) || (rule !== 'allow' && rule !== 'deny')) return Promise.resolve(false);
  return updatePreset(config, tool, 'ask', rule);
}
