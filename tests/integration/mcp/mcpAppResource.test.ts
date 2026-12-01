import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IPC_DOMAINS, type IPCRequest, type IPCResponse } from '../../../src/shared/ipc';
import type { McpAppResourceView } from '../../../src/shared/contract/mcpApp';

// N-CONNECTOR-APP-CARDS-VIEW 验收②：带 _meta.ui.resourceUri 的工具，宿主经 resources/read 取界面，
// 只认 text/html;profile=mcp-app；离线/类型不对给稳定错误码。真 stdio 夹具服务器 + 真 IPC 处理器
// + 真独立源沙箱监听器（CSP 头只由服务器声明的域拼出，没声明用规范缺省）。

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

const realClient = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../../../src/host/mcp/mcpClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/mcp/mcpClient')>();
  return {
    ...actual,
    getMCPClient: () => {
      realClient.current ??= new actual.MCPClient();
      return realClient.current;
    },
  };
});

import { MCPClient } from '../../../src/host/mcp/mcpClient';
import { getMCPClient } from '../../../src/host/mcp/mcpClient';
import { registerMcpHandlers } from '../../../src/host/ipc/mcp.ipc';
import { startMcpAppSandboxOrigin } from '../../../src/web/mcpAppSandboxOrigin';

const FIXTURE = path.resolve(__dirname, '../../fixtures/mcp/mcp-app-server.mjs');
const SPEC_DEFAULT_CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'; frame-src 'none'; base-uri 'self'; object-src 'none'";

type HandlerFn = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;

describe('mcp readAppResource against a real stdio MCP Apps server', () => {
  let call: (action: string, payload?: unknown) => Promise<IPCResponse>;
  let sandbox: Awaited<ReturnType<typeof startMcpAppSandboxOrigin>>;
  let directory: string;
  let eventLog: string;
  const client = () => getMCPClient() as MCPClient;

  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'neo-mcp-app-'));
    eventLog = path.join(directory, 'events.ndjson');
    sandbox = await startMcpAppSandboxOrigin();
    const config = {
      name: 'clock',
      type: 'stdio' as const,
      command: process.execPath,
      args: [FIXTURE],
      env: { MCP_FIXTURE_EVENT_LOG: eventLog },
      enabled: true,
      lazyLoad: false,
    };
    client().addServer(config);
    await client().connect(config);
    client().addServer({
      name: 'offline',
      type: 'stdio',
      command: path.join(directory, 'missing-binary'),
      args: [],
      enabled: true,
      lazyLoad: true,
    });
    const handlers = new Map<string, HandlerFn>();
    registerMcpHandlers({ handle: (channel: string, fn: HandlerFn) => handlers.set(channel, fn) } as never);
    const handler = handlers.get(IPC_DOMAINS.MCP)!;
    call = (action, payload) => handler(null, { action, payload } as IPCRequest);
  }, 60_000);

  afterAll(async () => {
    await client().disconnectAll();
    await sandbox?.close();
    await rm(directory, { recursive: true, force: true });
  });

  it('declares the ui extension in initialize and keeps app-only tools out of the model table', async () => {
    const events = (await readFile(eventLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    const initialize = events.find((event) => event.direction === 'in' && event.message?.method === 'initialize');
    expect(initialize?.message?.params?.capabilities?.extensions?.['io.modelcontextprotocol/ui'])
      .toEqual({ mimeTypes: ['text/html;profile=mcp-app'] });

    const modelTools = client().getToolDefinitions().map((definition) => definition.name);
    expect(modelTools).toEqual(expect.arrayContaining(['mcp__clock__show-clock', 'mcp__clock__plain-note']));
    expect(modelTools).not.toContain('mcp__clock__clock-refresh');
  });

  it('links the tool result to its UI resource without storing HTML', async () => {
    const result = await client().callTool('call-clock', 'clock', 'show-clock', {});
    expect(result.metadata?.mcpApp).toEqual({ serverName: 'clock', resourceUri: 'ui://fixture/clock.html' });
    expect(result.metadata?.mcpStructuredContent).toEqual({ time: '2026-11-29T08:30:00.000Z' });
    expect(JSON.stringify(result)).not.toContain('<html');

    const plain = await client().callTool('call-plain', 'clock', 'plain-note', {});
    expect(plain.metadata?.mcpApp).toBeUndefined();
  });

  it('returns { html, sandboxUrl } with the spec default CSP when ui.csp is omitted', async () => {
    const response = await call('readAppResource', { serverName: 'clock', resourceUri: 'ui://fixture/clock.html' });
    expect(response.success).toBe(true);
    const view = response.data as McpAppResourceView;
    expect(view.html).toContain('data-fixture="mcp-app-clock"');
    expect(view.csp).toBeUndefined();
    expect(view.sandboxUrl).toBe(`${sandbox!.origin}/mcp-app-sandbox.html`);

    const events = (await readFile(eventLog, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(events.some((event) => event.direction === 'in'
      && event.message?.method === 'resources/read'
      && event.message?.params?.uri === 'ui://fixture/clock.html')).toBe(true);

    const page = await fetch(view.sandboxUrl);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toBe(SPEC_DEFAULT_CSP);
  });

  it('builds the sandbox CSP only from declared domains and drops injection entries', async () => {
    const response = await call('readAppResource', { serverName: 'clock', resourceUri: 'ui://fixture/declared-csp.html' });
    expect(response.success).toBe(true);
    const view = response.data as McpAppResourceView;
    expect(view.csp).toEqual({
      connectDomains: ['https://api.example.com'],
      resourceDomains: ['https://cdn.example.com'],
    });
    expect(view.sandboxUrl).toMatch(new RegExp(`^${sandbox!.origin}/mcp-app-sandbox\\.html\\?csp=[0-9a-f]{32}$`));

    const header = (await fetch(view.sandboxUrl)).headers.get('content-security-policy');
    expect(header).toBe("default-src 'none'; script-src 'self' 'unsafe-inline' https://cdn.example.com; style-src 'self' 'unsafe-inline' https://cdn.example.com; img-src 'self' data: https://cdn.example.com; media-src 'self' data: https://cdn.example.com; font-src 'self' data: https://cdn.example.com; connect-src https://api.example.com; frame-src 'none'; base-uri 'self'; object-src 'none'");
    expect(header).not.toContain('evil.example.com');
    expect(header).not.toContain('unsafe-eval');
  });

  it('answers a stable error code for a non mcp-app mimeType, an unknown/offline server and a bad URI', async () => {
    expect(await call('readAppResource', { serverName: 'clock', resourceUri: 'ui://fixture/plain.html' }))
      .toMatchObject({ success: false, error: { code: 'MCP_APP_UNSUPPORTED_CONTENT' } });
    expect(await call('readAppResource', { serverName: 'clock', resourceUri: 'ui://fixture/missing.html' }))
      .toMatchObject({ success: false, error: { code: 'MCP_APP_READ_FAILED' } });
    expect(await call('readAppResource', { serverName: 'removed', resourceUri: 'ui://fixture/clock.html' }))
      .toMatchObject({ success: false, error: { code: 'MCP_APP_SERVER_UNAVAILABLE' } });
    expect(await call('readAppResource', { serverName: 'offline', resourceUri: 'ui://fixture/clock.html' }))
      .toMatchObject({ success: false, error: { code: 'MCP_APP_SERVER_UNAVAILABLE' } });
    expect(await call('readAppResource', { serverName: 'clock', resourceUri: 'https://example.com/app.html' }))
      .toMatchObject({ success: false, error: { code: 'MCP_APP_INVALID_REQUEST' } });
  }, 30_000);
});

describe('MCP app sandbox origin listener', () => {
  it('serves only the sandbox page, on its own loopback origin, with no local token', async () => {
    const sandbox = await startMcpAppSandboxOrigin();
    try {
      expect(sandbox!.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      for (const probe of ['/', '/index.html', '/api/health', '/mcp-app-sandbox.html/../api', '/assets/app.js']) {
        const response = await fetch(`${sandbox!.origin}${probe}`);
        expect(response.status, probe).toBe(404);
      }
      const post = await fetch(`${sandbox!.origin}/mcp-app-sandbox.html`, { method: 'POST' });
      expect(post.status).toBe(404);

      const page = await fetch(`${sandbox!.origin}/mcp-app-sandbox.html?csp=${'0'.repeat(32)}`);
      expect(page.status).toBe(200);
      // 不认识的 CSP 键回落到规范缺省（只会更严）
      expect(page.headers.get('content-security-policy')).toBe(SPEC_DEFAULT_CSP);
      expect(page.headers.get('cache-control')).toBe('no-store');
      const body = await page.text();
      expect(body).toContain("inner.setAttribute('sandbox', 'allow-scripts allow-same-origin')");
      expect(body).toContain('ui/notifications/sandbox-proxy-ready');
      expect(body).not.toMatch(/__CODE_AGENT_TOKEN__|Bearer|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    } finally {
      await sandbox?.close();
    }
  });
});
