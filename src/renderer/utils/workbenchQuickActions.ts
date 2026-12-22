import { WPS_PERSONAL_AUTH_MODE } from '@shared/constants/wpsPersonal';
import { languages } from '../i18n';
import { useAppStore } from '../stores/appStore';
import { getConnectorDeniedRecovery } from './connectorDeniedRecovery';
import type { SettingsTab } from '../stores/appStore';
import type {
  WorkbenchCapabilityRegistryItem,
  WorkbenchConnectorRegistryItem,
  WorkbenchMcpRegistryItem,
  WorkbenchSkillRegistryItem,
} from './workbenchCapabilityRegistry';
import { getWorkbenchCapabilityBlockedState } from './workbenchCapabilityRegistry';
import {
  getMcpAuthenticationRecoveryMessage,
  isMcpAuthenticationFailure,
} from './mcpRecovery';

type WorkbenchQuickActionKind =
  | 'mount_skill'
  | 'open_skill_settings'
  | 'retry_mcp'
  | 'open_mcp_settings'
  | 'sign_out_mcp'
  | 'retry_connector'
  | 'probe_connector'
  | 'repair_connector_permission'
  | 'open_connector_system_settings'
  | 'disconnect_connector'
  | 'remove_connector'
  | 'open_connector_app'
  | 'open_connector_settings';

export interface WorkbenchQuickAction {
  kind: WorkbenchQuickActionKind;
  label: string;
  emphasis: 'primary' | 'secondary';
}

export interface WorkbenchQuickActionCompletion {
  kind: WorkbenchQuickActionKind;
  completedAt: number;
}

export interface WorkbenchQuickActionFeedback {
  tone: 'success' | 'info';
  message: string;
}

export interface WorkbenchQuickActionOptions {
  includeUnselected?: boolean;
}

export interface WorkbenchQuickActionHandlers {
  mountSkill: (skillName: string, libraryId: string) => Promise<boolean>;
  openSettingsTab: (tab: SettingsTab) => void;
  reconnectMcpServer: (serverName: string) => Promise<boolean>;
  signOutMcpServer?: (serverName: string) => Promise<boolean>;
  refreshMcpStatus?: () => void | Promise<void>;
  retryConnector: (connectorId: string) => Promise<boolean>;
  probeConnector: (connectorId: string) => Promise<boolean>;
  repairConnectorPermission: (connectorId: string) => Promise<boolean>;
  openConnectorSystemSettings: (connector: WorkbenchConnectorRegistryItem) => Promise<boolean>;
  disconnectConnector: (connectorId: string) => Promise<boolean>;
  removeConnector: (connectorId: string) => Promise<boolean>;
  openConnectorApp: (connectorId: string) => Promise<boolean>;
}

function buildSkillQuickActions(
  blockedReason: WorkbenchSkillRegistryItem['blockedReason'],
): WorkbenchQuickAction[] {
  const quick = languages[useAppStore.getState().language].capabilitySheet.quick;
  switch (blockedReason?.code) {
    case 'skill_not_mounted':
      return [
        {
          kind: 'mount_skill',
          label: quick.mount,
          emphasis: 'primary',
        },
      ];
    case 'skill_missing':
      return [
        {
          kind: 'open_skill_settings',
          label: quick.settings,
          emphasis: 'secondary',
        },
      ];
    default:
      return [];
  }
}

function connectorSupports(
  connector: WorkbenchConnectorRegistryItem,
  action: NonNullable<WorkbenchConnectorRegistryItem['actions']>[number],
): boolean {
  return !connector.actions || connector.actions.includes(action);
}

function buildConnectorLifecycleActions(
  connector: WorkbenchConnectorRegistryItem,
): WorkbenchQuickAction[] {
  const copy = languages[useAppStore.getState().language].settings.nativeConnectors.actions;
  const actions: WorkbenchQuickAction[] = [];

  if (connectorSupports(connector, 'disconnect')) {
    actions.push({
      kind: 'disconnect_connector',
      label: copy.disconnect.label,
      emphasis: 'secondary',
    });
  }

  if (connectorSupports(connector, 'remove')) {
    actions.push({
      kind: 'remove_connector',
      label: copy.remove.label,
      emphasis: 'secondary',
    });
  }

  return actions;
}

function buildConnectorQuickActions(
  connector: WorkbenchConnectorRegistryItem,
  blockedReason: WorkbenchConnectorRegistryItem['blockedReason'],
): WorkbenchQuickAction[] {
  if (connector.connected) {
    return buildConnectorLifecycleActions(connector);
  }

  const t = languages[useAppStore.getState().language];
  const copy = t.connectorRecovery;
  const recovery = getConnectorDeniedRecovery(connector, t);
  if (recovery || blockedReason?.code === 'connector_unverified' || blockedReason?.code === 'connector_auth_failed') {
    const actions: WorkbenchQuickAction[] = [];
    if (recovery) {
      actions.push({ kind: 'open_connector_system_settings', label: recovery.label, emphasis: 'primary' });
    }
    actions.push({
      kind: recovery ? 'probe_connector' : 'repair_connector_permission',
      label: recovery ? t.settings.nativeConnectors.actions.probe.label : copy.repair,
      emphasis: recovery ? 'secondary' : 'primary',
    });
    return [
      ...actions,
      {
        kind: 'open_connector_app',
        label: copy.openApp,
        emphasis: 'secondary',
      },
      ...buildConnectorLifecycleActions(connector),
      {
        kind: 'open_connector_settings',
        label: copy.openConnectorSettings,
        emphasis: 'secondary',
      },
    ];
  }

  if (blockedReason?.code !== 'connector_disconnected') {
    return [];
  }

  return [
    {
      kind: 'retry_connector',
      label: copy.retry,
      emphasis: 'primary',
    },
    {
      kind: 'open_connector_app',
      label: copy.openApp,
      emphasis: 'secondary',
    },
    {
      kind: 'open_connector_settings',
      label: copy.openConnectorSettings,
      emphasis: 'secondary',
    },
  ];
}

function buildMcpQuickActions(
  server: WorkbenchMcpRegistryItem,
  blockedReason: WorkbenchMcpRegistryItem['blockedReason'],
): WorkbenchQuickAction[] {
  const quick = languages[useAppStore.getState().language].capabilitySheet.quick;
  const actions: WorkbenchQuickAction[] = [];

  if (server.enabled === false) {
    actions.push({
      kind: 'open_mcp_settings',
      label: quick.settings,
      emphasis: 'primary',
    });
  } else if (blockedReason?.code === 'mcp_disconnected' || blockedReason?.code === 'mcp_error') {
    if (isMcpAuthenticationFailure(server, blockedReason)) {
      actions.push({
        // Only WPS reconnect waits for browser confirmation. Standard OAuth starts in settings.
        kind: server.configuredAuth === WPS_PERSONAL_AUTH_MODE ? 'retry_mcp' : 'open_mcp_settings',
        label: quick.authorize,
        emphasis: 'primary',
      });
    } else {
      actions.push(
        {
          kind: 'retry_mcp',
          label: quick.retry,
          emphasis: 'primary',
        },
        {
          kind: 'open_mcp_settings',
          label: quick.settings,
          emphasis: 'secondary',
        },
      );
    }
  }

  // OAuth 退出授权从列表行收纳进详情层
  if (server.authMode === 'oauth' && server.hasOAuthTokens) {
    actions.push({
      kind: 'sign_out_mcp',
      label: quick.signOut,
      emphasis: 'secondary',
    });
  }

  return actions;
}

export function getWorkbenchCapabilityQuickActions(
  capability: WorkbenchCapabilityRegistryItem,
  options?: WorkbenchQuickActionOptions,
): WorkbenchQuickAction[] {
  const blockedReason = getWorkbenchCapabilityBlockedState(capability);

  if (options?.includeUnselected) {
    if (capability.kind === 'mcp') {
      // MCP 的恢复/授权操作由 buildMcpQuickActions 按 server 实际状态推导，
      // 不依赖 selected 才会生成的 blockedReason。
    } else if (capability.kind !== 'connector' && (capability.available || !blockedReason)) {
      return [];
    }
  } else if (!capability.selected || !capability.blocked || !blockedReason) {
    return [];
  }

  switch (capability.kind) {
    case 'skill':
      return buildSkillQuickActions(blockedReason);
    case 'connector':
      return buildConnectorQuickActions(capability, blockedReason);
    case 'mcp':
      return buildMcpQuickActions(capability, blockedReason);
    default:
      return [];
  }
}

export type WorkbenchQuickActionOrigin = 'chat' | 'connectorsPage';

export function getWorkbenchCapabilityQuickActionFeedback(
  capability: WorkbenchCapabilityRegistryItem,
  completion?: WorkbenchQuickActionCompletion | null,
  origin: WorkbenchQuickActionOrigin = 'chat',
): WorkbenchQuickActionFeedback | null {
  const t = languages[useAppStore.getState().language];
  const copy = t.connectorRecovery;
  const quick = t.capabilitySheet.quick;
  const isOpenMcpSettings = completion?.kind === 'open_mcp_settings';
  const authFailure = isOpenMcpSettings && capability.kind === 'mcp' && isMcpAuthenticationFailure(capability);
  if (origin === 'connectorsPage' && isOpenMcpSettings && !authFailure) {
    return null;
  }

  if (completion?.kind === 'disconnect_connector') {
    return {
      tone: 'info',
      message: copy.disconnectedFeedback,
    };
  }

  if (completion?.kind === 'remove_connector') {
    return {
      tone: 'info',
      message: copy.removedFeedback,
    };
  }

  if (completion?.kind === 'sign_out_mcp') {
    return {
      tone: 'info',
      message: quick.signedOut,
    };
  }

  if (capability.available && !capability.blocked) {
    return {
      tone: 'success',
      message: capability.kind === 'connector' ? copy.readyFeedback : quick.ready,
    };
  }

  if (!completion) {
    return null;
  }

  if (capability.kind === 'connector' && completion.kind === 'probe_connector') {
    const recovery = getConnectorDeniedRecovery(capability);
    if (recovery) return { tone: 'info', message: recovery.guidance };
  }

  switch (completion.kind) {
    case 'mount_skill':
      return {
        tone: 'info',
        message: quick.mounted,
      };
    case 'retry_mcp':
      return {
        tone: 'info',
        message: quick.retried,
      };
    case 'open_skill_settings':
      return {
        tone: 'info',
        message: quick.skillSettings,
      };
    case 'open_mcp_settings':
      return {
        tone: 'info',
        message: authFailure
          ? getMcpAuthenticationRecoveryMessage(capability, quick)
          : quick.serviceSettings,
      };
    case 'open_connector_system_settings':
      return { tone: 'info', message: copy.openedFeedback };
    case 'retry_connector':
      return {
        tone: 'info',
        message: copy.retryFeedback,
      };
    case 'probe_connector':
      return {
        tone: 'info',
        message: copy.probeFeedback,
      };
    case 'repair_connector_permission':
      return {
        tone: 'info',
        message: copy.repairFeedback,
      };
    case 'open_connector_app':
      return {
        tone: 'info',
        message: copy.openAppFeedback,
      };
    case 'open_connector_settings':
      return {
        tone: 'info',
        message: copy.openConnectorSettingsFeedback,
      };
    default:
      return null;
  }
}

async function refreshMcpStatus(handlers: WorkbenchQuickActionHandlers): Promise<void> {
  if (!handlers.refreshMcpStatus) {
    return;
  }
  await handlers.refreshMcpStatus();
}

export async function runWorkbenchCapabilityQuickAction(
  capability: WorkbenchCapabilityRegistryItem,
  action: WorkbenchQuickAction,
  handlers: WorkbenchQuickActionHandlers,
): Promise<boolean> {
  switch (action.kind) {
    case 'mount_skill':
      if (capability.kind !== 'skill') {
        return false;
      }
      return handlers.mountSkill(capability.id, capability.libraryId || capability.source || 'unknown');
    case 'open_skill_settings':
      handlers.openSettingsTab('skills');
      return true;
    case 'retry_mcp':
      if (capability.kind !== 'mcp') {
        return false;
      }
      try {
        return await handlers.reconnectMcpServer(capability.id);
      } finally {
        await refreshMcpStatus(handlers);
      }
    case 'open_mcp_settings':
      handlers.openSettingsTab('mcp');
      return true;
    case 'sign_out_mcp':
      if (capability.kind !== 'mcp' || !handlers.signOutMcpServer) {
        return false;
      }
      try {
        return await handlers.signOutMcpServer(capability.id);
      } finally {
        await refreshMcpStatus(handlers);
      }
    case 'retry_connector':
      if (capability.kind !== 'connector') {
        return false;
      }
      return handlers.retryConnector(capability.id);
    case 'probe_connector':
      if (capability.kind !== 'connector') {
        return false;
      }
      return handlers.probeConnector(capability.id);
    case 'repair_connector_permission':
      if (capability.kind !== 'connector') {
        return false;
      }
      return handlers.repairConnectorPermission(capability.id);
    case 'open_connector_system_settings':
      return capability.kind === 'connector' && handlers.openConnectorSystemSettings(capability);
    case 'disconnect_connector':
      if (capability.kind !== 'connector') {
        return false;
      }
      return handlers.disconnectConnector(capability.id);
    case 'remove_connector':
      if (capability.kind !== 'connector') {
        return false;
      }
      return handlers.removeConnector(capability.id);
    case 'open_connector_app':
      if (capability.kind !== 'connector') {
        return false;
      }
      return handlers.openConnectorApp(capability.id);
    case 'open_connector_settings':
      if (capability.kind !== 'connector') {
        return false;
      }
      handlers.openSettingsTab('mcp');
      return true;
    default:
      return false;
  }
}
