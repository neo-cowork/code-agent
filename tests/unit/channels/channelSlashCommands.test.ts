import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { parseChannelCommand } from '../../../src/host/channels/channelCommand';
import { clearStoppedChannelRuns } from '../../../src/host/channels/channelCommandRuntime';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import { webSearchModule } from '../../../src/host/tools/modules/network/webSearch';
import { getAvailableSources } from '../../../src/host/tools/web/search';

const sessionManager = vi.hoisted(() => {
  const sessions = new Map<string, { id: string; messages: Array<{ role: string; content: string }> }>();
  return {
    sessions,
    createSession: vi.fn(async () => {
      const id = `session-${sessions.size + 1}`;
      const session = { id, messages: [] as Array<{ role: string; content: string }> };
      sessions.set(id, session);
      return session;
    }),
    getSession: vi.fn(async (sessionId: string) => sessions.get(sessionId) ?? null),
    getMessages: vi.fn(async () => []),
  };
});

const sent = vi.hoisted(() => [] as Array<{ accountId: string; text: string; messageId: string }>);
const accounts = vi.hoisted(() => new Map<string, { id: string; name: string; type: string }>());
const sendGate = vi.hoisted(() => ({ wait: null as Promise<void> | null }));
const settings = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

const orchestrator = vi.hoisted(() => {
  const state: {
    processing: boolean;
    hold: boolean;
    release: () => void;
    transcript: Array<{ role: string; content: string }>;
  } = {
    processing: false,
    hold: false,
    release: () => {},
    transcript: [],
  };
  const api = {
    state,
    isProcessing: vi.fn(() => state.processing),
    canStop: vi.fn(() => state.processing),
    cancel: vi.fn(async () => {
      state.processing = false;
      state.release();
    }),
    sendMessage: vi.fn(async (content: string) => {
      const session = [...sessionManager.sessions.values()].at(-1);
      const entry = { role: 'user', content };
      state.transcript.push(entry);
      session?.messages.push(entry);
      state.processing = true;
      if (state.hold) {
        await new Promise<void>((resolve) => {
          state.release = resolve;
        });
      }
      state.processing = false;
      if (!state.hold) {
        const reply = { role: 'assistant', content: 'ok' };
        state.transcript.push(reply);
        session?.messages.push(reply);
      }
    }),
    getMessages: vi.fn(() => state.transcript),
    setWorkingDirectory: vi.fn(),
  };
  return api;
});

const taskManager = vi.hoisted(() => {
  const orchestrators = new Map<string, typeof orchestrator>();
  return {
    orchestrators,
    getOrchestrator: vi.fn((sessionId: string) => orchestrators.get(sessionId)),
    setSessionContext: vi.fn(),
    reconcileSessionContextIfIdle: vi.fn(() => true),
    getOrCreateCurrentOrchestrator: vi.fn((sessionId: string) => {
      orchestrators.set(sessionId, orchestrator);
      return orchestrator;
    }),
  };
});

const runRegistry = vi.hoisted(() => ({
  findRecoveredWaitingRun: vi.fn((_selector: { sessionId?: string }) => undefined as { runId: string; sessionId: string } | undefined),
  hasSession: vi.fn((_sessionId: string) => false),
  getBySessionId: vi.fn((_sessionId: string) => undefined as { context: { runId: string } } | undefined),
  getDurableEnvelope: vi.fn((_runId: string) => undefined as { engine: { kind: string } } | undefined),
}));

const healthBySession = vi.hoisted(() => new Map<string, {
  currentTokens: number;
  maxTokens: number;
  usagePercent: number;
  tokenSource?: 'provider' | 'estimated';
}>());

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManager,
}));

vi.mock('../../../src/host/tools/web/search/searchStrategies', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/tools/web/search/searchStrategies')>(),
  getAvailableSources: vi.fn(),
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    getAccount: (accountId: string) => accounts.get(accountId),
    getResponseCallback: (accountId: string, message: ChannelMessage) => ({
      sendText: async (text: string) => {
        if (sendGate.wait) await sendGate.wait;
        sent.push({ accountId, text, messageId: message.id });
        return { success: true };
      },
      startTyping: async () => {},
      stopTyping: async () => {},
    }),
  }),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => taskManager,
}));

vi.mock('../../../src/host/context/contextHealthService', () => ({
  getContextHealthService: () => ({
    get: (sessionId: string) => healthBySession.get(sessionId) ?? {
      currentTokens: 0,
      maxTokens: 128000,
      usagePercent: 0,
    },
  }),
}));

vi.mock('../../../src/host/app/applicationRunRegistry', () => ({
  getApplicationRunRegistry: () => runRegistry,
}));

interface BindingKey {
  accountId: string;
  chatId: string;
  threadId: string;
  ingressAuth: string;
}

function bindingId(key: BindingKey): string {
  return JSON.stringify([key.accountId, key.chatId, key.threadId, key.ingressAuth]);
}

function createBindingStore() {
  const bindings = new Map<string, string>();
  return {
    bindings,
    get: (key: BindingKey) => bindings.get(bindingId(key)),
    set: (key: BindingKey, sessionId: string) => { bindings.set(bindingId(key), sessionId); },
    delete: (key: BindingKey) => { bindings.delete(bindingId(key)); },
  };
}

function message(overrides: Partial<ChannelMessage> & Pick<ChannelMessage, 'id' | 'content'>): ChannelMessage {
  return {
    channelId: 'channel-1',
    timestamp: 1,
    ingressAuth: 'paired',
    ...overrides,
    context: { chatId: 'chat-1', chatType: 'p2p', ...overrides.context },
    sender: { id: 'sender-1', name: 'Sender', ...overrides.sender },
  };
}

const configService = {
  getSettings: () => ({ ui: { language: settings.language }, model: {} }),
};

type Harness = {
  handleChannelMessage(accountId: string, inbound: ChannelMessage): Promise<void>;
  getPipelineStats(): { queueDepth: number; activeSession: number; debouncing: number };
};

describe('parseChannelCommand', () => {
  const accepted: Array<[string, 'stop' | 'new' | 'status', ChannelMessage['context']['chatType']]> = [
    ['/stop', 'stop', 'p2p'],
    ['/STOP', 'stop', 'p2p'],
    ['@_user_1 /stop', 'stop', 'group'],
    ['/stop@mybot', 'stop', 'p2p'],
    ['／stop', 'stop', 'p2p'],
    ['/stop now', 'stop', 'p2p'],
    ['/new', 'new', 'p2p'],
    ['/STATUS', 'status', 'channel'],
    ['<at user_id="ou_1">Neo</at> /status', 'status', 'group'],
  ];

  it.each(accepted)('accepts %j', (text, command, chatType) => {
    expect(parseChannelCommand(text, { chatType })).toEqual({ command });
  });

  const naturalStops: Array<[string, ChannelMessage['context']['chatType']]> = [
    // 整条消息恰好是固定短句（忽略首尾标点和 @）：不知道命令的用户发「停」也能停。
    ['停', 'p2p'],
    ['停止！', 'p2p'],
    ['别做了。', 'p2p'],
    ['取消', 'group'],
    ['  Stop!  ', 'p2p'],
    ['ABORT', 'p2p'],
    ['@_user_1 停', 'group'],
    ['<at user_id="ou_1">Neo</at> 停下', 'group'],
  ];

  it.each(naturalStops)('accepts natural stop %j', (text, chatType) => {
    expect(parseChannelCommand(text, { chatType })).toEqual({ command: 'stop', natural: true });
  });

  const rejected = ['/stopwatch', 'hello /stop', '/statuses', '', '   ', 'plain text', '/stopping', '@name hello',
    '帮我查下停车场', '停一下再说', '先别停', '取消订单怎么操作', 'stop the music', 'please stop', '停停停'];

  it.each(rejected)('rejects %j', (text) => {
    expect(parseChannelCommand(text, { chatType: 'group' })).toBeNull();
  });
});

describe('channel slash commands', () => {
  let bindingStore: ReturnType<typeof createBindingStore>;
  let bridge: ChannelAgentBridge;
  let harness: Harness;

  beforeEach(() => {
    vi.useFakeTimers();
    sessionManager.sessions.clear();
    sessionManager.createSession.mockClear();
    sessionManager.getSession.mockClear();
    sessionManager.getMessages.mockClear();
    sent.length = 0;
    accounts.clear();
    accounts.set('feishu-1', { id: 'feishu-1', name: 'Feishu', type: 'feishu' });
    accounts.set('telegram-1', { id: 'telegram-1', name: 'Telegram', type: 'telegram' });
    settings.language = 'zh';
    orchestrator.state.processing = false;
    orchestrator.state.hold = false;
    orchestrator.state.release = () => {};
    orchestrator.state.transcript = [];
    orchestrator.isProcessing.mockClear();
    orchestrator.canStop.mockReset();
    orchestrator.cancel.mockReset();
    orchestrator.cancel.mockImplementation(async () => {
      orchestrator.state.processing = false;
      orchestrator.state.release();
    });
    orchestrator.sendMessage.mockClear();
    orchestrator.getMessages.mockClear();
    taskManager.orchestrators.clear();
    taskManager.getOrchestrator.mockClear();
    taskManager.reconcileSessionContextIfIdle.mockClear();
    taskManager.getOrCreateCurrentOrchestrator.mockClear();
    runRegistry.findRecoveredWaitingRun.mockReset();
    runRegistry.findRecoveredWaitingRun.mockReturnValue(undefined);
    runRegistry.hasSession.mockReset();
    runRegistry.hasSession.mockReturnValue(false);
    runRegistry.getBySessionId.mockReset();
    runRegistry.getBySessionId.mockReturnValue(undefined);
    runRegistry.getDurableEnvelope.mockReset();
    runRegistry.getDurableEnvelope.mockReturnValue(undefined);
    healthBySession.clear();
    clearStoppedChannelRuns();
    bindingStore = createBindingStore();
    bridge = new ChannelAgentBridge({ configService, bindingStore } as never);
    harness = bridge as unknown as Harness;
  });

  afterEach(async () => {
    orchestrator.state.hold = false;
    orchestrator.state.release();
    await vi.runOnlyPendingTimersAsync();
    vi.useRealTimers();
  });

  async function deliver(accountId: string, inbound: ChannelMessage): Promise<void> {
    await harness.handleChannelMessage(accountId, inbound);
  }

  async function flushIngress(): Promise<void> {
    await vi.advanceTimersByTimeAsync(1_500);
  }

  function texts(): string[] {
    return sent.map((entry) => entry.text);
  }

  async function startHeldRun(accountId: string, chatId: string): Promise<void> {
    orchestrator.state.hold = true;
    await deliver(accountId, message({ id: `hold-${accountId}`, content: 'do the work', context: { chatId, chatType: 'p2p' } }));
    await flushIngress();
    expect(orchestrator.sendMessage).toHaveBeenCalledTimes(1);
    expect(orchestrator.isProcessing()).toBe(true);
    expect(harness.getPipelineStats().activeSession).toBe(1);
  }

  it.each([
    ['feishu-1', '/stop now'],
    ['telegram-1', '/stop@mybot'],
  ])('%s /stop aborts a locked native run within 3s without reaching the model', async (accountId, content) => {
    await startHeldRun(accountId, `chat-${accountId}`);
    const callsBeforeStop = orchestrator.sendMessage.mock.calls.length;
    const started = Date.now();
    await deliver(accountId, message({
      id: `stop-${accountId}`,
      content,
      context: { chatId: `chat-${accountId}`, chatType: 'p2p' },
    }));
    expect(Date.now() - started).toBeLessThanOrEqual(3_000);
    expect(orchestrator.cancel).toHaveBeenCalledTimes(1);
    expect(orchestrator.cancel).toHaveBeenCalledWith('user');
    expect(orchestrator.sendMessage.mock.calls.length).toBe(callsBeforeStop);
    expect(texts().some((text) => text.includes('/stop'))).toBe(false);
    expect(texts().at(-1)).toContain('已停止');
    expect(texts().some((text) => text.includes('处理完成，但没有生成响应'))).toBe(false);
    expect(harness.getPipelineStats().debouncing).toBe(0);
    expect(orchestrator.state.transcript.some((entry) => entry.content.includes('/stop'))).toBe(false);
    for (const session of sessionManager.sessions.values()) {
      expect(session.messages.some((entry) => entry.content.includes('/stop'))).toBe(false);
    }
  });

  it('sends winding down at 3s and exactly one stopped receipt after cancel resolves', async () => {
    await startHeldRun('telegram-1', 'chat-wind');
    let finishCancel = () => {};
    orchestrator.cancel.mockImplementation(() => new Promise<void>((resolve) => {
      finishCancel = resolve;
    }));
    const stop = message({
      id: 'stop-wind',
      content: '停',
      context: { chatId: 'chat-wind', chatType: 'p2p' },
    });
    const pending = deliver('telegram-1', stop);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(texts().some((text) => text.includes('仍在收尾'))).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(texts().slice(1)).toEqual(['已请求停止，仍在收尾']);
    await vi.advanceTimersByTimeAsync(1_000);
    finishCancel();
    await vi.advanceTimersByTimeAsync(0);
    await deliver('telegram-1', stop);
    expect(orchestrator.cancel).toHaveBeenCalledWith('user');
    expect(texts().slice(1)).toEqual(['已请求停止，仍在收尾', '已停止']);
  });

  it('sends no follow-up if cancel rejects after winding down', async () => {
    await startHeldRun('telegram-1', 'chat-1');
    orchestrator.cancel.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      throw new Error('test cancellation failure');
    });
    const pending = deliver('telegram-1', message({ id: 'stop-rejected', content: '停' }));
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
    expect(texts().slice(1)).toEqual(['已请求停止，仍在收尾']);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(texts().slice(1)).toEqual(['已请求停止，仍在收尾']);
  });

  it('stops a running WebSearch through the bridge within 3s and sends only the stopped receipt', async () => {
    const controller = new AbortController();
    const sourceSearch = vi.fn(() => new Promise<{ source: string; success: false }>((resolve) => {
      controller.signal.addEventListener('abort', () => {
        setTimeout(() => resolve({ source: 'exa', success: false }), 4_000);
      }, { once: true });
    }));
    vi.mocked(getAvailableSources).mockReturnValue([
      { name: 'exa', priority: 1, isAvailable: () => true, search: sourceSearch },
    ]);
    const handler = await webSearchModule.createHandler();
    let turn: Promise<void> | undefined;
    orchestrator.sendMessage.mockImplementationOnce(() => {
      orchestrator.state.processing = true;
      turn = handler.execute({ query: 'weekly AI news' }, {
        sessionId: 'session-1',
        workingDir: process.cwd(),
        abortSignal: controller.signal,
        logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
        emit: vi.fn(),
      }, async () => ({ allow: true })).then(() => {
        orchestrator.state.transcript.push({ role: 'assistant', content: 'half answer\n\n[cancelled]' });
        orchestrator.state.processing = false;
      });
      return turn;
    });
    orchestrator.cancel.mockImplementation(async () => {
      controller.abort();
      await turn;
    });
    await startHeldRun('telegram-1', 'chat-1');
    expect(sourceSearch).toHaveBeenCalledTimes(1);
    const started = Date.now();
    let receivedAt: number | undefined;
    const pending = deliver('telegram-1', message({ id: 'stop-search', content: '停' }))
      .then(() => { receivedAt = Date.now() - started; });
    await vi.advanceTimersByTimeAsync(3_000);
    await pending;
    console.info('Mid-search receipt:', JSON.stringify({ elapsedMs: receivedAt, texts: texts().slice(1) }));
    expect(receivedAt).toBeLessThan(3_000);
    // Flush past provider settlement to check for late sends.
    await vi.advanceTimersByTimeAsync(4_000);
    expect(harness.getPipelineStats().activeSession).toBe(0);
    console.info('Mid-search outbound:', JSON.stringify(texts()));
    expect(texts()).toEqual(['收到，开始处理：do the work', '已停止']);

    orchestrator.state.hold = false;
    await deliver('telegram-1', message({ id: 'next-task', content: 'follow-up task' }));
    await flushIngress();
    expect(texts().at(-1)).toBe('ok');
  });

  it('sends no follow-up for a marker-only assistant row after a stop before any tool', async () => {
    await startHeldRun('telegram-1', 'chat-1');
    orchestrator.cancel.mockImplementation(async () => {
      setTimeout(() => {
        orchestrator.state.transcript.push({ role: 'assistant', content: '[cancelled]' });
        orchestrator.state.release();
      }, 1);
    });
    await deliver('telegram-1', message({ id: 'stop-before-tool', content: '停' }));
    expect(texts().at(-1)).toBe('已停止');
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.getPipelineStats().activeSession).toBe(0);
    console.info('Before-tool outbound:', JSON.stringify(texts()));
    expect(texts()).toEqual(['收到，开始处理：do the work', '已停止']);
  });

  it.each(['停', '/stop'])('preserves the completed reply when %j arrives during finalization', async (content) => {
    await startHeldRun('telegram-1', 'chat-1');
    orchestrator.state.transcript.push({ role: 'assistant', content: 'Completed answer' });
    // The loop has settled, but sendMessage and the pipeline are still finalizing.
    const control = new ControlState();
    control.markSettled();
    orchestrator.canStop.mockImplementationOnce(() => AgentLoop.prototype.canStop.call({ ctx: { control } }));
    orchestrator.cancel.mockResolvedValueOnce(undefined);
    await deliver('telegram-1', message({ id: 'stop-during-finalization', content }));
    orchestrator.state.release();
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.getPipelineStats().activeSession).toBe(0);
    console.info('Finalizing outbound:', JSON.stringify(texts()));
    expect(texts()).toEqual(['收到，开始处理：do the work', '没有运行中的任务', 'Completed answer']);
    expect(orchestrator.cancel).not.toHaveBeenCalled();
    expect(orchestrator.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('suppresses a partial reply when the channel stop arrives after cancellation by another surface', async () => {
    await startHeldRun('telegram-1', 'chat-1');
    orchestrator.state.transcript.push({ role: 'assistant', content: 'half answer\n\n[cancelled]' });
    const control = new ControlState();
    control.markCancelled('user');
    control.markSettled();
    orchestrator.canStop.mockImplementationOnce(() => AgentLoop.prototype.canStop.call({ ctx: { control } }));
    orchestrator.cancel.mockResolvedValueOnce(undefined);
    await deliver('telegram-1', message({ id: 'stop-after-external-cancel', content: '停' }));
    orchestrator.state.release();
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.getPipelineStats().activeSession).toBe(0);
    console.info('Already-cancelled outbound:', JSON.stringify(texts()));
    expect(texts()).toEqual(['收到，开始处理：do the work', '已停止']);
  });

  it.each([
    ['Final answer\n\n[未完成 — 切换会话中断]', ['Final answer']],
    ['[cancelled]  ', []],
  ])('strips markers from an unstopped reply %j and skips it if empty', async (content, replies) => {
    orchestrator.sendMessage.mockImplementationOnce(async () => {
      orchestrator.state.transcript.push({ role: 'assistant', content });
    });
    await deliver('telegram-1', message({ id: 'normal-reply', content: 'work' }));
    await flushIngress();
    expect(texts().slice(1)).toEqual(replies);
  });

  it('replies that nothing is running', async () => {
    await deliver('feishu-1', message({ id: 'stop-idle', content: '/stop' }));
    expect(texts()).toEqual(['没有运行中的任务']);
    expect(orchestrator.cancel).not.toHaveBeenCalled();
    expect(orchestrator.sendMessage).not.toHaveBeenCalled();
  });

  it('cannot stop a recovered waiting run and points at the desktop app', async () => {
    await deliver('feishu-1', message({ id: 'seed-parked', content: 'earlier' }));
    await flushIngress();
    orchestrator.state.processing = false;
    taskManager.orchestrators.clear();
    runRegistry.findRecoveredWaitingRun.mockReturnValue({ runId: 'parked-run', sessionId: 'session-1' });
    await deliver('feishu-1', message({ id: 'stop-parked', content: '/stop' }));
    const receipt = texts().at(-1) ?? '';
    expect(receipt).toContain('此运行无法从 IM 中止');
    expect(receipt).toContain('桌面');
    expect(orchestrator.cancel).not.toHaveBeenCalled();
    expect(orchestrator.sendMessage.mock.calls.map((call) => call[0])).not.toContain('/stop');
  });

  it('cannot stop an external-engine run that has no local orchestrator', async () => {
    await deliver('telegram-1', message({ id: 'seed-ext', content: 'earlier', context: { chatId: 'tg-chat', chatType: 'p2p' } }));
    await flushIngress();
    taskManager.orchestrators.clear();
    runRegistry.hasSession.mockReturnValue(true);
    runRegistry.getBySessionId.mockReturnValue({ context: { runId: 'ext-run' } });
    runRegistry.getDurableEnvelope.mockReturnValue({ engine: { kind: 'external_cli' } });
    await deliver('telegram-1', message({
      id: 'stop-ext',
      content: '/STOP',
      context: { chatId: 'tg-chat', chatType: 'p2p' },
    }));
    const receipt = texts().at(-1) ?? '';
    expect(receipt).toContain('此运行无法从 IM 中止');
    expect(receipt).toContain('Neo');
    expect(orchestrator.cancel).not.toHaveBeenCalled();
  });

  it('replies 无权 to guest /stop /new /status and leaves the paired session untouched', async () => {
    await deliver('feishu-1', message({ id: 'seed-guest', content: 'hello' }));
    await flushIngress();
    const sessionId = bindingStore.bindings.values().next().value;
    expect(sessionId).toBe('session-1');
    const orchestratorCalls = taskManager.getOrchestrator.mock.calls.length;
    const sendCalls = orchestrator.sendMessage.mock.calls.length;
    for (const [id, content] of [['g-stop', '/stop'], ['g-new', '/new'], ['g-status', '/status']] as const) {
      await deliver('feishu-1', message({ id, content, ingressAuth: 'guest' }));
    }
    expect(texts().slice(-3)).toEqual(['无权', '无权', '无权']);
    expect(taskManager.getOrchestrator.mock.calls.length).toBe(orchestratorCalls);
    expect(orchestrator.cancel).not.toHaveBeenCalled();
    expect(orchestrator.sendMessage.mock.calls.length).toBe(sendCalls);
    expect(bindingStore.bindings.values().next().value).toBe(sessionId);
    await deliver('feishu-1', message({ id: 'after-guest', content: 'still here' }));
    await flushIngress();
    expect(sessionManager.createSession).toHaveBeenCalledTimes(1);
  });

  it('runs an already-mentioned group command on the same path', async () => {
    orchestrator.state.hold = true;
    await deliver('feishu-1', message({
      id: 'group-work',
      content: 'work',
      context: { chatId: 'group-1', chatType: 'group' },
    }));
    await flushIngress();
    await deliver('feishu-1', message({
      id: 'group-stop',
      content: '@_user_1 /stop',
      context: { chatId: 'group-1', chatType: 'group' },
    }));
    expect(orchestrator.cancel).toHaveBeenCalledWith('user');
    expect(texts().at(-1)).toBe('[Sender] 已停止');
    expect(orchestrator.sendMessage.mock.calls.map((call) => call[0])).toEqual(['work']);
  });

  it('opens a new session with /new and keeps the old session', async () => {
    await deliver('feishu-1', message({ id: 'old-1', content: 'remember this' }));
    await flushIngress();
    const oldId = [...sessionManager.sessions.keys()][0];
    await deliver('feishu-1', message({ id: 'new-1', content: '/new' }));
    expect(texts().at(-1)).toContain('已开始新的对话');
    expect(texts().at(-1)).toContain('之前的记录还在');
    expect(bindingStore.bindings.size).toBe(0);
    await deliver('feishu-1', message({ id: 'new-2', content: 'fresh' }));
    await flushIngress();
    const ids = [...sessionManager.sessions.keys()];
    expect(ids).toEqual([oldId, 'session-2']);
    expect(sessionManager.sessions.get(oldId)?.messages.some((entry) => entry.content === 'remember this')).toBe(true);
    expect(orchestrator.state.transcript.some((entry) => entry.content.includes('/new'))).toBe(false);
    expect(sessionManager.createSession).toHaveBeenCalledTimes(2);
  });

  it('refuses /new while a run is active', async () => {
    await startHeldRun('feishu-1', 'chat-busy');
    await deliver('feishu-1', message({
      id: 'new-busy',
      content: '/new extra',
      context: { chatId: 'chat-busy', chatType: 'p2p' },
    }));
    expect(texts().at(-1)).toBe('有任务在运行，请先发「停」');
    expect(bindingStore.bindings.size).toBe(1);
    expect(sessionManager.createSession).toHaveBeenCalledTimes(1);
    expect(orchestrator.sendMessage.mock.calls.map((call) => call[0])).toEqual(['do the work']);
  });

  it('reports context usage and empty health without calling the model', async () => {
    await deliver('feishu-1', message({ id: 'status-seed', content: 'hi' }));
    await flushIngress();
    healthBySession.set('session-1', {
      currentTokens: 1200,
      maxTokens: 8000,
      usagePercent: 15,
      tokenSource: 'estimated',
    });
    const sends = orchestrator.sendMessage.mock.calls.length;
    await deliver('feishu-1', message({ id: 'status-1', content: '/status' }));
    expect(texts().at(-1)).toBe('空闲 · 上下文已用 15%');
    expect(orchestrator.sendMessage.mock.calls.length).toBe(sends);

    orchestrator.state.processing = true;
    await deliver('feishu-1', message({ id: 'status-running-usage', content: '/status' }));
    expect(texts().at(-1)).toBe('正在运行 · 上下文已用 15%');
    expect(orchestrator.sendMessage.mock.calls.length).toBe(sends);
    orchestrator.state.processing = false;

    healthBySession.delete('session-1');
    await deliver('feishu-1', message({ id: 'status-empty', content: '/status' }));
    expect(texts().at(-1)).toBe('空闲 · 还没有上下文数据');

    orchestrator.state.processing = true;
    await deliver('feishu-1', message({ id: 'status-run', content: '/status' }));
    expect(texts().at(-1)).toBe('正在运行 · 还没有上下文数据');

    orchestrator.state.processing = false;
    runRegistry.findRecoveredWaitingRun.mockReturnValue({ runId: 'parked', sessionId: 'session-1' });
    await deliver('feishu-1', message({ id: 'status-paused', content: '/status' }));
    expect(texts().at(-1)).toBe('已暂停，可继续 · 还没有上下文数据');
    expect(texts().join('\n')).not.toMatch(/idle|running|1200/);
    expect(orchestrator.sendMessage.mock.calls.map((call) => call[0])).not.toContain('/status');
  });

  it('uses the English receipt when the UI language is English', async () => {
    settings.language = 'en';
    await deliver('telegram-1', message({ id: 'en-idle', content: '/status', context: { chatId: 'en', chatType: 'p2p' } }));
    expect(texts().at(-1)).toBe('Idle · no context data yet');
    await startHeldRun('telegram-1', 'en');
    await deliver('telegram-1', message({ id: 'en-stop', content: '/stop', context: { chatId: 'en', chatType: 'p2p' } }));
    expect(texts().at(-1)).toBe('stopped');
  });

  it('handles one command delivery once', async () => {
    await deliver('feishu-1', message({ id: 'dup-1', content: '/status' }));
    await deliver('feishu-1', message({ id: 'dup-1', content: '/status' }));
    expect(texts()).toEqual(['空闲 · 还没有上下文数据']);
  });

  it('stops a running task when the user just sends 停', async () => {
    await startHeldRun('feishu-1', 'chat-zh');
    await deliver('feishu-1', message({ id: 'zh-stop', content: '停！', context: { chatId: 'chat-zh', chatType: 'p2p' } }));
    expect(orchestrator.cancel).toHaveBeenCalledWith('user');
    expect(texts().at(-1)).toContain('已停止');
    expect(orchestrator.sendMessage.mock.calls.map((call) => call[0])).toEqual(['do the work']);
  });

  it('passes a natural stop phrase to the model when nothing is running', async () => {
    await deliver('feishu-1', message({ id: 'idle-cancel', content: '取消' }));
    await flushIngress();
    expect(orchestrator.sendMessage.mock.calls.map((call) => call[0])).toEqual(['取消']);
    expect(texts().some((text) => text.includes('没有运行中的任务'))).toBe(false);
  });

  it('keeps arrival order when the busy hint is slow to send', async () => {
    await startHeldRun('feishu-1', 'chat-order');
    const enqueue = vi.spyOn((harness as unknown as { pipeline: { enqueue: (m: { content: string }) => void } }).pipeline, 'enqueue');
    let releaseHint = () => {};
    sendGate.wait = new Promise<void>((resolve) => { releaseHint = resolve; });
    const x = deliver('feishu-1', message({ id: 'order-x', content: 'X', context: { chatId: 'chat-order', chatType: 'p2p' } }));
    const y = deliver('feishu-1', message({ id: 'order-y', content: 'Y', context: { chatId: 'chat-order', chatType: 'p2p' } }));
    await Promise.all([x, y]);
    expect(enqueue.mock.calls.map(([m]) => m.content)).toEqual(['X', 'Y']);
    sendGate.wait = null;
    releaseHint();
  });

  it('tells the sender once per turn that the previous message is still running', async () => {
    await startHeldRun('feishu-1', 'chat-hint');
    const busy = (id: string) => deliver('feishu-1', message({ id, content: '再加一句', context: { chatId: 'chat-hint', chatType: 'p2p' } }));
    await busy('busy-1');
    await busy('busy-2');
    expect(texts().filter((text) => text.includes('正在处理上一条，发「停」可以中止'))).toHaveLength(1);
    expect(orchestrator.cancel).not.toHaveBeenCalled();
  });

  it('does not show the busy hint to a guest', async () => {
    await startHeldRun('feishu-1', 'chat-guest');
    await deliver('feishu-1', message({ id: 'guest-busy', content: '再加一句', ingressAuth: 'guest', context: { chatId: 'chat-guest', chatType: 'p2p' } }));
    expect(texts().some((text) => text.includes('正在处理上一条'))).toBe(false);
  });

  it('sends a non-command such as /stopwatch to the model', async () => {
    await deliver('feishu-1', message({ id: 'watch', content: '/stopwatch' }));
    await flushIngress();
    expect(orchestrator.sendMessage).toHaveBeenCalledTimes(1);
    expect(orchestrator.sendMessage.mock.calls[0]?.[0]).toBe('/stopwatch');
    expect(orchestrator.cancel).not.toHaveBeenCalled();
  });
});
