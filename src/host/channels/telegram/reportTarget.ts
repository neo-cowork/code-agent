import { createHash } from 'node:crypto';
import type { TelegramChannelConfig } from '../../../shared/contract/channel';
import { checkInboundAccess } from '../inboundAccess';
import { checkOutboundTarget } from '../outboundAllowlist';

export function reportTarget(accountId: string, config: TelegramChannelConfig, chat: string) {
  const id = Number(chat);
  if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== chat || !config.botToken
    || !Array.isArray(config.allowedUserIds) || !config.allowedUserIds.includes(id)
    || (config.allowedChatIds != null && !Array.isArray(config.allowedChatIds))
    || checkInboundAccess({ channel: 'telegram', senderId: id, chatId: id, chatType: 'p2p',
      allowedUserIds: config.allowedUserIds, allowedChatIds: config.allowedChatIds, mentionedBot: false }).action !== 'allow'
    || !Array.isArray(config.outboundAllowlist) || !config.outboundAllowlist.includes(chat)
    || !checkOutboundTarget(config.outboundAllowlist, chat).allowed) return null;
  return createHash('sha256').update(JSON.stringify([accountId, config.botToken, chat])).digest('hex');
}
