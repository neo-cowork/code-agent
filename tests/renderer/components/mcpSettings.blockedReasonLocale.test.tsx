// @vitest-environment jsdom
// Connectors page, diagnostics table: the status cell text, its title and the row hover text of a server
// that cannot be used for this message follow the UI language. Real MCPSettings + real registry builder.
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MCPServerStateSummary } from '../../../src/renderer/hooks/useMcpServerStates';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

const registryState = vi.hoisted(() => ({ servers: [] as unknown[] }));

vi.mock('../../../src/renderer/hooks/useMcpStatus', () => ({
  requestMcpStatusReload: vi.fn(),
  useMcpStatus: () => ({ status: null, serverStates: [], isLoading: false, reload: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', async () => {
  const { buildWorkbenchCapabilityRegistry } = await import('../../../src/renderer/utils/workbenchCapabilityRegistry');
  return {
    useWorkbenchCapabilityRegistry: () => buildWorkbenchCapabilityRegistry({
      mountedSkills: [], availableSkills: [], selectedSkillIds: [],
      connectorStatuses: [], selectedConnectorIds: [],
      mcpServerStates: registryState.servers as MCPServerStateSummary[],
      selectedMcpServerIds: (registryState.servers as MCPServerStateSummary[]).map((server) => server.config.name),
    }),
  };
});
vi.mock('../../../src/renderer/hooks/useWorkbenchInsights', () => ({
  useWorkbenchInsights: () => ({
    capabilities: { skills: [], connectors: [], mcpServers: [] },
    invocationSummary: { skills: {}, connectors: {}, mcpServers: {} },
    references: [], history: [], connectorHistory: [], mcpHistory: [], skillHistory: [],
  }),
}));
vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityQuickActionRunner', () => ({
  useWorkbenchCapabilityQuickActionRunner: () => ({
    runningActionKey: null, actionErrors: {}, completedActions: {}, runQuickAction: vi.fn(),
  }),
}));
vi.mock('../../../src/renderer/hooks/useConnectorInChat', () => ({ useConnectorInChat: () => vi.fn() }));
vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode: () => false }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn(async (_domain: string, action: string) => (action.startsWith('list') ? [] : { codex: {} })) },
}));
vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({ WebModeBanner: () => null }));
vi.mock('../../../src/renderer/components/features/settings/sections/localBridge', () => ({
  LocalBridgeSection: () => null,
}));
vi.mock('../../../src/renderer/components/features/settings/tabs/McpDiscoverTab', () => ({
  McpDiscoverTab: () => null,
}));
vi.mock('../../../src/renderer/components/features/settings/sections', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/components/features/settings/sections')>()),
  SaaSConnectorsSection: () => null,
  NativeConnectorsSection: () => null,
}));

import { MCPSettings } from '../../../src/renderer/components/features/settings/tabs/MCPSettings';
import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef\u2018\u2019\u201c\u201d]/u;

const SERVERS = [
  { config: { name: 'release-notes', type: 'stdio', enabled: false }, status: 'disconnected', toolCount: 0, resourceCount: 0 },
  { config: { name: 'design-files', type: 'sse', enabled: true }, status: 'lazy', toolCount: 0, resourceCount: 0 },
];

async function renderRows(language: 'en' | 'zh') {
  registryState.servers = SERVERS;
  useAuthStore.setState({ user: { id: 'u1', email: 'a@example.test', isAdmin: true } } as never);
  useAppStore.setState({ language });
  render(React.createElement(MCPSettings));
  const title = await screen.findByText((language === 'en' ? en : zh).settings.mcp.diagnostics.title);
  const details = title.closest('details')!;
  fireEvent.click(title.closest('summary')!);
  details.open = true;
  return SERVERS.map((server) => {
    const row = screen.getByTestId(`mcp-diagnostic-row-${server.config.name}`);
    const cell = row.querySelector<HTMLElement>('span.text-badge-warning[title]');
    expect(cell).toBeTruthy();
    return { row, cell: cell! };
  });
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
});

describe('MCPSettings diagnostics table: blocked reason follows the UI language', () => {
  it('en: disabled and on-demand rows show English in the status cell, its title and the row hover text', async () => {
    const [disabled, onDemand] = await renderRows('en');
    expect(disabled.cell.textContent).toBe('release-notes is turned off, so this message will not use it.');
    expect(disabled.cell.getAttribute('title')).toBe(disabled.cell.textContent);
    expect(onDemand.cell.textContent).toBe('design-files connects when needed and is not connected yet.');
    expect(onDemand.cell.getAttribute('title')).toBe(onDemand.cell.textContent);
    for (const { row, cell } of [disabled, onDemand]) {
      expect(row.getAttribute('title')).toContain(cell.textContent);
      expect(row.getAttribute('title')).not.toMatch(CJK);
      expect(row.textContent).not.toMatch(CJK);
    }
    expect(disabled.row.getAttribute('title')).toContain('Turn it back on in Connectors, then try again.');
    expect(onDemand.row.getAttribute('title')).toContain('Check its status in Connectors, then try again.');
  });

  it('zh: the same rows keep the current Chinese text', async () => {
    const [disabled, onDemand] = await renderRows('zh');
    expect(disabled.cell.textContent).toBe('release-notes 已停用，本轮不会调用。');
    expect(disabled.cell.getAttribute('title')).toBe('release-notes 已停用，本轮不会调用。');
    expect(disabled.row.getAttribute('title')).toContain('release-notes 已停用，本轮不会调用。\n在连接器页重新启用后再试。');
    expect(onDemand.cell.textContent).toBe('design-files 需要时自动连接，目前还没连上。');
    expect(onDemand.row.getAttribute('title')).toContain('design-files 需要时自动连接，目前还没连上。\n去 MCP Settings 检查服务状态后再试。');
  });
});

describe('MCPSettings registered connector card names', () => {
  const names = [
    ['deepwiki', 'DeepWiki', 'DeepWiki'],
    ['filesystem', '本机文件', 'Local files'],
    ['git', 'Git', 'Git'],
    ['github', 'GitHub', 'GitHub'],
    ['sqlite', 'SQLite', 'SQLite'],
    ['brave-search', 'Brave 搜索', 'Brave Search'],
    ['memory', '知识图谱记忆', 'Knowledge graph memory'],
    ['sequential-thinking', '分步推理', 'Sequential thinking'],
    ['puppeteer', 'Puppeteer', 'Puppeteer'],
    ['docker', 'Docker', 'Docker'],
    ['argus', '桌面操作', 'Desktop control'],
    ['memory-kv', '记忆存储', 'Memory store'],
    ['code-index', '代码索引', 'Code index'],
    ['My weekly reports', 'My weekly reports', 'My weekly reports'],
  ];

  it.each(['zh', 'en'] as const)('renders registered service names and section headings in %s', (language) => {
    registryState.servers = names.map(([name]) => ({
      config: { name, type: 'stdio', enabled: true },
      status: 'lazy',
      toolCount: 0,
      resourceCount: 0,
    }));
    useAuthStore.setState({ user: null });
    useAppStore.setState({ language });
    render(<MCPSettings />);

    expect(screen.getByRole('heading', { name: language === 'zh' ? 'Mac 应用' : 'Mac apps' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: language === 'zh' ? '在线服务' : 'Online services' })).toBeTruthy();
    for (const [id, zhName, enName] of names) {
      const expected = language === 'zh' ? zhName : enName;
      const card = within(screen.getByTestId(`mcp-connector-card-${id}`));
      expect(card.queryByText(expected, { exact: true }), id).toBeTruthy();
      if (expected !== id) expect(card.queryByText(id, { exact: true }), id).toBeNull();
    }
  });
});


describe('MCPSettings opening page copy', () => {
  it.each([
    ['zh', '服务概览', '在这里检查连接、本地桥接和 Mac 应用的状态。'],
    ['en', 'Service overview', 'Check connection, local bridge, and Mac app status.'],
  ] as const)('uses everyday terms in the %s page body, including the collapsed diagnostics summary', (language, overview, diagnostics) => {
    registryState.servers = [];
    useAuthStore.setState({ user: { id: 'u1', email: 'a@example.test', isAdmin: true } } as never);
    useAppStore.setState({ language });
    render(<MCPSettings />);

    const headings = screen.getAllByRole('heading').map((heading) => heading.textContent);
    expect(headings).toContain(overview);
    const summary = screen.getByText((language === 'en' ? en : zh).settings.mcp.diagnostics.title).closest('summary');
    expect(summary?.textContent).toContain(diagnostics);
    expect(summary?.parentElement?.hasAttribute('open')).toBe(false);
    expect(headings).toContain(language === 'en' ? 'Connectors' : '连接器');
  });
});

describe('MCPSettings protocol notes', () => {
  it.each([
    ['zh', '协议说明', '了解外部工具服务何时会自动连接。', 'Neo 启动时会连接部分已启用的外部工具服务，其他服务会在首次需要使用时连接。'],
    ['en', 'Protocol notes', 'How external services connect automatically.', 'Neo connects to some enabled external services at startup. It connects to others when it first needs them.'],
  ] as const)('explains when external services connect in %s', (language, title, description, explanation) => {
    registryState.servers = [];
    useAuthStore.setState({ user: null });
    useAppStore.setState({ language });
    render(<MCPSettings />);

    const summary = screen.getByText(title).closest('summary')!;
    const details = summary.closest('details')!;
    expect(within(summary).getByText(description)).toBeTruthy();
    expect(details.open).toBe(false);

    fireEvent.click(summary);
    details.open = true;
    const body = within(details).getByText(explanation, { exact: true });
    expect(body.textContent).not.toMatch(/\bMCP\b/i);
  });
});
