import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelAccount, ChannelAccountConfig, ChannelInboxItem } from '../../../src/shared/contract/channel';
import { CHANNEL_CREDENTIAL_PLACEHOLDER } from '../../../src/shared/constants/channelCredentials';
import { CHANNEL_CHANNELS } from '../../../src/shared/ipc/channels';

const channelState = vi.hoisted(() => {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const manager = {
    on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
      const current = listeners.get(event) ?? [];
      current.push(listener);
      listeners.set(event, current);
      return manager;
    }),
    emit: (event: string, ...args: unknown[]) => {
      for (const listener of listeners.get(event) ?? []) {
        listener(...args);
      }
    },
    getAccounts: vi.fn(),
    getAccount: vi.fn(),
    getRegisteredChannelTypes: vi.fn(),
    getChannelMeta: vi.fn(),
    getInboxItems: vi.fn(),
    dismissInboxItem: vi.fn(),
    addAccount: vi.fn(),
    updateAccount: vi.fn(),
    deleteAccount: vi.fn(),
    connectAccount: vi.fn(),
    disconnectAccount: vi.fn(),
    listConversations: vi.fn(),
  };

  return {
    listeners,
    manager,
  };
});

vi.mock('../../../src/host/channels', () => ({
  getChannelManager: () => channelState.manager,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { registerChannelHandlers } from '../../../src/host/ipc/channel.ipc';

type HandlerFn = (event: unknown, ...args: unknown[]) => unknown;

function createMockIpcMain() {
  const handlers = new Map<string, HandlerFn>();
  return {
    ipcHost: {
      handle: vi.fn((channel: string, handler: HandlerFn) => {
        handlers.set(channel, handler);
      }),
      on: vi.fn(),
      once: vi.fn(),
      removeHandler: vi.fn(),
      removeAllListeners: vi.fn(),
    },
    invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
      const handler = handlers.get(channel);
      if (!handler) throw new Error(`No handler registered for ${channel}`);
      return Promise.resolve(handler({}, ...args) as T);
    },
  };
}

function createMainWindow() {
  return {
    webContents: {
      send: vi.fn(),
    },
  };
}

const inboxItem: ChannelInboxItem = {
  id: 'account-1:message-1',
  accountId: 'account-1',
  accountName: 'Feishu Bot',
  channelType: 'feishu',
  message: {
    id: 'message-1',
    channelId: 'account-1',
    sender: { id: 'user-1', name: 'Dad' },
    context: { chatId: 'chat-1', chatType: 'p2p' },
    content: '帮我看一下这份设计稿',
    timestamp: 1710000000000,
  },
  receivedAt: 1710000000000,
  status: 'new',
};

describe('channel.ipc inbox handlers', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    channelState.listeners.clear();
    channelState.manager.getAccounts.mockReturnValue([]);
    channelState.manager.getRegisteredChannelTypes.mockReturnValue([]);
    channelState.manager.getInboxItems.mockReturnValue([inboxItem]);
    channelState.manager.dismissInboxItem.mockReturnValue(true);
    channelState.manager.listConversations.mockResolvedValue({
      supported: true,
      conversations: [{ id: 'oc_group', name: '林晨, 苏三' }],
    });
  });

  it('persists enabled before user Connect', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);
    await expect(ipc.invoke(CHANNEL_CHANNELS.CONNECT_ACCOUNT, 'account-1')).resolves.toEqual({ success: true });
    expect(channelState.manager.updateAccount).toHaveBeenCalledWith('account-1', { enabled: true });
    expect(channelState.manager.updateAccount.mock.invocationCallOrder[0]).toBeLessThan(channelState.manager.connectAccount.mock.invocationCallOrder[0]);
  });

  const accountCredentials = [
    { type: 'http-api', port: 8080, apiKey: 'fixture-http-key' },
    { type: 'feishu', appId: 'feishu-id', appSecret: 'fixture-feishu-secret', encryptKey: 'fixture-feishu-encryption', verificationToken: 'fixture-feishu-verification' },
    { type: 'lark', appId: 'lark-id', appSecret: 'fixture-lark-secret', encryptKey: 'fixture-lark-encryption', verificationToken: 'fixture-lark-verification' },
    { type: 'telegram', botToken: 'fixture-telegram-token' },
  ] satisfies ChannelAccountConfig[];

  it.each(accountCredentials)('$type strips every credential from add, update, list and accounts_changed', async (config) => {
    const ipc = createMockIpcMain();
    const mainWindow = createMainWindow();
    registerChannelHandlers(ipc.ipcHost as never, () => mainWindow as never);
    const account: ChannelAccount = {
      id: 'account-1', name: 'Fixture bot', type: config.type, config,
      status: 'disconnected', enabled: true, createdAt: 1,
    };
    channelState.manager.addAccount.mockResolvedValue(account);
    channelState.manager.getAccounts.mockReturnValue([account]);
    channelState.manager.getAccount.mockReturnValue(account);
    channelState.manager.updateAccount.mockResolvedValue(account);

    const credentials = Object.entries(config).filter(([, value]) =>
      typeof value === 'string' && value.startsWith('fixture-'));
    const masked = Object.fromEntries(credentials.map(([field]) => [field, CHANNEL_CREDENTIAL_PLACEHOLDER]));
    const expected = { ...account, config: { ...config, ...masked } };
    const added = await ipc.invoke(CHANNEL_CHANNELS.ADD_ACCOUNT, { name: account.name, type: account.type, config });
    expect(added).toEqual(expected);
    expect(channelState.manager.addAccount).toHaveBeenCalledWith(account.name, account.type, config, undefined);

    const kept = Object.fromEntries(credentials.map(([field], index) =>
      [field, index === 0 ? CHANNEL_CREDENTIAL_PLACEHOLDER : index === 1 ? '' : undefined]));
    const updated = await ipc.invoke(CHANNEL_CHANNELS.UPDATE_ACCOUNT, {
      id: account.id, name: 'Renamed bot', config: { type: config.type, ...kept },
    });
    expect(channelState.manager.updateAccount).toHaveBeenCalledWith(account.id, {
      name: 'Renamed bot', config: { type: config.type }, enabled: undefined, defaultAgentId: undefined,
    });
    expect(updated).toEqual(expected);

    const listed = await ipc.invoke(CHANNEL_CHANNELS.LIST_ACCOUNTS);
    expect(listed).toEqual([expected]);
    channelState.manager.emit('accounts_changed', [account]);
    expect(mainWindow.webContents.send).toHaveBeenCalledWith(CHANNEL_CHANNELS.ACCOUNTS_CHANGED, [expected]);
    for (const [field, plaintext] of credentials) {
      expect(JSON.stringify([added, updated, listed, mainWindow.webContents.send.mock.calls])).not.toContain(plaintext);
      expect(account.config).toHaveProperty(field, plaintext);
    }
  });

  it('reveals only the selected HTTP API key and forwards replacements to the store', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);
    channelState.manager.getAccount
      .mockReturnValueOnce({ type: 'http-api', config: { type: 'http-api', apiKey: 'fixture-http-key' } })
      .mockReturnValueOnce({ type: 'telegram', config: { type: 'telegram', botToken: 'fixture-telegram-token' } });
    await expect(ipc.invoke(CHANNEL_CHANNELS.GET_HTTP_API_KEY, 'http-id')).resolves.toBe('fixture-http-key');
    await expect(ipc.invoke(CHANNEL_CHANNELS.GET_HTTP_API_KEY, 'tg-id')).resolves.toBeNull();
    await expect(ipc.invoke(CHANNEL_CHANNELS.GET_HTTP_API_KEY, 'missing')).resolves.toBeNull();

    channelState.manager.getAccount.mockReturnValueOnce({ type: 'http-api' });
    await ipc.invoke(CHANNEL_CHANNELS.UPDATE_ACCOUNT, { id: 'http-id', config: { apiKey: '' } });
    expect(channelState.manager.updateAccount).toHaveBeenLastCalledWith('http-id', expect.objectContaining({ config: {} }));

    channelState.manager.getAccount.mockReturnValueOnce({ type: 'http-api' });
    await ipc.invoke(CHANNEL_CHANNELS.UPDATE_ACCOUNT, { id: 'http-id', config: { apiKey: 'fixture-replacement' } });
    expect(channelState.manager.updateAccount).toHaveBeenLastCalledWith('http-id', expect.objectContaining({
      config: { apiKey: 'fixture-replacement' },
    }));
  });

  it('persists disabled after successful user Disconnect', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);
    await expect(ipc.invoke(CHANNEL_CHANNELS.DISCONNECT_ACCOUNT, 'account-1')).resolves.toEqual({ success: true });
    expect(channelState.manager.updateAccount).toHaveBeenCalledWith('account-1', { enabled: false });
    expect(channelState.manager.disconnectAccount.mock.invocationCallOrder[0]).toBeLessThan(channelState.manager.updateAccount.mock.invocationCallOrder[0]);
  });

  it('does not disable the account when Disconnect fails', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);
    channelState.manager.disconnectAccount.mockRejectedValueOnce(new Error('disconnect failed'));
    await expect(ipc.invoke(CHANNEL_CHANNELS.DISCONNECT_ACCOUNT, 'account-1')).resolves.toEqual({ success: false, error: 'disconnect failed' });
    expect(channelState.manager.updateAccount).not.toHaveBeenCalled();
  });

  it('does not connect when persisting user intent fails', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);
    channelState.manager.updateAccount.mockRejectedValueOnce(new Error('update failed'));
    await expect(ipc.invoke(CHANNEL_CHANNELS.CONNECT_ACCOUNT, 'account-1')).resolves.toEqual({ success: false, error: 'update failed' });
    expect(channelState.manager.connectAccount).not.toHaveBeenCalled();
  });

  it('lists sendable conversations for a selected channel account', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);

    await expect(ipc.invoke(CHANNEL_CHANNELS.LIST_CONVERSATIONS, 'account-1')).resolves.toEqual({
      supported: true,
      conversations: [{ id: 'oc_group', name: '林晨, 苏三' }],
    });
    expect(channelState.manager.listConversations).toHaveBeenCalledWith('account-1');
  });

  it('registers list and dismiss handlers for channel inbox', async () => {
    const ipc = createMockIpcMain();
    registerChannelHandlers(ipc.ipcHost as never, () => null);

    await expect(ipc.invoke(CHANNEL_CHANNELS.LIST_INBOX)).resolves.toEqual([inboxItem]);
    await expect(ipc.invoke(CHANNEL_CHANNELS.DISMISS_INBOX_ITEM, inboxItem.id)).resolves.toBe(true);
    expect(channelState.manager.dismissInboxItem).toHaveBeenCalledWith(inboxItem.id);
  });

  it('forwards inbox_changed events to the renderer', () => {
    const ipc = createMockIpcMain();
    const mainWindow = createMainWindow();
    registerChannelHandlers(ipc.ipcHost as never, () => mainWindow as never);

    channelState.manager.emit('inbox_changed', [inboxItem]);

    expect(mainWindow.webContents.send).toHaveBeenCalledWith(
      CHANNEL_CHANNELS.INBOX_CHANGED,
      [inboxItem],
    );
  });
});
