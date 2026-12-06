// N-FIX-CLOUD-RUN-DUPLICATE-EXECUTION-STUCK-RUNNING ⑤：启动清算删掉已有终态兄弟行的
// cloud: running/interrupted 幽灵行（同 job_id + 同 started_at 的一次云端运行被 started/finished
// 两帧拆成两行时的 started 残留）；没有终态兄弟的孤行不删，留给 markInterruptedCronExecutions。
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

const state = vi.hoisted(() => ({ db: null as BetterSqlite3.Database | null }));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));

import { deleteSettledCloudGhostExecutions, markInterruptedCronExecutions } from '../../../src/host/cron/cronPersistence';

const SCHEMA = `
  CREATE TABLE cron_jobs (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    schedule_type TEXT NOT NULL, schedule TEXT NOT NULL, action TEXT NOT NULL,
    runs_on TEXT NOT NULL DEFAULT 'local', max_run_budget REAL, max_runs INTEGER,
    run_count INTEGER NOT NULL DEFAULT 0, min_interval_seconds INTEGER NOT NULL DEFAULT 60,
    result_channel TEXT, cloud_job_id TEXT, enabled INTEGER NOT NULL DEFAULT 1,
    max_retries INTEGER DEFAULT 0, retry_delay INTEGER DEFAULT 5000, timeout INTEGER DEFAULT 60000,
    tags TEXT, metadata TEXT DEFAULT '{}', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  );
  CREATE TABLE cron_executions (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, duration INTEGER,
    result TEXT, error TEXT, retry_attempt INTEGER NOT NULL DEFAULT 0, exit_code INTEGER,
    trigger_json TEXT, cost_usd REAL, push_note TEXT, flat_fee INTEGER,
    FOREIGN KEY (job_id) REFERENCES cron_jobs(id) ON DELETE CASCADE
  );
`;

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cron-cloud-ghost-')));
  state.db = new Database(path.join(dir, 'cron.db'));
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
  state.db.prepare(`
    INSERT INTO cron_jobs (id, name, schedule_type, schedule, action, runs_on, created_at, updated_at)
    VALUES ('job-1', 'cloud job', 'every', '{}', '{}', 'cloud', 1, 1)
  `).run();
});
afterEach(() => {
  state.db?.close();
  state.db = null;
  rmSync(dir, { recursive: true, force: true });
});

function insertExecution(row: {
  id: string;
  jobId?: string;
  status: string;
  scheduledAt: number;
  startedAt?: number;
  completedAt?: number;
}): void {
  state.db!.prepare(`
    INSERT INTO cron_executions (id, job_id, status, scheduled_at, started_at, completed_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(row.id, row.jobId ?? 'job-1', row.status, row.scheduledAt, row.startedAt ?? null, row.completedAt ?? null);
}

function listExecutions(): Array<{ id: string; status: string }> {
  return state.db!.prepare('SELECT id, status FROM cron_executions ORDER BY id').all() as Array<{ id: string; status: string }>;
}

describe('deleteSettledCloudGhostExecutions 启动清算', () => {
  it('deletes a running cloud ghost row whose terminal sibling exists, keeps lone ghosts', async () => {
    // 同一次云端运行：started 帧行（幽灵）+ finished 帧行（终态兄弟），同 job_id、同 started_at。
    insertExecution({ id: 'cloud:remote-1:1795880325302', status: 'running', scheduledAt: 1795880325302, startedAt: 1795880325302 });
    insertExecution({ id: 'cloud:manual:remote-1:1795880325290:4', status: 'completed', scheduledAt: 1795880325302, startedAt: 1795880325302, completedAt: 1795880342113 });
    // 孤立幽灵：没有终态兄弟行，不许删。
    insertExecution({ id: 'cloud:remote-2:1795880500000', status: 'running', scheduledAt: 1795880500000, startedAt: 1795880500000 });
    // 非 cloud: 前缀的本地 running 行，不许删。
    insertExecution({ id: 'exec-local-1', status: 'running', scheduledAt: 1795880500000, startedAt: 1795880500000 });
    // started_at 不同的「兄弟」不算同一趟运行，幽灵保留。
    insertExecution({ id: 'cloud:remote-3:1795880600000', status: 'running', scheduledAt: 1795880600000, startedAt: 1795880600000 });
    insertExecution({ id: 'cloud:manual:remote-3:other:5', status: 'completed', scheduledAt: 1795880600100, startedAt: 1795880600100, completedAt: 1795880605000 });

    await deleteSettledCloudGhostExecutions();

    expect(listExecutions()).toEqual([
      { id: 'cloud:manual:remote-1:1795880325290:4', status: 'completed' },
      { id: 'cloud:manual:remote-3:other:5', status: 'completed' },
      { id: 'cloud:remote-2:1795880500000', status: 'running' },
      { id: 'cloud:remote-3:1795880600000', status: 'running' },
      { id: 'exec-local-1', status: 'running' },
    ]);
  });

  it('deletes an interrupted cloud ghost row with a terminal sibling, and runs before the interrupted sweep', async () => {
    // 重启把幽灵翻成 interrupted 后（或本身就是 interrupted），有终态兄弟的仍被清掉。
    insertExecution({ id: 'cloud:remote-1:1795880325302', status: 'interrupted', scheduledAt: 1795880325302, startedAt: 1795880325302 });
    insertExecution({ id: 'cloud:manual:remote-1:1795880325290:4', status: 'failed', scheduledAt: 1795880325302, startedAt: 1795880325302, completedAt: 1795880342113 });

    // 与 cronService.initialize 的真实顺序一致：先清幽灵，再翻 interrupted。
    await deleteSettledCloudGhostExecutions();
    await markInterruptedCronExecutions();

    expect(listExecutions()).toEqual([
      { id: 'cloud:manual:remote-1:1795880325290:4', status: 'failed' },
    ]);
  });
});
