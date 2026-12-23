import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MCPClient } from '../../../src/host/mcp/mcpClient';
import type { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';
import { releaseCuaLock } from '../../../src/host/mcp/cuaSessionLock';
import { endCuaTakeover, listCuaTakeovers } from '../../../src/host/mcp/cuaTakeoverWindow';

interface TakeoverSignal {
  phase: string;
  takeoverId: string;
  ownerSessionId: string;
  pointerHeld: boolean;
  at: number;
}

/** Raw driver calls go through the real MCPClient.callTool, its lock gate and its budget gate. */
function setup() {
  const client = new MCPClient();
  const internals = client as unknown as { registry: MCPToolRegistry; clients: Map<string, unknown> };
  internals.clients.set(CUA_DRIVER_SERVER_NAME, {});
  const driver = vi.spyOn(internals.registry, 'callExternalTool')
    .mockImplementation(async (toolCallId) => ({ toolCallId, success: true, output: 'ok' }));
  const signals: TakeoverSignal[] = [];
  const emit = vi.fn((event: string, data: unknown) => {
    if (event === 'cua_takeover') signals.push(data as TakeoverSignal);
  });
  let n = 0;
  const call = (
    toolName: string,
    args: Record<string, unknown> = {},
    owner: { sessionId?: string; runId?: string; agentId?: string } = {},
    cuaLockScope?: string,
  ) => {
    const run = { sessionId: 'session-a', runId: 'run-a', ...owner };
    return client.callTool(`call-${++n}`, CUA_DRIVER_SERVER_NAME, toolName, args, {
      sessionId: run.sessionId,
      cuaTakeover: { ...run, emit },
      ...(cuaLockScope ? { cuaLockScope } : {}),
    });
  };
  return { call, driver, emit, signals, phases: () => signals.map((s) => s.phase) };
}

describe('takeover window of the raw driver tools', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cua-takeover-'));
    vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', join(dir, 'computer-use.lock'));
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', '0');
  });

  afterEach(async () => {
    for (const sessionId of ['session-a', 'session-b']) {
      for (const runId of ['run-a', 'run-b']) endCuaTakeover({ sessionId, runId });
      await releaseCuaLock(sessionId);
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('opens at the first desktop write, not at a read, and closes at end_session', async () => {
    const { call, phases, signals } = setup();
    await call('get_window_state', { pid: 42 });
    expect(phases()).toEqual([]);

    await call('click', { pid: 42, element_index: 1 });
    expect(phases()).toEqual(['start']);
    expect(signals[0]).toMatchObject({ ownerSessionId: 'session-a', pointerHeld: false });

    await call('end_session', { session: 'session-a' });
    expect(phases()).toEqual(['start', 'end']);
    expect(signals[1].takeoverId).toBe(signals[0].takeoverId);
  });

  it('closes when the run ends and does so once', async () => {
    const { call, phases } = setup();
    await call('click', { pid: 42 });
    endCuaTakeover({ sessionId: 'session-a', runId: 'run-a' });
    endCuaTakeover({ sessionId: 'session-a', runId: 'run-a' });
    expect(phases()).toEqual(['start', 'end']);
  });

  it('does not open for a write the lock gate refuses, and leaves the holder window open', async () => {
    const { call, phases, signals } = setup();
    await call('click', { pid: 42 });
    const refused = await call('click', { pid: 42 }, { sessionId: 'session-b', runId: 'run-b' });
    expect(refused.success).toBe(false);
    expect(phases()).toEqual(['start']);
    expect(signals[0].ownerSessionId).toBe('session-a');
  });

  it('closes the old window once another session holds the released lock', async () => {
    const { call, signals } = setup();
    await call('click', { pid: 42 });
    await releaseCuaLock('session-a');
    await call('click', { pid: 42 }, { sessionId: 'session-b', runId: 'run-b' });
    expect(signals.map((s) => [s.phase, s.ownerSessionId])).toEqual([
      ['start', 'session-a'], ['end', 'session-a'], ['start', 'session-b'],
    ]);
  });

  it('keeps a stateful run open when another conversation operates the desktop between its writes', async () => {
    const { call, signals } = setup();
    // The stateful tool takes the lock for one action under its own scope, then lets go.
    await call('click', { pid: 42 }, {}, 'surface-a');
    await releaseCuaLock('surface-a');
    await new Promise((resolve) => { setTimeout(resolve, 5); });
    await call('click', { pid: 42 }, { sessionId: 'session-b', runId: 'run-b' }, 'surface-b');
    await releaseCuaLock('surface-b');
    expect(signals.map((s) => [s.phase, s.ownerSessionId])).toEqual([['start', 'session-a'], ['start', 'session-b']]);
    expect(signals[1].at).toBeGreaterThan(signals[0].at);
    expect(listCuaTakeovers().windows).toEqual(signals.map(({ phase: _phase, ...window }) => window));

    endCuaTakeover({ sessionId: 'session-b', runId: 'run-b' });
    expect(listCuaTakeovers().windows.map((window) => window.ownerSessionId)).toEqual(['session-a']);
  });

  it.each([
    ['a foreground call', 'click', { pid: 42, delivery_mode: 'foreground' }, true],
    ['a drag', 'drag', { pid: 42 }, true],
    ['a background call', 'click', { pid: 42, delivery_mode: 'background' }, false],
    ['a call without a delivery mode', 'type_text', { pid: 42, text: 'x' }, false],
  ])('reports the pointer during %s', async (_label, tool, args, held) => {
    const { call, driver, signals } = setup();
    let whileInFlight: boolean | undefined;
    driver.mockImplementationOnce(async (toolCallId) => {
      whileInFlight = signals.at(-1)?.pointerHeld;
      return { toolCallId, success: true, output: 'ok' };
    });
    await call(tool, args);
    expect(whileInFlight).toBe(held);
    expect(signals.at(-1)?.pointerHeld).toBe(false);
  });

  it('gives the pointer back when a foreground call fails', async () => {
    const { call, driver, signals } = setup();
    driver.mockRejectedValueOnce(new Error('driver went away'));
    await call('click', { pid: 42, delivery_mode: 'foreground' }).catch(() => undefined);
    expect(signals.map((s) => [s.phase, s.pointerHeld])).toEqual([['start', true], ['update', false]]);
  });

  it('keeps a sub-agent window apart but names the conversation that can stop it', async () => {
    const { call, signals } = setup();
    await call('click', { pid: 42 });
    await call('click', { pid: 42 }, { runId: 'run-b', agentId: 'helper' });
    endCuaTakeover({ sessionId: 'session-a', runId: 'run-b', agentId: 'helper' });
    expect(signals.map((s) => [s.phase, s.ownerSessionId])).toEqual([
      ['start', 'session-a'], ['start', 'session-a'], ['end', 'session-a'],
    ]);
    expect(signals[2].takeoverId).toBe(signals[1].takeoverId);
    expect(signals[1].takeoverId).not.toBe(signals[0].takeoverId);
  });

  it('never lets a broken signal decide whether the desktop call succeeds', async () => {
    const { call, emit } = setup();
    emit.mockImplementation(() => { throw new Error('stream closed'); });
    await expect(call('click', { pid: 42 })).resolves.toMatchObject({ success: true });
  });
});
