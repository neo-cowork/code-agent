import { describe, expect, it } from 'vitest';
import {
  buildWorkbenchCapabilityRegistry,
  buildWorkbenchMcpRegistryItem,
  getWorkbenchCapabilityBlockedState,
  type WorkbenchMcpRegistryItem,
} from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import type { WorkbenchMcpCapability } from '../../../src/renderer/hooks/useWorkbenchCapabilities';

describe('buildWorkbenchCapabilityRegistry', () => {
  it('maps raw skill, connector, and MCP state into one lifecycle registry', () => {
    const registry = buildWorkbenchCapabilityRegistry({
      mountedSkills: [
        {
          skillName: 'review-skill',
          libraryId: 'core',
          mountedAt: 1,
          source: 'manual',
        },
      ],
      availableSkills: [
        {
          name: 'review-skill',
          description: 'Review code changes',
          promptContent: '',
          basePath: '/repo/libraries/core/skills/review-skill',
          allowedTools: [],
          disableModelInvocation: false,
          userInvocable: true,
          executionContext: 'inline',
          source: 'library',
        },
        {
          name: 'draft-skill',
          description: 'Draft release notes',
          promptContent: '',
          basePath: '/repo/libraries/community/skills/draft-skill',
          allowedTools: [],
          disableModelInvocation: false,
          userInvocable: true,
          executionContext: 'inline',
          source: 'library',
        },
      ],
      selectedSkillIds: ['draft-skill', 'missing-skill'],
      connectorStatuses: [
        {
          id: 'mail',
          label: 'Mail',
          connected: true,
          detail: 'ready',
          capabilities: ['list_messages'],
        },
        {
          id: 'calendar',
          label: 'Calendar',
          connected: false,
          readiness: 'unchecked',
          detail: 'enabled, not checked',
          actions: ['repair_permissions', 'disconnect', 'remove'],
          capabilities: ['list_events'],
        },
      ],
      selectedConnectorIds: ['calendar'],
      mcpServerStates: [
        {
          config: {
            name: 'github',
            type: 'stdio',
            enabled: true,
          },
          status: 'connected',
          toolCount: 12,
          resourceCount: 3,
        },
        {
          config: {
            name: 'slack',
            type: 'stdio',
            enabled: true,
          },
          status: 'disconnected',
          toolCount: 0,
          resourceCount: 0,
        },
        {
          config: {
            name: 'docs',
            type: 'sse',
            enabled: true,
          },
          status: 'connecting',
          toolCount: 0,
          resourceCount: 0,
        },
      ],
      selectedMcpServerIds: ['slack'],
    });

    expect(registry.skills.find((skill) => skill.id === 'review-skill')).toMatchObject({
      available: true,
      turnReadiness: 'ready',
      autoAllowed: true,
      blocked: false,
      health: 'healthy',
      visibleInWorkbench: true,
      lifecycle: {
        installState: 'installed',
        mountState: 'mounted',
        connectionState: 'not_applicable',
      },
    });

    expect(registry.skills.find((skill) => skill.id === 'draft-skill')).toMatchObject({
      selected: true,
      available: false,
      turnReadiness: 'needs_config',
      autoAllowed: false,
      blocked: true,
      health: 'inactive',
      visibleInWorkbench: true,
      blockedReason: {
        code: 'skill_not_mounted',
        severity: 'warning',
      },
    });

    expect(registry.skills.find((skill) => skill.id === 'missing-skill')).toMatchObject({
      selected: true,
      available: false,
      turnReadiness: 'unsupported',
      autoAllowed: false,
      blocked: true,
      health: 'error',
      blockedReason: {
        code: 'skill_missing',
        severity: 'error',
      },
    });

    expect(registry.connectors.find((connector) => connector.id === 'calendar')).toMatchObject({
      selected: true,
      available: false,
      turnReadiness: 'needs_permission',
      autoAllowed: false,
      blocked: true,
      health: 'degraded',
      visibleInWorkbench: true,
      lifecycle: {
        connectionState: 'lazy',
      },
      actions: ['repair_permissions', 'disconnect', 'remove'],
      blockedReason: {
        code: 'connector_unverified',
        severity: 'warning',
      },
    });

    expect(registry.mcpServers.map((server) => server.id)).toEqual(['github', 'slack', 'docs']);
    expect(registry.mcpServers.find((server) => server.id === 'slack')).toMatchObject({
      selected: true,
      available: false,
      turnReadiness: 'needs_config',
      autoAllowed: false,
      blocked: true,
      health: 'inactive',
      blockedReason: {
        code: 'mcp_disconnected',
        severity: 'warning',
      },
    });
    expect(registry.mcpServers.find((server) => server.id === 'docs')).toMatchObject({
      selected: false,
      available: false,
      turnReadiness: 'needs_config',
      autoAllowed: false,
      blocked: false,
      health: 'degraded',
      lifecycle: {
        installState: 'not_applicable',
        mountState: 'not_applicable',
        connectionState: 'connecting',
      },
    });
  });

  it('keeps high-risk MCP servers out of auto-allowed readiness even when connected', () => {
    const registry = buildWorkbenchCapabilityRegistry({
      mountedSkills: [],
      availableSkills: [],
      selectedSkillIds: [],
      connectorStatuses: [],
      selectedConnectorIds: [],
      mcpServerStates: [
        {
          config: {
            name: 'cua-driver',
            type: 'stdio',
            enabled: true,
          },
          status: 'connected',
          toolCount: 3,
          resourceCount: 0,
        },
      ],
      selectedMcpServerIds: [],
    });

    expect(registry.mcpServers.find((server) => server.id === 'cua-driver')).toMatchObject({
      available: true,
      turnReadiness: 'blocked_high_risk',
      autoAllowed: false,
    });
  });
});

describe('getWorkbenchCapabilityBlockedState (mcp)', () => {
  const buildMcpItem = (overrides: Partial<WorkbenchMcpCapability>): WorkbenchMcpRegistryItem =>
    buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id: 'github',
      label: 'github',
      selected: true,
      status: 'lazy',
      enabled: true,
      transport: 'stdio',
      toolCount: 0,
      resourceCount: 0,
      ...overrides,
    });

  it('says disabled, never lazy-loading, for enabled=false + status=lazy', () => {
    const blocked = getWorkbenchCapabilityBlockedState(buildMcpItem({ enabled: false, status: 'lazy' }));

    expect(blocked).toMatchObject({
      code: 'mcp_disconnected',
      detail: 'github 已停用，本轮不会调用。',
      hint: '在连接器页重新启用后再试。',
      severity: 'warning',
    });
  });

  it('says disabled, never lazy-loading, for enabled=false + status=disconnected', () => {
    const blocked = getWorkbenchCapabilityBlockedState(buildMcpItem({ enabled: false, status: 'disconnected' }));

    expect(blocked).toMatchObject({
      code: 'mcp_disconnected',
      detail: 'github 已停用，本轮不会调用。',
      hint: '在连接器页重新启用后再试。',
      severity: 'warning',
    });
  });

  it('says connects-when-needed for enabled=true + status=lazy', () => {
    const blocked = getWorkbenchCapabilityBlockedState(buildMcpItem({ enabled: true, status: 'lazy' }));

    expect(blocked).toMatchObject({
      code: 'mcp_disconnected',
      detail: 'github 需要时自动连接，目前还没连上。',
      hint: '去 MCP Settings 检查服务状态后再试。',
      severity: 'warning',
    });
  });

  it('keeps the error copy for status=error', () => {
    const blocked = getWorkbenchCapabilityBlockedState(buildMcpItem({ status: 'error' }));

    expect(blocked).toMatchObject({
      code: 'mcp_error',
      detail: 'MCP github 当前状态为 error，本轮不会调用。',
      severity: 'error',
    });
  });

  it('returns no blocked reason for status=connected', () => {
    expect(getWorkbenchCapabilityBlockedState(buildMcpItem({ status: 'connected' }))).toBeUndefined();
  });
});
