import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import { ChannelManager } from '../../../src/host/channels/channelManager';
import type { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import type { ConfigService } from '../../../src/host/services/core/configService';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import type { ToolContext } from '../../../src/host/protocol/tools';
import { bindEventReplySession } from '../../../src/host/tools/eventReplySession';
import { replyToEventModule } from '../../../src/host/tools/modules/cronEvent/replyToEvent';

type WsStartOptions = {
  onReady?: () => void;
  eventDispatcher?: {
    invoke: (data: unknown) => Promise<unknown>;
  };
};

const sdkMocks = vi.hoisted(() => ({
  create: vi.fn(),
  reply: vi.fn(),
  list: vi.fn(),
  request: vi.fn(),
  lastEventDispatcher: null as WsStartOptions['eventDispatcher'] | null,
}));

vi.mock('@larksuiteoapi/node-sdk', async () => {
  const actual = await vi.importActual<typeof import('@larksuiteoapi/node-sdk')>(
    '@larksuiteoapi/node-sdk',
  );
  class Client {
    request = sdkMocks.request;
    im = {
      message: {
        create: sdkMocks.create,
        reply: sdkMocks.reply,
        list: sdkMocks.list,
      },
      messageReaction: {
        create: vi.fn().mockResolvedValue({ code: 0, msg: 'ok' }),
      },
    };
  }
  class WSClient {
    close = vi.fn();
    start = vi.fn(async (opts?: WsStartOptions) => {
      sdkMocks.lastEventDispatcher = opts?.eventDispatcher ?? null;
      opts?.onReady?.();
    });
  }
  return { ...actual, Client, WSClient };
});

function makeMessage(overrides: {
  id: string;
  chatId: string;
  chatType: 'group' | 'p2p';
  threadId?: string;
}): ChannelMessage {
  return {
    id: overrides.id,
    channelId: 'acc-test',
    sender: { id: 'ou_test_sender', name: 'Test User' },
    context: {
      chatId: overrides.chatId,
      chatType: overrides.chatType,
      threadId: overrides.threadId,
    },
    content: 'ping',
    timestamp: Date.now(),
  };
}

describe('Feishu thread-aware outbound routing', () => {
  const originalTmpDir = process.env.TMPDIR;
  const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
  let tempRoot = '';
  const createdIds: string[] = [];

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'neo-feishu-thread-reply-'));
    process.env.TMPDIR = tempRoot;
    process.env.CODE_AGENT_DATA_DIR = path.join(tempRoot, 'data');
    sdkMocks.create.mockReset().mockResolvedValue({
      code: 0,
      msg: 'ok',
      data: { message_id: 'om_created_1' },
    });
    sdkMocks.reply.mockReset().mockResolvedValue({
      code: 0,
      msg: 'ok',
      data: { message_id: 'om_replied_1' },
    });
    sdkMocks.list.mockReset().mockResolvedValue({
      code: 0,
      msg: 'ok',
      data: { items: [] },
    });
    sdkMocks.request.mockReset().mockResolvedValue({
      bot: { open_id: 'ou_test_bot_1' },
    });
    sdkMocks.lastEventDispatcher = null;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    const manager = ChannelManager.getInstance();
    for (const accountId of createdIds.splice(0)) {
      await manager.disconnectAccount(accountId);
      await manager.deleteAccount(accountId);
    }
    if (originalTmpDir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpDir;
    if (originalDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    if (tempRoot && existsSync(tempRoot)) {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  async function addConnectedAccount(
    type: 'feishu' | 'lark' = 'feishu',
    outboundAllowlist?: string[],
  ): Promise<string> {
    const manager = ChannelManager.getInstance();
    const account = await manager.addAccount(`Test ${type}`, type, {
      type,
      appId: `cli_test_${type}_${createdIds.length}`,
      appSecret: 'test-secret-placeholder',
      useWebSocket: true,
      outboundAllowlist,
    });
    createdIds.push(account.id);
    await manager.connectAccount(account.id);
    return account.id;
  }

  it('routes topic message getResponseCallback().sendText and sendErrorResponse via im.message.reply without calling create', async () => {
    const accountId = await addConnectedAccount('feishu');
    const manager = ChannelManager.getInstance();
    const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const topicMsg = makeMessage({
      id: 'om_inbound_topic_1',
      chatId: 'oc_group_1',
      chatType: 'group',
      threadId: 'omt_topic_alpha',
    });

    const callback = manager.getResponseCallback(accountId, topicMsg);
    expect(callback).not.toBeNull();
    const sendRes = await callback!.sendText('topic answer');
    expect(sendRes).toEqual({ success: true, messageId: 'om_replied_1' });

    expect(sdkMocks.reply).toHaveBeenCalledTimes(1);
    expect(sdkMocks.reply).toHaveBeenCalledWith({
      path: { message_id: 'om_inbound_topic_1' },
      data: {
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: 'topic answer' }),
      },
    });
    expect(sdkMocks.create).not.toHaveBeenCalled();

    const routeLog = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes('[FeishuChannel]') &&
        call[0].includes('Sending to ') &&
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { route?: string }).route === 'thread-reply',
    );
    expect(routeLog).toBeDefined();

    await manager.sendErrorResponse(accountId, topicMsg, 'upstream timeout');
    expect(sdkMocks.reply).toHaveBeenCalledTimes(2);
    const secondCall = sdkMocks.reply.mock.calls[1]?.[0] as {
      path: { message_id: string };
      data: { msg_type: string; content: string; reply_in_thread?: boolean };
    };
    expect(secondCall.path).toEqual({ message_id: 'om_inbound_topic_1' });
    expect(secondCall.data.msg_type).toBe('text');
    expect(secondCall.data.reply_in_thread).toBeUndefined();
    expect(JSON.parse(secondCall.data.content).text).toContain('错误:');
    expect(sdkMocks.create).not.toHaveBeenCalled();
  });

  it('routes Lark topic replies through im.message.reply as well', async () => {
    const accountId = await addConnectedAccount('lark');
    const manager = ChannelManager.getInstance();
    const topicMsg = makeMessage({
      id: 'om_lark_topic_1',
      chatId: 'oc_lark_group_1',
      chatType: 'group',
      threadId: 'omt_lark_thread_1',
    });

    const callback = manager.getResponseCallback(accountId, topicMsg);
    expect(callback).not.toBeNull();
    const result = await callback!.sendText('lark topic reply');
    expect(result).toEqual({ success: true, messageId: 'om_replied_1' });
    expect(sdkMocks.reply).toHaveBeenCalledWith({
      path: { message_id: 'om_lark_topic_1' },
      data: {
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: 'lark topic reply' }),
      },
    });
    expect(sdkMocks.create).not.toHaveBeenCalled();
  });

  it('keeps main-timeline group messages on im.message.create with receive_id = chatId and never calls reply', async () => {
    const accountId = await addConnectedAccount('feishu');
    const manager = ChannelManager.getInstance();
    const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const mainMsg = makeMessage({
      id: 'om_main_group_1',
      chatId: 'oc_group_main',
      chatType: 'group',
    });

    const callback = manager.getResponseCallback(accountId, mainMsg);
    expect(callback).not.toBeNull();
    const sendRes = await callback!.sendText('main timeline answer');
    expect(sendRes).toEqual({ success: true, messageId: 'om_created_1' });

    expect(sdkMocks.create).toHaveBeenCalledTimes(1);
    expect(sdkMocks.create).toHaveBeenCalledWith({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: 'oc_group_main',
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: 'main timeline answer' }),
      },
    });
    expect(sdkMocks.reply).not.toHaveBeenCalled();

    const routeLog = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes('[FeishuChannel]') &&
        call[0].includes('Sending to ') &&
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { route?: string }).route === 'create',
    );
    expect(routeLog).toBeDefined();

    await manager.sendErrorResponse(accountId, mainMsg, 'boom');
    expect(sdkMocks.create).toHaveBeenCalledTimes(2);
    expect(sdkMocks.reply).not.toHaveBeenCalled();
  });

  const lostResponses = [
    ['timeout', Object.assign(new Error('socket did not return a response'), { code: 'ETIMEDOUT' })],
    ['connection reset', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })],
    ['socket hang up', new Error('socket hang up')],
    ['broken pipe', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })],
    ['gateway 502', Object.assign(new Error('Request failed with status code 502'), { response: { status: 502 } })],
  ] as const;

  function mockRemoteDelivery(endpoint: typeof sdkMocks.create, loseRetryResponse: boolean, lost: Error = lostResponses[0][1]) {
    const delivered = new Map<string, string>();
    let calls = 0;
    endpoint.mockImplementation(async ({ data }: { data: { uuid?: string } }) => {
      calls += 1;
      const key = data.uuid ?? `unkeyed-${calls}`;
      const messageId = delivered.get(key) ?? `om_delivered_${calls}`;
      delivered.set(key, messageId);
      if (calls === 1 || (calls === 2 && loseRetryResponse)) {
        throw lost;
      }
      return { code: 0, data: { message_id: messageId } };
    });
    return delivered;
  }

  it.each(['reply', 'create'] as const)('deduplicates a timed-out group %s and gives the next send a fresh uuid', async (route) => {
    const accountId = await addConnectedAccount('feishu');
    const endpoint = sdkMocks[route];
    const delivered = mockRemoteDelivery(endpoint, false);
    const manager = ChannelManager.getInstance();
    const target = route === 'reply' ? { replyToMessageId: 'om_parent', threadId: 'omt_topic' } : undefined;

    await expect(manager.sendMessage(accountId, 'oc_group', 'same text', target))
      .resolves.toEqual({ success: true, messageId: 'om_delivered_1' });
    expect(delivered.size).toBe(1);

    await expect(manager.sendMessage(accountId, 'oc_group', 'same text', target))
      .resolves.toEqual({ success: true, messageId: 'om_delivered_3' });
    expect(delivered.size).toBe(2);
    expect(endpoint).toHaveBeenCalledTimes(3);
    const keys = endpoint.mock.calls.map(([request]) => request.data.uuid);
    expect(keys[0]).toMatch(/^[a-f0-9-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
    expect(sdkMocks[route === 'reply' ? 'create' : 'reply']).not.toHaveBeenCalled();
  });

  it('deduplicates a timed-out card and reports it as uncertain when the retry times out too', async () => {
    const accountId = await addConnectedAccount('feishu');
    const channel = ChannelManager.getInstance().getActiveChannel(accountId) as FeishuChannel;

    const delivered = mockRemoteDelivery(sdkMocks.create, false);
    await expect(channel.sendCard('oc_group', 'Approve this step?'))
      .resolves.toEqual({ success: true, messageId: 'om_delivered_1' });
    expect(delivered.size).toBe(1);

    const lost = mockRemoteDelivery(sdkMocks.create, true);
    await expect(channel.sendCard('oc_group', 'Approve this step?'))
      .resolves.toMatchObject({ success: false, outcomeUnknown: true });
    expect(lost.size).toBe(1);
  });

  async function replyOnce(accountId: string) {
    const sessionId = 'reply-feishu-lost-response';
    const unbind = bindEventReplySession(sessionId, accountId, [
      { eventId: 'om_parent', chatId: 'oc_group', chatName: 'Test group' },
    ]);
    try {
      const handler = await replyToEventModule.createHandler();
      return await handler.execute(
        { text: 'reply once' },
        { sessionId, abortSignal: new AbortController().signal, logger: { info: vi.fn() } } as unknown as ToolContext,
        vi.fn(),
      );
    } finally {
      unbind();
    }
  }

  it.each(lostResponses)('reports uncertain delivery to reply_to_event when both responses are lost to a %s after one remote delivery', async (_kind, lost) => {
    const accountId = await addConnectedAccount('feishu');
    const delivered = mockRemoteDelivery(sdkMocks.create, true, lost);
    const result = await replyOnce(accountId);

    expect(sdkMocks.create).toHaveBeenCalledTimes(2);
    expect(delivered.size).toBe(1);
    expect(result).toMatchObject({
      ok: false,
      code: 'CHANNEL_SEND_OUTCOME_UNKNOWN',
      meta: { outcomeUnknown: true },
      error: expect.stringMatching(/Delivery outcome uncertain for Test group.*Do not blindly resend/),
    });
  });

  it.each([
    ['refused connection', () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:443'), { code: 'ECONNREFUSED' }))],
    ['unknown host', () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND open.feishu.cn'), { code: 'ENOTFOUND' }))],
    ['business rejection', () => Promise.resolve({ code: 230002, msg: 'Bot is not in the chat' })],
  ] as const)('keeps a %s as a definite failure with the existing fallback', async (_kind, respond) => {
    const accountId = await addConnectedAccount('feishu');
    sdkMocks.create.mockImplementation(respond);
    expect(await replyOnce(accountId)).toMatchObject({ ok: false, code: 'CHANNEL_SEND_FAILED' });
    expect(sdkMocks.create).toHaveBeenCalledTimes(1);

    sdkMocks.reply.mockImplementation(respond);
    sdkMocks.create.mockReset().mockResolvedValue({ code: 0, data: { message_id: 'om_fallback' } });
    await expect(ChannelManager.getInstance().sendMessage(accountId, 'oc_group', 'topic reply', {
      replyToMessageId: 'om_parent',
      threadId: 'omt_topic',
    })).resolves.toEqual({ success: true, messageId: 'om_fallback' });
    expect(sdkMocks.reply).toHaveBeenCalledTimes(1);
  });

  it.each(lostResponses)('does not fall back to the group timeline after a thread reply loses both responses to a %s', async (_kind, lost) => {
    const accountId = await addConnectedAccount('feishu');
    const delivered = mockRemoteDelivery(sdkMocks.reply, true, lost);
    const result = await ChannelManager.getInstance().sendMessage(accountId, 'oc_group', 'topic reply', {
      replyToMessageId: 'om_parent',
      threadId: 'omt_topic',
    });

    expect(result).toMatchObject({ success: false, outcomeUnknown: true });
    expect(sdkMocks.reply).toHaveBeenCalledTimes(2);
    expect(delivered.size).toBe(1);
    expect(sdkMocks.create).not.toHaveBeenCalled();
  });

  it('keeps 1:1 p2p messages unchanged on im.message.create', async () => {
    const accountId = await addConnectedAccount('feishu');
    const manager = ChannelManager.getInstance();

    const p2pMsg = makeMessage({
      id: 'om_p2p_1',
      chatId: 'ou_direct_user_1',
      chatType: 'p2p',
    });

    const callback = manager.getResponseCallback(accountId, p2pMsg);
    expect(callback).not.toBeNull();
    const sendRes = await callback!.sendText('direct reply');
    expect(sendRes).toEqual({ success: true, messageId: 'om_created_1' });

    expect(sdkMocks.create).toHaveBeenCalledTimes(1);
    expect(sdkMocks.create).toHaveBeenCalledWith({
      params: { receive_id_type: 'open_id' },
      data: {
        receive_id: 'ou_direct_user_1',
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: 'direct reply' }),
      },
    });
    expect(sdkMocks.reply).not.toHaveBeenCalled();
  });

  it('warns with platform code/msg and falls back to im.message.create when im.message.reply fails', async () => {
    const accountId = await addConnectedAccount('feishu');
    const manager = ChannelManager.getInstance();
    const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const topicMsg = makeMessage({
      id: 'om_topic_deleted_1',
      chatId: 'oc_group_fallback',
      chatType: 'group',
      threadId: 'omt_topic_fallback',
    });

    // Case 1: platform returns non-zero code
    sdkMocks.reply.mockResolvedValueOnce({
      code: 230001,
      msg: 'message has been recalled',
    });
    const callback = manager.getResponseCallback(accountId, topicMsg);
    expect(callback).not.toBeNull();
    const res1 = await callback!.sendText('fallback after non-zero code');
    expect(res1).toEqual({ success: true, messageId: 'om_created_1' });
    expect(sdkMocks.reply).toHaveBeenCalledTimes(1);
    expect(sdkMocks.create).toHaveBeenCalledTimes(1);
    expect(sdkMocks.create).toHaveBeenCalledWith({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: 'oc_group_fallback',
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: 'fallback after non-zero code' }),
      },
    });
    const warn1 = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes('WARN') &&
        call[0].includes('thread reply failed, falling back to create') &&
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { code?: unknown; msg?: unknown }).code === 230001 &&
        (call[1] as { msg?: unknown }).msg === 'message has been recalled',
    );
    expect(warn1).toBeDefined();

    // Case 2: SDK rejects with platform error payload
    const sdkErr = Object.assign(new Error('Request failed with status code 400'), {
      response: { data: { code: 230011, msg: 'parent message not found' } },
    });
    sdkMocks.reply.mockRejectedValueOnce(sdkErr);
    const res2 = await callback!.sendText('fallback after exception');
    expect(res2).toEqual({ success: true, messageId: 'om_created_1' });
    expect(sdkMocks.reply).toHaveBeenCalledTimes(2);
    expect(sdkMocks.create).toHaveBeenCalledTimes(2);
    const warn2 = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes('WARN') &&
        call[0].includes('thread reply failed, falling back to create') &&
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { code?: unknown; msg?: unknown }).code === 230011 &&
        (call[1] as { msg?: unknown }).msg === 'parent message not found',
    );
    expect(warn2).toBeDefined();
  });

  it('keeps 1:1 p2p messages with a root-derived threadId on im.message.create for both sendText and sendErrorResponse', async () => {
    const accountId = await addConnectedAccount('feishu');
    const manager = ChannelManager.getInstance();

    const p2pQuotedMsg = makeMessage({
      id: 'om_p2p_quoted_1',
      chatId: 'oc_p2p_chat_1',
      chatType: 'p2p',
      threadId: 'om_p2p_root_1',
    });

    const callback = manager.getResponseCallback(accountId, p2pQuotedMsg);
    expect(callback).not.toBeNull();
    const sendRes = await callback!.sendText('p2p quoted answer');
    expect(sendRes).toEqual({ success: true, messageId: 'om_created_1' });

    await manager.sendErrorResponse(accountId, p2pQuotedMsg, 'upstream failure');

    expect(sdkMocks.reply).not.toHaveBeenCalled();
    expect(sdkMocks.create).toHaveBeenCalledTimes(2);
    expect(sdkMocks.create).toHaveBeenNthCalledWith(1, {
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: 'oc_p2p_chat_1',
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: 'p2p quoted answer' }),
      },
    });
    const errCall = sdkMocks.create.mock.calls[1]?.[0] as {
      params: { receive_id_type: string };
      data: { receive_id: string; msg_type: string; content: string };
    };
    expect(errCall.params).toEqual({ receive_id_type: 'chat_id' });
    expect(errCall.data.receive_id).toBe('oc_p2p_chat_1');
    expect(errCall.data.msg_type).toBe('text');
    expect(JSON.parse(errCall.data.content).text).toContain('错误:');
  });

  it('routes overlapping requests from distinct senders in separate topics back to their own inbound message via production ChannelAgentBridge', async () => {
    const accountId = await addConnectedAccount('feishu');
    const configService = {
      getSettings: () => ({ ui: { language: 'zh' } }),
    } as unknown as ConfigService;
    const bridge = new ChannelAgentBridge({ configService });
    const bindings = new Map<string, {
      messages: Array<{ role: string; content: string }>;
      startedAt: number;
      finishedAt?: number;
      release: () => void;
      answer: string;
    }>();
    const startedOrder: string[] = [];
    const inFlight = new Set<string>();
    let maxConcurrent = 0;

    let allThreeInFlightResolve!: () => void;
    const allThreeInFlight = new Promise<void>((resolve) => {
      allThreeInFlightResolve = resolve;
    });

    const cases = [
      {
        label: 'A',
        sender: { id: 'ou_alice', name: 'Alice' },
        inboundId: 'om_concurrent_in_A',
        threadId: 'omt_concurrent_A',
        prompt: '整理支付回归结果',
        answer: 'ANSWER_TOPIC_A_PAYMENTS',
      },
      {
        label: 'B',
        sender: { id: 'ou_bob', name: 'Bob' },
        inboundId: 'om_concurrent_in_B',
        threadId: 'omt_concurrent_B',
        prompt: '列出权限审批清单',
        answer: 'ANSWER_TOPIC_B_PERMISSIONS',
      },
      {
        label: 'C',
        sender: { id: 'ou_carol', name: 'Carol' },
        inboundId: 'om_concurrent_in_C',
        threadId: 'omt_concurrent_C',
        prompt: '同步灰度招募进度',
        answer: 'ANSWER_TOPIC_C_CANARY',
      },
    ] as const;

    const getOrCreateSpy = vi
      .spyOn(
        bridge as unknown as {
          getOrCreateChannelOrchestrator: (
            sessionKey: string,
            accId: string,
            msg: ChannelMessage,
          ) => Promise<unknown>;
        },
        'getOrCreateChannelOrchestrator',
      )
      .mockImplementation(async (_sessionKey, _accId, msg) => {
        const entry = cases.find((c) => c.threadId === msg.context.threadId);
        if (!entry) throw new Error(`Unexpected threadId: ${String(msg.context.threadId)}`);
        const messages: Array<{ role: string; content: string }> = [];
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const record = {
          messages,
          startedAt: 0,
          finishedAt: undefined as number | undefined,
          release,
          answer: entry.answer,
        };
        bindings.set(entry.label, record);
        return {
          getMessages: () => messages,
          sendMessage: async () => {
            record.startedAt = Date.now();
            startedOrder.push(entry.label);
            inFlight.add(entry.label);
            maxConcurrent = Math.max(maxConcurrent, inFlight.size);
            if (inFlight.size === 3) {
              allThreeInFlightResolve();
            }
            await gate;
            messages.push({ role: 'assistant', content: entry.answer });
            inFlight.delete(entry.label);
            record.finishedAt = Date.now();
          },
        };
      });

    try {
      // Tighten debounce to 20ms on the production pipeline instance so all 3 fire fast while still testing real debounce + per-sessionKey concurrency.
      const pipelineInternal = (bridge as unknown as {
        pipeline: { config: { debounceMs: number } };
      }).pipeline;
      pipelineInternal.config.debounceMs = 20;

      const handleInbound = (bridge as unknown as {
        handleChannelMessage: (accId: string, msg: ChannelMessage) => Promise<void>;
      }).handleChannelMessage.bind(bridge);

      await Promise.all(
        cases.map((c) =>
          handleInbound(accountId, {
            id: c.inboundId,
            channelId: accountId,
            sender: { ...c.sender },
            context: {
              chatId: 'oc_group_concurrent',
              chatType: 'group',
              threadId: c.threadId,
            },
            content: c.prompt,
            timestamp: Date.now(),
            ingressAuth: 'paired',
          }),
        ),
      );

      // Wait until all 3 topic turns are simultaneously in flight
      await allThreeInFlight;
      expect(maxConcurrent).toBe(3);
      expect(startedOrder).toHaveLength(3);

      // Release out of order: C finishes first, then A, then B
      bindings.get('C')!.release();
      await new Promise((r) => setTimeout(r, 20));
      bindings.get('A')!.release();
      await new Promise((r) => setTimeout(r, 20));
      bindings.get('B')!.release();

      // Wait until all 6 outbound replies (3 acks + 3 final answers) are sent
      await vi.waitFor(() => {
        expect(sdkMocks.reply).toHaveBeenCalledTimes(6);
      }, { timeout: 5000 });

      expect(sdkMocks.create).not.toHaveBeenCalled();

      const callsByTarget = new Map<string, string[]>();
      for (const [payload] of sdkMocks.reply.mock.calls as Array<[
        { path: { message_id: string }; data: { content: string; msg_type: string } },
      ]>) {
        const text = (JSON.parse(payload.data.content) as { text: string }).text;
        const list = callsByTarget.get(payload.path.message_id) ?? [];
        list.push(text);
        callsByTarget.set(payload.path.message_id, list);
      }

      for (const c of cases) {
        const texts = callsByTarget.get(c.inboundId) ?? [];
        expect(texts).toHaveLength(2);
        expect(texts[0]).toContain(`[${c.sender.name}]`);
        expect(texts[0]).toContain('收到，开始处理');
        expect(texts[1]).toContain(`[${c.sender.name}]`);
        expect(texts[1]).toContain(c.answer);
        // Verify no cross-topic leakage into this inbound target
        for (const other of cases) {
          if (other.label !== c.label) {
            expect(texts.join('\n')).not.toContain(other.answer);
          }
        }
      }
    } finally {
      getOrCreateSpy.mockRestore();
      await bridge.shutdown();
    }
  });

  it('enforces outbound allowlist on chatId before attempting im.message.reply', async () => {
    const accountId = await addConnectedAccount('feishu', ['oc_allowed_only']);
    const manager = ChannelManager.getInstance();

    const blockedTopicMsg = makeMessage({
      id: 'om_blocked_topic_1',
      chatId: 'oc_not_allowed',
      chatType: 'group',
      threadId: 'omt_blocked_thread',
    });

    const callback = manager.getResponseCallback(accountId, blockedTopicMsg);
    expect(callback).not.toBeNull();
    const res = await callback!.sendText('should not be sent');
    expect(res.success).toBe(false);
    expect(sdkMocks.reply).not.toHaveBeenCalled();
    expect(sdkMocks.create).not.toHaveBeenCalled();
  });

  async function receiveUnauthorizedTopic(platform: 'feishu' | 'lark', messageId = 'om_unauth_in_topic_1') {
    const manager = ChannelManager.getInstance();
    const account = await manager.addAccount('Test topic allowlist', platform, {
      type: platform,
      appId: 'cli_test_feishu_unauth_topic',
      appSecret: 'test-secret-placeholder',
      useWebSocket: true,
      groupAccessMode: 'allowlist',
      inboundAllowlist: [],
    });
    createdIds.push(account.id);
    await manager.connectAccount(account.id);
    expect(sdkMocks.lastEventDispatcher).not.toBeNull();

    await sdkMocks.lastEventDispatcher!.invoke({
      schema: '2.0',
      header: {
        event_id: 'evt_unauth_topic_1',
        event_type: 'im.message.receive_v1',
      },
      event: {
        sender: {
          sender_id: { open_id: 'ou_unpaired_member_1' },
          sender_type: 'user',
        },
        message: {
          message_id: messageId,
          root_id: '',
          parent_id: '',
          thread_id: 'omt_unauth_topic_1',
          create_time: '1797365227000',
          chat_id: 'oc_group_unauth_topic',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: '@_user_1 help check release items' }),
          mentions: [
            {
              key: '@_user_1',
              id: { open_id: 'ou_test_bot_1' },
              name: 'Neo Bot',
            },
          ],
        },
      },
    });
  }

  it('routes unauthorized group topic @-mention reply via im.message.reply instead of leaking to main chat', async () => {
    const stderrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await receiveUnauthorizedTopic('feishu');

    expect(sdkMocks.reply).toHaveBeenCalledTimes(1);
    expect(sdkMocks.reply).toHaveBeenCalledWith({
      path: { message_id: 'om_unauth_in_topic_1' },
      data: {
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: '未授权。请先在私聊中完成配对。' }),
      },
    });
    expect(sdkMocks.create).not.toHaveBeenCalled();

    const routeLog = stderrSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' &&
        call[0].includes('[FeishuChannel]') &&
        call[0].includes('Sending to ') &&
        typeof call[1] === 'object' &&
        call[1] !== null &&
        (call[1] as { route?: string; threadId?: string }).route === 'thread-reply' &&
        (call[1] as { threadId?: string }).threadId === 'omt_unauth_topic_1',
    );
    expect(routeLog).toBeDefined();
  });

  describe.each(['feishu', 'lark'] as const)('%s unauthorized topic', (platform) => {
    it.each(['platform error', 'exception', 'missing reply id'])(
      'never creates a main-timeline hint on %s',
      async (failure) => {
        if (failure === 'exception') {
          sdkMocks.reply.mockRejectedValueOnce(new Error('request failed'));
        } else if (failure === 'platform error') {
          sdkMocks.reply.mockResolvedValueOnce({ code: 230011, msg: 'parent message not found' });
        } else {
          sdkMocks.reply.mockResolvedValueOnce({ code: 0, data: {} });
        }

        await receiveUnauthorizedTopic(platform);

        expect(sdkMocks.reply).toHaveBeenCalledTimes(1);
        expect(sdkMocks.reply).toHaveBeenCalledWith({
          path: { message_id: 'om_unauth_in_topic_1' },
          data: {
            msg_type: 'text',
            uuid: expect.any(String),
            content: JSON.stringify({ text: '未授权。请先在私聊中完成配对。' }),
          },
        });
        expect(sdkMocks.create).not.toHaveBeenCalled();
      },
    );

    it('never creates a main-timeline hint without a reply target', async () => {
      await receiveUnauthorizedTopic(platform, ' ');
      expect(sdkMocks.reply).not.toHaveBeenCalled();
      expect(sdkMocks.create).not.toHaveBeenCalled();
    });
  });

  it('keeps unauthorized main-timeline group @-mention reply on im.message.create without calling reply', async () => {
    const manager = ChannelManager.getInstance();
    const account = await manager.addAccount('Test feishu allowlist main', 'feishu', {
      type: 'feishu',
      appId: 'cli_test_feishu_unauth_main',
      appSecret: 'test-secret-placeholder',
      useWebSocket: true,
      groupAccessMode: 'allowlist',
      inboundAllowlist: [],
    });
    createdIds.push(account.id);
    await manager.connectAccount(account.id);
    expect(sdkMocks.lastEventDispatcher).not.toBeNull();

    await sdkMocks.lastEventDispatcher!.invoke({
      schema: '2.0',
      header: {
        event_id: 'evt_unauth_main_1',
        event_type: 'im.message.receive_v1',
      },
      event: {
        sender: {
          sender_id: { open_id: 'ou_unpaired_member_2' },
          sender_type: 'user',
        },
        message: {
          message_id: 'om_unauth_in_main_1',
          root_id: '',
          parent_id: '',
          thread_id: '',
          create_time: '1797365228000',
          chat_id: 'oc_group_unauth_main',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: '@_user_1 ping main timeline' }),
          mentions: [
            {
              key: '@_user_1',
              id: { open_id: 'ou_test_bot_1' },
              name: 'Neo Bot',
            },
          ],
        },
      },
    });

    expect(sdkMocks.create).toHaveBeenCalledTimes(1);
    expect(sdkMocks.create).toHaveBeenCalledWith({
      params: { receive_id_type: 'chat_id' },
      data: {
        receive_id: 'oc_group_unauth_main',
        msg_type: 'text',
        uuid: expect.any(String),
        content: JSON.stringify({ text: '未授权。请先在私聊中完成配对。' }),
      },
    });
    expect(sdkMocks.reply).not.toHaveBeenCalled();
  });

  it('preserves thread_id when raw WebSocket topic payload has empty-string root_id', async () => {
    const manager = ChannelManager.getInstance();
    const received: ChannelMessage[] = [];
    const onMsg = (_accId: string, msg: ChannelMessage) => {
      received.push(msg);
    };
    manager.on('message', onMsg);
    try {
      const account = await manager.addAccount('Test feishu paired ws topic', 'feishu', {
        type: 'feishu',
        appId: 'cli_test_feishu_paired_ws',
        appSecret: 'test-secret-placeholder',
        useWebSocket: true,
        groupAccessMode: 'allowlist',
        inboundAllowlist: ['ou_paired_member_1'],
      });
      createdIds.push(account.id);
      await manager.connectAccount(account.id);
      expect(sdkMocks.lastEventDispatcher).not.toBeNull();

      await sdkMocks.lastEventDispatcher!.invoke({
        schema: '2.0',
        header: {
          event_id: 'evt_paired_ws_topic_1',
          event_type: 'im.message.receive_v1',
        },
        event: {
          sender: {
            sender_id: { open_id: 'ou_paired_member_1', user_id: 'Alice' },
            sender_type: 'user',
          },
          message: {
            message_id: 'om_paired_ws_topic_1',
            root_id: '',
            parent_id: '',
            thread_id: 'omt_ws_empty_root_1',
            create_time: '1797365229000',
            chat_id: 'oc_group_paired_ws',
            chat_type: 'group',
            message_type: 'text',
            content: JSON.stringify({ text: '@_user_1 checklist please' }),
            mentions: [
              {
                key: '@_user_1',
                id: { open_id: 'ou_test_bot_1' },
                name: 'Neo Bot',
              },
            ],
          },
        },
      });

      expect(received).toHaveLength(1);
      expect(received[0]!.context.threadId).toBe('omt_ws_empty_root_1');

      const callback = manager.getResponseCallback(account.id, received[0]!);
      expect(callback).not.toBeNull();
      await callback!.sendText('checklist ready');
      await manager.sendErrorResponse(account.id, received[0]!, 'transient failure');

      expect(sdkMocks.reply).toHaveBeenCalledTimes(2);
      expect(sdkMocks.create).not.toHaveBeenCalled();
    } finally {
      manager.off('message', onMsg);
    }
  });
});
