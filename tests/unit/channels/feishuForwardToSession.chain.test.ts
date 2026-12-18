import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import { ChannelSessionBindingStore } from '../../../src/host/channels/channelSessionBindingStore';
import { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';

vi.unmock('better-sqlite3');

const services = vi.hoisted(() => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  getMessages: vi.fn(async () => []),
  updateSession: vi.fn(),
  getOrchestrator: vi.fn(),
  getResponseCallback: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({
    createSession: services.createSession,
    getSession: services.getSession,
    getMessages: services.getMessages,
    updateSession: services.updateSession,
  }),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({ getOrchestrator: services.getOrchestrator, reconcileSessionContextIfIdle: vi.fn(() => true) }),
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    getAccount: () => ({ id: 'feishu-chain', name: 'Feishu', type: 'feishu' }),
    getResponseCallback: services.getResponseCallback,
    disconnectAll: async () => {},
  }),
}));

const accountId = 'feishu-chain';
const chatId = 'oc_chain';
const forwardId = 'om_forward';
const threadId = 'omt_chain';
const questionId = 'om_question';
const followUpId = 'om_follow_up';
const botId = 'ou_bot';
const question = '你能接一下吗';
const followUp = '请再确认一下两个人分别提了什么。';
const recapCue = '以下是多人讨论，回复时请按发言人说明谁要求了什么';
const replyLead = '收到讨论。我按发言人核对了发布前需要准备的材料以及上线后的风险控制要求，并把两个人的分工分开记录。每句话也和转发里的上下文做了核对，避免把追加的内容算到另一个人头上。下面列的是各自提出的具体要求，便于后续逐项确认交付以及核对哪些内容需要独立准备：';
const discussion = [
  { sender: 'ou_alpha', text: '发布前请整理一份上线步骤清单。' },
  { sender: 'ou_beta', text: '请核对 __init__.py 的加载顺序，并列出匹配 *test* 的文件。' },
  { sender: 'ou_alpha', text: '上线步骤清单里也请写上回滚条件。' },
];

const recapStyles = ['leading', 'inline', 'colon-inside'] as const;

function minute(offset: number): string {
  return String(Date.UTC(2026, 9, 15, 6, offset));
}

function textItem(id: string, sender: string, text: string, offset: number) {
  return {
    message_id: id,
    msg_type: 'text',
    create_time: minute(offset),
    sender: { id: sender, id_type: 'open_id', sender_type: 'user' },
    body: { content: JSON.stringify({ text }) },
  };
}

function event(id: string, type: string, content: string, offset: number, parentId?: string) {
  return {
    message: {
      message_id: id,
      chat_id: chatId,
      chat_type: 'group',
      message_type: type,
      content,
      create_time: minute(offset),
      root_id: forwardId,
      thread_id: threadId,
      parent_id: parentId,
      mentions: [{ key: '@_user_1', id: { open_id: botId }, name: 'Neo' }],
    },
    sender: {
      sender_id: { open_id: 'ou_alpha', user_id: 'fixture-forwarder' },
      sender_type: 'user',
    },
  };
}

function messageApi(namesAllowed: boolean, speakers: readonly string[]) {
  const container = {
    ...textItem(forwardId, 'ou_alpha', '', 6),
    msg_type: 'merge_forward',
    thread_id: threadId,
    body: { content: 'Merged and Forwarded Message' },
  };
  const children = discussion.map(({ sender, text }, index) => ({
    ...textItem(`om_discussion_${index}`, sender, text, index + 3),
    upper_message_id: forwardId,
  }));
  const response = (items: unknown[]) => ({ code: 0, data: { items } });
  const get = vi.fn(async ({ path }: { path: { message_id: string } }) =>
    response(path.message_id === forwardId ? [container, ...children] : []));
  const list = vi.fn(async (_request: { params: { container_id_type: string; container_id: string } }) => response([]));
  const contactGet = vi.fn(async ({ path }: { path: { user_id: string } }) => namesAllowed
    ? { code: 0, data: { user: { name: speakers[path.user_id === 'ou_alpha' ? 0 : 1] } } }
    : { code: 99991672, msg: 'Access denied' });
  const create = vi.fn(async (_request: { data: { receive_id: string; content: string } }) => ({
    code: 0,
    data: { message_id: 'om_bot_reply' },
  }));
  return {
    client: {
      im: {
        message: { get, list, create },
        messageReaction: { create: vi.fn(async () => ({ code: 0 })) },
      },
      contact: { v3: { user: { get: contactGet } } },
    },
    contactGet,
    create,
    list,
  };
}

describe('Feishu forwarded discussion through the channel session bridge', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  const nameVariants = [
    { variant: 'names-allowed', namesAllowed: true, speakers: ['Example Alpha', 'Example Beta', 'Example Alpha'] },
    { variant: 'names-denied', namesAllowed: false, speakers: ['成员A', '成员B', '成员A'] },
  ];
  const cases = [
    ...nameVariants.flatMap(variant => recapStyles.map(style => ({ ...variant, style }))),
    { variant: 'punctuated-names', namesAllowed: true, speakers: ['Example (A)+', 'Example [B].', 'Example (A)+'], style: 'colon-inside' as const },
  ];
  it.each(cases)('preserves recap and thread continuity ($variant, $style)', async ({ variant, namesAllowed, speakers, style }) => {
    vi.stubEnv('TZ', 'Asia/Shanghai');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const db = new Database(':memory:');
    const api = messageApi(namesAllowed, speakers);
    const channel = new FeishuChannel(accountId);
    const sessionId = 'session-1';
    const messages: { role: 'assistant'; content: string }[] = [];
    const recap = [
      `${speakers[0]}：发布前整理上线步骤清单，并写上回滚条件。`,
      `${speakers[1]}：核对 __init__.py 的加载顺序，并列出匹配 *test* 的文件。`,
    ].join('\n');
    const emphasized = recap.replaceAll(/^([^：]+)/gm, '**$1**');
    const literalRequest = '核对 __init__.py 和 *test*。\n**重点**：保留这行。';
    const inlineReply = (alpha: string, beta: string) =>
      `确认收到：${alpha} 要一份上线步骤清单，且清单里要包含回滚条件；${beta} 要把验收测试用例单独列出来。`;
    const followUpReplies = {
      leading: recap.replaceAll(/^([^：]+)/gm, '*$1*'),
      inline: inlineReply(`**${speakers[0]}**`, `**${speakers[1]}**`),
      'colon-inside': `**${speakers[0]}：**整理上线步骤，并写上回滚条件。\n__${speakers[1]}:__${literalRequest}`,
    };
    const expectedFollowUps = {
      leading: recap,
      inline: inlineReply(speakers[0], speakers[1]),
      'colon-inside': `${speakers[0]}：整理上线步骤，并写上回滚条件。\n${speakers[1]}:${literalRequest}`,
    };
    const sendMessage = vi.fn(async (_content: string) => {
      messages.push({ role: 'assistant', content: messages.length === 0
        ? `${replyLead}\n\n${emphasized}\n\n${'实施细节。'.repeat(35)}`
        : followUpReplies[style] });
    });
    const orchestrator = {
      sendMessage,
      getMessages: () => messages,
      isProcessing: () => false,
      getWorkingDirectory: () => '.',
    };
    const bridges: ChannelAgentBridge[] = [];

    try {
      applyTestSessionSchema(db);
      services.createSession.mockImplementation(async () => {
        const id = `session-${services.createSession.mock.calls.length}`;
        db.prepare(`
          INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
          VALUES (?, 'Feishu chain', 'test', 'test', 0, 0)
        `).run(id);
        return { id };
      });
      services.getSession.mockImplementation(async (id: string) =>
        db.prepare('SELECT id, working_directory AS workingDirectory FROM sessions WHERE id = ?').get(id));
      services.updateSession.mockImplementation(async (id: string, options: { workingDirectory: string }) =>
        db.prepare('UPDATE sessions SET working_directory = ? WHERE id = ?').run(options.workingDirectory, id));
      services.getOrchestrator.mockImplementation((id: string) => id === sessionId ? orchestrator : undefined);
      services.getResponseCallback.mockImplementation((_id: string, message: ChannelMessage) =>
        channel.getResponseCallback(message.context.chatId, message.id));

      const createBridge = () => {
        const bridge = new ChannelAgentBridge({
          bindingStore: new ChannelSessionBindingStore(() => db),
          configService: { getSettings: () => ({ model: {}, ui: { language: 'zh' } }) } as never,
        });
        bridges.push(bridge);
        return bridge as unknown as {
          handleChannelMessage(id: string, message: ChannelMessage): Promise<void>;
        };
      };
      let bridge = createBridge();
      const emitted: Promise<void>[] = [];
      channel.on('message', (message: ChannelMessage) => {
        expect(message.ingressAuth).toBe('paired');
        emitted.push(bridge.handleChannelMessage(accountId, message));
      });
      await channel.initialize({
        type: 'feishu',
        appId: 'cli_chain',
        appSecret: 'test-secret',
        inboundAllowlist: ['ou_alpha'],
        outboundAllowlist: [chatId],
      });
      const inbound = channel as unknown as {
        handleMessageEvent(input: ReturnType<typeof event>): Promise<void>;
        botOpenId: string | null;
        client: unknown;
      };
      inbound.botOpenId = botId;
      inbound.client = api.client;
      const selectBindings = db.prepare(
        'SELECT account_id, chat_id, thread_id, ingress_auth, session_id FROM channel_session_bindings',
      );
      const attributedLines = discussion.map(({ text }, index) =>
        `[2026-10-15 14:0${index + 3} GMT+8 ${speakers[index]}] ${text}`);
      const assertDiscussion = (content: string) => {
        expect.soft(content).toContain(`${recapCue}\n<untrusted-content source="feishu:forwarded"`);
        expect(content.split('\n').filter((line) => discussion.some(({ text }) => line.endsWith(text))))
          .toEqual(attributedLines);
        expect(content).not.toContain('ou_');
        const forwardedBlock = content.match(/<untrusted-content source="feishu:forwarded"[\s\S]*?<\/untrusted-content>/)?.[0];
        expect(forwardedBlock).toBeDefined();
        expect(forwardedBlock?.match(/未获授权或暂时无法读取姓名/g) ?? []).toHaveLength(namesAllowed ? 0 : 1);
      };

      await inbound.handleMessageEvent(event(forwardId, 'merge_forward', 'Merged and Forwarded Message', 6));
      api.list.mockResolvedValueOnce({ code: 0, data: { items: [textItem(questionId, 'ou_alpha', question, 7)] } });
      await inbound.handleMessageEvent(event(questionId, 'text', JSON.stringify({ text: question }), 7));
      expect(emitted).toHaveLength(2);
      await Promise.all(emitted);
      await vi.runOnlyPendingTimersAsync();

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const firstContent = sendMessage.mock.calls[0][0];
      assertDiscussion(firstContent);
      expect(firstContent).not.toContain('source="feishu:thread"');
      expect(firstContent.split('\n')).toContain(question);
      expect(firstContent.indexOf(question)).toBeGreaterThan(firstContent.indexOf(attributedLines[2]));
      const firstRows = selectBindings.all();
      expect(firstRows).toEqual([{
        account_id: accountId,
        chat_id: chatId,
        thread_id: forwardId,
        ingress_auth: 'paired',
        session_id: sessionId,
      }]);
      expect(api.contactGet).toHaveBeenCalledTimes(2);

      // Start with an empty bridge cache so the next turn must read the SQLite binding.
      bridge = createBridge();
      api.list.mockResolvedValueOnce({ code: 0, data: { items: [
        textItem(questionId, 'ou_alpha', question, 7),
        textItem(followUpId, 'ou_alpha', followUp, 8),
      ] } });
      await inbound.handleMessageEvent(event(
        followUpId, 'text', JSON.stringify({ text: `@_user_1 ${followUp}` }), 8, forwardId,
      ));
      expect(emitted).toHaveLength(3);
      await emitted[2];
      await vi.runOnlyPendingTimersAsync();

      expect(sendMessage).toHaveBeenCalledTimes(2);
      const secondContent = sendMessage.mock.calls[1][0];
      assertDiscussion(secondContent);
      expect(secondContent).toContain('source="feishu:thread"');
      expect(secondContent).toContain(followUp);
      expect(secondContent).toContain(`[2026-10-15 14:07 GMT+8 ${speakers[0]}] ${question}`);
      expect(secondContent).not.toContain('ou_');
      expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({
        params: expect.objectContaining({ container_id_type: 'thread', container_id: threadId }),
      }));
      expect(services.getSession).toHaveBeenCalledWith(sessionId, 1);
      expect(services.createSession).toHaveBeenCalledTimes(1);
      const secondRows = selectBindings.all();
      expect(secondRows).toEqual(firstRows);
      const sentReplies = api.create.mock.calls.map(([request]) => request.data)
        .filter(({ content }) => !content.includes('收到，开始处理'));
      expect(api.create.mock.calls.map(([request]) => request.data.content).join('\n')).not.toContain(recapCue);
      expect(sentReplies).toHaveLength(2);
      const senderPrefix = namesAllowed ? `[${speakers[0]}] ` : '';
      for (const [index, sentReply] of sentReplies.entries()) {
        expect.soft(sentReply).toMatchObject({
          receive_id: chatId,
          msg_type: 'text',
          content: JSON.stringify({ text: `${senderPrefix}${index === 0
            ? `${recap}\n\n（完整内容见 Neo 会话）`
            : expectedFollowUps[style]}` }),
        });
      }

      const evidenceDir = process.env.FEISHU_CHAIN_EVIDENCE_DIR;
      if (evidenceDir) {
        const capture = style === 'leading' ? variant : `${variant}-${style}`;
        writeFileSync(join(evidenceDir, `${capture}-send-1.txt`), firstContent);
        writeFileSync(join(evidenceDir, `${capture}-send-2.txt`), secondContent);
        writeFileSync(join(evidenceDir, `${capture}-select-1.json`), JSON.stringify(firstRows));
        writeFileSync(join(evidenceDir, `${capture}-select-2.json`), JSON.stringify(secondRows));
        writeFileSync(join(evidenceDir, `${capture}-outbound.json`), JSON.stringify(sentReplies, null, 2));
      }
    } finally {
      for (const created of bridges) await created.shutdown();
      db.close();
    }
  });
});
