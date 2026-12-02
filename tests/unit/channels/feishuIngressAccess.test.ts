import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage, FeishuChannelConfig } from '../../../src/shared/contract/channel';
import { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import { setChannelListenResolver } from '../../../src/host/channels/channelListenRegistry';
import type { ChannelResponseCallback } from '../../../src/host/channels/channelInterface';

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getAllToolDefinitions: () => [
    { name: 'Read', permissionLevel: 'read', source: 'builtin' },
    { name: 'Bash', permissionLevel: 'execute', source: 'builtin' },
    { name: 'BrowserNavigate', permissionLevel: 'read', source: 'builtin' },
    { name: 'ComputerUse', permissionLevel: 'read', source: 'builtin' },
    { name: 'Write', permissionLevel: 'write', source: 'builtin' },
    { name: 'mcp__demo__read', permissionLevel: 'read', source: 'mcp' },
    { name: 'CronCreate', permissionLevel: 'read', source: 'builtin' },
    { name: 'delegate_task', permissionLevel: 'read', source: 'builtin' },
  ],
}));

type CapturedFeishuLog = {
  level: 'info' | 'warn';
  message: string;
  fields: Record<string, unknown> | undefined;
};

const feishuLogCaptures = vi.hoisted(() => [] as CapturedFeishuLog[]);

vi.mock('../../../src/host/services/infra/logger', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/infra/logger')>(
    '../../../src/host/services/infra/logger',
  );
  return {
    ...actual,
    createLogger: (context: string, options?: Parameters<typeof actual.createLogger>[1]) => {
      const created = actual.createLogger(context, options);
      if (context === 'FeishuChannel') {
        const originalInfo = created.info.bind(created);
        created.info = ((message: string, ...args: unknown[]) => {
          feishuLogCaptures.push({ level: 'info', message, fields: args[0] as Record<string, unknown> | undefined });
          originalInfo(message, ...args);
        }) as typeof created.info;
        const originalWarn = created.warn.bind(created);
        created.warn = ((message: string, ...args: unknown[]) => {
          feishuLogCaptures.push({ level: 'warn', message, fields: args[0] as Record<string, unknown> | undefined });
          originalWarn(message, ...args);
        }) as typeof created.warn;
      }
      return created;
    },
  };
});

type Harness = {
  handleMessageEvent(event: unknown): Promise<void>;
  botOpenId: string | null;
  client: unknown;
};

type BridgeHarness = {
  handleSyncMessage(
    accountId: string,
    message: ChannelMessage,
    orchestrator: unknown,
    attachments: undefined,
    responseCallback: ChannelResponseCallback,
  ): Promise<void>;
};

function event(options: {
  chatType: 'p2p' | 'group';
  chatId?: string;
  mentioned?: boolean;
  mentionOpenId?: string;
  id?: string;
  senderType?: string;
}): unknown {
  return {
    message: {
      message_id: options.id ?? 'om_1',
      create_time: '1800000000000',
      chat_id: options.chatId ?? 'oc_chat',
      chat_type: options.chatType,
      message_type: 'text',
      content: JSON.stringify({ text: 'hello' }),
      mentions: options.mentioned
        ? [{ key: '@Aix', id: { open_id: options.mentionOpenId ?? 'ou_bot' }, name: 'Aix' }]
        : [],
    },
    sender: {
      sender_id: { open_id: 'ou_sender', user_id: 'sender' },
      sender_type: options.senderType ?? 'user',
    },
  };
}

async function drive(
  config: Partial<FeishuChannelConfig>,
  input: unknown,
  options: { botOpenId?: string | null; botInfoResponse?: unknown } = {},
) {
  const channel = new FeishuChannel('feishu-account');
  const messages: ChannelMessage[] = [];
  const listenMessages: ChannelMessage[] = [];
  const pairings: unknown[] = [];
  const create = vi.fn(async () => ({ code: 0, data: { message_id: 'om_reply' } }));
  channel.on('message', (message: ChannelMessage) => messages.push(message));
  channel.on('listen_message', (message: ChannelMessage) => listenMessages.push(message));
  channel.on('pairing_request', (pairing: unknown) => pairings.push(pairing));
  await channel.initialize({
    type: 'feishu', appId: 'app', appSecret: 'secret', ...config,
  });
  const harness = channel as unknown as Harness;
  harness.botOpenId = options.botOpenId === undefined ? 'ou_bot' : options.botOpenId;
  harness.client = {
    im: { message: { create } },
    request: vi.fn(async () => options.botInfoResponse ?? { bot: { open_id: 'ou_bot' } }),
  };
  await harness.handleMessageEvent(input);
  return {
    messages,
    listenMessages,
    pairings,
    create,
    handle: (nextInput: unknown) => harness.handleMessageEvent(nextInput),
  };
}

describe('Feishu ingress access', () => {
  beforeEach(() => {
    feishuLogCaptures.length = 0;
  });

  afterEach(() => {
    setChannelListenResolver(undefined);
  });

  it('logs duplicate_inbound once as warn when the same message_id arrives twice', async () => {
    const input = event({ chatType: 'p2p', id: 'om_duplicate' });
    const result = await drive({ inboundAllowlist: ['ou_sender'] }, input);
    await result.handle(input);

    const duplicateWarns = feishuLogCaptures.filter((entry) =>
      entry.level === 'warn' && entry.message === 'Ignoring duplicate inbound message');
    expect(duplicateWarns).toEqual([{
      level: 'warn',
      message: 'Ignoring duplicate inbound message',
      fields: { reason: 'duplicate_inbound', messageId: 'om_duplicate' },
    }]);
  });

  it('logs bot_loop as warn for a bot sender', async () => {
    await drive({}, event({ chatType: 'p2p', id: 'om_bot_loop', senderType: 'bot' }));

    expect(feishuLogCaptures).toContainEqual({
      level: 'warn',
      message: 'Ignoring bot message to prevent loop',
      fields: { reason: 'bot_loop', messageId: 'om_bot_loop' },
    });
  });

  it('logs no_mention on the denied warn for a group message with no mentions', async () => {
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_no_mention', mentioned: false }),
    );

    const deniedWarns = feishuLogCaptures.filter((entry) =>
      entry.level === 'warn' && entry.message === '[feishu-ingress] denied');
    expect(deniedWarns).toHaveLength(1);
    expect(deniedWarns[0].fields).toMatchObject({
      reason: 'group_not_mentioned',
      mentionReason: 'no_mention',
    });
  });

  it('logs mention_other on the denied warn when a group message mentions another open_id', async () => {
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_mention_other', mentioned: true, mentionOpenId: 'ou_other' }),
    );

    const deniedWarns = feishuLogCaptures.filter((entry) =>
      entry.level === 'warn' && entry.message === '[feishu-ingress] denied');
    expect(deniedWarns).toHaveLength(1);
    expect(deniedWarns[0].fields).toMatchObject({
      reason: 'group_not_mentioned',
      mentionReason: 'mention_other',
    });
  });

  it('logs bot_open_id_unresolved when the bot info response has no open_id', async () => {
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_bot_unresolved', mentioned: true, mentionOpenId: 'ou_other' }),
      { botOpenId: null, botInfoResponse: { bot: {} } },
    );

    const deniedWarns = feishuLogCaptures.filter((entry) =>
      entry.level === 'warn' && entry.message === '[feishu-ingress] denied');
    expect(deniedWarns).toHaveLength(1);
    expect(deniedWarns[0].fields).toMatchObject({
      reason: 'group_not_mentioned',
      mentionReason: 'bot_open_id_unresolved',
    });
  });

  it('keeps the five drop reasons distinct at warn level while guest and listen stay info', async () => {
    const duplicateInput = event({ chatType: 'p2p', id: 'om_distinct_duplicate' });
    const duplicate = await drive({ inboundAllowlist: ['ou_sender'] }, duplicateInput);
    await duplicate.handle(duplicateInput);
    await drive({}, event({ chatType: 'p2p', id: 'om_distinct_bot', senderType: 'bot' }));
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_distinct_no_mention' }),
    );
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_distinct_mention_other', mentioned: true, mentionOpenId: 'ou_other' }),
    );
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_distinct_unresolved', mentioned: true, mentionOpenId: 'ou_other' }),
      { botOpenId: null, botInfoResponse: { bot: {} } },
    );
    await drive(
      { groupAccessMode: 'all_members' },
      event({ chatType: 'group', id: 'om_distinct_guest', mentioned: true }),
    );
    setChannelListenResolver(() => true);
    await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'allowlist' },
      event({ chatType: 'group', id: 'om_distinct_listen' }),
    );

    const keys = ['duplicate_inbound', 'bot_loop', 'no_mention', 'mention_other', 'bot_open_id_unresolved'];
    const entries = keys.map((key) => feishuLogCaptures.find((entry) =>
      entry.fields?.reason === key || entry.fields?.mentionReason === key));
    const actualReasons = entries.map((entry) => entry?.fields?.mentionReason ?? entry?.fields?.reason);
    expect(actualReasons).toEqual(keys);
    expect(new Set(actualReasons).size).toBe(keys.length);
    expect(entries.map((entry) => entry?.level)).toEqual(['warn', 'warn', 'warn', 'warn', 'warn']);
    expect(feishuLogCaptures).toContainEqual(expect.objectContaining({
      level: 'info',
      message: '[feishu-ingress] guest',
    }));
    expect(feishuLogCaptures).toContainEqual(expect.objectContaining({
      level: 'info',
      message: '[feishu-ingress] listen',
    }));
  });

  it('drops an unpaired direct message and emits a pairing request', async () => {
    const result = await drive({}, event({ chatType: 'p2p' }));
    expect(result.messages).toHaveLength(0);
    expect(result.pairings).toEqual([expect.objectContaining({ senderId: 'ou_sender', chatId: 'oc_chat' })]);
  });

  it('allows a paired sender into a paired session', async () => {
    const result = await drive({ inboundAllowlist: ['ou_sender'] }, event({ chatType: 'p2p' }));
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].ingressAuth).toBe('paired');
  });

  it('drops a group message that does not mention the bot', async () => {
    const result = await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'all_members' },
      event({ chatType: 'group', mentioned: false }),
    );
    expect(result.messages).toHaveLength(0);
    expect(result.listenMessages).toHaveLength(0);
  });

  it('emits a paired direct message only as message when a group listen binding exists', async () => {
    setChannelListenResolver((accountId, chatId) => accountId === 'feishu-account' && chatId === 'oc_chat');
    const result = await drive(
      { inboundAllowlist: ['ou_sender'] },
      event({ chatType: 'p2p', chatId: 'oc_p2p_direct' }),
    );
    expect(result.messages).toHaveLength(1);
    expect(result.listenMessages).toHaveLength(0);
    expect(result.messages[0]).toMatchObject({
      context: { chatType: 'p2p', chatId: 'oc_p2p_direct' },
      ingressAuth: 'paired',
      sender: { id: 'ou_sender' },
    });
  });

  it('emits an un-mentioned group message as listen_message only when a listen binding exists', async () => {
    // ② 显式绑定：未 @ 的群消息只走 listen_message，永不走 message。
    setChannelListenResolver(() => true);
    const result = await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'allowlist' },
      event({ chatType: 'group', mentioned: false, id: 'om_listen' }),
    );
    expect(result.listenMessages).toHaveLength(1);
    expect(result.messages).toHaveLength(0);
    expect(result.pairings).toHaveLength(0);
    expect(result.create).not.toHaveBeenCalled();
    const listenMessage = result.listenMessages[0];
    expect(listenMessage.id).toBe('om_listen');
    expect(listenMessage.context).toMatchObject({ chatId: 'oc_chat', chatType: 'group' });
    expect(listenMessage.content).toBe('hello');
    // 监听消息不带 auth 档：既非 paired 也非 guest。
    expect(listenMessage.ingressAuth).toBeUndefined();
  });

  it('resolves the listen binding per (accountId, chatId)', async () => {
    setChannelListenResolver((accountId, chatId) => accountId === 'feishu-account' && chatId === 'oc_chat');
    const otherChat = JSON.parse(JSON.stringify(event({ chatType: 'group', mentioned: false, id: 'om_other' })));
    otherChat.message.chat_id = 'oc_other';
    const miss = await drive({ groupAccessMode: 'allowlist' }, otherChat);
    expect(miss.listenMessages).toHaveLength(0);
    expect(miss.messages).toHaveLength(0);
  });

  it('keeps denying un-mentioned messages in a disabled group even with a listen binding', async () => {
    setChannelListenResolver(() => true);
    const result = await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'disabled' },
      event({ chatType: 'group', mentioned: false, id: 'om_disabled_listen' }),
    );
    expect(result.messages).toHaveLength(0);
    expect(result.listenMessages).toHaveLength(0);
  });

  it('still emits message (not listen_message) for an @-mentioned group message with a listen binding present', async () => {
    setChannelListenResolver(() => true);
    const result = await drive(
      { inboundAllowlist: ['ou_sender'] },
      event({ chatType: 'group', mentioned: true, id: 'om_mentioned' }),
    );
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0].ingressAuth).toBe('paired');
    expect(result.listenMessages).toHaveLength(0);
  });

  it('enforces disabled and allowlist group modes', async () => {
    const disabled = await drive(
      { inboundAllowlist: ['ou_sender'], groupAccessMode: 'disabled' },
      event({ chatType: 'group', mentioned: true, id: 'om_disabled' }),
    );
    const allowlist = await drive(
      { groupAccessMode: 'allowlist', inboundLocale: 'en-US' },
      event({ chatType: 'group', mentioned: true, id: 'om_allowlist' }),
    );
    expect(disabled.messages).toHaveLength(0);
    expect(allowlist.messages).toHaveLength(0);
    expect(allowlist.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ content: expect.stringContaining('Unauthorized') }),
    }));
  });

  it('routes all_members through a guest session with a physically cropped tool table', async () => {
    const allMembers = await drive(
      { groupAccessMode: 'all_members' },
      event({ chatType: 'group', mentioned: true, id: 'om_guest' }),
    );

    let allowedToolNames: string[] | undefined;
    const orchestrator = {
      getMessages: vi.fn()
        .mockReturnValueOnce([])
        .mockReturnValueOnce([{ role: 'assistant', content: 'done' }]),
      sendMessage: vi.fn(async (
        _content: string,
        _attachments: unknown,
        options: { allowedToolNames?: string[] } | undefined,
      ) => { allowedToolNames = options?.allowedToolNames; }),
    };
    const bridge = new ChannelAgentBridge({ configService: {} as never }) as unknown as BridgeHarness;
    await bridge.handleSyncMessage(
      'feishu-account',
      allMembers.messages[0],
      orchestrator,
      undefined,
      { sendText: vi.fn(async () => ({ success: true })) },
    );
    expect(allMembers.messages).toHaveLength(1);
    expect(allowedToolNames).toEqual(['Read']);
    expect(allMembers.messages[0].ingressAuth).toBe('guest');
  });
});
