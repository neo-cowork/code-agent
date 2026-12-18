// N-CRON-FAILSTREAK-PERSIST-FIX ①②：连败计数从执行历史库读，跨重启不丢；
// 真 CronService.initialize/triggerJob/executeJob + 真 file-backed SQLite，shell 动作真执行。
import { mkdtempSync, realpathSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { notificationService } from '../../../src/host/services/infra/notificationService';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db }),
}));
vi.mock('../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  ipcHost: { handle: vi.fn() },
}));
vi.mock('../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: vi.fn(() => fake), logger: fake, default: fake };
});
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'zh' } }),
  }),
}));
vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => undefined),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn() },
}));
vi.mock('../../../src/host/services/wake/wakeService', () => ({
  getWakeService: () => ({
    onJobCompleted: vi.fn(async () => undefined),
    onEvent: vi.fn(async () => undefined),
  }),
}));
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({ on: vi.fn(), removeListener: vi.fn() }),
}));

import { CronService } from '../../../src/host/cron/cronService';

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
  CREATE TABLE permission_decisions (
    session_id TEXT, tool_name TEXT, final_outcome TEXT, reason TEXT
  );
  CREATE TABLE sessions (id TEXT PRIMARY KEY, origin TEXT);
`;

let dir: string;
let dbPath: string;
let okPath: string;

function openDb() {
  state.db?.close();
  state.db = new Database(dbPath);
  state.db.pragma('foreign_keys = ON');
}

async function startService() {
  const service = new CronService();
  await service.initialize();
  return service;
}

async function restartService(service: CronService) {
  await service.shutdown();
  openDb();
  return startService();
}

async function createControlledShellJob(service: CronService) {
  return service.createJob({
    name: '状态页检查',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 12, unit: 'hours' },
    action: { type: 'shell', command: `test -f ${JSON.stringify(okPath)}` },
    enabled: true,
    maxRetries: 0,
  });
}

async function expectFailedRuns(service: CronService, jobId: string, count: number) {
  for (let index = 0; index < count; index += 1) {
    await expect(service.triggerJob(jobId)).resolves.toMatchObject({ status: 'failed' });
  }
}

function executionStatuses(jobId: string): string[] {
  return (state.db!.prepare(
    'SELECT status FROM cron_executions WHERE job_id = ? ORDER BY scheduled_at ASC',
  ).all(jobId) as Array<{ status: string }>).map((row) => row.status);
}

function disableNoticeCount(): number {
  return vi.mocked(notificationService.notifyTaskComplete).mock.calls
    .filter((call) => String(call[0]?.summary).includes('连续失败 5 次已自动停用')).length;
}

beforeEach(() => {
  vi.mocked(notificationService.notifyTaskComplete).mockClear();
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cron-failstreak-restart-')));
  dbPath = path.join(dir, 'cron.db');
  okPath = path.join(dir, 'status-page-up');
  state.db = new Database(dbPath);
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
});

afterEach(() => {
  state.db?.close();
  state.db = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('cron 连败停用计数跨重启（real SQLite）', () => {
  it('① 第 5 次失败跨两次重启仍停用任务，并只发一条连败停用通知', async () => {
    let service = await startService();
    const job = await createControlledShellJob(service);

    await expectFailedRuns(service, job.id, 3);
    service = await restartService(service);
    await expectFailedRuns(service, job.id, 1);
    service = await restartService(service);
    await expectFailedRuns(service, job.id, 1);

    expect(executionStatuses(job.id)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed']);
    expect(service.getJob(job.id)?.enabled).toBe(false);
    expect(state.db!.prepare('SELECT enabled FROM cron_jobs WHERE id = ?').get(job.id)).toEqual({ enabled: 0 });
    expect(disableNoticeCount()).toBe(1);
    console.log(`[restart streak disabled] statuses=${executionStatuses(job.id).join(',')} disableNotices=${disableNoticeCount()}`);
    await service.shutdown();
  });

  it('② 两次重启之间成功一次会重置连败计数，后续 2 次失败不误停', async () => {
    let service = await startService();
    const job = await createControlledShellJob(service);

    await expectFailedRuns(service, job.id, 3);
    service = await restartService(service);

    writeFileSync(okPath, 'up');
    await expect(service.triggerJob(job.id)).resolves.toMatchObject({ status: 'completed' });
    unlinkSync(okPath);
    service = await restartService(service);

    await expectFailedRuns(service, job.id, 2);

    expect(executionStatuses(job.id)).toEqual(['failed', 'failed', 'failed', 'completed', 'failed', 'failed']);
    expect(service.getJob(job.id)?.enabled).toBe(true);
    expect(state.db!.prepare('SELECT enabled FROM cron_jobs WHERE id = ?').get(job.id)).toEqual({ enabled: 1 });
    expect(disableNoticeCount()).toBe(0);
    console.log(`[restart streak reset] statuses=${executionStatuses(job.id).join(',')} enabled=1 disableNotices=0`);
    await service.shutdown();
  });
});
