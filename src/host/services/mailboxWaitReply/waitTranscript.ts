import type { Message } from '../../../shared/contract';
import { mailboxWaitReplyCopy } from '../../../shared/i18n/mailboxWaitReply';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { getDatabase } from '../core/databaseService';
import { getSessionManager } from '../infra/sessionManager';
import { publishMailboxWaitMessage } from './replyContinuation';
import type { MailboxReplyWait } from './waitStore';

export async function publishWaitingReceipt(wait: MailboxReplyWait): Promise<void> {
  const id = `${wait.id}-waiting`;
  if (getDatabase().getMessageById(wait.session_id, id, { includeRewound: true })) return;
  const message: Message = {
    id,
    role: 'assistant',
    source: 'automation',
    isMeta: true,
    timestamp: wait.created_at,
    content: mailboxWaitReplyCopy[getHostUiLocale()].waiting,
    metadata: { mailboxWait: { kind: 'waiting', id: wait.id } },
  };
  await getSessionManager().addMessageToSession(wait.session_id, message);
  publishMailboxWaitMessage(wait.session_id, message);
}
