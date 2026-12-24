import { getDatabase } from '../services/core/databaseService';

interface CronMailWatermark {
  binding: string;
  seenKeys: string[];
}

type CronMailWatermarkLoadResult =
  | { status: 'found'; watermark: CronMailWatermark }
  | { status: 'missing' }
  | { status: 'unavailable' };

export interface CronMailWatermarkStore {
  load(jobId: string): CronMailWatermarkLoadResult;
  save(jobId: string, binding: string, keys: readonly string[], updatedAt: number): 'ok' | 'unavailable';
  /** Recovery checkpoint, not a permission status. Kept separate so a paused job can still have no watermark. */
  catchUp?: {
    load(jobId: string): { binding: string; needsWideRead: boolean } | undefined;
    save(jobId: string, binding: string, needsWideRead: boolean): void;
    clear(jobId: string): void;
  };
}

interface CronMailWatermarkRow {
  binding: string;
  seen_keys: string;
}

function loadCronMailWatermark(jobId: string): CronMailWatermarkLoadResult {
  try {
    const db = getDatabase().getDb();
    if (!db) return { status: 'unavailable' };
    const row = db.prepare(
      'SELECT binding, seen_keys FROM cron_mail_watermarks WHERE job_id = ?',
    ).get(jobId) as CronMailWatermarkRow | undefined;
    if (!row) return { status: 'missing' };
    const parsed = JSON.parse(row.seen_keys) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((key: unknown) => typeof key === 'string')) {
      throw new Error('cron_mail_watermarks.seen_keys is not a string array');
    }
    return { status: 'found', watermark: { binding: row.binding, seenKeys: parsed as string[] } };
  } catch (error) {
    console.error('[CronMailWatermarkStore] Failed to load watermark:', error);
    return { status: 'unavailable' };
  }
}

function saveCronMailWatermark(
  jobId: string,
  binding: string,
  keys: readonly string[],
  updatedAt: number,
): 'ok' | 'unavailable' {
  try {
    const db = getDatabase().getDb();
    if (!db) return 'unavailable';
    db.prepare(`
      INSERT INTO cron_mail_watermarks (job_id, binding, seen_keys, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET
        binding = excluded.binding,
        seen_keys = excluded.seen_keys,
        updated_at = excluded.updated_at
    `).run(jobId, binding, JSON.stringify(keys), updatedAt);
    return 'ok';
  } catch (error) {
    console.error('[CronMailWatermarkStore] Failed to save watermark:', error);
    return 'unavailable';
  }
}

export const sqliteCronMailWatermarkStore: CronMailWatermarkStore = {
  load: loadCronMailWatermark,
  save: saveCronMailWatermark,
  catchUp: {
    load(jobId) {
      const row = getDatabase().getDb()?.prepare(
        'SELECT binding, needs_wide_read FROM cron_mail_permission_catchup WHERE job_id = ?',
      ).get(jobId) as { binding: string; needs_wide_read: number } | undefined;
      if (row) return { binding: row.binding, needsWideRead: row.needs_wide_read === 1 };
    },
    save(jobId, binding, needsWideRead) {
      getDatabase().getDb()?.prepare(`
        INSERT INTO cron_mail_permission_catchup (job_id, binding, needs_wide_read)
        VALUES (?, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET binding = excluded.binding, needs_wide_read = excluded.needs_wide_read
      `).run(jobId, binding, Number(needsWideRead));
    },
    clear(jobId) {
      getDatabase().getDb()?.prepare('DELETE FROM cron_mail_permission_catchup WHERE job_id = ?').run(jobId);
    },
  },
};
