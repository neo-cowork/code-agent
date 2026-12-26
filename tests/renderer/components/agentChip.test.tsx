// @vitest-environment jsdom
// ============================================================================
// ux-round2 20d：底栏专家 chip 可删——hover × 按钮与 Delete/Backspace 都恢复
// 默认路由（setActiveAgentId(null)）；chip 本体点击仍打开 /agent 面板。
// ============================================================================
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const chipMocks = vi.hoisted(() => ({
  appState: {
    activeAgentId: 'lanxi' as string | null,
    activeAgentOwnerId: null as string | null,
    language: 'zh' as const,
    setActiveAgentId: vi.fn(),
  },
  agentRegistryState: {
    entries: [{
      id: 'lanxi',
      name: '岚析',
      displayName: undefined as string | undefined,
      description: '',
      source: 'user',
      modelTier: 'balanced',
      readonly: false,
      tools: [],
      profession: '内容主理人',
    }],
    isLoaded: true,
    refresh: vi.fn(),
  },
}));

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector?: (state: typeof chipMocks.appState) => unknown) => (
    selector ? selector(chipMocks.appState) : chipMocks.appState
  ),
}));
vi.mock('../../../src/renderer/stores/agentRegistryStore', () => ({
  useAgentRegistryStore: (selector?: (state: typeof chipMocks.agentRegistryState) => unknown) => (
    selector ? selector(chipMocks.agentRegistryState) : chipMocks.agentRegistryState
  ),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh }) };
});
import { AgentChip } from '../../../src/renderer/components/features/chat/ChatInput/AgentChip';

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('AgentChip 可删除（20d）', () => {
  it('hover × 按钮：删除 = setActiveAgentId(null)，不触发打开面板', () => {
    const onOpenAgentCommand = vi.fn();
    render(<AgentChip onOpenAgentCommand={onOpenAgentCommand} />);

    const removeButton = screen.getByTestId('chat-input-agent-chip-remove');
    expect(removeButton.getAttribute('aria-label')).toContain('岚析');
    fireEvent.click(removeButton);

    expect(chipMocks.appState.setActiveAgentId).toHaveBeenCalledWith(null);
    expect(onOpenAgentCommand).not.toHaveBeenCalled();
  });

  it.each(['Delete', 'Backspace'])('键盘 %s：chip group 聚焦时可删', (key) => {
    render(<AgentChip onOpenAgentCommand={vi.fn()} />);

    fireEvent.keyDown(screen.getByTestId('chat-input-agent-chip-group'), { key });

    expect(chipMocks.appState.setActiveAgentId).toHaveBeenCalledWith(null);
  });

  it('chip 本体点击仍打开 /agent 面板', () => {
    const onOpenAgentCommand = vi.fn();
    render(<AgentChip onOpenAgentCommand={onOpenAgentCommand} />);

    fireEvent.click(screen.getByTestId('chat-input-agent-chip'));

    expect(onOpenAgentCommand).toHaveBeenCalledTimes(1);
    expect(chipMocks.appState.setActiveAgentId).not.toHaveBeenCalled();
  });

  it('无选中专家时不渲染', () => {
    chipMocks.appState.activeAgentId = null;
    const { container } = render(<AgentChip onOpenAgentCommand={vi.fn()} />);
    expect(container.firstChild).toBeNull();
    chipMocks.appState.activeAgentId = 'lanxi';
  });
});

it('shows the next-message note for a guest and removes it when the owner returns', () => {
  const { appState, agentRegistryState } = chipMocks;
  const note = '这是万卷的对话。岚析只回复下一条消息。';
  appState.activeAgentOwnerId = '万卷';
  agentRegistryState.entries.push({ ...agentRegistryState.entries[0], id: '万卷', name: '万卷' });
  try {
    const { rerender } = render(<AgentChip onOpenAgentCommand={vi.fn()} />);
    expect(screen.getByTestId('chat-input-agent-chip').textContent).toContain('岚析');
    expect(screen.getByText(note)).toBeTruthy();

    appState.activeAgentId = '万卷';
    rerender(<AgentChip onOpenAgentCommand={vi.fn()} />);
    expect(screen.getByTestId('chat-input-agent-chip').textContent).toContain('万卷');
    expect(screen.queryByText(note)).toBeNull();
  } finally {
    appState.activeAgentId = 'lanxi';
    appState.activeAgentOwnerId = null;
    agentRegistryState.entries.pop();
  }
});

describe('AgentChip display name', () => {
  it('uses 日历专家 instead of fixture-role for chip, avatar, title and removal', () => {
    const entry = chipMocks.agentRegistryState.entries[0];
    const original = { ...entry };
    try {
      Object.assign(entry, { id: 'fixture-role', name: 'fixture-role', displayName: '日历专家' });
      chipMocks.appState.activeAgentId = 'fixture-role';
      render(<AgentChip onOpenAgentCommand={vi.fn()} />);
      const chip = screen.getByTestId('chat-input-agent-chip');
      expect(chip.textContent).toContain('日历专家');
      expect(chip.textContent).not.toContain('fixture-role');
      for (const value of [chip.title, screen.getByTestId('chat-input-agent-chip-remove').getAttribute('aria-label'), screen.getByTestId('role-initial-avatar-fixture-role').getAttribute('aria-label')]) {
        expect(value).toContain('日历专家');
        expect(value).not.toContain('fixture-role');
      }
      expect(chip.title).toContain('内容主理人');
    } finally {
      Object.assign(entry, original);
      chipMocks.appState.activeAgentId = 'lanxi';
    }
  });

  it('falls back to name without displayName', () => {
    render(<AgentChip onOpenAgentCommand={vi.fn()} />);
    expect(screen.getByTestId('chat-input-agent-chip').textContent).toContain('岚析');
  });
});

describe('AgentChip expert id fallback', () => {
  it.each(['小满', undefined])('renders display-name %s or keeps the role name', (displayName) => {
    const entry = chipMocks.agentRegistryState.entries[0];
    const original = { ...entry };
    try {
      Object.assign(entry, { id: 'weekly-helper', name: 'weekly-helper', displayName });
      chipMocks.appState.activeAgentId = 'weekly-helper';
      render(<AgentChip onOpenAgentCommand={vi.fn()} />);
      expect(screen.getByTestId('chat-input-agent-chip').textContent).toContain(displayName || 'weekly-helper');
      if (displayName) expect(screen.getByTestId('chat-input-agent-chip').textContent).not.toContain('weekly-helper');
    } finally {
      Object.assign(entry, original);
      chipMocks.appState.activeAgentId = 'lanxi';
    }
  });
});
