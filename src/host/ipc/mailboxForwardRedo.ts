import { z } from 'zod';
import { MAILBOX_INBOX } from '../../shared/constants';
import type {
  MailboxForwardRedoReceipt,
  MailboxForwardRedoResult,
  MailboxForwardReference,
} from '../../shared/contract/mailboxForward';
import { isMailboxForwardJob } from '../../shared/mailboxForwardJob';
import { resolveCronEventActionMode } from '../../shared/cronEventActionMode';
import { routeForwardedMail } from '../connectors/mailbox/forwardRouting';
import { readMailboxForward } from '../connectors/mailbox/forwardSettings';
import { getMailboxStore } from '../connectors/mailbox/store';
import { readSendCapableRoleIds } from '../cron/cronMailboxForwardJob';
import { createDefaultMailboxReader, inboxIdentity } from '../cron/cronMailboxSource';
import { getCronService } from '../cron/cronService';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { getSessionManager } from '../services/infra/sessionManager';

const logger = createLogger('MailForward');
const noticeSchema = z.object({
  sessionId: z.string().min(1),
  messageId: z.string().min(1),
});
const redoSchema = noticeSchema.extend({ roleId: z.string().min(1).nullable() });

function noticeReference({ sessionId, messageId }: z.infer<typeof noticeSchema>): MailboxForwardReference | undefined {
  if (!getSessionManager().sessionExists(sessionId)) return;
  const message = getDatabase().getMessageById(sessionId, messageId);
  if (message?.role === 'system' && message.metadata?.mailForwardReplyWithheld === true) {
    return message.metadata.mailForwardReference;
  }
}

function redoKey(reference: MailboxForwardReference, messageId: string): [string, number, string] {
  return [reference.account, reference.uid, messageId];
}

function readReceipt(key: ReturnType<typeof redoKey>): MailboxForwardRedoReceipt | null {
  const row = getDatabase().getDb()?.prepare(
    'SELECT role_id FROM mailbox_forward_redos WHERE account = ? AND uid = ? AND notice_id = ?',
  ).get(...key) as { role_id: string | null } | undefined;
  return row ? { roleId: row.role_id } : null;
}

export async function readMailboxForwardRedo(payload: unknown): Promise<MailboxForwardRedoReceipt | null> {
  const notice = noticeSchema.safeParse(payload);
  if (!notice.success) return null;
  const reference = noticeReference(notice.data);
  return reference ? readReceipt(redoKey(reference, notice.data.messageId)) : null;
}

export async function mailboxForwardRedo(payload: unknown): Promise<MailboxForwardRedoResult> {
  const parsed = redoSchema.safeParse(payload);
  if (!parsed.success) return { ok: false, code: 'mail_missing' };
  const { messageId, roleId, sessionId } = parsed.data;
  const reference = noticeReference(parsed.data);
  if (reference?.mailbox !== MAILBOX_INBOX) return { ok: false, code: 'mail_missing' };

  const { account, uid, uidValidity, mailbox, jobId, senderAddress } = reference;
  const cron = getCronService();
  const boundJob = () => {
    const job = cron.getJob(jobId);
    const schedule = job?.schedule;
    const connectedAddress = getMailboxStore().loadAccount()?.address;
    if (!job || !job.enabled || !isMailboxForwardJob(job) || resolveCronEventActionMode(job) !== 'auto'
      || schedule?.type !== 'event' || schedule.source !== 'connector' || schedule.connector !== 'mailbox'
      || schedule.mailbox !== mailbox || schedule.accountId.toLowerCase() !== account
      || connectedAddress?.toLowerCase() !== account) return undefined;
    return job;
  };

  const key = redoKey(reference, messageId);
  if (readReceipt(key)) return { ok: false, code: 'already_redone' };
  const senderAllowed = () => readMailboxForward(account).allowedSenders.includes(senderAddress);
  if (!boundJob()) return { ok: false, code: 'mail_missing' };
  if (!senderAllowed()) return { ok: false, code: 'sender_not_allowed' };
  if (roleId && !(await readSendCapableRoleIds()).includes(roleId)) return { ok: false, code: 'expert_cannot_send' };

  let subject: string;
  try {
    ({ subject } = await createDefaultMailboxReader().read(uid, '.', false, inboxIdentity(reference)));
  } catch (error) {
    logger.warn(`mail-forward redo mail unavailable session=${sessionId} cause=${error instanceof Error ? error.name : typeof error}`);
    return { ok: false, code: 'mail_missing' };
  }

  // All async validation is finished. Recheck the current binding and sender before
  // atomically claiming the notice and handing the event to the same queue as the poller.
  const job = boundJob();
  if (!job || !noticeReference(parsed.data)) return { ok: false, code: 'mail_missing' };
  if (!senderAllowed()) return { ok: false, code: 'sender_not_allowed' };
  const db = getDatabase().getDb();
  if (!db) return { ok: false, code: 'redo_unavailable' };

  const { title } = routeForwardedMail(subject, [], null);
  try {
    const result = db.transaction((): MailboxForwardRedoResult => {
      const claim = db.prepare(`
        INSERT INTO mailbox_forward_redos (account, uid, notice_id, role_id) VALUES (?, ?, ?, ?)
        ON CONFLICT (account, uid, notice_id) DO NOTHING
      `).run(...key, roleId);
      if (claim.changes === 0) return { ok: false, code: 'already_redone' };
      if (!cron.enqueueMailboxEvent(job, {
        messageId: `${account}|${mailbox}|${uidValidity}:${uid}#redo`,
        senderName: senderAddress,
        text: subject,
        timestamp: Date.now(),
        mail: {
          account, mailbox, messageId: uid, subject,
          forward: {
            senderAddress, ...(roleId ? { roleId } : {}), reason: 'default',
            title, reply: true, reference, redo: true,
          },
        },
      })) throw new Error('MAIL_FORWARD_REDO_QUEUE_UNAVAILABLE');
      return { ok: true, receipt: { roleId } };
    }).immediate();
    if (result.ok) logger.info(`mail-forward redo enqueued session=${sessionId} role=${roleId ?? 'none'}`);
    return result;
  } catch (error) {
    logger.warn(`mail-forward redo enqueue failed session=${sessionId} cause=${error instanceof Error ? error.name : typeof error}`);
    return { ok: false, code: 'redo_unavailable' };
  }
}
