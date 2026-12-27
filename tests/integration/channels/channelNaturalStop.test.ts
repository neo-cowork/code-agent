import { createServer, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage } from '../../../src/shared/contract/channel';

vi.unmock('better-sqlite3');
vi.unmock('electron');

// Workspace activation can start an npm install after the final message.
// Keep the real manager, but never install tools into this disposable HOME.
vi.mock(import('../../../src/host/lsp/installer'), async (importOriginal) => {
  const installer = await importOriginal();
  return {
    ...installer,
    async ensureInstalled({ name, install }) {
      throw new installer.LSPInstallError(name, install, 'No language servers in channel fixture');
    },
  };
});

const channelHarness = vi.hoisted(() => {
  const outbox: Array<{ at: number; messageId: string; text: string }> = [];
  let handler: ((accountId: string, message: ChannelMessage) => Promise<void>) | undefined;
  const accounts = ['feishu', 'telegram'].map(type => ({
    id: type + '-1', type, name: type, config: { type },
  }));
  const manager = {
    setMessageHandler: vi.fn((next: (accountId: string, message: ChannelMessage) => Promise<void>) => {
      handler = next;
    }),
    getResponseCallback: vi.fn((_accountId: string, message: ChannelMessage) => ({
      sendText: async (text: string) => {
        outbox.push({ at: performance.now(), messageId: message.id, text });
        return { success: true };
      },
    })),
    getAccount: (id: string) => accounts.find(account => account.id === id),
    getActiveChannel: vi.fn(() => ({ status: 'connected' })),
    getAccounts: vi.fn(() => accounts),
    getAllAccounts: vi.fn(() => accounts),
    getRegisteredPlugins: vi.fn(() => []),
    sendErrorResponse: vi.fn(async () => ({ success: true })),
    on: vi.fn(),
    off: vi.fn(),
    loadAccounts: vi.fn(async () => {}),
    connectAllEnabled: vi.fn(async () => {}),
    disconnectAll: vi.fn(async () => {}),
  };
  return {
    outbox,
    manager,
    getHandler: () => handler,
    reset() {
      outbox.length = 0;
      handler = undefined;
      manager.setMessageHandler.mockClear();
      manager.getResponseCallback.mockClear();
      manager.sendErrorResponse.mockClear();
    },
  };
});

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => channelHarness.manager,
}));

const news = '查一下这周 AI 圈最重要的 5 条新闻，整理成周报发给我';
const exportTask = '运行慢速导出脚本，等待完成';
const source = vi.hoisted(() => vi.fn<() => Promise<{ source: string; success: false }>>());
vi.mock(import('../../../src/host/tools/web/search'), async original => ({
  ...await original(),
  getAvailableSources: () => [{ name: 'exa', priority: 1, isAvailable: () => true, search: source }],
}));

type WireMessage = {
  role?: string;
  content?: unknown;
};

type ProviderPayload = {
  stream?: boolean;
  messages?: WireMessage[];
};

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && 'text' in part) return String((part as { text: unknown }).text ?? '');
      return '';
    }).join('');
  }
  return content == null ? '' : String(content);
}

let script: string;
function writeProviderReply(response: ServerResponse, payload: ProviderPayload): void {
  const task = payload.messages?.filter(m => m.role === 'user').map(m => textOf(m.content)).join(' ') ?? '';
  if (!payload.stream || (!task.includes(news) && !task.includes(exportTask))) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
    return;
  }
  const call = task.includes(news)
    ? { name: 'WebSearch', arguments: JSON.stringify({ query: 'weekly AI news' }) }
    : { name: 'Bash', arguments: JSON.stringify({ command: 'bash ' + script }) };
  response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
  const chunk = (data: unknown) => response.write('data: ' + JSON.stringify(data) + '\n\n');
  const tool_calls = [{ index: 0, id: 'call_' + randomUUID(), type: 'function', function: call }];
  chunk({ choices: [{ index: 0, delta: { role: 'assistant', tool_calls } }] });
  chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    usage: { prompt_tokens: 12000, completion_tokens: 30, total_tokens: 12030 } });
  response.end('data: [DONE]\n\n');
}

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback listener unavailable');
  return address.port;
}

describe('plain 停 through the channel bridge', () => {
  let root: string;
  let provider: Server;
  let providerRequests: ProviderPayload[];
  let databaseService: Awaited<ReturnType<typeof import('../../../src/host/services/core/databaseService').initDatabase>>;
  let runRegistry: import('../../../src/host/runtime/runRegistry').RunRegistry;
  let runRegistryModule: typeof import('../../../src/host/runtime/runRegistry');
  let durableKernelModule: typeof import('../../../src/host/runtime/durableRunKernel');
  let workspace: string;
  let configService: ReturnType<typeof import('../../../src/host/services/core/configService').initConfigService>;
  let bridge: import('../../../src/host/channels/channelAgentBridge').ChannelAgentBridge | undefined;
  let taskManagerModule: typeof import('../../../src/host/task/TaskManager');

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'neo-channel-natural-stop-'));
    const home = path.join(root, 'home');
    const dataDir = path.join(home, '.code-agent');
    workspace = path.join(root, 'workspace');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(path.join(dataDir, '.env'), '');

    vi.stubEnv('HOME', home);
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    vi.stubEnv('CODE_AGENT_CLI_MODE', 'true');
    vi.stubEnv('CODE_AGENT_WEB_MODE', '1');
    vi.stubEnv('CODE_AGENT_E2E', '1');
    vi.stubEnv('TELEGRAM_BOT_TOKEN', undefined);
    for (const name of Object.keys(process.env)) {
      if (/^(HTTP|HTTPS|ALL|NO)_PROXY$/i.test(name) || /_(API_KEY|TOKEN)$/.test(name)) {
        vi.stubEnv(name, undefined);
      }
    }
    vi.stubEnv('CUSTOM_PROVIDER_API_KEY', 'local-integration-key');

    providerRequests = [];
    provider = createServer((request, response) => {
      void (async () => {
        if (request.method !== 'POST' || !request.url?.endsWith('/chat/completions')) {
          response.writeHead(404).end();
          return;
        }
        let body = '';
        for await (const chunk of request) body += String(chunk);
        const payload = JSON.parse(body) as ProviderPayload;
        providerRequests.push(payload);
        writeProviderReply(response, payload);
      })().catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    const providerPort = await listen(provider);

    writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
      models: {
        default: 'custom',
        defaultProvider: 'custom',
        providers: {
          custom: {
            enabled: true,
            apiKey: 'local-integration-key',
            model: 'stub-channel-natural-stop',
            baseUrl: `http://127.0.0.1:${providerPort}/v1`,
          },
        },
        routing: {
          code: { provider: 'custom', model: 'stub-channel-natural-stop' },
          fast: { provider: 'custom', model: 'stub-channel-natural-stop' },
          vision: { provider: 'custom', model: 'stub-channel-natural-stop' },
        },
        taskStrategy: {
          mode: 'manual',
          defaultProfile: 'main',
          profiles: { main: { provider: 'custom', model: 'stub-channel-natural-stop' } },
          fallback: { enabled: false, allowCrossProvider: false },
        },
      },
      cloud: { enabled: false, warmupOnInit: false },
      cloudApi: { url: `http://127.0.0.1:${providerPort}` },
      connectors: { enabledNative: [] },
      mcp: { servers: [] },
    }));

    const [{ initConfigService }, databaseModule, sessionCacheModule, taskModule, importedRunRegistryModule, importedDurableKernelModule] = await Promise.all([
      import('../../../src/host/services/core/configService'),
      import('../../../src/host/services/core/databaseService'),
      import('../../../src/web/helpers/sessionCache'),
      import('../../../src/host/task/TaskManager'),
      import('../../../src/host/runtime/runRegistry'),
      import('../../../src/host/runtime/durableRunKernel'),
    ]);
    runRegistryModule = importedRunRegistryModule;
    durableKernelModule = importedDurableKernelModule;
    configService = initConfigService();
    await configService.initialize();
    databaseService = await databaseModule.initDatabase();
    sessionCacheModule.setDbAvailable(true);
    taskManagerModule = taskModule;

    runRegistry = new runRegistryModule.RunRegistry();
    runRegistry.configureDurableKernel(new durableKernelModule.DurableRunKernel({
      stores: databaseService.getDurableRunRepository(),
      ownerId: 'channel-natural-stop-test',
      processInstanceId: `channel-natural-stop-${process.pid}-${randomUUID()}`,
      leaseDurationMs: 60_000,
    }));

    taskModule.initTaskManager().initialize({ configService, runRegistry, onAgentEvent: vi.fn() });
    const bridgeModule = await import('../../../src/host/channels/channelAgentBridge');
    channelHarness.reset();
    bridge = new bridgeModule.ChannelAgentBridge({ configService });
    await bridge.initialize();

  }, 180_000);

  afterAll(async () => {
    if (bridge) await bridge.shutdown().catch(() => undefined);
    taskManagerModule?.resetTaskManager();
    if (provider) {
      provider.closeAllConnections();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
      expect(provider.listening).toBe(false);
    }
    try {
      const lsp = await import('../../../src/host/lsp');
      lsp.stopLSPWorkspaceIdleReaper();
      await lsp.shutdownLSPManager('test-teardown');
      configService?.stopWatchingConfigFile();
      databaseService?.close();
      if (root) {
        await rm(root, { recursive: true, force: true });
        expect(existsSync(root)).toBe(false);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  const cases = [
    ['①a', 'feishu-1', news],
    ['②a', 'telegram-1', news],
    ['①b', 'feishu-1', exportTask],
    ['②b', 'telegram-1', exportTask],
    ['④', 'telegram-1', news],
  ] as const;

  it.each(cases)('%s %s %s', async (label, account, task) => {
    const { AgentOrchestrator } = await import('../../../src/host/agent/agentOrchestrator');
    const sends = vi.spyOn(AgentOrchestrator.prototype, 'sendMessage');
    const currentAgent = () => {
      const instance = sends.mock.contexts[0];
      return instance instanceof AgentOrchestrator ? instance : undefined;
    };
    const cancel = vi.spyOn(AgentOrchestrator.prototype, 'cancel');
    const chatId = randomUUID();
    const handler = channelHarness.getHandler()!;
    const deliver = (content: string) => handler(account, {
      id: randomUUID(), channelId: account, sender: { id: chatId, name: 'Sender' },
      context: { chatId, chatType: 'p2p' }, content, timestamp: Date.now(), ingressAuth: 'paired',
    });
    const { outbox } = channelHarness;
    outbox.length = 0;
    const pidFile = path.join(workspace, chatId);
    script = pidFile + '.sh';
    writeFileSync(script, 'echo $$ > "' + pidFile + '"\nexec sleep 60\n');
    let release!: () => void;
    const pending = new Promise<{ source: string; success: false }>(resolve => {
      release = () => resolve({ source: 'exa', success: false });
    });
    source.mockReset().mockReturnValue(pending);
    let pid: number | undefined;
    try {
      await deliver(task);
      await vi.waitFor(() => {
        if (task === news) expect(source).toHaveBeenCalled();
        else {
          const runner = currentAgent();
          if (!runner) throw new Error('Waiting for Bash turn');
          for (const request of runner.getPendingPermissionRequests()) {
            if (request.details.command === 'bash ' + script) runner.handlePermissionResponse(request.id, 'allow');
          }
          expect(existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim()).toBeTruthy();
        }
      }, { timeout: 10000 });
      if (task === exportTask) {
        pid = Number(readFileSync(pidFile, 'utf8'));
        expect(pid).toBeGreaterThan(1);
        process.kill(pid, 0);
      }
      const agent = currentAgent();
      if (!agent) throw new Error('Missing production AgentOrchestrator');
      expect(agent.isProcessing()).toBe(true);
      expect(outbox.map(m => m.text)).toEqual([expect.stringMatching(/^收到，开始处理/)]);

      if (label === '④') {
        const count = providerRequests.length;
        await deliver('/status');
        expect(outbox.at(-1)?.text).toMatch(/^正在运行 · 上下文已用 \d+%$/);
        expect(providerRequests).toHaveLength(count);
        expect(sends).toHaveBeenCalledTimes(1);
        console.log(label, outbox.at(-1)?.text);
        return;
      }

      const settled = task === news ? delay(4500).then(release) : Promise.resolve();
      const start = performance.now();
      await deliver('停');
      const receipt = outbox[1];
      console.log(label, account, pid ? 'started PID ' + pid : 'source called', receipt?.text,
        Math.round(receipt?.at - start), 'ms');
      expect(receipt?.text).toBe('已停止');
      expect(receipt.at - start).toBeLessThan(3000);
      expect(cancel.mock.contexts).toContain(agent);
      expect(cancel).toHaveBeenCalledWith('user');
      // cancel awaits the loop. The durable finalizer runs in sendMessage's
      // finally block and must also complete inside the same stop budget.
      await sends.mock.results[0].value;
      expect(agent.isProcessing()).toBe(false);
      const idleMs = performance.now() - start;
      console.log(label, 'idle', Math.round(idleMs), 'ms');
      expect(idleMs).toBeLessThan(3000);
      if (pid) {
        const started = pid;
        expect(() => process.kill(started, 0)).toThrowError(/ESRCH/);
        pid = undefined;
      }
      await Promise.all([settled, delay(5000)]);
      if (task === news) await pending;
      expect(outbox.slice(1).map(m => m.text)).toEqual(['已停止']);
      expect(outbox.some(m => m.text.includes('[cancelled]'))).toBe(false);
      expect(channelHarness.manager.sendErrorResponse).not.toHaveBeenCalled();
    } finally {
      release();
      const agent = currentAgent();
      if (agent?.isProcessing()) await agent.cancel();
      await sends.mock.results[0]?.value;
      await agent?.drainPostTerminalWork();
      if (pid && pid > 1) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
      }
      sends.mockRestore();
      cancel.mockRestore();
    }
  });
});
