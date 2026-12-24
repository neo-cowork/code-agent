import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import type { CronJobExecution } from '../../../../src/shared/contract/cron';
import { patchCachedCronExecutionSettlement } from '../../../../src/host/cron/cronPersistence';
import { finishWakeExecution } from '../../../../src/host/services/roleAssets/roleWakeStartupRecovery';

vi.unmock('better-sqlite3');
const cache = vi.hoisted(() => new Map<string, CronJobExecution[]>());
vi.mock('../../../../src/host/cron/cronService', async () => {
  const { patchCachedCronExecutionSettlement: patch } = await import('../../../../src/host/cron/cronPersistence');
  return { peekCronService: () => ({
    syncCachedExecutionSettlement: (execution: Pick<CronJobExecution, 'id' | 'jobId'>, settlement: Parameters<typeof patch>[2]) =>
      patch(cache, execution, settlement),
  }) };
});

it('a wake settled after restart updates the cached cron execution, not only the database row', async () => {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE cron_executions (id TEXT PRIMARY KEY, job_id TEXT NOT NULL, session_id TEXT, status TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL, started_at INTEGER, completed_at INTEGER, duration INTEGER, result TEXT, error TEXT)`);
  db.prepare(`INSERT INTO cron_executions (id, job_id, status, scheduled_at, started_at) VALUES ('exec-1', 'job-1', 'running', 1000, 1000)`).run();
  cache.set('job-1', [{ id: 'exec-1', jobId: 'job-1', status: 'running', scheduledAt: 1000, startedAt: 1000, retryAttempt: 0 }]);

  finishWakeExecution(db, 'exec-1', 'completed', 4000, { sessionId: 'wake-session', decision: 'report' } as never);

  expect(db.prepare(`SELECT status, duration FROM cron_executions WHERE id='exec-1'`).get()).toEqual({ status: 'completed', duration: 3000 });
  await vi.waitFor(() => expect(cache.get('job-1')?.[0]).toMatchObject({
    status: 'completed', completedAt: 4000, duration: 3000, sessionId: 'wake-session', result: { decision: 'report' },
  }));
  db.close();
});

it('the settlement patch leaves other cached executions and unset fields alone', () => {
  const executions = new Map<string, CronJobExecution[]>([['job-1', [
    { id: 'a', jobId: 'job-1', status: 'running', scheduledAt: 1, retryAttempt: 0, sessionId: 'keep' },
    { id: 'b', jobId: 'job-1', status: 'running', scheduledAt: 2, retryAttempt: 0 },
  ]]]);
  patchCachedCronExecutionSettlement(executions, { id: 'a', jobId: 'job-1' }, { status: 'failed', completedAt: 9, error: 'used up' });
  expect(executions.get('job-1')).toEqual([
    { id: 'a', jobId: 'job-1', status: 'failed', scheduledAt: 1, retryAttempt: 0, sessionId: 'keep', completedAt: 9, error: 'used up' },
    { id: 'b', jobId: 'job-1', status: 'running', scheduledAt: 2, retryAttempt: 0 },
  ]);
});
