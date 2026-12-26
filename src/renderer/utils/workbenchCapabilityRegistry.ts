import { getBuiltinMcpCatalogPayload } from '@shared/constants/mcpCatalog';
import { skillDisplayName } from '../i18n/builtinSkillNames';
import { languages } from '../i18n';
import { useAppStore } from '../stores/appStore';
import { localizeMcpCatalog } from './catalogText';
import { getConnectorDeniedRecovery } from './connectorDeniedRecovery';
import { getMcpServiceName } from './getRegisteredServiceName';
import type { ConnectorStatusSummary } from '@shared/ipc';
import type { SessionSkillMount } from '@shared/contract/skillRepository';
import type { ParsedSkill } from '@shared/contract/agentSkill';
import type { CapabilityAssessmentInfo } from '@shared/contract/capability';
import type {
  BlockedCapabilityReason,
  TurnCapabilityReadiness,
  TurnWorkbenchSnapshot,
} from '@shared/contract/turnTimeline';
import {
  buildWorkbenchCapabilities,
  getMcpCatalogDescription,
  type WorkbenchCapabilities,
  type WorkbenchConnectorCapability,
  type WorkbenchMcpCapability,
  type WorkbenchSkillCapability,
} from '../hooks/useWorkbenchCapabilities';
import type { MCPServerStateSummary } from '../hooks/useMcpServerStates';
import { workbenchMcpBlockedCopy } from '../i18n/workbenchCapabilityCopy';

type WorkbenchCapabilityHealth = 'healthy' | 'degraded' | 'error' | 'inactive';
type WorkbenchCapabilityInstallState = 'installed' | 'missing' | 'not_applicable';
type WorkbenchCapabilityMountState = 'mounted' | 'unmounted' | 'not_applicable';
type WorkbenchCapabilityConnectionState =
  | 'connected'
  | 'connecting'
  | 'disconnected'
  | 'error'
  | 'lazy'
  | 'not_applicable';

export type WorkbenchCapabilityBlockedState = Pick<BlockedCapabilityReason, 'code' | 'detail' | 'hint' | 'severity'>;

interface WorkbenchCapabilityLifecycle {
  installState: WorkbenchCapabilityInstallState;
  mountState: WorkbenchCapabilityMountState;
  connectionState: WorkbenchCapabilityConnectionState;
}

interface WorkbenchCapabilityRegistryBase {
  key: string;
  selected: boolean;
  available: boolean;
  turnReadiness: TurnCapabilityReadiness;
  autoAllowed: boolean;
  blocked: boolean;
  visibleInWorkbench: boolean;
  health: WorkbenchCapabilityHealth;
  lifecycle: WorkbenchCapabilityLifecycle;
  assessment?: CapabilityAssessmentInfo;
  blockedReason?: WorkbenchCapabilityBlockedState;
}

export interface WorkbenchSkillRegistryItem extends WorkbenchSkillCapability, WorkbenchCapabilityRegistryBase {}

export interface WorkbenchConnectorRegistryItem extends WorkbenchConnectorCapability, WorkbenchCapabilityRegistryBase {}

export interface WorkbenchMcpRegistryItem extends WorkbenchMcpCapability, WorkbenchCapabilityRegistryBase {}

export type WorkbenchCapabilityRegistryItem =
  | WorkbenchSkillRegistryItem
  | WorkbenchConnectorRegistryItem
  | WorkbenchMcpRegistryItem;

export interface WorkbenchCapabilityRegistry {
  items: WorkbenchCapabilityRegistryItem[];
  skills: WorkbenchSkillRegistryItem[];
  connectors: WorkbenchConnectorRegistryItem[];
  mcpServers: WorkbenchMcpRegistryItem[];
}

export interface BuildWorkbenchCapabilityRegistryArgs {
  mountedSkills: SessionSkillMount[];
  availableSkills: ParsedSkill[];
  selectedSkillIds: string[];
  connectorStatuses: ConnectorStatusSummary[];
  selectedConnectorIds: string[];
  mcpServerStates: MCPServerStateSummary[];
  selectedMcpServerIds: string[];
}

function buildWorkbenchCapabilityAssessment(args: {
  kind: 'skill' | 'connector' | 'mcp';
  id: string;
  label: string;
  detail?: string;
  tags?: string[];
}): CapabilityAssessmentInfo | undefined {
  const text = [
    args.kind,
    args.id,
    args.label,
    args.detail,
    ...(args.tags || []),
  ].filter(Boolean).join(' ').toLowerCase();
  const recommend = languages[useAppStore.getState().language].capabilitySheet.recommend;
  const evidenceRefs = ['marvis-runtime-capability-matrix', `${args.kind}:${args.id}`];

  if (/(yyb|androws|应用宝|小程序|mini[-_ ]?program|wechat mini)/i.test(text)) {
    return {
      priority: 'P2',
      portability: 'reference_only',
      recommendedUse: recommend.windows,
      evidenceRefs,
    };
  }

  if (/(browser|playwright|patchright|computer|desktop|mac-desktop|vision)/i.test(text)) {
    return {
      priority: 'P0',
      portability: 'native',
      recommendedUse: recommend.browser,
      evidenceRefs,
    };
  }

  if (/(excel|xlsx|docx|document|office|ppt|pptx|slide|frontend-slides|pdf)/i.test(text)) {
    return {
      priority: 'P1',
      portability: 'native',
      recommendedUse: recommend.office,
      evidenceRefs,
    };
  }

  if (/\b(brave(-search)?|tavily|exa|firecrawl|web[ -]?search)\b/i.test(text)) {
    return {
      priority: 'P1',
      portability: 'native',
      recommendedUse: recommend.web,
      evidenceRefs,
    };
  }

  if (/(file|ripgrep|grep|glob|read_file|planning-with-files)/i.test(text)) {
    return {
      priority: 'P1',
      portability: 'native',
      recommendedUse: recommend.files,
      evidenceRefs,
    };
  }

  return undefined;
}

function buildSkillBlockedReason(skill: WorkbenchSkillCapability): WorkbenchCapabilityBlockedState | undefined {
  if (skill.mounted) {
    return undefined;
  }

  const copy = languages[useAppStore.getState().language].capabilitySheet.skill;
  if (skill.installState === 'available') {
    return {
      code: 'skill_not_mounted',
      detail: copy.inactive.replace('{name}', skill.label),
      hint: copy.mountHint,
      severity: 'warning',
    };
  }

  return {
    code: 'skill_missing',
    detail: copy.missing.replace('{name}', skill.label),
    hint: copy.checkHint,
    severity: 'error',
  };
}

function buildConnectorBlockedReason(connector: WorkbenchConnectorCapability): WorkbenchCapabilityBlockedState | undefined {
  if (connector.connected) {
    return undefined;
  }

  const t = languages[useAppStore.getState().language];
  const recovery = getConnectorDeniedRecovery(connector, t);
  if (recovery) {
    return { code: 'connector_auth_failed', detail: recovery.guidance, hint: '', severity: 'error' };
  }

  const copy = t.connectorRecovery;
  if (connector.readiness === 'unchecked') {
    return {
      code: 'connector_unverified',
      detail: copy.unchecked.detail.replace('{name}', connector.label),
      hint: copy.unchecked.hint,
      severity: 'warning',
    };
  }

  if (connector.readiness === 'failed') {
    return {
      code: 'connector_auth_failed',
      detail: copy.failed.detail.replace('{name}', connector.label),
      hint: copy.failed.hint,
      severity: 'error',
    };
  }

  return {
    code: 'connector_disconnected',
    detail: copy.disconnected.detail.replace('{name}', connector.label),
    hint: copy.disconnected.hint,
    severity: 'warning',
  };
}

function buildMcpBlockedReason(server: WorkbenchMcpCapability): WorkbenchCapabilityBlockedState | undefined {
  const language = useAppStore.getState().language;
  const copy = workbenchMcpBlockedCopy[language];
  const catalogServers = localizeMcpCatalog(getBuiltinMcpCatalogPayload(), language).servers;
  const displayName = server.label === server.id
    ? getMcpServiceName(server.id, catalogServers, languages[language].settings.mcp.grid)
    : server.label;
  if (server.enabled === false) {
    return {
      code: 'mcp_disconnected',
      detail: copy.disabledDetail(displayName),
      hint: copy.disabledHint,
      severity: 'warning',
    };
  }

  if (server.status === 'connected') {
    return undefined;
  }

  if (server.status === 'error') {
    return {
      code: 'mcp_error',
      detail: copy.errorDetail(displayName),
      hint: copy.errorHint,
      severity: 'error',
    };
  }

  if (server.status === 'lazy') {
    return {
      code: 'mcp_disconnected',
      detail: copy.lazyDetail(displayName),
      hint: copy.checkStatusHint,
      severity: 'warning',
    };
  }

  return {
    code: 'mcp_disconnected',
    detail: copy.statusDetail(displayName, server.status),
    hint: copy.checkStatusHint,
    severity: 'warning',
  };
}

export function getWorkbenchCapabilityBlockedState(
  capability: WorkbenchCapabilityRegistryItem,
): WorkbenchCapabilityBlockedState | undefined {
  if (capability.blockedReason) {
    return capability.blockedReason;
  }

  switch (capability.kind) {
    case 'skill':
      return buildSkillBlockedReason(capability);
    case 'connector':
      return buildConnectorBlockedReason(capability);
    case 'mcp':
      return buildMcpBlockedReason(capability);
    default:
      return undefined;
  }
}

export function buildWorkbenchSkillRegistryItem(skill: WorkbenchSkillCapability): WorkbenchSkillRegistryItem {
  const blockedReason = skill.selected ? buildSkillBlockedReason(skill) : undefined;
  const available = skill.mounted;
  const readiness: TurnCapabilityReadiness = available ? 'ready' : skill.installState === 'available' ? 'needs_config' : 'unsupported';

  return {
    ...skill,
    key: `skill:${skill.id}`,
    available,
    turnReadiness: readiness,
    autoAllowed: readiness === 'ready',
    blocked: skill.selected && !available,
    visibleInWorkbench: available || skill.selected,
    health: skill.mounted ? 'healthy' : skill.installState === 'available' ? 'inactive' : 'error',
    lifecycle: {
      installState: skill.installState === 'missing' ? 'missing' : 'installed',
      mountState: skill.mounted ? 'mounted' : 'unmounted',
      connectionState: 'not_applicable',
    },
    assessment: buildWorkbenchCapabilityAssessment({
      kind: 'skill',
      id: skill.id,
      label: skill.label,
      detail: skill.description,
      tags: [skill.source || '', skill.libraryId || ''],
    }),
    blockedReason,
  };
}

export function buildWorkbenchConnectorRegistryItem(
  connector: WorkbenchConnectorCapability,
): WorkbenchConnectorRegistryItem {
  const available = connector.connected;
  const denied = !available && Boolean(getConnectorDeniedRecovery(connector));
  const blockedReason = connector.selected ? buildConnectorBlockedReason(connector) : undefined;
  const connectionState: WorkbenchCapabilityConnectionState = connector.connected
    ? 'connected'
    : denied || connector.readiness === 'failed'
      ? 'error'
      : connector.readiness === 'unchecked'
        ? 'lazy'
        : 'disconnected';
  const health: WorkbenchCapabilityHealth = connector.connected
    ? 'healthy'
    : denied || connector.readiness === 'failed'
      ? 'error'
      : connector.readiness === 'unchecked'
        ? 'degraded'
        : 'inactive';
  const readiness: TurnCapabilityReadiness = available
    ? 'ready'
    : connector.readiness === 'unchecked' || connector.readiness === 'failed'
      ? 'needs_permission'
      : 'needs_config';

  return {
    ...connector,
    key: `connector:${connector.id}`,
    available,
    turnReadiness: readiness,
    autoAllowed: readiness === 'ready',
    blocked: connector.selected && !available,
    visibleInWorkbench: available || connector.selected,
    health,
    lifecycle: {
      installState: 'not_applicable',
      mountState: 'not_applicable',
      connectionState,
    },
    assessment: buildWorkbenchCapabilityAssessment({
      kind: 'connector',
      id: connector.id,
      label: connector.label,
      detail: connector.detail,
      tags: connector.capabilities,
    }),
    blockedReason,
  };
}

export function buildWorkbenchMcpRegistryItem(server: WorkbenchMcpCapability): WorkbenchMcpRegistryItem {
  const available = server.status === 'connected';
  const blockedReason = server.selected ? buildMcpBlockedReason(server) : undefined;
  const health: WorkbenchCapabilityHealth =
    server.status === 'connected'
      ? 'healthy'
      : server.status === 'error'
        ? 'error'
        : server.status === 'connecting' || server.status === 'lazy'
          ? 'degraded'
          : 'inactive';
  const highRisk = ['cua-driver', 'computer-use', 'filesystem', 'docker'].includes(server.id);
  const readiness: TurnCapabilityReadiness = available
    ? highRisk ? 'blocked_high_risk' : 'ready'
    : server.status === 'error'
      ? 'offline'
      : 'needs_config';

  return {
    ...server,
    key: `mcp:${server.id}`,
    available,
    turnReadiness: readiness,
    autoAllowed: readiness === 'ready',
    blocked: server.selected && !available,
    visibleInWorkbench: available || server.selected,
    health,
    lifecycle: {
      installState: 'not_applicable',
      mountState: 'not_applicable',
      connectionState: server.status,
    },
    assessment: buildWorkbenchCapabilityAssessment({
      kind: 'mcp',
      id: server.id,
      label: server.label,
      detail: server.error,
      tags: [
        server.transport || '',
        Number.isFinite(server.toolCount) ? `${server.toolCount} tools` : '',
        Number.isFinite(server.resourceCount) ? `${server.resourceCount} resources` : '',
      ],
    }),
    blockedReason,
  };
}

function withMissingConnectors(
  connectors: WorkbenchConnectorCapability[],
  connectorStatuses: ConnectorStatusSummary[],
): WorkbenchConnectorCapability[] {
  const connectorMap = new Map(connectors.map((connector) => [connector.id, connector]));
  const next = [...connectors];

  for (const connector of connectorStatuses) {
    if (connectorMap.has(connector.id)) {
      continue;
    }
    next.push({ ...connector, kind: 'connector', selected: false });
  }

  return next;
}

function withMissingMcpServers(
  mcpServers: WorkbenchMcpCapability[],
  mcpServerStates: MCPServerStateSummary[],
): WorkbenchMcpCapability[] {
  const mcpServerMap = new Map(mcpServers.map((server) => [server.id, server]));
  const next = [...mcpServers];

  for (const server of mcpServerStates) {
    if (mcpServerMap.has(server.config.name)) {
      continue;
    }
    next.push({
      kind: 'mcp',
      id: server.config.name,
      label: server.config.name,
      selected: false,
      status: server.status,
      enabled: server.config.enabled,
      transport: server.config.type,
      toolCount: server.toolCount,
      resourceCount: server.resourceCount,
      error: server.error,
      description: getMcpCatalogDescription(server.config.name),
      configuredAuth: server.config.auth,
      authMode: server.authMode,
      hasOAuthTokens: server.hasOAuthTokens,
    });
  }

  return next;
}

function buildWorkbenchCapabilityRegistryFromCapabilities(
  capabilities: WorkbenchCapabilities,
): WorkbenchCapabilityRegistry {
  const skills = capabilities.skills.map(buildWorkbenchSkillRegistryItem);
  const connectors = capabilities.connectors.map(buildWorkbenchConnectorRegistryItem);
  const mcpServers = capabilities.mcpServers.map(buildWorkbenchMcpRegistryItem);

  return {
    items: [...skills, ...connectors, ...mcpServers],
    skills,
    connectors,
    mcpServers,
  };
}

function buildSelectedWorkbenchSkillRegistryItems(
  snapshot: TurnWorkbenchSnapshot,
  capabilities: WorkbenchCapabilities,
): WorkbenchSkillRegistryItem[] {
  const skillMap = new Map(capabilities.skills.map((skill) => [skill.id, skill]));

  return (snapshot.selectedSkillIds || []).map((skillId) => {
    const rawSkill = skillMap.get(skillId);
    return buildWorkbenchSkillRegistryItem(rawSkill ? {
      ...rawSkill,
      selected: true,
    } : {
      kind: 'skill',
      id: skillId,
      label: skillDisplayName(skillId, useAppStore.getState().language),
      selected: true,
      mounted: false,
      installState: 'missing',
      description: undefined,
      source: undefined,
      libraryId: undefined,
    });
  });
}

function buildSelectedWorkbenchConnectorRegistryItems(
  snapshot: TurnWorkbenchSnapshot,
  capabilities: WorkbenchCapabilities,
): WorkbenchConnectorRegistryItem[] {
  const connectorMap = new Map(capabilities.connectors.map((connector) => [connector.id, connector]));

  return (snapshot.selectedConnectorIds || []).map((connectorId) => {
    const rawConnector = connectorMap.get(connectorId);
    return buildWorkbenchConnectorRegistryItem(rawConnector ? {
      ...rawConnector,
      selected: true,
    } : {
      kind: 'connector',
      id: connectorId,
      label: connectorId,
      selected: true,
      connected: false,
      readiness: undefined,
      detail: undefined,
      error: undefined,
      checkedAt: undefined,
      actions: undefined,
      capabilities: [],
    });
  });
}

function buildSelectedWorkbenchMcpRegistryItems(
  snapshot: TurnWorkbenchSnapshot,
  capabilities: WorkbenchCapabilities,
): WorkbenchMcpRegistryItem[] {
  const mcpMap = new Map(capabilities.mcpServers.map((server) => [server.id, server]));

  return (snapshot.selectedMcpServerIds || []).map((serverId) => {
    const rawServer = mcpMap.get(serverId);
    return buildWorkbenchMcpRegistryItem(rawServer ? {
      ...rawServer,
      selected: true,
    } : {
      kind: 'mcp',
      id: serverId,
      label: serverId,
      selected: true,
      status: 'disconnected',
      enabled: false,
      transport: 'stdio',
      toolCount: 0,
      resourceCount: 0,
      error: undefined,
    });
  });
}

export function buildSelectedWorkbenchCapabilityRegistryItems(
  snapshot: TurnWorkbenchSnapshot | undefined,
  capabilities: WorkbenchCapabilities,
): WorkbenchCapabilityRegistryItem[] {
  if (!snapshot) {
    return [];
  }

  return [
    ...buildSelectedWorkbenchSkillRegistryItems(snapshot, capabilities),
    ...buildSelectedWorkbenchConnectorRegistryItems(snapshot, capabilities),
    ...buildSelectedWorkbenchMcpRegistryItems(snapshot, capabilities),
  ];
}

export function buildWorkbenchCapabilityRegistry(
  args: BuildWorkbenchCapabilityRegistryArgs,
): WorkbenchCapabilityRegistry {
  const baseCapabilities = buildWorkbenchCapabilities(args);
  return buildWorkbenchCapabilityRegistryFromCapabilities({
    ...baseCapabilities,
    connectors: withMissingConnectors(baseCapabilities.connectors, args.connectorStatuses),
    mcpServers: withMissingMcpServers(baseCapabilities.mcpServers, args.mcpServerStates),
  });
}

export function buildBlockedCapabilityReasonFromRegistryItem(
  capability: WorkbenchCapabilityRegistryItem,
): BlockedCapabilityReason | null {
  if (!capability.blockedReason) {
    return null;
  }

  return {
    kind: capability.kind,
    id: capability.id,
    label: capability.label,
    ...capability.blockedReason,
  };
}
