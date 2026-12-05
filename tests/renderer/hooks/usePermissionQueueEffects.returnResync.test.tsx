// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RENDERER_POLLING } from '../../../src/shared/constants';
import type { PermissionRequest } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { createHttpCodeAgentAPI } from '../../../src/renderer/api/httpTransport';
import { usePermissionQueueEffects } from '../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const BASE_URL = 'http://localhost:8180';
const SESSION_ID = 'weekly-report';
const request: PermissionRequest = {
  id: 'report-approval',
  sessionId: SESSION_ID,
  type: 'file_write',
  tool: 'Write',
  details: { path: 'report.md' },
  timestamp: 100,
};

class TestEventSource {
  static current: TestEventSource;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor() {
    TestEventSource.current = this;
  }

  close() {}
}

function mountQueue() {
  return renderHook(() => {
    const state = useAppStore();
    usePermissionQueueEffects({
      ...state,
      currentSessionId: SESSION_ID,
      lastEventAtRef: useRef(0),
    });
  });
}

function waitForResync() {
  return act(async () => { await vi.advanceTimersByTimeAsync(RENDERER_POLLING.PERMISSION_RETURN_RESYNC_DELAY); });
}

describe('pending permissions on renderer return', () => {
  const visibility = vi.fn<() => DocumentVisibilityState>();
  const fetchSnapshot = vi.fn<typeof globalThis.fetch>();

  beforeEach(() => {
    vi.useFakeTimers();
    visibility.mockReset().mockReturnValue('hidden');
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(visibility);
    vi.stubGlobal('EventSource', TestEventSource);
    vi.stubGlobal('fetch', fetchSnapshot.mockReset());
    window.codeAgentAPI = createHttpCodeAgentAPI(BASE_URL);
    useSessionStore.setState({ currentSessionId: SESSION_ID });
    useAppStore.setState({
      pendingPermissionRequest: null,
      pendingPermissionSessionId: null,
      queuedPermissionRequests: {},
      resolvedPermissionRequests: {},
    });
  });

  afterEach(() => {
    cleanup();
    delete window.codeAgentAPI;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('recovers a write whose live event was missed and coalesces a return burst', async () => {
    mountQueue();
    fetchSnapshot.mockResolvedValue(Response.json([request]));
    window.dispatchEvent(new Event('focus'));
    await waitForResync();
    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();

    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('focus'));
    await waitForResync();

    expect(useAppStore.getState().pendingPermissionRequest).toEqual(request);
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(fetchSnapshot).toHaveBeenCalledWith(
      `${BASE_URL}/api/agent/list-pending-permissions`,
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('does not re-add a request answered while hidden when focus returns', async () => {
    mountQueue();
    fetchSnapshot.mockResolvedValue(Response.json([]));
    visibility.mockReturnValue('visible');
    window.dispatchEvent(new Event('focus'));
    await waitForResync();

    expect(fetchSnapshot).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
    expect(useAppStore.getState().queuedPermissionRequests).toEqual({});
  });

  it('discards a response overtaken by a resolution and fetches current host state', async () => {
    mountQueue();
    const snapshot = Promise.withResolvers<Response>();
    fetchSnapshot.mockReturnValueOnce(snapshot.promise).mockResolvedValueOnce(Response.json([]));
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await waitForResync();
    expect(fetchSnapshot).toHaveBeenCalledTimes(1);

    await act(async () => {
      TestEventSource.current.onmessage?.({ data: JSON.stringify({
        channel: IPC_CHANNELS.PERMISSION_SYNC,
        args: { sessionId: request.sessionId, request: { ...request, resolved: true, resolvedBy: 'companion' } },
      }) });
      snapshot.resolve(Response.json([request]));
    });
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
    await waitForResync();
    expect(fetchSnapshot).toHaveBeenCalledTimes(2);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });

  it('stays idle without a command bridge', async () => {
    delete window.codeAgentAPI;
    const warn = vi.spyOn(console, 'warn');
    mountQueue();
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await waitForResync();

    expect(warn.mock.calls.filter(([line]) => String(line).includes('[permissionReturnResync]'))).toEqual([]);
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });

  it('drops a scheduled read and stops listening once unmounted', async () => {
    const { unmount } = mountQueue();
    fetchSnapshot.mockResolvedValue(Response.json([request]));
    visibility.mockReturnValue('visible');
    window.dispatchEvent(new Event('focus'));
    unmount();
    await waitForResync();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    await waitForResync();

    expect(fetchSnapshot).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingPermissionRequest).toBeNull();
  });
});
