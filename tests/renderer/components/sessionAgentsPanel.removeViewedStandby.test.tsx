// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

let language: 'zh' | 'en' = 'zh';
const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();
const appState = {
  get language() { return language; },
  activeAgentId: null as string | null,
  setWorkbenchCollapsed: vi.fn(),
  pendingPermissionRequest: null as { resolved?: boolean; agentId?: string; runId?: string } | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, Array<{ resolved?: boolean; agentId?: string; runId?: string }>>,
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: language === 'zh' ? zh : en }) }));
vi.mock('../../../src/renderer/stores/appStore', () => {
  const useAppStore = (selector: (state: typeof appState) => unknown) => selector(appState);
  useAppStore.getState = () => appState;
  return { useAppStore };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useVoiceCallStore } from '../../../src/renderer/stores/voiceCallStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';

const SESSION_ID = 'session-1';

async function renderPanelAndMemberView() {
  const ActiveMemberSlot: React.FC = () => {
    const viewingMemberId = useMemberViewStore((state) => state.viewingMemberId);
    return viewingMemberId ? <MemberConversationView sessionId={SESSION_ID} /> : null;
  };
  const view = render(
    <div>
      <SessionAgentsPanel />
      <ActiveMemberSlot />
    </div>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return view;
}

describe('SessionAgentsPanel + MemberConversationView standby removal', () => {
  beforeEach(() => {
    language = 'zh';
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    invokeDomainMock.mockReset();
    invokeDomainMock.mockResolvedValue(null);
    appState.setWorkbenchCollapsed.mockReset();
    appState.pendingPermissionRequest = null;
    appState.pendingPermissionSessionId = null;
    appState.queuedPermissionRequests = {};
    useSwarmStore.setState({
      activeSessionId: undefined,
      activeRunId: undefined,
      activeTreeId: undefined,
      lastEventAt: undefined,
      eventLog: [],
      agents: [],
      messages: [],
    });
    useSessionStore.setState({ sessions: [], currentSessionId: SESSION_ID });
    useTeamRecipeStore.setState({
      recipes: [{
        id: 'product-spec',
        name: '产品规格',
        description: '',
        category: 'product',
        lead: { roleId: '牧之', briefTemplate: '统筹 {topic}' },
        members: [
          { roleId: '溯真', taskTemplate: '调研 {topic}' },
          { roleId: '青禾', taskTemplate: '表达 {topic}' },
        ],
      }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'product-spec', standbyExcludedMemberKeys: [] });
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
    useMemberViewStore.setState({ viewingMemberId: null });
    useVoiceCallStore.getState().reset();
    useBackgroundTaskStore.setState({ tasks: [] });
    (window as unknown as { domainAPI?: unknown }).domainAPI = undefined;
  });

  afterEach(() => cleanup());

  it.each([
    { label: 'lead', openId: 'agents-panel-open-牧之-0', memberKey: '牧之-0', removeId: 'member-standby-remove-牧之', remainingRemoveIds: ['member-standby-remove-溯真', 'member-standby-remove-青禾'] },
    { label: 'second member', openId: 'agents-panel-open-青禾-2', memberKey: '青禾-2', removeId: 'member-standby-remove-青禾', remainingRemoveIds: ['member-standby-remove-牧之', 'member-standby-remove-溯真'] },
  ])('① clears viewingMemberId and closes member view when removing the viewed standby $label', async ({
    openId,
    memberKey,
    removeId,
    remainingRemoveIds,
  }) => {
    await renderPanelAndMemberView();

    await act(async () => {
      fireEvent.click(screen.getByTestId(openId));
      await Promise.resolve();
    });
    expect(useMemberViewStore.getState().viewingMemberId).toBe(memberKey);
    expect(screen.getByTestId('member-conversation-view')).toBeTruthy();

    fireEvent.click(screen.getByTestId(removeId));

    expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
    expect(screen.queryByTestId('member-conversation-view')).toBeNull();
    expect(useComposerStore.getState().selectedTeamRecipeId).toBe('product-spec');
    for (const id of remainingRemoveIds) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it('② clears viewingMemberId and cancels the team recipe when removing the last standby member while viewing it', async () => {
    const { container } = await renderPanelAndMemberView();

    fireEvent.click(screen.getByTestId('member-standby-remove-牧之'));
    fireEvent.click(screen.getByTestId('member-standby-remove-溯真'));

    const remainingOpenButtons = container.querySelectorAll<HTMLElement>('[data-testid^="agents-panel-open-"]');
    expect(remainingOpenButtons).toHaveLength(1);
    await act(async () => {
      fireEvent.click(remainingOpenButtons[0]);
      await Promise.resolve();
    });
    expect(useMemberViewStore.getState().viewingMemberId).not.toBeNull();
    expect(screen.getByTestId('member-conversation-view')).toBeTruthy();

    fireEvent.click(screen.getByTestId('member-standby-remove-青禾'));

    await waitFor(() => expect(screen.getByTestId('agents-panel-empty')).toBeTruthy());
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();
    expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
    expect(screen.queryByTestId('member-conversation-view')).toBeNull();
  });

  it('③ keeps the current member view open when removing a different standby member (first member while removing lead)', async () => {
    await renderPanelAndMemberView();

    await act(async () => {
      fireEvent.click(screen.getByTestId('agents-panel-open-溯真-1'));
      await Promise.resolve();
    });
    expect(useMemberViewStore.getState().viewingMemberId).toBe('溯真-1');
    expect(screen.getByTestId('member-conversation-view')).toBeTruthy();
    expect(screen.getByTestId('member-view-back')).toBeTruthy();

    fireEvent.click(screen.getByTestId('member-standby-remove-牧之'));

    await waitFor(() => expect(screen.queryByTestId('member-standby-remove-牧之')).toBeNull());
    expect(useMemberViewStore.getState().viewingMemberId).toBe('溯真-1');
    expect(screen.getByTestId('member-conversation-view')).toBeTruthy();
    expect(screen.getByTestId('member-view-back')).toBeTruthy();
  });

  it('③ keeps the current member view open when viewing the second member and removing the first member', async () => {
    await renderPanelAndMemberView();

    await act(async () => {
      fireEvent.click(screen.getByTestId('agents-panel-open-青禾-2'));
      await Promise.resolve();
    });
    expect(useMemberViewStore.getState().viewingMemberId).toBe('青禾-2');
    expect(screen.getByTestId('member-conversation-view')).toBeTruthy();
    expect(screen.getByTestId('member-view-back')).toBeTruthy();

    fireEvent.click(screen.getByTestId('member-standby-remove-溯真'));

    await waitFor(() => expect(screen.queryByTestId('member-standby-remove-溯真')).toBeNull());
    expect(useMemberViewStore.getState().viewingMemberId).toBe('青禾-2');
    expect(screen.getByTestId('member-conversation-view')).toBeTruthy();
    expect(screen.getByTestId('member-view-back')).toBeTruthy();
  });
});
