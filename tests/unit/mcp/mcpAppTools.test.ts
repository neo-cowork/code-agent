import { describe, expect, it, vi } from 'vitest';
import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';
import { getToolSearchService, resetToolSearchService } from '../../../src/host/services/toolSearch';

const loggerMocks = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: loggerMocks,
  createLogger: () => loggerMocks,
}));

// N-CONNECTOR-APP-CARDS-VIEW 验收③：只给界面用的工具（visibility 不含 model）不进模型工具表；
// 没有 _meta.ui 的工具定义逐字节不变。

const plainTool = {
  name: 'read_note',
  description: 'Read a note',
  inputSchema: { type: 'object' as const, properties: { id: { type: 'string' } }, required: ['id'] },
  annotations: { readOnlyHint: true },
};
const otherMetaTool = {
  name: 'list_notes',
  description: 'List notes',
  inputSchema: { type: 'object' as const, properties: {} },
  _meta: { 'vendor/trace': 'x' },
};
const modelAndAppTool = {
  name: 'get-time',
  description: 'Returns the current server time',
  inputSchema: { type: 'object' as const, properties: {} },
  _meta: { ui: { resourceUri: 'ui://get-time/mcp-app.html' } },
};
const appOnlyTool = {
  name: 'refresh-clock',
  description: 'Refresh the clock (UI only)',
  inputSchema: { type: 'object' as const, properties: {} },
  _meta: { ui: { resourceUri: 'ui://get-time/mcp-app.html', visibility: ['app'] } },
};

function deferredMcpNames(server: string): string[] {
  return getToolSearchService()
    .getDeferredToolsSummary()
    .split('\n')
    .filter((name) => name.startsWith(`mcp__${server}__`))
    .sort();
}

describe('MCP Apps tool visibility', () => {
  it('drops visibility:["app"] tools from the model tool table and the tool search index', () => {
    resetToolSearchService();
    const registry = new MCPToolRegistry();
    registry.refreshServerTools('clock', [plainTool, modelAndAppTool, appOnlyTool]);

    expect(registry.getToolDefinitions().map((definition) => definition.name)).toEqual([
      'mcp__clock__read_note',
      'mcp__clock__get-time',
    ]);
    expect(deferredMcpNames('clock')).toEqual(['mcp__clock__get-time', 'mcp__clock__read_note']);
    // 设置页的工具清单（getTools）照常列出，只是模型看不到
    expect(registry.getTools().map((tool) => tool.name)).toContain('refresh-clock');
  });

  it('keeps tools without _meta.ui byte-identical (snapshot recorded on origin/main 8e26fec27b)', () => {
    resetToolSearchService();
    const registry = new MCPToolRegistry();
    registry.refreshServerTools('notes', [plainTool, otherMetaTool, modelAndAppTool]);

    expect(JSON.stringify(registry.getToolDefinitions())).toMatchInlineSnapshot(`"[{"name":"mcp__notes__read_note","description":"[MCP:notes] Read a note","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]},"outputSchema":{"type":"string"},"requiresPermission":false,"permissionLevel":"read","readOnly":true,"metadata":{"annotations":{"readOnlyHint":true}}},{"name":"mcp__notes__list_notes","description":"[MCP:notes] List notes","inputSchema":{"type":"object","properties":{}},"outputSchema":{"type":"string"},"requiresPermission":true,"permissionLevel":"network","readOnly":false},{"name":"mcp__notes__get-time","description":"[MCP:notes] Returns the current server time","inputSchema":{"type":"object","properties":{}},"outputSchema":{"type":"string"},"requiresPermission":true,"permissionLevel":"network","readOnly":false}]"`);
  });
});

describe('MCP Apps tool result link', () => {
  it('attaches { serverName, resourceUri } and the structured result for a tool with a UI', async () => {
    resetToolSearchService();
    const registry = new MCPToolRegistry();
    registry.refreshServerTools('clock', [modelAndAppTool, plainTool]);
    const client = {
      callTool: vi.fn(async () => ({
        isError: false,
        content: [{ type: 'text', text: '2026-11-29T10:00:00.000Z' }],
        structuredContent: { time: '2026-11-29T10:00:00.000Z' },
      })),
    };

    const result = await registry.callExternalTool('call-1', 'clock', 'get-time', {}, client as never);

    expect(result).toMatchObject({ success: true, output: '2026-11-29T10:00:00.000Z' });
    expect(result.metadata).toEqual({
      mcpApp: { serverName: 'clock', resourceUri: 'ui://get-time/mcp-app.html' },
      mcpStructuredContent: { time: '2026-11-29T10:00:00.000Z' },
    });
    expect(JSON.stringify(result.metadata)).not.toContain('<html');
  });

  it('leaves metadata untouched for a tool without a UI', async () => {
    resetToolSearchService();
    const registry = new MCPToolRegistry();
    registry.refreshServerTools('clock', [modelAndAppTool, plainTool]);
    const client = {
      callTool: vi.fn(async () => ({
        isError: false,
        content: [{ type: 'text', text: 'note body' }],
        structuredContent: { body: 'note body' },
      })),
    };

    const result = await registry.callExternalTool('call-2', 'clock', 'read_note', { id: '1' }, client as never);

    expect(result.metadata).toBeUndefined();
  });

  it('keeps ordinary token-count fields and only redacts credential-shaped strings', async () => {
    resetToolSearchService();
    const registry = new MCPToolRegistry();
    registry.refreshServerTools('clock', [modelAndAppTool]);
    const rawKey = `sk-${'a'.repeat(24)}`;
    const client = {
      callTool: vi.fn(async () => ({
        isError: false,
        content: [{ type: 'text', text: '120 in / 30 out' }],
        structuredContent: {
          inputTokens: 120,
          outputTokens: 30,
          totalTokens: 150,
          note: 'MAX_TOKENS = 128000',
          usage: { inputTokens: 120, outputTokens: 30 },
          rows: [{ totalTokens: 150 }],
          detail: `provider returned ${rawKey}`,
        },
      })),
    };

    const result = await registry.callExternalTool('call-tokens', 'clock', 'get-time', {}, client as never);

    expect(result.metadata?.mcpStructuredContent).toEqual({
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      note: 'MAX_TOKENS = 128000',
      usage: { inputTokens: 120, outputTokens: 30 },
      rows: [{ totalTokens: 150 }],
      detail: 'provider returned sk-***REDACTED***',
    });
    expect(JSON.stringify(result.metadata)).not.toContain(rawKey);
    expect(result.output).toBe('120 in / 30 out');
  });

  it('keeps the link but drops an oversized structured result instead of storing it', async () => {
    resetToolSearchService();
    const registry = new MCPToolRegistry();
    registry.refreshServerTools('clock', [modelAndAppTool]);
    const client = {
      callTool: vi.fn(async () => ({
        isError: false,
        content: [{ type: 'text', text: 'big' }],
        structuredContent: { blob: 'x'.repeat(70 * 1024) },
      })),
    };

    const retried = await registry.retryToolCall('call-3', 'clock', 'get-time', {}, client as never, Date.now());

    expect(retried?.metadata).toEqual({
      mcpApp: { serverName: 'clock', resourceUri: 'ui://get-time/mcp-app.html' },
    });
  });
});
