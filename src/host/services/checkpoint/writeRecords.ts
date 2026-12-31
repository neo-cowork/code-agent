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

/**
 * Drop checkpoints that rewind has no room for. Rewind keeps a fixed number per session, but who wrote a file
 * must stay known until the runs and the turn that were open at the time have settled. So the write itself is
 * kept. What the call found is kept only for a session with an item, and only if another recorded write had
 * left it there.
 */
export function retireCheckpoints(db: Database.Database, ids: readonly string[]): void {
  const list = JSON.stringify(ids);
  const gone = 'FROM file_checkpoints c JOIN json_each(?) gone ON gone.value=c.id';
  db.transaction(() => {
    db.prepare(`INSERT OR IGNORE INTO retired_writes(checkpoint_id,session_id,file,call,at,digest,before)
      SELECT c.id, c.session_id, c.file_path, c.message_id, c.created_at, c.post_write_digest, CASE WHEN
        EXISTS (SELECT 1 FROM session_items i WHERE i.session_id=c.session_id)
        AND (EXISTS (SELECT 1 FROM retired_writes w WHERE w.session_id=c.session_id AND w.file=c.file_path)
          OR EXISTS (SELECT 1 FROM file_checkpoints w WHERE w.session_id=c.session_id AND w.file_path=c.file_path AND w.rowid<c.rowid))
        THEN c.original_content END ${gone}
      UNION ALL SELECT c.id, c.session_id, c.file_path, t.message_id, t.created_at, NULL, NULL
        ${gone} JOIN repeated_write_targets t ON t.checkpoint_id=c.id`).run(list, list);
    db.prepare('DELETE FROM file_checkpoints WHERE id IN (SELECT value FROM json_each(?))').run(list);
  })();
}

/** A call can return after rewind gave up its checkpoint. */
export function noteRetiredDigest(db: Database.Database, checkpointId: string, digest: string): void {
  db.prepare('UPDATE retired_writes SET digest=? WHERE checkpoint_id=?').run(digest, checkpointId);
}

/** Forget the retired writes of a session made before `until`, except those a run that is still open may need. */
export function clearRetiredWrites(db: Database.Database, sessionId: string, until: number): void {
  db.prepare(`DELETE FROM retired_writes WHERE session_id=? AND at < min(?, coalesce((SELECT min(r.started_at) FROM item_runs r
    JOIN session_items i ON i.id=r.item_id WHERE i.session_id=? AND r.terminal=0), ?))`).run(sessionId, until, sessionId, until);
}

/** Every recorded write of a session, oldest first, whichever run or chat turn made it. */
export function recordedWrites(db: Database.Database, sessionId: string): WriteRecord[] {
  return db.prepare(`SELECT file_path AS file, message_id AS call, created_at AS at, replace(post_write_digest,'sha256:','') AS digest,
      original_content AS before FROM file_checkpoints WHERE session_id=?
    UNION ALL SELECT c.file_path, t.message_id, t.created_at, NULL, NULL
      FROM repeated_write_targets t JOIN file_checkpoints c ON c.id=t.checkpoint_id WHERE c.session_id=?
    UNION ALL SELECT file, call, at, replace(digest,'sha256:',''), before FROM retired_writes WHERE session_id=?
    ORDER BY at`).all(sessionId, sessionId, sessionId) as WriteRecord[];
}

/** Whether a record belongs to one of these calls. A program numbers the calls it makes after its own id. */
export function madeBy(calls: Iterable<string>): (record: WriteRecord) => boolean {
  const ids = new Set(calls);
  return record => ids.has(record.call.split(':nested:')[0]);
}
