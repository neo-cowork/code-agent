import type { Message } from '../../shared/contract';
import { mailboxFollowUpReceiptCopy } from '../../shared/i18n/mailboxFollowUp';
import { IPC_CHANNELS } from '../../shared/ipc';
import { getHostUiLocale } from '../config/hostUiLocale';
import { messageIds } from '../connectors/mailbox/messageHeaders';
import { broadcastToRenderer } from '../platform';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';
import { ensureCronReceiptThread } from './cronReceiptThread';
import { extractMailboxFollowUp } from './mailboxFollowUpExtraction';
import {
  closeMailboxFollowUps,
  findUnassignedFollowUpThread,
  hasMailboxFollowUp,
  insertMailboxFollowUp,
  listPendingFollowUpReceipts,
  markFollowUpReceipt,
} from './mailboxFollowUpStore';

const logger = createLogger('MailFollowUp');

export interface FollowUpMailHeaders {
  to?: readonly string[];
  cc?: readonly string[];
  inReplyTo?: string;
  references?: readonly string[];
}

type FollowUpMail = FollowUpMailHeaders & {
  uid: number;
  messageId: string;
  subject: string;
  from: string;
  dateMs: number | null;
};

function threadReferences(mail: FollowUpMailHeaders): string[] {
  return [...new Set([...messageIds(mail.inReplyTo ?? ''), ...(mail.references ?? [])])];
}

/** A new direct instruction from an allowed sender takes precedence over tracking. */
export function classifyMailboxFollowUp(
  mail: FollowUpMail,
  account: string,
  senderAddress: string,
  allowedSender: boolean,
  now: number,
): 'closed' | 'follow-up' | 'forward' {
  const toMailbox = mail.to?.some((address) => address.toLowerCase() === account) === true;
  if (toMailbox && allowedSender) return 'forward';
  const ownIds = messageIds(mail.messageId);
  const references = threadReferences(mail).filter((id) => !ownIds.includes(id));
  // A follow-up from the initiating side can refer to the very same thread.
  if (senderAddress && senderAddress !== account && references.length > 0
      && closeMailboxFollowUps(account, senderAddress, references, now) > 0) {
    logger.info(`mail-follow-up classified uid=${mail.uid} decision=closed reason=thread-reply`);
    return 'closed';
  }
  if (toMailbox) return 'forward';
  return mail.cc?.some((address) => address.toLowerCase() === account) ? 'follow-up' : 'forward';
}

export async function trackMailboxFollowUp(input: {
  mail: FollowUpMail;
  account: string;
  eventKey: string;
  senderAddress: string;
  roleId?: string;
  readBody: () => Promise<string>;
  now: number;
  isCurrent: () => boolean;
}): Promise<void> {
  const { mail, roleId, account, eventKey, now } = input;
  if (hasMailboxFollowUp(account, eventKey)) return;
  let details: Awaited<ReturnType<typeof extractMailboxFollowUp>> = { counterparty: null, promise: null, dueDate: null };
  let body: string | undefined;
  try {
    body = await input.readBody();
  } catch {
    logger.warn(`mail-follow-up extraction failed uid=${mail.uid} reason=mail-read-failed`);
  }
  if (!input.isCurrent()) return;
  const existing = roleId ? undefined : findUnassignedFollowUpThread(account);
  const sessionId = existing ?? await ensureCronReceiptThread({ roleId, title: roleId ?? mailboxFollowUpReceiptCopy[getHostUiLocale()].thread });
  if (body !== undefined && input.isCurrent()) {
    details = await extractMailboxFollowUp({
      uid: mail.uid, sessionId, roleId, dateMs: mail.dateMs ?? now,
      from: mail.from, subject: mail.subject, to: mail.to ?? [], body,
    });
  }
  if (!input.isCurrent()) return;
  insertMailboxFollowUp({
    ...details, account, eventKey, initiator: input.senderAddress, roleId, sessionId,
    messageIds: [...new Set([...messageIds(mail.messageId), ...threadReferences(mail)])],
  }, now);
  logger.info(`mail-follow-up classified uid=${mail.uid} decision=follow-up`);
}

async function appendReceipt(
  row: ReturnType<typeof listPendingFollowUpReceipts>[number],
  kind: 'tracking' | 'reply',
): Promise<void> {
  const copy = mailboxFollowUpReceiptCopy[getHostUiLocale()];
  const message: Message = {
    id: `mail-follow-up:${row.id}:${kind}`,
    role: 'assistant',
    source: 'automation',
    content: kind === 'reply' ? copy.reply : row.due_date ? copy.tracking : copy.noDate,
    timestamp: kind === 'reply' ? row.updated_at : row.created_at,
    metadata: { mailboxFollowUp: { id: row.id, kind }, memoryTainted: true },
  };
  await getSessionManager().addMessageToSession(row.session_id, message);
  markFollowUpReceipt(row.id, kind, Date.now());
  try {
    broadcastToRenderer(IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE, { sessionId: row.session_id, message });
  } catch {
    // Persisted receipts also appear when the thread is opened again.
  }
}

export async function deliverMailboxFollowUpReceipts(account: string): Promise<void> {
  for (const row of listPendingFollowUpReceipts(account)) {
    try {
      if (row.tracking_receipt_at === null) await appendReceipt(row, 'tracking');
      if (row.status === 'closed' && row.reply_receipt_at === null) await appendReceipt(row, 'reply');
    } catch {
      logger.warn(`mail-follow-up receipt failed id=${row.id} reason=thread-write-failed`);
    }
  }
}
