import { createHash } from 'node:crypto';
import type { FeishuChannelConfig } from '../../../shared/contract/channel';
import { checkInboundAccess } from '../inboundAccess';
import { checkOutboundTarget } from '../outboundAllowlist';

export function feishuReportTarget(
  accountId: string,
  config: FeishuChannelConfig,
  chat: string,
  sender: string,
): string | null {
  if (
    config.type !== 'feishu'
    || !accountId
    || !config.appId?.trim()
    || !config.appSecret?.trim()
    || !chat?.startsWith('oc_')
    || chat.trim() !== chat
    || chat.length <= 3
    || !sender?.startsWith('ou_')
    || sender.trim() !== sender
    || sender.length <= 3
    || !Array.isArray(config.inboundAllowlist)
    || !config.inboundAllowlist.includes(sender)
    || checkInboundAccess({
      channel: 'feishu',
      chatType: 'p2p',
      mentionedBot: false,
      paired: true,
    }).action !== 'allow'
    || !Array.isArray(config.outboundAllowlist)
    || !config.outboundAllowlist.includes(chat)
    || !checkOutboundTarget(config.outboundAllowlist, chat).allowed
  ) {
    return null;
  }
  return createHash('sha256')
    .update(JSON.stringify(['feishu', accountId, config.appId, config.appSecret, chat, sender]))
    .digest('hex');
}
