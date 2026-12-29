import type Database from 'better-sqlite3';

/** One write a tool call announced. The row is made just before the call writes, the digest right after. */
export interface WriteRecord {
  file: string;
  call: string;
  at: number;
  /** Content the call left behind. Missing for binary files and for a call that has not returned. */
  digest: string | null;
  /** What the call found, which is what the writer before it had left. Kept for text files. */
  before: string | null;
}

// Rewind retains the first uncertain checkpoint per path. A later tool call
// still needs attribution until its primary turn finishes, without changing
// the original rewind window or storing a second copy of the file. The rows are
// durable because a turn can resume after a restart without writing again.
export function noteRepeatedTarget(db: Database.Database, id: string, messageId: string, at = Date.now()) {
  db.prepare('DELETE FROM repeated_write_targets WHERE checkpoint_id NOT IN (SELECT id FROM file_checkpoints)').run();
  db.prepare('INSERT OR REPLACE INTO repeated_write_targets VALUES(?,?,?)').run(id, messageId, at);
}

/** Every recorded write of a session, oldest first, whichever run or chat turn made it. */
export function recordedWrites(db: Database.Database, sessionId: string): WriteRecord[] {
  return db.prepare(`SELECT file_path AS file, message_id AS call, created_at AS at, replace(post_write_digest,'sha256:','') AS digest,
      original_content AS before FROM file_checkpoints WHERE session_id=?
    UNION ALL SELECT c.file_path, t.message_id, t.created_at, NULL, NULL
      FROM repeated_write_targets t JOIN file_checkpoints c ON c.id=t.checkpoint_id WHERE c.session_id=?
    ORDER BY at`).all(sessionId, sessionId) as WriteRecord[];
}

/** Whether a record belongs to one of these calls. A program numbers the calls it makes after its own id. */
export function madeBy(calls: Iterable<string>): (record: WriteRecord) => boolean {
  const ids = new Set(calls);
  return record => ids.has(record.call.split(':nested:')[0]);
}
