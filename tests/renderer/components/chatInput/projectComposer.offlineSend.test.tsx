// @vitest-environment jsdom
import { registerOfflineSendHarness, transport, typeIntoComposer } from './offlineSendHarness';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatView } from '../../../../src/renderer/components/ChatView';
import { ProjectComposer } from '../../../../src/renderer/components/features/projectSpace/ProjectComposer';
import { composerDraftStorageKey } from '../../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { readOfflinePendingSend } from '../../../../src/renderer/components/features/chat/ChatInput/offlinePendingSendStore';
import { useProjectChatSeedStore } from '../../../../src/renderer/stores/projectChatSeedStore';
import { useServerConnectionStore } from '../../../../src/renderer/stores/serverConnectionStore';
import { useSessionStore } from '../../../../src/renderer/stores/sessionStore';

const project = {
  id: 'proj-space-1', name: 'Weekly report', workspacePath: '/tmp/proj',
  status: 'active', createdAt: 1, updatedAt: 1,
} as const;
const key = composerDraftStorageKey(null, true, project.id)!;
const prompt = 'Summarise the weekly report';
const notice = 'offline-pending-send-notice';

async function submit(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  const view = render(<ProjectComposer project={project} />);
  await screen.findByTestId('chat-composer-textarea');
  const editor = typeIntoComposer(prompt);
  await act(async () => {
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' });
  });
  return view;
}

async function reconnect() {
  await act(async () => {
    useServerConnectionStore.getState().markEventStreamConnected();
  });
}

async function consumeSeed(view: ReturnType<typeof render>, originalId?: string) {
  const id = useProjectChatSeedStore.getState().pendingProjectChatSeed?.envelope.clientMessageId;
  expect(id).toBeTruthy();
  if (originalId) expect(id).toBe(originalId);
  view.rerender(<ChatView />);
  await waitFor(() => expect(transport.runPayloads).toHaveLength(1));
  await reconnect();
  expect(transport.runPayloads).toEqual([expect.objectContaining({ clientMessageId: id, prompt })]);
  expect(screen.queryByTestId(notice)).toBeNull();
}

describe('ProjectComposer backend reachability', () => {
  registerOfflineSendHarness();
  afterEach(() => {
    vi.restoreAllMocks();
    useProjectChatSeedStore.getState().setPendingProjectChatSeed(null);
  });

  it('sends immediately with browser offline and a reachable backend', async () => {
    const view = await submit(false);
    expect(screen.queryByTestId(notice)).toBeNull();
    await consumeSeed(view);
  });

  it('keeps a project error as an editable draft without replay', async () => {
    const fetch = transport.fetchMock.getMockImplementation()!;
    transport.fetchMock.mockImplementation(async (url, init) => String(url).includes('/api/domain/session/create')
      ? new Response(JSON.stringify({ error: 'Project unavailable' }), { status: 400 })
      : fetch(url, init));
    await submit(false);
    expect(transport.fetchMock.mock.calls.some(([url]) => String(url).includes('/api/domain/session/create'))).toBe(true);
    expect(useSessionStore.getState().error).toBeTruthy();
    expect(screen.queryByTestId(notice)).toBeNull();
    expect(readOfflinePendingSend(key)).toBeNull();
    transport.fetchMock.mockImplementation(fetch);
    await reconnect();
    expect(screen.getByTestId('chat-composer-textarea').textContent).toBe(prompt);
    expect(useProjectChatSeedStore.getState().pendingProjectChatSeed).toBeNull();
    expect(transport.runPayloads).toHaveLength(0);
  });

  it('waits on transport failure even while online and replays the original ID once', async () => {
    // A dropped response body bypasses the fetch rejection handler that normally
    // substitutes the reconnecting message. The fresh settings read also fails.
    const fetch = transport.fetchMock.getMockImplementation()!;
    transport.fetchMock.mockImplementation(async (url, init) => {
      if (String(url).includes('/api/domain/session/create')) {
        return new Response(new ReadableStream({
          start(controller) { controller.error(new TypeError('Failed to fetch')); },
        }), { status: 502 });
      }
      return fetch(url, init);
    });
    transport.mode = 'offline';
    const view = await submit(true);
    expect(useSessionStore.getState().error).toBe('Failed to fetch');
    expect(useServerConnectionStore.getState().status).toBe('ok');
    expect(screen.queryByTestId(notice)?.getAttribute('data-offline-send-state')).toBe('waiting');
    expect(transport.runPayloads).toHaveLength(0);
    const originalId = readOfflinePendingSend(key)?.clientMessageId;
    expect(originalId).toBeTruthy();
    transport.fetchMock.mockImplementation(fetch);
    transport.mode = 'online';
    await reconnect();
    await consumeSeed(view, originalId);
  });
});
