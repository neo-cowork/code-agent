// N-CRON-LOGINWALL-PAUSE ⑤：真 file-backed SQLite + 真 CronService + 真 enforceBrowserLoginWallStop。
// 覆盖：连撞 3 轮登录墙暂停（与停用独立、保留排程与历史）、单条暂停通知（压制第 3 轮普通通知）、
// 1-2 轮维持原通知与冷却、排队/重启/misfire 补跑全门控、恢复清暂停并开启全新计数、
// 跨重启连续计数、成功一次清零、取消/重试记账忽略、幂等暂停与恢复。
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { onRendererPush } from '../../../src/host/platform/windowBridge';
import { broadcastToRenderer } from '../../../src/host/platform';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { getPermissionModeManager } from '../../../src/host/permissions/modes';
import { takeUnattendedApprovalTimeout } from '../../../src/host/agent/unattendedApprovalTerminal';
import { enforceBrowserLoginWallStop } from '../../../src/host/tools/vision/browserLoginWallGate';
import { CRON_LOGIN_WALL_STOP } from '../../../src/shared/utils/browserLoginWall';
import {
  CRON_LOGIN_WALL_PAUSE_REASON,
  CRON_LOGIN_WALL_PAUSED_CODE,
  getCronLoginWallPause,
  isCronJobLoginWallPaused,
} from '../../../src/shared/utils/cronLoginWallPause';
import { countTrailingCronLoginWallStops } from '../../../src/host/cron/cronFailureStreak';

const state = vi.hoisted(() => ({
  db: null as BetterSqlite3.Database | null,
  language: 'zh' as 'zh' | 'en',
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
    getSettings: () => ({ ui: { language: state.language } }),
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

const FIXTURE_ORIGIN = 'http://127.0.0.1:41234';

let dir: string;
let dbPath: string;
let sessionSeq = 0;
let activeService: CronService | null = null;

function openDb() {
  state.db?.close();
  state.db = new Database(dbPath);
  state.db.pragma('foreign_keys = ON');
}

async function startService() {
  const service = new CronService();
  await service.initialize();
  activeService = service;
  return service;
}

async function restartService(service: CronService) {
  await service.shutdown();
  activeService = null;
  openDb();
  return startService();
}

async function createRecurringBrowserJob(service: CronService, expression = '*/5 * * * *') {
  return service.createJob({
    name: 'Payment migration check',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression },
    action: {
      type: 'agent',
      agentType: 'default',
      prompt: `Use Browser to open ${FIXTURE_ORIGIN}/ and report whether payment migration is complete.`,
    },
    enabled: true,
    maxRetries: 2,
  });
}

/**
 * Simulate an unattended cron run passing through the real enforceBrowserLoginWallStop
 * gate and throwing the resulting terminal CRON_LOGIN_WALL_STOP error with session id.
 */
async function runThroughRealLoginWallGate(signedIn: boolean): Promise<{ sessionId: string; response: string }> {
  sessionSeq += 1;
  const sessionId = `cron-login-wall-sess-${sessionSeq}`;
  const perm = getPermissionModeManager();
  perm.markUnattendedSession(sessionId);
  const gated = await enforceBrowserLoginWallStop({
    browserService: {
      getPageContent: async () => (signedIn
        ? {
            url: `${FIXTURE_ORIGIN}/`,
            title: 'Project status',
            text: 'Payment migration complete.',
            passwordInputPresent: false,
            loginFormPresent: false,
          }
        : {
            url: `${FIXTURE_ORIGIN}/`,
            title: 'Please sign in to continue',
            text: 'Please sign in to continue',
            passwordInputPresent: true,
            loginFormPresent: true,
          }),
    },
    context: { sessionId, forceFinalResponse: vi.fn() },
  });
  if (gated && !gated.success) {
    const terminal = takeUnattendedApprovalTimeout(sessionId);
    throw Object.assign(new Error(terminal ?? gated.error ?? 'login wall'), { cronSessionId: sessionId });
  }
  return { sessionId, response: 'Payment migration complete.' };
}

function patchExecuteAction(
  service: CronService,
  impl: () => Promise<unknown>,
) {
  let count = 0;
  const spy = vi.spyOn(
    service as unknown as { executeAction: () => Promise<unknown> },
    'executeAction',
  ).mockImplementation(async () => {
    count += 1;
    return impl();
  });
  return { spy, calls: () => count };
}

async function runScheduledTick(service: CronService, jobId: string): Promise<void> {
  await (service as unknown as { runScheduledJob: (id: string) => Promise<void> }).runScheduledJob(jobId);
}

function recordedNotices() {
  return vi.mocked(notificationService.notifyTaskComplete).mock.calls.map((call) => call[0]);
}

beforeEach(() => {
  sessionSeq = 0;
  state.language = 'zh';
  vi.mocked(notificationService.notifyTaskComplete).mockClear();
  vi.mocked(broadcastToRenderer).mockClear();
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cron-loginwall-pause-')));
  dbPath = path.join(dir, 'cron.db');
  state.db = new Database(dbPath);
  state.db.pragma('foreign_keys = ON');
  state.db.exec(SCHEMA);
});

afterEach(async () => {
  await activeService?.shutdown();
  activeService = null;
  state.db?.close();
  state.db = null;
  rmSync(dir, { recursive: true, force: true });
});

it('announces the persisted timed start before action dispatch even if the renderer throws', async () => {
  vi.useFakeTimers();
  const events: unknown[] = [];
  const stop = onRendererPush((channel, payload) => {
    if (channel !== IPC_CHANNELS.CRON_EXECUTION_STARTED) return;
    events.push(payload, state.db!.prepare('SELECT id, job_id, status, session_id FROM cron_executions').get());
    throw new Error('renderer disconnected');
  });
  try {
    const service = await startService();
    const job = await service.createJob({
      name: 'Scheduled agenda preview', enabled: true, runsOn: 'local', maxRetries: 0,
      scheduleType: 'at', schedule: { type: 'at', datetime: Date.now() + 5000 },
      action: { type: 'agent', agentType: 'default', prompt: 'Preview the agenda' },
    });
    patchExecuteAction(service, async () => {
      events.push('action');
      return { sessionId: 'preview', response: 'Ready' };
    });
    await vi.advanceTimersByTimeAsync(6000);
    const { id } = state.db!.prepare('SELECT id FROM cron_executions').get() as { id: string };
    expect(events).toEqual([
      { executionId: id, jobId: job.id },
      { id, job_id: job.id, status: 'running', session_id: null },
      'action',
    ]);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

describe('N-CRON-LOGINWALL-PAUSE（real SQLite + real CronService + real browserLoginWallGate）', () => {
  it('pauses on the third consecutive login-wall stop, keeps schedule/enabled intact, suppresses round-3 ordinary notice, and gates further ticks until resume', async () => {
    const service = await startService();
    const job = await createRecurringBrowserJob(service);
    let signedIn = false;
    const { calls } = patchExecuteAction(service, () => runThroughRealLoginWallGate(signedIn));

    // Round 1: wall stop -> stays active, sends existing CRON_LOGIN_WALL_STOP notice.
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);
    expect(service.getJob(job.id)?.enabled).toBe(true);
    expect(recordedNotices()).toHaveLength(1);
    expect(recordedNotices()[0]).toEqual(expect.objectContaining({
      code: CRON_LOGIN_WALL_STOP,
      siteOrigin: FIXTURE_ORIGIN,
      succeeded: false,
    }));

    // Round 2: wall stop -> still active, existing 1h cooldown suppresses duplicate login-wall notice.
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);
    expect(service.getJob(job.id)?.enabled).toBe(true);
    expect(recordedNotices()).toHaveLength(1);

    // Round 3: third consecutive wall stop -> pauses job, dispatches exactly one CRON_LOGIN_WALL_PAUSED notice.
    await runScheduledTick(service, job.id);
    const pausedJob = service.getJob(job.id)!;
    expect(pausedJob.enabled).toBe(true);
    expect(pausedJob.schedule).toEqual(job.schedule);
    expect(pausedJob.nextRunAt).toBeUndefined();
    expect(getCronLoginWallPause(pausedJob)).toEqual(expect.objectContaining({
      reason: CRON_LOGIN_WALL_PAUSE_REASON,
      siteOrigin: FIXTURE_ORIGIN,
    }));
    const notices = recordedNotices();
    expect(notices).toHaveLength(2);
    expect(notices[1]).toEqual(expect.objectContaining({
      code: CRON_LOGIN_WALL_PAUSED_CODE,
      siteOrigin: FIXTURE_ORIGIN,
      jobId: job.id,
      succeeded: false,
    }));
    expect(vi.mocked(broadcastToRenderer)).toHaveBeenCalledWith(
      IPC_CHANNELS.CRON_EXECUTION_SETTLED,
      expect.objectContaining({ status: 'paused', executionId: expect.any(String) }),
    );

    // Further scheduled tick while paused is gated before execution/session creation.
    const countBeforeTick = calls();
    await runScheduledTick(service, job.id);
    expect(calls()).toBe(countBeforeTick);
    expect(service.getJobExecutions(job.id, 20)).toHaveLength(3);

    // Resume after signing in: clears pause, restores nextRunAt, keeps same job & schedule.
    signedIn = true;
    const resumed = await service.resumeJob(job.id);
    expect(resumed?.id).toBe(job.id);
    expect(resumed?.schedule).toEqual(job.schedule);
    expect(isCronJobLoginWallPaused(resumed)).toBe(false);
    expect(resumed?.nextRunAt).toBeTypeOf('number');
    // Idempotent second resume keeps the same schedule and does not throw or regress.
    const resumedAgain = await service.resumeJob(job.id);
    expect(isCronJobLoginWallPaused(resumedAgain)).toBe(false);
    expect(resumedAgain?.nextRunAt).toBeTypeOf('number');

    // Next scheduled tick executes and succeeds.
    await runScheduledTick(service, job.id);
    expect(calls()).toBe(4);
    const execs = service.getJobExecutions(job.id, 20);
    expect(execs.map((e) => e.status)).toEqual(['failed', 'failed', 'failed', 'completed']);
    await service.shutdown();
  });

  it('starts a fresh login-wall streak after resume even when rounds happen in the same millisecond', async () => {
    const service = await startService();
    const job = await createRecurringBrowserJob(service);
    patchExecuteAction(service, () => runThroughRealLoginWallGate(false));

    await runScheduledTick(service, job.id);
    await runScheduledTick(service, job.id);
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(true);

    await service.resumeJob(job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);

    // Rounds 1 and 2 after resume must NOT re-pause prematurely.
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);

    // Round 3 after resume pauses again with exactly one new pause notice.
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(true);
    const pauseNotices = recordedNotices().filter((n) => n.code === CRON_LOGIN_WALL_PAUSED_CODE);
    expect(pauseNotices).toHaveLength(2);
    await service.shutdown();
  });

  it('persists wall streak across restart between rounds 2 and 3, and suppresses due catch-up ticks when restarted while paused', async () => {
    let service = await startService();
    const job = await createRecurringBrowserJob(service, '* * * * *');
    patchExecuteAction(service, () => runThroughRealLoginWallGate(false));

    await runScheduledTick(service, job.id);
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);

    // Restart between wall stops 2 and 3.
    service = await restartService(service);
    patchExecuteAction(service, () => runThroughRealLoginWallGate(false));
    await runScheduledTick(service, job.id);

    const paused = service.getJob(job.id)!;
    expect(isCronJobLoginWallPaused(paused)).toBe(true);
    expect(getCronLoginWallPause(paused)?.siteOrigin).toBe(FIXTURE_ORIGIN);

    // Backdate last execution so a naive startup would consider the previous minute a grace-window misfire.
    const twoMinutesAgo = Date.now() - 120_000;
    state.db!.prepare('UPDATE cron_executions SET started_at = ?, scheduled_at = ? WHERE job_id = ?')
      .run(twoMinutesAgo, twoMinutesAgo, job.id);

    // Restart while paused: misfire catch-up must NOT run, and scheduled tick remains suppressed.
    service = await restartService(service);
    const { calls } = patchExecuteAction(service, () => runThroughRealLoginWallGate(false));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(calls()).toBe(0);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(true);
    await runScheduledTick(service, job.id);
    expect(calls()).toBe(0);
    await service.shutdown();
  });

  it('resets streak on a successful execution and ignores cancellations / retry bookkeeping', async () => {
    const service = await startService();
    const job = await createRecurringBrowserJob(service);
    let mode: 'wall' | 'success' | 'cancelled' = 'wall';
    patchExecuteAction(service, async () => {
      if (mode === 'cancelled') throw new Error('Request was cancelled while waiting');
      return runThroughRealLoginWallGate(mode === 'success');
    });

    // wall -> success -> wall -> cancelled -> wall => trailing streak is 2, stays unpaused.
    await runScheduledTick(service, job.id);
    mode = 'success';
    await runScheduledTick(service, job.id);
    mode = 'wall';
    await runScheduledTick(service, job.id);
    mode = 'cancelled';
    await runScheduledTick(service, job.id);
    mode = 'wall';
    await runScheduledTick(service, job.id);

    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(false);
    expect(service.getJob(job.id)?.enabled).toBe(true);

    // One more wall hits 3 consecutive (ignoring the cancelled entry in between) -> pauses.
    await runScheduledTick(service, job.id);
    expect(isCronJobLoginWallPaused(service.getJob(job.id))).toBe(true);
    await service.shutdown();
  });

  it('preserves pause metadata on ordinary edits, strips forged pause metadata on create, and clears pause on disable', async () => {
    const service = await startService();
    const forged = await service.createJob({
      name: 'Forged create',
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '*/5 * * * *' },
      action: { type: 'agent', agentType: 'default', prompt: 'Check status' },
      enabled: true,
      metadata: {
        loginWallPause: { reason: 'login_wall', siteOrigin: FIXTURE_ORIGIN, pausedAt: 1 },
      },
    });
    expect(isCronJobLoginWallPaused(forged)).toBe(false);

    patchExecuteAction(service, () => runThroughRealLoginWallGate(false));
    await runScheduledTick(service, forged.id);
    await runScheduledTick(service, forged.id);
    await runScheduledTick(service, forged.id);
    expect(isCronJobLoginWallPaused(service.getJob(forged.id))).toBe(true);

    // Ordinary rename / metadata update cannot clear pause or restart timer.
    const renamed = await service.updateJob(forged.id, {
      name: 'Renamed while paused',
      metadata: { unrelatedFlag: true },
    });
    expect(isCronJobLoginWallPaused(renamed)).toBe(true);
    expect(renamed?.nextRunAt).toBeUndefined();

    // Disabling clears loginWallPause so Disabled and Paused never overlap.
    const disabled = await service.updateJob(forged.id, { enabled: false });
    expect(disabled?.enabled).toBe(false);
    expect(isCronJobLoginWallPaused(disabled)).toBe(false);
    expect(disabled?.metadata?.loginWallPause).toBeUndefined();
    await service.shutdown();
  });

  it('countTrailingCronLoginWallStops ignores cancellations and breaks on completed or ordinary failed rows', () => {
    const wall = `${CRON_LOGIN_WALL_STOP}|${FIXTURE_ORIGIN}`;
    const mk = (id: string, status: 'completed' | 'failed' | 'cancelled', error?: string, retryAttempt = 0) => ({
      id, jobId: 'j', status, scheduledAt: 100, retryAttempt, ...(error ? { error } : {}),
    });
    expect(countTrailingCronLoginWallStops([mk('1', 'failed', wall, 2), mk('2', 'cancelled'), mk('3', 'failed', wall)])).toBe(2);
    expect(countTrailingCronLoginWallStops([mk('1', 'failed', wall), mk('2', 'completed'), mk('3', 'failed', wall)])).toBe(1);
    expect(countTrailingCronLoginWallStops([mk('1', 'failed', wall), mk('2', 'failed', 'network error'), mk('3', 'failed', wall)])).toBe(1);
  });
});
