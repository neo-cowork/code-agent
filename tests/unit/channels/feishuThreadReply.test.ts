import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelManager } from '../../../src/host/channels/channelManager';
import type { ChannelMessage } from '../../../src/shared/contract/channel';

type WsStartOptions = {
  onReady?: () => void;
};

const sdkMocks = vi.hoisted(() => ({
  create: vi.fn(),
  reply: vi.fn(),
}));

vi.mock('@larksuiteoapi/node-sdk', async () => {
  const actual = await vi.importActual<typeof import('@larksuiteoapi/node-sdk')>(
    '@larksuiteoapi/node-sdk',
  );
  class Client {
    im = {
      message: {
        create: sdkMocks.create,
        reply: sdkMocks.reply,
      },
    };
  }
  class WSClient {
    close = vi.fn();
    start = vi.fn(async (opts?: WsStartOptions) => {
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
});
