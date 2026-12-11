import type BetterSqlite3 from 'better-sqlite3';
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
  reply_json: string | null;
  continuation_id: string | null;
  admitted_at: number | null;
  cancelled_at: number | null;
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

export function isWaitOwnedReply(account: string, header: ReplyHeaders): boolean {
  const thread = normalizeReferences([header.inReplyTo ?? '', ...(header.references ?? [])]);
  if (!thread.length) return false;
  const db = getDatabase().getDb();
  if (!db) return false;
  const waits = db.prepare(`
    SELECT w.* FROM mailbox_reply_waits w JOIN sessions s ON s.id = w.session_id
    WHERE w.account = ? AND w.outbound_id IN (SELECT value FROM json_each(?))
      AND w.cancelled_at IS NULL AND s.is_deleted = 0
  `).all(account, JSON.stringify(thread)) as MailboxReplyWait[];
  return waits.some((wait) => {
    if (replyDecision(wait, account, header) !== 'match') return false;
    if (!wait.reply_json) return true;
    const reply = JSON.parse(wait.reply_json) as AcceptedReply;
    const messageId = normalizeReferences(header.messageId)[0];
    return messageId ? messageId === reply.messageId : !reply.messageId && header.uid === reply.uid;
  });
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

  listOpen(): MailboxReplyWait[] {
    return this.db.prepare(`
      SELECT w.* FROM mailbox_reply_waits w JOIN sessions s ON s.id = w.session_id
      WHERE w.admitted_at IS NULL AND w.cancelled_at IS NULL AND s.is_deleted = 0
      ORDER BY w.created_at, w.id
    `).all() as MailboxReplyWait[];
  }

  findContinuation(sessionId: string, continuationId: string): MailboxReplyWait | undefined {
    return this.db.prepare(`
      SELECT * FROM mailbox_reply_waits WHERE session_id = ? AND continuation_id = ? AND cancelled_at IS NULL
    `).get(sessionId, continuationId) as MailboxReplyWait | undefined;
  }

  claim(wait: MailboxReplyWait, reply: AcceptedReply): MailboxReplyWait | undefined {
    const result = this.db.prepare(`
      UPDATE mailbox_reply_waits SET reply_json = ?, continuation_id = ?
      WHERE id = ? AND reply_json IS NULL AND cancelled_at IS NULL
        AND EXISTS (SELECT 1 FROM sessions WHERE id = session_id AND is_deleted = 0)
      RETURNING *
    `).get(JSON.stringify(reply), `${wait.id}-reply`, wait.id);
    return result as MailboxReplyWait | undefined;
  }

  cancelForSession(sessionId: string, now: number): void {
    this.db.prepare(`
      UPDATE mailbox_reply_waits SET cancelled_at = ?
      WHERE session_id = ? AND cancelled_at IS NULL AND admitted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM durable_runs WHERE run_id = continuation_id)
    `).run(now, sessionId);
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
