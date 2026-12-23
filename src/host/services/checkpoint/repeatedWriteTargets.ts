import type Database from 'better-sqlite3';

// Rewind retains the first uncertain checkpoint per path. A later tool call
// still needs attribution until its primary turn finishes, without changing
// the original rewind window or storing a second copy of the file.
function ensureTargets(db: Database.Database) {
  db.exec(`CREATE TEMP TABLE IF NOT EXISTS repeated_write_targets (
    checkpoint_id TEXT PRIMARY KEY, message_id TEXT NOT NULL, created_at INTEGER NOT NULL
  )`);
}

export function noteRepeatedTarget(db: Database.Database, id: string, messageId: string, at = Date.now()) {
  ensureTargets(db);
  db.prepare('DELETE FROM repeated_write_targets WHERE checkpoint_id NOT IN (SELECT id FROM file_checkpoints)').run();
  db.prepare('INSERT OR REPLACE INTO repeated_write_targets VALUES(?,?,?)').run(id, messageId, at);
}

export function repeatedTargets(db: Database.Database, sessionId: string, start: number, end: number, calls?: string[]) {
  ensureTargets(db);
  return db.prepare(`SELECT c.file_path FROM repeated_write_targets t JOIN file_checkpoints c ON c.id=t.checkpoint_id
    WHERE c.session_id=? AND t.created_at BETWEEN ? AND ?
    AND (? IS NULL OR t.message_id IN (SELECT value FROM json_each(?)))`)
    .pluck().all(sessionId, start, end, calls ? 1 : null, JSON.stringify(calls ?? [])) as string[];
}
