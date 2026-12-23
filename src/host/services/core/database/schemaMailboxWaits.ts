import type BetterSqlite3 from 'better-sqlite3';

export function applyMailboxWaitsSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailbox_reply_waits (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      turn_id TEXT NOT NULL,
      source_message_id TEXT,
      send_execution_id TEXT NOT NULL UNIQUE,
      account TEXT NOT NULL,
      outbound_id TEXT NOT NULL,
      recipients_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      reserved_mail TEXT,
      reply_json TEXT,
      continuation_id TEXT UNIQUE,
      admitted_at INTEGER,
      cancelled_at INTEGER,
      UNIQUE (account, outbound_id)
    );
    CREATE TABLE IF NOT EXISTS mailbox_reply_scans (
      wait_id TEXT PRIMARY KEY REFERENCES mailbox_reply_waits(id) ON DELETE CASCADE,
      uid_validity INTEGER,
      after_uid INTEGER NOT NULL DEFAULT 0,
      checked_at INTEGER NOT NULL,
      next_check_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_mailbox_reply_wait_open
      ON mailbox_reply_waits (created_at) WHERE admitted_at IS NULL AND cancelled_at IS NULL;
  `);
}
