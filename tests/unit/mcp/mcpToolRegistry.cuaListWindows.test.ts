import { expect, it, vi } from 'vitest';
import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';
import { modelVisibleToolOutput } from '../../../src/host/tools/toolResultMessageContent';

function makeDriverResponse(count: number) {
  return {
    content: [{ type: 'text', text: `Found ${count} window(s).` }],
    structuredContent: {
      current_space_id: null,
      windows: Array.from({ length: count }, (_, index) => ({
        window_id: 4211 + index,
        pid: 812 + index,
        app_name: index === 0 ? 'Safari' : `Test App ${index}`,
        title: index === 0 ? 'Inbox' : `Document ${index}`,
        bounds: { x: 0, y: 24, width: 800, height: 600 },
        layer: 0,
        z_index: count - index,
        is_on_screen: true,
        on_current_space: true,
        space_ids: [1],
      })),
    },
  };
}

it.each(['callExternalTool', 'retryToolCall'] as const)(
  '%s exposes all 18 cua-driver window records to the model',
  async (method) => {
    const registry = new MCPToolRegistry();
    const response = makeDriverResponse(18);
    const client = { callTool: vi.fn(async () => response) };
    const result = method === 'callExternalTool'
      ? await registry.callExternalTool('list-18', CUA_DRIVER_SERVER_NAME, 'list_windows', {}, client as never)
      : await registry.retryToolCall('retry-18', CUA_DRIVER_SERVER_NAME, 'list_windows', {}, client as never, Date.now());

    expect(result?.success).toBe(true);
    if (!result) throw new Error('Expected a tool result');
    const lines = modelVisibleToolOutput(result).split('\n');
    expect(lines[0]).toBe('Found 18 window(s).');
    expect(lines.slice(1)).toEqual(response.structuredContent.windows.map(
      ({ window_id, app_name, pid, title }) => `- window_id ${window_id} · ${app_name} (pid ${pid}) · "${title}"`,
    ));
    expect(result?.metadata?.mcpStructuredContent).toBe(response.structuredContent);
  },
);

it('caps model output at 50 windows and preserves all 73 structured records', async () => {
  const registry = new MCPToolRegistry();
  const response = makeDriverResponse(73);
  response.structuredContent.windows[0].title = '';
  const client = { callTool: vi.fn(async () => response) };
  const result = await registry.callExternalTool('list-73', CUA_DRIVER_SERVER_NAME, 'list_windows', {}, client as never);

  const lines = modelVisibleToolOutput(result).split('\n');
  expect(lines).toHaveLength(52);
  expect(lines[0]).toBe('Found 73 window(s).');
  expect(lines[1]).toBe('- window_id 4211 · Safari (pid 812) · (no title)');
  expect(lines.filter((line) => line.startsWith('- window_id '))).toHaveLength(50);
  expect(lines[50]).toBe('- window_id 4260 · Test App 49 (pid 861) · "Document 49"');
  expect(lines[51]).toBe('Showing 50 of 73 windows. Call list_windows with pid or on_screen_only=true to narrow.');
  expect(result.metadata?.mcpStructuredContent).toEqual(response.structuredContent);
});

it.each([
  ['missing structured content', undefined],
  ['malformed window list', { windows: {} }],
  ['malformed window record', { windows: [{ window_id: 4211 }] }],
])('keeps the original summary with %s', async (_label, structuredContent) => {
  const registry = new MCPToolRegistry();
  const client = {
    callTool: vi.fn(async () => ({
      content: [{ type: 'text', text: 'Found 1 window(s).' }],
      structuredContent,
    })),
  };
  const result = await registry.callExternalTool('bad-list', CUA_DRIVER_SERVER_NAME, 'list_windows', {}, client as never);

  expect(modelVisibleToolOutput(result)).toBe('Found 1 window(s).');
});

it.each([
  ['other-server', 'list_windows'],
  [CUA_DRIVER_SERVER_NAME, 'other-tool'],
])('keeps the original text for %s/%s', async (serverName, toolName) => {
  const registry = new MCPToolRegistry();
  const client = { callTool: vi.fn(async () => makeDriverResponse(18)) };
  const result = await registry.callExternalTool('other-list', serverName, toolName, {}, client as never);

  expect(modelVisibleToolOutput(result)).toBe('Found 18 window(s).');
});
