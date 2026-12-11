import { randomUUID } from 'node:crypto';
import type { MailboxFollowUpView } from '../../shared/contract/mailboxFollowUp';
import { messageIds } from '../connectors/mailbox/messageHeaders';
import { getAuthService } from '../services/auth/authService';
import { getDatabase } from '../services/core/databaseService';

interface FollowUpRow {
  id: string;
  session_id: string;
  role_id: string | null;
  mailbox_account: string;
  initiator: string;
  subject: string | null;
  message_ids: string;
  counterparty_addresses: string | null;
  nudge_draft: string | null;
  nudged_at: number | null;
  nudge_sent_at: number | null;
  counterparty: string | null;
  promise: string | null;
  due_date: string | null;
  status: MailboxFollowUpView['status'];
  updated_at: number;
  created_at: number;
  tracking_receipt_at: number | null;
  reply_receipt_at: number | null;
}

interface MailboxFollowUpSendSource {
  roleId: string | null;
  mailboxAccount: string;
  initiator: string;
  subject: string | null;
  counterpartyAddresses: string[];
  messageIds: string[];
  nudgeDraft: string | null;
  open: boolean;
  reminded: boolean;
  nudgeSent: boolean;
}

function ownerId(): string | null {
  return getAuthService().getCurrentUser()?.id ?? null;
}

function jsonStringList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  } catch {
    return [];
  }
}

function toMailboxFollowUpView(row: FollowUpRow, capableRoleIds: readonly string[]): MailboxFollowUpView {
  const nudgeSent = row.nudge_sent_at != null;
  const expertCannotSend = row.role_id != null && !capableRoleIds.includes(row.role_id);
  const canSend = !expertCannotSend
    && !nudgeSent
    && row.status === 'open'
    && row.nudged_at != null
    && Boolean(row.nudge_draft?.trim())
    && jsonStringList(row.counterparty_addresses).length > 0;
  return {
    status: row.status,
    counterparty: row.counterparty,
    promise: row.promise,
    dueDate: row.due_date,
    nudgeDraft: row.nudge_draft,
    reminded: row.nudged_at !== null,
    canSend,
    expertCannotSend,
    nudgeSent,
  };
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

function readFollowUpRow(sessionId: string, id: string): FollowUpRow | undefined {
  return db().prepare('SELECT * FROM mailbox_follow_ups WHERE id = ? AND session_id = ?')
    .get(id, sessionId) as FollowUpRow | undefined;
}

export function readMailboxFollowUp(
  sessionId: string,
  id: string,
  capableRoleIds: readonly string[],
): MailboxFollowUpView | null {
  const row = readFollowUpRow(sessionId, id);
  return row ? toMailboxFollowUpView(row, capableRoleIds) : null;
}

export function readMailboxFollowUpSendSource(sessionId: string, id: string): MailboxFollowUpSendSource | null {
  const row = readFollowUpRow(sessionId, id);
  if (!row) return null;
  return {
    roleId: row.role_id,
    mailboxAccount: row.mailbox_account,
    initiator: row.initiator,
    subject: row.subject,
    counterpartyAddresses: jsonStringList(row.counterparty_addresses),
    messageIds: jsonStringList(row.message_ids),
    nudgeDraft: row.nudge_draft,
    open: row.status === 'open',
    reminded: row.nudged_at != null,
    nudgeSent: row.nudge_sent_at != null,
  };
}

export function claimMailboxFollowUpNudgeSend(sessionId: string, id: string): string | null {
  const claim = randomUUID();
  const result = db().prepare(`
    UPDATE mailbox_follow_ups SET nudge_send_claim = ?
    WHERE id = ? AND session_id = ? AND status = 'open' AND nudged_at IS NOT NULL
      AND nudge_sent_at IS NULL AND nudge_send_claim IS NULL
  `).run(claim, id, sessionId);
  return result.changes === 1 ? claim : null;
}

export function releaseMailboxFollowUpNudgeSend(sessionId: string, id: string, claim: string): void {
  db().prepare(`
    UPDATE mailbox_follow_ups SET nudge_send_claim = NULL
    WHERE id = ? AND session_id = ? AND nudge_send_claim = ?
  `).run(id, sessionId, claim);
}

export function markMailboxFollowUpNudgeSent(
  sessionId: string,
  id: string,
  claim: string,
  sentMessageId: string | null,
  updatedAt?: number,
): boolean {
  const connection = db();
  // A reply can close tracking while SMTP is in flight. The claim still owns the send receipt.
  const row = connection.prepare(`
    SELECT message_ids FROM mailbox_follow_ups
    WHERE id = ? AND session_id = ? AND nudge_send_claim = ?
  `).get(id, sessionId, claim) as { message_ids: string } | undefined;
  if (!row) return false;
  const ids = jsonStringList(row.message_ids);
  const bare = sentMessageId ? messageIds(sentMessageId)[0] : undefined;
  if (bare && !ids.includes(bare)) ids.push(bare);
  const at = updatedAt ?? Date.now();
  return connection.prepare(`
    UPDATE mailbox_follow_ups SET nudge_sent_at = ?, message_ids = ?, updated_at = ?, nudge_send_claim = NULL
    WHERE id = ? AND session_id = ? AND nudge_send_claim = ?
  `).run(at, JSON.stringify(ids), at, id, sessionId, claim).changes === 1;
}

export function updateMailboxFollowUp(
  sessionId: string,
  id: string,
  change: { dueDate: string } | { stop: true } | { received: true },
  capableRoleIds: readonly string[],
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
  return readMailboxFollowUp(sessionId, id, capableRoleIds);
}
