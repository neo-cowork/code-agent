import { randomUUID } from 'node:crypto';
import type { MailboxFollowUpView } from '../../shared/contract/mailboxFollowUp';
import { getAuthService } from '../services/auth/authService';
import { getDatabase } from '../services/core/databaseService';

interface FollowUpRow {
  id: string;
  session_id: string;
  role_id: string | null;
  subject: string | null;
  nudge_draft: string | null;
  nudged_at: number | null;
  counterparty: string | null;
  promise: string | null;
  due_date: string | null;
  status: MailboxFollowUpView['status'];
  updated_at: number;
  created_at: number;
  tracking_receipt_at: number | null;
  reply_receipt_at: number | null;
}

function ownerId(): string | null {
  return getAuthService().getCurrentUser()?.id ?? null;
}

function db() {
  const connection = getDatabase().getDb();
  if (!connection) throw new Error('MAILBOX_FOLLOW_UP_DB_UNAVAILABLE');
  return connection;
}

export function hasMailboxFollowUp(account: string, eventKey: string): boolean {
  return Boolean(db().prepare(
    'SELECT 1 FROM mailbox_follow_ups WHERE mailbox_account = ? AND event_key = ?',
  ).get(account, eventKey));
}

export function findUnassignedFollowUpThread(account: string): string | undefined {
  const row = db().prepare(`
    SELECT f.session_id FROM mailbox_follow_ups f JOIN sessions s ON s.id = f.session_id
    WHERE f.mailbox_account = ? AND f.role_id IS NULL AND s.is_deleted = 0 AND s.user_id IS ?
    ORDER BY f.created_at DESC LIMIT 1
  `).get(account, ownerId()) as Pick<FollowUpRow, 'session_id'> | undefined;
  return row?.session_id;
}

export function insertMailboxFollowUp(input: {
  account: string;
  eventKey: string;
  initiator: string;
  sessionId: string;
  roleId?: string;
  messageIds: string[];
  subject: string;
  counterpartyAddresses: string[];
  counterparty: string | null;
  promise: string | null;
  dueDate: string | null;
}, updatedAt?: number): void {
  const at = updatedAt ?? Date.now();
  db().prepare(`
    INSERT INTO mailbox_follow_ups (
      id, role_id, session_id, mailbox_account, event_key, initiator, message_ids,
      counterparty, promise, due_date, subject, counterparty_addresses, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
    ON CONFLICT (mailbox_account, event_key) DO NOTHING
  `).run(randomUUID(), input.roleId ?? null, input.sessionId, input.account, input.eventKey, input.initiator,
    JSON.stringify(input.messageIds), input.counterparty, input.promise, input.dueDate,
    input.subject, JSON.stringify(input.counterpartyAddresses),
    at, at);
}

export function closeMailboxFollowUps(account: string, senderAddress: string, replyIds: string[], updatedAt?: number): number {
  return db().prepare(`
    UPDATE mailbox_follow_ups SET status = 'closed', closed_reason = 'reply', updated_at = ?
    WHERE mailbox_account = ? AND status = 'open' AND initiator <> ?
      AND session_id IN (SELECT id FROM sessions WHERE user_id IS ? AND is_deleted = 0)
      AND EXISTS (
        SELECT 1 FROM json_each(message_ids) AS thread
        WHERE thread.value IN (SELECT value FROM json_each(?))
      )
  `).run(updatedAt ?? Date.now(), account, senderAddress, ownerId(), JSON.stringify(replyIds)).changes;
}

export function listPendingFollowUpReceipts(account: string): FollowUpRow[] {
  return db().prepare(`
    SELECT f.* FROM mailbox_follow_ups f JOIN sessions s ON s.id = f.session_id
    WHERE f.mailbox_account = ? AND s.is_deleted = 0 AND s.user_id IS ?
      AND (f.tracking_receipt_at IS NULL OR (f.status = 'closed' AND f.reply_receipt_at IS NULL))
    ORDER BY f.created_at
  `).all(account, ownerId()) as FollowUpRow[];
}

const awaitingNudge = "status = 'open' AND nudged_at IS NULL";

export function listDueMailboxFollowUps(account: string, day: string): Array<FollowUpRow & { due_date: string }> {
  return db().prepare(`
    SELECT f.* FROM mailbox_follow_ups f
    WHERE mailbox_account = ? AND ${awaitingNudge} AND due_date <= ?
      AND session_id IN (SELECT id FROM sessions WHERE user_id IS ? AND is_deleted = 0)
    ORDER BY due_date, created_at, id
  `).all(account, day, ownerId()) as Array<FollowUpRow & { due_date: string }>;
}

export function claimDueMailboxFollowUp(id: string, dueDate: string, draft: string | null, updatedAt?: number): boolean {
  const at = updatedAt ?? Date.now();
  return db().prepare(`
    UPDATE mailbox_follow_ups SET nudged_at = ?, nudge_draft = ?, updated_at = ?
    WHERE id = ? AND ${awaitingNudge} AND due_date = ?
      AND session_id IN (SELECT id FROM sessions WHERE user_id IS ? AND is_deleted = 0)
  `).run(at, draft, at, id, dueDate, ownerId()).changes === 1;
}

export function releaseDueMailboxFollowUp(id: string, claimAt: number, updatedAt?: number): void {
  db().prepare(`
    UPDATE mailbox_follow_ups SET nudged_at = NULL, nudge_draft = NULL, updated_at = ?
    WHERE id = ? AND nudged_at = ? AND status = 'open'
  `).run(updatedAt ?? Date.now(), id, claimAt);
}

export function markFollowUpReceipt(id: string, kind: 'tracking' | 'reply', at: number): void {
  const column = kind === 'tracking' ? 'tracking_receipt_at' : 'reply_receipt_at';
  db().prepare(`UPDATE mailbox_follow_ups SET ${column} = ? WHERE id = ?`).run(at, id);
}

export function readMailboxFollowUp(sessionId: string, id: string): MailboxFollowUpView | null {
  const row = db().prepare('SELECT * FROM mailbox_follow_ups WHERE id = ? AND session_id = ?')
    .get(id, sessionId) as FollowUpRow | undefined;
  return row ? {
    status: row.status,
    counterparty: row.counterparty,
    promise: row.promise,
    dueDate: row.due_date,
    nudgeDraft: row.nudge_draft,
    reminded: row.nudged_at !== null,
  } : null;
}

export function updateMailboxFollowUp(
  sessionId: string,
  id: string,
  change: { dueDate: string } | { stop: true } | { received: true },
  updatedAt?: number,
): MailboxFollowUpView | null {
  if ('received' in change) {
    const at = updatedAt ?? Date.now();
    db().prepare(`
      UPDATE mailbox_follow_ups SET status = 'closed', closed_reason = 'reply', reply_receipt_at = ?, updated_at = ?
      WHERE id = ? AND session_id = ? AND status = 'open' AND nudged_at IS NOT NULL
    `).run(at, at, id, sessionId);
  } else if ('stop' in change) {
    db().prepare(`
      UPDATE mailbox_follow_ups SET status = 'deleted', closed_reason = 'stopped', updated_at = ?
      WHERE id = ? AND session_id = ? AND status = 'open'
    `).run(updatedAt ?? Date.now(), id, sessionId);
  } else {
    db().prepare(`
      UPDATE mailbox_follow_ups SET due_date = ?, updated_at = ?
      WHERE id = ? AND session_id = ? AND ${awaitingNudge}
    `).run(change.dueDate, updatedAt ?? Date.now(), id, sessionId);
  }
  return readMailboxFollowUp(sessionId, id);
}
