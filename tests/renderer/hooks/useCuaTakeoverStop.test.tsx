// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  on: vi.fn(),
  off: vi.fn(),
  invoke: vi.fn(),
  listen: vi.fn(),
  unlisten: vi.fn(),
  native: vi.fn(),
  available: true,
}));
vi.mock('../../../src/renderer/services/ipcService', () => {
  const service = { on: mocks.on, invoke: mocks.invoke, invokeDomain: vi.fn(), isAvailable: () => true };
  return { default: service, ipcService: service };
});
vi.mock('../../../src/renderer/services/nativeCommandFacade', () => ({
  isNativeCommandRuntimeAvailable: () => mocks.available,
  invokeNativeCommandAction: mocks.native,
}));
vi.mock('../../../src/renderer/services/tauriPluginFacade', () => ({ listenTauriEvent: mocks.listen }));

import { recordTransportFailure } from '../../../src/renderer/api/transportFailures';
import { TakeoverStopNotice } from '../../../src/renderer/components/features/chat/TakeoverStopNotice';
import { useCuaTakeoverStop } from '../../../src/renderer/hooks/useCuaTakeoverStop';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { usePendingStopStore } from '../../../src/renderer/stores/pendingStopStore';
import { useServerConnectionStore } from '../../../src/renderer/stores/serverConnectionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { isRewindDoublePress, useTakeoverStopStore } from '../../../src/renderer/stores/takeoverStopStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';

const OWNER = 'session-owner';
const OTHER = 'session-other';

describe('emergency stop while Neo operates the computer', () => {
  let installed = true;
  let cancelResponse: () => Promise<unknown>;
  /** What the host would list as open right now. */
  const host = new Map<string, { takeoverId: string; ownerSessionId: string; pointerHeld: boolean; at: number }>();
  let hostAnswers = true;

  const agentEvent = (event: unknown) => mocks.on.mock.calls
    .filter(([channel]) => channel === 'agent:event').at(-1)![1](event);
  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const signal = async (phase: 'start' | 'update' | 'end', extra: Record<string, unknown> = {}) => {
    const data = { phase, takeoverId: 'w1', ownerSessionId: OWNER, pointerHeld: false, at: Date.now(), ...extra };
    if (phase === 'end') host.delete(data.takeoverId);
    else host.set(data.takeoverId, data);
    act(() => { agentEvent({ type: 'cua_takeover', data, sessionId: data.ownerSessionId }); });
    await flush();
  };
  const event = async (type: string, sessionId: string, data: unknown = null) => {
    act(() => { agentEvent({ type, data, sessionId }); });
    await flush();
  };
  const reconnect = async () => {
    act(() => { useServerConnectionStore.getState().markEventStreamConnected(); });
    await flush();
  };
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const native = async (reason: 'escape' | 'pointer_moved', atMs = Date.now()) => {
    act(() => { mocks.listen.mock.calls.at(-1)![1]({ payload: { reason, atMs } }); });
    await flush();
  };
  const commands = () => mocks.native.mock.calls.map(([name, payload]) => (
    name === 'setTakeoverPointer' ? `pointer:${payload.held}` : name.replace('TakeoverStop', '')
  ));
  const cancels = () => mocks.invoke.mock.calls.filter(([channel]) => channel === 'agent:cancel').map(([, body]) => body);
  const mount = async () => {
    const view = renderHook(useCuaTakeoverStop);
    await flush();
    mocks.native.mockClear();
    return view;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    installed = true;
    host.clear();
    hostAnswers = true;
    mocks.available = true;
    cancelResponse = async () => ({ message: 'Cancelled', runId: 'run-1' });
    mocks.on.mockReturnValue(mocks.off);
    mocks.listen.mockResolvedValue(mocks.unlisten);
    mocks.native.mockImplementation(async (name: string) => (name === 'armTakeoverStop' ? installed : undefined));
    mocks.invoke.mockImplementation(async (channel: string) => {
      if (channel === 'agent:cancel') return cancelResponse();
      if (channel === 'agent:list-cua-takeovers' && hostAnswers) return { at: Date.now(), windows: [...host.values()] };
      return undefined;
    });
    window.sessionStorage.clear();
    usePendingStopStore.setState({ entries: {} });
    useTakeoverStopStore.setState({ listening: false, releasedAt: 0, stoppedSessionId: null, announcedSessionId: null });
    useAppStore.setState({ language: 'zh', processingSessionIds: new Set([OWNER, OTHER]) });
    useSessionStore.setState({ currentSessionId: OWNER });
    useTaskStore.setState({ sessionStates: { [OWNER]: { status: 'running' }, [OTHER]: { status: 'running' } } });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('cancels only the conversation that operates the computer, once, through the ordinary Stop', async () => {
    await mount();
    await signal('start');
    expect(commands()).toEqual(['arm']);

    await native('escape');
    await native('escape');
    expect(cancels()).toEqual([{ sessionId: OWNER, origin: 'computer_takeover' }]);
    expect(useTaskStore.getState().sessionStates[OWNER]?.status).toBe('cancelled');
    expect(useTaskStore.getState().sessionStates[OTHER]?.status).toBe('running');
    expect(useAppStore.getState().processingSessionIds).toEqual(new Set([OTHER]));

    // A late write signal of the stopped run must not start the listener again.
    await signal('update');
    expect(commands()).toEqual(['arm', 'disarm', 'disarm']);
    expect(mocks.native).toHaveBeenLastCalledWith('disarmTakeoverStop', { notice: '已停下，电脑交还给你' });
  });

  it.each([
    ['zh', '连按两次 Esc 停止', '已停下，电脑交还给你'],
    ['en', 'Press Esc twice to stop', 'Stopped. The computer is yours again.'],
  ] as const)('tells the user in %s', async (language, hint, stopped) => {
    useAppStore.setState({ language });
    await mount();
    await signal('start');
    expect(mocks.native).toHaveBeenCalledWith('armTakeoverStop', { hint });
    render(<><TakeoverStopNotice sessionId={OWNER} /><TakeoverStopNotice sessionId={OTHER} /></>);
    expect(screen.queryByRole('status')).toBeNull();
    await native('escape');
    expect(screen.getAllByRole('status').map((node) => node.textContent)).toEqual([stopped]);
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('follows the pointer only while a call holds it', async () => {
    await mount();
    await signal('start', { pointerHeld: true });
    await signal('update', { pointerHeld: false });
    await signal('update', { pointerHeld: true });
    expect(commands()).toEqual(['arm', 'pointer:true', 'pointer:false', 'pointer:true']);
  });

  it('stops on a mouse move made while Neo held the pointer', async () => {
    await mount();
    await signal('start', { pointerHeld: true });
    await vi.advanceTimersByTimeAsync(50);
    await native('pointer_moved');
    expect(cancels()).toEqual([]);
    await signal('update', { pointerHeld: false, at: Date.now() + 20 });
    await act(async () => { await vi.advanceTimersByTimeAsync(120); });
    expect(cancels()).toEqual([{ sessionId: OWNER, origin: 'computer_takeover' }]);
  });

  it('ignores a mouse move made right after Neo let go, even when the signals cross', async () => {
    await mount();
    await signal('start', { pointerHeld: true });
    await vi.advanceTimersByTimeAsync(50);
    const letGo = Date.now();
    await vi.advanceTimersByTimeAsync(10);
    await native('pointer_moved');
    await signal('update', { pointerHeld: false, at: letGo });
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(cancels()).toEqual([]);
  });

  it('says so once Neo lets go of the desktop, without waiting for the run to wind down, and only once', async () => {
    await mount();
    render(<TakeoverStopNotice sessionId={OWNER} />);
    await signal('start');
    await signal('start', { takeoverId: 'sub-agent' });
    let settle = (_response: unknown): void => {};
    cancelResponse = () => new Promise((resolve) => { settle = resolve; });
    await native('escape');
    await signal('end');
    expect(screen.queryByRole('status')).toBeNull();
    await signal('end', { takeoverId: 'sub-agent' });
    expect(screen.getByRole('status').textContent).toBe('已停下，电脑交还给你');
    const notices = () => mocks.native.mock.calls.filter(([, payload]) => payload?.notice).length;
    expect(notices()).toBe(1);

    await wait(8_000);
    settle({ message: 'Cancelled', runId: 'run-1' });
    await flush();
    expect(screen.queryByRole('status')).toBeNull();
    expect(notices()).toBe(1);

    // A later operation that ends by itself was not stopped by anybody.
    await signal('start', { takeoverId: 'w2' });
    await signal('end', { takeoverId: 'w2' });
    await signal('end', { takeoverId: 'sub-agent' });
    expect(screen.queryByRole('status')).toBeNull();
    expect(notices()).toBe(1);

    // The next stop is announced again.
    await signal('start', { takeoverId: 'w3' });
    await native('escape');
    await signal('end', { takeoverId: 'w3' });
    expect(screen.getByRole('status')).toBeTruthy();
    expect(notices()).toBe(2);
    settle({ message: 'Cancelled', runId: 'run-1' });
    await flush();
    expect(notices()).toBe(2);
  });

  it('takes the notice back when the stop fails after Neo let go', async () => {
    await mount();
    render(<TakeoverStopNotice sessionId={OWNER} />);
    await signal('start');
    let fail = (_error: unknown): void => {};
    cancelResponse = () => new Promise((_resolve, reject) => { fail = reject; });
    await native('escape');
    await signal('end');
    expect(screen.getByRole('status')).toBeTruthy();
    fail(Object.assign(new Error('HTTP 500'), { status: 500 }));
    await flush();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('stops the conversation operating the desktop now, not one that is only between two writes', async () => {
    await mount();
    await signal('start', { takeoverId: 'a', ownerSessionId: OTHER });
    await wait(1_000);
    await signal('start', { takeoverId: 'b' });
    await wait(1_000);

    await native('escape');
    expect(cancels()).toEqual([{ sessionId: OWNER, origin: 'computer_takeover' }]);
    expect(useTaskStore.getState().sessionStates[OTHER]?.status).toBe('running');
    // The other run is still open, so the listener stays and nobody claims the computer is free.
    expect(commands()).toEqual(['arm']);
    expect(useTakeoverStopStore.getState().listening).toBe(true);

    // Its next write makes it the one a new gesture means.
    await signal('end', { takeoverId: 'b' });
    await signal('update', { takeoverId: 'a', ownerSessionId: OTHER });
    await wait(1_000);
    await native('escape');
    expect(cancels().slice(1)).toEqual([{ sessionId: OTHER, origin: 'computer_takeover' }]);
    expect(commands()).toEqual(['arm', 'disarm', 'disarm']);
  });

  it('a mouse move stops the run that held the pointer, not one working in the background', async () => {
    await mount();
    await signal('start', { takeoverId: 'b', pointerHeld: true });
    // Signals of two runs travel on two streams, so the background one can arrive last.
    await signal('start', { takeoverId: 'a', ownerSessionId: OTHER, at: Date.now() - 1_000 });
    await wait(50);
    await native('pointer_moved');
    await wait(120);
    expect(cancels()).toEqual([{ sessionId: OWNER, origin: 'computer_takeover' }]);
    expect(useTaskStore.getState().sessionStates[OTHER]?.status).toBe('running');
  });

  it('a mouse move never stops a run that took the pointer after it', async () => {
    await mount();
    await signal('start', { takeoverId: 'b', pointerHeld: true });
    await wait(50);
    await native('pointer_moved');
    await signal('end', { takeoverId: 'b', at: Date.now() + 10 });
    await signal('start', { takeoverId: 'c', ownerSessionId: OTHER, pointerHeld: true, at: Date.now() + 20 });
    await wait(120);
    expect(cancels()).toEqual([]);
  });

  it.each([
    ['the operation ends', () => signal('end')],
    ['the run completes', async () => { host.clear(); await event('agent_complete', OWNER); }],
    ['the run fails', async () => { host.clear(); await event('error', OWNER, { message: 'boom' }); }],
    ['the run completes and the host cannot be asked', async () => { hostAnswers = false; await event('agent_complete', OWNER); }],
    ['the run ended while the event stream was down', async () => { host.clear(); await wait(10); await reconnect(); }],
  ])('stops listening when %s', async (_label, end) => {
    await mount();
    await signal('start');
    await wait(10);
    expect(useTakeoverStopStore.getState().listening).toBe(true);
    await end();
    await flush();
    expect(commands()).toEqual(['arm', 'disarm']);
    expect(useTakeoverStopStore.getState().listening).toBe(false);
    await native('escape');
    expect(cancels()).toEqual([]);
  });

  it.each([
    ['the event stream reconnects between two writes', reconnect],
    ['another conversation finishes', () => event('agent_complete', OTHER)],
    ['the conversation finishes its answer while its background work goes on', () => event('agent_complete', OWNER)],
  ])('keeps listening when %s', async (_label, happen) => {
    await mount();
    await signal('start');
    await wait(1_000);
    await happen();
    expect(commands()).toEqual(['arm']);
    await native('escape');
    expect(cancels()).toEqual([{ sessionId: OWNER, origin: 'computer_takeover' }]);
  });

  it('listens again after a reload without waiting for the next write', async () => {
    host.set('w1', { takeoverId: 'w1', ownerSessionId: OWNER, pointerHeld: false, at: Date.now() - 1_000 });
    renderHook(useCuaTakeoverStop);
    await flush();
    expect(commands()).toEqual(['disarm', 'arm']);
    await native('escape');
    expect(cancels()).toEqual([{ sessionId: OWNER, origin: 'computer_takeover' }]);
  });

  it('delivers a stop that could not be sent as soon as the host is back, only for the same operation', async () => {
    useSessionStore.setState({ currentSessionId: OTHER });
    await mount();
    await signal('start');
    cancelResponse = async () => { recordTransportFailure('agent:cancel', null, 'Failed to fetch'); return undefined; };
    await native('escape');
    expect(cancels()).toHaveLength(1);
    expect(useTakeoverStopStore.getState().stoppedSessionId).toBeNull();
    expect(usePendingStopStore.getState().entries[OWNER]?.origin).toBe('computer_takeover');

    cancelResponse = async () => ({ message: 'Cancelled', runId: 'run-1' });
    await wait(1_000);
    await reconnect();
    expect(cancels()).toEqual([1, 2].map(() => ({ sessionId: OWNER, origin: 'computer_takeover' })));
    expect(useTakeoverStopStore.getState().stoppedSessionId).toBe(OWNER);
    expect(mocks.native).toHaveBeenLastCalledWith('disarmTakeoverStop', { notice: '已停下，电脑交还给你' });

    await signal('start', { takeoverId: 'w2' });
    await reconnect();
    expect(cancels()).toHaveLength(2);
  });

  it('stops listening when the page goes away, and clears what a reloaded page left behind', async () => {
    const view = renderHook(useCuaTakeoverStop);
    await flush();
    expect(commands()).toEqual(['disarm']);
    await signal('start');
    view.unmount();
    await flush();
    expect(commands()).toEqual(['disarm', 'arm', 'disarm']);
    expect(mocks.off).toHaveBeenCalled();
    expect(mocks.unlisten).toHaveBeenCalled();
  });

  it('listens again when the stop could not be delivered, and does not claim it stopped', async () => {
    await mount();
    await signal('start');
    cancelResponse = async () => { throw Object.assign(new Error('HTTP 500'), { status: 500 }); };
    await native('escape');
    expect(useTakeoverStopStore.getState().stoppedSessionId).toBeNull();
    expect(commands()).toEqual(['arm', 'disarm', 'arm']);
    cancelResponse = async () => ({ message: 'Cancelled', runId: 'run-1' });
    await native('escape');
    expect(cancels()).toHaveLength(2);
    expect(useTakeoverStopStore.getState().stoppedSessionId).toBe(OWNER);
  });

  it('leaves two Esc presses to the rewind panel unless the listener is installed', async () => {
    const press = (last: { current: number }) => {
      const first = isRewindDoublePress(last);
      vi.advanceTimersByTime(200);
      return [first, isRewindDoublePress(last)];
    };
    await mount();
    expect(press({ current: 0 })).toEqual([false, true]);

    installed = false;
    await signal('start');
    expect(press({ current: 0 })).toEqual([false, true]);
    await signal('end');

    installed = true;
    await signal('start', { takeoverId: 'w2' });
    const last = { current: 0 };
    expect(press(last)).toEqual([false, false]);
    // The stop has just happened and the user keeps pressing.
    await native('escape');
    expect(press(last)).toEqual([false, false]);
    expect(press(last)).toEqual([false, false]);
    vi.advanceTimersByTime(600);
    expect(press(last)).toEqual([false, true]);
  });

  it('does nothing outside the desktop app', () => {
    mocks.available = false;
    renderHook(useCuaTakeoverStop).unmount();
    expect(mocks.on).not.toHaveBeenCalled();
    expect(mocks.native).not.toHaveBeenCalled();
  });
});
