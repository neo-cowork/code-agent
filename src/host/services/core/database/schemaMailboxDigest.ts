import type BetterSqlite3 from 'better-sqlite3';

/**
 * Durable cursor and intake/consumption tables for scheduled mailbox digest
 * subscriptions (N-CONNECTOR-AGENTMAIL-PHASE2-DIGEST). Kept strictly separate
 * from cron_mail_watermarks and mailbox_follow_ups used by the forwarding job.
 */
export function applyMailboxDigestSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cron_mailbox_digest_cursors (
      job_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      mailbox TEXT NOT NULL,
      binding_key TEXT NOT NULL,
      uid_validity INTEGER NOT NULL,
      high_water_uid INTEGER NOT NULL,
      last_poll_status TEXT NOT NULL DEFAULT 'ok' CHECK (last_poll_status IN ('ok', 'error')),
      last_poll_error TEXT,
      last_polled_at INTEGER,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cron_mailbox_digest_items (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      message_id_header TEXT,
      account_id TEXT NOT NULL,
      mailbox TEXT NOT NULL,
      uid_validity INTEGER NOT NULL,
      uid INTEGER NOT NULL,
      sender_address TEXT NOT NULL,
      from_header TEXT NOT NULL,
      subject TEXT NOT NULL,
      received_at INTEGER,
      body_text TEXT NOT NULL,
      body_truncated INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('queued', 'consumed')),
      consumed_execution_id TEXT,
      consumed_session_id TEXT,
      consumed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (job_id, item_key)
    );

    CREATE INDEX IF NOT EXISTS idx_cron_mailbox_digest_items_job_status
      ON cron_mailbox_digest_items (job_id, status, uid);

    CREATE INDEX IF NOT EXISTS idx_cron_mailbox_digest_items_job_msgid
      ON cron_mailbox_digest_items (job_id, account_id, message_id_header);
  `);
}
