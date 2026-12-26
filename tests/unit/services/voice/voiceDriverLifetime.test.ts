import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Transport } from '@modelcontextprotocol/client';
import type { WebSocket } from 'ws';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VoiceTransport } from '../../../../src/shared/contract/voice';
import { VOICE_TEARDOWN_DRAIN_MS } from '../../../../src/shared/constants/voice';
import { writeBuiltinCapabilityState } from '../../../../src/host/plugins/builtin/computerUse/installState';

const server = 'cua-driver';
const launch = 'mcp__cua-driver__launch_app';
const session = 'voice-cold';
let upstream: Parameters<VoiceTransport['connect']>[0];
const background = vi.fn(async () => undefined);
const bounded = vi.fn(async () => ({ success: true, metadata: { executionStarted: true } }));
const audio = vi.fn();
const createDriver = vi.fn();
vi.mock('../../../../src/host/mcp/mcpTransport', async (original) => ({
  ...await original<typeof import('../../../../src/host/mcp/mcpTransport')>(),
  createTransport: () => createDriver(),
}));
vi.mock('../../../../src/host/services/voice/qwenOmniTransport', () => ({
  qwenOmniTransport: {
    connect: async (input: typeof upstream) => {
      upstream = input;
      input.onEvent({ type: 'state', state: 'live' });
      return {
        kind: 'relay', provider: 'qwen-omni', sendAudio: audio, commit: vi.fn(), respond: vi.fn(),
        interrupt: () => null, updateInstructions: vi.fn(), injectItem: vi.fn(),
        isResponding: () => false, close: async () => undefined,
      };
    },
  },
}));
vi.mock('../../../../src/host/services/media/imageGenerationService', () => ({ getDashscopeApiKey: () => 'local' }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSessionMetadata: () => undefined, getSession: async () => ({}),
    addMessageToSession: vi.fn(), patchSessionMetadata: vi.fn(), updateMessage: vi.fn(),
  }),
}));
vi.mock('../../../../src/host/services/voice/voiceCallHooks', () => ({
  emitVoiceCallHook: vi.fn(), markSessionHadLiveVoice: vi.fn(),
}));
vi.mock('../../../../src/host/services/voice/voiceUsageLedger', () => ({ recordVoiceCall: vi.fn() }));
vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    on: vi.fn(), off: vi.fn(), observeAgentEvents: () => vi.fn(), getSessionState: () => ({ status: 'idle' }),
    startBackgroundTask: background, executeBoundedBackgroundTool: bounded,
  }),
}));

const { getMCPClient } = await import('../../../../src/host/mcp/mcpClient');
const { getToolResolver } = await import('../../../../src/host/tools/dispatch/toolResolver');
const { resolveForegroundMcpToolScope } = await import('../../../../src/host/mcp/foregroundMcpServers');
const { attachVoiceClient, endActiveVoiceSession, getActiveVoiceSessionId } =
  await import('../../../../src/host/services/voice/voiceSessionService');
const { dispatchVoiceIntent } = await import('../../../../src/host/services/voice/voiceAgentCoordinator');

class Socket extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  events: Array<{ type: string; state?: string }> = [];
  send(data: string) { this.events.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}

let dir: string;
let gate: ReturnType<typeof Promise.withResolvers<void>>;
let socket: Socket;
const methods: string[] = [];
const state = () => getMCPClient().getServerState(server)?.status;
const generation = () => getMCPClient().getServerConnectionGeneration(server);
const registered = () => getToolResolver().has(launch);

vi.useFakeTimers();
afterAll(() => { vi.useRealTimers(); });
beforeEach(async () => {
  vi.clearAllMocks();
  dir = await mkdtemp(join(tmpdir(), 'voice-driver-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  vi.stubEnv('CODE_AGENT_VOICE_EARLY_FIRST_STEP', '1');
  await writeBuiltinCapabilityState('builtin.computerUse', 'installed');
  gate = Promise.withResolvers<void>();
  socket = new Socket();
  methods.length = 0;
  createDriver.mockImplementation(() => {
    const transport: Transport = {
      start: () => gate.promise,
      close: async () => transport.onclose?.(),
      async send(message) {
        if (!('method' in message && 'id' in message)) return;
        methods.push(message.method);
        if (message.method === 'server/discover') {
          transport.onmessage?.({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Unknown method' } });
          return;
        }
        if (message.method === 'tools/call') {
          transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'ok' }] } });
          return;
        }
        const result = message.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: server, version: '1' } }
          : { tools: [{ name: 'launch_app', inputSchema: { type: 'object', properties: { name: { type: 'string' } } } }] };
        transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result });
      },
    };
    return { transport, connectTimeout: 60_000 };
  });
  const client = getMCPClient();
  client.configureIdleReaping({ ttlMs: 3000, scanIntervalMs: 100 });
  client.addServer({ name: server, scope: 'builtin', command: server, enabled: true, lazyLoad: true });
});

async function hangup() {
  const end = endActiveVoiceSession();
  await vi.advanceTimersByTimeAsync(VOICE_TEARDOWN_DRAIN_MS);
  await end;
}

afterEach(async () => {
  gate.resolve();
  await hangup();
  getMCPClient().stopIdleReaper();
  await getMCPClient().removeServer(server);
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

async function bind() {
  await attachVoiceClient(socket as unknown as WebSocket, session);
  await vi.advanceTimersByTimeAsync(0);
  expect(getActiveVoiceSessionId()).toBeTruthy();
  expect(socket.events).toContainEqual({ type: 'state', state: 'live' });
  console.info('bound', getActiveVoiceSessionId(), state(), 'attempts', createDriver.mock.calls.length, 'launch', registered());
}
async function ready() {
  gate.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(registered()).toBe(true);
  console.info('registry', state(), generation(), methods, launch);
}

const early = () => dispatchVoiceIntent({
  kind: 'early_first_step', action: { kind: 'open_application', targetApp: 'Calculator' },
  transcript: 'Open Calculator', utteranceId: 'turn-1', turnId: 'mic1',
});

it('cold call registers launch_app through discovery while media stays live', async () => {
  await bind();
  expect(state()).toBe('connecting');
  expect(registered()).toBe(false);
  socket.emit('message', Buffer.alloc(640), true);
  expect(audio).toHaveBeenCalledOnce();
  await ready();
  expect(createDriver).toHaveBeenCalledOnce();
  await early();
  expect(bounded).toHaveBeenCalledWith(expect.objectContaining({ toolName: launch, params: { name: 'Calculator' } }));
});

it.each(['off', 'absent', 'disabled', 'shadowed'])('skips %s driver preparation', async (reason) => {
  if (reason === 'off') vi.stubEnv('CODE_AGENT_VOICE_EARLY_FIRST_STEP', '0');
  if (reason === 'absent') await writeBuiltinCapabilityState('builtin.computerUse', 'removed');
  if (reason === 'disabled' || reason === 'shadowed') {
    getMCPClient().addServer({ name: server, command: server, enabled: reason !== 'disabled',
      scope: reason === 'shadowed' ? 'user' : 'builtin' });
  }
  await bind();
  expect(createDriver).not.toHaveBeenCalled();
  expect(state()).toBe('lazy');
});

it('ordinary chat preconnect never starts the built-in driver', async () => {
  await resolveForegroundMcpToolScope(undefined, { preconnect: true });
  expect(createDriver).not.toHaveBeenCalled();
  expect(state()).toBe('lazy');
});

it('keeps final delegation live after an early miss and a stalled driver rejection', async () => {
  await bind();
  expect(state()).toBe('connecting');
  upstream.onEvent({ type: 'speech.started', candidateId: 'turn-1' });
  expect(await early()).toContain('TOOL_UNAVAILABLE');
  gate.reject(new Error('driver unavailable'));
  await vi.advanceTimersByTimeAsync(500);
  expect(state()).toBe('lazy');
  const text = 'Open Calculator so I can check the figures';
  upstream.onEvent({ type: 'speech.stopped', candidateId: 'turn-1', durationMs: 500 });
  upstream.onEvent({ type: 'user.transcript', done: true, text, itemId: 'mic1', candidateId: 'turn-1' });
  await upstream.onToolCall!({
    name: 'delegate_task', origin: 'function_call', callId: 'call1',
    arguments: JSON.stringify({ title: 'Calculator', short_name: 'Calc', lane_key: 'calc', submission_key: 'calc1', prompt: text }),
  });
  await vi.waitFor(() => expect(background).toHaveBeenCalledOnce());
  expect(background.mock.calls[0]).toContain(text);
  expect(socket.events.some(event => event.type === 'error')).toBe(false);
  expect(getActiveVoiceSessionId()).toBeTruthy();
  gate = Promise.withResolvers<void>();
  gate.resolve();
  expect(await getMCPClient().ensureConnected(server)).toBe(true);
  expect(createDriver).toHaveBeenCalledTimes(2);
});

it.each([false, true])('retires an unused silent call generation, late=%s', async (late) => {
  await bind();
  if (!late) {
    await ready();
    await vi.advanceTimersByTimeAsync(4000);
    expect(state()).toBe('connected');
  }
  await hangup();
  if (late) await ready();
  await vi.advanceTimersByTimeAsync(1300);
  expect(state()).toBe('connected');
  await vi.advanceTimersByTimeAsync(2000);
  expect(state()).toBe('lazy');
  expect(registered()).toBe(false);
  console.info('retired', generation(), state(), 'launch', registered());
});

it('preserves a shared generation even after the desktop request and lease end', async () => {
  await bind();
  const client = getMCPClient();
  const finish = Promise.withResolvers<void>();
  const request = client.withExternalClient(server, async driver => {
    await finish.promise;
    return driver.listTools();
  });
  await ready();
  const shared = generation();
  await hangup();
  await vi.advanceTimersByTimeAsync(4000);
  client.acquireConnectionLease(server, 'desktop');
  finish.resolve();
  expect((await request).tools[0].name).toBe('launch_app');
  await vi.advanceTimersByTimeAsync(4000);
  client.releaseConnectionLease(server, 'desktop');
  await vi.advanceTimersByTimeAsync(4000);
  expect(generation()).toBe(shared);
  expect(state()).toBe('connected');
  expect(createDriver).toHaveBeenCalledOnce();
  console.info('desktop retained', generation(), methods);
});

it('lets a desktop tool join the pending handshake and acquire the driver', async () => {
  await bind();
  const client = getMCPClient();
  const pending = client.callTool('desktop', server, 'list_apps', {});
  await vi.advanceTimersByTimeAsync(1);
  await ready();
  expect((await pending).success).toBe(true);
  expect(methods).toContain('tools/call');
  const shared = generation();
  await hangup();
  await vi.advanceTimersByTimeAsync(4000);
  expect(generation()).toBe(shared);
  expect(state()).toBe('connected');
});

it('cannot retire an existing desktop driver or its replacement', async () => {
  const client = getMCPClient();
  gate.resolve();
  expect(await client.ensureConnected(server)).toBe(true);
  await bind();
  expect(createDriver).toHaveBeenCalledOnce();
  await hangup();
  await vi.advanceTimersByTimeAsync(4000);
  expect(state()).toBe('connected');
  await client.disconnect(server);
  socket = new Socket();
  await bind();
  await ready();
  const prepared = generation();
  await client.disconnect(server);
  expect(await client.ensureConnected(server)).toBe(true);
  expect(generation()).not.toBe(prepared);
  await hangup();
  await vi.advanceTimersByTimeAsync(4000);
  expect(state()).toBe('connected');
});

it('times out only the call waiter and reaps a late unused connection', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  try {
    await bind();
    expect(state()).toBe('connecting');
    deadline.abort();
    await vi.advanceTimersByTimeAsync(1);
    expect(getActiveVoiceSessionId()).toBeTruthy();
    expect(socket.events.some(event => event.type === 'error')).toBe(false);
    expect(registered()).toBe(false);
    await hangup();
    await ready();
    await vi.advanceTimersByTimeAsync(3100);
    expect(state()).toBe('lazy');
  } finally {
    timeout.mockRestore();
  }
});
