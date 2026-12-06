// ============================================================================
// 飞书 @ 占位键不外露（N-FIX-PARKED-APPROVAL-CHANNEL-WRITE-VOIDED-ON-RESTART-FU1 r2）
// ----------------------------------------------------------------------------
// 真飞书群里「@Neo 新建 weekly.md …」到达时正文是 `@_user_1 新建 weekly.md …`：占位键一路
// 进了审批卡任务名（`@_user_1 新建 weekly.…`）、审批引用与开跑回执（`收到，开始处理：@_user_1 …`）。
// 入站组装（assembleFeishuInbound）是这些下游的共同来源，这里钉住它产出的正文。
// ============================================================================
import { describe, expect, it, vi } from 'vitest';
import type { ChannelMessage, FeishuChannelConfig } from '../../../src/shared/contract/channel';
import { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getAllToolDefinitions: () => [],
}));

const BOT_MENTION = { key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Neo 测试' };

function groupEvent(options: {
  id: string;
  messageType?: 'text' | 'post';
  content: unknown;
  mentions?: Array<{ key: string; id: { open_id: string }; name: string }>;
  parentId?: string;
}): unknown {
  return {
    message: {
      message_id: options.id,
      create_time: String(Date.UTC(2026, 11, 2, 8, 0)),
      chat_id: 'oc_chat',
      chat_type: 'group',
      message_type: options.messageType ?? 'text',
      content: JSON.stringify(options.content),
      mentions: options.mentions ?? [BOT_MENTION],
      parent_id: options.parentId,
    },
    sender: {
      sender_id: { open_id: 'ou_sender', user_id: 'sender' },
      sender_type: 'user',
    },
  };
}

async function drive(input: unknown, get?: ReturnType<typeof vi.fn>): Promise<ChannelMessage[]> {
  const channel = new FeishuChannel('feishu-mention-account');
  const messages: ChannelMessage[] = [];
  channel.on('message', (message: ChannelMessage) => messages.push(message));
  await channel.initialize({
    type: 'feishu', appId: 'cli_app', appSecret: 'secret', inboundAllowlist: ['ou_sender'],
  } satisfies Partial<FeishuChannelConfig> as FeishuChannelConfig);
  const harness = channel as unknown as {
    handleMessageEvent(event: unknown): Promise<void>;
    botOpenId: string | null;
    client: unknown;
  };
  harness.botOpenId = 'ou_bot';
  harness.client = {
    im: { message: { create: vi.fn(async () => ({ code: 0, data: { message_id: 'om_reply' } })), ...(get ? { get } : {}) } },
    contact: { v3: { user: { get: vi.fn(async () => ({ code: 0, data: { user: { name: '王五' } } })) } } },
    request: vi.fn(async () => ({ bot: { open_id: 'ou_bot' } })),
  };
  await harness.handleMessageEvent(input);
  return messages;
}

describe('Feishu mention placeholders never reach the task name, approval quote or ack', () => {
  it('drops the bot mention from the request text and the start acknowledgment', async () => {
    const [message] = await drive(groupEvent({
      id: 'om_weekly',
      content: { text: '@_user_1 新建 weekly.md 写三条要点：完成周报、核对数据、安排下周计划。' },
    }));
    expect(message.content).toBe('新建 weekly.md 写三条要点：完成周报、核对数据、安排下周计划。');

    const sendText = vi.fn(async () => ({ success: true }));
    const bridge = new ChannelAgentBridge({ configService: {} as never }) as unknown as {
      handleSyncMessage(
        accountId: string, message: ChannelMessage, orchestrator: unknown,
        attachments: undefined, callback: { sendText: typeof sendText },
      ): Promise<boolean>;
    };
    await bridge.handleSyncMessage('feishu-mention-account', message, {
      getMessages: vi.fn().mockReturnValueOnce([]).mockReturnValueOnce([{ role: 'assistant', content: 'done' }]),
      sendMessage: vi.fn(async () => undefined),
    }, undefined, { sendText });
    const ack = String((sendText.mock.calls[0] as unknown[])[0]);
    expect(ack).toContain('收到，开始处理：新建 weekly.md');
    expect(ack).not.toMatch(/@_user_|@_all/);
  });

  it('names other mentioned people and drops placeholders it cannot resolve', async () => {
    const [message] = await drive(groupEvent({
      id: 'om_people',
      content: { text: '@_user_1 请把 @_user_2 和 @_user_10 的周报合并，抄送 @_user_3 @_all' },
      mentions: [
        BOT_MENTION,
        { key: '@_user_2', id: { open_id: 'ou_zhang' }, name: '张三' },
        { key: '@_user_10', id: { open_id: 'ou_li' }, name: '李四' },
      ],
    }));
    expect(message.content).toBe('请把 @张三 和 @李四 的周报合并，抄送');
  });

  it('keeps a readable @name when the message only mentions the bot', async () => {
    const [message] = await drive(groupEvent({ id: 'om_only', content: { text: '@_user_1' } }));
    expect(message.content).toBe('@Neo 测试');
  });

  it('drops the bot at-element from a rich-text (post) request', async () => {
    const [message] = await drive(groupEvent({
      id: 'om_post',
      messageType: 'post',
      content: { title: '', content: [[
        { tag: 'at', user_id: '@_user_1', user_name: 'Neo 测试' },
        { tag: 'text', text: ' 新建 weekly.md 写三条要点' },
      ]] },
    }));
    expect(message.content).toBe('新建 weekly.md 写三条要点');
  });

  it('resolves placeholders inside a quoted parent read from the message API', async () => {
    const get = vi.fn(async () => ({
      code: 0,
      data: { items: [{
        message_id: 'om_parent',
        msg_type: 'text',
        create_time: String(Date.UTC(2026, 11, 2, 7, 0)),
        deleted: false,
        sender: { id: 'ou_wang', id_type: 'open_id', sender_type: 'user' },
        body: { content: JSON.stringify({ text: '@_user_1 周报模板在这里' }) },
        mentions: [{ key: '@_user_1', id: 'ou_zhao', id_type: 'open_id', name: '赵六' }],
      }] },
    }));
    const [message] = await drive(groupEvent({
      id: 'om_reply_quote',
      content: { text: '@_user_1 按这个写' },
      parentId: 'om_parent',
    }), get);
    expect(message.content.startsWith('按这个写')).toBe(true);
    expect(message.content).toContain('@赵六 周报模板在这里');
    expect(message.content).not.toMatch(/@_user_/);
  });
});
