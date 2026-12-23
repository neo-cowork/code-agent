// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ listen: vi.fn(), native: vi.fn() }));
vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  isNativeCommandRuntimeAvailable: () => true,
  invokeNativeCommandAction: mocks.native,
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ listenTauriEvent: mocks.listen }));

import { useCuaTakeoverStop } from '../../../src/renderer/hooks/useCuaTakeoverStop';
import { shouldLightSessionFromAgentEvent } from '../../../src/renderer/stores/foreignTurnLiveStateGuard';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

// The real ipcService with its sequence filter. Only the bridge under it is a stand-in.
const SESSION = 'session-owner';
const listeners = new Map<string, Set<(event: unknown) => void>>();
const invoke = vi.fn();
let hostWindows: unknown[] = [];
let epoch = 0;

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const deliver = async (seq: number, type: string, data: unknown = null) => {
  act(() => {
    listeners.get('agent:event')?.forEach((listener) => {
      listener({ type, data, sessionId: SESSION, seq, streamEpoch: `http:${epoch}` });
    });
  });
  await flush();
};
const takeover = (pointerHeld: boolean, at: number) => ({ takeoverId: 'w1', ownerSessionId: SESSION, pointerHeld, at });
const native = async (reason: 'escape' | 'pointer_moved') => {
  act(() => { mocks.listen.mock.calls.at(-1)![1]({ payload: { reason, atMs: Date.now() } }); });
  await wait(200);
};
const cancels = () => invoke.mock.calls.filter(([channel]) => channel === 'agent:cancel').map(([, body]) => body);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  listeners.clear();
  hostWindows = [];
  epoch += 1;
  mocks.listen.mockResolvedValue(vi.fn());
  mocks.native.mockImplementation(async (name: string) => name === 'armTakeoverStop');
  invoke.mockImplementation(async (channel: string) => {
    if (channel === 'agent:list-cua-takeovers') return { at: Date.now(), windows: hostWindows };
    return channel === 'agent:cancel' ? { message: 'Cancelled' } : undefined;
  });
  vi.stubGlobal('codeAgentAPI', {
    invoke,
    on: (channel: string, listener: (event: unknown) => void) => {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set.add(listener));
      return () => { set.delete(listener); };
    },
  });
  useSessionStore.setState({ currentSessionId: SESSION });
  renderHook(useCuaTakeoverStop);
  await flush();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('hears that Neo let go of the mouse even when a later event overtakes it', async () => {
  const at = Date.now();
  await deliver(1, 'cua_takeover', { phase: 'start', ...takeover(true, at) });
  hostWindows = [takeover(true, at)];
  await deliver(3, 'tool_progress');
  await deliver(2, 'cua_takeover', { phase: 'update', ...takeover(false, at + 5) });
  await wait(1_000);

  await native('pointer_moved');
  expect(cancels()).toEqual([]);
  await native('escape');
  expect(cancels()).toEqual([{ sessionId: SESSION, origin: 'computer_takeover' }]);
});

it('asks the host when events went missing, so a lost start can still be stopped', async () => {
  await deliver(1, 'tool_progress');
  hostWindows = [takeover(false, Date.now())];
  // Event 2 opened the window and never arrived.
  await deliver(3, 'tool_progress');
  expect(mocks.native).toHaveBeenCalledWith('armTakeoverStop', expect.anything());
  await wait(1_000);
  await native('escape');
  expect(cancels()).toEqual([{ sessionId: SESSION, origin: 'computer_takeover' }]);
});

it('does not make an idle conversation look busy, although its background work operates the computer', () => {
  expect(shouldLightSessionFromAgentEvent({ type: 'tool_call_start' }, 'session-idle')).toBe(true);
  for (const phase of ['start', 'update', 'end']) {
    expect(shouldLightSessionFromAgentEvent({ type: 'cua_takeover', data: { phase } }, 'session-idle')).toBe(false);
  }
  expect(shouldLightSessionFromAgentEvent({ type: 'surface_execution' }, 'session-idle')).toBe(false);
});
