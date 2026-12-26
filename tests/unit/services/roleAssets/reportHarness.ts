import { EventEmitter } from 'node:events';
import { vi } from 'vitest';
import type Database from 'better-sqlite3';
import { TelegramChannel } from '../../../../src/host/channels/telegram/telegramChannel';
import type { ChannelAccount, TelegramChannelConfig } from '../../../../src/shared/contract/channel';
import { RoleReportDelivery } from '../../../../src/host/services/roleAssets/roleReportDelivery';
import { installReportDelivery } from '../../../../src/host/services/roleAssets/roleReportRouting';

export async function reportHarness(db: Database.Database, role = 'editor') {
  const config: TelegramChannelConfig = { type: 'telegram', botToken: '100:fixture', allowedUserIds: [42, 43], outboundAllowlist: ['42', '43'] };
  const account: ChannelAccount = { id: 'bot', type: 'telegram', config, enabled: true, name: 'Fixture', createdAt: 1, status: 'connected' };
  const channel = new TelegramChannel(account.id);
  await channel.initialize(config);
  let next = 0;
  const sendMessage = vi.fn(async (chat: string, _body: string) => ({ chat: { id: Number(chat), type: 'private' }, message_id: ++next }));
  Object.assign(channel, { _status: 'connected', bot: { botInfo: { id: 100 }, api: { sendMessage } } });
  let connected = true;
  const channels = Object.assign(new EventEmitter(), {
    getAccount: (id: string) => id === account.id ? account : undefined,
    getActiveChannel: (id: string) => connected && id === account.id ? channel : undefined,
  });
  const service = new RoleReportDelivery(db, channels);
  installReportDelivery(service);
  const inbound = (chat = '42', auth = 'paired', chatType = 'p2p', sender = chat) =>
    channels.emit('message', account.id, { channelId: account.id, sender: { id: sender }, ingressAuth: auth, context: { chatType, chatId: chat } });
  function enable() {
    inbound();
    const target = service.settings(role).destinations[0].value;
    service.set(role, target);
    return target;
  }
  const rows = () => db.prepare('SELECT report,state,receipts FROM role_report_outbox ORDER BY rowid').all();
  return { channels, service, channel, config, inbound, enable, sendMessage, rows, connect: (value: boolean) => { connected = value; } };
}
