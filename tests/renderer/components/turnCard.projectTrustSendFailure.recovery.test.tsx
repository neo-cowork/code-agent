// @vitest-environment jsdom
import { ConfirmPromptHost } from '../../../src/renderer/components/ConfirmPromptHost';
import React from 'react';
import { act, cleanup, fireEvent, renderHook, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectTrustConfirmCard } from '../../../src/renderer/components/features/chat/ProjectTrustConfirmCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { clearFailedSend, mergeFailedSendOutbox, recordFailedSend } from '../../../src/renderer/stores/failedSendOutbox';
import { useSidebarAttention } from '../../../src/renderer/components/features/sidebar/useSidebarAttention';
import { useSidebarSessionStates } from '../../../src/renderer/hooks/useSidebarSessionStates';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useMessageActionStore } from '../../../src/renderer/stores/messageActionStore';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { languages } from '../../../src/renderer/i18n';
import type { Message } from '../../../src/shared/contract';
import type { ProjectDetail } from '../../../src/shared/contract/project';

const mocks = vi.hoisted(() => ({ confirm: vi.fn(), domain: vi.fn(), detail: vi.fn(), update: vi.fn() }));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: {
  on: vi.fn(), unsafeInvoke: mocks.confirm, invokeDomain: mocks.domain,
} }));
vi.mock('../../../src/renderer/services/projectClient', () => ({
  getProjectDetail: mocks.detail, getProjectSourceGitStates: async () => [],
  updateProject: mocks.update, deleteProject: vi.fn(),
}));
vi.mock('../../../src/renderer/utils/platform', () => ({ isWebMode: () => true, isTauriMode: () => false }));
vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({
  t: languages[useAppStore((s) => s.language)],
}) }));

// 通用失败句不说原因：确认失败的每条路径都不许再落到它（FB-1185/1202/1334/1388/1415）。
const GENERIC = { zh: 'Neo 暂时没能完成这次请求', en: 'Neo could not complete the request' } as const;

const messages: Message[] = [
  { id: 'original-client-id', role: 'user', content: 'Summarize notes.txt into 3 bullet points', timestamp: 1 },
  { id: 'trust-error', role: 'assistant', content: 'Folder confirmation needed', timestamp: 2,
    metadata: { retryPrompt: 'Summarize notes.txt into 3 bullet points', retryClientMessageId: 'original-client-id',
      retrySessionId: 'session-a', sendFailureCode: 'PROJECT_SOURCE_TRUST' } },
];
const node = projectTurns(messages, 'session-a', false).turns.flatMap((turn) => turn.nodes)
  .find((item) => item.messageId === 'trust-error' || item.id.startsWith('trust-error'))!;
const detail: ProjectDetail = {
  project: { id: 'project-a', name: 'Weekly notes', workspacePath: '/repo/notes', workspaceKey: 'notes',
    status: 'active', createdAt: 1, updatedAt: 1, sourceRevision: 1 },
  sources: [{ id: 'source-a', projectId: 'project-a', path: '/repo/notes', canonicalPath: '/repo/notes',
    role: 'primary', access: 'read_write', trustState: 'trusted', createdAt: 1, updatedAt: 1 }],
  goals: [], roles: [], sessionIds: ['session-a'],
};

beforeEach(() => {
  vi.resetAllMocks();
  useAppStore.setState({ language: 'en' });
  useSessionStore.setState({ currentSessionId: 'session-b', messages, sessions: [{
    id: 'session-a', projectId: 'project-a', title: 'Weekly notes', status: 'idle',
    createdAt: 1, updatedAt: 1, messageCount: 0, turnCount: 0, modelConfig: useAppStore.getState().modelConfig,
  }] });
  mocks.detail.mockResolvedValue(detail);
  mocks.update.mockResolvedValue(detail);
  mocks.domain.mockResolvedValue({ canonicalRealpath: '/repo/reselected' });
});
afterEach(() => {
  cleanup();
  clearFailedSend('session-a');
  useMessageActionStore.getState().unregister();
  useSessionStore.setState({ currentSessionId: null, sessions: [], messages: [] });
});

describe('ProjectTrustConfirmCard rejection recovery', () => {
  it.each(['running', 'queued', 'paused', 'cancelling'] as const)(
    'keeps the resent task %s until it settles, then shows the other failure',
    (status) => {
      const id = 'session-a';
      const previous = useTaskStore.getState().sessionStates;
      for (const clientId of ['first', 'second']) {
        recordFailedSend(id, { ...messages[0]!, id: clientId }, {
          ...messages[1]!, id: clientId + '-failure',
          metadata: { ...messages[1]!.metadata, retryClientMessageId: clientId },
        });
      }
      const { result, unmount } = renderHook(useSidebarSessionStates);
      try {
        expect(result.current[id]?.status).toBe('error');
        act(() => {
          clearFailedSend(id, 'first');
          useTaskStore.setState({ sessionStates: { [id]: { status } } });
        });
        expect(result.current[id]?.status).toBe(status);
        act(() => useTaskStore.setState({ sessionStates: { [id]: { status: 'idle' } } }));
        expect(result.current[id]?.status).toBe('error');
        act(() => clearFailedSend(id, 'second'));
        expect(result.current[id]?.status).toBe('idle');
      } finally {
        unmount();
        useTaskStore.setState({ sessionStates: previous });
      }
    },
  );

  it('keeps the trust dot even when the chat already has a viewed failure receipt', () => {
    const row = useSessionStore.getState().sessions[0]!;
    const key = 'neo.sidebar.viewedFailures.v1';
    localStorage.setItem(key, JSON.stringify([[row.id, { revision: '1/0/0' }]]));
    recordFailedSend(row.id, messages[0]!, messages[1]!);
    const { result, unmount } = renderHook(() => {
      const tasks = useSidebarSessionStates();
      return useSidebarAttention(new Map(), tasks).viewedFailure(row);
    });
    try {
      expect(result.current).toBe(false);
      act(() => clearFailedSend(row.id));
      expect(result.current).toBe(true);
    } finally {
      unmount();
      localStorage.removeItem(key);
    }
  });

  it('restores the confirmation failure and sidebar error from the outbox', async () => {
    useSessionStore.setState({ currentSessionId: 'session-a' });
    recordFailedSend('session-a', messages[0]!, messages[1]!);
    mocks.confirm.mockResolvedValue({ confirmed: false, reason: 'identity_changed', folderName: 'notes' });
    const copy = languages.en.turnCard.projectTrustConfirm;
    const expected = copy.reasons.identity_changed.replace('{name}', 'notes');
    const first = render(<ProjectTrustConfirmCard node={node} />);
    fireEvent.click(screen.getByRole('button', { name: copy.button }));
    await screen.findByText(expected);
    expect(localStorage.getItem('neo-failed-send-outbox:session-a')).toContain('identity_changed');
    first.unmount();
    const restored = mergeFailedSendOutbox('session-a', [], []);
    const restoredNode = projectTurns(restored, 'session-a', false).turns.flatMap((turn) => turn.nodes)
      .find((item) => item.messageId === 'trust-error' || item.id.startsWith('trust-error'))!;
    function SidebarStatus() {
      return <span>{useSidebarSessionStates()['session-a']?.status}</span>;
    }
    render(<><ProjectTrustConfirmCard node={restoredNode} /><SidebarStatus /></>);
    expect(screen.getByText(expected)).toBeTruthy();
    expect(screen.getByRole('button', { name: copy.reselect })).toBeTruthy();
    expect(screen.getByText('error')).toBeTruthy();
    act(() => clearFailedSend('session-a', 'original-client-id'));
    expect(screen.queryByText('error')).toBeNull();
  });

  it.each(['zh', 'en'] as const)('renders a distinct plain sentence for every reason in %s', async (language) => {
    useAppStore.setState({ language });
    const copy = languages[language].turnCard.projectTrustConfirm;
    const rendered: string[] = [];
    for (const reason of Object.keys(copy.reasons) as Array<keyof typeof copy.reasons>) {
      mocks.confirm.mockResolvedValueOnce({ confirmed: false, reason, folderName: 'Weekly notes' });
      render(<ProjectTrustConfirmCard node={node} sessionId="session-b" />);
      fireEvent.click(screen.getByRole('button', { name: copy.button }));
      const expected = copy.reasons[reason].replace('{name}', 'Weekly notes');
      await screen.findByText(expected);
      const card = screen.getByTestId('project-trust-confirm');
      expect(card.textContent).not.toContain(GENERIC[language]);
      expect(card.textContent).not.toContain(reason);
      expect(card.textContent).not.toContain('/repo/');
      expect(Boolean(screen.queryByRole('button', { name: copy.reselect })))
        .toBe(reason === 'source_missing' || reason === 'identity_changed');
      expect(mocks.confirm).toHaveBeenLastCalledWith('project:confirm-source-trust', { sessionId: 'session-a' });
      rendered.push(expected);
      cleanup();
    }
    expect(new Set(rendered).size).toBe(Object.keys(copy.reasons).length);
  });

  it.each(['source_missing', 'identity_changed'])('opens the real settings dialog and re-confirms/resends once after %s', async (reason) => {
    useSessionStore.setState({ currentSessionId: 'session-a' });
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => messages);
    mocks.confirm.mockResolvedValueOnce({ confirmed: false, reason, folderName: 'notes' })
      .mockResolvedValueOnce({ confirmed: true, sources: 0 });
    render(<ProjectTrustConfirmCard node={node} sessionId="session-b" />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and resend' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Re-select folder' }));
    await screen.findByRole('dialog');
    await waitFor(() => expect(mocks.detail).toHaveBeenCalledWith('project-a'));
    const settings = languages.en.sidebarProject.settings;
    fireEvent.change(screen.getByRole('textbox', { name: settings.sourcePathAria }), { target: { value: '/repo/reselected' } });
    fireEvent.click(screen.getByRole('button', { name: settings.addFolder }));
    await screen.findByText('/repo/reselected');
    fireEvent.click(screen.getByRole('button', { name: settings.setPrimary }));
    fireEvent.click(screen.getByRole('button', { name: settings.remove }));
    fireEvent.click(screen.getByRole('button', { name: settings.save }));
    await waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(messages[0]!.content, { clientMessageId: 'original-client-id' }));
    expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-a',
      sources: [expect.objectContaining({ path: '/repo/reselected', role: 'primary' })] }));
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('project-trust-confirm')).toBeNull();
    expect(useSessionStore.getState().messages.map((message) => message.id)).toEqual(['original-client-id']);
  });

  it('does not resend into a different current session after confirmation', async () => {
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => messages);
    mocks.confirm.mockResolvedValue({ confirmed: true });
    render(<ProjectTrustConfirmCard node={node} />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and resend' }));
    const copy = languages.en.turnCard.projectTrustConfirm;
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.button }).disabled).toBe(false));
    expect(screen.getByTestId('project-trust-confirm').textContent).toBe(copy.button);
    expect(send).not.toHaveBeenCalled();
    expect(useSessionStore.getState().messages).toEqual(messages);
  });

  it('does not retry after closing settings or deleting the project', async () => {
    mocks.confirm.mockResolvedValue({ confirmed: false, reason: 'source_missing' });
    render(<><ProjectTrustConfirmCard node={node} /><ConfirmPromptHost /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and resend' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Re-select folder' }));
    await screen.findByText('/repo/notes');
    fireEvent.click(screen.getByRole('button', { name: languages.en.sidebarProject.settings.cancel }));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Re-select folder' }));
    await screen.findByText('/repo/notes');
    fireEvent.click(screen.getByRole('button', { name: languages.en.sidebarProject.settings.deleteProject }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete project' });
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' })));
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('project-trust-confirm')).toBeTruthy();
  });

  it.each([
    ['an empty result', undefined, 'server_error'],
    ['an unknown rejection', { confirmed: false, reason: 'unknown' }, 'confirm_declined'],
    ['a rejection without a reason', { confirmed: false }, 'confirm_declined'],
  ] as const)('names the cause of %s instead of the generic sentence', async (_, response, reason) => {
    mocks.confirm.mockResolvedValue(response);
    render(<ProjectTrustConfirmCard node={node} />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and resend' }));
    const copy = languages.en.turnCard.projectTrustConfirm;
    await screen.findByText(copy.reasons[reason]);
    expect(screen.getByTestId('project-trust-confirm').textContent).not.toContain(GENERIC.en);
    expect(screen.queryByText(copy.reasons.request_failed)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.button }).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Re-select folder' })).toBeNull();
  });

  it.each([
    ['a local exception', () => mocks.confirm.mockRejectedValue(new Error('Unexpected local failure'))],
    ['a missing bridge', () => mocks.confirm.mockReturnValue(undefined)],
  ])('blames the page, not the network, for %s', async (_, arrange) => {
    arrange();
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => messages);
    render(<ProjectTrustConfirmCard node={node} />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and resend' }));
    const copy = languages.en.turnCard.projectTrustConfirm;
    await screen.findByText(copy.reasons.client_error);
    expect(screen.getByTestId('project-trust-confirm').textContent).not.toContain(GENERIC.en);
    expect(screen.queryByText(copy.reasons.request_failed)).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.button }).disabled).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('explains a network rejection without resending automatically', async () => {
    mocks.confirm.mockRejectedValue(new TypeError('Failed to fetch'));
    const send = vi.fn();
    useMessageActionStore.getState().register(send, () => messages);
    render(<ProjectTrustConfirmCard node={node} />);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm and resend' }));
    const copy = languages.en.turnCard.projectTrustConfirm;
    await screen.findByText(copy.reasons.request_failed);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: copy.button }).disabled).toBe(false);
    expect(screen.getByTestId('project-trust-confirm').textContent).not.toContain(GENERIC.en);
    expect(send).not.toHaveBeenCalled();
  });
});
