import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { CUA_DRIVER_SERVER_NAME as server } from '../../../src/host/mcp/types';
import { narrateCuaToolCall, recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { resolveCuaAppTarget } from '../../../src/host/permissions/cuaAppTarget';
import { modelVisibleToolOutput } from '../../../src/host/tools/toolResultMessageContent';

import { runningBundlePids } from '../../../src/host/mcp/cuaRunningApps';

vi.mock('../../../src/host/mcp/cuaRunningApps', () => ({ runningBundlePids: vi.fn() }));
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.mocked(runningBundlePids).mockReset().mockResolvedValue({ pids: new Set([56970]), complete: true });
});

const args = { bundle_id: 'com.apple.TextEdit' };
const live = { ...args, name: 'TextEdit', pid: 56970, running: true };
const stale = { ...live, pid: 417 };
const reused = { name: 'Other', bundle_id: 'test.other', pid: 417, running: true };
const receipt = {
  content: [{ type: 'text', text: 'Launched TextEdit (pid 417) in background' }],
  structuredContent: {
    ...args, name: 'TextEdit', pid: 417, windows: [], self_activation_suppressed: true,
    launch_state: { process_running: true, requested: true, window_ready: false },
  },
};

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  resetCuaNarrationCacheForTest();
});

it.each([false, true])('passes Windows through with PID and ready windows intact (retry=%s)', async retry => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.mocked(runningBundlePids).mockResolvedValue({ pids: new Set(), complete: true });
  const structuredContent = { pid: 417, windows: [{ window_id: 12 }], window_ready: true };
  const client = { callTool: vi.fn().mockResolvedValue({
    content: [{ type: 'text', text: 'Launched Editor (pid 417)' }], structuredContent,
  }) };
  const registry = new MCPToolRegistry();
  const target = { bundle_id: 'test.Editor' };
  const result = retry
    ? await registry.retryToolCall('r', server, 'launch_app', target, client as never, Date.now())
    : await registry.callExternalTool('c', server, 'launch_app', target, client as never);
  expect(result?.output).toBe('Launched Editor (pid 417)');
  expect(result?.metadata?.mcpStructuredContent).toBe(structuredContent);
  expect(client.callTool).toHaveBeenCalledTimes(1);
  expect(runningBundlePids).not.toHaveBeenCalled();
});

it('withholds the PID on watchdog timeout without reporting user cancellation', async () => {
  vi.useFakeTimers();
  try {
    const client = { callTool: vi.fn().mockResolvedValueOnce(receipt)
      .mockImplementationOnce((_, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })) };
    const pending = new MCPToolRegistry().callExternalTool('c', server, 'launch_app', args, client as never, { timeoutMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    const result = await pending;
    expect(result.success).toBe(true);
    expect(result.output).toContain('Call list_apps first');
    expect(result.metadata).not.toHaveProperty('cancelledByRun');
    expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
    expect(client.callTool).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

async function launch(apps: unknown[], retry = false, response: unknown = receipt) {
  const registry = new MCPToolRegistry();
  const client = { callTool: vi.fn().mockResolvedValueOnce(response)
    .mockResolvedValueOnce({ content: [], structuredContent: { apps } }) };
  const result = retry
    ? await registry.retryToolCall('r', server, 'launch_app', args, client as never, Date.now())
    : await registry.callExternalTool('c', server, 'launch_app', args, client as never);
  if (!result?.success) throw new Error('Expected launch success');
  return { result, client };
}

it.each([false, true])('corrects TextEdit 417 to 56970 in both channels (retry=%s)', async retry => {
  const { result, client } = await launch([reused, live], retry);
  expect(modelVisibleToolOutput(result)).toBe('Launched TextEdit (pid 56970) in background');
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970 });
  expect(client.callTool.mock.calls.map(([request]) => request.name)).toEqual(['launch_app', 'list_apps']);
});

const withWindow = {
  content: [
    ...receipt.content,
    { type: 'text', text: '\nWindows:\n- Old draft (window_id=89123)' },
  ],
  structuredContent: {
    ...receipt.structuredContent, windows: [{ window_id: 89123, pid: 417, title: 'Old draft' }],
    window_ready: true, launch_state: { ...receipt.structuredContent.launch_state, window_ready: true },
  },
};

it.each([false, true])('removes stale window entries in both channels when correcting 417 (retry=%s)', async retry => {
  const { result } = await launch([live], retry, withWindow);
  const output = modelVisibleToolOutput(result);
  const structured = result.metadata?.mcpStructuredContent;
  expect.soft(output).toBe('Launched TextEdit (pid 56970) in background');
  expect.soft(output).not.toMatch(/417|89123|Old draft|window_id/);
  expect(structured).toEqual({ ...receipt.structuredContent, pid: 56970, window_ready: false });
  expect(JSON.stringify(structured)).not.toMatch(/417|89123|Old draft|window_id/);
});

it('drops inline window handles even when the structured window list is empty', async () => {
  const { result } = await launch([live], false, {
    content: [{ type: 'text', text: 'Launched TextEdit (pid 417) window_id=89123' }],
    structuredContent: { ...receipt.structuredContent, window_id: 89123, window_ready: true },
  });
  expect.soft(modelVisibleToolOutput(result)).toBe('Launched TextEdit (pid 56970)');
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970, window_ready: false });
});

it('keeps all launch text and ready windows unchanged for a verified PID', async () => {
  vi.mocked(runningBundlePids).mockResolvedValueOnce({ pids: new Set([417]), complete: true });
  const { result } = await launch([stale], false, withWindow);
  expect(modelVisibleToolOutput(result)).toBe(withWindow.content.map(item => item.text).join(''));
  expect(result.metadata?.mcpStructuredContent).toBe(withWindow.structuredContent);
});

it.each([
  { retry: false, scenario: 'fresh' }, { retry: true, scenario: 'fresh' },
  { retry: false, scenario: 'offline' }, { retry: true, scenario: 'offline' },
  { retry: false, scenario: 'sibling' }, { retry: false, scenario: 'incomplete' },
])('rejects a PID found only in stale window rows ($scenario, retry=$retry)', async ({ retry, scenario }) => {
  const identity = (pid: number) => narrateCuaToolCall('press_key', { pid }).targetContext?.iconHint;
  recordCuaResult('launch_app', args, receipt.content[0].text, receipt.structuredContent);
  recordCuaResult('launch_app', reused, 'Other', { pid: 701 });
  expect(identity(417)).toBe(args.bundle_id);
  vi.mocked(runningBundlePids).mockResolvedValueOnce({
    pids: new Set(scenario === 'sibling' ? [417, 56970] : [56970]), complete: scenario !== 'incomplete',
  });
  const heading = 'Launched TextEdit (pid 56970) in background';
  const client = { callTool: vi.fn().mockResolvedValueOnce({
    content: [{ type: 'text', text: heading }, withWindow.content[1]],
    structuredContent: { ...withWindow.structuredContent, pid: 56970 },
  }) };
  if (scenario === 'offline') client.callTool.mockRejectedValueOnce(new Error('offline'));
  else client.callTool.mockResolvedValueOnce({ content: [], structuredContent: { apps: [live] } });
  const registry = new MCPToolRegistry();
  const result = retry
    ? await registry.retryToolCall('r', server, 'launch_app', args, client as never, Date.now())
    : await registry.callExternalTool('c', server, 'launch_app', args, client as never);
  if (!result?.success) throw new Error('Expected launch success');
  if (!retry) recordCuaResult('launch_app', args, modelVisibleToolOutput(result), result.metadata?.mcpStructuredContent);
  expect.soft(modelVisibleToolOutput(result)).toBe(heading);
  expect.soft(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970, window_ready: false });
  expect.soft(identity(417)).toBe(scenario === 'sibling' || scenario === 'incomplete' ? args.bundle_id : undefined);
  expect(identity(56970)).toBe(args.bundle_id);
  expect(identity(701)).toBe(reused.bundle_id);
});

it.each([
  { retry: false, windowPid: 417 }, { retry: true, windowPid: 417 },
  { retry: false, windowPid: 56970 }, { retry: true, windowPid: 56970 },
])('removes a later stale PID hint (retry=$retry, windowPid=$windowPid)', async ({ retry, windowPid }) => {
  const heading = 'Launched TextEdit (pid 56970) in background';
  const hint = '\nUse get_window_state(pid: 417, window_id: 89123)';
  const { result } = await launch([live], retry, {
    content: (retry ? [heading, hint] : [heading + hint]).map(text => ({ type: 'text', text })),
    structuredContent: {
      ...withWindow.structuredContent, pid: 56970,
      windows: [{ ...withWindow.structuredContent.windows[0], pid: windowPid }],
    },
  });
  expect(modelVisibleToolOutput(result)).toBe(heading);
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970, window_ready: false });
});

it.each(['fresh', 'offline', 'sibling', 'incomplete'])('reconciles a stale text PID with a live structured PID (%s)', async scenario => {
  const identity = (pid: number) => narrateCuaToolCall('press_key', { pid }).targetContext?.iconHint;
  recordCuaResult('launch_app', args, receipt.content[0].text, receipt.structuredContent);
  recordCuaResult('launch_app', reused, 'Other', { pid: 701 });
  expect(identity(417)).toBe(args.bundle_id);
  vi.mocked(runningBundlePids).mockResolvedValueOnce({
    pids: new Set(scenario === 'sibling' ? [417, 56970] : [56970]), complete: scenario !== 'incomplete',
  });
  const client = { callTool: vi.fn().mockResolvedValueOnce({
    ...withWindow, structuredContent: { ...receipt.structuredContent, pid: 56970 },
  }) };
  if (scenario === 'offline') client.callTool.mockRejectedValueOnce(new Error('offline'));
  else client.callTool.mockResolvedValueOnce({ content: [], structuredContent: { apps: [live] } });
  const result = await new MCPToolRegistry().callExternalTool('c', server, 'launch_app', args, client as never);
  expect(modelVisibleToolOutput(result)).toBe('Launched TextEdit (pid 56970) in background');
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970 });
  recordCuaResult('launch_app', args, modelVisibleToolOutput(result), result.metadata?.mcpStructuredContent);
  expect(identity(417)).toBe(scenario === 'sibling' || scenario === 'incomplete' ? args.bundle_id : undefined);
  expect(identity(56970)).toBe(args.bundle_id);
  expect(identity(701)).toBe(reused.bundle_id);
});

it('withholds stale windows as well as the PID after an unrecognized lookup', async () => {
  vi.mocked(runningBundlePids).mockResolvedValueOnce({ pids: new Set(), complete: false });
  const { result } = await launch([stale], false, withWindow);
  expect(modelVisibleToolOutput(result)).toContain('Call list_apps first');
  expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
  expect(result.metadata?.mcpStructuredContent).toMatchObject({
    windows: [], window_ready: false, launch_state: { window_ready: false },
  });
  expect(modelVisibleToolOutput(result)).not.toMatch(/417|89123|Old draft|window_id/);
  expect(JSON.stringify(result.metadata?.mcpStructuredContent)).not.toMatch(/417|89123|Old draft|window_id/);
});

it('keeps a same-name sibling separate and rejects a changed bundle on the corrected PID', async () => {
  const sibling = { ...live, pid: 701, bundle_id: 'test.other' };
  recordCuaResult('launch_app', sibling, 'TextEdit', sibling);
  const { result } = await launch([sibling, stale]);
  recordCuaResult('launch_app', args, modelVisibleToolOutput(result), result.metadata?.mcpStructuredContent);
  expect(narrateCuaToolCall('press_key', { pid: 701 }).targetContext?.iconHint).toBe(sibling.bundle_id);
  expect(narrateCuaToolCall('press_key', { pid: 56970 }).targetContext?.iconHint).toBe(args.bundle_id);
  const input = { pid: 56970 };
  const tool = `mcp__${server}__press_key`;
  const lookup = vi.fn(async () => ({ output: null, structured: { apps: [sibling, stale] } }));
  expect(await resolveCuaAppTarget(tool, input, lookup)).toMatchObject({ kind: 'app', app: { bundleId: args.bundle_id } });
  vi.mocked(runningBundlePids).mockResolvedValueOnce({ pids: new Set(), complete: false });
  expect(await resolveCuaAppTarget(tool, input, lookup)).toMatchObject({ kind: 'unresolved' });
  lookup.mockResolvedValueOnce({ output: null, structured: { apps: [{ ...sibling, pid: 56970 }, stale] } });
  expect(await resolveCuaAppTarget(tool, input, lookup)).toMatchObject({ kind: 'unresolved' });
  expect(lookup).toHaveBeenCalledTimes(3);
});

it.each([false, true])('rejects a dead same-bundle driver row (retry=%s)', async retry => {
  const { result } = await launch([stale, live], retry);
  expect(modelVisibleToolOutput(result)).toBe('Launched TextEdit (pid 56970) in background');
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970 });
  expect(runningBundlePids).toHaveBeenCalledWith(args.bundle_id, expect.anything());
});

it.each([false, true])('uses the unique live PID even if the driver lists only stale 417 (retry=%s)', async retry => {
  const { result } = await launch([stale], retry);
  expect(modelVisibleToolOutput(result)).toBe('Launched TextEdit (pid 56970) in background');
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970 });
});

it.each([false, true])('does not let the driver hide an ambiguous second instance (retry=%s)', async retry => {
  vi.mocked(runningBundlePids).mockResolvedValue({ pids: new Set([56970, 700]), complete: true });
  const { result } = await launch([live], retry);
  expect(modelVisibleToolOutput(result)).toContain('Call list_apps first');
  expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
  expect(modelVisibleToolOutput(result)).not.toMatch(/417|56970|700/);
});

it('only preserves an independently confirmed original PID when the OS lookup is incomplete', async () => {
  vi.mocked(runningBundlePids).mockResolvedValueOnce({ pids: new Set([56970]), complete: false });
  const uncertain = await launch([live]);
  expect(uncertain.result.output).toContain('Call list_apps first');
  expect(uncertain.result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
  vi.mocked(runningBundlePids).mockResolvedValueOnce({ pids: new Set([417]), complete: false });
  const confirmed = await launch([stale]);
  expect(confirmed.result.output).toBe(receipt.content[0].text);
  expect(confirmed.result.metadata?.mcpStructuredContent).toBe(receipt.structuredContent);
});

it('withholds the PID when neither system nor driver has a running instance', async () => {
  vi.mocked(runningBundlePids).mockResolvedValue({ pids: new Set(), complete: true });
  const { result } = await launch([]);
  expect(modelVisibleToolOutput(result)).toBe(
    'Launch PID unconfirmed. Call list_apps first to confirm the running app before targeting it.',
  );
  const expected = { ...receipt.structuredContent };
  expect(result.metadata?.mcpStructuredContent).toEqual({ ...expected, pid: undefined });
  expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
});

it('invalidates a cached stale launch without forgetting other apps or verified siblings', async () => {
  const context = (pid: number) => narrateCuaToolCall('press_key', { pid }).targetContext?.iconHint;
  recordCuaResult('launch_app', args, receipt.content[0].text, receipt.structuredContent);
  recordCuaResult('launch_app', { bundle_id: reused.bundle_id }, 'Other', { pid: 701 });
  expect(context(417)).toBe(args.bundle_id);
  vi.mocked(runningBundlePids).mockResolvedValueOnce({ pids: new Set([417, 56970]), complete: true });
  await launch([live]);
  expect(context(417)).toBe(args.bundle_id);
  const { result } = await launch([stale, live]);
  recordCuaResult('launch_app', args, modelVisibleToolOutput(result), result.metadata?.mcpStructuredContent);
  expect(context(417)).toBeUndefined();
  expect(context(56970)).toBe(args.bundle_id);
  expect(context(701)).toBe(reused.bundle_id);
});

it.each([false, true])('preserves a verified receipt verbatim even with a second instance (retry=%s)', async retry => {
  vi.mocked(runningBundlePids).mockResolvedValue({ pids: new Set([417, 56970]), complete: true });
  const { result } = await launch([live, stale], retry);
  expect(result.output).toBe(receipt.content[0].text);
  expect(result.metadata?.mcpStructuredContent).toBe(receipt.structuredContent);
});

it.each([
  { apps: [stale] }, { apps: [] }, { apps: [reused] }, { apps: [{ ...live, running: false }] },
  { apps: [live, { ...live, pid: 700 }] },
])('withholds an unconfirmed PID and directs list_apps first ($apps)', async ({ apps }) => {
  vi.mocked(runningBundlePids).mockResolvedValue({ pids: new Set([56970, 700]), complete: true });
  const { result } = await launch(apps);
  expect(result.output).toContain('Call list_apps first');
  expect(JSON.stringify(result)).not.toContain('417');
  expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
  recordCuaResult('launch_app', { ...args, pid: 417 }, String(result.output), result.metadata?.mcpStructuredContent);
  expect(narrateCuaToolCall('press_key', { pid: 417 }).targetContext).toBeUndefined();
});

it('withholds a name-only PID without bundle identity', async () => {
  const client = { callTool: vi.fn().mockResolvedValue({
    ...receipt, structuredContent: { name: 'TextEdit', pid: 417 },
  }) };
  const result = await new MCPToolRegistry().callExternalTool('c', server, 'launch_app', { name: 'TextEdit' }, client as never);
  expect(result.output).toContain('Call list_apps first');
  expect(JSON.stringify(result)).not.toContain('417');
});

it('withholds the PID on Launch Services failure', async () => {
  vi.mocked(runningBundlePids).mockRejectedValue(new Error('lookup failed'));
  const { result } = await launch([stale, live]);
  expect(result.output).toContain('Call list_apps first');
  expect(JSON.stringify(result)).not.toContain('417');
});

it('does not replay a successful launch when the process lookup fails', async () => {
  vi.mocked(runningBundlePids).mockRejectedValueOnce(new Error('Launch Services offline'));
  const client = { callTool: vi.fn().mockResolvedValueOnce(receipt).mockRejectedValueOnce(new Error('offline')) };
  const result = await new MCPToolRegistry().callExternalTool('c', server, 'launch_app', args, client as never);
  expect(result.success).toBe(true);
  expect(result.output).toContain('list_apps');
  expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
  expect(runningBundlePids).toHaveBeenCalledTimes(1);
  expect(client.callTool).toHaveBeenCalledTimes(2);
});

it.each([
  { retry: false, failure: 'reject' }, { retry: true, failure: 'reject' },
  { retry: false, failure: 'isError' }, { retry: true, failure: 'isError' },
])('reconciles both channels and retires cached 417 on list_apps $failure (retry=$retry)', async ({ retry, failure }) => {
  const identity = (pid: number) => narrateCuaToolCall('press_key', { pid }).targetContext?.iconHint;
  recordCuaResult('launch_app', args, receipt.content[0].text, receipt.structuredContent);
  recordCuaResult('launch_app', { bundle_id: reused.bundle_id }, 'Other', { pid: 701 });
  expect(identity(417)).toBe(args.bundle_id);
  const registry = new MCPToolRegistry();
  const client = { callTool: vi.fn().mockResolvedValueOnce(receipt) };
  if (failure === 'reject') client.callTool.mockRejectedValueOnce(new Error('offline'));
  else client.callTool.mockResolvedValueOnce({ content: [], isError: true });
  const result = retry
    ? await registry.retryToolCall('r', server, 'launch_app', args, client as never, Date.now())
    : await registry.callExternalTool('c', server, 'launch_app', args, client as never);
  if (!result?.success) throw new Error('Expected launch success');
  // MCPClient observes ordinary results but returns retry results directly.
  if (!retry) recordCuaResult('launch_app', args, modelVisibleToolOutput(result), result.metadata?.mcpStructuredContent);
  expect.soft(modelVisibleToolOutput(result)).toBe('Launched TextEdit (pid 56970) in background');
  expect.soft(result.metadata?.mcpStructuredContent).toEqual({ ...receipt.structuredContent, pid: 56970 });
  expect.soft(identity(417)).toBeUndefined();
  expect.soft(identity(56970)).toBe(args.bundle_id);
  expect(identity(701)).toBe(reused.bundle_id);
  expect(client.callTool.mock.calls.map(([request]) => request.name)).toEqual(['launch_app', 'list_apps']);
  expect(runningBundlePids).toHaveBeenCalledExactlyOnceWith(args.bundle_id, client.callTool.mock.calls[0][1].signal);
});

it.each([false, true])('stops on cancellation during list_apps without another lookup or launch (retry=%s)', async retry => {
  const controller = new AbortController();
  const registry = new MCPToolRegistry();
  const client = { callTool: vi.fn().mockResolvedValueOnce(receipt).mockImplementationOnce(async () => {
    controller.abort();
    throw controller.signal.reason;
  }) };
  const result = retry
    ? await registry.retryToolCall('r', server, 'launch_app', args, client as never, Date.now(), controller.signal)
    : await registry.callExternalTool('c', server, 'launch_app', args, client as never, { abortSignal: controller.signal });
  expect(result).toMatchObject({ success: false, metadata: { cancelledByRun: true } });
  expect(runningBundlePids).not.toHaveBeenCalled();
  expect(client.callTool.mock.calls.map(([request]) => request.name)).toEqual(['launch_app', 'list_apps']);
});

it('uses the first model-visible PID for windows, permission lookup and targeted input', async () => {
  const { result, client } = await launch([stale]);
  const output = modelVisibleToolOutput(result);
  const pid = Number(/pid (\d+)/.exec(output)?.[1]);
  recordCuaResult('launch_app', args, output, result.metadata?.mcpStructuredContent);
  expect(narrateCuaToolCall('press_key', { pid: 56970 }).targetContext?.iconHint).toBe(args.bundle_id);
  expect(narrateCuaToolCall('press_key', { pid: 417 }).targetContext).toBeUndefined();

  const registry = new MCPToolRegistry();
  client.callTool.mockResolvedValue({ content: [] });
  await registry.callExternalTool('w', server, 'list_windows', { pid }, client as never);
  const input = { pid, key: 'return' };
  const lookup = vi.fn(async () => ({ output: null, structured: { apps: [reused, live] } }));
  const target = await resolveCuaAppTarget(`mcp__${server}__press_key`, input, lookup);
  expect(target).toMatchObject({ kind: 'app', app: { bundleId: args.bundle_id } });
  expect(lookup).toHaveBeenCalledWith('list_apps', {});
  const other = await resolveCuaAppTarget(`mcp__${server}__press_key`, { pid: 417 }, lookup);
  expect(other).toMatchObject({ kind: 'app', app: { bundleId: reused.bundle_id } });
  expect(lookup).toHaveBeenCalledTimes(2);
  await registry.callExternalTool('k', server, 'press_key', input, client as never);
  expect(client.callTool.mock.calls.slice(2).map(([request]) => [request.name, request.arguments.pid]))
    .toEqual([['list_windows', 56970], ['press_key', 56970]]);
});
