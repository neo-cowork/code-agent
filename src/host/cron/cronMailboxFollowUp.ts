import type { Message } from '../../shared/contract';
import type { CronJobDefinition } from '../../shared/contract/cron';
import { formatMailboxFollowUpDue, mailboxFollowUpDueTitle, mailboxFollowUpReceiptCopy } from '../../shared/i18n/mailboxFollowUp';
import { IPC_CHANNELS } from '../../shared/ipc';
import { getHostUiLocale } from '../config/hostUiLocale';
import { messageIds } from '../connectors/mailbox/messageHeaders';
import { broadcastToRenderer } from '../platform';
import { isWaitOwnedReply } from '../services/mailboxWaitReply/waitStore';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';
import { ensureCronReceiptThread } from './cronReceiptThread';
import { notificationService } from '../services/infra/notificationService';
import { getSessionAutomationService } from '../services/sessionAutomation';
import { getCronAutomationType, localDayKey } from './cronAutomationBridge';
import { draftMailboxFollowUpNudge, extractMailboxFollowUp } from './mailboxFollowUpExtraction';
import {
  claimDueMailboxFollowUp,
  closeMailboxFollowUps,
  findUnassignedFollowUpThread,
  hasMailboxFollowUp,
  insertMailboxFollowUp,
  listDueMailboxFollowUps,
  listPendingFollowUpReceipts,
  markFollowUpReceipt,
  releaseDueMailboxFollowUp,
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
  // A wait owns delivery, but the same reply may also settle an older CC thread.
  const waitOwned = isWaitOwnedReply(account, { ...mail, sender: senderAddress });
  const toMailbox = mail.to?.some((address) => address.toLowerCase() === account) === true;
  if (toMailbox && allowedSender && !waitOwned) return 'forward';
  const ownIds = messageIds(mail.messageId);
  const references = threadReferences(mail).filter((id) => !ownIds.includes(id));
  // A follow-up from the initiating side can refer to the very same thread.
  if (senderAddress && senderAddress !== account && references.length > 0
      && closeMailboxFollowUps(account, senderAddress, references, now) > 0) {
    logger.info(`mail-follow-up classified uid=${mail.uid} decision=closed reason=thread-reply`);
    return 'closed';
  }
  if (waitOwned) {
    logger.info(`mail-forward skipped uid=${mail.uid} reason=owned-by-reply-wait`);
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
    subject: mail.subject,
    counterpartyAddresses: [...new Set((mail.to ?? [])
      .map((address) => address.trim().toLowerCase())
      .filter((address) => address && address !== account))],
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
  await appendFollowUpMessage(row.session_id, message);
  markFollowUpReceipt(row.id, kind, Date.now());
}

async function appendFollowUpMessage(sessionId: string, message: Message): Promise<void> {
  await getSessionManager().addMessageToSession(sessionId, message);
  try {
    broadcastToRenderer(IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE, { sessionId, message });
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

async function recordDueReview(
  definition: CronJobDefinition,
  item: { id: string; sessionId: string; counterparty: string | null; promise: string | null; dueDate: string },
  line: string,
  at: number,
): Promise<void> {
  const service = getSessionAutomationService();
  const type = getCronAutomationType(definition);
  const existing = service.getBySourceRef(type, definition.id);
  if (!existing) throw new Error('MAILBOX_FOLLOW_UP_AUTOMATION_UNAVAILABLE');
  const pendingReview = existing.config?.pendingReview;
  const previous = pendingReview?.mailboxFollowUpDue;
  const day = localDayKey(at);
  const items = previous?.day === day ? previous.items : [];
  const recorded = await service.recordEvent({
    type,
    sourceRefId: definition.id,
    event: 'completed',
    status: 'pending_review',
    recordStatus: existing.status,
    summary: line,
    eventId: `mail_follow_up_due:${item.id}`,
    configPatch: {
      pendingReview: {
        ...pendingReview,
        at,
        resultSessionId: item.sessionId,
        mailboxFollowUpDue: { day, items: [...items.filter(({ id }) => id !== item.id), item] },
      },
    },
  });
  if (!recorded) throw new Error('MAILBOX_FOLLOW_UP_AUTOMATION_UNAVAILABLE');
}

export async function remindDueMailboxFollowUps(
  definition: CronJobDefinition,
  account: string,
  now: () => number,
  isCurrent: () => boolean,
): Promise<void> {
  if (!isCurrent()) return;
  let rows: ReturnType<typeof listDueMailboxFollowUps>;
  try {
    rows = listDueMailboxFollowUps(account, localDayKey(now()));
  } catch {
    logger.warn('mail-follow-up due lookup failed');
    return;
  }

  for (const row of rows) {
    if (!isCurrent()) return;
    const item = {
      id: row.id, sessionId: row.session_id, counterparty: row.counterparty, promise: row.promise, dueDate: row.due_date,
    };
    const draft = await draftMailboxFollowUpNudge({ ...item, subject: row.subject, roleId: row.role_id });
    if (!isCurrent()) return;
    const at = now();
    if (item.dueDate > localDayKey(at)) continue;
    const locale = getHostUiLocale();
    const body = formatMailboxFollowUpDue(locale, item);
    try {
      if (!claimDueMailboxFollowUp(item.id, item.dueDate, draft, at)) continue;
      try {
        await appendFollowUpMessage(item.sessionId, {
          id: `mail-follow-up:${item.id}:due`,
          role: 'assistant',
          source: 'automation',
          content: body,
          timestamp: at,
          metadata: { mailboxFollowUp: { id: item.id, kind: 'due' }, memoryTainted: true },
        });
        await recordDueReview(definition, item, body, at);
      } catch (error) {
        releaseDueMailboxFollowUp(item.id, at, now());
        throw error;
      }
      const notified = notificationService.notifyMailboxFollowUpDue({
        sessionId: item.sessionId, title: mailboxFollowUpDueTitle[locale], body,
      });
      logger.info(`mail-follow-up due id=${item.id} notified=${Number(notified)} draft=${draft ? 'yes' : 'no'}`);
    } catch {
      logger.warn(`mail-follow-up due delivery failed id=${item.id}`);
    }
  }
}
