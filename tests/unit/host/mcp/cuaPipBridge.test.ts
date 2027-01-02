import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCuaPipBridge,
  type CuaPipStateMessage,
  type CuaPipStreamController,
} from '../../../../src/host/mcp/cuaPipBridge';

describe('cuaPipBridge (default-path raw cua-driver PiP projection)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function setup(overrides: { idleTimeoutMs?: number } = {}) {
    let clock = 1_700_000_000_000;
    const published: CuaPipStateMessage[] = [];
    const streamCalls: Array<{ op: 'start' | 'stop'; payload: unknown }> = [];
    const controller: CuaPipStreamController = {
      start: vi.fn(async (req) => {
        streamCalls.push({ op: 'start', payload: req });
      }),
      stop: vi.fn(async (id) => {
        streamCalls.push({ op: 'stop', payload: id });
      }),
    };
    const bridge = createCuaPipBridge({
      publish: (msg) => published.push(msg),
      streamController: async () => controller,
      now: () => {
        clock += 10;
        return clock;
      },
      idleTimeoutMs: overrides.idleTimeoutMs ?? 90_000,
    });
    return { bridge, published, streamCalls, controller };
  }

  it('activates PiP on raw mcp__cua-driver__* calls without V2 surface session and starts window stream', async () => {
    const { bridge, published, controller } = setup();

    bridge.recordResult({
      toolCallId: 't1',
      toolName: 'list_apps',
      args: {},
      output: JSON.stringify({
        apps: [{ pid: 412, name: 'Notes', bundle_id: 'com.apple.Notes' }],
      }),
      conversationId: 'conv-1',
      runId: 'run-1',
    });
    // Discovery-only calls must NOT pop up PiP by themselves.
    expect(published).toHaveLength(0);

    bridge.noteCall({
      toolCallId: 't2',
      toolName: 'get_window_state',
      args: { pid: 412, window_id: 9001 },
      conversationId: 'conv-1',
      runId: 'run-1',
      agentId: 'primary',
    });

    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      version: 1,
      kind: 'cua-pip-state',
      surface: 'computer',
      conversationId: 'conv-1',
      runId: 'run-1',
      agentId: 'primary',
      pid: 412,
      windowId: 9001,
      appName: 'Notes',
      bundleId: 'com.apple.Notes',
      state: 'running',
    });
    expect(bridge.getActiveSession(published[0].surfaceSessionId)).toMatchObject({
      pid: 412,
      windowId: 9001,
      appName: 'Notes',
    });

    await Promise.resolve();
    expect(controller.start).toHaveBeenCalledWith({
      version: 1,
      conversationId: 'conv-1',
      surfaceSessionId: published[0].surfaceSessionId,
    });

    // Repeated call on the same window updates step summary without restarting stream.
    bridge.noteCall({
      toolCallId: 't3',
      toolName: 'type_text',
      args: { pid: 412, window_id: 9001, text: 'hello' },
      conversationId: 'conv-1',
      runId: 'run-1',
    });
    await Promise.resolve();
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(published[1].stepSummary).toBeTruthy();

    bridge.reset();
  });

  it('skips PiP activation when conversationId is absent', () => {
    const { bridge, published } = setup();
    bridge.noteCall({
      toolCallId: 't1',
      toolName: 'click',
      args: { pid: 100, window_id: 200, x: 10, y: 20 },
    });
    expect(published).toHaveLength(0);
  });

  it('retargets live stream when window_id changes and stops cleanly on end_session', async () => {
    const { bridge, published, controller } = setup();

    bridge.noteCall({
      toolCallId: 't1',
      toolName: 'get_window_state',
      args: { pid: 412, window_id: 101 },
      conversationId: 'conv-a',
      runId: 'run-a',
    });
    await Promise.resolve();
    const sessionId = published[0].surfaceSessionId;
    expect(controller.start).toHaveBeenCalledTimes(1);

    bridge.noteCall({
      toolCallId: 't2',
      toolName: 'get_window_state',
      args: { pid: 412, window_id: 202 },
      conversationId: 'conv-a',
      runId: 'run-a',
    });
    await Promise.resolve();
    expect(controller.start).toHaveBeenCalledTimes(2);

    bridge.noteCall({
      toolCallId: 't3',
      toolName: 'end_session',
      args: {},
      conversationId: 'conv-a',
      runId: 'run-a',
    });
    await Promise.resolve();

    expect(controller.stop).toHaveBeenCalledWith(sessionId);
    expect(bridge.getActiveSession(sessionId)).toBeUndefined();
    expect(published.at(-1)).toMatchObject({
      surfaceSessionId: sessionId,
      state: 'completed',
    });
  });

  it('learns pid and window_id from launch_app structured result', async () => {
    const { bridge, published, controller } = setup();

    bridge.noteCall({
      toolCallId: 't1',
      toolName: 'launch_app',
      args: { name: 'Calculator' },
      conversationId: 'conv-calc',
      runId: 'run-calc',
    });
    expect(published[0].appName).toBe('Calculator');
    expect(published[0].windowId).toBeUndefined();
    await Promise.resolve();
    expect(controller.start).not.toHaveBeenCalled();

    bridge.recordResult({
      toolCallId: 't1',
      toolName: 'launch_app',
      args: { name: 'Calculator' },
      output: '',
      structured: { pid: 777, window_id: 888 },
      conversationId: 'conv-calc',
      runId: 'run-calc',
    });
    await Promise.resolve();
    expect(published[1]).toMatchObject({
      appName: 'Calculator',
      pid: 777,
      windowId: 888,
    });
    expect(controller.start).toHaveBeenCalledTimes(1);
    bridge.reset();
  });

  it('auto-closes orphaned sessions after idle timeout', async () => {
    vi.useFakeTimers();
    const { bridge, published, controller } = setup({ idleTimeoutMs: 5_000 });

    bridge.noteCall({
      toolCallId: 't1',
      toolName: 'get_window_state',
      args: { pid: 55, window_id: 66 },
      conversationId: 'conv-idle',
      runId: 'run-idle',
    });
    await Promise.resolve();
    const sessionId = published[0].surfaceSessionId;
    expect(bridge.getActiveSession(sessionId)).toBeDefined();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(bridge.getActiveSession(sessionId)).toBeUndefined();
    expect(controller.stop).toHaveBeenCalledWith(sessionId);
    expect(published.at(-1)?.state).toBe('completed');
  });

  it('closes previous run session when a new run starts in the same conversation', async () => {
    const { bridge, published, controller } = setup();

    bridge.noteCall({
      toolCallId: 't1',
      toolName: 'get_window_state',
      args: { pid: 10, window_id: 20 },
      conversationId: 'conv-1',
      runId: 'run-1',
    });
    await Promise.resolve();
    const firstId = published[0].surfaceSessionId;

    bridge.noteCall({
      toolCallId: 't2',
      toolName: 'get_window_state',
      args: { pid: 10, window_id: 30 },
      conversationId: 'conv-1',
      runId: 'run-2',
    });
    await Promise.resolve();

    expect(controller.stop).toHaveBeenCalledWith(firstId);
    expect(bridge.getActiveSession(firstId)).toBeUndefined();
    expect(published.some((m) => m.surfaceSessionId === firstId && m.state === 'completed')).toBe(true);
    bridge.reset();
  });
});
