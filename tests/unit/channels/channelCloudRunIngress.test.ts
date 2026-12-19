// ============================================================================
// ADR-087 S4B：服务模式下通道入站经云端账本（真 sqlite 账本 + 生产装配）。
// - ① 同一 delivery 重放：不添行、轮次只跑一次（跨 bridge 实例，模拟重启后
//   内存去重失效，只有账本幂等键在挡）。
// - ② 2 槽占满 → 第三条排队：提示恰一条；槽释放后提升轮从 request_json
//   还原、经 executeChannelRun 真跑、回复送达、行收 succeeded（不落 failed）。
// - ③ guest 消息与桌面态（无端口）不进账本，本地路径不变。
// - ④ 账号未就绪：恰一条白话回复，本地什么都不跑，账本无行。
// - r1-A 语音消息：转写块必须拼进云端轮次的 prompt（与桌面路径同形）。
// - r1-B/r1-C 恢复路径重新准入同一行，占用同一配额，执行结果回写账本。
// - 重启打断的通道轮：通道重连后由账本按 run ID 认领并补跑（与平台重推同一次认领，先认领者执行，
//   另一条看到行已被认领即退让）；补跑占配额、不等登录复核；提升轮认领消息，重推不再触发忙碌提示。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManager,
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => taskManager,
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => channelManager,
}));

// 语音转写只桩结果（真实链路在 audioTranscriptionService 自己的测试里）；
// 该模块的运行时导出只有 transcribeAudioFile 且仅桥消费，定向 mock 安全。
const transcribeAudioFileMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/services/media/audioTranscriptionService', () => ({
  transcribeAudioFile: transcribeAudioFileMock,
}));

// guest 路径会真调 getAllToolDefinitions（真实工具面太重，照 eventFilter 测试 mock）。
vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getAllToolDefinitions: () => [
    { name: 'Read', permissionLevel: 'read', source: 'builtin' },
    { name: 'Bash', permissionLevel: 'execute', source: 'builtin' },
  ],
}));

import type { ChannelMessage } from '../../../src/shared/contract/channel';
import { ChannelAgentBridge, getChannelAgentBridge, initChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import { channelCommandText } from '../../../src/host/channels/channelCommandI18n';
import { buildChannelAckText } from '../../../src/host/channels/channelReplyBrevity';
import { readChannelOverflowTurn } from '../../../src/host/channels/channelOverflowTurn';
import { getChannelCloudRunPort, setChannelCloudRunPort } from '../../../src/host/channels/channelCloudRunPort';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { observeCloudRequest, trackCloudRequest } from '../../../src/host/services/cloudRun/cloudObservation';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { createCloudRunLedger, type CloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { CloudRunRouteRuntime } from '../../../src/web/routes/cloudRunRoutes';
import { channelCloudRuntimeDeps, wireChannelCloudRun } from '../../../src/web/routes/cloudChannelRun';
import { applySchema } from '../../../src/host/services/core/database/schema';
import type { IngressMessage } from '../../../src/host/channels/ingressPipeline';

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
};

const sessionManager = vi.hoisted(() => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  getMessages: vi.fn(async () => []),
}));

function makeOrchestrator() {
  const messages: Array<{ role: string; content: string }> = [];
  return {
    getMessages: () => [...messages],
    sendMessage: vi.fn(async (content: string) => {
      messages.push({ role: 'assistant', content: `reply:${content}` });
    }),
    isProcessing: () => false,
    setWorkingDirectory: vi.fn(),
  };
}

const taskManager = vi.hoisted(() => {
  const orchestrators = new Map<string, ReturnType<typeof makeOrchestrator>>();
  return {
    getOrchestrator: (sessionId?: string) => (sessionId ? orchestrators.get(sessionId) : undefined),
    setSessionContext: vi.fn(),
    reconcileSessionContextIfIdle: vi.fn(() => true),
    getOrCreateCurrentOrchestrator: (sessionId?: string) => {
      const key = sessionId ?? 'default';
      if (!orchestrators.has(key)) orchestrators.set(key, makeOrchestrator());
      return orchestrators.get(key)!;
    },
    orchestrators,
  };
});

const sendText = vi.hoisted(() =>
  vi.fn<(content: string) => Promise<{ success: boolean }>>().mockResolvedValue({ success: true }),
);

const channelEvents = new EventEmitter();
const channelManager = {
  getAccount: () => ({ id: 'account-1', name: 'Feishu', type: 'feishu' }),
  getActiveChannel: vi.fn<(accountId: string) => { status: 'connected' } | undefined>(),
  getResponseCallback: vi.fn<(accountId: string, message: ChannelMessage) => { sendText: typeof sendText } | null>(),
  sendErrorResponse: vi.fn(async () => ({ success: true })),
  on: channelEvents.on.bind(channelEvents),
  loadAccounts: vi.fn(async () => {}),
  getAccounts: () => [{ type: 'telegram' }],
  setMessageHandler: vi.fn<(handler: (accountId: string, message: ChannelMessage) => Promise<void>) => void>(),
  connectAllEnabled: vi.fn(async () => {}),
  disconnectAll: vi.fn(async () => {}),
};

interface BindingKey {
  accountId: string;
  chatId: string;
  threadId: string;
  ingressAuth: string;
}

function createBindingStore() {
  const bindings = new Map<string, string>();
  const key = (k: BindingKey) => JSON.stringify([k.accountId, k.chatId, k.threadId, k.ingressAuth]);
  return {
    get: (k: BindingKey) => bindings.get(key(k)),
    set: (k: BindingKey, sessionId: string) => bindings.set(key(k), sessionId),
    delete: (k: BindingKey) => { bindings.delete(key(k)); },
  };
}

const configService = {
  getSettings: () => ({ model: {}, ui: { language: 'zh-CN' } }),
};

function createMessage(chatId: string, messageId: string, extra?: Partial<ChannelMessage>): ChannelMessage {
  return {
    id: messageId,
    channelId: 'feishu-1',
    sender: { id: 'sender-1', name: 'Sender' },
    context: { chatId, chatType: 'p2p' },
    content: `hello from ${chatId}`,
    timestamp: 1,
    ingressAuth: 'paired',
    ...extra,
  };
}

/** 复刻 handleChannelMessage 的暂存动作后直接驱动 pipeline 回调（跳过 debounce 计时器）。 */
async function ingress(bridge: ChannelAgentBridge, accountId: string, message: ChannelMessage): Promise<void> {
  const sessionKey = JSON.stringify([
    accountId,
    message.context.chatId,
    message.context.threadId ?? '',
    message.ingressAuth ?? 'paired',
  ]);
  const ingressKey = `${sessionKey}:${message.id}`;
  (bridge as unknown as {
    pendingChannelMessages: Map<string, { accountId: string; message: ChannelMessage }>;
  }).pendingChannelMessages.set(ingressKey, { accountId, message });
  await (bridge as unknown as { processIngressMessage(msg: IngressMessage): Promise<void> }).processIngressMessage({
    sessionKey,
    content: message.content,
    timestamp: message.timestamp,
    metadata: { accountId, messageId: message.id, ingressKey },
    parts: [{
      messageId: message.id,
      content: message.content,
      timestamp: message.timestamp,
      metadata: { accountId, ingressKey },
    }],
  });
}

function allTurns(): unknown[][] {
  return [...taskManager.orchestrators.values()].flatMap((orchestrator) => orchestrator.sendMessage.mock.calls);
}

function cloudRunRows(db: BetterSqlite3.Database): Array<Record<string, unknown>> {
  return db
    .prepare('SELECT run_id, "trigger", state, channel_delivery_id FROM cloud_runs ORDER BY created_at, rowid')
    .all() as Array<Record<string, unknown>>;
}

describe('channel ingress through the cloud run ledger (service mode)', () => {
  let db: BetterSqlite3.Database;
  let ledger: CloudRunLedger;
  let accountId: string | null;
  let runtime: CloudRunRouteRuntime;
  const initializedBridges: ChannelAgentBridge[] = [];
  // 提升轮经 executeChannelRun 找单例桥；各测试的入站桥与单例桥共享同一份绑定。
  const sharedBindingStore = createBindingStore();

  beforeEach(() => {
    db = new Database(':memory:');
    applySchema(db, logger as unknown as Parameters<typeof applySchema>[1]);
    accountId = 'acct_a';
    ledger = createCloudRunLedger({ db, accountResolver: () => accountId });
    const runRegistry = new RunRegistry();
    // 生产同构装配：先注册端口（直连账本，与 agent.ts 同形），再把 executeChannelRun 交给 runtime。
    const wired = wireChannelCloudRun({ getLedger: () => ledger, logger: logger as never });
    runtime = new CloudRunRouteRuntime({
      getLedger: () => ledger,
      runRegistry,
      execute: async () => {},
      ...channelCloudRuntimeDeps(wired),
      logger: logger as never,
    });
    // 挂 transition listener（生产由启动 sweep 首调 runtime.ledger() 挂上）。
    runtime.ledger();
    initChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    channelManager.getActiveChannel.mockReset().mockReturnValue({ status: 'connected' });
    channelManager.getResponseCallback.mockReset().mockReturnValue({ sendText });
    channelManager.setMessageHandler.mockClear();
    sendText.mockReset().mockResolvedValue({ success: true });
    channelManager.sendErrorResponse.mockClear();
    taskManager.setSessionContext.mockClear();
    taskManager.orchestrators.clear();
    sessionManager.createSession.mockReset();
    sessionManager.createSession.mockImplementation(async () => ({ id: `session-${sessionManager.createSession.mock.calls.length}` }));
    sessionManager.getSession.mockReset();
    sessionManager.getMessages.mockClear();
    sessionManager.getSession.mockImplementation(async (sessionId: string) => ({ id: sessionId, messages: [] }));
    transcribeAudioFileMock.mockReset();
  });

  afterEach(async () => {
    for (const bridge of initializedBridges.splice(0)) await bridge.shutdown();
    vi.useRealTimers();
    channelEvents.removeAllListeners();
    setChannelCloudRunPort(null);
    db.close();
  });

  function seedQueuedDelivery(message: ChannelMessage) {
    for (const sessionId of ['busy-one', 'busy-two']) {
      ledger.admit({ sessionId, trigger: 'manual', requestJson: JSON.stringify({ prompt: 'other work' }) });
    }
    sharedBindingStore.set({
      accountId: 'account-1', chatId: message.context.chatId, threadId: '', ingressAuth: 'paired',
    }, 'existing-channel-session');
    const record = ledger.admit({
      sessionId: 'existing-channel-session',
      trigger: 'channel',
      channelDeliveryId: `account-1:${message.id}`,
      requestJson: JSON.stringify({ accountId: 'account-1', message, partIds: [message.id] }),
    }).record;
    expect(record.state).toBe('queued');
    expect(record.accountId).toBe('acct_a');
    return record;
  }

  function transitionsFor(runId: string) {
    return ledger.listTransitions().filter((transition) => transition.runId === runId).map((transition) => transition.toState);
  }

  function reconnect() {
    channelManager.getActiveChannel.mockReturnValue({ status: 'connected' });
    channelEvents.emit('account_status_change', 'account-1', 'connected');
  }

  async function throughRealIngress(message: ChannelMessage) {
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    initializedBridges.push(bridge);
    await bridge.initialize();
    const handleMessage = channelManager.setMessageHandler.mock.lastCall![0];
    await handleMessage('account-1', message);
    await vi.runOnlyPendingTimersAsync();
  }

  it.each(['inline', 'promoted', 'reclaimed'])('channel budget: combines live and completed %s usage with web spend', async route => {
    const database = vi.spyOn(getDatabase(), 'getDb').mockReturnValue(db);
    const finish = holdSubstantiveReply();
    const message = createMessage(route, 'meter-' + route);
    const sessionId = 'meter-channel';
    sharedBindingStore.set({
      accountId: 'account-1', chatId: route, threadId: '', ingressAuth: 'paired',
    }, sessionId);
    ledger.saveBudget('acct_a', 1);
    const web = (id: string) => runtime.admit({ sessionId: id, prompt: 'work', protocolVersion: 'environment-selection/1' });
    const post = (id: string | undefined, outputTokens: number) => observeCloudRequest(id,
      { provider: 'openai', model: 'gpt-4o' }, undefined, Promise.resolve({ usage: { inputTokens: 0, outputTokens } }),
      trackCloudRequest([], undefined));
    let pending: Promise<void> | undefined;
    let bindingAtStart: unknown;
    const agent = taskManager.getOrCreateCurrentOrchestrator(sessionId);
    const reply = agent.sendMessage.getMockImplementation()!;
    agent.sendMessage.mockImplementationOnce(async content => {
      bindingAtStart = db.prepare("SELECT execution_run_id FROM cloud_runs WHERE \"trigger\"='channel'").pluck().get();
      await reply(content);
    });
    try {
      if (route === 'reclaimed') {
        seedRunningTurn(message, sessionId);
        await sweepWithChannelDown();
      }
      const first = await web('meter-web');
      runtime.bindExecutionRunId(first.record.runId, 'web-execution');
      await post('web-execution', 55000);
      if (route === 'reclaimed') reconnect();
      else {
        const busy = route === 'promoted' ? occupySlot('other') : null;
        pending = startRecoveryIngress(message);
        if (busy) {
          await vi.waitFor(() => expect(ledger.listQueuedAccountIds()).toContain('acct_a'));
          ledger.transition(busy, 'succeeded');
        }
      }
      await vi.waitFor(() => expect(sendText).toHaveBeenCalledWith('reply:' + message.content));
      const channel = ledger.listInFlightRuns().find(row => row.trigger === 'channel')!;
      const queued = (await web('meter-wait')).record;
      expect(queued.state).toBe('queued');
      const options = allTurns()[0][2] as { runId?: string };
      await post(options.runId, 60000);
      ledger.transition(first.record.runId, 'succeeded');
      await expect(web('fresh-live')).rejects.toThrow('CLOUD_BUDGET_REACHED');
      expect(bindingAtStart).toEqual(expect.any(String));
      expect(options.runId).toBe(bindingAtStart);
      expect(channel.executionRunId).toBe(options.runId);
      expect(ledger.promoteNext('acct_a')).toBeNull();
      finish();
      await vi.waitFor(() => expect(ledger.getRun(channel.runId)?.state).toBe('succeeded'));
      await expect(web('fresh-completed')).rejects.toThrow('CLOUD_BUDGET_REACHED');
      expect(ledger.getRun(queued.runId)?.state).toBe('queued');
      expect(transitionsFor(queued.runId)).toEqual([]);
      expect(db.prepare('SELECT cost_usd FROM cloud_usage ORDER BY rowid').pluck().all()).toEqual([0.55, 0.6]);
    } finally {
      finish();
      await pending;
      database.mockRestore();
    }
  });

  describe.each(['zh-CN', 'en-US'] as const)('channel refusal %s', locale => {
    beforeEach(() => {
      const settings = vi.spyOn(configService, 'getSettings').mockReturnValue({
        model: {}, ui: { language: locale === 'en-US' ? 'en' : 'zh' },
      });
      return () => { settings.mockRestore(); };
    });

    it.each(['inline', 'promoted', 'reclaimed'])('localizes %s binding failure', async route => {
      db.exec(`CREATE TRIGGER refuse_binding BEFORE UPDATE OF execution_run_id ON cloud_runs
        BEGIN SELECT RAISE(IGNORE); END`);
      const message = createMessage('binding-' + route, 'binding-' + route);
      if (route === 'inline') await startRecoveryIngress(message);
      else {
        const runId = route === 'promoted' ? seedQueuedDelivery(message).runId : seedRunningTurn(message, 'binding');
        await sweepWithChannelDown();
        reconnect();
        await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('failed'));
      }
      expectReply();
    });

    describe.each(['inline', 'promotion', 'reconnect'])('%s', route => {
      it.each(['limit', 'unavailable'])('localizes %s', async fault => {
        const message = createMessage('deny-' + route, 'deny-' + route);
        const { resetAt } = ledger.saveBudget('acct_a', 1);
        if (route === 'reconnect') {
          seedRunningTurn(message, 'reconnect');
          await sweepWithChannelDown();
        }
        const busy = route === 'promotion' ? seedQueuedDelivery(message) : null;
        const id = ledger.listInFlightRuns()[0]?.runId ?? occupySlot('paid');
        ledger.bindExecutionRunId(id, 'paid-turn');
        ledger.recordUsage('paid-turn', {
          provider: 'openai', model: 'gpt-4o', inputTokens: 0, outputTokens: 100000, timestamp: Date.now(),
        });
        if (fault === 'unavailable') db.exec('DELETE FROM cloud_usage');
        if (busy) {
          for (const row of ledger.listInFlightRuns()) ledger.transition(row.runId, 'succeeded');
          expect(ledger.getRun(busy.runId)?.state).toBe('queued');
        } else if (route === 'reconnect') reconnect();
        else await startRecoveryIngress(message);
        expectReply(fault === 'limit' ? resetAt : undefined);
      });
    });

    function expectReply(resetAt?: number) {
      const reset = resetAt && new Date(resetAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
      const expected = locale === 'en-US'
        ? reset ? `This account has reached its daily cloud limit of $1. It resets on ${reset}.`
          : 'Cloud spending is temporarily unavailable. New cloud tasks are paused. Try again later.'
        : reset ? `此账户已达到每日云端上限 1 美元，将于 ${reset} 重置。`
          : '暂时无法核对云端用量，已暂停启动新的云端任务。请稍后重试。';
      expect(allTurns()).toHaveLength(0);
      expect(channelManager.sendErrorResponse).not.toHaveBeenCalled();
      expect(sendText.mock.calls).toEqual([[expected]]);
      expect(sendText.mock.calls[0][0]).not.toMatch(/CLOUD_BUDGET_REACHED|CLOUD_USAGE_UNAVAILABLE/);
    }
  });

  it('channel budget: refuses inference when SQLite ignores the execution binding', async () => {
    db.exec(`CREATE TRIGGER refuse_binding BEFORE UPDATE OF execution_run_id ON cloud_runs
      BEGIN SELECT RAISE(IGNORE); END`);
    await startRecoveryIngress(createMessage('missing-binding', 'meter-missing'));
    expect(allTurns()).toHaveLength(0);
    expect(cloudRunRows(db)).toMatchObject([{ state: 'failed' }]);
    expect(db.prepare('SELECT COUNT(*) FROM cloud_usage').pluck().get()).toBe(0);
  });

  it('recovers once when the channel reconnects before the startup sweep', async () => {
    const message = createMessage('early', 'om_early');
    const { runId } = seedQueuedDelivery(message);
    reconnect();
    await runtime.runStartupSweep();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    expect(transitionsFor(runId)).toEqual(['running', 'succeeded']);
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content === 'reply:hello from early')).toHaveLength(1);
  });

  it('reconciles a readiness signal during subscription before claiming any queued rows', async () => {
    const message = createMessage('registering', 'om_registering');
    const { runId } = seedQueuedDelivery(message);
    channelManager.getActiveChannel.mockReturnValue(undefined);
    ledger.transition(ledger.listInFlightRuns()[0].runId, 'succeeded');
    const subscription = vi.spyOn(channelManager, 'on').mockImplementationOnce((event, listener) => {
      channelEvents.on(event, listener);
      reconnect();
      return channelEvents;
    });
    try {
      await runtime.runStartupSweep();
      await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
      expect(transitionsFor(runId)).toEqual(['running', 'succeeded']);
      expect(allTurns()).toHaveLength(1);
    } finally {
      subscription.mockRestore();
    }
  });

  it('recovers a late reconnect and returns the claim if the callback vanishes before the turn', async () => {
    const message = createMessage('late', 'om_late');
    const { runId, sessionId } = seedQueuedDelivery(message);
    const successor = ledger.admit({
      sessionId, trigger: 'manual', requestJson: JSON.stringify({ prompt: 'later in the same session' }),
    }).record;
    const other = ledger.admit({
      sessionId: 'other-session', trigger: 'manual', requestJson: JSON.stringify({ prompt: 'continue other work' }),
    }).record;
    channelManager.getActiveChannel.mockReturnValue(undefined);
    await runtime.runStartupSweep();
    expect(ledger.getRun(runId)?.state).toBe('queued');
    expect(transitionsFor(runId)).toEqual([]);
    expect(ledger.getRun(other.runId)?.state).toBe('running');
    expect(ledger.getRun(successor.runId)?.state).toBe('queued');
    expect(allTurns()).toHaveLength(0);

    // A connected status before registration cannot claim the row.
    channelEvents.emit('account_status_change', 'account-1', 'connected');
    expect(transitionsFor(runId)).toEqual([]);
    // A callback was available for the transactional claim, then vanished at execution.
    channelManager.getResponseCallback.mockReturnValueOnce({ sendText }).mockReturnValue(null);
    reconnect();
    await vi.waitFor(() => expect(transitionsFor(runId)).toEqual(['running', 'queued']));
    expect(ledger.getRun(runId)?.state).toBe('queued');
    expect(ledger.getRun(successor.runId)?.state).toBe('queued');
    expect(allTurns()).toHaveLength(0);
    expect(sendText).not.toHaveBeenCalled();

    channelManager.getResponseCallback.mockReturnValue({ sendText });
    channelEvents.emit('account_status_change', 'unrelated-channel', 'connected');
    expect(ledger.getRun(runId)?.state).toBe('queued');
    reconnect();
    reconnect();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    expect(transitionsFor(runId)).toEqual(['running', 'queued', 'running', 'succeeded']);
    expect(ledger.getRun(successor.runId)?.state).toBe('running');
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content === 'reply:hello from late')).toHaveLength(1);
  });

  it('deduplicates real ingress during recovery and again after the same row completes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const message = createMessage('replay', 'om_replay');
    const { runId } = seedQueuedDelivery(message);
    const admit = vi.spyOn(ledger, 'admit');
    channelManager.getActiveChannel.mockReturnValue(undefined);
    await runtime.runStartupSweep();
    let finishReply!: (result: { success: boolean }) => void;
    const reply = new Promise<{ success: boolean }>((resolve) => { finishReply = resolve; });
    sendText.mockImplementationOnce(async () => ({ success: true })).mockImplementationOnce(() => reply);
    reconnect();
    await throughRealIngress(message);
    expect(admit).toHaveBeenCalledOnce();
    expect(admit).toHaveBeenCalledWith(expect.objectContaining({ channelDeliveryId: 'account-1:om_replay' }));
    expect(ledger.getRun(runId)?.state).toBe('running');
    expect(allTurns()).toHaveLength(1);

    finishReply({ success: true });
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    const completed = ledger.getRun(runId);
    await throughRealIngress(message);
    expect(admit).toHaveBeenCalledTimes(2);
    expect(ledger.getRun(runId)).toEqual(completed);
    expect(cloudRunRows(db).filter((row) => row.channel_delivery_id === 'account-1:om_replay')).toEqual([
      { run_id: runId, trigger: 'channel', state: 'succeeded', channel_delivery_id: 'account-1:om_replay' },
    ]);
    expect(transitionsFor(runId)).toEqual(['running', 'succeeded']);
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content === 'reply:hello from replay')).toHaveLength(1);
  });

  it('keeps inline ingress waiting for its original claim to recover without marking the delivery completed', async () => {
    await runtime.runStartupSweep();
    channelManager.getResponseCallback.mockReturnValue(null);
    const message = createMessage('inline-offline', 'om_inline_offline');
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    const completion = vi.fn();
    const pendingIngress = ingress(bridge, 'account-1', message).then(completion);
    await vi.waitFor(() => expect(cloudRunRows(db)).toEqual([
      expect.objectContaining({ channel_delivery_id: 'account-1:om_inline_offline', state: 'queued' }),
    ]));
    const runId = cloudRunRows(db)[0].run_id as string;
    expect(allTurns()).toHaveLength(0);
    expect(ledger.getRun(runId)?.executionRunId).toBeNull();
    expect(completion).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
    expect(channelManager.sendErrorResponse).not.toHaveBeenCalled();

    channelManager.getResponseCallback.mockReturnValue({ sendText });
    reconnect();
    await pendingIngress;
    expect(transitionsFor(runId)).toEqual(['queued', 'running', 'succeeded']);
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content === 'reply:hello from inline-offline')).toHaveLength(1);
  });

  it('① admits a channel message and replays the same delivery without a second row or turn', async () => {
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    await ingress(bridge, 'account-1', createMessage('chat-1', 'om_1'));

    const rows = cloudRunRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      trigger: 'channel',
      state: 'succeeded',
      channel_delivery_id: 'account-1:om_1',
    });
    // N-CHANNEL-REPLY-BREVITY 并入后每轮多一条开跑回执：ack + reply = 2。
    expect(sendText).toHaveBeenCalledTimes(2);
    expect(sendText).toHaveBeenNthCalledWith(1, '收到，开始处理：hello from chat-1');
    expect(sendText).toHaveBeenCalledWith('reply:hello from chat-1');
    expect(allTurns()).toHaveLength(1);

    // 重放 = 全新 bridge 实例（内存去重清零，模拟重启后平台重推）：账本幂等键接住。
    const replayBridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    await ingress(replayBridge, 'account-1', createMessage('chat-1', 'om_1'));

    expect(cloudRunRows(db)).toHaveLength(1);
    expect(ledger.getRun(rows[0].run_id as string)?.state).toBe('succeeded');
    expect(allTurns()).toHaveLength(1);
    expect(sendText).toHaveBeenCalledTimes(2);
  });

  it('keeps the sender reply separate from thread history across cloud admission', async () => {
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    const content = '排队\n\n<untrusted-content source="feishu:thread">history</untrusted-content>';
    await ingress(bridge, 'account-1', createMessage('topic', 'om_reply', { content, ownText: '排队' }));
    const [[prompt, , options]] = allTurns();
    expect(prompt).toBe(content);
    expect(readChannelOverflowTurn(options as Parameters<typeof readChannelOverflowTurn>[0])?.content).toBe('排队');
  });

  it('② queues the third chat behind 2 busy slots, hints once, then replies from the promoted run', async () => {
    // 两条 manual 行占满在飞（running 行不触发提升）。
    ledger.admit({ sessionId: 'session_busy_1', trigger: 'manual', requestJson: JSON.stringify({ prompt: 'busy1' }) });
    ledger.admit({ sessionId: 'session_busy_2', trigger: 'manual', requestJson: JSON.stringify({ prompt: 'busy2' }) });

    // 不 await：排队路径会等提升轮收线才返回，槽位要由测试在后面释放。
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    const ingressPromise = ingress(bridge, 'account-1', createMessage('chat-queued', 'om_q'));
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));

    const queued = cloudRunRows(db).find((row) => row.trigger === 'channel');
    expect(queued).toMatchObject({ state: 'queued', channel_delivery_id: 'account-1:om_q' });
    expect(sendText).toHaveBeenCalledWith(expect.stringContaining('第 1 位'));
    expect(allTurns()).toHaveLength(0);

    // 释放一个槽：终态迁移触发提升 → executeChannelRun 从 request_json 还原执行。
    const firstManual = cloudRunRows(db).find((row) => row.trigger === 'manual')!;
    ledger.transition(firstManual.run_id as string, 'succeeded');
    await ingressPromise;
    await vi.waitFor(() => expect(ledger.getRun(queued!.run_id as string)?.state).toBe('succeeded'));

    // cloudQueued 提示 1 + 提升轮开跑回执 1 + 终稿 1 = 3（回执来自 N-CHANNEL-REPLY-BREVITY）。
    expect(sendText).toHaveBeenCalledTimes(3);
    expect(sendText).toHaveBeenLastCalledWith('reply:hello from chat-queued');
    expect(ledger.getRun(queued!.run_id as string)?.state).not.toBe('failed');
  });

  it('③ keeps guest messages off the ledger and keeps desktop mode (no port) on the local path', async () => {
    // guest：端口在也不进账本，本地照跑。
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    await ingress(bridge, 'account-1', createMessage('chat-guest', 'om_g', { ingressAuth: 'guest' }));
    expect(cloudRunRows(db)).toHaveLength(0);
    expect(allTurns()).toHaveLength(1);
    expect(allTurns()[0][2]).not.toHaveProperty('runId');

    // 桌面态：无端口，paired 消息也走本地路径。
    setChannelCloudRunPort(null);
    sendText.mockClear();
    taskManager.orchestrators.clear();
    await ingress(new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never), 'account-1', createMessage('chat-desktop', 'om_d'));
    expect(cloudRunRows(db)).toHaveLength(0);
    expect(allTurns()).toHaveLength(1);
    expect(allTurns()[0][2]).not.toHaveProperty('runId');
    expect(sendText).toHaveBeenCalledWith('reply:hello from chat-desktop');
  });

  it('④ replies exactly once and runs nothing locally when the cloud account is missing', async () => {
    accountId = null;
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    await ingress(bridge, 'account-1', createMessage('chat-noauth', 'om_n'));

    expect(cloudRunRows(db)).toHaveLength(0);
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(sendText).toHaveBeenCalledWith(expect.stringContaining('云端账号还没就绪'));
    expect(allTurns()).toHaveLength(0);
    expect(channelManager.sendErrorResponse).not.toHaveBeenCalled();
  });

  it('r1-A splices the voice transcript into the cloud turn prompt (parity with the desktop path)', async () => {
    transcribeAudioFileMock.mockResolvedValue({ ok: true, text: 'meeting at three pm today', engine: 'stub' });
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    // 语音消息：正文为空，可说的全在附件转写里（paired 通道的典型形状）。
    await ingress(bridge, 'account-1', createMessage('chat-voice', 'om_v', {
      content: '',
      attachments: [{
        id: 'att-1', type: 'audio', name: 'voice.ogg', mimeType: 'audio/ogg', localPath: '/tmp/voice.ogg',
      }],
    }));

    expect(transcribeAudioFileMock).toHaveBeenCalledTimes(1);
    const turns = allTurns();
    expect(turns).toHaveLength(1);
    const promptContent = turns[0][0] as string;
    expect(promptContent).toContain('语音转写');
    expect(promptContent).toContain('meeting at three pm today');
    // 回帖同样带转写内容（假 orchestrator 原样回显 prompt）。
    expect(sendText).toHaveBeenCalledWith(expect.stringContaining('meeting at three pm today'));
    expect(ledger.getRun(cloudRunRows(db)[0].run_id as string)?.state).toBe('succeeded');
  });

  function startRecoveryIngress(message: ChannelMessage) {
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    return ingress(bridge, 'account-1', message);
  }

  function occupySlot(sessionId: string) {
    const record = ledger.admit({
      sessionId, trigger: 'manual', requestJson: JSON.stringify({ prompt: 'other work' }),
    }).record;
    expect(record.state).toBe('running');
    return record.runId;
  }

  async function seedInterruptedDelivery(message: ChannelMessage) {
    const sessionId = 'prior-channel-session';
    sharedBindingStore.set({
      accountId: 'account-1', chatId: message.context.chatId, threadId: '', ingressAuth: 'paired',
    }, sessionId);
    const { record } = ledger.admit({
      sessionId,
      trigger: 'channel',
      channelDeliveryId: `account-1:${message.id}`,
      requestJson: JSON.stringify({ accountId: 'account-1', message, partIds: [message.id] }),
    });
    expect(record.state).toBe('running');
    await runtime.runStartupSweep();
    expect(ledger.getRun(record.runId)?.state).toBe('interrupted');
    return record.runId;
  }

  function observeQuota() {
    const samples = [ledger.countInFlight('acct_a')];
    ledger.onTransition(() => samples.push(ledger.countInFlight('acct_a')));
    return samples;
  }

  function holdSubstantiveReply() {
    let finish!: () => void;
    const reply = new Promise<{ success: boolean }>((resolve) => {
      finish = () => resolve({ success: true });
    });
    sendText.mockImplementation(async (content) => content.startsWith('reply:') ? reply : { success: true });
    return finish;
  }

  function assertRecoveryEvidence(
    scenario: string,
    runId: string,
    before: number,
    samples: number[],
    expectedTransitions: string[],
  ) {
    const rows = cloudRunRows(db);
    const transitions = db.prepare(
      'SELECT from_state, to_state FROM cloud_run_transitions WHERE run_id = ? ORDER BY seq',
    ).all(runId) as Array<{ from_state: string; to_state: string }>;
    const maxInFlight = Math.max(...samples);
    const replyCount = sendText.mock.calls.filter(([content]) => content.startsWith('reply:')).length;
    const turnCount = allTurns().length;
    const finalState = ledger.getRun(runId)?.state;
    expect(rows).toHaveLength(before);
    expect(transitions.map(({ from_state, to_state }) => `${from_state}->${to_state}`)).toEqual(expectedTransitions);
    expect(maxInFlight).toBe(2);
    expect(turnCount).toBe(1);
    expect(replyCount).toBe(1);
    expect(finalState).toBe('succeeded');
    console.info(JSON.stringify({ scenario, before, rows, transitions, maxInFlight, turnCount, replyCount, finalState }));
  }

  it('r1-B reclaims a startup-interrupted redelivery behind two occupied slots', async () => {
    const message = createMessage('chat-r1b', 'om_i');
    const runId = await seedInterruptedDelivery(message);
    const originalSequence = ledger.getRun(runId)!.enqueuedSeq!;
    const slot = occupySlot('busy-r1b-1');
    occupySlot('busy-r1b-2');
    const before = cloudRunRows(db).length;
    const samples = observeQuota();
    const finishReply = holdSubstantiveReply();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await throughRealIngress(message);

    expect(ledger.getRun(runId)).toMatchObject({ state: 'queued', enqueuedSeq: expect.any(Number) });
    expect(ledger.getRun(runId)!.enqueuedSeq).toBeGreaterThan(originalSequence);
    expect(sendText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('第 1 位'));
    expect(allTurns()).toHaveLength(0);
    ledger.transition(slot, 'succeeded');
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledWith('reply:hello from chat-r1b'));
    expect(ledger.getRun(runId)?.state).toBe('running');
    expect(ledger.countInFlight('acct_a')).toBe(2);

    finishReply();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    assertRecoveryEvidence('r1-B', runId, before, samples, [
      'running->interrupted', 'interrupted->queued', 'queued->running', 'running->succeeded',
    ]);
  });

  it('r1-C re-admits an interrupted queued waiter behind two occupied slots', async () => {
    const released = occupySlot('busy-r1c-1');
    occupySlot('busy-r1c-2');
    channelManager.getActiveChannel.mockReturnValue(undefined);
    const ingressPromise = startRecoveryIngress(createMessage('chat-r1c', 'om_w'));
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('第 1 位')));
    const runId = cloudRunRows(db).find((row) => row.trigger === 'channel')!.run_id as string;
    const samples = observeQuota();
    ledger.transition(released, 'succeeded');
    // Inject an interruption of a promoted claim before its executor starts.
    expect(ledger.promoteNext('acct_a')?.runId).toBe(runId);
    runtime.settle(runId, 'interrupted');
    const replacement = occupySlot('busy-r1c-3');
    const before = cloudRunRows(db).length;
    const finishReply = holdSubstantiveReply();

    await vi.waitFor(() => expect(transitionsFor(runId)).toEqual(['running', 'interrupted', 'queued']));
    expect(ledger.countInFlight('acct_a')).toBe(2);
    expect(allTurns()).toHaveLength(0);
    expect(sendText).toHaveBeenCalledTimes(1);
    reconnect();
    ledger.transition(replacement, 'succeeded');
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledWith('reply:hello from chat-r1c'));
    expect(ledger.getRun(runId)?.state).toBe('running');
    expect(ledger.countInFlight('acct_a')).toBe(2);

    finishReply();
    await ingressPromise;
    assertRecoveryEvidence('r1-C', runId, before, samples, [
      'queued->running', 'running->interrupted', 'interrupted->queued', 'queued->running', 'running->succeeded',
    ]);
  });

  it('reclaims one slot for two concurrent redeliveries of one interrupted delivery', async () => {
    const message = createMessage('concurrent-reclaim', 'om_concurrent_reclaim');
    const runId = await seedInterruptedDelivery(message);
    occupySlot('busy-concurrent');
    const before = cloudRunRows(db).length;
    const samples = observeQuota();
    const finishReply = holdSubstantiveReply();
    const admit = vi.spyOn(ledger, 'admit');
    const deliveries = Promise.all([startRecoveryIngress(message), startRecoveryIngress(message)]);
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledWith('reply:hello from concurrent-reclaim'));
    expect(admit).toHaveBeenCalledTimes(2);
    expect(admit.mock.results.map(({ value }) => value.duplicate)).toEqual([false, true]);
    expect(allTurns()).toHaveLength(1);
    expect(ledger.getRun(runId)?.state).toBe('running');
    expect(ledger.countInFlight('acct_a')).toBe(2);

    finishReply();
    await deliveries;
    assertRecoveryEvidence('concurrent redelivery', runId, before, samples, [
      'running->interrupted', 'interrupted->running', 'running->succeeded',
    ]);
  });
  it('leaves an interrupted delivery deduplicated when cancel requested', async () => {
    const message = createMessage('guarded', 'om_guarded');
    const runId = await seedInterruptedDelivery(message);
    ledger.requestCancel(runId);
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    const markFailed = vi.spyOn(bridge as unknown as { markMessageFailed: () => void }, 'markMessageFailed');

    await ingress(bridge, 'account-1', message);

    expect(markFailed).toHaveBeenCalledExactlyOnceWith('account-1', message.id);
    expect(cloudRunRows(db)).toHaveLength(1);
    expect(transitionsFor(runId)).toEqual(['interrupted']);
    expect(ledger.countInFlight('acct_a')).toBe(0);
    expect(allTurns()).toHaveLength(0);
    expect(sendText).not.toHaveBeenCalled();
  });

  it('re-admits an abandoned waiter once and marks it failed after a second abandonment', async () => {
    occupySlot('busy-abandoned-1');
    occupySlot('busy-abandoned-2');
    const bridge = new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never);
    const markFailed = vi.spyOn(bridge as unknown as { markMessageFailed: () => void }, 'markMessageFailed');
    const message = createMessage('abandoned', 'om_abandoned');
    const admit = vi.spyOn(ledger, 'admit');
    const pending = ingress(bridge, 'account-1', message);
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));
    const runId = cloudRunRows(db).find((row) => row.trigger === 'channel')!.run_id as string;
    const originalSequence = ledger.getRun(runId)!.enqueuedSeq!;
    runtime.settle(runId, 'abandoned');
    await vi.waitFor(() => expect(transitionsFor(runId)).toEqual(['abandoned', 'queued']));
    expect(ledger.getRun(runId)!.enqueuedSeq).toBeGreaterThan(originalSequence);
    runtime.settle(runId, 'abandoned');
    await pending;

    expect(admit).toHaveBeenCalledTimes(2);
    expect(admit.mock.calls[1]).toEqual(admit.mock.calls[0]);
    expect(markFailed).toHaveBeenCalledExactlyOnceWith('account-1', message.id);
    expect(transitionsFor(runId)).toEqual(['abandoned', 'queued', 'abandoned']);
    expect(ledger.getRun(runId)?.state).toBe('abandoned');
    expect(cloudRunRows(db)).toHaveLength(3);
    expect(allTurns()).toHaveLength(0);
    expect(sendText).toHaveBeenCalledTimes(1);
  });

  it('queues a reclaimed delivery behind its original session and records a failed turn', async () => {
    const message = createMessage('session-conflict', 'om_conflict');
    const runId = await seedInterruptedDelivery(message);
    const sessionId = ledger.getRun(runId)!.sessionId;
    const busy = occupySlot(sessionId);
    taskManager.getOrCreateCurrentOrchestrator(sessionId).sendMessage.mockRejectedValueOnce(new Error('turn failed'));
    const pending = startRecoveryIngress(message);
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(1));

    expect(ledger.getRun(runId)?.state).toBe('queued');
    expect(ledger.countInFlight('acct_a')).toBe(1);
    expect(allTurns()).toHaveLength(0);
    ledger.transition(busy, 'succeeded');
    await pending;

    expect(cloudRunRows(db)).toHaveLength(2);
    expect(transitionsFor(runId)).toEqual(['interrupted', 'queued', 'running', 'failed']);
    expect(ledger.getRun(runId)?.state).toBe('failed');
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content.startsWith('reply:'))).toHaveLength(0);
  });

  function sent(text: string) {
    return sendText.mock.calls.filter(([content]) => content === text);
  }

  function busyHints() {
    return sendText.mock.calls.filter(([content]) => content.includes(channelCommandText('zh-CN', 'busyHint')));
  }

  /** The restarted process's own bridge: it executes promoted rows and receives platform retries. */
  async function initializeRestartedBridge() {
    const bridge = getChannelAgentBridge()!;
    initializedBridges.push(bridge);
    await bridge.initialize();
    return channelManager.setMessageHandler.mock.lastCall![0];
  }

  /** A turn the killed process was running; its delivery was acknowledged, so no platform retry is due. */
  function seedRunningTurn(message: ChannelMessage, sessionId: string) {
    sharedBindingStore.set({
      accountId: 'account-1', chatId: message.context.chatId, threadId: '', ingressAuth: 'paired',
    }, sessionId);
    const { record } = ledger.admit({
      sessionId,
      trigger: 'channel',
      channelDeliveryId: `account-1:${message.id}`,
      requestJson: JSON.stringify({ accountId: 'account-1', message, partIds: [message.id] }),
    });
    expect(record.state).toBe('running');
    return record.runId;
  }

  /** The startup sweep runs before the channel reconnects (production boot order). */
  async function sweepWithChannelDown() {
    channelManager.getActiveChannel.mockReturnValue(undefined);
    await runtime.runStartupSweep();
  }

  it('drops a platform retry of a recovered delivery while its turn runs, without a busy hint', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const message = createMessage('retry-busy', 'om_retry_busy');
    const { runId, sessionId } = seedQueuedDelivery(message);
    // Production orchestrators report isProcessing() while a turn runs; hold the recovered turn open.
    let releaseTurn!: () => void;
    const turnGate = new Promise<void>((resolve) => { releaseTurn = resolve; });
    const transcript: Array<{ role: string; content: string }> = [];
    let processing = false;
    const orchestrator = {
      getMessages: () => [...transcript],
      sendMessage: vi.fn(async (content: string) => {
        processing = true;
        await turnGate;
        transcript.push({ role: 'assistant', content: `reply:${content}` });
        processing = false;
      }),
      isProcessing: () => processing,
      setWorkingDirectory: vi.fn(),
    };
    taskManager.orchestrators.set(sessionId, orchestrator);
    const handleMessage = await initializeRestartedBridge();

    await sweepWithChannelDown();
    expect(ledger.getRun(runId)?.state).toBe('queued');
    reconnect();
    await vi.waitFor(() => expect(orchestrator.sendMessage).toHaveBeenCalledOnce());
    expect(ledger.getRun(runId)?.state).toBe('running');

    await handleMessage('account-1', message);
    await vi.runOnlyPendingTimersAsync();
    releaseTurn();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    await vi.runOnlyPendingTimersAsync();

    expect(busyHints()).toEqual([]);
    expect(sent(buildChannelAckText('zh-CN', message.content))).toHaveLength(1);
    expect(sent('reply:hello from retry-busy')).toHaveLength(1);
    expect(allTurns()).toHaveLength(1);
    expect(cloudRunRows(db).filter((row) => row.channel_delivery_id === 'account-1:om_retry_busy')).toEqual([
      { run_id: runId, trigger: 'channel', state: 'succeeded', channel_delivery_id: 'account-1:om_retry_busy' },
    ]);

    // The user's next real message in that conversation still opens with its start acknowledgement.
    const next = createMessage('retry-busy', 'om_after_retry', { content: 'next real request' });
    await handleMessage('account-1', next);
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(allTurns()).toHaveLength(2));
    await vi.waitFor(() => expect(sent('reply:next real request')).toHaveLength(1));
    expect(sent(buildChannelAckText('zh-CN', next.content))).toHaveLength(1);
  });

  it('reclaims a turn the restart interrupted once its channel is back and answers it exactly once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const message = createMessage('restarted', 'om_restarted');
    const runId = seedRunningTurn(message, 'existing-channel-session');
    const handleMessage = await initializeRestartedBridge();
    const port = getChannelCloudRunPort()!;

    await sweepWithChannelDown();
    const rowsBefore = cloudRunRows(db).length;
    expect(ledger.getRun(runId)?.state).toBe('interrupted');
    expect(port.ownsInterruptedTurn('existing-channel-session')).toBe(true);
    expect(allTurns()).toHaveLength(0);

    reconnect();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    expect(allTurns()).toHaveLength(1);
    expect(sent('reply:hello from restarted')).toHaveLength(1);
    expect(sent(buildChannelAckText('zh-CN', message.content))).toHaveLength(1);
    await vi.waitFor(() => expect(port.ownsInterruptedTurn('existing-channel-session')).toBe(false));

    // Later retries add nothing: this bridge drops one by its claim, and one through a fresh bridge
    // (in-memory dedupe gone, as after another restart) meets the settled row in the ledger.
    await handleMessage('account-1', message);
    await vi.runOnlyPendingTimersAsync();
    await ingress(new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never), 'account-1', message);
    reconnect();
    await vi.runOnlyPendingTimersAsync();
    expect(allTurns()).toHaveLength(1);
    expect(sent('reply:hello from restarted')).toHaveLength(1);
    expect(busyHints()).toEqual([]);
    expect(transitionsFor(runId)).toEqual(['interrupted', 'running', 'succeeded']);
    expect(cloudRunRows(db)).toHaveLength(rowsBefore);
    expect(cloudRunRows(db).filter((row) => row.channel_delivery_id === 'account-1:om_restarted')).toEqual([
      { run_id: runId, trigger: 'channel', state: 'succeeded', channel_delivery_id: 'account-1:om_restarted' },
    ]);
  });

  it.each(['reconnect', 'redelivery'])('reclaims a bound turn the restart interrupted and answers it once on %s', async (route) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const message = createMessage(`bound-${route}`, `om_bound_${route}`);
    const sessionId = `bound-session-${route}`;
    sharedBindingStore.set({ accountId: 'account-1', chatId: message.context.chatId, threadId: '', ingressAuth: 'paired' }, sessionId);
    // The killed process admitted and bound this turn through production ingress; its model call never returned.
    taskManager.getOrCreateCurrentOrchestrator(sessionId).sendMessage.mockImplementationOnce(() => new Promise<void>(() => {}));
    void startRecoveryIngress(message);
    await vi.waitFor(() => expect(allTurns()).toHaveLength(1));
    const runId = cloudRunRows(db)[0].run_id as string;
    const killed = ledger.getRun(runId)!.executionRunId!;
    expect(ledger.getRun(runId)).toMatchObject({ state: 'running', executionRunId: expect.stringMatching(/^run-/) });
    const usage = (outputTokens: number) => ({ provider: 'openai', model: 'gpt-4o', inputTokens: 0, outputTokens, timestamp: Date.now() });
    ledger.recordUsage(killed, usage(10000));

    // Restart: the dead process's orchestrators and in-memory delivery claims are gone.
    taskManager.orchestrators.clear();
    sendText.mockClear();
    const handleMessage = await initializeRestartedBridge();
    const reclaim = vi.spyOn(ledger, 'reclaimChannelRun');
    const admit = vi.spyOn(ledger, 'admit');
    if (route === 'reconnect') await sweepWithChannelDown();
    else await runtime.runStartupSweep();
    expect(ledger.getRun(runId)?.state).toBe('interrupted');
    if (route === 'reconnect') reconnect();
    else {
      await handleMessage('account-1', message);
      await vi.runOnlyPendingTimersAsync();
    }

    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    if (route === 'reconnect') expect(reclaim.mock.results[0]?.value).toMatchObject({ runId, state: 'running' });
    else expect(admit.mock.results[0]?.value).toMatchObject({ duplicate: false, record: { runId, state: 'running' } });
    const rebound = ledger.getRun(runId)!.executionRunId;
    expect(rebound).toMatch(/^run-/);
    expect(rebound).not.toBe(killed);
    expect((allTurns()[0][2] as { runId?: string }).runId).toBe(rebound);
    ledger.recordUsage(rebound!, usage(20000));
    expect(db.prepare('SELECT cost_usd FROM cloud_usage WHERE run_id = ? ORDER BY id').pluck().all(runId)).toEqual([0.1, 0.2]);
    expect(transitionsFor(runId)).toEqual(['interrupted', 'running', 'succeeded']);

    // A later platform retry, even through a fresh bridge after another restart, meets the answered row.
    await handleMessage('account-1', message);
    await ingress(new ChannelAgentBridge({ configService, bindingStore: sharedBindingStore } as never), 'account-1', message);
    await vi.runOnlyPendingTimersAsync();
    expect(allTurns()).toHaveLength(1);
    expect(sent(`reply:hello from bound-${route}`)).toHaveLength(1);
    expect(cloudRunRows(db)).toHaveLength(1);
  });

  it('re-runs a restart-interrupted turn before the restored Neo session is verified again', async () => {
    const message = createMessage('unverified', 'om_unverified');
    const runId = seedRunningTurn(message, 'unverified-session');
    await initializeRestartedBridge();
    await sweepWithChannelDown();
    // After a restart the cached session stays unverified until its profile fetch returns.
    accountId = null;

    reconnect();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    expect(transitionsFor(runId)).toEqual(['interrupted', 'running', 'succeeded']);
    expect(allTurns()).toHaveLength(1);
    expect(sent('reply:hello from unverified')).toHaveLength(1);
    expect(cloudRunRows(db)).toHaveLength(1);
  });

  it('reclaims restart-interrupted turns within the two slots, ahead of a delivery still queued', async () => {
    const occupantA = createMessage('chat-occupant-a', 'om_occupant_a');
    const occupantB = createMessage('chat-occupant-b', 'om_occupant_b');
    const runA = seedRunningTurn(occupantA, 'session-occupant-a');
    const runB = seedRunningTurn(occupantB, 'session-occupant-b');
    const target = createMessage('chat-target', 'om_target');
    sharedBindingStore.set({ accountId: 'account-1', chatId: 'chat-target', threadId: '', ingressAuth: 'paired' }, 'session-target');
    const { record: queued } = ledger.admit({
      sessionId: 'session-target',
      trigger: 'channel',
      channelDeliveryId: 'account-1:om_target',
      requestJson: JSON.stringify({ accountId: 'account-1', message: target, partIds: [target.id] }),
    });
    expect(queued.state).toBe('queued');
    await initializeRestartedBridge();
    await sweepWithChannelDown();
    const rowsBefore = cloudRunRows(db).length;
    const samples = observeQuota();
    const finishReplies = holdSubstantiveReply();

    reconnect();
    await vi.waitFor(() => expect(allTurns()).toHaveLength(2));
    expect([runA, runB].map((runId) => ledger.getRun(runId)?.state)).toEqual(['running', 'running']);
    expect(ledger.getRun(queued.runId)?.state).toBe('queued');
    expect(ledger.countInFlight('acct_a')).toBe(2);

    finishReplies();
    await vi.waitFor(() => expect([runA, runB, queued.runId].map((runId) => ledger.getRun(runId)?.state))
      .toEqual(['succeeded', 'succeeded', 'succeeded']));
    expect(Math.max(...samples)).toBe(2);
    expect(allTurns()).toHaveLength(3);
    for (const chatId of ['chat-occupant-a', 'chat-occupant-b', 'chat-target']) {
      expect(sent(`reply:hello from ${chatId}`)).toHaveLength(1);
    }
    expect(transitionsFor(runA)).toEqual(['interrupted', 'running', 'succeeded']);
    expect(transitionsFor(runB)).toEqual(['interrupted', 'running', 'succeeded']);
    expect(transitionsFor(queued.runId)).toEqual(['running', 'succeeded']);
    expect(cloudRunRows(db)).toHaveLength(rowsBefore);
  });

  it('a platform retry that reclaims an interrupted turn while its re-run is pending owns it; the re-run stands down', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const message = createMessage('retry-first', 'om_retry_first');
    const runId = seedRunningTurn(message, 'retry-first-session');
    const handleMessage = await initializeRestartedBridge();
    await sweepWithChannelDown();
    const rowsBefore = cloudRunRows(db).length;
    const admit = vi.spyOn(ledger, 'admit');
    const reclaim = vi.spyOn(ledger, 'reclaimChannelRun');

    // The SDK reports connected before the manager registered the channel: the re-run stays pending.
    channelEvents.emit('account_status_change', 'account-1', 'connected');
    // A platform retry gets through ingress in that window, and its admission reclaims the row (#4667).
    await handleMessage('account-1', message);
    await vi.runOnlyPendingTimersAsync();
    // Still no reply callback, so the reclaimed claim goes back to the queue.
    await vi.waitFor(() => expect(transitionsFor(runId)).toEqual(['interrupted', 'running', 'queued']));
    expect(admit.mock.results.map(({ value }) => value.duplicate)).toEqual([false]);
    expect(allTurns()).toHaveLength(0);

    reconnect();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    await vi.runOnlyPendingTimersAsync();
    // The re-run's reclaim found the row already claimed and did not start a turn of its own.
    expect(reclaim.mock.results.map(({ value }) => value)).toEqual([null]);
    expect(admit).toHaveBeenCalledOnce();
    expect(transitionsFor(runId)).toEqual(['interrupted', 'running', 'queued', 'running', 'succeeded']);
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content.startsWith('reply:'))).toEqual([['reply:hello from retry-first']]);
    expect(busyHints()).toEqual([]);
    expect(cloudRunRows(db)).toHaveLength(rowsBefore);
    await vi.waitFor(() => expect(getChannelCloudRunPort()!.ownsInterruptedTurn('retry-first-session')).toBe(false));
  });

  it('a platform retry that reaches admission while the reconnect re-run runs sees the row claimed and is dropped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const message = createMessage('rerun-first', 'om_rerun_first');
    const runId = seedRunningTurn(message, 'rerun-first-session');
    const handleMessage = await initializeRestartedBridge();
    await sweepWithChannelDown();
    const rowsBefore = cloudRunRows(db).length;
    const admit = vi.spyOn(ledger, 'admit');
    const reclaim = vi.spyOn(ledger, 'reclaimChannelRun');
    const finishReply = holdSubstantiveReply();

    // The retry arrives as the channel comes up; its admission waits out the ingress debounce.
    await handleMessage('account-1', message);
    reconnect();
    await vi.waitFor(() => expect(allTurns()).toHaveLength(1));
    expect(ledger.getRun(runId)?.state).toBe('running');
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(admit).toHaveBeenCalledOnce());
    // The re-run reclaimed the row first; the retry's admission saw it claimed.
    expect(reclaim.mock.results.map(({ value }) => value?.state)).toEqual(['running']);
    expect(admit.mock.results.map(({ value }) => value.duplicate)).toEqual([true]);

    finishReply();
    await vi.waitFor(() => expect(ledger.getRun(runId)?.state).toBe('succeeded'));
    await vi.runOnlyPendingTimersAsync();
    expect(allTurns()).toHaveLength(1);
    expect(sendText.mock.calls.filter(([content]) => content.startsWith('reply:'))).toEqual([['reply:hello from rerun-first']]);
    expect(busyHints()).toEqual([]);
    expect(transitionsFor(runId)).toEqual(['interrupted', 'running', 'succeeded']);
    expect(cloudRunRows(db)).toHaveLength(rowsBefore);
  });

});
