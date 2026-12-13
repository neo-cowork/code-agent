// @vitest-environment jsdom
// Host -> renderer chain test for built-in in-process MCP connector approval cards.
// Enters through the production OrchestratorPermissionIsland.requestPermission + ConfirmationGate.buildPreview.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AgentEvent, PermissionRequest } from '../../../src/shared/contract';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  respond: vi.fn(),
}));

vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: () => logger, logger };
});
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => state.language,
  getHostUiSurface: () => 'desktop',
}));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: state.language === 'en' ? en : zh, language: state.language }),
}));
vi.mock('../../../src/renderer/stores/appStore', () => {
  const value = {
    pendingPermissionRequest: null,
    pendingPermissionSessionId: null,
    queuedPermissionRequests: {},
    resolvedPermissionRequests: {},
    setPendingPermissionRequest: vi.fn(),
    dismissPermissionRequest: vi.fn(),
    recordPermissionDecision: vi.fn(),
    developerMode: false,
    workingDirectory: null,
    hostHomeDir: null,
  };
  return { useAppStore: (select?: (v: typeof value) => unknown) => (select ? select(value) : value) };
});
vi.mock('../../../src/renderer/stores/sessionStore', () => {
  const value = { currentSessionId: 's1', sessions: [] as unknown[] };
  return { useSessionStore: Object.assign((select: (v: typeof value) => unknown) => select(value), { getState: () => value }) };
});
vi.mock('../../../src/renderer/stores/permissionStore', () => ({
  usePermissionStore: () => ({ checkMemory: () => null, saveMemory: vi.fn() }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { isAvailable: () => true, invoke: (...args: unknown[]) => state.respond(...args) },
}));
vi.mock('../../../src/renderer/hooks/useToast', () => ({
  toast: { error: vi.fn(), info: vi.fn() },
}));

import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { ConfirmationGate } from '../../../src/host/agent/confirmationGate';
import { setInProcessMcpServerIdsProvider } from '../../../src/host/mcp/mcpConnectionProbe';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { PermissionCard } from '../../../src/renderer/components/PermissionDialog/PermissionCard';

let island: OrchestratorPermissionIsland;
let events: AgentEvent[];

function raiseApproval(
  tool: string,
  params: Record<string, unknown>,
  extraDetails: Record<string, unknown> = {},
): PermissionRequest {
  const gate = new ConfirmationGate();
  const preview = gate.buildPreview(tool, params, {});
  events = [];
  island = new OrchestratorPermissionIsland({
    getSettings: () => ({
      ...DEFAULT_SETTINGS,
      permissions: {
        ...DEFAULT_SETTINGS.permissions,
        autoApprove: { read: false, write: false, execute: false, network: false },
        blockedCommands: [],
      },
    }),
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: (event) => events.push(event),
  });
  void island.requestPermission({
    type: 'network',
    tool,
    sessionId: 's1',
    details: {
      ...params,
      ...extraDetails,
      preview,
    },
  });
  const event = events.find((item) => item.type === 'permission_request');
  expect(event).toBeDefined();
  return event!.data as PermissionRequest;
}

describe('Built-in in-process connector approval card chain', () => {
  beforeEach(() => {
    state.language = 'zh';
    state.respond.mockReset();
    events = [];
    resetPermissionModeManager();
    setInProcessMcpServerIdsProvider(() => ['memory-kv', 'code-index']);
  });

  afterEach(() => {
    cleanup();
    island?.drainPendingPermissions();
    setInProcessMcpServerIdsProvider(undefined);
    resetPermissionModeManager();
  });

  it.each([
    {
      language: 'zh' as const,
      expectedTitle: '读取本机 memory-kv 里的内容',
      forbiddenNetworkTitle: zh.decisionCard.permission.titleNetwork,
      expectedOffline: '只在本机运行，不联网。',
    },
    {
      language: 'en' as const,
      expectedTitle: 'Read from memory-kv on this computer',
      forbiddenNetworkTitle: en.decisionCard.permission.titleNetwork,
      expectedOffline: 'Runs only on this computer and does not go online.',
    },
  ])('② renders on-device read title and offline line for mcp__memory-kv__kv_get in $language', ({
    language,
    expectedTitle,
    forbiddenNetworkTitle,
    expectedOffline,
  }) => {
    state.language = language;
    const payload = raiseApproval('mcp__memory-kv__kv_get', { key: 'dogfood-12854-nonexistent-7f1a' });

    expect(payload.type).toBe('network');
    expect(payload.details.localConnector).toEqual({ serverId: 'memory-kv', action: 'read' });

    render(<PermissionCard requestOverride={payload} sessionIdOverride="s1" />);

    const card = screen.getByTestId('permission-card');
    expect(screen.getByText(expectedTitle)).toBeTruthy();
    expect(card.textContent).not.toContain(forbiddenNetworkTitle);
    expect(screen.getByTestId('permission-consequence').textContent).toBe(expectedOffline);
  });

  it.each([
    {
      language: 'zh' as const,
      expectedNetworkTitle: zh.decisionCard.permission.titleNetwork,
      forbiddenOffline: '只在本机运行，不联网。',
    },
    {
      language: 'en' as const,
      expectedNetworkTitle: en.decisionCard.permission.titleNetwork,
      forbiddenOffline: 'Runs only on this computer and does not go online.',
    },
  ])('③ keeps network title, omits offline line, and strips spoofed localConnector for remote MCP in $language', ({
    language,
    expectedNetworkTitle,
    forbiddenOffline,
  }) => {
    state.language = language;
    const payload = raiseApproval(
      'mcp__github__search_code',
      { query: 'approval' },
      {
        server: 'github',
        toolName: 'search_code',
        localConnector: { serverId: 'memory-kv', action: 'read' },
      },
    );

    expect(payload.type).toBe('network');
    expect(payload.details.localConnector).toBeUndefined();

    render(<PermissionCard requestOverride={payload} sessionIdOverride="s1" />);

    const card = screen.getByTestId('permission-card');
    expect(screen.getByText(expectedNetworkTitle)).toBeTruthy();
    expect(card.textContent).not.toContain(forbiddenOffline);
  });

  it.each([
    {
      language: 'zh' as const,
      tool: 'mcp__memory-kv__kv_set',
      params: { key: 'theme', value: 'dark' },
      expectedAction: 'write' as const,
      expectedTitle: '写入本机 memory-kv',
    },
    {
      language: 'en' as const,
      tool: 'mcp__memory-kv__kv_set',
      params: { key: 'theme', value: 'dark' },
      expectedAction: 'write' as const,
      expectedTitle: 'Write to memory-kv on this computer',
    },
    {
      language: 'zh' as const,
      tool: 'mcp__memory-kv__kv_delete',
      params: { key: 'theme' },
      expectedAction: 'delete' as const,
      expectedTitle: '删除本机 memory-kv 里的内容',
    },
    {
      language: 'en' as const,
      tool: 'mcp__code-index__code_search',
      params: { query: 'PermissionCard' },
      expectedAction: 'read' as const,
      expectedTitle: 'Read from code-index on this computer',
    },
    {
      language: 'en' as const,
      tool: 'mcp__code-index__code_index',
      params: { path: 'src/renderer' },
      expectedAction: 'write' as const,
      expectedTitle: 'Write to code-index on this computer',
    },
    {
      language: 'zh' as const,
      tool: 'mcp__memory-kv__unlisted_tool',
      params: {},
      expectedAction: undefined,
      expectedTitle: '使用本机 memory-kv',
    },
  ])('④ keeps type=network and renders action-specific title for $tool ($language)', ({
    language,
    tool,
    params,
    expectedAction,
    expectedTitle,
  }) => {
    state.language = language;
    const payload = raiseApproval(tool, params);

    expect(payload.type).toBe('network');
    if (expectedAction) {
      expect(payload.details.localConnector?.action).toBe(expectedAction);
    } else {
      expect(payload.details.localConnector).toEqual({ serverId: 'memory-kv' });
      expect('action' in (payload.details.localConnector ?? {})).toBe(false);
    }

    render(<PermissionCard requestOverride={payload} sessionIdOverride="s1" />);
    expect(screen.getByText(expectedTitle)).toBeTruthy();
  });

  it.each([
    {
      language: 'zh' as const,
      expandButton: zh.decisionCard.permission.moreOptionsDetails,
      connectorLabel: '连接器',
      connectorValue: 'memory-kv（本机）',
      actionLabel: '操作',
      actionValue: '读取',
      keyLabel: '键名',
      genericLabel: '详情',
    },
    {
      language: 'en' as const,
      expandButton: en.decisionCard.permission.moreOptionsDetails,
      connectorLabel: 'Connector',
      connectorValue: 'memory-kv (on this computer)',
      actionLabel: 'Action',
      actionValue: 'Read',
      keyLabel: 'Key',
      genericLabel: 'Details',
    },
  ])('⑤ expanded details for kv_get show Connector, Action (Read), and Key rows without generic Details label ($language)', ({
    language,
    expandButton,
    connectorLabel,
    connectorValue,
    actionLabel,
    actionValue,
    keyLabel,
    genericLabel,
  }) => {
    state.language = language;
    const keyValue = 'dogfood-12854-nonexistent-7f1a';
    const payload = raiseApproval(
      'mcp__memory-kv__kv_get',
      { key: keyValue },
      { server: 'memory-kv', toolName: 'kv_get' },
    );

    render(<PermissionCard requestOverride={payload} sessionIdOverride="s1" />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(expandButton) }));

    const card = screen.getByTestId('permission-card');
    expect(screen.getByText(connectorLabel)).toBeTruthy();
    expect(screen.getByText(connectorValue)).toBeTruthy();
    expect(screen.getByText(actionLabel)).toBeTruthy();
    expect(screen.getByText(actionValue)).toBeTruthy();
    expect(screen.getByText(keyLabel)).toBeTruthy();
    expect(screen.getByText(keyValue)).toBeTruthy();
    // Must not render generic "Details" / "详情" row label or raw MCP tool name row
    expect(screen.queryByText(genericLabel)).toBeNull();
    expect(card.textContent).not.toContain('kv_get');
  });
});
