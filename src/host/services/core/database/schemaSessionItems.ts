import type Database from 'better-sqlite3';

export function applySessionItems(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS session_items (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      user_id TEXT, workspace TEXT NOT NULL, lane TEXT NOT NULL,
      title TEXT NOT NULL, source_id TEXT NOT NULL, source_text TEXT NOT NULL,
      expected TEXT NOT NULL, status TEXT NOT NULL, reason TEXT, missing TEXT, wait TEXT,
      version INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS session_items_active ON session_items(session_id,workspace,lane) WHERE status <> 'done';
    CREATE TABLE IF NOT EXISTS item_runs (
      run_id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES session_items(id) ON DELETE CASCADE,
      submission TEXT NOT NULL, title TEXT NOT NULL, started_at INTEGER NOT NULL,
      status TEXT NOT NULL, terminal INTEGER NOT NULL, process_id TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS item_runs_submission ON item_runs(item_id,submission);
    CREATE TABLE IF NOT EXISTS item_versions (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL REFERENCES session_items(id) ON DELETE CASCADE,
      origin TEXT NOT NULL, source TEXT NOT NULL, started_at INTEGER NOT NULL, files TEXT NOT NULL, text TEXT,
      UNIQUE(item_id,origin)
    );
    CREATE TABLE IF NOT EXISTS item_events (
      item_id TEXT NOT NULL REFERENCES session_items(id) ON DELETE CASCADE, version INTEGER NOT NULL,
      actor TEXT NOT NULL, kind TEXT NOT NULL, origin TEXT, created_at INTEGER NOT NULL,
      PRIMARY KEY(item_id,version)
    );
    CREATE TABLE IF NOT EXISTS repeated_write_targets (
      checkpoint_id TEXT NOT NULL, message_id TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY(checkpoint_id,message_id)
    );
    CREATE TABLE IF NOT EXISTS retired_writes (
      checkpoint_id TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      file TEXT NOT NULL, call TEXT NOT NULL, at INTEGER NOT NULL, digest TEXT, before TEXT,
      PRIMARY KEY(checkpoint_id,call)
    );
    CREATE INDEX IF NOT EXISTS retired_writes_file ON retired_writes(session_id,file);
  `);
}
