import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type {
  CronJobDefinition,
  CronJobExecution,
} from '../../../src/shared/contract/cron';
import { applySchema } from '../../../src/host/services/core/database/schema';
import type { Logger } from '../../../src/host/services/core/database/schemaHelpers';
import { applySessionAutomationsNullableSourceMigration } from '../../../src/host/services/core/database/migrations/sessionAutomations';

const dbState = vi.hoisted(() => ({
  db: null as import('better-sqlite3').Database | null,
}));

const sessionLookup = vi.hoisted(() => ({
  byId: {} as Record<string, { workingDirectory?: string } | null>,
}));

// 稳定的 addMessageToSession 桩：automation 通知消息写入 sessions 消息流都走它，
// 测试要按次断言「一次创建恰好写一条 created 通知」。
const sessionMessages = vi.hoisted(() => ({
  addMessageToSession: vi.fn(),
}));

const service = {
  recordCreated: vi.fn(),
  upsert: vi.fn(),
  getBySourceRef: vi.fn(),
  recordEvent: vi.fn(),
};

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => service,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => dbState.db,
    getSession: (sessionId: string) => sessionLookup.byId[sessionId] ?? null,
  }),
}));

vi.mock('../../../src/host/platform', () => ({
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ addMessageToSession: sessionMessages.addMessageToSession }),
}));

import {
  readCronSourceSessionId,
  getCronAutomationType,
  buildCronAutomationConfig,
  formatCronScheduleLabel,
  recordCronAutomationCreated,
  syncCronAutomationFromJob,
  recordCronAutomationArchived,
  recordCronAutomationExecution,
} from '../../../src/host/cron/cronAutomationBridge';
import { cronLoginWallMetadata } from '../../../src/host/cron/cronLoginWall';
import { cronFailureSourceText } from '../../../src/shared/utils/cronFailureClassification';
import { ProjectSourceTrustError } from '../../../src/host/services/project/projectSourceTrustError';
import { SessionAutomationService } from '../../../src/host/services/sessionAutomation/sessionAutomationService';
import { resolveCronArtifactsForReview } from '../../../src/shared/cronArtifactPath';
import { splitCronRunMessage } from '../../../src/shared/cronRunMessage';
import * as hostUiLocale from '../../../src/host/config/hostUiLocale';

const def = (over: Partial<CronJobDefinition> = {}): CronJobDefinition => ({
  id: 'job-1',
  runsOn: 'local',
  name: 'My Job',
  scheduleType: 'every',
  schedule: { type: 'every', interval: 5, unit: 'minutes' },
  action: { type: 'shell', command: 'echo hi' },
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  ...over,
});

const identityRuntime = (d: CronJobDefinition) => d;

describe('cron login-gated site warning detection', () => {
  it('requires a URL and explicit login-gated hint', () => {
    expect(cronLoginWallMetadata({
      action: { type: 'agent', agentType: 'default', prompt: 'Check https://example.test after login' },
    })).toEqual({ loginGatedSiteOrigin: 'https://example.test' });
    expect(cronLoginWallMetadata({
      action: { type: 'agent', agentType: 'default', prompt: 'Read https://example.test public docs' },
    })).toBeUndefined();
  });

  it('preserves unrelated metadata while storing the warning origin', () => {
    expect(cronLoginWallMetadata(
      { action: { type: 'agent', agentType: 'default', prompt: 'Sign in to https://example.test first' } },
      { sourceMessageId: 'msg-1' },
    )).toEqual({ sourceMessageId: 'msg-1', loginGatedSiteOrigin: 'https://example.test' });
  });
});

// 这份文件的 platform 桩不带 app，真 ConfigService 起不来：界面语言默认钉在 zh，英文用例各自覆盖。
let defaultLocaleSpy: ReturnType<typeof vi.spyOn> | undefined;

beforeEach(() => {
  defaultLocaleSpy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue('zh');
  sessionLookup.byId = {};
  service.recordCreated.mockReset();
  service.upsert.mockReset();
  service.getBySourceRef.mockReset();
  service.recordEvent.mockReset();
  service.getBySourceRef.mockReturnValue(null);
  service.recordCreated.mockResolvedValue(undefined);
  service.recordEvent.mockResolvedValue(undefined);
  sessionMessages.addMessageToSession.mockReset();
  dbState.db = new Database(':memory:');
  dbState.db.pragma('foreign_keys = ON');
  applySchema(dbState.db, {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  } as unknown as Logger);
});

afterEach(() => {
  defaultLocaleSpy?.mockRestore();
  dbState.db?.close();
  dbState.db = null;
});

describe('session_automations migration', () => {
  it('rebuilds the old NOT NULL source column as nullable without losing rows or indexes', () => {
    const migrationDb = new Database(':memory:');
    migrationDb.pragma('foreign_keys = ON');
    migrationDb.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY);
      CREATE TABLE session_automations (
        id TEXT PRIMARY KEY,
        source_session_id TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        cadence_label TEXT,
        next_run_at INTEGER,
        last_run_at INTEGER,
        source_ref_id TEXT,
        result_session_id TEXT,
        config_json TEXT DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (source_session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (result_session_id) REFERENCES sessions(id) ON DELETE SET NULL
      );
      CREATE INDEX idx_session_automations_source
        ON session_automations(source_session_id, status, next_run_at);
      CREATE INDEX idx_session_automations_ref
        ON session_automations(type, source_ref_id);
      INSERT INTO sessions (id) VALUES ('source-session');
      INSERT INTO session_automations (
        id, source_session_id, type, status, title, source_ref_id, created_at, updated_at
      ) VALUES (
        'cron:existing', 'source-session', 'cron', 'active', 'existing', 'existing', 1, 1
      );
    `);
    migrationDb.pragma('foreign_keys = OFF');
    migrationDb.prepare(`
      INSERT INTO session_automations (
        id, source_session_id, type, status, title, source_ref_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('cron:legacy-panel', '', 'cron', 'active', 'legacy panel', 'legacy-panel', 1, 1);
    migrationDb.pragma('foreign_keys = ON');

    applySessionAutomationsNullableSourceMigration(migrationDb);

    const sourceColumn = (migrationDb.pragma('table_info(session_automations)') as Array<{ name: string; notnull: number }>)
      .find((column) => column.name === 'source_session_id');
    const indexes = migrationDb.pragma('index_list(session_automations)') as Array<{ name: string }>;
    expect(sourceColumn?.notnull).toBe(0);
    expect(indexes.map((index) => index.name)).toEqual(expect.arrayContaining([
      'idx_session_automations_source',
      'idx_session_automations_ref',
    ]));
    expect(migrationDb.prepare('SELECT source_session_id FROM session_automations WHERE id = ?')
      .get('cron:existing')).toEqual({ source_session_id: 'source-session' });
    expect(migrationDb.prepare('SELECT source_session_id FROM session_automations WHERE id = ?')
      .get('cron:legacy-panel')).toEqual({ source_session_id: null });
    expect(() => migrationDb.prepare(`
      INSERT INTO session_automations (
        id, source_session_id, type, status, title, source_ref_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run('cron:panel', null, 'cron', 'active', 'panel', 'panel', 2, 2)).not.toThrow();
    migrationDb.close();
  });
});

describe('readCronSourceSessionId', () => {
  it('prefers metadata.sourceSessionId', () => {
    expect(readCronSourceSessionId(def({ metadata: { sourceSessionId: 'sess-meta' } }))).toBe('sess-meta');
  });

  it('falls back to an agent action context source', () => {
    expect(
      readCronSourceSessionId(
        def({ action: { type: 'agent', agentType: 'a', prompt: 'p', context: { sourceSessionId: 'sess-ctx' } } })
      )
    ).toBe('sess-ctx');
  });

  it('returns undefined when neither source is present or blank', () => {
    expect(readCronSourceSessionId(def())).toBeUndefined();
    expect(readCronSourceSessionId(def({ metadata: { sourceSessionId: '   ' } }))).toBeUndefined();
  });
});

describe('getCronAutomationType', () => {
  it('is heartbeat for an agent action flagged as a heartbeat task', () => {
    expect(
      getCronAutomationType(
        def({ action: { type: 'agent', agentType: 'a', prompt: 'p', context: { heartbeatTask: true } } })
      )
    ).toBe('heartbeat');
  });

  it('is external_event for an agent action carrying externalWatch, taking priority over heartbeat', () => {
    expect(
      getCronAutomationType(
        def({ action: { type: 'agent', agentType: 'a', prompt: 'p', context: { externalWatch: { source: 'feishu-calendar', calendarId: 'c1' } } } })
      )
    ).toBe('external_event');
    // externalWatch 优先级高于 heartbeatTask
    expect(
      getCronAutomationType(
        def({ action: { type: 'agent', agentType: 'a', prompt: 'p', context: { externalWatch: { source: 'feishu-table' }, heartbeatTask: true } } })
      )
    ).toBe('external_event');
  });

  it('is cron otherwise', () => {
    expect(getCronAutomationType(def())).toBe('cron');
    expect(
      getCronAutomationType(def({ action: { type: 'agent', agentType: 'a', prompt: 'p' } }))
    ).toBe('cron');
  });
});

describe('buildCronAutomationConfig', () => {
  it('defaults createdVia to "cron" and omits absent optional fields', () => {
    const config = buildCronAutomationConfig(def());
    expect(config.createdVia).toBe('cron');
    expect(config.runsOn).toBe('local');
    expect(config.scheduleType).toBe('every');
    expect(config.actionType).toBe('shell');
    expect(config).not.toHaveProperty('handoffPrompt');
    expect(config).not.toHaveProperty('nextStage');
  });

  it('carries through handoffPrompt and a non-empty nextStage', () => {
    const config = buildCronAutomationConfig(
      def({
        metadata: {
          createdVia: 'heartbeat',
          handoffPrompt: '  do next  ',
          nextStage: { prompt: ' go ', goal: '', title: '  ' },
        },
      })
    );
    expect(config.createdVia).toBe('heartbeat');
    expect(config.handoffPrompt).toBe('do next');
    expect(config.nextStage).toEqual({ prompt: 'go' });
  });

  it('carries roleId for expert-bound agent and role-wake jobs; omits it for unbound jobs', () => {
    const agent = (roleId?: string) => def({
      action: { type: 'agent', agentType: 'coder', prompt: 'x', ...(roleId !== undefined ? { roleId } : {}) } as CronJobDefinition['action'],
    });
    expect(buildCronAutomationConfig(agent('role-weekly')).roleId).toBe('role-weekly');
    expect(buildCronAutomationConfig(def({ action: { type: 'role-wake', roleId: 'role-weekly' } as CronJobDefinition['action'] })).roleId).toBe('role-weekly');
    expect(buildCronAutomationConfig(agent())).not.toHaveProperty('roleId');
    expect(buildCronAutomationConfig(agent('   '))).not.toHaveProperty('roleId');
    expect(buildCronAutomationConfig(def())).not.toHaveProperty('roleId');
  });

  it('drops a nextStage with only blank fields', () => {
    const config = buildCronAutomationConfig(def({ metadata: { nextStage: { prompt: '  ', goal: '' } } }));
    expect(config).not.toHaveProperty('nextStage');
  });
});

describe('formatCronScheduleLabel', () => {
  it('formats interval schedules with localized units', () => {
    expect(formatCronScheduleLabel({ type: 'every', interval: 3, unit: 'hours' })).toBe('每 3 小时');
  });

  it('formats a valid one-time datetime and falls back for an invalid one', () => {
    const numeric = formatCronScheduleLabel({ type: 'at', datetime: Date.UTC(2026, 0, 2, 3, 4) });
    expect(numeric).toMatch(/\d/);
    expect(formatCronScheduleLabel({ type: 'at', datetime: 'not-a-date' })).toBe('一次性');
  });

  it('formats cron expressions with optional timezone', () => {
    expect(formatCronScheduleLabel({ type: 'cron', expression: '0 9 * * *' })).toBe('每天 09:00');
    // 本地时区的人话形态不带时区后缀
    expect(
      formatCronScheduleLabel({ type: 'cron', expression: '0 9 * * *', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
    ).toBe('每天 09:00');
    // 复杂表达式回退「自定义时间 · 原文[ · 时区]」，不瞎猜
    expect(formatCronScheduleLabel({ type: 'cron', expression: '0 9 1,15 * *' })).toBe('自定义时间 · 0 9 1,15 * *');
    expect(
      formatCronScheduleLabel({ type: 'cron', expression: '0 9 1,15 * *', timezone: 'Asia/Shanghai' })
    ).toBe('自定义时间 · 0 9 1,15 * * · Asia/Shanghai');
  });
});

describe('recordCronAutomationCreated', () => {
  it('records with null sourceSessionId when no source session (panel-created)', async () => {
    await recordCronAutomationCreated(def(), identityRuntime);
    expect(service.recordCreated).toHaveBeenCalledTimes(1);
    expect(service.recordCreated.mock.calls[0][0].sourceSessionId).toBeNull();
  });

  it('records creation with a composed id and enabled status', async () => {
    await recordCronAutomationCreated(
      def({ metadata: { sourceSessionId: 'sess' }, enabled: false }),
      identityRuntime
    );
    expect(service.recordCreated).toHaveBeenCalledTimes(1);
    const arg = service.recordCreated.mock.calls[0][0];
    expect(arg.id).toBe('cron:job-1');
    expect(arg.sourceSessionId).toBe('sess');
    expect(arg.status).toBe('paused');
    expect(arg.cadenceLabel).toBe('每 5 分钟');
  });

  it('cron 任务（FB-326）cadenceLabel 说人话：17 8 * * * → 每天 08:17', async () => {
    await recordCronAutomationCreated(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'cron',
        schedule: { type: 'cron', expression: '17 8 * * *', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
      }),
      identityRuntime
    );
    expect(service.recordCreated).toHaveBeenCalledTimes(1);
    expect(service.recordCreated.mock.calls[0][0].cadenceLabel).toBe('每天 08:17');
  });

  it('swallows service errors', async () => {
    service.recordCreated.mockRejectedValueOnce(new Error('db down'));
    await expect(
      recordCronAutomationCreated(def({ metadata: { sourceSessionId: 'sess' } }), identityRuntime)
    ).resolves.toBeUndefined();
  });

  it('one creation writes exactly one created chat notice (FB-327: host is the single emitter)', async () => {
    // 真实 SessionAutomationService + 真库：createJob 唯一调用一次的
    // recordCronAutomationCreated 必须恰好写一条 automation:created 消息（含下次运行）。
    const automationService = new SessionAutomationService();
    service.recordCreated.mockImplementation(automationService.recordCreated.bind(automationService));
    service.upsert.mockImplementation(automationService.upsert.bind(automationService));
    service.getBySourceRef.mockImplementation(automationService.getBySourceRef.bind(automationService));
    dbState.db?.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('sess', 'Source', 'test', 'test', 1, 1);

    await recordCronAutomationCreated(
      def({ metadata: { sourceSessionId: 'sess' } }),
      (d) => ({ ...d, nextRunAt: 123_456 }),
    );

    expect(service.recordCreated).toHaveBeenCalledTimes(1);
    expect(sessionMessages.addMessageToSession).toHaveBeenCalledTimes(1);
    const [sessionId, message] = sessionMessages.addMessageToSession.mock.calls[0];
    expect(sessionId).toBe('sess');
    expect(message.id).toBe('automation:created:cron:job-1');
    expect(message.metadata?.automation).toMatchObject({
      automationId: 'cron:job-1',
      event: 'created',
      status: 'active',
    });
    // host 那条带 resolveRuntime 的下次运行——这是渲染端乐观副本缺的信息。
    expect(message.metadata?.automation?.nextRunAt).toBe(123_456);
    expect(message.content).toContain('自动化已创建');
    expect(message.content).toContain('下次运行');
  });
});

describe('syncCronAutomationFromJob', () => {
  it('upserts the full automation contract, including the resolved nextRunAt', () => {
    // A resolver that injects runtime scheduling state — the upsert must carry it.
    const resolveRuntime = (d: CronJobDefinition) => ({ ...d, nextRunAt: 999_000 });
    syncCronAutomationFromJob(
      def({ id: 'job-9', name: 'Nightly', enabled: false, metadata: { sourceSessionId: 'sess' } }),
      resolveRuntime
    );
    expect(service.upsert).toHaveBeenCalledTimes(1);
    expect(service.upsert.mock.calls[0][0]).toMatchObject({
      id: 'cron:job-9',
      sourceSessionId: 'sess',
      type: 'cron',
      status: 'paused', // enabled: false
      title: 'Nightly',
      cadenceLabel: '每 5 分钟',
      nextRunAt: 999_000,
      sourceRefId: 'job-9',
      config: { createdVia: 'cron', scheduleType: 'every', actionType: 'shell' },
    });
  });

  it('syncs with null sourceSessionId when no source session (panel-created)', () => {
    syncCronAutomationFromJob(def(), identityRuntime);
    expect(service.upsert).toHaveBeenCalledTimes(1);
    expect(service.upsert.mock.calls[0][0].sourceSessionId).toBeNull();
  });
});

describe('recordCronAutomationArchived', () => {
  it('seeds a record when none exists then emits a cancelled event', async () => {
    service.getBySourceRef.mockReturnValue(null);
    await recordCronAutomationArchived(def({ metadata: { sourceSessionId: 'sess' } }));
    expect(service.upsert).toHaveBeenCalledTimes(1);
    expect(service.recordEvent).toHaveBeenCalledTimes(1);
    expect(service.recordEvent.mock.calls[0][0]).toMatchObject({ event: 'cancelled', status: 'cancelled' });
  });

  it('skips the seed upsert when a record already exists', async () => {
    service.getBySourceRef.mockReturnValue({ id: 'existing' });
    await recordCronAutomationArchived(def({ metadata: { sourceSessionId: 'sess' } }));
    expect(service.upsert).not.toHaveBeenCalled();
    expect(service.recordEvent).toHaveBeenCalledTimes(1);
  });
});

describe('recordCronAutomationExecution', () => {
  const exec = (over: Partial<CronJobExecution> = {}): CronJobExecution => ({
    id: 'exec-1',
    jobId: 'job-1',
    status: 'completed',
    scheduledAt: 0,
    retryAttempt: 0,
    ...over,
  });

  it.each(['failed', 'completed'] as const)('keeps a login-paused routine in the session summary after a %s manual run', async (status) => {
    const automation = new SessionAutomationService();
    service.upsert.mockImplementation(automation.upsert.bind(automation));
    service.getBySourceRef.mockImplementation(automation.getBySourceRef.bind(automation));
    service.recordEvent.mockImplementation(automation.recordEvent.bind(automation));
    dbState.db?.exec(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES ('sess', 'Source', 'test', 'test', 1, 1), ('result-sess', 'Result', 'test', 'test', 1, 1)
    `);
    const job = def({
      action: { type: 'agent', agentType: 'default', prompt: 'Check status' },
      metadata: {
        sourceSessionId: 'sess',
        loginWallPause: { reason: 'login_wall', siteOrigin: 'https://example.test', pausedAt: 1 },
      },
    });
    syncCronAutomationFromJob(job, identityRuntime);
    await recordCronAutomationExecution(job, exec({ status, sessionId: 'result-sess' }), identityRuntime);

    expect(service.recordEvent.mock.calls[0][0]).toMatchObject({ event: status, status });
    const record = automation.getBySourceRef('cron', job.id);
    expect(record?.status).toBe('paused');
    expect(automation.summarizeSessions(['sess']).sess.activeCount).toBe(1);
    if (status === 'completed') expect(record?.config?.pendingReview?.resultSessionId).toBe('result-sess');
  });

  it('maps a completed execution to a completed event, kept active for recurring jobs', async () => {
    await recordCronAutomationExecution(
      def({ metadata: { sourceSessionId: 'sess' }, scheduleType: 'every' }),
      exec({ status: 'completed' }),
      identityRuntime
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.event).toBe('completed');
    expect(arg.status).toBe('completed');
    expect(arg.recordStatus).toBe('active'); // recurring → stays active
  });

  it('maps a skipped result to a skipped event', async () => {
    await recordCronAutomationExecution(
      def({ metadata: { sourceSessionId: 'sess' } }),
      exec({ status: 'completed', result: { skipped: true } }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0]).toMatchObject({ event: 'skipped', status: 'skipped' });
  });

  it('maps a failed execution and uses the event status for one-time jobs', async () => {
    // One-time job: scheduleType AND schedule must both be 'at' (no contract drift),
    // so the seeded upsert carries the real one-time cadence label.
    service.getBySourceRef.mockReturnValue(null);
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'at',
        schedule: { type: 'at', datetime: Date.UTC(2026, 0, 2, 3, 4) },
        enabled: true,
      }),
      exec({ status: 'failed', error: 'boom' }),
      identityRuntime
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.event).toBe('failed');
    expect(arg.recordStatus).toBe('failed'); // one-time job → not kept active
    expect(arg.error).toBe('boom');
    // The seed upsert reflects the one-time schedule, not a recurring one.
    expect(service.upsert.mock.calls[0][0].cadenceLabel).not.toContain('每');
  });

  // N-FIX-CRON-RUN-ERROR-TRUST-RAW-ENGLISH-PATH 返修 r2：项目文件夹信任失败的 execution.error 是内部标记
  // PROJECT_SOURCE_TRUST:<kind>:<文件夹名>（存量行是英文原句 + 本机绝对路径）。回流到源会话的 automation
  // 消息（「错误：…」那一行）必须写人话，不能把这个标记原样给用户看。
  it.each([
    {
      label: '新标记',
      stored: cronFailureSourceText(new ProjectSourceTrustError('identity_changed', '/Users/someone/work/notes-proj')),
      expected: '错误：项目文件夹“notes-proj”需要重新确认',
    },
    {
      label: '存量英文句',
      stored: 'Project Source is missing: /Users/x/proj',
      expected: '错误：项目文件夹“proj”需要重新确认',
    },
  ])('项目文件夹信任失败（$label）：回流到源会话的消息写人话，不写内部标记、英文原句和路径', async ({ stored, expected }) => {
    // 真实 SessionAutomationService + 真库：消息正文（buildEventMessage）与落库路径都是真的。
    const automationService = new SessionAutomationService();
    service.upsert.mockImplementation(automationService.upsert.bind(automationService));
    service.getBySourceRef.mockImplementation(automationService.getBySourceRef.bind(automationService));
    service.recordEvent.mockImplementation(automationService.recordEvent.bind(automationService));
    dbState.db?.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('sess', 'Source', 'test', 'test', 1, 1);

    await recordCronAutomationExecution(
      def({ metadata: { sourceSessionId: 'sess' }, action: { type: 'agent', agentType: 'default', prompt: '把笔记整理成晨报' } }),
      exec({ status: 'failed', error: stored }),
      identityRuntime,
    );

    const written = sessionMessages.addMessageToSession.mock.calls.map(([, message]) => message.content as string);
    process.stdout.write(`[AUTOMATION MESSAGE ${stored}] ${JSON.stringify(written)}\n`);
    expect(written).toEqual([expect.stringContaining(expected)]);
    expect(written.join('\n')).not.toMatch(/PROJECT_SOURCE_TRUST|Project Source|\/Users\//);
    expect(service.recordEvent.mock.calls[0][0]).toMatchObject({ event: 'failed', error: expected.slice('错误：'.length) });
  });

  it('maps an unattended login wall to the review inbox with the site origin', async () => {
    await recordCronAutomationExecution(
      def({ metadata: { sourceSessionId: 'sess' }, action: { type: 'agent', agentType: 'default', prompt: 'visit site' } }),
      exec({ status: 'failed', error: 'CRON_LOGIN_WALL_STOP|https://example.test; stop this unattended run' }),
      identityRuntime,
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.event).toBe('failed');
    expect(arg.recordStatus).toBe('active');
    expect(arg.configPatch).toEqual({
      loginWall: { siteOrigin: 'https://example.test', at: expect.any(Number) },
    });
  });

  it('成功的 recurring agent 运行：记录保持 active 并打 pendingReview 标记（A4 待过目）', async () => {
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({ status: 'completed', sessionId: 'result-sess', completedAt: 1234 }),
      identityRuntime
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.recordStatus).toBe('active');
    expect(arg.configPatch).toEqual({ pendingReview: { resultSessionId: 'result-sess', at: 1234 } });
  });

  it.each([
    ['今日必办：签合同', '可以稍后：午餐', '仅供参考：周报'],
    ['Must do today: 签合同', 'Can wait: 午餐', 'FYI: 周报'],
  ])('preserves separate items and source notes for %s', async (today, later, info) => {
    const summary = ['urgency: must_today', later, today, info, '未读取：日历'].join('\n');
    await recordCronAutomationExecution(
      def({ action: { type: 'agent', agentType: 'default', prompt: 'triage' } }),
      exec({ status: 'completed', sessionId: 'result-sess', result: {
        urgency: 'must_today', digest: { summary, artifacts: [] },
      } }),
      identityRuntime,
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch.pendingReview.digest.triage).toEqual({
      items: [
        { urgency: 'can_wait', text: '午餐' },
        { urgency: 'must_today', text: '签合同' },
        { urgency: 'fyi', text: '周报' },
      ],
      notes: '未读取：日历',
    });
  });

  it('retains a review body when the display preview ends at the urgency header', async () => {
    await recordCronAutomationExecution(
      def({ action: { type: 'agent', agentType: 'default', prompt: 'report' } }),
      exec({ status: 'completed', sessionId: 'result-sess', result: { digest: {
        summary: 'urgency: can_wait…', fullSummary: `urgency: can_wait\n${'正文'.repeat(600)}`, artifacts: [],
      } } }),
      identityRuntime,
    );
    const digest = service.recordEvent.mock.calls[0][0].configPatch.pendingReview.digest;
    expect(digest.summaryLine).toBe(`${'正文'.repeat(60).slice(0, 119)}…`);
    expect(digest.summaryText).toBe('正文'.repeat(600));
  });

  it('records the incomplete reason and inbox marker for a completed local run', async () => {
    await recordCronAutomationExecution(
      def({ action: { type: 'agent', agentType: 'default', prompt: 'report' } }),
      exec({ sessionId: 'result-sess', result: { digest: {
        summary: 'urgency: can_wait\n请先选择工作文件夹。', artifacts: [], notDone: true,
      } } }),
      identityRuntime,
    );
    expect(service.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      event: 'completed',
      status: 'completed',
      summary: '定时任务未完成。 请先选择工作文件夹。',
      configPatch: { pendingReview: {
        resultSessionId: 'result-sess',
        at: expect.any(Number),
        digest: { artifactCount: 0, summaryLine: '请先选择工作文件夹。', notDone: true },
      } },
    }));
  });

  it('masks secrets in the incomplete reason it writes back to the source chat', async () => {
    await recordCronAutomationExecution(
      def({ action: { type: 'agent', agentType: 'default', prompt: 'report' } }),
      exec({ sessionId: 'result-sess', result: { digest: {
        summary: 'urgency: can_wait\nThe upload with password=hunter2 was refused.', artifacts: [], notDone: true,
      } } }),
      identityRuntime,
    );
    const [event] = service.recordEvent.mock.calls.at(-1) as [{ summary: string }];
    expect(event.summary).toBe('定时任务未完成。 The upload with password=***REDACTED*** was refused.');
    expect(event.summary).not.toContain('hunter2');
  });

  it.each([
    ['zh', '自动化未完成：My Job', '定时任务未完成。'],
    ['en', 'Automation incomplete: My Job', 'Scheduled task did not finish.'],
  ] as const)('uses a localized incomplete heading in the source chat (%s)', async (locale, heading, summary) => {
    const localeSpy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue(locale);
    try {
      const automationService = new SessionAutomationService();
      service.upsert.mockImplementation(automationService.upsert.bind(automationService));
      service.getBySourceRef.mockImplementation(automationService.getBySourceRef.bind(automationService));
      service.recordEvent.mockImplementation(automationService.recordEvent.bind(automationService));
      dbState.db?.prepare(`
        INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('source', 'Source', 'test', 'test', 1, 1);
      await recordCronAutomationExecution(
        def({ metadata: { sourceSessionId: 'source' }, action: { type: 'agent', agentType: 'default', prompt: 'report' } }),
        exec({ result: { digest: { notDone: true, artifacts: [] } } }),
        identityRuntime,
      );
      expect(sessionMessages.addMessageToSession.mock.calls[0]?.[1].content).toContain(`${heading}\n${summary}`);
    } finally {
      localeSpy.mockRestore();
    }
  });

  it('retains the entire parsed summary across both persistence preview caps', async () => {
    const { parseCronRunDigest } = await import('../../../src/shared/cronRunDigest');
    const full = '本周完成客户访谈，整理需求并确认下周计划。'.repeat(80) + '\n最后一句必须完整保留。';
    await recordCronAutomationExecution(
      def({ action: { type: 'agent', agentType: 'default', prompt: '周报' } }),
      exec({ status: 'completed', sessionId: 'result-sess', result: { digest: parseCronRunDigest(`<cron_summary>${full}</cron_summary>`) } }),
      identityRuntime,
    );
    const digest = service.recordEvent.mock.calls[0][0].configPatch.pendingReview.digest;
    expect(digest.summaryLine).toMatch(/。…$/);
    expect(digest.summaryLine.length).toBeLessThanOrEqual(120);
    expect(digest.summaryText).toBe(full);
  });

  it('透传定时任务结果 digest 的产物数和首行摘要，并省略空 digest', async () => {
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: {
          digest: {
            artifacts: ['report.md', 'chart.png'],
            summary: '\n  第一行摘要  \n第二行摘要',
          },
        },
      }),
      identityRuntime,
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toEqual({
      pendingReview: {
        resultSessionId: 'result-sess',
        at: 1234,
        digest: {
          artifactCount: 2,
          summaryLine: '第一行摘要',
          summaryText: '第一行摘要  \n第二行摘要',
          artifacts: [
            { path: 'report.md', openable: false },
            { path: 'chart.png', openable: false },
          ],
        },
      },
    });

    service.recordEvent.mockClear();
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: { digest: { artifacts: [], summary: ' \n ' } },
      }),
      identityRuntime,
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234 },
    });
  });

  it('收件箱首行摘要跳过 urgency 机器行', async () => {
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: {
          digest: {
            artifacts: ['report.md'],
            summary: 'urgency: fyi\n结果已写入',
          },
        },
      }),
      identityRuntime,
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch.pendingReview.digest.summaryLine).toBe('结果已写入');

    service.recordEvent.mockClear();
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: { digest: { artifacts: ['report.md'], summary: 'urgency: fyi' } },
      }),
      identityRuntime,
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch.pendingReview.digest.summaryLine).toBeUndefined();
  });

  it('按运行会话工作目录解析相对产物路径，解析不了的按原文记下且不可点', async () => {
    sessionLookup.byId['result-sess'] = { workingDirectory: '/work/run' };
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: {
          digest: {
            artifacts: [
              'report.md',
              '/already/abs.txt',
              '~/kept',
              '../outside.txt',
              '   ',
            ],
            summary: '摘要',
          },
        },
      }),
      identityRuntime,
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch.pendingReview.digest).toEqual({
      artifactCount: 4,
      summaryLine: '摘要',
      artifacts: [
        { path: '/work/run/report.md', openable: true },
        { path: '/already/abs.txt', openable: true },
        { path: '~/kept', openable: false },
        { path: '/work/outside.txt', openable: true },
      ],
    });
  });

  it('成功的一次性 agent 运行：记录状态落 pending_review', async () => {
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'at',
        schedule: { type: 'at', datetime: Date.UTC(2026, 0, 2, 3, 4) },
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({ status: 'completed', sessionId: 'result-sess' }),
      identityRuntime
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.event).toBe('completed');
    expect(arg.recordStatus).toBe('pending_review');
    expect(arg.configPatch?.pendingReview?.resultSessionId).toBe('result-sess');
  });

  it('待过目标记透传 agent 结果的紧急档位与乱值原文（N-CRON-INBOX-URGENCY-TIER）', async () => {
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: { agentType: 'default', prompt: 'do it', result: undefined, sessionId: 'result-sess', urgency: 'must_today' },
      }),
      identityRuntime
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234, urgency: 'must_today' },
    });

    service.recordEvent.mockClear();
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: { agentType: 'default', prompt: 'do it', result: undefined, sessionId: 'result-sess', urgency: 'fyi', urgencyRaw: 'urgency: maybe' },
      }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234, urgency: 'fyi', urgencyRaw: 'urgency: maybe' },
    });
  });

  it('老结果与乱形状结果不带 urgency 字段（收件箱按 fyi 呈现）', async () => {
    const agentDef = def({
      metadata: { sourceSessionId: 'sess' },
      scheduleType: 'every',
      action: { type: 'agent', agentType: 'default', prompt: 'do it' },
    });
    // 老结果：agent 执行结果没有 urgency 字段
    await recordCronAutomationExecution(
      agentDef,
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: { agentType: 'default', prompt: 'do it', result: undefined, sessionId: 'result-sess' },
      }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234 },
    });

    // 乱形状：非合法档位值/非字符串 raw 不透传（不把脏值写进契约）
    service.recordEvent.mockClear();
    await recordCronAutomationExecution(
      agentDef,
      exec({
        status: 'completed',
        sessionId: 'result-sess',
        completedAt: 1234,
        result: { urgency: 'asap', urgencyRaw: 42 },
      }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234 },
    });

    // 非 record 结果（shell/云端形状）同样不带档位
    service.recordEvent.mockClear();
    await recordCronAutomationExecution(
      agentDef,
      exec({ status: 'completed', sessionId: 'result-sess', completedAt: 1234, result: 'plain text result' }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234 },
    });
  });

  it('面板创建（无源会话）的任务在 FK 开启时落库并进入待过目', async () => {
    const automationService = new SessionAutomationService();
    service.recordCreated.mockImplementation(automationService.recordCreated.bind(automationService));
    service.upsert.mockImplementation(automationService.upsert.bind(automationService));
    service.getBySourceRef.mockImplementation(automationService.getBySourceRef.bind(automationService));
    service.recordEvent.mockImplementation(automationService.recordEvent.bind(automationService));

    dbState.db?.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('result-sess', 'Result', 'test', 'test', 1, 1);
    expect(() => automationService.upsert({
      id: 'cron:invalid-source',
      sourceSessionId: 'missing-session',
      type: 'cron',
      status: 'active',
      title: 'invalid',
    })).toThrow(/FOREIGN KEY constraint failed/);

    const panelDefinition = def({
      // 无 metadata.sourceSessionId、无 agent context：面板/CronSimpleCreate 创建形态
      scheduleType: 'every',
      action: { type: 'agent', agentType: 'default', prompt: 'do it' },
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(recordCronAutomationCreated(panelDefinition, identityRuntime)).resolves.toBeUndefined();
    await expect(recordCronAutomationExecution(
      panelDefinition,
      exec({ status: 'completed', sessionId: 'result-sess', completedAt: 99 }),
      identityRuntime,
    )).resolves.toBeUndefined();

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
    expect(automationService.getBySourceRef('cron', 'job-1')).toMatchObject({
      sourceSessionId: null,
      status: 'active',
      config: { pendingReview: { resultSessionId: 'result-sess', at: 99 } },
    });
    expect(automationService.listPendingReview()).toHaveLength(1);
  });

  it('shell 运行与无结果会话的运行不进待过目', async () => {
    await recordCronAutomationExecution(
      def({ metadata: { sourceSessionId: 'sess' }, scheduleType: 'every' }),
      exec({ status: 'completed', sessionId: 'result-sess' }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toBeUndefined();

    service.recordEvent.mockClear();
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: { type: 'agent', agentType: 'default', prompt: 'do it' },
      }),
      exec({ status: 'completed', sessionId: undefined }),
      identityRuntime
    );
    expect(service.recordEvent.mock.calls[0][0].configPatch).toBeUndefined();
  });

  it('records execution with null sourceSessionId when no source session (panel-created)', async () => {
    await recordCronAutomationExecution(def(), exec(), identityRuntime);
    expect(service.recordEvent).toHaveBeenCalledTimes(1);
  });
});

// ── 并入自 cronArtifactPath.test.ts 与 cronRunMessage.test.ts（gates-fast 12 文件上限，收编进同面文件）──
describe('resolveCronArtifactsForReview', () => {
  it('resolves relative paths against an absolute working directory and caps at ten', () => {
    const many = Array.from({ length: 12 }, (_, index) => `file-${index}.md`);
    const stored = resolveCronArtifactsForReview(
      ['/abs/a.md', 'nested/b.md', '~/nope', '', 3, ...many],
      '/work/run',
    );
    expect(stored).toHaveLength(10);
    expect(stored[0]).toEqual({ path: '/abs/a.md', openable: true });
    expect(stored[1]).toEqual({ path: '/work/run/nested/b.md', openable: true });
    expect(stored[2]).toEqual({ path: '~/nope', openable: false });
    expect(stored[3]).toEqual({ path: '/work/run/file-0.md', openable: true });
  });

  it('keeps relative paths as written when the working directory is missing', () => {
    expect(resolveCronArtifactsForReview(['report.md'], undefined)).toEqual([
      { path: 'report.md', openable: false },
    ]);
    expect(resolveCronArtifactsForReview(['report.md'], 'relative/cwd')).toEqual([
      { path: 'report.md', openable: false },
    ]);
  });
});

describe('splitCronRunMessage', () => {
  it('hides snapshots, unwraps alerts, and turns the summary into a card payload', () => {
    const segments = splitCronRunMessage([
      '正文开头',
      '<cron_snapshot>',
      '内部快照不应出现',
      '</cron_snapshot>',
      '<cron_alert>',
      '新发现的冲突',
      '</cron_alert>',
      '正文中间',
      '<cron_summary>',
      'urgency: fyi',
      '本周汇总完成',
      'artifact: report.md',
      'artifact: /tmp/extra.txt',
      '</cron_summary>',
      '正文结尾',
    ].join('\n'));

    expect(segments.map((segment) => segment.kind)).toEqual(['text', 'alert', 'text', 'summary', 'text']);
    expect(segments.map((segment) => segment.text).join('\n')).not.toContain('内部快照');
    expect(segments.map((segment) => segment.text).join('\n')).not.toContain('urgency:');
    expect(segments.map((segment) => segment.text).join('\n')).not.toContain('<cron_');
    expect(segments[1]).toEqual({ kind: 'alert', text: '新发现的冲突', artifacts: [] });
    expect(segments[3]).toEqual({
      kind: 'summary',
      text: '本周汇总完成',
      artifacts: ['report.md', '/tmp/extra.txt'],
    });
  });

  it('drops an unclosed snapshot and keeps an unclosed alert body without the tag', () => {
    const snapshot = splitCronRunMessage('可见<cron_snapshot>秘密');
    expect(snapshot).toEqual([{ kind: 'text', text: '可见', artifacts: [] }]);
    const alert = splitCronRunMessage('前缀<cron_alert>还在写');
    expect(alert).toEqual([
      { kind: 'text', text: '前缀', artifacts: [] },
      { kind: 'alert', text: '还在写', artifacts: [] },
    ]);
  });
});

// N-CRON-URGENCY-NOTIFY：紧急判据的安静成功轮（notifySuppressed，非 skipped）
// 仍进待过目收件箱——通知静音不等于结果蒸发，安静轮照常带 pendingReview 标记
// 与档位（can_wait），第二天早上用户在收件箱里看得到。
describe('recordCronAutomationExecution — urgencyCriteria 安静轮仍进待过目收件箱', () => {
  it('notifySuppressed 的 can_wait 成功轮：completed 事件 + pendingReview 标记齐全', async () => {
    await recordCronAutomationExecution(
      def({
        metadata: { sourceSessionId: 'sess' },
        scheduleType: 'every',
        action: {
          type: 'agent',
          agentType: 'default',
          prompt: '汇总邮件',
          urgencyCriteria: '只有老板发来的邮件算今天必须处理',
        },
      }),
      {
        id: 'exec-quiet',
        jobId: 'job-1',
        status: 'completed',
        scheduledAt: 0,
        retryAttempt: 0,
        sessionId: 'result-sess',
        completedAt: 1234,
        result: {
          sessionId: 'result-sess',
          urgency: 'can_wait',
          notifySuppressed: true,
        },
      },
      identityRuntime,
    );
    const arg = service.recordEvent.mock.calls[0][0];
    expect(arg.event).toBe('completed');
    expect(arg.status).toBe('completed');
    expect(arg.recordStatus).toBe('active');
    expect(arg.configPatch).toEqual({
      pendingReview: { resultSessionId: 'result-sess', at: 1234, urgency: 'can_wait' },
    });
  });
});

describe('recordCronAutomationExecution — cloud permission-denied source chat notice', () => {
  const cloudExec = (over: Partial<CronJobExecution> = {}): CronJobExecution => ({
    id: 'cloud-exec-1',
    jobId: 'job-cloud',
    runsOn: 'cloud',
    status: 'completed',
    scheduledAt: 0,
    completedAt: 1234,
    retryAttempt: 0,
    ...over,
  });

  it.each([
    [
      'zh',
      '自动化未完成：每日交接摘要',
      '有操作没有获批准（你当时拒绝了它），云端没有执行这一步。',
      '自动化已完成',
    ],
    [
      'en',
      'Automation incomplete: 每日交接摘要',
      'An action was not approved (you declined it), so it did not run in the cloud.',
      'Automation completed',
    ],
  ] as const)('posts incomplete heading and cloud denial sentence instead of completed (%s)', async (locale, heading, sentence, forbidden) => {
    const localeSpy = vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue(locale);
    try {
      const automationService = new SessionAutomationService();
      service.upsert.mockImplementation(automationService.upsert.bind(automationService));
      service.getBySourceRef.mockImplementation(automationService.getBySourceRef.bind(automationService));
      service.recordEvent.mockImplementation(automationService.recordEvent.bind(automationService));
      dbState.db?.prepare(`
        INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run('source', 'Source', 'test', 'test', 1, 1);

      await recordCronAutomationExecution(
        def({
          id: 'job-cloud',
          name: '每日交接摘要',
          runsOn: 'cloud',
          metadata: { sourceSessionId: 'source' },
          action: { type: 'agent', agentType: 'default', prompt: 'Summarize handoff' },
        }),
        cloudExec({
          result: {
            summary: 'Command was user-denied.',
            permissionDenied: {
              count: 1,
              steps: [{ tool: 'Bash', summary: 'Bash', reason: 'user' }],
            },
          },
        }),
        identityRuntime,
      );

      const content = sessionMessages.addMessageToSession.mock.calls[0]?.[1].content as string;
      expect(content).toContain(`${heading}\n${sentence}`);
      expect(content).not.toContain(forbidden);
      expect(service.recordEvent.mock.calls[0]?.[0]).toMatchObject({
        heading,
        summary: sentence,
      });
    } finally {
      localeSpy.mockRestore();
    }
  });

  it('keeps a normal cloud run notice unchanged', async () => {
    const automationService = new SessionAutomationService();
    service.upsert.mockImplementation(automationService.upsert.bind(automationService));
    service.getBySourceRef.mockImplementation(automationService.getBySourceRef.bind(automationService));
    service.recordEvent.mockImplementation(automationService.recordEvent.bind(automationService));
    dbState.db?.prepare(`
      INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('source', 'Source', 'test', 'test', 1, 1);

    await recordCronAutomationExecution(
      def({
        id: 'job-cloud',
        name: '每日交接摘要',
        runsOn: 'cloud',
        metadata: { sourceSessionId: 'source' },
        action: { type: 'agent', agentType: 'default', prompt: 'Summarize handoff' },
      }),
      cloudExec({
        id: 'cloud-exec-normal',
        result: { summary: 'All items summarized.' },
      }),
      identityRuntime,
    );

    const content = sessionMessages.addMessageToSession.mock.calls[0]?.[1].content as string;
    expect(content).toContain('每日交接摘要');
    expect(content).toContain('定时任务已完成');
    expect(service.recordEvent.mock.calls[0]?.[0].heading).toBeUndefined();
  });
});
