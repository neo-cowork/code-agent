import type BetterSqlite3 from 'better-sqlite3';

export function applyMailboxFollowUpsSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailbox_follow_ups (
      id TEXT PRIMARY KEY,
      role_id TEXT,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      mailbox_account TEXT NOT NULL,
      event_key TEXT NOT NULL,
      initiator TEXT NOT NULL,
      message_ids TEXT NOT NULL,
      counterparty TEXT,
      promise TEXT,
      due_date TEXT,
      subject TEXT,
      counterparty_addresses TEXT,
      nudged_at INTEGER,
      nudge_draft TEXT,
      nudge_sent_at INTEGER,
      nudge_send_claim TEXT,
      status TEXT NOT NULL CHECK (status IN ('open', 'closed', 'deleted')),
      closed_reason TEXT CHECK (closed_reason IN ('reply', 'stopped')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      tracking_receipt_at INTEGER,
      reply_receipt_at INTEGER,
      UNIQUE (mailbox_account, event_key)
    );
    CREATE INDEX IF NOT EXISTS idx_mailbox_follow_ups_account_status
      ON mailbox_follow_ups (mailbox_account, status);
  `);
}
