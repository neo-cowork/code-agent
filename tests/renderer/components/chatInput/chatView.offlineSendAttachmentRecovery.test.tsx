// @vitest-environment jsdom
import {
  registerOfflineSendHarness,
  seedExistingSession,
  transport,
  typeIntoComposer,
} from './offlineSendHarness';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatView } from '../../../../src/renderer/components/ChatView';
import { useAuthStore } from '../../../../src/renderer/stores/authStore';
import { shouldHoldOfflineWebAttachment } from '../../../../src/renderer/utils/offlineSend';
import { clearFailedSend, mergeFailedSendOutbox } from '../../../../src/renderer/stores/failedSendOutbox';
import { useServerConnectionStore } from '../../../../src/renderer/stores/serverConnectionStore';
import { useSessionStore } from '../../../../src/renderer/stores/sessionStore';

const NOTES_49B = '1. Book room\n2. Send agenda\n3. Share final deck.\n';
const GENERIC_SEND_ERROR_ZH = 'Neo 暂时没能完成这次请求，请稍后再试。';

async function attach49ByteNotes(container: HTMLElement): Promise<void> {
  expect(new TextEncoder().encode(NOTES_49B).byteLength).toBe(49);
  const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([NOTES_49B], 'notes.txt', { type: 'text/plain' });
  await act(async () => {
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    fireEvent.change(fileInput);
  });
  await waitFor(() => expect(container.textContent).toContain('notes.txt'));
}

function hydrateSessionAfterRecoveryReload(sessionId: string): void {
  const persisted = [
    { id: 'u-prev', role: 'user' as const, content: '上一轮问题', timestamp: 10 },
    { id: 'a-prev', role: 'assistant' as const, content: '上一轮回复', timestamp: 20 },
  ];
  const merged = mergeFailedSendOutbox(sessionId, [...persisted], persisted);
  useSessionStore.setState({
    currentSessionId: sessionId,
    messages: merged,
    isLoading: false,
    isHydratingSession: false,
    sessions: [{
      id: sessionId,
      title: '已有会话',
      projectId: 'proj-1',
      messageCount: persisted.length,
      turnCount: 1,
      createdAt: 1,
      updatedAt: 20,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
    }],
  });
}

describe('Offline send recovery (Variants A & B) and stale error stripping', { timeout: 60_000 }, () => {
  registerOfflineSendHarness({ healthReachable: true });
  afterEach(() => vi.restoreAllMocks());

  it.each(['offline', 'run-500'] as const)('holds an existing chat attachment before any /api/run attempt, including rejected requests (%s)', async mode => {
    // With reachable loopback, settings must succeed so only the attachment guard prevents /api/run.
    vi.stubGlobal('__CODE_AGENT_TOKEN__', '');
    seedExistingSession('sess-existing');
    useAuthStore.setState({ isAuthenticated: true });
    const view = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    await attach49ByteNotes(view.container);
    const editor = typeIntoComposer('Read notes');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    transport.mode = mode;
    await act(async () => { fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' }); });
    const attempts = transport.fetchMock.mock.calls.map(([url]) => String(url)).filter(url => url.includes('/api/run'));
    expect(attempts, '/api/run submitted before reconnect').toHaveLength(0);
    expect((await screen.findByTestId('offline-send-card')).getAttribute('data-offline-card-state')).toBe('waiting');
  });

  it('keeps per-turn instructions out of attachment-only replay', () => {
    vi.stubGlobal('__CODE_AGENT_TOKEN__', '');
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const base = { content: 'Read notes', attachments: [{ id: 'file', type: 'file' as const, category: 'text' as const, name: 'notes.txt', size: 49, mimeType: 'text/plain', data: NOTES_49B }] };
    expect(shouldHoldOfflineWebAttachment(base)).toBe(true);
    expect(shouldHoldOfflineWebAttachment({ ...base, searchEnabled: false })).toBe(false);
    expect(shouldHoldOfflineWebAttachment({ ...base, thinkingEnabled: false })).toBe(false);
    expect(shouldHoldOfflineWebAttachment({ ...base, options: { goal: { goal: 'Read notes', maxTurns: 2 } } })).toBe(false);
    expect(shouldHoldOfflineWebAttachment({ ...base, context: { preferredAgentId: 'reviewer' } })).toBe(false);
    expect(shouldHoldOfflineWebAttachment({ ...base, context: { memoryTainted: true } })).toBe(false);
  });

  it('holds a web attachment across an offline reload even with reachable loopback, then sends once', async () => {
    vi.stubGlobal('__CODE_AGENT_TOKEN__', '');
    const sessionId = 'sess-existing';
    seedExistingSession(sessionId);
    const view = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    await attach49ByteNotes(view.container);
    const editor = typeIntoComposer('Read notes');
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await act(async () => { fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' }); });
    expect(transport.runPayloads).toHaveLength(0);
    const clientMessageId = useSessionStore.getState().messages.find(m => m.metadata?.sendFailed && m.role === 'user')?.id;
    expect(clientMessageId).toBeTruthy();

    view.unmount();
    const key = 'neo-failed-send-outbox:' + sessionId;
    const persisted = localStorage.getItem(key);
    expect(persisted).toContain(clientMessageId);
    clearFailedSend(sessionId);
    localStorage.setItem(key, persisted!);
    hydrateSessionAfterRecoveryReload(sessionId);
    render(<ChatView />);
    act(() => { useServerConnectionStore.getState().markEventStreamConnected(); });
    expect((await screen.findByTestId('offline-send-card')).getAttribute('data-offline-card-state')).toBe('waiting');
    expect(transport.runPayloads).toHaveLength(0);

    online.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await waitFor(() => expect(screen.queryByTestId('offline-send-card')).toBeNull());
    expect(transport.runPayloads).toHaveLength(1);
    expect(transport.runPayloads[0]).toMatchObject({
      sessionId, clientMessageId, prompt: 'Read notes',
      attachments: [expect.objectContaining({ name: 'notes.txt', data: NOTES_49B })],
    });
  });

  it('Variant A (49 B TXT attachment): survives unload-aborted preflight on recovery reload, auto-resends once with same clientMessageId and attachment, and leaves no error card', async () => {
    const sessionId = 'sess-existing';
    const prompt = 'Please confirm you got the attached notes and list the action items.';
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    seedExistingSession(sessionId);

    const view = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    await attach49ByteNotes(view.container);
    const editor = typeIntoComposer(prompt);

    // Go offline and press send
    onlineSpy.mockReturnValue(false);
    transport.mode = 'offline';
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' });
    });

    const waitingCard = await screen.findByTestId('offline-send-card');
    expect(waitingCard.getAttribute('data-offline-card-state')).toBe('waiting');
    expect(view.container.textContent).toContain('没发出去');
    expect(transport.runPayloads).toHaveLength(0);

    const failedUser = useSessionStore.getState().messages.find((m) => m.role === 'user' && m.metadata?.sendFailed === true)!;
    expect(failedUser).toBeTruthy();
    expect(failedUser.attachments).toHaveLength(1);
    expect(failedUser.attachments?.[0]).toMatchObject({
      name: 'notes.txt',
      size: 49,
      path: '/uploads/notes.txt',
      data: NOTES_49B,
    });
    const originalClientMessageId = failedUser.id;

    // Browser returns online while dying page aborts in-flight getFileMetadata fetch during location.reload()
    transport.mode = 'online';
    transport.preflightOfflineRemaining = 1;
    onlineSpy.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    // Ticket and waiting code must NOT be downgraded to SEND_OFFLINE_ATTACHMENT_UNAVAILABLE by the aborted fetch
    expect(view.container.textContent).not.toContain('有附件无法读取');
    expect(transport.runPayloads).toHaveLength(0);

    // Simulate the recovery reload mounting fresh with persisted outbox + sessionStorage ticket
    view.unmount();
    hydrateSessionAfterRecoveryReload(sessionId);
    const reloaded = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    await act(async () => {
      useServerConnectionStore.getState().markEventStreamConnected();
    });

    await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
    expect(transport.runPayloads[0]).toMatchObject({
      sessionId,
      clientMessageId: originalClientMessageId,
      prompt,
      attachments: [
        expect.objectContaining({
          name: 'notes.txt',
          size: 49,
          path: '/uploads/notes.txt',
          data: NOTES_49B,
        }),
      ],
    });

    await waitFor(() => {
      const resentUser = useSessionStore.getState().messages.find((m) => m.id === originalClientMessageId);
      expect(resentUser?.metadata?.sendFailed).toBeUndefined();
      expect(screen.queryByTestId('offline-send-card')).toBeNull();
    });
    expect(reloaded.container.textContent).not.toContain('没发出去');
    expect(reloaded.container.textContent).not.toContain('有附件无法读取');
    expect(reloaded.container.textContent).not.toContain(GENERIC_SEND_ERROR_ZH);

    // Subsequent reconnect/online signals must not send a duplicate
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      useServerConnectionStore.getState().markEventStreamConnected();
    });
    expect(transport.runPayloads).toHaveLength(1);
  });

  it('Variant B (text-only): survives unload-aborted preflight on recovery reload, auto-resends once with same clientMessageId, and leaves no error card', async () => {
    const sessionId = 'sess-existing';
    const prompt = 'Please confirm you got these three action items: book room, send agenda, share final deck.';
    const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    seedExistingSession(sessionId);

    const view = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    const editor = typeIntoComposer(prompt);

    onlineSpy.mockReturnValue(false);
    transport.mode = 'offline';
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' });
    });

    const waitingCard = await screen.findByTestId('offline-send-card');
    expect(waitingCard.getAttribute('data-offline-card-state')).toBe('waiting');
    expect(view.container.textContent).toContain('没发出去');

    const failedUser = useSessionStore.getState().messages.find((m) => m.role === 'user' && m.metadata?.sendFailed === true)!;
    const originalClientMessageId = failedUser.id;

    // Browser returns online while dying page aborts in-flight settings/get fetch during location.reload()
    transport.mode = 'online';
    transport.preflightOfflineRemaining = 1;
    onlineSpy.mockReturnValue(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });

    // Must remain waiting for reload rather than permanently downgrading to SEND_OFFLINE_FAILED
    expect(view.container.textContent).not.toContain('连接恢复后这条消息还是没发出去');
    expect(transport.runPayloads).toHaveLength(0);

    view.unmount();
    hydrateSessionAfterRecoveryReload(sessionId);
    const reloaded = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    await act(async () => {
      useServerConnectionStore.getState().markEventStreamConnected();
    });

    await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
    expect(transport.runPayloads[0]).toMatchObject({
      sessionId,
      clientMessageId: originalClientMessageId,
      prompt,
    });

    await waitFor(() => {
      const resentUser = useSessionStore.getState().messages.find((m) => m.id === originalClientMessageId);
      expect(resentUser?.metadata?.sendFailed).toBeUndefined();
      expect(screen.queryByTestId('offline-send-card')).toBeNull();
    });
    expect(reloaded.container.textContent).not.toContain('没发出去');
    expect(reloaded.container.textContent).not.toContain('连接恢复后这条消息还是没发出去');
    expect(reloaded.container.textContent).not.toContain(GENERIC_SEND_ERROR_ZH);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      useServerConnectionStore.getState().markEventStreamConnected();
    });
    expect(transport.runPayloads).toHaveLength(1);
  });

  it('Manual edit-and-resend of a SEND_REJECTED failure with 49 B TXT attachment preserves attachment and clears the old generic error card on success', async () => {
    const sessionId = 'sess-existing';
    const prompt = 'Please confirm you got the attached notes and list the action items.';
    seedExistingSession(sessionId);

    const view = render(<ChatView />);
    await screen.findByTestId('chat-composer-textarea');
    await attach49ByteNotes(view.container);
    const editor = typeIntoComposer(prompt);

    // First send hits a non-offline rejection (SEND_REJECTED -> generic error sentence)
    transport.mode = 'run-500';
    await act(async () => {
      fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' });
    });

    await waitFor(() => expect(view.container.textContent).toContain(GENERIC_SEND_ERROR_ZH));
    expect(view.container.textContent).toContain('没发出去');
    const failedUser = useSessionStore.getState().messages.find((m) => m.role === 'user' && m.metadata?.sendFailed === true)!;
    const originalClientMessageId = failedUser.id;

    // Click "编辑重发" (Edit and resend) -> text and attachment return to composer, then press Enter to send
    transport.mode = 'online';
    const editResendBtn = screen.getByTestId('user-message-edit-resend');
    await act(async () => {
      fireEvent.click(editResendBtn);
    });
    await waitFor(() => {
      const restoredText = screen.getByTestId('chat-composer-textarea').textContent ?? '';
      expect(restoredText).toContain(prompt);
      expect(restoredText).toContain('notes.txt');
    });

    await act(async () => {
      fireEvent.keyDown(screen.getByTestId('chat-composer-textarea'), { key: 'Enter', code: 'Enter' });
    });

    await waitFor(() => expect(transport.runPayloads).toHaveLength(2));
    expect(transport.runPayloads[1]).toMatchObject({
      sessionId,
      clientMessageId: originalClientMessageId,
      prompt,
      attachments: [
        expect.objectContaining({
          name: 'notes.txt',
          size: 49,
          path: '/uploads/notes.txt',
          data: NOTES_49B,
        }),
      ],
    });

    // Simulate assistant reply appended on the resent turn
    act(() => {
      useSessionStore.getState().addMessage({
        id: 'a-reply-after-resend',
        role: 'assistant',
        content: '已收到 notes.txt，共 3 条行动项。',
        timestamp: Date.now(),
      });
    });

    await waitFor(() => {
      const resentUser = useSessionStore.getState().messages.find((m) => m.id === originalClientMessageId);
      expect(resentUser?.metadata?.sendFailed).toBeUndefined();
      expect(view.container.textContent).toContain('已收到 notes.txt，共 3 条行动项。');
      expect(view.container.textContent).not.toContain(GENERIC_SEND_ERROR_ZH);
      expect(view.container.textContent).not.toContain('没发出去');
    });
    expect(
      useSessionStore.getState().messages.some((m) => m.metadata?.retryClientMessageId === originalClientMessageId),
    ).toBe(false);
  });
});
