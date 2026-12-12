// ============================================================================
// 侧栏逐行终态的 host 真源（PR#4613 返修 r3）：domain:cron 的 getExecutionsForSessions
// 走真实临时 SQLite（生产 schema），按会话认「这次运行自己」的执行记录——
// 同一任务的最近一次绝不顶替旧运行；执行行还没回填 session_id 时认会话的 source_run_id。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { IPCRequest, IPCResponse } from '../../../src/shared/ipc';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

vi.mock('../../../src/host/services/core/database/nativeLoader', () => ({
  loadBetterSqlite3: () => Database,
}));

type Handler = (event: unknown, request: IPCRequest) => Promise<IPCResponse>;

const state = vi.hoisted(() => ({
  service: null as import('../../../src/host/services/core/databaseService').DatabaseService | null,
  handlers: new Map<string, Handler>(),
}));

vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/databaseService')>();
  return {
    ...actual,
    getDatabase: () => {
      if (!state.service) throw new Error('test database is not ready');
      return state.service;
    },
  };
});

vi.mock('../../../src/host/platform', () => ({
  ipcHost: { handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler) },
}));

import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { saveCronExecution, saveCronJob } from '../../../src/host/cron/cronPersistence';
import { registerCronHandlers } from '../../../src/host/ipc/cron.ipc';

const JOB_ID = 'job-weekly-notes';

const job: CronJobDefinition = {
  id: JOB_ID,
  name: '周会行动项',
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 9 * * 1' },
  action: { type: 'agent', agentType: 'default', prompt: '读会议纪要，写一份短的行动项报告' },
  runsOn: 'local',
  enabled: true,
  createdAt: 1,
  updatedAt: 1,
};

function insertRunSession(database: DatabaseService, id: string, sourceRunId: string, updatedAt: number): void {
  database.createSessionWithId(id, {
    title: '[Schedule] 周会行动项',
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    type: 'schedule',
    origin: { kind: 'cron', id: JOB_ID, name: '周会行动项' },
    sourceRunId,
    readOnly: true,
    createdAt: updatedAt - 60_000,
    updatedAt,
  });
}

function execution(id: string, overrides: Partial<CronJobExecution>): CronJobExecution {
  return {
    id,
    jobId: JOB_ID,
    status: 'completed',
    scheduledAt: 1_000,
    startedAt: 1_000,
    completedAt: 2_000,
    retryAttempt: 0,
    ...overrides,
  };
}

const call = (action: string, payload?: unknown) =>
  state.handlers.get(IPC_DOMAINS.CRON)!(null, { action, payload } as IPCRequest);

describe('getExecutionsForSessions reads each run session its own execution from the real database', () => {
  let dir = '';

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-executions-for-sessions-'));
    const database = new DatabaseService(dir);
    await database.initialize();
    state.service = database;
    state.handlers.clear();
    registerCronHandlers();

    await saveCronJob(job);
    insertRunSession(database, 'run-earlier', 'exec-earlier', 10_000);
    insertRunSession(database, 'run-latest', 'exec-latest', 20_000);
    insertRunSession(database, 'run-settling', 'exec-settling', 30_000);
    insertRunSession(database, 'run-retried-away', 'exec-retried', 25_000);
    insertRunSession(database, 'run-retry-owner', 'exec-retried', 26_000);
    insertRunSession(database, 'run-without-record', 'exec-pruned', 5_000);

    // 旧运行：写报告那步被拒，没有产出。会话落 completed，执行行的 result 带被拒标记。
    await saveCronExecution(execution('exec-earlier', {
      sessionId: 'run-earlier',
      scheduledAt: 9_000,
      result: { sessionId: 'run-earlier', permissionDenied: { count: 1, steps: [{ tool: 'Write', summary: 'Write 行动项.md', reason: 'user' }] } },
    }));
    // 最近一次：成功。
    await saveCronExecution(execution('exec-latest', {
      sessionId: 'run-latest',
      scheduledAt: 19_000,
      result: { sessionId: 'run-latest', digest: { artifacts: ['行动项.md'] } },
    }));
    // 会话已落定、执行行还没收尾：session_id 未回填，只能经会话的 source_run_id 认。
    await saveCronExecution(execution('exec-settling', { status: 'running', scheduledAt: 29_000, completedAt: undefined }));
    // 同一条执行的重试换了新会话：旧会话的 source_run_id 仍指向它，但执行行已归属新会话。
    await saveCronExecution(execution('exec-retried', { sessionId: 'run-retry-owner', status: 'failed', scheduledAt: 24_000, error: 'boom' }));
  });

  afterEach(() => {
    state.service?.close();
    state.service = null;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns each session its own run and never lends the job latest run to an older session', async () => {
    const response = await call('getExecutionsForSessions', {
      sessionIds: ['run-earlier', 'run-latest', 'run-settling', 'run-retried-away', 'run-retry-owner', 'run-without-record', 'run-earlier', '', 42],
    }) as IPCResponse<Record<string, CronJobExecution>>;

    expect(response.success).toBe(true);
    const bySession = response.data ?? {};
    console.info('[cron-executions-for-sessions]', JSON.stringify(Object.fromEntries(
      Object.entries(bySession).map(([sessionId, row]) => [sessionId, { id: row.id, status: row.status, sessionId: row.sessionId ?? null }]),
    )));
    expect(Object.keys(bySession).sort()).toEqual(['run-earlier', 'run-latest', 'run-retry-owner', 'run-settling']);
    expect(bySession['run-earlier']).toMatchObject({
      id: 'exec-earlier',
      jobId: JOB_ID,
      runsOn: 'local',
      sessionId: 'run-earlier',
      status: 'completed',
      result: { permissionDenied: { count: 1 } },
    });
    expect(bySession['run-latest']).toMatchObject({ id: 'exec-latest', sessionId: 'run-latest', status: 'completed' });
    expect(bySession['run-settling']).toMatchObject({ id: 'exec-settling', status: 'running' });
    expect(bySession['run-settling'].sessionId).toBeUndefined();
    expect(bySession['run-retry-owner']).toMatchObject({ id: 'exec-retried', sessionId: 'run-retry-owner', status: 'failed' });
    expect(bySession['run-retried-away']).toBeUndefined();
    expect(bySession['run-without-record']).toBeUndefined();
  });

  it('answers more session ids than one SQL batch holds', async () => {
    const filler = Array.from({ length: 1_200 }, (_, index) => `not-a-session-${index}`);
    const response = await call('getExecutionsForSessions', {
      sessionIds: [...filler.slice(0, 700), 'run-latest', ...filler.slice(700), 'run-earlier'],
    }) as IPCResponse<Record<string, CronJobExecution>>;

    expect(response.success).toBe(true);
    expect(Object.keys(response.data ?? {}).sort()).toEqual(['run-earlier', 'run-latest']);
  });

  it('reports a database failure as an error instead of an empty lookup', async () => {
    // 查询失败不能伪装成「这些会话没有执行记录」：渲染端据此保留已缓存的结果。
    state.service!.getDb()!.exec('ALTER TABLE cron_executions RENAME TO cron_executions_moved');
    const response = await call('getExecutionsForSessions', { sessionIds: ['run-earlier'] });
    expect(response).toMatchObject({ success: false, error: { code: 'CRON_ERROR' } });
    expect(response.data).toBeUndefined();
  });

  it('rejects a payload without a session id list', async () => {
    expect(await call('getExecutionsForSessions', { sessionIds: 'run-earlier' })).toMatchObject({
      success: false,
      error: { code: 'CRON_ERROR', message: 'Invalid session ids' },
    });
    expect(await call('getExecutionsForSessions')).toMatchObject({ success: false, error: { code: 'CRON_ERROR' } });
  });
});
