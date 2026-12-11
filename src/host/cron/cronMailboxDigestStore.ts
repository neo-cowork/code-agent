import { v4 as uuidv4 } from 'uuid';
import { getDatabase } from '../services/core/databaseService';

export interface MailboxDigestCursor {
  jobId: string;
  accountId: string;
  mailbox: string;
  bindingKey: string;
  uidValidity: number;
  highWaterUid: number;
  lastPollStatus: 'ok' | 'error';
  lastPollError: string | null;
  lastPolledAt: number | null;
  updatedAt: number;
}

export interface MailboxDigestStoredItem {
  id: string;
  jobId: string;
  itemKey: string;
  messageIdHeader: string | null;
  accountId: string;
  mailbox: string;
  uidValidity: number;
  uid: number;
  senderAddress: string;
  fromHeader: string;
  subject: string;
  receivedAt: number | null;
  bodyText: string;
  bodyTruncated: boolean;
  status: 'queued' | 'consumed';
  consumedExecutionId: string | null;
  consumedSessionId: string | null;
  consumedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface InsertMailboxDigestItemInput {
  jobId: string;
  itemKey: string;
  messageIdHeader: string | null;
  accountId: string;
  mailbox: string;
  uidValidity: number;
  uid: number;
  senderAddress: string;
  fromHeader: string;
  subject: string;
  receivedAt: number | null;
  bodyText: string;
  bodyTruncated: boolean;
  createdAt?: number;
  updatedAt?: number;
}

export interface CronMailboxDigestStore {
  loadCursor(jobId: string): MailboxDigestCursor | null;
  saveCursor(cursor: Omit<MailboxDigestCursor, 'updatedAt'> & { updatedAt?: number }): boolean;
  recordPollError(jobId: string, errorCode: string, polledAt?: number): boolean;
  clearUnconsumedItems(jobId: string): void;
  deleteJobState(jobId: string): void;
  hasItem(jobId: string, accountId: string, itemKey: string, messageIdHeader?: string | null): boolean;
  insertQueuedItem(item: InsertMailboxDigestItemInput): boolean;
  listQueuedItems(jobId: string, limit: number): MailboxDigestStoredItem[];
  markItemsConsumed(
    jobId: string,
    itemKeys: readonly string[],
    receipt: { executionId?: string; sessionId: string; consumedAt?: number },
  ): number;
}

interface CursorRow {
  job_id: string;
  account_id: string;
  mailbox: string;
  binding_key: string;
  uid_validity: number;
  high_water_uid: number;
  last_poll_status: 'ok' | 'error';
  last_poll_error: string | null;
  last_polled_at: number | null;
  updated_at: number;
}

interface ItemRow {
  id: string;
  job_id: string;
  item_key: string;
  message_id_header: string | null;
  account_id: string;
  mailbox: string;
  uid_validity: number;
  uid: number;
  sender_address: string;
  from_header: string;
  subject: string;
  received_at: number | null;
  body_text: string;
  body_truncated: number;
  status: 'queued' | 'consumed';
  consumed_execution_id: string | null;
  consumed_session_id: string | null;
  consumed_at: number | null;
  created_at: number;
  updated_at: number;
}

function mapCursor(row: CursorRow): MailboxDigestCursor {
  return {
    jobId: row.job_id,
    accountId: row.account_id,
    mailbox: row.mailbox,
    bindingKey: row.binding_key,
    uidValidity: row.uid_validity,
    highWaterUid: row.high_water_uid,
    lastPollStatus: row.last_poll_status === 'error' ? 'error' : 'ok',
    lastPollError: row.last_poll_error ?? null,
    lastPolledAt: row.last_polled_at ?? null,
    updatedAt: row.updated_at,
  };
}

function mapItem(row: ItemRow): MailboxDigestStoredItem {
  return {
    id: row.id,
    jobId: row.job_id,
    itemKey: row.item_key,
    messageIdHeader: row.message_id_header ?? null,
    accountId: row.account_id,
    mailbox: row.mailbox,
    uidValidity: row.uid_validity,
    uid: row.uid,
    senderAddress: row.sender_address,
    fromHeader: row.from_header,
    subject: row.subject,
    receivedAt: row.received_at ?? null,
    bodyText: row.body_text,
    bodyTruncated: row.body_truncated === 1,
    status: row.status === 'consumed' ? 'consumed' : 'queued',
    consumedExecutionId: row.consumed_execution_id ?? null,
    consumedSessionId: row.consumed_session_id ?? null,
    consumedAt: row.consumed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function normalizeMessageIdHeader(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase() ?? '';
  return trimmed || null;
}

export const sqliteCronMailboxDigestStore: CronMailboxDigestStore = {
  loadCursor(jobId) {
    const db = getDatabase().getDb();
    if (!db) return null;
    const row = db.prepare(`
      SELECT job_id, account_id, mailbox, binding_key, uid_validity, high_water_uid,
             last_poll_status, last_poll_error, last_polled_at, updated_at
      FROM cron_mailbox_digest_cursors
      WHERE job_id = ?
    `).get(jobId) as CursorRow | undefined;
    return row ? mapCursor(row) : null;
  },

  saveCursor(cursor) {
    const db = getDatabase().getDb();
    if (!db) return false;
    const updatedAt = cursor.updatedAt ?? Date.now();
    db.prepare(`
      INSERT INTO cron_mailbox_digest_cursors (
        job_id, account_id, mailbox, binding_key, uid_validity, high_water_uid,
        last_poll_status, last_poll_error, last_polled_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        account_id = excluded.account_id,
        mailbox = excluded.mailbox,
        binding_key = excluded.binding_key,
        uid_validity = excluded.uid_validity,
        high_water_uid = excluded.high_water_uid,
        last_poll_status = excluded.last_poll_status,
        last_poll_error = excluded.last_poll_error,
        last_polled_at = excluded.last_polled_at,
        updated_at = excluded.updated_at
    `).run(
      cursor.jobId,
      cursor.accountId,
      cursor.mailbox,
      cursor.bindingKey,
      cursor.uidValidity,
      cursor.highWaterUid,
      cursor.lastPollStatus,
      cursor.lastPollError,
      cursor.lastPolledAt,
      updatedAt,
    );
    return true;
  },

  recordPollError(jobId, errorCode, polledAt) {
    const db = getDatabase().getDb();
    if (!db) return false;
    const now = polledAt ?? Date.now();
    const result = db.prepare(`
      UPDATE cron_mailbox_digest_cursors
      SET last_poll_status = 'error',
          last_poll_error = ?,
          last_polled_at = ?,
          updated_at = ?
      WHERE job_id = ?
    `).run(errorCode, now, now, jobId);
    return result.changes > 0;
  },

  clearUnconsumedItems(jobId) {
    const db = getDatabase().getDb();
    if (!db) return;
    db.prepare(`
      DELETE FROM cron_mailbox_digest_items
      WHERE job_id = ? AND status = 'queued'
    `).run(jobId);
  },

  deleteJobState(jobId) {
    const db = getDatabase().getDb();
    if (!db) return;
    db.prepare('DELETE FROM cron_mailbox_digest_items WHERE job_id = ?').run(jobId);
    db.prepare('DELETE FROM cron_mailbox_digest_cursors WHERE job_id = ?').run(jobId);
  },

  hasItem(jobId, accountId, itemKey, messageIdHeader) {
    const db = getDatabase().getDb();
    if (!db) return false;
    const byKey = db.prepare(`
      SELECT 1 FROM cron_mailbox_digest_items
      WHERE job_id = ? AND item_key = ?
      LIMIT 1
    `).get(jobId, itemKey);
    if (byKey) return true;
    const normalizedMsgId = normalizeMessageIdHeader(messageIdHeader);
    if (!normalizedMsgId) return false;
    const byMsgId = db.prepare(`
      SELECT 1 FROM cron_mailbox_digest_items
      WHERE job_id = ? AND account_id = ? AND message_id_header = ?
      LIMIT 1
    `).get(jobId, accountId.toLowerCase(), normalizedMsgId);
    return Boolean(byMsgId);
  },

  insertQueuedItem(item) {
    const db = getDatabase().getDb();
    if (!db) return false;
    const now = item.updatedAt ?? item.createdAt ?? Date.now();
    const createdAt = item.createdAt ?? now;
    const normalizedMsgId = normalizeMessageIdHeader(item.messageIdHeader);
    const result = db.prepare(`
      INSERT OR IGNORE INTO cron_mailbox_digest_items (
        id, job_id, item_key, message_id_header, account_id, mailbox,
        uid_validity, uid, sender_address, from_header, subject, received_at,
        body_text, body_truncated, status, consumed_execution_id,
        consumed_session_id, consumed_at, created_at, updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', NULL, NULL, NULL, ?, ?)
    `).run(
      uuidv4(),
      item.jobId,
      item.itemKey,
      normalizedMsgId,
      item.accountId.toLowerCase(),
      item.mailbox,
      item.uidValidity,
      item.uid,
      item.senderAddress.toLowerCase(),
      item.fromHeader,
      item.subject,
      item.receivedAt,
      item.bodyText,
      item.bodyTruncated ? 1 : 0,
      createdAt,
      now,
    );
    return result.changes > 0;
  },

  listQueuedItems(jobId, limit) {
    const db = getDatabase().getDb();
    if (!db) return [];
    const rows = db.prepare(`
      SELECT id, job_id, item_key, message_id_header, account_id, mailbox,
             uid_validity, uid, sender_address, from_header, subject, received_at,
             body_text, body_truncated, status, consumed_execution_id,
             consumed_session_id, consumed_at, created_at, updated_at
      FROM cron_mailbox_digest_items
      WHERE job_id = ? AND status = 'queued'
      ORDER BY uid_validity ASC, uid ASC
      LIMIT ?
    `).all(jobId, limit) as ItemRow[];
    return rows.map(mapItem);
  },

  markItemsConsumed(jobId, itemKeys, receipt) {
    if (itemKeys.length === 0) return 0;
    const db = getDatabase().getDb();
    if (!db) return 0;
    const consumedAt = receipt.consumedAt ?? Date.now();
    const stmt = db.prepare(`
      UPDATE cron_mailbox_digest_items
      SET status = 'consumed',
          consumed_execution_id = ?,
          consumed_session_id = ?,
          consumed_at = ?,
          updated_at = ?
      WHERE job_id = ? AND item_key = ? AND status = 'queued'
    `);
    let updated = 0;
    for (const itemKey of itemKeys) {
      const res = stmt.run(
        receipt.executionId ?? null,
        receipt.sessionId,
        consumedAt,
        consumedAt,
        jobId,
        itemKey,
      );
      updated += res.changes;
    }
    return updated;
  },
};
