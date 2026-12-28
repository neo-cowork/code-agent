// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const selectedSkillIds = vi.hoisted<string[]>(() => []);
const selectCapability = vi.hoisted(() => vi.fn((capability: { id: string }) => {
  selectedSkillIds.push(capability.id);
}));

const registryState = {
  skills: [{ kind: 'skill', id: 'alpha', label: 'Alpha skill', description: '写作', selected: false, mounted: true, libraryId: 'builtin' }],
  connectors: [] as any[],
  mcpServers: [] as any[],
};
vi.mock('../../../src/renderer/hooks/useWorkbenchCapabilityRegistry', () => ({
  useWorkbenchCapabilityRegistry: () => ({ ...registryState, items: [] }),
}));
const agentRegistryState = { entries: [] as any[] };
vi.mock('../../../src/renderer/stores/agentRegistryStore', () => ({
  useAgentRegistryStore: (selector: (state: typeof agentRegistryState) => unknown) => selector(agentRegistryState),
}));
const appState = {
  activeAgentId: null as string | null,
  setActiveAgentId: vi.fn(),
  openCapabilityHub: vi.fn(),
};
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (state: typeof appState) => unknown) => selector(appState),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' as const }) };
});
import { InputAddMenu } from '../../../src/renderer/components/features/chat/ChatInput/InputAddMenu';

beforeEach(() => {
  selectedSkillIds.splice(0);
  registryState.connectors = [];
  registryState.mcpServers = [];
  agentRegistryState.entries = [];
  appState.activeAgentId = null;
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('InputAddMenu 能力入口', () => {
  it.each([false, true])('MCP enabled=%s 时按启用状态展示，选中和取消均传回原条目', (enabled) => {
    const server = { kind: 'mcp', id: 'puppeteer', label: 'puppeteer', description: '浏览器自动化', selected: false, status: 'lazy', enabled };
    registryState.mcpServers = [server];
    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);
    for (const selected of [false, true]) {
      registryState.mcpServers = [{ ...server, selected }];
      fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
      fireEvent.click(screen.getByRole('button', { name: /连接器/ }));
      const description = screen.getByText(enabled ? server.description : '已在能力中心关闭，本轮不会用');
      expect(description.classList.contains('text-badge-warning')).toBe(!enabled);
      const row = screen.getByTestId('input-add-submenu-item-puppeteer');
      expect(!!row.querySelector('.text-badge-success')).toBe(enabled && selected);
      if (selected) expect(screen.getByLabelText(enabled ? '已选中' : '已选，但本轮不会调用')).toBeTruthy();
      fireEvent.click(screen.getByText('Puppeteer'));
      expect(selectCapability).toHaveBeenLastCalledWith(registryState.mcpServers[0]);
    }
    expect(selectCapability).toHaveBeenCalledTimes(2);
  });

  it('从加号菜单展开技能、渲染条目并选择到当前 turn 后关闭菜单', () => {
    render(
      <InputAddMenu
        onFileSelect={vi.fn()}
        onSelectCapability={selectCapability}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: /技能/ }));

    // 先断言有能力行，再断言选择副作用，避免空 mock 导致假绿。
    expect(screen.getByText('Alpha skill')).toBeTruthy();
    fireEvent.click(screen.getByText('Alpha skill'));
    expect(selectedSkillIds).toContain('alpha');
    expect(screen.queryByText('Alpha skill')).toBeNull();
  });

  it('keeps an expert selected from the add menu across a home-chat reload', async () => {
    const { useAppStore } = await vi.importActual<typeof import('../../../src/renderer/stores/appStore')>(
      '../../../src/renderer/stores/appStore',
    );
    const store = useAppStore.getState();
    const sessionId = 'add-menu-expert-home';
    const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
    store.syncActiveAgentForSession(sessionId, options);
    agentRegistryState.entries = [{ id: 'guest', name: 'Guest', source: 'user' }];
    appState.setActiveAgentId.mockImplementation(store.setActiveAgentId);
    try {
      render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);
      fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
      fireEvent.click(screen.getByRole('button', { name: /专家/ }));
      fireEvent.click(screen.getByText('Guest', { exact: true }));
      store.syncActiveAgentForSession(sessionId, options);
      expect(useAppStore.getState().activeAgentId).toBe('guest');
    } finally {
      appState.setActiveAgentId.mockReset();
      store.clearActiveAgentForSession(sessionId);
      store.syncActiveAgentForSession(null);
    }
  });

  it('专家声明的可选连接器：菜单里标明是谁推荐的、默认关着', () => {
    registryState.mcpServers = [{ kind: 'mcp', id: 'lark', label: '飞书', selected: false, status: 'connected', enabled: true }];
    appState.activeAgentId = 'weekly';
    agentRegistryState.entries = [{
      id: 'weekly',
      name: '周报专家',
      connectors: [{ id: 'lark', level: 'optional' }],
    }];

    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);
    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: /连接器/ }));

    expect(screen.getByText('周报专家 推荐 · 默认关')).toBeTruthy();
  });

  it('专家声明的核心连接器不在菜单里标推荐（它默认开、已在底栏露出）', () => {
    registryState.mcpServers = [{ kind: 'mcp', id: 'lark', label: '飞书', selected: false, status: 'connected', enabled: true }];
    appState.activeAgentId = 'weekly';
    agentRegistryState.entries = [{
      id: 'weekly',
      name: '周报专家',
      connectors: [{ id: 'lark', level: 'core' }],
    }];

    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);
    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: /连接器/ }));

    expect(screen.getByText('飞书')).toBeTruthy();
    expect(screen.queryByText(/推荐 · 默认关/)).toBeNull();
  });

  // 面板隐藏（builtin + PANEL_HIDDEN）不等于没激活：底栏徽标认未过滤 entries，菜单也要认，
  // 否则同一个 agent 底栏露徽标、菜单里不标推荐
  it('激活的专家是面板隐藏的内置 agent：菜单里照样标明推荐来源', () => {
    registryState.mcpServers = [{ kind: 'mcp', id: 'lark', label: '飞书', selected: false, status: 'connected', enabled: true }];
    appState.activeAgentId = 'coder';
    agentRegistryState.entries = [{
      id: 'coder',
      name: '编程专家',
      source: 'builtin',
      connectors: [{ id: 'lark', level: 'optional' }],
    }];

    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);
    fireEvent.click(screen.getByRole('button', { name: '更多输入选项' }));
    fireEvent.click(screen.getByRole('button', { name: /连接器/ }));

    expect(screen.getByText('编程专家 推荐 · 默认关')).toBeTruthy();
  });

  it('焦点在技能或专家行按钮时按 Escape 关闭二级面板并将 aria-expanded 置为 false，保留主菜单并聚焦回该行按钮', () => {
    agentRegistryState.entries = [{
      id: 'weekly',
      name: '周报专家',
      description: '整理周报',
      source: 'user',
    }];

    render(
      <div>
        <textarea data-testid="chat-composer-textarea" />
        <InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />
      </div>,
    );

    const trigger = screen.getByRole('button', { name: '更多输入选项' });
    fireEvent.click(trigger);

    // (a-1) Skills row button focused + Escape
    const skillsRowButton = screen.getByRole('button', { name: /技能/ });
    fireEvent.click(skillsRowButton);
    expect(skillsRowButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Alpha skill')).toBeTruthy();

    skillsRowButton.focus();
    expect(document.activeElement).toBe(skillsRowButton);
    fireEvent.keyDown(skillsRowButton, { key: 'Escape' });

    expect(skillsRowButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Alpha skill')).toBeNull();
    expect(screen.queryByRole('textbox', { name: '搜索菜单项' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(skillsRowButton);

    // (a-2) Experts row button focused + Escape
    const expertsRowButton = screen.getByRole('button', { name: /专家/ });
    fireEvent.click(expertsRowButton);
    expect(expertsRowButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('周报专家')).toBeTruthy();

    expertsRowButton.focus();
    expect(document.activeElement).toBe(expertsRowButton);
    fireEvent.keyDown(expertsRowButton, { key: 'Escape' });

    expect(expertsRowButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('周报专家')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(expertsRowButton);
  });

  it('焦点在二级面板搜索框内按 Escape 关闭二级面板并回焦父行按钮，再按一次 Escape 关闭主菜单并回焦输入框', () => {
    agentRegistryState.entries = [{
      id: 'weekly',
      name: '周报专家',
      description: '整理周报',
      source: 'user',
    }];

    render(
      <div>
        <textarea data-testid="chat-composer-textarea" />
        <InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />
      </div>,
    );

    const trigger = screen.getByRole('button', { name: '更多输入选项' });
    const composer = screen.getByTestId('chat-composer-textarea');
    fireEvent.click(trigger);

    const skillsRowButton = screen.getByRole('button', { name: /技能/ });
    fireEvent.click(skillsRowButton);
    const searchInput = screen.getByRole('textbox', { name: '搜索菜单项' });
    expect(document.activeElement).toBe(searchInput);
    expect(skillsRowButton.getAttribute('aria-expanded')).toBe('true');

    // First Escape from search input closes only submenu and focuses parent row button
    fireEvent.keyDown(searchInput, { key: 'Escape' });
    expect(skillsRowButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('textbox', { name: '搜索菜单项' })).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(skillsRowButton);

    // Second Escape closes main menu and returns focus synchronously to composer textarea
    fireEvent.keyDown(skillsRowButton, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /技能/ })).toBeNull();
    expect(document.activeElement).toBe(composer);
  });

  it('仅打开主菜单时按 Escape 关闭主菜单：无输入框时回焦加号按钮，IME 组合态不误关', () => {
    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);

    const trigger = screen.getByRole('button', { name: '更多输入选项' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(trigger);

    // IME composing Escape must not close menu
    const composingEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: true });
    fireEvent(trigger, composingEvent);
    expect(composingEvent.defaultPrevented).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(trigger, { key: 'Escape', keyCode: 229 });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    // Plain Escape closes main menu and falls back to trigger button when no composer exists
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: /技能/ })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

it('offers Excel only when the host reports the observer is available', async () => {
  const { act } = await import('@testing-library/react');
  const api = await import('../../../src/renderer/stores/desktopDemoStore');
  const available = vi.spyOn(api, 'desktopRequest');
  try {
    render(<InputAddMenu onFileSelect={vi.fn()} onSelectCapability={selectCapability} />);
    const trigger = screen.getByRole('button', { name: '更多输入选项' });
    for (const enabled of [false, true]) {
      available.mockResolvedValueOnce(enabled);
      await act(async () => { fireEvent.click(trigger); });
      expect(available).toHaveBeenCalledWith('desktopAvailable');
      expect(Boolean(screen.queryByTestId('input-add-desktop-demo'))).toBe(enabled);
      fireEvent.click(trigger);
    }
  } finally { available.mockRestore(); }
});
