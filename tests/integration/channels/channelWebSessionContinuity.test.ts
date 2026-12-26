// End-to-end regression for the resident channel orchestrator's view of Web turns.
// Substitute the channel adapter and external LSP install boundary; ChannelAgentBridge,
// TaskManager, AgentOrchestrator, POST /api/run, SQLite persistence, Durable Run
// ownership and the OpenAI-compatible model wire all run through production code.
import { createServer, type Server, type ServerResponse } from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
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
  const outbox: Array<{ messageId: string; text: string }> = [];
  let handler: ((accountId: string, message: ChannelMessage) => Promise<void>) | undefined;
  const manager = {
    setMessageHandler: vi.fn((next: (accountId: string, message: ChannelMessage) => Promise<void>) => {
      handler = next;
    }),
    getResponseCallback: vi.fn((_accountId: string, message: ChannelMessage) => ({
      sendText: async (text: string) => {
        outbox.push({ messageId: message.id, text });
        return { success: true };
      },
    })),
    getAccount: vi.fn((id: string) => ({
      id,
      type: 'http-api',
      name: 'Integration channel',
      config: { type: 'http-api' },
    })),
    getActiveChannel: vi.fn(() => ({ status: 'connected' })),
    getAccounts: vi.fn(() => [{ type: 'http-api' }]),
    getAllAccounts: vi.fn(() => [{ type: 'http-api' }]),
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

const MARKERS = {
  channelOneUser: 'CH1_USER_7f3a',
  channelOneAssistant: 'CH1_ASSISTANT_7f3a',
  webUser: 'WEB_USER_7f3a',
  webAssistant: 'WEB_ASSISTANT_7f3a',
  otherUser: 'OTHER_SESSION_USER_7f3a',
  otherAssistant: 'OTHER_SESSION_ASSISTANT_7f3a',
  followUser: 'FOLLOW_USER_7f3a',
  followAssistant: 'FOLLOW_ASSISTANT_7f3a',
  restartUser: 'RESTART_USER_7f3a',
  restartAssistant: 'RESTART_ASSISTANT_7f3a',
} as const;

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

function latestMarkerUserText(payload: ProviderPayload): string {
  const users = (payload.messages ?? []).filter((message) => message.role === 'user');
  const markers = Object.values(MARKERS);
  for (const message of users.reverse()) {
    const text = textOf(message.content);
    if (markers.some((marker) => text.includes(marker))) return text;
  }
  return '';
}

function responseFor(payload: ProviderPayload): string {
  const latest = latestMarkerUserText(payload);
  if (latest.includes(MARKERS.restartUser)) return MARKERS.restartAssistant;
  if (latest.includes(MARKERS.followUser)) return MARKERS.followAssistant;
  if (latest.includes(MARKERS.otherUser)) return MARKERS.otherAssistant;
  if (latest.includes(MARKERS.webUser)) return MARKERS.webAssistant;
  if (latest.includes(MARKERS.channelOneUser)) return MARKERS.channelOneAssistant;
  return 'Integration provider reply.';
}

function writeProviderReply(response: ServerResponse, payload: ProviderPayload): void {
  const content = responseFor(payload);
  if (!payload.stream) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({
      choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    }));
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' });
  response.write(`data: ${JSON.stringify({ choices: [{ delta: { role: 'assistant', content } }] })}\n\n`);
  response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback listener unavailable');
  return address.port;
}

function markerTranscriptRows(payload: ProviderPayload): Array<{ index: number; role: string; content: string }> {
  return (payload.messages ?? [])
    .map((message, index) => ({ index, role: message.role ?? '', content: textOf(message.content) }))
    .filter((message) => (message.role === 'user' || message.role === 'assistant')
      && Object.values(MARKERS).some((marker) => message.content.includes(marker)));
}

function printCapturedTranscript(label: string, payload: ProviderPayload): void {
  console.log(`${label}: ${JSON.stringify(markerTranscriptRows(payload), null, 2)}`);
}

function markerTranscript(payload: ProviderPayload): string[] {
  const orderedMarkers = [
    MARKERS.channelOneUser,
    MARKERS.channelOneAssistant,
    MARKERS.webUser,
    MARKERS.webAssistant,
    MARKERS.followUser,
    MARKERS.followAssistant,
    MARKERS.restartUser,
    MARKERS.restartAssistant,
    MARKERS.otherUser,
    MARKERS.otherAssistant,
  ] as const;
  return (payload.messages ?? [])
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => {
      const text = textOf(message.content);
      return orderedMarkers.find((marker) => text.includes(marker));
    })
    .filter((marker): marker is (typeof orderedMarkers)[number] => marker !== undefined);
}

describe('resident channel orchestrator continuity with Web turns', () => {
  let root: string;
  let provider: Server;
  let providerRequests: ProviderPayload[];
  let appServer: Server;
  let appPort: number;
  let databaseService: Awaited<ReturnType<typeof import('../../../src/host/services/core/databaseService').initDatabase>>;
  let runRegistry: import('../../../src/host/runtime/runRegistry').RunRegistry;
  let runRegistryModule: typeof import('../../../src/host/runtime/runRegistry');
  let durableKernelModule: typeof import('../../../src/host/runtime/durableRunKernel');
  let workspace: string;
  let configService: ReturnType<typeof import('../../../src/host/services/core/configService').initConfigService>;
  let bridge: import('../../../src/host/channels/channelAgentBridge').ChannelAgentBridge | undefined;
  let taskManagerModule: typeof import('../../../src/host/task/TaskManager');

  beforeAll(async () => {
    root = mkdtempSync(path.join(os.tmpdir(), 'neo-channel-web-continuity-'));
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
            model: 'stub-channel-web-continuity',
            baseUrl: `http://127.0.0.1:${providerPort}/v1`,
          },
        },
        routing: {
          code: { provider: 'custom', model: 'stub-channel-web-continuity' },
          fast: { provider: 'custom', model: 'stub-channel-web-continuity' },
          vision: { provider: 'custom', model: 'stub-channel-web-continuity' },
        },
        taskStrategy: {
          mode: 'manual',
          defaultProfile: 'main',
          profiles: { main: { provider: 'custom', model: 'stub-channel-web-continuity' } },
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
      ownerId: 'channel-web-continuity-test',
      processInstanceId: `channel-web-continuity-${process.pid}-${randomUUID()}`,
      leaseDurationMs: 60_000,
    }));

    const initializeTaskManager = () => {
      const manager = taskManagerModule.initTaskManager();
      manager.initialize({
        configService,
        runRegistry,
        onAgentEvent: vi.fn(),
      });
      return manager;
    };
    initializeTaskManager();

    const [{ createAgentRouter }, sessionManagerModule, bridgeModule] = await Promise.all([
      import('../../../src/web/routes/agent'),
      import('../../../src/host/services/infra/sessionManager'),
      import('../../../src/host/channels/channelAgentBridge'),
    ]);
    const sessions = sessionManagerModule.getSessionManager();
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => sessions,
      getSupabaseForSession: async () => null,
      getDurableRunRollout: () => ({
        policy: {
          mode: 'durable_preferred',
          configuredValue: null,
          valid: true,
          durableActivation: true,
          durableReadPreference: true,
        },
        ready: true,
      }),
    }));
    appServer = app.listen(0, '127.0.0.1');
    await once(appServer, 'listening');
    const address = appServer.address();
    if (!address || typeof address === 'string') throw new Error('Test router did not open a TCP port');
    appPort = address.port;

    channelHarness.reset();
    bridge = new bridgeModule.ChannelAgentBridge({ configService });
    await bridge.initialize();

  }, 180_000);

  afterAll(async () => {
    if (bridge) await bridge.shutdown().catch(() => undefined);
    taskManagerModule?.resetTaskManager();
    if (appServer) {
      appServer.closeAllConnections();
      await new Promise<void>((resolve) => appServer.close(() => resolve()));
    }
    if (provider) {
      provider.closeAllConnections();
      await new Promise<void>((resolve) => provider.close(() => resolve()));
    }
    try {
      const lsp = await import('../../../src/host/lsp');
      lsp.stopLSPWorkspaceIdleReaper();
      await lsp.shutdownLSPManager('test-teardown');
      configService?.stopWatchingConfigFile();
      databaseService?.close();
      if (root) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  async function waitForOutbox(count: number): Promise<void> {
    await vi.waitFor(() => {
      expect(channelHarness.outbox.length).toBeGreaterThanOrEqual(count);
    }, { timeout: 30_000, interval: 25 });
  }

  async function sendChannelMessage(content: string, messageId: string): Promise<void> {
    const handler = channelHarness.getHandler();
    if (!handler) throw new Error('ChannelAgentBridge did not install its production message handler');
    const before = channelHarness.outbox.length;
    await handler('account-1', {
      id: messageId,
      channelId: 'account-1',
      sender: { id: 'sender-1', name: 'Integration Sender' },
      context: { chatId: 'dm-continuity', chatType: 'p2p' },
      content,
      timestamp: Date.now(),
      ingressAuth: 'paired',
    });
    await waitForOutbox(before + 2);
  }

  async function postWebTurn(sessionId: string, prompt: string, clientMessageId: string): Promise<string> {
    const response = await fetch(`http://127.0.0.1:${appPort}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, prompt, project: workspace, clientMessageId }),
    });
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain('event: agent_complete');
    return body;
  }

  function payloadForUserMarker(marker: string): ProviderPayload {
    const payload = providerRequests.find((request) => (request.messages ?? []).some((message) => message.role === 'system')
      && (request.messages ?? []).some((message) => (
        message.role === 'user' && textOf(message.content).includes(marker)
      )));
    if (!payload) throw new Error(`No recorded primary provider payload contains ${marker}`);
    return payload;
  }

  async function waitForNoPrimaryRun(sessionId: string): Promise<void> {
    await vi.waitFor(() => {
      expect(runRegistry.getBySessionId(sessionId)).toBeUndefined();
    }, { timeout: 10_000, interval: 25 });
  }

  it('paired channel includes a completed web turn on the next warm request', async () => {
    await sendChannelMessage(`Please remember ${MARKERS.channelOneUser} and answer briefly.`, 'chan-1');
    expect(channelHarness.outbox.at(-1)?.text).toContain(MARKERS.channelOneAssistant);

    const db = databaseService.getDb();
    if (!db) throw new Error('database unavailable');
    const binding = db.prepare(`
      SELECT session_id AS sessionId
      FROM channel_session_bindings
      WHERE account_id = ? AND chat_id = ? AND thread_id = ? AND ingress_auth = ?
    `).get('account-1', 'dm-continuity', '', 'paired') as { sessionId: string } | undefined;
    expect(binding?.sessionId).toBeTruthy();
    if (!binding?.sessionId) throw new Error('paired channel binding was not persisted');
    const sessionId = binding.sessionId;
    await waitForNoPrimaryRun(sessionId);

    await postWebTurn(sessionId, `Please remember ${MARKERS.webUser} and answer briefly.`, 'web-turn-1');
    await postWebTurn('unrelated-web-session', `Please remember ${MARKERS.otherUser} and answer briefly.`, 'web-turn-other');
    await waitForNoPrimaryRun(sessionId);

    await sendChannelMessage(`Now answer using ${MARKERS.followUser}.`, 'chan-2');
    expect(channelHarness.outbox.at(-1)?.text).toContain(MARKERS.followAssistant);

    const warmPayload = payloadForUserMarker(MARKERS.followUser);
    expect(markerTranscript(warmPayload)).toEqual([
      MARKERS.channelOneUser,
      MARKERS.channelOneAssistant,
      MARKERS.webUser,
      MARKERS.webAssistant,
      MARKERS.followUser,
    ]);
    expect(markerTranscript(warmPayload)).not.toContain(MARKERS.otherUser);
    expect(markerTranscript(warmPayload)).not.toContain(MARKERS.otherAssistant);
    printCapturedTranscript('captured warm ordered provider input', warmPayload);

    const dbRows = db.prepare(`
      SELECT role, content FROM messages
      WHERE session_id = ?
      ORDER BY timestamp ASC, rowid ASC
    `).all(sessionId) as Array<{ role: string; content: string }>;
    const persistedMarkers = dbRows.map((row) => {
      const text = String(row.content ?? '');
      return Object.values(MARKERS).find((marker) => text.includes(marker));
    }).filter((marker): marker is (typeof MARKERS)[keyof typeof MARKERS] => marker !== undefined);
    expect(persistedMarkers).toEqual([
      MARKERS.channelOneUser,
      MARKERS.channelOneAssistant,
      MARKERS.webUser,
      MARKERS.webAssistant,
      MARKERS.followUser,
      MARKERS.followAssistant,
    ]);

    if (bridge) await bridge.shutdown();
    taskManagerModule.resetTaskManager();
    runRegistry = new runRegistryModule.RunRegistry();
    runRegistry.configureDurableKernel(new durableKernelModule.DurableRunKernel({
      stores: databaseService.getDurableRunRepository(),
      ownerId: 'channel-web-continuity-test-restart',
      processInstanceId: `channel-web-continuity-restart-${process.pid}-${randomUUID()}`,
      leaseDurationMs: 60_000,
    }));
    const restartedManager = taskManagerModule.initTaskManager();
    restartedManager.initialize({
      configService,
      runRegistry,
      onAgentEvent: vi.fn(),
    });
    const bridgeModule = await import('../../../src/host/channels/channelAgentBridge');
    bridge = new bridgeModule.ChannelAgentBridge({ configService });
    await bridge.initialize();

    const restartedBinding = db.prepare(`
      SELECT session_id AS sessionId
      FROM channel_session_bindings
      WHERE account_id = ? AND chat_id = ? AND thread_id = ? AND ingress_auth = ?
    `).get('account-1', 'dm-continuity', '', 'paired') as { sessionId: string } | undefined;
    expect(restartedBinding?.sessionId).toBe(sessionId);

    await sendChannelMessage(`After restart answer using ${MARKERS.restartUser}.`, 'chan-3');
    expect(channelHarness.outbox.at(-1)?.text).toContain(MARKERS.restartAssistant);

    const restartPayload = payloadForUserMarker(MARKERS.restartUser);
    expect(markerTranscript(restartPayload)).toEqual([
      MARKERS.channelOneUser,
      MARKERS.channelOneAssistant,
      MARKERS.webUser,
      MARKERS.webAssistant,
      MARKERS.followUser,
      MARKERS.followAssistant,
      MARKERS.restartUser,
    ]);
    expect(markerTranscript(restartPayload)).not.toContain(MARKERS.otherUser);
    expect(markerTranscript(restartPayload)).not.toContain(MARKERS.otherAssistant);
    printCapturedTranscript('captured restart ordered provider input', restartPayload);
    expect(existsSync(path.join(root, 'home', '.code-agent', 'lsp-servers'))).toBe(false);
  }, 180_000);
});
