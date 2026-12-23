import type BetterSqlite3 from 'better-sqlite3';
import { MAILBOX_REPLY_POLL } from '../../../shared/constants';
import { getDatabase } from '../core/databaseService';
import { normalizeReferences } from '../../connectors/mailbox/messageHeaders';
import { wasSentByNeo } from '../../connectors/mailbox/sentMessageIds';

export interface ReplyHeaders {
  uid: number;
  sender: string;
  messageId: string;
  inReplyTo?: string;
  references?: readonly string[];
}

export interface AcceptedReply {
  uid: number;
  uidValidity: number;
  sender: string;
  messageId: string;
  text: string;
}

export interface MailboxReplyWait {
  id: string;
  session_id: string;
  run_id: string;
  turn_id: string;
  source_message_id: string | null;
  send_execution_id: string;
  account: string;
  outbound_id: string;
  recipients_json: string;
  created_at: number;
  reserved_mail: string | null;
  reply_json: string | null;
  continuation_id: string | null;
  admitted_at: number | null;
  cancelled_at: number | null;
}

export interface PollWait extends MailboxReplyWait {
  uid_validity: number | null;
  after_uid: number;
}

export function replyDecision(wait: MailboxReplyWait, account: string, header: ReplyHeaders) {
  if (account !== wait.account) return 'account-mismatch';
  if (header.sender === account || normalizeReferences(header.messageId).includes(wait.outbound_id)
    || wasSentByNeo(header.messageId)) return 'sent-copy';
  if (!(JSON.parse(wait.recipients_json) as string[]).includes(header.sender)) return 'sender-mismatch';
  if (!normalizeReferences([header.inReplyTo ?? '', ...(header.references ?? [])]).includes(wait.outbound_id)) {
    return 'thread-mismatch';
  }
  return 'match';
}

/** Seeing a match first reserves it, so a later reply in the thread is still forwarded. */
export function isWaitOwnedReply(account: string, header: ReplyHeaders): boolean {
  const thread = normalizeReferences([header.inReplyTo ?? '', ...(header.references ?? [])]);
  if (!thread.length) return false;
  const db = getDatabase().getDb();
  if (!db) return false;
  const waits = db.prepare(`
    SELECT w.* FROM mailbox_reply_waits w JOIN sessions s ON s.id = w.session_id
    WHERE w.account = ? AND w.outbound_id IN (SELECT value FROM json_each(?))
      AND w.cancelled_at IS NULL AND s.is_deleted = 0
      AND (w.reply_json IS NOT NULL OR w.created_at > ?)
  `).all(account, JSON.stringify(thread), Date.now() - MAILBOX_REPLY_POLL.lifetimeMs) as MailboxReplyWait[];
  const store = new MailboxWaitStore(db);
  // One mail can answer several waits, so each of them has to record it.
  return waits.filter((wait) => {
    if (replyDecision(wait, account, header) !== 'match') return false;
    if (!wait.reply_json) return store.reserve(wait.id, header);
    const reply = JSON.parse(wait.reply_json) as AcceptedReply;
    const messageId = normalizeReferences(header.messageId)[0];
    return messageId ? messageId === reply.messageId : !reply.messageId && header.uid === reply.uid;
  }).length > 0;
}

export class MailboxWaitStore {
  constructor(private readonly db: BetterSqlite3.Database) {}

  register(wait: Pick<MailboxReplyWait,
    'id' | 'session_id' | 'run_id' | 'turn_id' | 'source_message_id' | 'send_execution_id'
    | 'account' | 'outbound_id' | 'recipients_json' | 'created_at'>): MailboxReplyWait | undefined {
    this.db.prepare(`
      INSERT INTO mailbox_reply_waits (id, session_id, run_id, turn_id, source_message_id,
        send_execution_id, account, outbound_id, recipients_json, created_at)
      SELECT @id, @session_id, @run_id, @turn_id, @source_message_id,
        @send_execution_id, @account, @outbound_id, @recipients_json, @created_at
      FROM sessions WHERE id = @session_id AND is_deleted = 0
      ON CONFLICT DO NOTHING
    `).run(wait);
    return this.db.prepare('SELECT * FROM mailbox_reply_waits WHERE send_execution_id = ?')
      .get(wait.send_execution_id) as MailboxReplyWait | undefined;
  }

  listOpen(now: number): PollWait[] {
    // Rotate attempted rows even on connection errors or busy sessions. A claimed
    // reply belongs to native admission until it succeeds or the user cancels.
    return this.db.transaction(() => {
      const waits = this.db.prepare(`
        SELECT w.*, p.uid_validity, COALESCE(p.after_uid, 0) AS after_uid
        FROM mailbox_reply_waits w JOIN sessions s ON s.id = w.session_id
        LEFT JOIN mailbox_reply_scans p ON p.wait_id = w.id
        WHERE w.admitted_at IS NULL AND w.cancelled_at IS NULL AND s.is_deleted = 0
          AND (w.continuation_id IS NOT NULL OR (w.created_at > ? AND COALESCE(p.next_check_at, 0) <= ?))
        ORDER BY p.checked_at, w.created_at, w.id LIMIT ?
      `).all(now - MAILBOX_REPLY_POLL.lifetimeMs, now, MAILBOX_REPLY_POLL.batchSize) as PollWait[];
      const attempt = this.db.prepare(`
        INSERT INTO mailbox_reply_scans (wait_id, checked_at, next_check_at) VALUES (?, ?, ?)
        ON CONFLICT(wait_id) DO UPDATE SET checked_at = excluded.checked_at, next_check_at = excluded.next_check_at
      `);
      for (const wait of waits) {
        // Failed scans and body reads retain this backoff. Successful scans
        // can shorten it for a recent send or a partially consumed page.
        attempt.run(wait.id, now, now + MAILBOX_REPLY_POLL.idleIntervalMs);
      }
      return waits;
    })();
  }

  saveProgress(wait: PollWait, uidValidity: number, afterUid: number, hasMore: boolean): void {
    this.db.prepare(`
      UPDATE mailbox_reply_scans SET uid_validity = ?, after_uid = ?,
        next_check_at = CASE WHEN ? OR checked_at < ? THEN 0 ELSE next_check_at END
      WHERE wait_id = ?
    `).run(uidValidity, afterUid, Number(hasMore), wait.created_at + MAILBOX_REPLY_POLL.recentMs, wait.id);
  }

  findContinuation(sessionId: string, continuationId: string): MailboxReplyWait | undefined {
    return this.db.prepare(`
      SELECT * FROM mailbox_reply_waits WHERE session_id = ? AND continuation_id = ? AND cancelled_at IS NULL
    `).get(sessionId, continuationId) as MailboxReplyWait | undefined;
  }

  /**
   * A wait takes one mail. Forwarding and reply polling run independently, so whichever sees a match
   * first records it here. Returns whether this mail is the recorded one.
   */
  reserve(waitId: string, header: ReplyHeaders): boolean {
    const mail = normalizeReferences(header.messageId)[0] ?? `uid:${header.uid}`;
    const row = this.db.prepare(`
      UPDATE mailbox_reply_waits SET reserved_mail = COALESCE(reserved_mail, ?) WHERE id = ? RETURNING reserved_mail
    `).get(mail, waitId) as { reserved_mail: string } | undefined;
    return row?.reserved_mail === mail;
  }

  claim(wait: MailboxReplyWait, reply: AcceptedReply): MailboxReplyWait | undefined {
    const result = this.db.prepare(`
      UPDATE mailbox_reply_waits SET reply_json = ?, continuation_id = ?
      WHERE id = ? AND reply_json IS NULL AND cancelled_at IS NULL AND created_at > ?
        AND EXISTS (SELECT 1 FROM sessions WHERE id = session_id AND is_deleted = 0)
      RETURNING *
    `).get(JSON.stringify(reply), `${wait.id}-reply`, wait.id, Date.now() - MAILBOX_REPLY_POLL.lifetimeMs);
    return result as MailboxReplyWait | undefined;
  }

  missingEndReceipts(now: number): MailboxReplyWait[] {
    return this.db.prepare(`
      SELECT w.* FROM mailbox_reply_waits w JOIN sessions s ON s.id = w.session_id
      WHERE s.is_deleted = 0 AND w.admitted_at IS NULL
        AND (w.cancelled_at IS NOT NULL OR (w.reply_json IS NULL AND w.created_at <= ?))
        AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.id = w.id || '-ended' AND m.session_id = w.session_id)
      ORDER BY w.created_at LIMIT ?
    `).all(now - MAILBOX_REPLY_POLL.lifetimeMs, MAILBOX_REPLY_POLL.batchSize) as MailboxReplyWait[];
  }

  cancelForSession(sessionId: string, now: number): MailboxReplyWait[] {
    return this.db.prepare(`
      UPDATE mailbox_reply_waits SET cancelled_at = ?
      WHERE session_id = ? AND cancelled_at IS NULL AND admitted_at IS NULL
        AND (reply_json IS NOT NULL OR created_at > ?)
        AND NOT EXISTS (SELECT 1 FROM durable_runs WHERE run_id = continuation_id)
      RETURNING *
    `).all(now, sessionId, now - MAILBOX_REPLY_POLL.lifetimeMs) as MailboxReplyWait[];
  }

  markAdmitted(id: string, now: number): void {
    this.db.prepare('UPDATE mailbox_reply_waits SET admitted_at = ? WHERE id = ? AND admitted_at IS NULL')
      .run(now, id);
  }
}

export function getMailboxWaitStore(): MailboxWaitStore | undefined {
  const db = getDatabase().getDb();
  return db ? new MailboxWaitStore(db) : undefined;
}
