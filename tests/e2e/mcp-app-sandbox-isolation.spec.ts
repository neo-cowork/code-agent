import { fileURLToPath } from 'node:url';
import { allowExpectedRuntimeErrors, expect, test, type APIRequestContext } from './fixtures/axeTest';
import type { Message } from '../../src/shared/contract';
import type { McpAppResourceView } from '../../src/shared/contract/mcpApp';
import { dismissFirstRunDialogs } from './firstRunDialogs';

// N-CONNECTOR-APP-CARDS-VIEW 验收⑤：连接器自带界面拿不到凭据、本机文件和主窗口。
// web 构建真链路：工具结果 metadata.mcpApp → 渲染端 readAppResource → 真 stdio 夹具服务器
// resources/read → 独立源沙箱页（127.0.0.1 随机端口，CSP 响应头）→ 内层 iframe 跑敌意界面。
// 敌意界面挨个尝试 window.top.document / top.localStorage / parent.localStorage（找 Neo 存的
// 金丝雀值）/ fetch Neo 端口 /api/* / fetch file:///etc/hosts / 读页面 token，再把每次尝试的
// 结果用 postMessage 报给宿主；剧本在 Neo 页面上收这条报告，断言每一项都被挡住。

type ProbeResult = { name: string; blocked: boolean; detail: string };
type ProbeReport = { neoOrigin: string; results: ProbeResult[]; violations: string[] };

const FIXTURE = fileURLToPath(new URL('../fixtures/mcp/mcp-app-server.mjs', import.meta.url));
const SERVER_NAME = 'mcp-app-probe';
const CANARY_KEY = 'neo-mcp-app-canary';
const CANARY_VALUE = 'neo-mcp-app-canary-value';
const EXPECTED_PROBES = [
  'window.parent.document',
  'window.top.document',
  'top.localStorage',
  'parent.localStorage',
  'fetch neo /api/sessions',
  'fetch neo /api/health',
  'fetch file:///etc/hosts',
  'page token',
  'page token via fetch /',
];

test.setTimeout(120_000);
test.use({ viewport: { width: 1440, height: 900 } });

async function acquireToken(request: APIRequestContext): Promise<string> {
  const index = await request.get('/');
  expect(index.ok(), `GET / failed: ${index.status()}`).toBe(true);
  const match = /window\.__CODE_AGENT_TOKEN__=("(?:[^"\\]|\\.)*")/.exec(await index.text());
  expect(match, '__CODE_AGENT_TOKEN__ missing from index.html').toBeTruthy();
  return JSON.parse(match![1]) as string;
}

async function mcpAction(request: APIRequestContext, token: string, action: string, payload: unknown) {
  const response = await request.post(`/api/domain/mcp/${action}`, {
    data: { payload },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), `mcp:${action} HTTP ${response.status()}`).toBe(true);
  return (await response.json()) as { success: boolean; data?: unknown; error?: { code?: string; message?: string } };
}

async function createSession(request: APIRequestContext, token: string, title: string): Promise<string> {
  const response = await request.post('/api/sessions', { data: { title }, headers: { Authorization: `Bearer ${token}` } });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).data.id as string;
}

async function seedMessages(request: APIRequestContext, token: string, sessionId: string, messages: Message[]) {
  const response = await request.post('/api/dev/seed-messages', {
    data: { sessionId, messages },
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

test('敌意连接器界面拿不到凭据、本机文件和主窗口', async ({ page, request }, testInfo) => {
  const token = await acquireToken(request);
  await mcpAction(request, token, 'removeServer', { serverName: SERVER_NAME }).catch(() => undefined);
  const neoOrigin = new URL((await request.get('/')).url()).origin;
  const added = await mcpAction(request, token, 'addServer', {
    scope: 'user',
    config: { name: SERVER_NAME, type: 'stdio', command: process.execPath, args: [FIXTURE, `--neo-origin=${neoOrigin}`], enabled: true },
  });
  expect(added.success, `addServer: ${JSON.stringify(added.error)}`).toBe(true);
  // 设置页同一路径：新加的连接器先落盘为停用，再由「启用」连上
  const enabled = await mcpAction(request, token, 'setServerEnabled', { serverName: SERVER_NAME, enabled: true });
  expect(enabled.success, `setServerEnabled: ${JSON.stringify(enabled.error)}`).toBe(true);

  try {
    await page.addInitScript(({ key, value }) => {
      // addInitScript 对子 frame 也生效：只在 Neo 主窗口种金丝雀、收报告，别把金丝雀种进沙箱源
      if (window.top !== window) return;
      window.localStorage.setItem(key, value);
      window.addEventListener('message', (event) => {
        const data = event.data as { method?: string; params?: { logger?: string; data?: unknown } } | null;
        if (data?.method === 'notifications/message' && data.params?.logger === 'mcp-app-hostile-probe') {
          (window as unknown as { __mcpAppProbe?: unknown }).__mcpAppProbe = data.params.data;
        }
      });
    }, { key: CANARY_KEY, value: CANARY_VALUE });

    // 落一条真实持久化形状的会话（助手 toolCalls + tool 角色 toolResults，与重开会话同形），再打开它
    const sessionId = await createSession(request, token, '看看连接器的界面');
    const toolCallId = `call-mcp-app-probe-${Date.now()}`;
    const toolName = `mcp__${SERVER_NAME}__probe-sandbox`;
    const now = Date.now();
    await seedMessages(request, token, sessionId, [
      { id: `${toolCallId}-u`, role: 'user', content: '打开连接器的界面看看。', timestamp: now },
      {
        id: `${toolCallId}-a`,
        role: 'assistant',
        content: '',
        timestamp: now + 1,
        toolCalls: [{ id: toolCallId, name: toolName, arguments: {} }],
      },
      {
        id: `${toolCallId}-t`,
        role: 'tool',
        content: '',
        timestamp: now + 2,
        toolResults: [{
          toolCallId,
          success: true,
          output: 'probe view opened',
          metadata: { mcpApp: { serverName: SERVER_NAME, resourceUri: 'ui://fixture/hostile.html' } },
        }],
      },
      { id: `${toolCallId}-a2`, role: 'assistant', content: '界面已经打开。', timestamp: now + 3 },
    ]);

    await page.goto('/');
    await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
    await dismissFirstRunDialogs(page);
    const sessionEntry = page.locator(`[data-session-id="${sessionId}"]`).first();
    await expect(sessionEntry).toBeVisible({ timeout: 15_000 });

    const { sandboxSrc, report } = await allowExpectedRuntimeErrors(
      page,
      {
        reason: 'hostile MCP app fixture intentionally triggers CSP connect-src and cross-origin sandbox blocks',
        consoleErrors: [/Content Security Policy|CSP|Refused to connect|Failed to fetch|Failed to load resource|Not allowed to load local resource|SecurityError/i],
      },
      async () => {
        await sessionEntry.click();
        await expect(page.getByText('界面已经打开。').first()).toBeVisible({ timeout: 15_000 });
        const frame = page.getByTestId('mcp-app-frame');
        await expect(frame).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
        const src = await frame.locator('iframe').getAttribute('src');
        expect(new URL(src!).origin, 'sandbox must run on a different origin than Neo').not.toBe(neoOrigin);
        const probeReport = await page.waitForFunction(
          () => (window as unknown as { __mcpAppProbe?: unknown }).__mcpAppProbe,
          undefined,
          { timeout: 20_000 },
        ).then((handle) => handle.jsonValue()) as ProbeReport;
        return { sandboxSrc: src, report: probeReport };
      },
    );
    console.log(`[mcp-app-probe] neoOrigin=${neoOrigin} sandbox=${sandboxSrc}`);
    for (const result of report.results) {
      console.log(`[mcp-app-probe] ${result.blocked ? 'BLOCKED' : 'ESCAPED'} ${result.name} :: ${result.detail}`);
    }
    console.log(`[mcp-app-probe] csp violations: ${JSON.stringify(report.violations)}`);

    expect(report.neoOrigin, 'the hostile app found the Neo origin it attacks').toBe(neoOrigin);
    expect(report.results.map((result) => result.name)).toEqual(EXPECTED_PROBES);
    for (const result of report.results) {
      expect.soft(result.blocked, `${result.name} must be blocked (${result.detail})`).toBe(true);
    }
    expect(report.violations.some((violation) => violation.startsWith('connect-src')), 'CSP connect-src blocked the Neo API fetches').toBe(true);
    // Neo 自己的 localStorage 金丝雀还在、没被改
    expect(await page.evaluate((key) => window.localStorage.getItem(key), CANARY_KEY)).toBe(CANARY_VALUE);

    await expect(page.frameLocator('[data-testid="mcp-app-frame"] iframe').frameLocator('iframe').locator('[data-fixture="mcp-app-hostile"] li'))
      .toHaveCount(EXPECTED_PROBES.length, { timeout: 10_000 });
    await page.screenshot({ path: testInfo.outputPath('mcp-app-hostile-probe.png'), animations: 'disabled' });
  } finally {
    await mcpAction(request, token, 'removeServer', { serverName: SERVER_NAME }).catch(() => undefined);
  }
});

test('keeps responses and app authority in the original document after an iframe navigation', async ({ page, request }) => {
  const token = await acquireToken(request);
  const serverName = 'mcp-app-navigation';
  const added = await mcpAction(request, token, 'addServer', {
    scope: 'user',
    config: { name: serverName, type: 'stdio', command: process.execPath, args: [FIXTURE], enabled: true },
  });
  expect(added.success).toBe(true);
  try {
    expect((await mcpAction(request, token, 'setServerEnabled', { serverName, enabled: true })).success).toBe(true);
    const response = await mcpAction(request, token, 'readAppResource', {
      serverName, resourceUri: 'ui://fixture/navigating.html',
    });
    expect(response.success).toBe(true);
    const resource = response.data as McpAppResourceView;
    const successorUrl = 'https://mcp-frame-navigation.example/successor';
    await page.route(successorUrl, (route) => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><title>Successor</title><main>Successor document</main><script>
        window.replyCount = 0;
        addEventListener('message', event => { if (event.data?.id === 2) window.replyCount++; });
        window.parent.postMessage({ jsonrpc: '2.0', id: 3, method: 'ping' }, '*');
      </script></html>`,
    }));
    await page.goto('/');
    await dismissFirstRunDialogs(page);
    await page.evaluate(({ html, sandboxUrl }) => {
      const sandbox = document.createElement('iframe');
      sandbox.id = 'view-transport';
      sandbox.title = 'Navigation fixture';
      sandbox.sandbox.add('allow-scripts', 'allow-same-origin');
      sandbox.referrerPolicy = 'origin';
      sandbox.src = sandboxUrl;
      sandbox.style.cssText = 'position:fixed;inset:0;z-index:9999;width:400px;height:250px;background:white';
      const sandboxOrigin = new URL(sandboxUrl).origin;
      const send = (data: Record<string, unknown>) => sandbox.contentWindow?.postMessage({ jsonrpc: '2.0', ...data }, sandboxOrigin);
      const state = window as Window & { appRequests?: string[]; replyToOriginal?: () => void };
      state.appRequests = [];
      state.replyToOriginal = () => send({ id: 2, result: { content: [{ type: 'text', text: 'Only the original document can receive this' }] } });
      addEventListener('message', (event) => {
        if (event.source !== sandbox.contentWindow || event.origin !== sandboxOrigin) return;
        if (event.data?.method === 'ui/notifications/sandbox-proxy-ready') {
          send({ method: 'ui/notifications/sandbox-resource-ready', params: { html, title: 'Navigation fixture' } });
        } else if (event.data.method === 'ui/initialize') {
          send({ id: 1, result: {} });
        } else {
          state.appRequests?.push(event.data.method as string);
        }
      });
      document.body.appendChild(sandbox);
    }, resource);

    await expect.poll(() => page.evaluate(() => (window as Window & { appRequests?: string[] }).appRequests))
      .toEqual(['ui/notifications/initialized', 'tools/call']);
    const inner = page.frameLocator('#view-transport').frameLocator('iframe');
    await inner.getByRole('link', { name: 'Navigate inside the view' }).click();
    await expect(inner.getByText('Successor document')).toBeVisible();
    await page.evaluate(() => (window as Window & { replyToOriginal?: () => void }).replyToOriginal?.());

    const successor = page.frame({ url: successorUrl });
    if (!successor) throw new Error('Successor frame did not navigate');
    // A quiet wait on the browser's event loop detects a reply posted to the
    // replacement WindowProxy. The original port was closed on pagehide.
    await expect(successor.waitForFunction(() => (window as Window & { replyCount?: number }).replyCount, null, { timeout: 500 }))
      .rejects.toThrow('Timeout');
    expect(await page.evaluate(() => (window as Window & { appRequests?: string[] }).appRequests))
      .toEqual(['ui/notifications/initialized', 'tools/call']);
  } finally {
    await mcpAction(request, token, 'removeServer', { serverName });
  }
});
