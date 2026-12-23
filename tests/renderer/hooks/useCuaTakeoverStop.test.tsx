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

import { TakeoverStopNotice } from '../../../src/renderer/components/features/chat/TakeoverStopNotice';
import { useCuaTakeoverStop } from '../../../src/renderer/hooks/useCuaTakeoverStop';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useServerConnectionStore } from '../../../src/renderer/stores/serverConnectionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { isRewindDoublePress, useTakeoverStopStore } from '../../../src/renderer/stores/takeoverStopStore';
import { useTaskStore } from '../../../src/renderer/stores/taskStore';

const OWNER = 'session-owner';
const OTHER = 'session-other';

describe('emergency stop while Neo operates the computer', () => {
  let installed = true;
  let cancelResponse: () => Promise<unknown>;

  const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0); });
  const signal = async (phase: 'start' | 'update' | 'end', extra: Record<string, unknown> = {}) => {
    const data = { phase, takeoverId: 'w1', ownerSessionId: OWNER, pointerHeld: false, at: Date.now(), ...extra };
    act(() => { mocks.on.mock.calls.forEach(([, handler]) => handler({ type: 'cua_takeover', data, sessionId: data.ownerSessionId })); });
    await flush();
  };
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
    mocks.available = true;
    cancelResponse = async () => ({ message: 'Cancelled', runId: 'run-1' });
    mocks.on.mockReturnValue(mocks.off);
    mocks.listen.mockResolvedValue(mocks.unlisten);
    mocks.native.mockImplementation(async (name: string) => (name === 'armTakeoverStop' ? installed : undefined));
    mocks.invoke.mockImplementation(async (channel: string) => (channel === 'agent:cancel' ? cancelResponse() : undefined));
    useTakeoverStopStore.setState({ listening: false, releasedAt: 0, stoppedSessionId: null });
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

  it.each([
    ['the operation ends', () => signal('end')],
    ['the run completes', async () => {
      act(() => { mocks.on.mock.calls[0][1]({ type: 'agent_complete', data: null, sessionId: OWNER }); });
    }],
    ['the run fails', async () => {
      act(() => { mocks.on.mock.calls[0][1]({ type: 'error', data: { message: 'boom' }, sessionId: OWNER }); });
    }],
    ['the event stream reconnects', async () => {
      act(() => { useServerConnectionStore.getState().markEventStreamConnected(); });
    }],
  ])('stops listening when %s', async (_label, end) => {
    await mount();
    await signal('start');
    expect(useTakeoverStopStore.getState().listening).toBe(true);
    await end();
    await flush();
    expect(commands()).toEqual(['arm', 'disarm']);
    expect(useTakeoverStopStore.getState().listening).toBe(false);
    await native('escape');
    expect(cancels()).toEqual([]);
  });

  it('keeps listening when another conversation finishes', async () => {
    await mount();
    await signal('start');
    act(() => { mocks.on.mock.calls[0][1]({ type: 'agent_complete', data: null, sessionId: OTHER }); });
    await flush();
    expect(commands()).toEqual(['arm']);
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
