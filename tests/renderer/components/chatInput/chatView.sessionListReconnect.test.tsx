// @vitest-environment jsdom
import { registerOfflineSendHarness, seedExistingSession, transport } from './offlineSendHarness';
import React from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatView } from '../../../../src/renderer/components/ChatView';
import { SidebarSessionList, type SidebarSessionListProps } from '../../../../src/renderer/components/features/sidebar/SidebarSessionList';
import { useSidebarSessionActions, type UseSidebarSessionActionsParams } from '../../../../src/renderer/components/features/sidebar/useSidebarSessionActions';
import { zh } from '../../../../src/renderer/i18n';
import { mergeFailedSendOutbox, recordFailedSend } from '../../../../src/renderer/stores/failedSendOutbox';
import { useMessageActionStore } from '../../../../src/renderer/stores/messageActionStore';
import { useServerConnectionStore } from '../../../../src/renderer/stores/serverConnectionStore';
import { rememberLastViewedSession } from '../../../../src/renderer/stores/sessionBootDraft';
import { registerBootSettingsRetry } from '../../../../src/renderer/stores/sessionListReconnect';
import { resetSessionListLoadState, useSessionListLoadStore } from '../../../../src/renderer/stores/sessionListPagination';
import { initializeSessionStore, reloadSessionsForAuthChange, useSessionStore } from '../../../../src/renderer/stores/sessionStore';
import {
  clearOfflineOutboxFailureRevision, OFFLINE_SEND_PENDING_CODE, recordOfflineOutboxPendingRevisionIfNeeded,
} from '../../../../src/renderer/utils/offlineSend';

const sessionId = 'sess-existing';
const clientMessageId = 'held-user';
const online = () => window.dispatchEvent(new Event('online'));
const stream = () => useServerConnectionStore.getState().markEventStreamConnected();

async function failedBoot() {
  seedExistingSession(sessionId);
  const { sessions: [session], messages } = useSessionStore.getState();
  rememberLastViewedSession(sessionId);
  recordFailedSend(sessionId, {
    role: 'user', id: clientMessageId, timestamp: 30, content: 'Read notes',
    attachments: [{ id: 'notes', name: 'notes.txt', type: 'file', category: 'text', path: '/uploads/notes.txt', size: 5, mimeType: 'text/plain' }],
    metadata: { sendFailed: true },
  }, {
    role: 'assistant', id: 'held-card', timestamp: 31, content: '',
    metadata: { sendFailureCode: OFFLINE_SEND_PENDING_CODE, retrySessionId: sessionId, retryClientMessageId: clientMessageId },
  });
  recordOfflineOutboxPendingRevisionIfNeeded(sessionId, clientMessageId, OFFLINE_SEND_PENDING_CODE);
  // A reload loses the JS revision map but keeps the same-tab ticket.
  clearOfflineOutboxFailureRevision(sessionId, clientMessageId);
  useServerConnectionStore.setState({ eventStreamRevision: 0 });
  useSessionStore.setState({ sessions: [], messages: [], currentSessionId: null });
  transport.mode = 'offline';
  const browser = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const load = vi.spyOn(useSessionStore.getState(), 'loadSessions');
  await initializeSessionStore();
  // Initialization binds once per renderer. Re-enter the same boot path on subsequent cases.
  if (!load.mock.calls.length) await reloadSessionsForAuthChange();
  expect(load).toHaveBeenCalledOnce();
  expect(useSessionListLoadStore.getState().error).toBe(true);
  load.mockClear();
  const original = transport.fetchMock.getMockImplementation() as typeof fetch;
  transport.fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    const ok = (data: unknown) => new Response(JSON.stringify({ success: true, data }));
    if (url.endsWith('/session/list')) return ok([{ ...session, id: 'newer' }, session]);
    if (url.endsWith('/session/load')) return ok({ ...session, messages, todos: [] });
    return original(input, init);
  });
  await act(async () => { render(<ChatView />); });
  expect(screen.queryByTestId('offline-send-card')?.getAttribute('data-offline-card-state')).toBe('waiting');
  expect(useSessionStore.getState()).toMatchObject({ currentSessionId: sessionId, offlineRestoredSessionId: sessionId });
  const regenerate = vi.spyOn(useMessageActionStore.getState(), 'regenerateMessage');
  expect(transport.runPayloads).toHaveLength(0);
  browser.mockReturnValue(true);
  transport.mode = 'online';
  return { load, regenerate, browser };
}

describe('failed offline session boot', { timeout: 60_000 }, () => {
  registerOfflineSendHarness({ healthReachable: true });
  afterEach(() => { resetSessionListLoadState(); vi.restoreAllMocks(); });

  it('keeps the waiting card visible after reload with the original text and attachment', async () => {
    await failedBoot();
    expect(screen.getByTestId('offline-send-card').getAttribute('data-offline-card-state')).toBe('waiting');
    expect(screen.getByText(zh.chatInput.offlineHistoryNotice)).toBeTruthy();
    expect(document.body.textContent).toContain('Read notes');
    expect(document.body.textContent).toContain('notes.txt');
    expect(transport.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/run'))).toHaveLength(0);
  });

  it.each(['(a) stream', '(b) online', '(c) both'])('%s restores and replays once', async (trigger) => {
    const { load, regenerate } = await failedBoot();
    await act(async () => {
      if (!trigger.includes('stream')) online();
      if (!trigger.includes('online')) stream();
    });
    expect(load).toHaveBeenCalledOnce();
    await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
    expect(useSessionStore.getState().currentSessionId).toBe(sessionId);
    expect(screen.queryByText(zh.chatInput.offlineHistoryNotice)).toBeNull();
    expect(useSessionStore.getState().messages.map(message => message.id)).toContain('u-prev');
    expect(transport.runPayloads[0]).toMatchObject({ clientMessageId, sessionId, attachments: [{ name: 'notes.txt' }] });
    await act(async () => { stream(); online(); });
    expect(load).toHaveBeenCalledOnce();
    expect(regenerate).toHaveBeenCalledExactlyOnceWith('held-card');
    expect(transport.runPayloads).toHaveLength(1);
  });

  it.each(['network', 'missing', 'auth reset'])('keeps unsent turns and offers history retry on %s load failure', async failure => {
    const { regenerate } = await failedBoot();
    const original = transport.fetchMock.getMockImplementation() as typeof fetch;
    transport.fetchMock.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/session/load')) return original(input, init);
      if (failure === 'network') throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify({ success: true, data: null }));
    });
    const unregister = registerBootSettingsRetry(async () => {
      if (failure === 'auth reset') await reloadSessionsForAuthChange({ principalChanged: true });
    });
    try {
      await act(async () => { online(); stream(); });
    } finally {
      unregister();
    }
    expect(regenerate).not.toHaveBeenCalled();
    expect(screen.getByTestId('offline-send-card').getAttribute('data-offline-card-state')).toBe('waiting');
    const error = screen.getByTestId('session-load-error');
    expect(error.textContent).toContain(zh.sidebar.loadSessionFailed);
    transport.fetchMock.mockImplementation(original);
    await act(async () => { fireEvent.click(within(error).getByRole('button')); });
    await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
    expect(screen.queryByTestId('session-load-error')).toBeNull();
    expect(regenerate).toHaveBeenCalledExactlyOnceWith('held-card');
  });

  it('reconciles an already accepted id before any replay', async () => {
    const { regenerate } = await failedBoot();
    const original = transport.fetchMock.getMockImplementation() as typeof fetch;
    transport.fetchMock.mockImplementation(async (input, init) => {
      const response = await original(input, init);
      if (!String(input).endsWith('/session/load')) return response;
      const result = await response.json();
      result.data.messages.push({ id: clientMessageId, role: 'user', content: 'Read notes', timestamp: 30 });
      return new Response(JSON.stringify(result));
    });
    await act(async () => { stream(); online(); });
    expect(regenerate).not.toHaveBeenCalled();
    expect(mergeFailedSendOutbox(sessionId, [], [])).toHaveLength(0);
    expect(screen.queryByTestId('offline-send-card')).toBeNull();
    expect(useSessionStore.getState().messages.filter(message => message.id === clientMessageId)).toHaveLength(1);
  });

  it('(d) keeps another chat and its outbox separate', async () => {
    const { load, regenerate } = await failedBoot();
    act(() => seedExistingSession('newer'));
    await act(async () => { stream(); online(); });
    expect(load).toHaveBeenCalledOnce();
    expect(useSessionStore.getState().currentSessionId).toBe('newer');
    expect(regenerate).not.toHaveBeenCalled();
    expect(transport.runPayloads).toHaveLength(0);
    expect(mergeFailedSendOutbox(sessionId, [], []).map(message => message.id)).toContain(clientMessageId);
  });

  it('(e) sidebar retry opens the remembered chat', async () => {
    const { load } = await failedBoot();
    const props = {
      groups: [], projectMetaById: {}, sessionItemProps: {}, searchQuery: '', filteredSessionsEmpty: true,
    } as unknown as SidebarSessionListProps;
    render(<SidebarSessionList {...props} />);
    await act(async () => { fireEvent.click(within(screen.getByTestId('sidebar-list-error')).getByRole('button')); });
    expect(load).toHaveBeenCalledOnce();
    expect(useSessionStore.getState().currentSessionId).toBe(sessionId);
    expect(screen.queryByTestId('sidebar-list-error')).toBeNull();
  });

  it('waits for boot settings before hydrating the chat and replaying', async () => {
    const { regenerate } = await failedBoot();
    let finish!: () => void;
    const settings = new Promise<void>((resolve) => { finish = resolve; });
    const retry = vi.fn(() => settings);
    const unregister = registerBootSettingsRetry(retry);
    try {
      await act(async () => { stream(); online(); });
      expect(retry).toHaveBeenCalledOnce();
      expect(useSessionListLoadStore.getState().loading).toBe(false);
      expect(useSessionStore.getState()).toMatchObject({ currentSessionId: sessionId, offlineRestoredSessionId: sessionId });
      expect(regenerate).not.toHaveBeenCalled();
      await act(async () => { finish(); });
      await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
      expect(regenerate).toHaveBeenCalledExactlyOnceWith('held-card');
    } finally {
      unregister();
    }
  });

  it('shares the list read when boot identity recovery already refreshed it', async () => {
    const { load, regenerate } = await failedBoot();
    const unregister = registerBootSettingsRetry(async (canRestoreSession) => {
      expect(canRestoreSession()).toBe(true);
      await reloadSessionsForAuthChange({ principalChanged: false });
    });
    try {
      await act(async () => { stream(); online(); });
      await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
      expect(load).toHaveBeenCalledOnce();
      expect(regenerate).toHaveBeenCalledExactlyOnceWith('held-card');
    } finally {
      unregister();
    }
  });

  it('waits for health after online and respects a chat selected during the refetch', async () => {
    const { load, regenerate } = await failedBoot();
    act(() => {
      useServerConnectionStore.getState().setStatus('recovering');
      online();
    });
    expect(load).not.toHaveBeenCalled();
    await act(async () => {
      useServerConnectionStore.getState().setStatus('ok');
      seedExistingSession('newer');
    });
    expect(load).toHaveBeenCalledOnce();
    expect(useSessionStore.getState().currentSessionId).toBe('newer');
    expect(regenerate).not.toHaveBeenCalled();
  });

  it('honors New task clicked while the API cannot assign a session id', async () => {
    const { browser, regenerate } = await failedBoot();
    browser.mockReturnValue(false);
    transport.mode = 'offline';
    const createSession = vi.spyOn(useSessionStore.getState(), 'createSession');
    const actions = renderHook(() => useSidebarSessionActions({
      currentSessionId: sessionId, createSession, clearPlanningState: vi.fn(), t: zh,
    } as unknown as UseSidebarSessionActionsParams));
    await act(async () => actions.result.current.handleNewChat());
    expect(createSession).not.toHaveBeenCalled();
    expect(useSessionStore.getState()).toMatchObject({ currentSessionId: null, messages: [] });
    expect(screen.queryByTestId('offline-send-card')).toBeNull();
    expect(mergeFailedSendOutbox(sessionId, [], []).map(message => message.id)).toContain(clientMessageId);
    browser.mockReturnValue(true);
    transport.mode = 'online';
    const unregister = registerBootSettingsRetry(async (canRestoreSession) => {
      expect(canRestoreSession()).toBe(false);
    });
    try {
      await act(async () => { online(); stream(); });
    } finally {
      unregister();
    }
    expect(createSession).toHaveBeenCalledOnce();
    expect(useSessionStore.getState().currentSessionId).toBe('sess-created-1');
    expect(regenerate).not.toHaveBeenCalled();
    expect(transport.runPayloads).toHaveLength(0);
  });
});
