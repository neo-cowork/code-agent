// @vitest-environment jsdom
import {
  registerOfflineSendHarness, seedBlankProjectSession, seedExistingSession, transport, typeIntoComposer,
} from './offlineSendHarness';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatView } from '../../../../src/renderer/components/ChatView';
import { composerDraftStorageKey } from '../../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { readOfflinePendingSend } from '../../../../src/renderer/components/features/chat/ChatInput/offlinePendingSendStore';
import { useServerConnectionStore } from '../../../../src/renderer/stores/serverConnectionStore';
import { useSessionStore } from '../../../../src/renderer/stores/sessionStore';
import { OFFLINE_AUTO_REPLAY_MAX_AGE_MS } from '../../../../src/renderer/utils/offlineSend';

const prompt = 'Summarize the meeting notes in three points';
const online = () => window.dispatchEvent(new Event('online'));

async function sendOffline(surface: 'A' | 'B', browserOffline = true) {
  const sessionId = surface === 'A' ? 'sess-new-project' : 'sess-existing';
  const noticeId = surface === 'A' ? 'offline-pending-send-notice' : 'offline-send-card';
  const stateAttribute = surface === 'A' ? 'data-offline-send-state' : 'data-offline-card-state';
  const onlineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  if (surface === 'A') seedBlankProjectSession(sessionId);
  else seedExistingSession(sessionId);
  render(<ChatView />);
  await screen.findByTestId('chat-composer-textarea');
  // This older event must not authorize replay of the failure below.
  act(() => { online(); });

  const editor = typeIntoComposer(prompt);
  onlineSpy.mockReturnValue(!browserOffline);
  transport.mode = 'offline';
  await act(async () => fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' }));
  expect((await screen.findByTestId(noticeId)).getAttribute(stateAttribute)).toBe('waiting');
  const clientMessageId = surface === 'A'
    ? readOfflinePendingSend(composerDraftStorageKey(sessionId, false))?.clientMessageId
    : useSessionStore.getState().messages.find((message) => message.metadata?.sendFailed)?.id;
  expect(clientMessageId).toBeTruthy();

  return {
    clientMessageId, noticeId, stateAttribute,
    recover: async () => {
      transport.mode = 'online';
      onlineSpy.mockReturnValue(true);
      await act(async () => { online(); });
    },
  };
}

describe('Browser online recovery without an event stream reconnect', { timeout: 60_000 }, () => {
  // Keep the background health probe independent of failed sends in this suite.
  registerOfflineSendHarness({ healthReachable: true });
  afterEach(() => vi.restoreAllMocks());

  it.each(['A', 'B'] as const)('Surface %s replays exactly once with the original ID', async (surface) => {
    const revision = useServerConnectionStore.getState().eventStreamRevision;
    const pending = await sendOffline(surface);
    expect(transport.runPayloads).toHaveLength(0);

    await pending.recover();
    await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
    expect(useServerConnectionStore.getState().eventStreamRevision).toBe(revision);
    expect(transport.runPayloads[0]).toMatchObject({ prompt, clientMessageId: pending.clientMessageId });
    await waitFor(() => expect(screen.queryByTestId(pending.noticeId)).toBeNull());

    await act(async () => useServerConnectionStore.getState().markEventStreamConnected());
    expect(transport.runPayloads).toHaveLength(1);
  });

  it.each(['A', 'B'] as const)('Surface %s ignores an online event that preceded the failure', async (surface) => {
    const pending = await sendOffline(surface, false);
    transport.mode = 'online';
    await act(async () => useServerConnectionStore.setState({ status: 'ok' }));
    expect(transport.runPayloads).toHaveLength(0);
    expect(screen.getByTestId(pending.noticeId).getAttribute(pending.stateAttribute)).toBe('waiting');
  });

  it('waits for healthy server status after an online event', async () => {
    const pending = await sendOffline('B');
    const revision = useServerConnectionStore.getState().eventStreamRevision;
    act(() => useServerConnectionStore.setState({ status: 'recovering' }));
    await pending.recover();
    expect(transport.runPayloads).toHaveLength(0);
    expect(screen.getByTestId(pending.noticeId).getAttribute(pending.stateAttribute)).toBe('waiting');

    await act(async () => useServerConnectionStore.setState({ status: 'ok' }));
    await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
    expect(useServerConnectionStore.getState().eventStreamRevision).toBe(revision);
  });

  it.each(['A', 'B'] as const)('Surface %s leaves expired messages for manual retry', async (surface) => {
    const pending = await sendOffline(surface);
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + OFFLINE_AUTO_REPLAY_MAX_AGE_MS * 2);

    await pending.recover();
    await waitFor(() => {
      expect(screen.getByTestId(pending.noticeId).getAttribute(pending.stateAttribute))
        .toBe(surface === 'A' ? 'replay_failed' : 'failed');
    });
    expect(transport.runPayloads).toHaveLength(0);
  });

  it('reconciles a message confirmed in history when the browser comes online', async () => {
    const pending = await sendOffline('B');
    await act(async () => {
      const store = useSessionStore.getState();
      store.setMessages(store.messages.map((message) => message.id === pending.clientMessageId
        ? { ...message, metadata: undefined }
        : message));
      await pending.recover();
    });
    expect(screen.queryByTestId(pending.noticeId)).toBeNull();
    expect(transport.runPayloads).toHaveLength(0);
  });
});
