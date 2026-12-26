// @vitest-environment jsdom
// MCPSettings 连接器深链落点横幅：来源措辞 + 显示名（禁裸 id）+ 滚动高亮
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS } from '@shared/ipc';
import {
  buildWorkbenchMcpRegistryItem,
  type WorkbenchMcpRegistryItem,
} from '../../../src/renderer/utils/workbenchCapabilityRegistry';
import { __resetWorkbenchCapabilityQuickActionStateForTests } from '../../../src/renderer/hooks/useWorkbenchCapabilityQuickActionRunner';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const { mockInvokeDomain, mockUseInChat, mockLanguage, mockAdmin } = vi.hoisted(() => ({
  mockInvokeDomain: vi.fn(),
  mockUseInChat: vi.fn(),
  mockLanguage: { value: 'zh' as 'zh' | 'en' },
  mockAdmin: { value: false },
}));

const mcpServers: WorkbenchMcpRegistryItem[] = [];

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh: zhText } = await import('../../../src/renderer/i18n/zh');
  const { en: enText } = await import('../../../src/renderer/i18n/en');
  return {
    useI18n: () => ({
      t: mockLanguage.value === 'en' ? enText : zhText,
      language: mockLanguage.value,
    }),
  };
});

vi.mock('../../../src/renderer/hooks/useMcpStatus', () => ({
  requestMcpStatusReload: vi.fn(),
  useMcpStatus: () => ({
    status: { connectedServers: [], toolCount: 0, resourceCount: 0 },
    serverStates: [],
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
    capabilities: { skills: [], connectors: [], mcpServers: [] },
    invocationSummary: { skills: {}, connectors: {}, mcpServers: {} },
    references: [],
    history: [],
    connectorHistory: [],
    mcpHistory: [],
    skillHistory: [],
  }),
}));

vi.mock('../../../src/renderer/hooks/useConnectorInChat', () => ({
  useConnectorInChat: () => mockUseInChat,
}));

vi.mock('../../../src/renderer/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { isAdmin: boolean } }) => unknown) => selector({
    user: { isAdmin: mockAdmin.value },
  }),
}));

vi.mock('../../../src/renderer/utils/platform', () => ({
  isWebMode: () => false,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invokeDomain: mockInvokeDomain,
  },
}));

vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({
  WebModeBanner: () => null,
}));

vi.mock('../../../src/renderer/components/features/settings/sections/localBridge', () => ({
  LocalBridgeSection: () => React.createElement('div', null, 'LocalBridge'),
}));

// 卡片锚点按真实 testid 伪造：hook 据此定位滚动目标
vi.mock('../../../src/renderer/components/features/settings/sections', () => ({
  NativeConnectorsSection: () => React.createElement(
    'div',
    { 'data-testid': 'native-connector-card-mail' },
    'MailCard',
  ),
  SaaSConnectorsSection: () => React.createElement(
    'div',
    { 'data-testid': 'saas-connector-feishu' },
    'FeishuCard',
  ),
  MailboxConnectorCard: () => React.createElement(
    'div',
    { 'data-testid': 'mailbox-connector-card' },
    'MailboxCard',
  ),
}));

vi.mock('../../../src/renderer/components/features/settings/McpServerEditor', () => ({
  McpServerEditor: () => null,
}));

vi.mock('../../../src/renderer/components/features/settings/tabs/McpDiscoverTab', () => ({
  McpDiscoverTab: () => null,
}));

import { MCPSettings } from '../../../src/renderer/components/features/settings/tabs/MCPSettings';

function createScrollSpy() {
  return vi.fn((arg?: boolean | ScrollIntoViewOptions) => {
    void arg;
  });
}

let scrollIntoView: ReturnType<typeof createScrollSpy>;

describe('MCPSettings connector focus landing', () => {
  beforeEach(() => {
    mockLanguage.value = 'zh';
    mockAdmin.value = false;
    mockInvokeDomain.mockReset();
    scrollIntoView = createScrollSpy();
    window.HTMLElement.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    cleanup();
    __resetWorkbenchCapabilityQuickActionStateForTests();
    mcpServers.length = 0;
    useAppStore.setState({ settingsCapabilityFocus: null, showCapabilityHub: false, capabilityHubTab: 'experts' });
    delete (window.HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });

  it('引导来源横幅：显示名、引导措辞，不出现内部 id，并滚动高亮目标卡', async () => {
    useAppStore.setState({
      settingsCapabilityFocus: { kind: 'connector', id: 'feishu', nonce: 11, source: 'onboarding' },
    });
    render(React.createElement(MCPSettings));

    const banner = screen.getByTestId('capability-focus-banner');
    expect(within(screen.getByTestId('mcp-hub-header')).getByTestId('capability-focus-banner')).toBe(banner);
    expect(banner.textContent).toContain('来自首启引导：连接飞书');
    // 内部 id 不得出现在横幅里
    expect(banner.textContent).not.toContain('feishu');
    expect(banner.querySelector('.font-mono')).toBeNull();

    // 落点：滚动到 saas-connector-feishu 并挂高亮环
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });
    const card = document.querySelector('[data-testid="saas-connector-feishu"]') as HTMLElement;
    expect(scrollIntoView.mock.instances[0]).toBe(card);
    expect(card.classList.contains('connector-focus-ring')).toBe(true);
  });

  it('本机连接器落点：native 卡同样滚动高亮（引导失败后的补偿落点）', async () => {
    useAppStore.setState({
      settingsCapabilityFocus: { kind: 'connector', id: 'mail', nonce: 12, source: 'onboarding' },
    });
    render(React.createElement(MCPSettings));

    expect(screen.getByTestId('capability-focus-banner').textContent).toContain('来自首启引导：连接邮件');
    expect(within(screen.getByTestId('mcp-hub-header')).getByTestId('capability-focus-banner')).toBeTruthy();
    await waitFor(() => {
      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    });
    const card = document.querySelector('[data-testid="native-connector-card-mail"]') as HTMLElement;
    expect(scrollIntoView.mock.instances[0]).toBe(card);
    expect(card.classList.contains('connector-focus-ring')).toBe(true);
  });

  it('会话页来源横幅保持原措辞，但同样只展示显示名', () => {
    useAppStore.setState({
      settingsCapabilityFocus: { kind: 'connector', id: 'mail', nonce: 13 },
    });
    render(React.createElement(MCPSettings));

    const banner = screen.getByTestId('capability-focus-banner');
    expect(banner.textContent).toContain(`${zh.settings.mcp.focusPromptPrefix}邮件`);
    expect(banner.textContent).not.toContain('Connector mail');
  });

  it.each([
    { language: 'zh', id: 'github', name: 'GitHub', nonce: 14 },
    { language: 'zh', id: 'code-index', name: '代码索引', nonce: 17 },
    { language: 'en', id: 'github', name: 'GitHub', nonce: 18 },
    { language: 'en', id: 'code-index', name: 'Code index', nonce: 19 },
  ] as const)('$language: session-page banner for external service $id shows its card name, not MCP or the id', ({ language, id, name, nonce }) => {
    mockLanguage.value = language;
    const text = language === 'en' ? en : zh;
    mcpServers.push(buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id,
      label: id,
      selected: false,
      enabled: true,
      status: 'disconnected',
      transport: 'stdio',
      toolCount: 0,
      resourceCount: 0,
    }));
    useAppStore.setState({
      settingsCapabilityFocus: { kind: 'mcp', id, nonce },
    });
    render(React.createElement(MCPSettings));

    const banner = screen.getByTestId('capability-focus-banner');
    const message = banner.firstElementChild?.textContent;
    expect(message).toBe(`${text.settings.mcp.focusPromptPrefix}${name}`);
    expect(within(screen.getByTestId(`mcp-connector-card-${id}`)).getByText(name)).toBeTruthy();
    expect(banner.textContent).not.toMatch(/MCP/);
    expect(banner.textContent).not.toContain(id);
    expect(banner.querySelector('.font-mono')).toBeNull();
    if (language === 'en') expect(banner.textContent).not.toMatch(/[\u3400-\u9fff]/u);
    expect(useAppStore.getState().settingsCapabilityFocus).toMatchObject({ kind: 'mcp', id, nonce });
    expect(scrollIntoView).not.toHaveBeenCalled();
    process.stdout.write(`${language} mcp focus ${id}: banner="${message}"\n`);

    fireEvent.click(within(banner).getByRole('button', { name: text.settings.mcp.closeFocusPrompt }));
    expect(screen.queryByTestId('capability-focus-banner')).toBeNull();
    expect(useAppStore.getState().settingsCapabilityFocus).toBeNull();
  });

  it('关闭横幅即撤焦点：横幅消失、高亮环撤除', async () => {
    useAppStore.setState({
      settingsCapabilityFocus: { kind: 'connector', id: 'feishu', nonce: 15, source: 'onboarding' },
    });
    render(React.createElement(MCPSettings));
    const card = document.querySelector('[data-testid="saas-connector-feishu"]') as HTMLElement;
    await waitFor(() => {
      expect(card.classList.contains('connector-focus-ring')).toBe(true);
    });

    fireEvent.click(screen.getByRole('button', { name: zh.settings.mcp.closeFocusPrompt }));

    expect(screen.queryByTestId('capability-focus-banner')).toBeNull();
    expect(card.classList.contains('connector-focus-ring')).toBe(false);
  });

  it.each([
    { id: 'github', label: 'GitHub', displayName: 'GitHub' },
    { id: 'cua-driver', label: 'cua-driver', displayName: zh.settings.mcp.grid.sections.local.computerUseTitle },
  ])('lands on the failing $id card and closes its detail without resend feedback', async ({ id, label, displayName }) => {
    mcpServers.push(buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id,
      label,
      selected: false,
      enabled: true,
      status: 'error',
      error: 'Connection closed',
      transport: 'stdio',
      toolCount: 0,
      resourceCount: 0,
    }));
    useAppStore.getState().openCapabilityHub('connectors');
    const openCapabilityHub = vi.spyOn(useAppStore.getState(), 'openCapabilityHub');
    try {
      render(<MCPSettings />);
      const card = screen.getByTestId(`mcp-connector-card-${id}`);
      fireEvent.click(card);
      expect(screen.getByRole('dialog', { name: displayName })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: '打开设置' }));

      const bannerText = `已回到连接器页，${displayName} 的卡片在这里。`;
      const banner = await screen.findByText(bannerText);
      expect(openCapabilityHub).toHaveBeenCalledWith('connectors');
      expect(useAppStore.getState()).toMatchObject({ showCapabilityHub: true, capabilityHubTab: 'connectors' });
      expect(screen.queryByRole('dialog', { name: displayName })).toBeNull();
      expect(scrollIntoView.mock.instances[0]).toBe(card);
      expect(banner.closest('[role="status"]')).toBeTruthy();
      expect(document.body.textContent).not.toMatch(/重发|resend/i);
      process.stdout.write(`hub tab: ${useAppStore.getState().capabilityHubTab} | sheet unmounted: ${screen.queryByRole('dialog', { name: displayName }) === null} | card scrolled: ${scrollIntoView.mock.instances[0] === card} | banner: ${banner.textContent}\n`);
      fireEvent.click(within(screen.getByTestId('mcp-hub-header')).getByRole('button', { name: '关闭' }));
      expect(screen.queryByText(bannerText)).toBeNull();
    } finally {
      openCapabilityHub.mockRestore();
    }
  });

  it.each([
    { id: 'github', name: 'GitHub', hasCard: true },
    { id: 'lark', name: '飞书', hasCard: false },
  ])('closes the $id diagnostics detail and lands without resend feedback', async ({ id, name, hasCard }) => {
    mockAdmin.value = true;
    mcpServers.push(buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id,
      label: id,
      selected: false,
      enabled: true,
      status: 'error',
      error: 'Connection closed',
      transport: 'stdio',
      toolCount: 0,
      resourceCount: 0,
    }));
    useAppStore.getState().openCapabilityHub('connectors');
    render(<MCPSettings />);
    const card = screen.queryByTestId(`mcp-connector-card-${id}`);
    expect(Boolean(card)).toBe(hasCard);
    fireEvent.click(screen.getByText(zh.settings.mcp.diagnostics.title));
    const rowButton = within(screen.getByRole('table')).getByRole('button', { name: `查看 ${name} 详情` });
    const landing = card ?? rowButton.closest('tr');
    expect(landing).toBeTruthy();
    fireEvent.click(rowButton);
    const dialog = screen.getByRole('dialog', { name });
    fireEvent.click(within(dialog).getByRole('button', { name: '打开设置' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());
    expect(useAppStore.getState().capabilityHubTab).toBe('connectors');
    expect(scrollIntoView.mock.instances[0]).toBe(landing);
    expect(document.body.textContent).not.toMatch(/重发|resend/i);
    if (hasCard) {
      expect(screen.getByText('已回到连接器页，GitHub 的卡片在这里。')).toBeTruthy();
    } else {
      expect(screen.queryByText(/已回到连接器页/)).toBeNull();
    }
    process.stdout.write(`diagnostics ${id}: hub tab connectors | sheet unmounted | ${hasCard ? 'card' : 'row'} scrolled | no resend feedback\n`);
  });

  it('keeps the detail and recovery guidance open for an authorization failure', async () => {
    mcpServers.push(buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id: 'github',
      label: 'GitHub',
      selected: false,
      enabled: true,
      status: 'error',
      error: 'Authentication failed',
      transport: 'http-streamable',
      toolCount: 0,
      resourceCount: 0,
    }));
    useAppStore.getState().openCapabilityHub('connectors');
    render(<MCPSettings />);
    fireEvent.click(screen.getByTestId('mcp-connector-card-github'));
    const dialog = screen.getByRole('dialog', { name: 'GitHub' });
    fireEvent.click(within(dialog).getByRole('button', { name: '重新授权' }));

    const feedback = await within(dialog).findByText('GitHub 的授权已失效。请重新连接账号，或先停用它；停用后本轮不会使用它。');
    expect(screen.getByRole('dialog', { name: 'GitHub' })).toBe(dialog);
    expect(scrollIntoView).not.toHaveBeenCalled();
    process.stdout.write(`reauthorization sheet stays open | feedback: ${feedback.textContent}\n`);
  });

  it('en：引导横幅 "From setup: connect <name>"，不含内部 id', () => {
    mockLanguage.value = 'en';
    useAppStore.setState({
      settingsCapabilityFocus: { kind: 'connector', id: 'feishu', nonce: 16, source: 'onboarding' },
    });
    render(React.createElement(MCPSettings));

    const banner = screen.getByTestId('capability-focus-banner');
    expect(banner.textContent).toContain('From setup: connect Feishu');
    expect(banner.textContent).not.toContain('feishu');
    expect(en.onboarding.focusFromOnboarding).toBe('From setup: connect {name}');
  });
});

describe('MCPSettings OAuth restore', () => {
  const id = 'signed-in-connector';
  const copy = zh.settings.mcpOAuthRestore;

  function renderCard({
    enabled,
    authMode,
    hasOAuthTokens,
  }: Pick<WorkbenchMcpRegistryItem, 'enabled' | 'authMode' | 'hasOAuthTokens'>) {
    mcpServers.push(buildWorkbenchMcpRegistryItem({
      kind: 'mcp',
      id,
      label: 'Test Connector',
      selected: false,
      enabled,
      authMode,
      hasOAuthTokens,
      status: enabled ? 'connected' : 'disconnected',
      transport: 'http-streamable',
      toolCount: enabled ? 1 : 0,
      resourceCount: 0,
    }));
    render(<MCPSettings />);
    return within(screen.getByTestId(`mcp-connector-card-${id}`));
  }

  beforeEach(() => {
    mockLanguage.value = 'zh';
    mockInvokeDomain.mockReset();
  });

  afterEach(() => {
    cleanup();
    mcpServers.length = 0;
  });

  it('shows the hint and enables the disabled OAuth connector when Restore is clicked', async () => {
    const card = renderCard({ enabled: false, authMode: 'oauth', hasOAuthTokens: true });
    expect(card.getByText(copy.hint)).toBeTruthy();
    expect(card.getByText(zh.settings.mcp.grid.cardStatus.disabled)).toBeTruthy();
    expect(card.getByRole('switch')).toBeTruthy();
    expect(mockInvokeDomain).not.toHaveBeenCalled();

    let completeEnable!: () => void;
    mockInvokeDomain.mockImplementationOnce(() => new Promise((resolve) => {
      completeEnable = () => resolve({ status: 'connected' });
    }));
    fireEvent.click(card.getByRole('button', { name: copy.restore }));
    expect(mockInvokeDomain).toHaveBeenCalledExactlyOnceWith(IPC_DOMAINS.MCP, 'setServerEnabled', {
      serverName: id,
      enabled: true,
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(card.queryByText(copy.hint)).toBeNull();
    expect(card.queryByRole('button', { name: copy.restore })).toBeNull();
    await act(() => completeEnable());
  });

  it.each([
    { state: 'disabled OAuth without tokens', enabled: false, authMode: 'oauth', hasOAuthTokens: false },
    { state: 'disabled non-OAuth', enabled: false, authMode: undefined, hasOAuthTokens: true },
    { state: 'connected OAuth', enabled: true, authMode: 'oauth', hasOAuthTokens: true },
  ] as const)('omits the hint for $state', ({ enabled, authMode, hasOAuthTokens }) => {
    const card = renderCard({ enabled, authMode, hasOAuthTokens });
    expect(card.queryByText(copy.hint)).toBeNull();
    expect(card.queryByRole('button', { name: copy.restore })).toBeNull();
  });
});
