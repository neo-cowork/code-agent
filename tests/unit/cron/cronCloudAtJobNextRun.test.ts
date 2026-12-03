// ============================================================================
// 云端一次性（at）任务的「下次运行」（N-FIX-CRON-CLOUD-AT-JOB-NEXTRUN-EMPTY）：
// registerJob 对 runsOn==='cloud' 直接返回、不建本地 timer，而 nextRunAt 只由
// buildCronRuntimeScheduleState 从 cronInstance/nextRun 推 → 云端任务恒为 undefined，
// 详情/列表的「下次运行」只剩「—」。修复落在同一数据源层：云端 + 启用 + at + datetime 在未来
// → nextRunAt = datetime；停用、过点、非 at、解析不出 → 仍为 undefined。
// 全程走生产入口 initialize() → getJob()/listJobs()，任务从 DB 行加载（无本地 timer）；
// 打桩与 cronCloudAtRunNow.test.ts 同款（DB + 云端 HTTP 客户端 + 服务单例）。
// ============================================================================
import { afterEach, describe, expect, it, vi } from 'vitest';

const dbState = vi.hoisted(() => ({
  cronRows: [] as Record<string, unknown>[],
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      transaction: (write: () => void) => write,
      prepare: (sql: string) => ({
        all: () => (sql.includes('FROM cron_jobs') ? dbState.cronRows : []),
        get: () => undefined,
        run: () => ({ changes: 1 }),
      }),
    }),
    getSession: () => null,
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'zh' } }),
  }),
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    getAccount: () => undefined,
    getAllAccounts: () => [],
    sendMessage: vi.fn(),
    on: vi.fn(),
    removeListener: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: vi.fn(async () => undefined),
    getMessages: vi.fn(async () => []),
  }),
}));

vi.mock('../../../src/host/platform', () => ({
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({
    recordCreated: vi.fn(async () => undefined),
    recordEvent: vi.fn(async () => undefined),
    getBySourceRef: vi.fn(() => null),
    upsert: vi.fn(() => undefined),
  }),
}));

vi.mock('../../../src/host/services/wake/wakeService', () => ({
  getWakeService: () => ({
    onJobCompleted: vi.fn(async () => undefined),
    onEvent: vi.fn(async () => undefined),
  }),
}));

import { CronService } from '../../../src/host/cron/cronService';
import {
  buildCronRuntimeScheduleState,
  type ActiveJob,
} from '../../../src/host/cron/cronRuntimeScheduleState';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';
import { shutdownEventBus } from '../../../src/host/services/eventing/bus';

/** 固定「现在」：2026-12-31 09:03 UTC，所有 at 时间都相对它写成过去/未来/恰好到点。 */
const NOW = Date.UTC(2026, 11, 31, 9, 3, 0);
const FUTURE_ISO = '2028-12-31T09:00:00.000Z';
const FUTURE_MS = Date.UTC(2028, 11, 31, 9, 0, 0);
const PAST_ISO = '2026-12-31T09:00:00.000Z';

/** cron_jobs 的一行：默认是已注册到云端的启用 at 任务（runs_on='cloud'、带远端指针）。 */
function atRow(
  id: string,
  datetime: string | number,
  overrides: { runsOn?: 'cloud' | 'local'; enabled?: boolean; cloudJobId?: string | null } = {},
): Record<string, unknown> {
  const runsOn = overrides.runsOn ?? 'cloud';
  const enabled = overrides.enabled ?? true;
  return {
    id,
    name: `晨间备注 ${id}`,
    description: null,
    schedule_type: 'at',
    schedule: JSON.stringify({ type: 'at', datetime }),
    action: JSON.stringify({ type: 'agent', agentType: 'default', prompt: '给团队写一份三行的晨间备注。' }),
    runs_on: runsOn,
    enabled: enabled ? 1 : 0,
    max_retries: 0,
    retry_delay: 5000,
    timeout: 60000,
    tags: null,
    metadata: '{}',
    cloud_job_id: runsOn === 'cloud' && enabled ? overrides.cloudJobId ?? `remote-${id}` : null,
    created_at: NOW - 60_000,
    updated_at: NOW - 60_000,
  };
}

/** 云端 HTTP 客户端打桩：云端清单与 DB 行里的远端指针一一对应，对账不增删远端任务。 */
function installCloudClient(service: CronService, remoteJobIds: string[]) {
  const client = {
    isConfigured: () => true,
    start: vi.fn(),
    stop: vi.fn(),
    addJob: vi.fn(async () => 'remote-added'),
    updateJob: vi.fn(async () => undefined),
    removeJob: vi.fn(async () => undefined),
    listJobs: vi.fn(async () => remoteJobIds.map((id) => ({ id }))),
    runJob: vi.fn(async () => ({ ok: true, enqueued: true, runId: 'manual:stub' })),
  };
  (service as unknown as { cloudRuntime: { client: typeof client } }).cloudRuntime.client = client;
  return client;
}

const services: CronService[] = [];

async function bootFromRows(rows: Record<string, unknown>[]): Promise<{
  service: CronService;
  client: ReturnType<typeof installCloudClient>;
  log: ReturnType<typeof vi.spyOn>;
}> {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  dbState.cronRows = rows;
  const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const service = new CronService();
  services.push(service);
  const client = installCloudClient(service, rows.map((row) => String(row.cloud_job_id)).filter((id) => id !== 'null'));
  await service.initialize();
  return { service, client, log };
}

afterEach(async () => {
  for (const service of services.splice(0)) await service.shutdown();
  vi.restoreAllMocks();
  vi.useRealTimers();
  dbState.cronRows = [];
  shutdownEventBus();
});

describe('Cloud one-time (at) job next run via CronService.getJob / listJobs', () => {
  it('derives nextRunAt from the at datetime for a cloud at-job loaded from a DB row (no local timer)', async () => {
    const { service, log } = await bootFromRows([
      atRow('cloud-at-iso', FUTURE_ISO),
      atRow('cloud-at-epoch', FUTURE_MS),
    ]);

    // 走的是 registerJob 的云端早退分支：没有本地 timer。
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('Registered cloud job without a local timer: 晨间备注 cloud-at-iso (cloud-at-iso)'),
    );
    expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Registered job: 晨间备注 cloud-at-iso'));

    expect(service.getJob('cloud-at-iso')).toMatchObject({
      runsOn: 'cloud',
      enabled: true,
      schedule: { type: 'at', datetime: FUTURE_ISO },
      nextRunAt: Date.parse(FUTURE_ISO),
    });
    // datetime 也允许存毫秒时间戳：下次运行就是那一个时刻。
    expect(service.getJob('cloud-at-epoch')?.nextRunAt).toBe(FUTURE_MS);

    const listed = service.listJobs();
    expect(listed.map((job) => [job.id, job.runsOn, job.nextRunAt])).toEqual([
      ['cloud-at-iso', 'cloud', Date.parse(FUTURE_ISO)],
      ['cloud-at-epoch', 'cloud', FUTURE_MS],
    ]);
  });

  it('keeps nextRunAt undefined for a disabled cloud at-job even when the datetime is still ahead', async () => {
    const { service } = await bootFromRows([atRow('cloud-at-disabled', FUTURE_ISO, { enabled: false })]);

    expect(service.getJob('cloud-at-disabled')).toMatchObject({ runsOn: 'cloud', enabled: false });
    expect(service.getJob('cloud-at-disabled')?.nextRunAt).toBeUndefined();
    expect(service.listJobs()[0]?.nextRunAt).toBeUndefined();
  });

  it('keeps nextRunAt undefined once the datetime has passed (cloud one-shots are not disabled locally)', async () => {
    const { service } = await bootFromRows([atRow('cloud-at-past', PAST_ISO), atRow('cloud-at-now', NOW)]);

    // 云端一次性任务到点后本地不停用：仍 enabled，但不再是「待跑」。
    expect(service.getJob('cloud-at-past')).toMatchObject({ enabled: true });
    expect(service.getJob('cloud-at-past')?.nextRunAt).toBeUndefined();
    expect(service.getJob('cloud-at-now')).toMatchObject({ enabled: true });
    expect(service.getJob('cloud-at-now')?.nextRunAt).toBeUndefined();
  });

  it('does not invent a next run for cloud jobs that are not one-time or whose datetime does not parse', async () => {
    const everyRow = {
      ...atRow('cloud-every', FUTURE_ISO),
      schedule_type: 'every',
      schedule: JSON.stringify({ type: 'every', interval: 1, unit: 'hours' }),
    };
    const { service } = await bootFromRows([everyRow, atRow('cloud-at-unparseable', 'not-a-date')]);

    expect(service.getJob('cloud-every')).toMatchObject({ runsOn: 'cloud', enabled: true });
    expect(service.getJob('cloud-every')?.nextRunAt).toBeUndefined();
    expect(service.getJob('cloud-at-unparseable')?.nextRunAt).toBeUndefined();
  });

  it('leaves local at-jobs on their croner instance: enabled shows the at time, disabled stays undefined', async () => {
    const { service, log } = await bootFromRows([
      atRow('local-at', FUTURE_ISO, { runsOn: 'local' }),
      atRow('local-at-disabled', FUTURE_ISO, { runsOn: 'local', enabled: false }),
    ]);

    expect(log).toHaveBeenCalledWith(expect.stringContaining('Registered job: 晨间备注 local-at (local-at)'));
    expect(service.getJob('local-at')?.nextRunAt).toBe(Date.parse(FUTURE_ISO));
    expect(service.getJob('local-at-disabled')?.nextRunAt).toBeUndefined();
  });
});

describe('buildCronRuntimeScheduleState cloud at fallback boundaries (explicit now)', () => {
  const definition: CronJobDefinition = {
    id: 'job-cloud-at',
    name: '云端一次性任务',
    runsOn: 'cloud',
    enabled: true,
    scheduleType: 'at',
    schedule: { type: 'at', datetime: NOW + 1 },
    action: { type: 'agent', agentType: 'default', prompt: '写一份晨间备注。' },
    createdAt: NOW - 1,
    updatedAt: NOW - 1,
  };
  const active = (overrides: Partial<CronJobDefinition> = {}): ActiveJob => ({
    definition: { ...definition, ...overrides },
  });

  it('counts a cloud at-job as pending only while its datetime is strictly later than now', () => {
    expect(buildCronRuntimeScheduleState(active(), undefined, NOW).nextRunAt).toBe(NOW + 1);
    // 恰好到点 = 已过（判据同 isSpentOneShot 的 ts <= now）。
    expect(buildCronRuntimeScheduleState(active({ schedule: { type: 'at', datetime: NOW } }), undefined, NOW).nextRunAt)
      .toBeUndefined();
    expect(buildCronRuntimeScheduleState(active({ schedule: { type: 'at', datetime: 'not-a-date' } }), undefined, NOW).nextRunAt)
      .toBeUndefined();
    expect(buildCronRuntimeScheduleState(active({ enabled: false }), undefined, NOW).nextRunAt).toBeUndefined();
    expect(buildCronRuntimeScheduleState(active({ runsOn: 'local' }), undefined, NOW).nextRunAt).toBeUndefined();
  });

  it('never overrides a local timer with the fallback', () => {
    const fromTimer = new Date(NOW + 5_000);
    expect(buildCronRuntimeScheduleState({ ...active({ runsOn: 'local' }), nextRun: fromTimer }, undefined, NOW).nextRunAt)
      .toBe(fromTimer.getTime());
  });
});
