// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchMcpRegistryItem } from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import { getWorkbenchCapabilityQuickActions } from '../../../src/renderer/utils/workbenchQuickActions';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const { mockLanguage, mockRunQuickAction, mockUseInChat } = vi.hoisted(() => ({
  mockLanguage: { value: 'zh' as 'zh' | 'en' },
  mockRunQuickAction: vi.fn(),
  mockUseInChat: vi.fn(),
}));

const invalidTokenError = [
  'Streamable HTTP error: Error POSTing to endpoint:',
  '{"error":"invalid_token","error_description":"Authentication failed. The provided bearer token is invalid, expired, or no longer recognized by the server."}',
].join(' ');

const connectedGithubServer: WorkbenchMcpRegistryItem = {
  kind: 'mcp' as const,
  key: 'mcp:github',
  id: 'github',
  label: 'github',
  selected: false,
  status: 'connected' as const,
  enabled: true,
  transport: 'stdio',
  toolCount: 12,
  resourceCount: 3,
  available: true,
  turnReadiness: 'ready' as const,
  autoAllowed: true,
  blocked: false,
  visibleInWorkbench: true,
  health: 'healthy' as const,
  lifecycle: {
    installState: 'not_applicable' as const,
    mountState: 'not_applicable' as const,
    connectionState: 'connected' as const,
  },
};

const makeConnectedServer = (
  id: string,
  transport: WorkbenchMcpRegistryItem['transport'] = 'stdio',
): WorkbenchMcpRegistryItem => ({
  ...connectedGithubServer,
  key: `mcp:${id}`,
  id,
  label: id,
  transport,
});

let mcpServers: WorkbenchMcpRegistryItem[] = [
  connectedGithubServer,
];
let mcpStatus: { connectedServers: string[]; toolCount: number; resourceCount: number } | null = {
  connectedServers: ['github'],
  toolCount: 12,
  resourceCount: 3,
};
let authIsAdmin = true;

const authErrorTavilyServer: WorkbenchMcpRegistryItem = {
  kind: 'mcp' as const,
  key: 'mcp:tavily',
  id: 'tavily',
  label: 'tavily',
  selected: false,
  status: 'error' as const,
  enabled: true,
  transport: 'stdio',
  toolCount: 0,
  resourceCount: 0,
  error: invalidTokenError,
  available: false,
  turnReadiness: 'needs_config' as const,
  autoAllowed: false,
  blocked: false,
  visibleInWorkbench: true,
  health: 'error' as const,
  lifecycle: {
    installState: 'not_applicable' as const,
    mountState: 'not_applicable' as const,
    connectionState: 'error' as const,
  },
};

const disconnectedSlackServer: WorkbenchMcpRegistryItem = {
  kind: 'mcp' as const,
  key: 'mcp:slack',
  id: 'slack',
  label: 'slack',
  selected: false,
  status: 'disconnected' as const,
  enabled: true,
  transport: 'stdio',
  toolCount: 0,
  resourceCount: 0,
  available: false,
  turnReadiness: 'needs_config' as const,
  autoAllowed: false,
  blocked: false,
  visibleInWorkbench: true,
  health: 'inactive' as const,
  lifecycle: {
    installState: 'not_applicable' as const,
    mountState: 'not_applicable' as const,
    connectionState: 'disconnected' as const,
  },
};

const lazySlackServer: WorkbenchMcpRegistryItem = {
  ...disconnectedSlackServer,
  status: 'lazy' as const,
  description: '搜索 Slack 消息和频道',
  health: 'degraded' as const,
  lifecycle: {
    ...disconnectedSlackServer.lifecycle,
    connectionState: 'lazy' as const,
  },
};

const disabledSlackServer: WorkbenchMcpRegistryItem = {
  ...disconnectedSlackServer,
  key: 'mcp:disabled-slack',
  id: 'disabled-slack',
  label: 'disabled-slack',
  enabled: false,
  description: '在需要时搜索团队消息',
};

const oauthNotionServer: WorkbenchMcpRegistryItem = {
  kind: 'mcp' as const,
  key: 'mcp:notion',
  id: 'notion',
  label: 'notion',
  selected: false,
  status: 'connected' as const,
  enabled: true,
  transport: 'http-streamable',
  toolCount: 2,
  resourceCount: 1,
  authMode: 'oauth',
  hasOAuthTokens: true,
  available: true,
  turnReadiness: 'ready' as const,
  autoAllowed: true,
  blocked: false,
  visibleInWorkbench: true,
  health: 'healthy' as const,
  lifecycle: {
    installState: 'not_applicable' as const,
    mountState: 'not_applicable' as const,
    connectionState: 'connected' as const,
  },
};

const localFilesystemServer: WorkbenchMcpRegistryItem = {
  ...disconnectedSlackServer,
  key: 'mcp:filesystem',
  id: 'filesystem',
  label: 'filesystem',
};

const cuaDriverServer: WorkbenchMcpRegistryItem = {
  ...disconnectedSlackServer,
  key: 'mcp:cua-driver',
  id: 'cua-driver',
  label: 'cua-driver',
};

const argusServer: WorkbenchMcpRegistryItem = {
  ...disconnectedSlackServer,
  key: 'mcp:argus',
  id: 'argus',
  label: 'argus',
};

const mockDomainInvoke = vi.fn();

const serverStates = [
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
];

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({
      t: mockLanguage.value === 'en' ? en : zh,
      language: mockLanguage.value,
    }),
  };
});

vi.mock('../../../src/renderer/hooks/useMcpStatus', () => ({
  requestMcpStatusReload: vi.fn(),
  useMcpStatus: () => ({
    status: mcpStatus,
    serverStates,
    isLoading: false,
    reload: vi.fn(),
  }),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({
    items: mcpServers,
    skills: [],
    connectors: [],
    mcpServers,
  }),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchInsights', () => ({
  useWorkbenchInsights: () => ({
    capabilities: {
      skills: [],
      connectors: [],
      mcpServers: [],
    },
    invocationSummary: {
      skills: {},
      connectors: {},
      mcpServers: {},
    },
    references: [],
    history: [
      {
        kind: 'mcp',
        id: 'github',
        label: 'github',
        count: 2,
        lastUsed: 100,
        topActions: [{ label: 'search_code', count: 2 }],
      },
    ],
    connectorHistory: [],
    mcpHistory: [],
    skillHistory: [],
  }),
}));

vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityQuickActionRunner', () => ({
  useWorkbenchCapabilityQuickActionRunner: () => ({
    runningActionKey: null,
    actionErrors: {},
    completedActions: {},
    runQuickAction: mockRunQuickAction,
  }),
}));

vi.mock('../../../src/renderer/hooks/useConnectorInChat', () => ({
  useConnectorInChat: () => mockUseInChat,
}));

vi.mock('../../../src/renderer/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { isAdmin: boolean } }) => unknown) => selector({
    user: { isAdmin: authIsAdmin },
  }),
}));

vi.mock('../../../src/renderer/utils/platform', () => ({
  isWebMode: () => false,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: async (...args: unknown[]) => {
      if (args[0] !== IPC_DOMAINS.MCP) return { codex: {} };
      const response = await mockDomainInvoke(...args);
      if (!response.success) throw new Error(response.error?.message);
      return response.data;
    },
  },
}));

vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({
  WebModeBanner: () => null,
}));

vi.mock('../../../src/renderer/components/features/settings/sections/localBridge', () => ({
  LocalBridgeSection: () => React.createElement('div', null, 'LocalBridge'),
}));

vi.mock('../../../src/renderer/components/features/settings/sections', () => ({
  NativeConnectorsSection: (props: { presentation?: 'diagnostic' | 'grid' }) => React.createElement(
    'div',
    { 'data-testid': props.presentation === 'grid' ? 'mock-native-grid' : 'mock-native-diagnostics' },
    props.presentation === 'grid' ? 'NativeConnectorCards' : 'NativeConnectorsDiagnostics',
  ),
  SaaSConnectorsSection: () => React.createElement('div', { 'data-testid': 'mock-saas-card' }, 'SaaSConnectorCard'),
  MailboxConnectorCard: () => React.createElement('div', { 'data-testid': 'mailbox-connector-card' }, 'MailboxCard'),
}));

vi.mock('../../../src/renderer/components/features/settings/McpServerEditor', () => ({
  McpServerEditor: (props: {
    isOpen: boolean;
    initialConfig?: { name?: string; auth?: 'oauth' };
    onSave: (
      config: { name: string; type: 'stdio'; command: string },
      secrets?: { secretEnvKeys: string[]; secretHeaderKeys: string[] },
    ) => void;
  }) => props.isOpen
    ? React.createElement(
      'div',
      null,
      React.createElement('span', null, `mock-editor-initial-${props.initialConfig?.name ?? 'none'}`),
      React.createElement('span', null, `mock-editor-auth-${props.initialConfig?.auth ?? 'none'}`),
      React.createElement(
        'button',
        {
          type: 'button',
          onClick: () => props.onSave(
            { name: 'secret-server', type: 'stdio', command: 'node' },
            { secretEnvKeys: ['X'], secretHeaderKeys: [] },
          ),
        },
        'mock-save-secret-server',
      ),
    )
    : null,
}));

vi.mock('../../../src/renderer/components/features/settings/tabs/McpDiscoverTab', () => ({
  McpDiscoverTab: (props: {
    onAdd: (entry: {
      id: string;
      name: string;
      description: string;
      category: string;
      builtin: boolean;
      connection: { type: 'http'; url: string; auth: 'oauth' };
    }) => void;
  }) => React.createElement(
    'button',
    {
      type: 'button',
      onClick: () => props.onAdd({
        id: 'quick-server',
        name: 'Quick Server',
        description: 'Quick server fixture',
        category: 'dev-tools',
        builtin: false,
        connection: { type: 'http', url: 'https://mcp.example.test/mcp', auth: 'oauth' },
      }),
    },
    React.createElement('span', { 'data-testid': 'mock-shelf-card' }, 'mock-add-entry'),
  ),
}));

import { MCPSettings, getMcpTrustSummary } from '../../../src/renderer/components/features/settings/tabs/MCPSettings';

describe('MCPSettings status', () => {
  const mcpText = zh.settings.mcp;
  const getConnectedCards = () => screen.getAllByTestId(/^mcp-connector-card-/).filter((card) => (
    within(card).queryByText(mcpText.grid.cardStatus.connected, { exact: true }) !== null
  ));
  const expectManagementCount = (expected: string) => {
    const label = screen.getAllByText(mcpText.management.stats.overview.label)
      .find((element) => element.tagName === 'DIV');
    const cell = label?.parentElement;
    expect(cell).not.toBeNull();
    expect(within(cell!).getByText(expected)).toBeTruthy();
  };

  beforeEach(() => {
    mcpServers = [connectedGithubServer];
    mcpStatus = { connectedServers: ['github'], toolCount: 12, resourceCount: 3 };
    authIsAdmin = true;
    mockDomainInvoke.mockResolvedValue({ success: true, data: { success: true } });
    mockRunQuickAction.mockReset();
    mockUseInChat.mockReset();
    (window as unknown as { domainAPI?: { invoke: typeof mockDomainInvoke } }).domainAPI = {
      invoke: mockDomainInvoke,
    };
  });

  afterEach(() => {
    cleanup();
    mockLanguage.value = 'zh';
    delete (window as unknown as { domainAPI?: unknown }).domainAPI;
    mockDomainInvoke.mockReset();
  });

  it('renders overall MCP status and server list from the shared MCP hook', () => {
    render(React.createElement(MCPSettings));
    const html = document.body.innerHTML;

    expect(screen.getByRole('img', { name: 'GitHub' })).toBeTruthy();
    expect(html).toContain(mcpText.management.stats.overview.label);
    expect(html).toContain('github');
    expect(html).toContain(`12 ${mcpText.trustSummary.toolUnit}`);
    expect(html).toContain(`3 ${mcpText.trustSummary.resourceUnit}`);
    expect(html).toContain(mcpText.trustSummary.approvalNotice);
    expect(html).toContain('查看 GitHub 详情');
    expect(html).not.toContain('Alma');
  });

  it('keeps connector card status in one badge and removes transport and lazy-load jargon from card DOM', () => {
    mcpServers = [
      { ...connectedGithubServer, description: '浏览代码仓库和议题' },
      lazySlackServer,
      disabledSlackServer,
    ];

    render(React.createElement(MCPSettings));

    const expectedStatuses = [
      ['github', mcpText.grid.cardStatus.connected],
      ['slack', mcpText.grid.cardStatus.connectsWhenNeeded],
      ['disabled-slack', mcpText.grid.cardStatus.disabled],
    ] as const;
    for (const [serverId, expectedStatus] of expectedStatuses) {
      const card = screen.getByTestId(`mcp-connector-card-${serverId}`);
      expect(card.textContent?.split(expectedStatus).length).toBe(2);
      expect(card.textContent).not.toMatch(/transport:|http-streamable|stdio|懒加载|lazy[- ]?load/i);
      expect(card.getAttribute('title')).not.toMatch(/transport:|http-streamable|stdio|status:|状态:/i);
    }
    expect(screen.getByTestId('mcp-connector-card-slack').textContent).toContain('搜索 Slack 消息和频道');
    expect(screen.getByText('已连接 1/3 个连接器')).toBeTruthy();
  });

  it('counts connected cards instead of host connectedServers and reuses the count in management', () => {
    mcpStatus = { connectedServers: ['deepwiki'], toolCount: 12, resourceCount: 3 };
    mcpServers = [
      makeConnectedServer('deepwiki', 'http-streamable'),
      makeConnectedServer('memory-kv', 'in-process'),
      makeConnectedServer('code-index'),
    ];

    render(React.createElement(MCPSettings));

    const connectedCards = getConnectedCards();
    expect(connectedCards).toHaveLength(3);
    expect(screen.getByText(`已连接 ${connectedCards.length}/3 个连接器`)).toBeTruthy();
    expectManagementCount('3/3');
  });

  it('uses card lifecycle states when host status reports more connected servers', () => {
    const memoryKv = makeConnectedServer('memory-kv', 'in-process');
    const codeIndex = makeConnectedServer('code-index');
    mcpStatus = { connectedServers: ['deepwiki', 'memory-kv', 'code-index'], toolCount: 12, resourceCount: 3 };
    mcpServers = [
      makeConnectedServer('deepwiki', 'http-streamable'),
      {
        ...memoryKv,
        status: 'error',
        lifecycle: { ...memoryKv.lifecycle, connectionState: 'error' },
      },
      {
        ...codeIndex,
        status: 'lazy',
        lifecycle: { ...codeIndex.lifecycle, connectionState: 'lazy' },
      },
    ];

    render(React.createElement(MCPSettings));

    expect(getConnectedCards()).toHaveLength(1);
    expect(screen.getByText('已连接 1/3 个连接器')).toBeTruthy();
    expectManagementCount('1/3');
  });

  it('treats a disabled server with connected lifecycle as not connected: no count, no disconnect button, badge disabled', () => {
    mcpServers = [
      makeConnectedServer('deepwiki', 'http-streamable'),
      { ...makeConnectedServer('memory-kv', 'in-process'), enabled: false },
    ];

    render(React.createElement(MCPSettings));

    const disabledCard = screen.getByTestId('mcp-connector-card-memory-kv');
    expect(within(disabledCard).getByText(mcpText.grid.cardStatus.disabled, { exact: true })).toBeTruthy();
    expect(screen.queryByTestId('mcp-card-action-memory-kv')).toBeNull();
    expect(screen.queryByTestId('mcp-use-in-chat-memory-kv')).toBeNull();
    expect(screen.getByTestId('mcp-card-action-deepwiki')).toBeTruthy();
    expect(getConnectedCards()).toHaveLength(1);
    expect(screen.getByText('已连接 1/2 个连接器')).toBeTruthy();
  });

  it('diagnostics row matches the card: disabled-but-connected shows grey dot, grey badge and no counts', () => {
    mcpServers = [
      connectedGithubServer,
      { ...makeConnectedServer('memory-kv', 'in-process'), enabled: false },
    ];

    render(React.createElement(MCPSettings));

    // enabled + connected：诊断行绿点、绿色徽章、已加载计数
    const githubDot = screen.getByTestId('mcp-diagnostic-status-dot-github');
    const githubCells = githubDot.closest('tr')!.querySelectorAll('td');
    expect(githubDot.className).toContain('bg-mark-success');
    expect(githubCells[1].querySelector('span')!.className).toContain('text-badge-success');
    expect(githubCells[3].textContent).toContain(`12 ${mcpText.trustSummary.toolUnit}`);
    expect(githubCells[3].textContent).toContain(`3 ${mcpText.trustSummary.resourceUnit}`);

    // disabled + connected：同一判据下灰点、灰色徽章、计数位为破折号，与卡片徽章（已禁用）同判
    const disabledDot = screen.getByTestId('mcp-diagnostic-status-dot-memory-kv');
    const disabledCells = disabledDot.closest('tr')!.querySelectorAll('td');
    expect(disabledDot.className).not.toContain('bg-mark-success');
    expect(disabledDot.className).toContain('bg-zinc-600');
    expect(disabledCells[1].querySelector('span')!.className).not.toContain('text-badge-success');
    expect(disabledCells[3].textContent).toBe('—');
    expect(within(screen.getByTestId('mcp-connector-card-memory-kv'))
      .getByText(mcpText.grid.cardStatus.disabled, { exact: true })).toBeTruthy();
  });

  it.each([
    ['en', 1, 1, '1 tool/1 resource'],
    ['en', 2, 1, '2 tools/1 resource'],
    ['en', 1, 0, '1 tool/0 resources'],
    ['en', 26, 2, '26 tools/2 resources'],
    ['zh', 1, 1, '1 工具/1 资源'],
    ['zh', 26, 2, '26 工具/2 资源'],
  ] as const)('runtime status row in %s counts %i tools and %i resources as "%s"', (language, toolCount, resourceCount, expected) => {
    mockLanguage.value = language;
    mcpServers = [{ ...connectedGithubServer, toolCount, resourceCount }];

    render(React.createElement(MCPSettings));

    expect(screen.getByTestId('mcp-diagnostic-row-github').querySelectorAll('td')[3].textContent).toBe(expected);
  });

  it.each([
    ['en', 0, '1/1 enabled · 0 need attention'],
    ['en', 1, '2/2 enabled · 1 needs attention'],
    ['en', 2, '3/3 enabled · 2 need attention'],
    ['zh', 1, '2/2 已启用 · 1 个需要处理'],
  ] as const)('runtime status summary in %s agrees with %i servers needing attention', (language, attention, expected) => {
    mockLanguage.value = language;
    mcpServers = [connectedGithubServer, disconnectedSlackServer, authErrorTavilyServer].slice(0, attention + 1);

    render(React.createElement(MCPSettings));

    expect(screen.getByText(expected)).toBeTruthy();
  });

  it('a card switched to installing (connecting) is neither counted nor shown connected', async () => {
    mockDomainInvoke.mockImplementation(() => new Promise(() => {}));
    mcpServers = [
      makeConnectedServer('deepwiki', 'http-streamable'),
      { ...makeConnectedServer('memory-kv', 'in-process'), enabled: false },
    ];

    render(React.createElement(MCPSettings));
    const card = screen.getByTestId('mcp-connector-card-memory-kv');
    fireEvent.click(within(card).getByRole('switch'));

    await waitFor(() => {
      expect(within(screen.getByTestId('mcp-connector-card-memory-kv')).getByText(mcpText.grid.cardStatus.connecting, { exact: true })).toBeTruthy();
    });
    expect(screen.queryByTestId('mcp-card-action-memory-kv')).toBeNull();
    expect(getConnectedCards()).toHaveLength(1);
    expect(screen.getByText('已连接 1/2 个连接器')).toBeTruthy();
  });

  it('waits for browser sign-in, offers a retry when it ends, and shows tools when connected', async () => {
    mcpServers = [{
      ...oauthNotionServer,
      enabled: false,
      status: 'disconnected',
      lifecycle: { ...oauthNotionServer.lifecycle, connectionState: 'disconnected' },
    }];
    let finish!: (response: unknown) => void;
    mockDomainInvoke.mockImplementation(async (_domain, action) => {
      if (action === 'setServerEnabled') return new Promise((resolve) => { finish = resolve; });
      return { success: true };
    });
    const { rerender } = render(React.createElement(MCPSettings));
    const card = within(screen.getByTestId('mcp-connector-card-notion'));
    const enableSwitch = card.getByRole('switch');
    act(() => {
      enableSwitch.click();
      enableSwitch.click();
    });
    expect(mockDomainInvoke.mock.calls.filter(([, action]) => action === 'setServerEnabled')).toHaveLength(1);
    expect(card.getByText(mcpText.management.enableSignInWaiting)).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: mcpText.management.cancelInstall }));
    expect(mockDomainInvoke).toHaveBeenCalledWith(
      IPC_DOMAINS.MCP, 'cancelServerInstall', { serverName: 'notion' },
    );

    finish({ success: true, data: { status: 'authorization_not_completed' } });
    expect(await card.findByText(mcpText.management.enableSignInIncomplete)).toBeTruthy();
    expect(card.getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(card.queryByText(/Unauthorized|oauth-authorization-required/)).toBeNull();
    mockDomainInvoke.mockResolvedValueOnce({ success: true, data: { status: 'connected' } });
    fireEvent.click(card.getByRole('button', { name: mcpText.management.enableSignInRetry }));
    expect(mockDomainInvoke).toHaveBeenLastCalledWith(
      IPC_DOMAINS.MCP, 'setServerEnabled', { serverName: 'notion', enabled: true },
    );

    mcpServers = [{ ...oauthNotionServer, toolCount: 1 }];
    rerender(React.createElement(MCPSettings));
    await waitFor(() => expect(card.getByText(mcpText.management.enabledToolCountOne)).toBeTruthy());
    expect(card.getByText(mcpText.grid.cardStatus.connected, { exact: true })).toBeTruthy();
    expect(card.queryByText(mcpText.management.enableSignInIncomplete)).toBeNull();
  });

  it('counts connected cards when host status is null', () => {
    mcpStatus = null;
    mcpServers = [
      makeConnectedServer('deepwiki', 'http-streamable'),
      makeConnectedServer('memory-kv', 'in-process'),
      makeConnectedServer('code-index'),
    ];

    render(React.createElement(MCPSettings));

    expect(getConnectedCards()).toHaveLength(3);
    expect(screen.getByText('已连接 3/3 个连接器')).toBeTruthy();
    expectManagementCount('3/3');
  });

  it.each([
    ['en', 'in-process services the host list omits', ['deepwiki'], 3],
    ['zh', 'in-process services the host list omits', ['deepwiki'], 3],
    ['en', 'no in-process services', ['deepwiki', 'context7'], 2],
    ['zh', 'no in-process services', ['deepwiki', 'context7'], 2],
  ] as const)('runtime status in %s shows one connected total above and below with %s', (language, _setup, hostList, expected) => {
    const text = (language === 'en' ? en : zh).settings.mcp;
    const cellValue = (label: string, scope: HTMLElement = document.body) => {
      const cell = within(scope).getAllByText(label, { exact: true }).find((element) => element.tagName === 'DIV')?.parentElement;
      expect(cell).toBeTruthy();
      return cell!.children[label === text.management.stats.overview.label ? 1 : 0].textContent;
    };
    // 下方概览卡：经「已连接服务器」标签定位，读同一张卡里的数字。
    const lowerCard = () => screen.getByText(text.diagnostics.connectedServers, { exact: true }).closest('.rounded-lg') as HTMLElement;
    mockLanguage.value = language;
    mcpStatus = { connectedServers: [...hostList], toolCount: 41, resourceCount: 17 };
    mcpServers = expected === 3
      ? [makeConnectedServer('deepwiki', 'http-streamable'), makeConnectedServer('memory-kv', 'in-process'), makeConnectedServer('code-index', 'in-process'), disconnectedSlackServer]
      : [makeConnectedServer('deepwiki', 'http-streamable'), makeConnectedServer('context7', 'http-streamable'), disconnectedSlackServer];

    render(React.createElement(MCPSettings));

    const connectedRows = screen.getAllByTestId(/^mcp-diagnostic-status-dot-/)
      .filter((dot) => dot.className.includes('bg-mark-success'));
    expect(connectedRows).toHaveLength(expected);
    expect(cellValue(text.management.stats.overview.label)).toBe(`${connectedRows.length}/${mcpServers.length}`);
    expect(cellValue(text.diagnostics.connectedServers, lowerCard())).toBe(String(connectedRows.length));
    expect(cellValue(text.diagnostics.availableTools, lowerCard())).toBe('41');
    expect(cellValue(text.diagnostics.availableResources, lowerCard())).toBe('17');
  });

  it('uses visible cards for the grid total and all servers for management', () => {
    mcpStatus = { connectedServers: ['deepwiki'], toolCount: 12, resourceCount: 3 };
    mcpServers = [
      makeConnectedServer('deepwiki', 'http-streamable'),
      makeConnectedServer('memory-kv', 'in-process'),
      makeConnectedServer('code-index'),
      makeConnectedServer('lark'),
    ];

    render(React.createElement(MCPSettings));

    expect(screen.queryByTestId('mcp-connector-card-lark')).toBeNull();
    expect(getConnectedCards()).toHaveLength(3);
    expect(screen.getByText('已连接 3/3 个连接器')).toBeTruthy();
    expectManagementCount('4/4');
  });

  it('summarizes MCP trust boundaries without exposing token values', () => {
    expect(getMcpTrustSummary(connectedGithubServer)).toContain(mcpText.trustSummary.authMaskedHint);
    expect(getMcpTrustSummary(authErrorTavilyServer)).toContain(mcpText.trustSummary.authReauthorizeHint);
  });

  it('trust summary 对空值字段做省略，绝不拼出裸 undefined', () => {
    const unknownTransportServer = {
      ...disconnectedSlackServer,
      transport: undefined,
    } as unknown as WorkbenchMcpRegistryItem;

    const summary = getMcpTrustSummary(unknownTransportServer);
    expect(summary).not.toContain('undefined');
    expect(summary).not.toContain('null');
    // 未连接时不存在计数，摘要里也不该有计数段
    expect(summary).not.toContain(mcpText.trustSummary.toolUnit);
  });

  it('transport 未知的服务器行内不出现裸 undefined 文案', () => {
    const unknownTransportServer = {
      ...connectedGithubServer,
      transport: undefined,
    } as unknown as WorkbenchMcpRegistryItem;
    mcpServers = [unknownTransportServer];

    render(React.createElement(MCPSettings));

    expect(document.body.innerHTML).not.toContain('undefined');
  });

  it('moves reauthorization into the detail sheet for invalid MCP bearer tokens', () => {
    mcpServers = [authErrorTavilyServer];

    render(React.createElement(MCPSettings));
    const html = document.body.innerHTML;

    // 行尾只剩开关 + 详情：重连/重新授权不再铺在行上
    expect(html).not.toContain(mcpText.management.reconnect);
    expect(html).not.toContain(`>${mcpText.management.reauthorize}<`);
    expect(html).toContain('需要重新连接账号；停用后内置搜索仍可使用。');

    const sheetActions = getWorkbenchCapabilityQuickActions(authErrorTavilyServer, {
      includeUnselected: true,
    });
    expect(sheetActions).toEqual([
      { kind: 'open_mcp_settings', label: '重新授权', emphasis: 'primary' },
    ]);
  });

  it('hides counts and moves reconnect into the detail sheet for non-auth disconnections', () => {
    mcpServers = [disconnectedSlackServer];

    render(React.createElement(MCPSettings));
    const html = document.body.innerHTML;

    // 未加载过就不存在计数：不显示误导性的「0 工具 / 0 资源」
    expect(html).not.toContain(`0 ${mcpText.trustSummary.toolUnit}`);
    expect(html).not.toContain(`0 ${mcpText.trustSummary.resourceUnit}`);
    expect(html).not.toContain(mcpText.management.reconnect);
    expect(html).not.toContain(mcpText.management.reauthorize);
    expect(screen.queryByRole('img')).toBeNull();

    const sheetActions = getWorkbenchCapabilityQuickActions(disconnectedSlackServer, {
      includeUnselected: true,
    });
    expect(sheetActions.map((action) => action.kind)).toEqual(['retry_mcp', 'open_mcp_settings']);
  });

  it('安保样板文案全页只出现一次（页面级说明），不逐行重复', () => {
    mcpServers = [connectedGithubServer, disconnectedSlackServer, oauthNotionServer];

    render(React.createElement(MCPSettings));
    const html = document.body.innerHTML;

    expect(html.split(mcpText.trustSummary.approvalNotice).length - 1).toBe(1);
    expect(html.split(mcpText.trustSummary.authMaskedHint).length - 1).toBe(1);
    expect(screen.getByTestId('mcp-trust-summary-note').textContent)
      .not.toMatch(/destructive|openWorld|masked|OAuth|token/i);
    expect([
      ...Object.values(zh.settings.mcp.trustSummary),
      ...Object.values(en.settings.mcp.trustSummary),
    ].join(' ')).not.toMatch(/destructive|openWorld|masked|OAuth|token/i);
  });

  it('formats the connected summary without MCP or a device classifier in either language', () => {
    const zhGrid = zh.settings.mcp.grid;
    const enGrid = en.settings.mcp.grid;
    expect(`${zhGrid.connectedSummaryPrefix}1${zhGrid.connectedSummaryMiddle}15${zhGrid.connectedSummarySuffix}`)
      .toBe('已连接 1/15 个连接器');
    expect(`${enGrid.connectedSummaryPrefix}1${enGrid.connectedSummaryMiddle}15${enGrid.connectedSummarySuffix}`)
      .toBe('Connected 1 of 15');
  });

  it('行尾统一为开关 + 详情入口；开关调用 setServerEnabled', async () => {
    mcpServers = [disconnectedSlackServer];

    render(React.createElement(MCPSettings));
    // slack fixture 当前 enabled=true，拨动开关即禁用
    fireEvent.click(screen.getAllByRole('switch', {
      name: `${mcpText.management.disable} slack`,
    })[0]);

    await waitFor(() => {
      expect(mockDomainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.MCP,
        'setServerEnabled',
        { serverName: 'slack', enabled: false },
      );
    });
  });

  it('已配置服务与发现货架分区显示，状态点绿=connected、灰=其他态', () => {
    mcpServers = [connectedGithubServer, disconnectedSlackServer];

    render(React.createElement(MCPSettings));

    // 主视图仍同时可达已配置卡与待连接目录，但分区承载，不再混排。
    expect(screen.getByText('mock-add-entry')).toBeTruthy();

    const githubDot = screen.getByTestId('mcp-server-status-dot-github');
    const slackDot = screen.getByTestId('mcp-server-status-dot-slack');
    const githubLogo = screen.getByTestId('connector-logo-github');
    expect(githubDot.className).toContain('bg-mark-success');
    expect(slackDot.className).toContain('bg-zinc-600');
    expect(githubLogo.parentElement?.className).toContain('h-7');
    expect(githubLogo.parentElement?.className).toContain('w-7');
    expect(screen.queryByText(mcpText.tabs.discover)).toBeNull();
    expect(screen.queryByText((content) => content.startsWith(mcpText.tabs.connectedPrefix))).toBeNull();
  });

  it('renders four user-facing sections and keeps the discovery shelf separate', () => {
    render(React.createElement(MCPSettings));

    expect(within(screen.getByTestId('connector-section-saas')).getByTestId('mock-saas-card')).toBeTruthy();
    expect(within(screen.getByTestId('connector-section-external')).getByTestId('mcp-connector-card-github')).toBeTruthy();
    expect(within(screen.getByTestId('connector-section-local')).getByTestId('mock-native-grid')).toBeTruthy();
    expect(within(screen.getByTestId('connector-section-shelf')).getByTestId('mock-shelf-card')).toBeTruthy();
    expect(within(screen.getByTestId('connector-section-external')).queryByTestId('mock-shelf-card')).toBeNull();
  });

  it('groups local MCP services and shows Computer Use once with a typed risk tier', () => {
    mcpServers = [connectedGithubServer, localFilesystemServer, argusServer, cuaDriverServer];

    render(React.createElement(MCPSettings));

    const external = screen.getByTestId('connector-section-external');
    const local = screen.getByTestId('connector-section-local');
    expect(within(external).getByTestId('mcp-connector-card-github')).toBeTruthy();
    expect(within(local).getByTestId('mcp-connector-card-filesystem')).toBeTruthy();
    expect(within(local).getByTestId('mcp-connector-card-cua-driver')).toBeTruthy();
    expect(within(local).queryByTestId('mcp-connector-card-argus')).toBeNull();
    expect(within(local).getByText(mcpText.grid.sections.local.computerUseTitle)).toBeTruthy();
    expect(within(local).getByTestId('mcp-risk-tier-cua-driver').textContent).toBe(mcpText.grid.riskLabels.high);
  });

  it('falls back to the argus Computer Use service when cua-driver is not registered', () => {
    mcpServers = [argusServer];

    render(React.createElement(MCPSettings));

    const local = screen.getByTestId('connector-section-local');
    expect(within(local).getByTestId('mcp-connector-card-argus')).toBeTruthy();
    expect(within(local).getByText(mcpText.grid.sections.local.computerUseTitle)).toBeTruthy();
    expect(within(local).getByTestId('mcp-risk-tier-argus').textContent).toBe(mcpText.grid.riskLabels.high);
  });

  it('connected: renders use-in-chat and routes the exact MCP server id', () => {
    mcpServers = [connectedGithubServer];
    render(React.createElement(MCPSettings));

    const useButton = screen.getByTestId('mcp-use-in-chat-github');
    expect(useButton.textContent).toBe(mcpText.management.useInChat);
    fireEvent.click(useButton);

    expect(mockUseInChat).toHaveBeenCalledOnce();
    expect(mockUseInChat).toHaveBeenCalledWith({ kind: 'mcp', id: 'github' });
  });

  it('not connected: does not render use-in-chat', () => {
    mcpServers = [disconnectedSlackServer];
    render(React.createElement(MCPSettings));

    expect(screen.queryByTestId('mcp-use-in-chat-slack')).toBeNull();
  });

  it('connected: confirms the top-right disconnect icon before disabling the MCP server', async () => {
    mcpServers = [connectedGithubServer];
    render(React.createElement(MCPSettings));

    fireEvent.click(screen.getByTestId('mcp-card-action-github'));
    expect(screen.getByText(mcpText.management.disconnectConfirmTitle)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: mcpText.management.disconnect }));

    await waitFor(() => {
      expect(mockDomainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.MCP,
        'setServerEnabled',
        { serverName: 'github', enabled: false },
      );
    });
  });

  it('shows OAuth authorization status only for OAuth servers; sign-out lives in the detail sheet', () => {
    mcpServers = [oauthNotionServer, connectedGithubServer];

    render(React.createElement(MCPSettings));
    const html = document.body.innerHTML;

    expect(html).toContain(mcpText.management.oauthStatusLabel);
    expect(html).toContain(mcpText.management.oauthAuthorized);
    // 退出授权从行上收纳进详情弹层
    expect(html).not.toContain(mcpText.management.signOut);

    const sheetActions = getWorkbenchCapabilityQuickActions(oauthNotionServer, {
      includeUnselected: true,
    });
    expect(sheetActions).toEqual([
      { kind: 'sign_out_mcp', label: '退出授权', emphasis: 'secondary' },
    ]);
    expect(getWorkbenchCapabilityQuickActions(connectedGithubServer, {
      includeUnselected: true,
    })).toEqual([]);
  });

  it('routes the sheet sign-out action through the quick-action runner', () => {
    mcpServers = [oauthNotionServer];

    render(React.createElement(MCPSettings));
    fireEvent.click(screen.getAllByLabelText('查看 Notion 详情')[0]);
    fireEvent.click(screen.getByText('退出授权'));

    expect(mockRunQuickAction).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'notion' }),
      expect.objectContaining({ kind: 'sign_out_mcp' }),
    );
  });

  it('passes secret keys from McpServerEditor into the addServer payload', async () => {
    render(React.createElement(MCPSettings));
    fireEvent.click(screen.getAllByText(mcpText.management.addServer)[0]);
    fireEvent.click(screen.getByText('mock-save-secret-server'));

    await waitFor(() => {
      expect(mockDomainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.MCP,
        'addServer',
        {
          config: {
            name: 'secret-server',
            type: 'stdio',
            command: 'node',
          },
          scope: 'user',
          secretEnvKeys: ['X'],
        },
      );
    });
  });

  it('routes discover add through the prefilled editor flow', async () => {
    render(React.createElement(MCPSettings));
    fireEvent.click(screen.getByText('mock-add-entry'));

    // 「添加」不直接写库：先打开预填目录配置的编辑器
    expect(screen.getByText('mock-editor-initial-quick-server')).toBeTruthy();
    expect(screen.getByText('mock-editor-auth-oauth')).toBeTruthy();
    expect(mockDomainInvoke).not.toHaveBeenCalledWith(IPC_DOMAINS.MCP, 'addServer', expect.anything());

    fireEvent.click(screen.getByText('mock-save-secret-server'));

    await waitFor(() => {
      expect(mockDomainInvoke).toHaveBeenCalledWith(
        IPC_DOMAINS.MCP,
        'addServer',
        {
          config: {
            name: 'secret-server',
            type: 'stdio',
            command: 'node',
          },
          scope: 'user',
          secretEnvKeys: ['X'],
        },
      );
    });
  });

  it('lets non-admin users manage MCP servers while hiding bridge diagnostics', () => {
    authIsAdmin = false;

    render(React.createElement(MCPSettings));
    const html = document.body.innerHTML;

    expect(html).toContain(mcpText.management.refreshFromCloud);
    expect(html).toContain(mcpText.management.addServer);
    expect(html).toContain(mcpText.management.disconnect);
    expect(html).toContain('NativeConnectorCards');
    expect(html).not.toContain('LocalBridge');
    expect(html).not.toContain('NativeConnectorsDiagnostics');
    expect(screen.queryByTestId('mcp-trust-summary-note')).toBeNull();
  });

  it('keeps the Chinese runtime diagnostics subtitle free of the English connector term', () => {
    render(React.createElement(MCPSettings));

    const description = screen.getByText(mcpText.diagnostics.description);
    expect(description.textContent).not.toMatch(/connector/i);
  });
});
