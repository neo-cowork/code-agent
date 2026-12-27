import { afterEach, expect, it, vi } from 'vitest';
import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { CUA_DRIVER_SERVER_NAME as server } from '../../../src/host/mcp/types';
import { narrateCuaToolCall, recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { resolveCuaAppTarget } from '../../../src/host/permissions/cuaAppTarget';
import { modelVisibleToolOutput } from '../../../src/host/tools/toolResultMessageContent';

const args = { bundle_id: 'com.apple.TextEdit' };
const live = { ...args, name: 'TextEdit', pid: 56970, running: true };
const reused = { name: 'Other', bundle_id: 'test.other', pid: 417, running: true };
const receipt = {
  content: [{ type: 'text', text: 'Launched TextEdit (pid 417) in background' }],
  structuredContent: { pid: 417, windows: [], window_ready: false },
};

afterEach(resetCuaNarrationCacheForTest);

async function launch(apps: unknown[], retry = false) {
  const registry = new MCPToolRegistry();
  const client = { callTool: vi.fn().mockResolvedValueOnce(receipt)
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
  expect(result.metadata?.mcpStructuredContent).toEqual({ pid: 56970, windows: [], window_ready: false });
  expect(client.callTool.mock.calls.map(([request]) => request.name)).toEqual(['launch_app', 'list_apps']);
});

it('preserves a verified receipt verbatim even with a second instance', async () => {
  const { result } = await launch([live, { ...live, pid: 417 }]);
  expect(result.output).toBe(receipt.content[0].text);
  expect(result.metadata?.mcpStructuredContent).toBe(receipt.structuredContent);
});

it.each([
  { apps: [] }, { apps: [reused] }, { apps: [{ ...live, running: false }] },
  { apps: [live, { ...live, pid: 700 }] },
])('withholds an unconfirmed PID and directs list_apps first ($apps)', async ({ apps }) => {
  const { result } = await launch(apps);
  expect(result.output).toContain('Call list_apps first');
  expect(JSON.stringify(result)).not.toContain('417');
  expect(result.metadata?.mcpStructuredContent).not.toHaveProperty('pid');
  recordCuaResult('launch_app', { ...args, pid: 417 }, String(result.output), result.metadata?.mcpStructuredContent);
  expect(narrateCuaToolCall('press_key', { pid: 417 }).targetContext).toBeUndefined();
});

it('does not replay a successful launch when the process lookup fails', async () => {
  const client = { callTool: vi.fn().mockResolvedValueOnce(receipt).mockRejectedValueOnce(new Error('offline')) };
  const result = await new MCPToolRegistry().callExternalTool('c', server, 'launch_app', args, client as never);
  expect(result.success).toBe(true);
  expect(result.output).toContain('list_apps');
  expect(client.callTool).toHaveBeenCalledTimes(2);
});

it('uses the first model-visible PID for windows, permission lookup and targeted input', async () => {
  const { result, client } = await launch([live]);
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
  await registry.callExternalTool('k', server, 'press_key', input, client as never);
  expect(client.callTool.mock.calls.slice(2).map(([request]) => [request.name, request.arguments.pid]))
    .toEqual([['list_windows', 56970], ['press_key', 56970]]);
});
