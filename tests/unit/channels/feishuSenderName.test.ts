import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage, FeishuChannelConfig } from '../../../src/shared/contract';
import {
  FEISHU_CONTACT_CACHE_TTL_MS,
  FEISHU_CONTACT_LOOKUP_TIMEOUT_MS,
  FEISHU_CONTACT_MISS_TTL_MS,
} from '../../../src/shared/constants/feishu';
import { withSenderAttribution } from '../../../src/host/channels/channelAgentBridge';
import { setChannelListenResolver } from '../../../src/host/channels/channelListenRegistry';
import { FeishuChannel } from '../../../src/host/channels/feishu/feishuChannel';
import { resolveFeishuSenderName } from '../../../src/host/channels/feishu/feishuSenderName';

const ACCOUNT_ID = 'feishu-sender-name-test';

afterEach(() => {
  vi.useRealTimers();
});

interface WebhookHarnessOptions {
  config?: Partial<FeishuChannelConfig>;
  contactGet?: ReturnType<typeof vi.fn>;
  chatMembersGet?: ReturnType<typeof vi.fn>;
}

async function withWebhookHarness(
  options: WebhookHarnessOptions,
  run: (ctx: {
    messages: ChannelMessage[];
    listenMessages: ChannelMessage[];
    create: ReturnType<typeof vi.fn>;
    post: (event: unknown, eventId: string) => Promise<void>;
  }) => Promise<void>,
) {
  const channel = new FeishuChannel(ACCOUNT_ID);
  const messages: ChannelMessage[] = [];
  const listenMessages: ChannelMessage[] = [];
  channel.on('message', (message: ChannelMessage) => messages.push(message));
  channel.on('listen_message', (message: ChannelMessage) => listenMessages.push(message));

  await channel.initialize({
    type: 'feishu',
    appId: 'cli_sender_test',
    appSecret: 'secret',
    webhookHost: '127.0.0.1',
    webhookPort: 0,
    inboundAllowlist: [
      'ou_contact',
      'ou_member',
      'ou_only_open',
      'ou_with_uid',
      'ou_bad_name',
      'ou_nick',
      'ou_uid_match',
      'ou_p2p',
      'ou_listen',
    ],
    groupAccessMode: 'allowlist',
    ...options.config,
  });

  const create = vi.fn(async () => ({ code: 0, data: { message_id: 'om_reply' } }));
  const harness = channel as unknown as {
    botOpenId: string | null;
    client: unknown;
    webhookServer: Server | null;
  };
  harness.botOpenId = 'ou_bot';
  harness.client = {
    im: {
      message: {
        create,
      },
      chatMembers: options.chatMembersGet ? { get: options.chatMembersGet } : {},
    },
    contact: {
      v3: {
        user: options.contactGet ? { get: options.contactGet } : {},
      },
    },
  };

  await channel.connect();
  try {
    const address = harness.webhookServer?.address() as AddressInfo;
    const post = async (event: unknown, eventId: string) => {
      const response = await fetch(`http://127.0.0.1:${address.port}/webhook/feishu`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          header: { event_type: 'im.message.receive_v1', event_id: eventId },
          event,
        }),
      });
      expect(response.status).toBe(200);
    };
    await run({ messages, listenMessages, create, post });
  } finally {
    await channel.disconnect();
  }
}

function makeInboundEvent(options: {
  messageId: string;
  chatId?: string;
  chatType: 'p2p' | 'group';
  openId: string;
  userId?: string;
  mentioned?: boolean;
}) {
  return {
    message: {
      message_id: options.messageId,
      create_time: String(Date.UTC(2026, 10, 1, 9, 0)),
      chat_id: options.chatId ?? 'oc_group_1',
      chat_type: options.chatType,
      message_type: 'text',
      content: JSON.stringify({ text: options.mentioned ? '@_user_1 hello' : 'hello' }),
      mentions: options.mentioned
        ? [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Neo' }]
        : [],
    },
    sender: {
      sender_id: {
        open_id: options.openId,
        ...(options.userId !== undefined ? { user_id: options.userId } : {}),
      },
      sender_type: 'user',
    },
  };
}

describe('Feishu sender display name resolution via webhook entry', () => {
  it('uses contact name when resolvable and does not call chatMembers.get', async () => {
    const contactGet = vi.fn(async () => ({
      code: 0,
      data: { user: { name: 'Example Alpha' } },
    }));
    const chatMembersGet = vi.fn();

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_contact',
        chatType: 'group',
        openId: 'ou_contact',
        userId: 'u_raw_contact',
        mentioned: true,
      }), 'evt_contact');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.id).toBe('ou_contact');
      expect(messages[0].sender.name).toBe('Example Alpha');

      const reply = withSenderAttribution(messages[0], 'Summary ready.');
      expect(reply).toBe('[Example Alpha] Summary ready.');
      expect(reply).not.toContain('ou_');
      expect(reply).not.toContain('on_');
      expect(reply).not.toContain('u_raw_contact');
      expect(chatMembersGet).not.toHaveBeenCalled();
    });
  });

  it('falls back to paged chatMembers.get when contact lookup returns empty name', async () => {
    const contactGet = vi.fn(async () => ({
      code: 0,
      data: { user: { name: '' } },
    }));
    const chatMembersGet = vi.fn(async ({ params }: { params: { page_token?: string } }) => {
      if (!params.page_token) {
        return {
          code: 0,
          data: {
            items: [{ member_id: 'ou_other', name: 'Other Member' }],
            has_more: true,
            page_token: 'page_2',
          },
        };
      }
      return {
        code: 0,
        data: {
          items: [{ member_id: 'ou_member', name: 'Group Display' }],
          has_more: false,
        },
      };
    });

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_member_1',
        chatType: 'group',
        openId: 'ou_member',
        userId: 'u_raw_member',
        mentioned: true,
      }), 'evt_member_1');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.id).toBe('ou_member');
      expect(messages[0].sender.name).toBe('Group Display');

      const reply = withSenderAttribution(messages[0], 'On it.');
      expect(reply).toBe('[Group Display] On it.');
      expect(reply).not.toContain('ou_');
      expect(reply).not.toContain('on_');
      expect(reply).not.toContain('u_raw_member');
      expect(chatMembersGet).toHaveBeenCalledTimes(2);
      expect(chatMembersGet).toHaveBeenNthCalledWith(1, expect.objectContaining({
        path: { chat_id: 'oc_group_1' },
        params: expect.objectContaining({ member_id_type: 'open_id' }),
      }));

      // Second message from the same member hits the chat member cache.
      await post(makeInboundEvent({
        messageId: 'om_member_2',
        chatType: 'group',
        openId: 'ou_member',
        mentioned: true,
      }), 'evt_member_2');
      expect(messages).toHaveLength(2);
      expect(messages[1].sender.name).toBe('Group Display');
      expect(chatMembersGet).toHaveBeenCalledTimes(2);
    });
  });

  it('produces no prefix when only open_id is present and both lookups are empty', async () => {
    const contactGet = vi.fn(async () => ({ code: 0, data: { user: {} } }));
    const chatMembersGet = vi.fn(async () => ({ code: 0, data: { items: [], has_more: false } }));

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_only_open',
        chatType: 'group',
        openId: 'ou_only_open',
        mentioned: true,
      }), 'evt_only_open');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.id).toBe('ou_only_open');
      expect(messages[0].sender.name).toBe('');

      const reply = withSenderAttribution(messages[0], 'Here is the answer.');
      expect(reply).toBe('Here is the answer.');
      expect(reply).not.toContain('ou_');
      expect(reply).not.toContain('on_');
    });
  });

  it('produces no prefix when user_id is present and both lookups are empty', async () => {
    const contactGet = vi.fn(async () => ({ code: 99991672, msg: 'Access denied' }));
    const chatMembersGet = vi.fn(async () => ({ code: 0, data: { items: [], has_more: false } }));

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_with_uid',
        chatType: 'group',
        openId: 'ou_with_uid',
        userId: 'u_machine_8812',
        mentioned: true,
      }), 'evt_with_uid');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.id).toBe('ou_with_uid');
      expect(messages[0].sender.name).toBe('');

      const reply = withSenderAttribution(messages[0], 'Here is the answer.');
      expect(reply).toBe('Here is the answer.');
      expect(reply).not.toContain('ou_');
      expect(reply).not.toContain('on_');
      expect(reply).not.toContain('u_machine_8812');
    });
  });

  it('rejects machine-id-like names starting with ou_ or on_', async () => {
    const contactGet = vi.fn(async () => ({ code: 0, data: { user: { name: 'ou_fake_name' } } }));
    const chatMembersGet = vi.fn(async () => ({
      code: 0,
      data: { items: [{ member_id: 'ou_bad_name', name: 'on_union_fake' }], has_more: false },
    }));

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_bad_name',
        chatType: 'group',
        openId: 'ou_bad_name',
        userId: 'u_bad_name',
        mentioned: true,
      }), 'evt_bad_name');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.name).toBe('');

      const reply = withSenderAttribution(messages[0], 'Clean answer.');
      expect(reply).toBe('Clean answer.');
      expect(reply).not.toContain('ou_');
      expect(reply).not.toContain('on_');
      expect(reply).not.toContain('u_bad_name');
    });
  });

  it('keeps p2p replies unprefixed without falling back to ids or calling lookup APIs', async () => {
    const contactGet = vi.fn(async () => ({ code: 0, data: { user: { name: 'Private User' } } }));
    const chatMembersGet = vi.fn();

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_p2p',
        chatType: 'p2p',
        openId: 'ou_p2p',
        userId: 'u_p2p_raw',
      }), 'evt_p2p');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.id).toBe('ou_p2p');
      expect(messages[0].sender.name).toBe('');

      const reply = withSenderAttribution(messages[0], 'Direct reply.');
      expect(reply).toBe('Direct reply.');
      expect(reply).not.toContain('ou_');
      expect(reply).not.toContain('on_');
      expect(reply).not.toContain('u_p2p_raw');
      expect(contactGet).not.toHaveBeenCalled();
      expect(chatMembersGet).not.toHaveBeenCalled();
    });
  });

  it('resolves sender name on the listen_message path without falling back to ids', async () => {
    const chatId = 'oc_listen_group';
    setChannelListenResolver((accountId, incomingChatId) => accountId === ACCOUNT_ID && incomingChatId === chatId);
    try {
      const contactGet = vi.fn(async () => ({ code: 0, data: { user: {} } }));
      const chatMembersGet = vi.fn(async () => ({
        code: 0,
        data: {
          items: [{ member_id: 'ou_listen', name: 'Listen Member' }],
          has_more: false,
        },
      }));

      await withWebhookHarness({ contactGet, chatMembersGet }, async ({ listenMessages, post }) => {
        await post(makeInboundEvent({
          messageId: 'om_listen_1',
          chatId,
          chatType: 'group',
          openId: 'ou_listen',
          userId: 'u_listen_raw',
          mentioned: false,
        }), 'evt_listen_1');

        expect(listenMessages).toHaveLength(1);
        expect(listenMessages[0].sender.id).toBe('ou_listen');
        expect(listenMessages[0].sender.name).toBe('Listen Member');
      });
    } finally {
      setChannelListenResolver(undefined);
    }
  });

  it('expires member-list hit and miss caches per TTL and handles errors/timeouts without throwing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const contactGet = vi.fn(async () => ({ code: 99991672, msg: 'Access denied' }));
    let fail = true;
    const chatMembersGet = vi.fn(async () => {
      if (fail) throw new Error('network down');
      return {
        code: 0,
        data: { items: [{ member_id: 'ou_member', name: 'Recovered Name' }], has_more: false },
      };
    });

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_err_1',
        chatType: 'group',
        openId: 'ou_member',
        mentioned: true,
      }), 'evt_err_1');
      expect(messages[0].sender.name).toBe('');
      expect(chatMembersGet).toHaveBeenCalledTimes(1);

      // Negative cache suppresses immediate re-fetch.
      await post(makeInboundEvent({
        messageId: 'om_err_2',
        chatType: 'group',
        openId: 'ou_member',
        mentioned: true,
      }), 'evt_err_2');
      expect(messages[1].sender.name).toBe('');
      expect(chatMembersGet).toHaveBeenCalledTimes(1);

      // After miss TTL expires, re-fetch succeeds and caches for hit TTL.
      fail = false;
      vi.setSystemTime(Date.now() + FEISHU_CONTACT_MISS_TTL_MS + 1);
      await post(makeInboundEvent({
        messageId: 'om_ok_1',
        chatType: 'group',
        openId: 'ou_member',
        mentioned: true,
      }), 'evt_ok_1');
      expect(messages[2].sender.name).toBe('Recovered Name');
      expect(chatMembersGet).toHaveBeenCalledTimes(2);

      // After hit TTL expires, re-fetches again.
      vi.setSystemTime(Date.now() + FEISHU_CONTACT_CACHE_TTL_MS + 1);
      await post(makeInboundEvent({
        messageId: 'om_ok_2',
        chatType: 'group',
        openId: 'ou_member',
        mentioned: true,
      }), 'evt_ok_2');
      expect(messages[3].sender.name).toBe('Recovered Name');
      expect(chatMembersGet).toHaveBeenCalledTimes(3);
    });
  });

  it('preserves readable contact nickname when contact name is an ou_ id or equals sender user_id', async () => {
    const contactGet = vi.fn(async ({ path: reqPath }: { path: { user_id: string } }) => ({
      code: 0,
      data: {
        user: reqPath.user_id === 'ou_nick'
          ? { name: 'ou_nick_raw', nickname: 'Readable Nick' }
          : { name: 'u_nick_same', nickname: 'Fallback Nick' },
      },
    }));
    const chatMembersGet = vi.fn(async () => ({ code: 0, data: { items: [], has_more: false } }));

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, post }) => {
      await post(makeInboundEvent({
        messageId: 'om_nick_1',
        chatType: 'group',
        openId: 'ou_nick',
        userId: 'u_nick_1',
        mentioned: true,
      }), 'evt_nick_1');

      expect(messages).toHaveLength(1);
      expect(messages[0].sender.name).toBe('Readable Nick');
      const reply1 = withSenderAttribution(messages[0], 'Done.');
      expect(reply1).toBe('[Readable Nick] Done.');
      expect(reply1).not.toContain('ou_');

      await post(makeInboundEvent({
        messageId: 'om_nick_2',
        chatType: 'group',
        openId: 'ou_contact',
        userId: 'u_nick_same',
        mentioned: true,
      }), 'evt_nick_2');

      expect(messages).toHaveLength(2);
      expect(messages[1].sender.name).toBe('Fallback Nick');
      const reply2 = withSenderAttribution(messages[1], 'Done.');
      expect(reply2).toBe('[Fallback Nick] Done.');
      expect(reply2).not.toContain('u_nick_same');
      expect(chatMembersGet).not.toHaveBeenCalled();
    });
  });

  it('rejects contact and member names that equal sender user_id, including cached lookups and listen events', async () => {
    const contactGet = vi.fn(async () => ({
      code: 0,
      data: { user: { name: 'u_exact_match' } },
    }));
    const chatMembersGet = vi.fn(async () => ({
      code: 0,
      data: {
        items: [{ member_id: 'ou_uid_match', name: 'u_exact_match' }],
        has_more: false,
      },
    }));

    const chatId = 'oc_uid_match_group';
    setChannelListenResolver((accountId, incomingChatId) => accountId === ACCOUNT_ID && incomingChatId === chatId);
    try {
      await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, listenMessages, post }) => {
        // First message populates both contact and member caches.
        await post(makeInboundEvent({
          messageId: 'om_uid_match_1',
          chatId,
          chatType: 'group',
          openId: 'ou_uid_match',
          userId: 'u_exact_match',
          mentioned: true,
        }), 'evt_uid_match_1');
        expect(messages[0].sender.name).toBe('');
        const firstReply = withSenderAttribution(messages[0], 'No id prefix.');
        expect(firstReply).toBe('No id prefix.');
        expect(firstReply).not.toContain('u_exact_match');
        expect(firstReply).not.toContain('ou_');

        // Second message hits cached results and still rejects sender user_id.
        await post(makeInboundEvent({
          messageId: 'om_uid_match_2',
          chatId,
          chatType: 'group',
          openId: 'ou_uid_match',
          userId: 'u_exact_match',
          mentioned: true,
        }), 'evt_uid_match_2');
        expect(messages[1].sender.name).toBe('');
        expect(contactGet).toHaveBeenCalledTimes(1);
        expect(chatMembersGet).toHaveBeenCalledTimes(1);

        // Listen event hits cached results and also rejects sender user_id.
        await post(makeInboundEvent({
          messageId: 'om_uid_match_listen',
          chatId,
          chatType: 'group',
          openId: 'ou_uid_match',
          userId: 'u_exact_match',
          mentioned: false,
        }), 'evt_uid_match_listen');
        expect(listenMessages).toHaveLength(1);
        expect(listenMessages[0].sender.name).toBe('');
      });
    } finally {
      setChannelListenResolver(undefined);
    }
  });

  it('rejects a webhook payload containing only user_id without open_id and leaves nameless group replies unprefixed', async () => {
    const contactGet = vi.fn();
    const chatMembersGet = vi.fn();

    await withWebhookHarness({ contactGet, chatMembersGet }, async ({ messages, listenMessages, create, post }) => {
      await post({
        message: {
          message_id: 'om_only_uid_no_open',
          create_time: String(Date.UTC(2026, 10, 1, 9, 0)),
          chat_id: 'oc_group_1',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: '@_user_1 hello' }),
          mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' }, name: 'Neo' }],
        },
        sender: {
          sender_id: {
            user_id: 'u_only_without_open_id',
          },
          sender_type: 'user',
        },
      }, 'evt_only_uid_no_open');

      expect(messages).toHaveLength(0);
      expect(listenMessages).toHaveLength(0);
      expect(create).not.toHaveBeenCalled();
      expect(contactGet).not.toHaveBeenCalled();
      expect(chatMembersGet).not.toHaveBeenCalled();
    });

    const namelessGroupMessage: ChannelMessage = {
      id: 'om_nameless_group',
      channelId: ACCOUNT_ID,
      sender: { id: 'u_only_without_open_id', name: '' },
      context: { chatId: 'oc_group_1', chatType: 'group' },
      content: 'hello',
      timestamp: Date.UTC(2026, 10, 1, 9, 0),
    };
    const formatted = withSenderAttribution(namelessGroupMessage, 'Plain reply.');
    expect(formatted).toBe('Plain reply.');
    expect(formatted).not.toContain('u_only_without_open_id');
    expect(formatted).not.toContain('ou_');
    expect(formatted).not.toContain('on_');
  });

  it('resolves to empty string on chatMembers.get timeout without dangling timers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const channel = new FeishuChannel(ACCOUNT_ID);
    const messages: ChannelMessage[] = [];
    channel.on('message', (message: ChannelMessage) => messages.push(message));
    await channel.initialize({
      type: 'feishu',
      appId: 'cli_timeout',
      appSecret: 'secret',
      inboundAllowlist: ['ou_member'],
      groupAccessMode: 'allowlist',
    });
    const harness = channel as unknown as {
      handleMessageEvent(input: unknown): Promise<void>;
      botOpenId: string | null;
      client: unknown;
    };
    harness.botOpenId = 'ou_bot';
    harness.client = {
      im: {
        chatMembers: { get: vi.fn(() => new Promise(() => {})) },
      },
      contact: {
        v3: { user: { get: vi.fn(async () => ({ code: 0, data: { user: {} } })) } },
      },
    };

    const pending = harness.handleMessageEvent(makeInboundEvent({
      messageId: 'om_timeout',
      chatType: 'group',
      openId: 'ou_member',
      userId: 'u_timeout_raw',
      mentioned: true,
    }));
    await vi.advanceTimersByTimeAsync(FEISHU_CONTACT_LOOKUP_TIMEOUT_MS);
    await pending;

    expect(messages).toHaveLength(1);
    expect(messages[0].sender.name).toBe('');
    expect(withSenderAttribution(messages[0], 'Still works.')).toBe('Still works.');

    // Verify resolver itself leaves zero dangling timers on timeout.
    const directClient = {
      im: { chatMembers: { get: vi.fn(() => new Promise(() => {})) } },
      contact: { v3: { user: { get: vi.fn(async () => ({ code: 0, data: { user: {} } })) } } },
    };
    const directPending = resolveFeishuSenderName({
      client: directClient,
      openId: 'ou_timeout_direct',
      chatId: 'oc_timeout_direct',
      chatType: 'group',
    });
    await vi.advanceTimersByTimeAsync(FEISHU_CONTACT_LOOKUP_TIMEOUT_MS);
    expect(await directPending).toBe('');
    expect(vi.getTimerCount()).toBe(0);
  });
});
