import type BetterSqlite3 from 'better-sqlite3';

export function applyMailboxForwardRedoSchema(db: BetterSqlite3.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mailbox_forward_redos (
      account TEXT NOT NULL,
      uid INTEGER NOT NULL,
      notice_id TEXT NOT NULL,
      role_id TEXT,
      PRIMARY KEY (account, uid, notice_id)
    );
  `);
}
