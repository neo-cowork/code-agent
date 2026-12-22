import type { Message } from '../../../shared/contract';
import { MAILBOX_REPLY_POLL } from '../../../shared/constants';
import { mailboxWaitReplyCopy } from '../../../shared/i18n/mailboxWaitReply';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getDatabase } from '../core/databaseService';
import { getSessionManager } from '../infra/sessionManager';
import { publishMailboxWaitMessage } from './replyContinuation';
import type { MailboxReplyWait } from './waitStore';

export async function publishWaitingReceipt(wait: MailboxReplyWait, ended = false): Promise<void> {
  const kind = !ended ? 'waiting' : wait.cancelled_at === null ? 'expired' : 'stopped';
  const id = `${wait.id}-${ended ? 'ended' : 'waiting'}`;
  if (getDatabase().getMessageById(wait.session_id, id, { includeRewound: true })) return;
  const message: Message = {
    id,
    role: 'assistant',
    source: 'automation',
    isMeta: true,
    timestamp: ended ? (wait.cancelled_at ?? wait.created_at + MAILBOX_REPLY_POLL.lifetimeMs) : wait.created_at,
    content: mailboxWaitReplyCopy[getHostUiLocale()][kind],
    metadata: { mailboxWait: { kind, id: wait.id } },
  };
  await getSessionManager().addMessageToSession(wait.session_id, message);
  publishMailboxWaitMessage(wait.session_id, message);
}
