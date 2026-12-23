import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getMCPClient, type MCPClient } from '../../../src/host/mcp/mcpClient';
import { resetCuaBudget } from '../../../src/host/mcp/cuaTrajectoryBudget';
import type { MCPToolCallOptions } from '../../../src/host/mcp/mcpClientHelpers';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';

const { warn, imageRuntime } = vi.hoisted(() => ({ warn: vi.fn(), imageRuntime: { missing: false } }));
vi.mock('../../../src/host/services/infra/logger', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/host/services/infra/logger')>();
  return {
    ...original,
    createLogger: (...args: Parameters<typeof original.createLogger>) => {
      const logger = original.createLogger(...args);
      if (args[0] === 'CuaPointClickPreflight') vi.spyOn(logger, 'warn').mockImplementation(warn);
      return logger;
    },
  };
});
vi.mock('../../../src/host/runtime/sharpRuntime', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/host/runtime/sharpRuntime')>();
  return {
    ...original,
    requireSharp: (...args: Parameters<typeof original.requireSharp>) => {
      if (imageRuntime.missing) throw new Error('Image component unavailable');
      return original.requireSharp(...args);
    },
  };
});

const fixture = path.resolve(__dirname, '../../fixtures/mcp/fake-cua-driver.mjs');
const sessionId = 'raw-point-click';
const windowArgs = { pid: 42, window_id: 7 };
const point = { x: 80, y: 45 };
const changedArea = { brightRect: { x: 64, y: 29, width: 32, height: 32 } };

function expectUnavailable(reason: string) {
  expect(warn).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('could not compare'), expect.objectContaining({ reason }),
  );
}

describe('raw point click preflight through MCPClient.callTool', () => {
  let dir: string;
  let log: string;
  let stateFile: string;
  let client: MCPClient;

  beforeEach(async () => {
    warn.mockClear();
    imageRuntime.missing = false;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-cua-point-'));
    log = path.join(dir, 'driver.jsonl');
    stateFile = path.join(dir, 'driver-state.json');
    vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', path.join(dir, 'computer-use.lock'));
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', undefined);
    vi.stubEnv('CODE_AGENT_ENABLE_CUA', '1');
    client = getMCPClient();
    client.addServer({
      name: CUA_DRIVER_SERVER_NAME, type: 'stdio', command: process.execPath, args: [fixture],
      env: { FAKE_CUA_DRIVER_JSONL: log, FAKE_CUA_DRIVER_STATE_FILE: stateFile },
      enabled: true, lazyLoad: false,
    });
    expect(await client.ensureConnected(CUA_DRIVER_SERVER_NAME)).toBe(true);
  });

  afterEach(async () => {
    await client.disconnectAll();
    await client.removeServer(CUA_DRIVER_SERVER_NAME);
    resetCuaBudget(sessionId);
    resetCuaBudget('other-session');
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function state(value: Record<string, unknown>) {
    fs.writeFileSync(stateFile, JSON.stringify(value));
  }

  function calls(): Array<{ toolName: string; args: Record<string, unknown> }> {
    if (!fs.existsSync(log)) return [];
    return fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  }

  const names = () => calls().map(({ toolName }) => toolName);
  const call = (name: string, args: Record<string, unknown>, options?: MCPToolCallOptions) =>
    client.callTool(`raw-${name}`, CUA_DRIVER_SERVER_NAME, name, args, { sessionId, ...options });
  const look = (options?: MCPToolCallOptions) => call('get_window_state', windowArgs, options);
  const click = (name = 'click', at = point, options?: MCPToolCallOptions) => call(name, { ...windowArgs, ...at }, options);

  it.each([
    ['moved', { bounds: { x: 25 } }, 'cua_window_moved_or_resized'],
    ['resized', { bounds: { height: 104 } }, 'cua_window_moved_or_resized'],
    ['gone', { windows: [] }, 'cua_window_gone'],
  ])('refuses a window that %s before capturing a patch', async (_name, frame, code) => {
    expect((await look()).success).toBe(true);
    state(frame);
    expect(await click()).toMatchObject({
      success: false, error: expect.stringMatching(new RegExp(`^${code}: .*get_window_state`)),
      metadata: { cuaPointClickRefusal: code },
    });
    expect(names()).toEqual(['get_window_state', 'list_windows']);
  });

  it.each(['click', 'double_click', 'right_click'])('refuses %s when the target area changed', async (name) => {
    await look();
    const app = { beforeCall: vi.fn(), onResult: vi.fn() };
    state(changedArea);
    expect(await click(name, point, { app })).toMatchObject({
      success: false, error: expect.stringMatching(/^cua_target_area_changed: .*get_window_state/),
      metadata: { cuaPointClickRefusal: 'cua_target_area_changed' },
    });
    expect(names()).toEqual(['get_window_state', 'list_windows', 'zoom']);
    expect(calls()[2]?.args).not.toHaveProperty('pid');
    expect(app.beforeCall).not.toHaveBeenCalled();
    expect(app.onResult).not.toHaveBeenCalled();
  });

  it('refuses a known stale click before asking, then authorizes normally after a new look', async () => {
    const ask = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission: ask, workingDirectory: dir });
    const options = { sessionId, runId: 'point-approval-run' };
    const observe = () => executor.execute('mcp__cua-driver__get_window_state', windowArgs, options);
    const act = () => executor.execute('mcp__cua-driver__click', { ...windowArgs, ...point }, options);
    expect((await observe()).success).toBe(true);
    ask.mockClear();
    state(changedArea);
    expect(await act()).toMatchObject({ success: false, metadata: { cuaPointClickRefusal: 'cua_target_area_changed' } });
    expect(ask).not.toHaveBeenCalled();
    expect(names()).not.toContain('click');
    expect((await observe()).success).toBe(true);
    ask.mockClear();
    expect((await act()).success).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
    expect(names().filter((name) => name !== 'list_apps')).toEqual([
      'get_window_state', 'list_windows', 'zoom', 'get_window_state', 'list_windows', 'zoom', 'list_windows', 'zoom', 'click',
    ]);
  });

  it('does not probe using a previous run’s look before the current approval', async () => {
    const ask = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission: ask, workingDirectory: dir });
    expect((await executor.execute('mcp__cua-driver__get_window_state', windowArgs, { sessionId, runId: 'earlier-look' })).success).toBe(true);
    ask.mockClear();
    ask.mockResolvedValue(false);
    const result = await executor.execute('mcp__cua-driver__click', { ...windowArgs, ...point }, { sessionId, runId: 'new-run' });
    expect(result.success).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect(names().filter((name) => name !== 'list_apps')).toEqual(['get_window_state']);
  });

  it('checks again at delivery when the target changes while approval is pending', async () => {
    const ask = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission: ask, workingDirectory: dir });
    const options = { sessionId, runId: 'point-waiting-run' };
    expect((await executor.execute('mcp__cua-driver__get_window_state', windowArgs, options)).success).toBe(true);
    ask.mockClear();
    ask.mockImplementationOnce(async () => {
      state(changedArea);
      return true;
    });
    expect(await executor.execute('mcp__cua-driver__click', { ...windowArgs, ...point }, options)).toMatchObject({
      success: false, metadata: { cuaPointClickRefusal: 'cua_target_area_changed' },
    });
    expect(ask).toHaveBeenCalledOnce();
    expect(names().filter((name) => name !== 'list_apps')).toEqual(['get_window_state', 'list_windows', 'zoom', 'list_windows', 'zoom']);
  });

  it('lets element clicks through without any extra driver call, including after a checked click', async () => {
    await look();
    expect((await call('click', { ...windowArgs, element_index: 2, ...point })).success).toBe(true);
    expect((await click()).success).toBe(true);
    expect((await call('click', { element_token: 'token-1-2', ...point })).success).toBe(true);
    expect(names()).toEqual(['get_window_state', 'click', 'list_windows', 'zoom', 'click', 'click']);
  });

  it.each([
    ['a distant edit', { x: 140, y: 12, width: 45, height: 70 }],
    ['a blinking caret', { x: 80, y: 41, width: 1, height: 8 }],
  ])('allows %s and one logical point of frame jitter', async (_name, brightRect) => {
    await look();
    state({ brightRect, bounds: { y: 41 } });
    expect((await click()).success).toBe(true);
    expect(names()).toEqual(['get_window_state', 'list_windows', 'zoom', 'click']);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['window_list_failed', { listFailed: true }, ['list_windows']],
    ['capture_failed', { zoomFailed: true }, ['list_windows', 'zoom']],
    ['image_component_missing', { zoomImageMissing: true }, ['list_windows', 'zoom']],
  ])('preserves delivery on %s and warns once', async (reason, frame, probes) => {
    await look();
    state(frame);
    expect((await click()).success).toBe(true);
    expect(names()).toEqual(['get_window_state', ...probes, 'click']);
    expectUnavailable(reason);
  });

  it('preserves delivery if the image runtime is missing, with a specific warning', async () => {
    await look();
    imageRuntime.missing = true;
    expect((await click()).success).toBe(true);
    expect(names()).toEqual(['get_window_state', 'list_windows', 'zoom', 'click']);
    expectUnavailable('image_component_missing');
  });

  it.each([
    ['no_earlier_picture', { ...windowArgs, ...point }],
    ['no_window_id', { pid: 42, ...point }],
    ['desktop_scope', { scope: 'desktop', ...point }],
    ['from_zoom', { ...windowArgs, ...point, from_zoom: true }],
  ])('keeps the original invocation on %s', async (reason, args) => {
    expect((await call('click', args)).success).toBe(true);
    expect(calls()).toEqual([expect.objectContaining({ toolName: 'click', args })]);
    expectUnavailable(reason);
  });

  it('escalates the third refusal near the same point, then resets after a pass', async () => {
    await look();
    state(changedArea);
    for (const at of [point, { x: 83, y: 45 }]) {
      expect((await click('click', at)).error).toContain('Call get_window_state again');
    }
    expect((await click()).error).toContain('Stop using coordinates for this target');
    expect(names()).not.toContain('click');
    expect(names().filter((name) => name === 'get_window_state')).toHaveLength(1);
    state({});
    expect((await click()).success).toBe(true);
    state(changedArea);
    expect((await click()).error).toContain('Call get_window_state again');
  });

  it('discards the previous look and refusal count at budget reset', async () => {
    await look();
    state(changedArea);
    await click();
    await click();
    resetCuaBudget(sessionId);
    expect((await click()).success).toBe(true);
    expectUnavailable('no_earlier_picture');
    state({});
    await look();
    state(changedArea);
    expect((await click()).error).toContain('Call get_window_state again');
  });

  it.each([{ sessionId: 'other-session' }, { cuaTakeover: { agentId: 'worker' } }])(
    'does not borrow an image belonging to another owner (%j)', async (options) => {
      await look(options);
      state(changedArea);
      expect((await click()).success).toBe(true);
      expect(names()).toEqual(['get_window_state', 'click']);
      expectUnavailable('no_earlier_picture');
    },
  );

  it('returns the cancelled result when stopped during the check and sends no click', async () => {
    await look();
    state({ zoomDelay: 10_000 });
    const controller = new AbortController();
    const pending = click('click', point, { abortSignal: controller.signal });
    await vi.waitFor(() => expect(names()).toContain('zoom'));
    controller.abort();
    expect(await pending).toMatchObject({ success: false, error: 'cancelled', metadata: { cancelledByRun: true } });
    expect(names()).not.toContain('click');
    expect(warn).not.toHaveBeenCalled();
  });

  it('times out a stuck capture and preserves the original click', async () => {
    await look();
    state({ zoomDelay: 10_000 });
    expect((await click()).success).toBe(true);
    expect(names()).toEqual(['get_window_state', 'list_windows', 'zoom', 'click']);
    expectUnavailable('capture_failed');
  });

  it.each([
    [{ captureWidth: 2000, captureHeight: 600, scale: 2 }, { x: 790, y: 230 }, { x: 980, y: 272, width: 55, height: 60 }],
    [{ captureWidth: 2000, captureHeight: 600, scale: 2 }, { x: 1567, y: 469 }, { x: 1970, y: 565, width: 30, height: 35 }],
    [{}, { x: 1, y: 2 }, { x: 0, y: 0, width: 30, height: 30 }],
  ])('aligns the patch when scaled or edge-clamped (%j, %j)', async (frame, at, brightRect) => {
    state(frame);
    await look();
    expect((await click('click', at)).success).toBe(true);
    state({ ...frame, brightRect });
    expect((await click('click', at)).metadata?.cuaPointClickRefusal).toBe('cua_target_area_changed');
    expect(names()).toEqual(['get_window_state', 'list_windows', 'zoom', 'click', 'list_windows', 'zoom']);
    expect(warn).not.toHaveBeenCalled();
  });
});
