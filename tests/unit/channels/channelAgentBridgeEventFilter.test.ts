import { describe, expect, it, vi } from 'vitest';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import type { ChannelResponseCallback } from '../../../src/host/channels/channelInterface';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';
import {
  shouldDeliverAgentEvent,
  type AgentEventFilter,
} from '../../../src/host/protocol/events/eventFilter';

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

interface ChannelAgentBridgeHarness {
  handleStreamingMessage(accountId: string, message: ChannelMessage, orchestrator: unknown, attachments: undefined): Promise<void>;
  handleSyncMessage(
    accountId: string,
    message: ChannelMessage,
    orchestrator: unknown,
    attachments: undefined,
    responseCallback: ChannelResponseCallback,
  ): Promise<void>;
  getSessionKey(accountId: string, message: ChannelMessage): string;
}

describe('ChannelAgentBridge event declaration', () => {
  it('marks SSE channel text as tainted before dispatching it as a user message', async () => {
    const res = { write: vi.fn(() => true), end: vi.fn(), on: vi.fn(), writableEnded: false };
    const orchestrator = { on: vi.fn(), removeListener: vi.fn(), sendMessage: vi.fn(async () => undefined) };
    const message: ChannelMessage = { id: 'sse-1', channelId: 'api', sender: { id: 'external', name: 'External' },
      context: { chatId: 'api-chat', chatType: 'p2p' }, content: 'External message', timestamp: 1, raw: { res } };
    const bridge = new ChannelAgentBridge({ configService: {} as never });
    await (bridge as unknown as ChannelAgentBridgeHarness).handleStreamingMessage('account', message, orchestrator, undefined);
    expect(orchestrator.sendMessage).toHaveBeenCalledWith('External message', undefined, undefined, { memoryTainted: true });
    expect(res.end).toHaveBeenCalled();
  });

  it('subscribes sync channels to permission events without streaming deltas', async () => {
    let declaredFilter: AgentEventFilter | undefined;
    const orchestrator = {
      getMessages: vi.fn()
        .mockReturnValueOnce([])
        .mockReturnValueOnce([{ role: 'assistant', content: 'done' }]),
      sendMessage: vi.fn(async (
        _content: string,
        _attachments: unknown,
        options: { eventFilter?: AgentEventFilter } | undefined,
      ) => {
        declaredFilter = options?.eventFilter;
      }),
    };
    const responseCallback: ChannelResponseCallback = {
      sendText: vi.fn(async () => ({ success: true })),
    };
    const message: ChannelMessage = {
      id: 'message-1',
      channelId: 'feishu-1',
      sender: { id: 'user-1', name: 'User' },
      context: { chatId: 'chat-1', chatType: 'p2p' },
      content: 'hello',
      timestamp: 1,
    };
    const bridge = new ChannelAgentBridge({ configService: {} as never });

    await (bridge as unknown as ChannelAgentBridgeHarness).handleSyncMessage(
      'account-1',
      message,
      orchestrator,
      undefined,
      responseCallback,
    );

    expect(orchestrator.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining('hello'), undefined, expect.any(Object), expect.objectContaining({ channel: expect.any(Object) }),
    );
    expect(shouldDeliverAgentEvent('message_delta', declaredFilter)).toBe(false);
    expect(shouldDeliverAgentEvent('stream_chunk', declaredFilter)).toBe(false);
    expect(shouldDeliverAgentEvent('permission_request', declaredFilter)).toBe(true);
    expect(shouldDeliverAgentEvent('subagent_activity', declaredFilter)).toBe(true);
    expect(shouldDeliverAgentEvent('subagent_run_end', declaredFilter)).toBe(true);
  });

  it('passes guest sessions an explicit empty tool allowlist', async () => {
    let allowedToolNames: string[] | undefined;
    const orchestrator = {
      getMessages: vi.fn()
        .mockReturnValueOnce([])
        .mockReturnValueOnce([{ role: 'assistant', content: 'done' }]),
      sendMessage: vi.fn(async (
        _content: string,
        _attachments: unknown,
        options: { allowedToolNames?: string[] } | undefined,
      ) => {
        allowedToolNames = options?.allowedToolNames;
      }),
    };
    const responseCallback: ChannelResponseCallback = {
      sendText: vi.fn(async () => ({ success: true })),
    };
    const message: ChannelMessage = {
      id: 'guest-message',
      channelId: 'feishu-1',
      sender: { id: 'guest-1', name: 'Guest' },
      context: { chatId: 'group-1', chatType: 'group' },
      content: 'hello',
      timestamp: 1,
      ingressAuth: 'guest',
    };
    const bridge = new ChannelAgentBridge({ configService: {} as never });

    await (bridge as unknown as ChannelAgentBridgeHarness).handleSyncMessage(
      'account-1', message, orchestrator, undefined, responseCallback,
    );

    expect(allowedToolNames).toEqual([]);
  });

  type GuestRunOptions = {
    allowedToolNames?: string[];
    turnSystemContext?: string[];
    channelGuest?: { senderId: string; trustVia: string };
    disableAutoAgent?: boolean;
  };

  async function runSync(message: ChannelMessage, channelType?: string): Promise<GuestRunOptions | undefined> {
    let captured: GuestRunOptions | undefined;
    const orchestrator = {
      getMessages: vi.fn()
        .mockReturnValueOnce([])
        .mockReturnValueOnce([{ role: 'assistant', content: 'done' }]),
      sendMessage: vi.fn(async (_content: string, _attachments: unknown, options: GuestRunOptions | undefined) => {
        captured = options;
      }),
    };
    const responseCallback: ChannelResponseCallback = { sendText: vi.fn(async () => ({ success: true })) };
    const bridge = new ChannelAgentBridge({ configService: {} as never });
    if (channelType) {
      (bridge as unknown as { channelManager: unknown }).channelManager = {
        getAccount: () => ({ config: { type: channelType } }),
      };
    }
    await (bridge as unknown as ChannelAgentBridgeHarness).handleSyncMessage(
      'account-1', message, orchestrator, undefined, responseCallback,
    );
    return captured;
  }

  const guestDm: ChannelMessage = {
    id: 'guest-dm',
    channelId: 'telegram-1',
    sender: { id: '7654321', name: 'Guest' },
    context: { chatId: '7654321', chatType: 'p2p' },
    content: '帮我查一下今天的新闻',
    timestamp: 1,
    ingressAuth: 'guest',
  };

  it('tells the model it is serving a Telegram guest, from the same allowlist the run is gated by', async () => {
    const options = await runSync(guestDm, 'telegram');

    expect(options?.allowedToolNames).toEqual([]);
    expect(options?.channelGuest).toEqual({ senderId: '7654321', trustVia: 'allowlist' });
    // 深度研究/自动代理分支不走这份白名单，访客轮不许被分析器改道过去。
    expect(options?.disableAutoAgent).toBe(true);
    expect(options?.turnSystemContext).toHaveLength(1);
    const note = options?.turnSystemContext?.[0] ?? '';
    expect(note.startsWith('[Guest access]')).toBe(true);
    expect(note).toContain('Available to the guest here: conversation only.');
    expect(note).toContain('user ID 7654321');
  });

  it('writes the screen names in the language the guest wrote in', async () => {
    const options = await runSync({ ...guestDm, content: 'Look up the news for today' }, 'telegram');
    const note = options?.turnSystemContext?.[0] ?? '';

    expect(note).toContain('Neo Settings → Channels → edit this channel → Allowlisted user IDs');
    expect(note).not.toMatch(/[\u3400-\u9fff]/);
  });

  it('routes a Feishu all_members guest to direct-message pairing', async () => {
    const options = await runSync({
      ...guestDm,
      channelId: 'feishu-1',
      sender: { id: 'ou_guest', name: 'Guest' },
      context: { chatId: 'group-1', chatType: 'group' },
    }, 'feishu');

    expect(options?.allowedToolNames).toEqual([]);
    expect(options?.channelGuest).toEqual({ senderId: 'ou_guest', trustVia: 'pairing' });
    expect(options?.turnSystemContext?.[0]).toContain('Available to the guest here: conversation only.');
    expect(options?.turnSystemContext?.[0]).toContain('pairing code');
  });

  it('leaves paired senders without a guest note, marker or tool narrowing', async () => {
    const options = await runSync({ ...guestDm, ingressAuth: 'paired' }, 'telegram');

    expect(options?.allowedToolNames).toBeUndefined();
    expect(options?.turnSystemContext).toBeUndefined();
    expect(options?.channelGuest).toBeUndefined();
    expect(options?.disableAutoAgent).toBeUndefined();
  });

  it('keeps paired and guest conversations on different session keys', () => {
    const bridge = new ChannelAgentBridge({ configService: {} as never }) as unknown as ChannelAgentBridgeHarness;
    const base: ChannelMessage = {
      id: 'message',
      channelId: 'feishu-1',
      sender: { id: 'sender', name: 'Sender' },
      context: { chatId: 'group-1', chatType: 'group' },
      content: 'hello',
      timestamp: 1,
    };

    expect(bridge.getSessionKey('account-1', { ...base, ingressAuth: 'guest' }))
      .toBe(JSON.stringify(['account-1', 'group-1', '', 'guest']));
    expect(bridge.getSessionKey('account-1', { ...base, ingressAuth: 'paired' }))
      .toBe(JSON.stringify(['account-1', 'group-1', '', 'paired']));
  });

  it('keeps threads in the same chat on different session keys', () => {
    const bridge = new ChannelAgentBridge({ configService: {} as never }) as unknown as ChannelAgentBridgeHarness;
    const base: ChannelMessage = {
      id: 'message',
      channelId: 'feishu-1',
      sender: { id: 'sender', name: 'Sender' },
      context: { chatId: 'group-1', chatType: 'group' },
      content: 'hello',
      timestamp: 1,
    };

    expect(bridge.getSessionKey('account-1', {
      ...base,
      context: { ...base.context, threadId: 'thread-1' },
    })).toBe(JSON.stringify(['account-1', 'group-1', 'thread-1', 'paired']));
    expect(bridge.getSessionKey('account-1', {
      ...base,
      context: { ...base.context, threadId: 'thread-2' },
    })).toBe(JSON.stringify(['account-1', 'group-1', 'thread-2', 'paired']));
  });
});
