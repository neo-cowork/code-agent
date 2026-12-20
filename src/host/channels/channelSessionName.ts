import type { ChannelMessage, ChannelType } from '../../shared/contract/channel';
import type { Session } from '../../shared/contract/session';
import { FEISHU_CHAT_NAME_LOOKUP_TIMEOUT_MS } from '../../shared/constants/feishu';
import { resolveEventChatNames } from '../cron/cronEventChatNames';
import type { SessionManager } from '../services/infra/sessionManager';

async function groupName(accountId: string, type: ChannelType | undefined, message: ChannelMessage) {
  const { chatId, chatType, chatName } = message.context;
  if ((type !== 'feishu' && type !== 'lark') || chatType !== 'group') return undefined;
  if (chatName?.trim() && chatName.trim() !== chatId) return chatName.trim();

  let cancelTimeout: (() => void) | undefined;
  try {
    const names = await Promise.race([
      resolveEventChatNames(accountId, [chatId]),
      new Promise<undefined>((resolve) => {
        const timer = setTimeout(() => resolve(undefined), FEISHU_CHAT_NAME_LOOKUP_TIMEOUT_MS);
        cancelTimeout = () => clearTimeout(timer);
      }),
    ]);
    if (!names) console.warn('[ChannelSession] chat directory lookup timed out');
    // Feishu's directory uses the ID itself for an unnamed conversation.
    const name = names?.get(chatId)?.trim();
    return name && name !== chatId ? name : undefined;
  } finally {
    cancelTimeout?.();
  }
}

export async function withSessionChatName(accountId: string, type: ChannelType | undefined, message: ChannelMessage) {
  const chatName = await groupName(accountId, type, message);
  return chatName ? { ...message, context: { ...message.context, chatName } } : message;
}

export async function backfillSessionChatName(
  manager: SessionManager, session: Session, accountId: string, type: ChannelType | undefined, message: ChannelMessage,
) {
  const current = session.origin?.metadata?.chatName;
  if (session.origin?.kind !== 'channel' || (typeof current === 'string' && current.trim())) return;
  try {
    const name = await groupName(accountId, type, message);
    if (name) manager.backfillChannelChatName(session.id, accountId, message.context.chatId, name);
  } catch (error) {
    console.warn('[ChannelSession] chat name backfill failed', error);
  }
}
