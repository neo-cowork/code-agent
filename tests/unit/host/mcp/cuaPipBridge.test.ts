import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const published: Array<Record<string, unknown>> = [];
const streamStart = vi.fn(async (_req: unknown) => ({ version: 1, surfaceSessionId: 's', streaming: true }));
const streamStop = vi.fn(async (_id: string) => ({ version: 1, surfaceSessionId: 's', streaming: false }));

vi.mock('../../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: (_channel: string, payload: Record<string, unknown>) => {
    published.push(payload);
  },
}));

vi.mock('../../../../src/host/services/surfaceExecution/SurfaceLiveStreamService', () => ({
  getSurfaceLiveStreamService: () => ({
    start: streamStart,
    stop: streamStop,
  }),
}));

describe('cuaPipBridge (default-path raw cua-driver PiP projection)', () => {
  beforeEach(() => {
    vi.resetModules();
    published.length = 0;
    streamStart.mockClear();
    streamStop.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function loadBridge() {
    return import('../../../../src/host/mcp/cuaPipBridge');
  }

  it('activates PiP on raw mcp__cua-driver__* calls without V2 surface session and starts window stream', async () => {
    const bridge = await loadBridge();

    bridge.recordCuaPipResult({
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

    bridge.noteCuaPipCall({
      toolCallId: 't2',
      toolName: 'get_window_state',
      args: { pid: 412, window_id: 9001 },
      conversationId: 'conv-1',
      runId: 'run-1',
      agentId: 'primary',
    });

    expect(published).toHaveLength(1);
    const first = published[0];
    expect(first).toMatchObject({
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
    const sessionId = String(first.surfaceSessionId);
    expect(bridge.getActiveCuaPipSession(sessionId)).toMatchObject({
      pid: 412,
      windowId: 9001,
      appName: 'Notes',
    });

    await vi.waitFor(() => expect(streamStart).toHaveBeenCalledWith({
      version: 1,
      conversationId: 'conv-1',
      surfaceSessionId: sessionId,
    }));

    // Repeated call on the same window updates step summary without restarting stream.
    bridge.noteCuaPipCall({
      toolCallId: 't3',
      toolName: 'type_text',
      args: { pid: 412, window_id: 9001, text: 'hello' },
      conversationId: 'conv-1',
      runId: 'run-1',
    });
    await Promise.resolve();
    expect(streamStart).toHaveBeenCalledTimes(1);
    expect(published[1].stepSummary).toBeTruthy();
  });

  it('skips PiP activation when conversationId is absent', async () => {
    const bridge = await loadBridge();
    bridge.noteCuaPipCall({
      toolCallId: 't1',
      toolName: 'click',
      args: { pid: 100, window_id: 200, x: 10, y: 20 },
    });
    expect(published).toHaveLength(0);
  });

  it('retargets live stream when window_id changes and stops cleanly on end_session', async () => {
    const bridge = await loadBridge();

    bridge.noteCuaPipCall({
      toolCallId: 't1',
      toolName: 'get_window_state',
      args: { pid: 412, window_id: 101 },
      conversationId: 'conv-a',
      runId: 'run-a',
    });
    await vi.waitFor(() => expect(streamStart).toHaveBeenCalledTimes(1));
    const sessionId = String(published[0].surfaceSessionId);

    bridge.noteCuaPipCall({
      toolCallId: 't2',
      toolName: 'get_window_state',
      args: { pid: 412, window_id: 202 },
      conversationId: 'conv-a',
      runId: 'run-a',
    });
    await vi.waitFor(() => expect(streamStart).toHaveBeenCalledTimes(2));

    bridge.noteCuaPipCall({
      toolCallId: 't3',
      toolName: 'end_session',
      args: {},
      conversationId: 'conv-a',
      runId: 'run-a',
    });
    await vi.waitFor(() => expect(streamStop).toHaveBeenCalledWith(sessionId));

    expect(bridge.getActiveCuaPipSession(sessionId)).toBeUndefined();
    expect(published.at(-1)).toMatchObject({
      surfaceSessionId: sessionId,
      state: 'completed',
    });
  });

  it('learns pid and window_id from launch_app structured result', async () => {
    const bridge = await loadBridge();

    bridge.noteCuaPipCall({
      toolCallId: 't1',
      toolName: 'launch_app',
      args: { name: 'Calculator' },
      conversationId: 'conv-calc',
      runId: 'run-calc',
    });
    expect(published[0].appName).toBe('Calculator');
    expect(published[0].windowId).toBeUndefined();
    await Promise.resolve();
    expect(streamStart).not.toHaveBeenCalled();

    bridge.recordCuaPipResult({
      toolCallId: 't1',
      toolName: 'launch_app',
      args: { name: 'Calculator' },
      output: '',
      structured: { pid: 777, window_id: 888 },
      conversationId: 'conv-calc',
      runId: 'run-calc',
    });
    await vi.waitFor(() => expect(streamStart).toHaveBeenCalledTimes(1));
    expect(published[1]).toMatchObject({
      appName: 'Calculator',
      pid: 777,
      windowId: 888,
    });
  });

  it('auto-closes orphaned sessions after idle timeout', async () => {
    vi.useFakeTimers();
    const bridge = await loadBridge();

    bridge.noteCuaPipCall({
      toolCallId: 't1',
      toolName: 'get_window_state',
      args: { pid: 55, window_id: 66 },
      conversationId: 'conv-idle',
      runId: 'run-idle',
    });
    const sessionId = String(published[0].surfaceSessionId);
    expect(bridge.getActiveCuaPipSession(sessionId)).toBeDefined();

    await vi.advanceTimersByTimeAsync(90_000);
    expect(bridge.getActiveCuaPipSession(sessionId)).toBeUndefined();
    expect(streamStop).toHaveBeenCalledWith(sessionId);
    expect(published.at(-1)?.state).toBe('completed');
  });

  it('closes previous run session when a new run starts in the same conversation', async () => {
    const bridge = await loadBridge();

    bridge.noteCuaPipCall({
      toolCallId: 't1',
      toolName: 'get_window_state',
      args: { pid: 10, window_id: 20 },
      conversationId: 'conv-1',
      runId: 'run-1',
    });
    await vi.waitFor(() => expect(streamStart).toHaveBeenCalledTimes(1));
    const firstId = String(published[0].surfaceSessionId);

    bridge.noteCuaPipCall({
      toolCallId: 't2',
      toolName: 'get_window_state',
      args: { pid: 10, window_id: 30 },
      conversationId: 'conv-1',
      runId: 'run-2',
    });
    await vi.waitFor(() => expect(streamStop).toHaveBeenCalledWith(firstId));

    expect(bridge.getActiveCuaPipSession(firstId)).toBeUndefined();
    expect(published.some((m) => m.surfaceSessionId === firstId && m.state === 'completed')).toBe(true);
  });
});
