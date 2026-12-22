import { expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { CRON_GUARDRAILS } from '../../../../src/shared/constants/timeouts';
import { getCronService } from '../../../../src/host/cron/cronService';
import { ToolRegistry } from '../../../../src/host/tools/registry';
import { registerMigratedTools } from '../../../../src/host/tools/modules';

vi.unmock('better-sqlite3');
const state = vi.hoisted(() => ({ db: null as Database.Database | null }));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../../src/host/agent/agentRegistry', () => ({ listAllAgents: () => [] }));

it('reports failed cron_jobs loads until reconciliation succeeds, including an empty table', async () => {
  const registry = new ToolRegistry();
  registerMigratedTools(registry);
  const handler = await registry.resolve('list_scheduled_tasks');
  const query = () => handler.execute({}, {
    sessionId: 'inventory', workingDir: '.', abortSignal: new AbortController().signal, emit: vi.fn(),
    logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }, async () => ({ allow: true }));
  const service = getCronService();
  const db = new Database(':memory:');
  const unavailable = { ok: false, code: 'INVENTORY_UNAVAILABLE' };
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  try {
    db.exec(`
      CREATE TABLE cron_executions (id TEXT, job_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER);
      CREATE TABLE cron_write_grant_migration (version INTEGER PRIMARY KEY, completed_at INTEGER);
      INSERT INTO cron_write_grant_migration VALUES (1, 0);
    `);
    state.db = db;
    await service.initialize();
    expect(await query()).toMatchObject(unavailable);
    db.exec('CREATE TABLE cron_jobs (id TEXT PRIMARY KEY)');
    await vi.advanceTimersByTimeAsync(CRON_GUARDRAILS.JOB_RECONCILE_TICK_MS);
    expect(await query()).toEqual({ ok: true, output: '[]' });
    state.db = null;
    await vi.advanceTimersByTimeAsync(CRON_GUARDRAILS.JOB_RECONCILE_TICK_MS);
    expect(await query()).toMatchObject(unavailable);
    await service.shutdown();
    expect(await query()).toMatchObject(unavailable);
    await expect(service.initialize()).rejects.toThrow(/DATABASE_UNAVAILABLE/);
    expect(await query()).toMatchObject(unavailable);
  } finally {
    await service.shutdown();
    vi.useRealTimers();
    state.db = null;
    db.close();
  }
});
