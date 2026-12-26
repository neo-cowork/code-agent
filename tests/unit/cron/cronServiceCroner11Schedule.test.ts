// ============================================================================
// CronService 调度（croner 11）— 只走公开入口，用真 croner 实例钉住这次大版本
// 升级涉及的调度语义：
//   ① startAt 是闭区间：正好落在 startAt 的那一趟照跑（croner 10.0.1 会晚一趟）；
//   ② stopAt 带毫秒时，同一秒里的那一趟照跑（官方说明写 10.x 会排除，10.0.1 实测也照跑；这条钉的是现状）；
//   ③ 启动扫描找「上一趟」时，参考时刻带毫秒也不跳过同一秒里的那一趟，错过的那趟照样补跑（10.0.1 会漏）；
//   ④ 一次性（at）任务在真实时钟上到点执行，跑完停用；
//   ⑤ cron 表达式任务按任务自己的时区算下次运行。
// 入口：CronService.createJob / initialize / getJob / getJobExecutions。
// ============================================================================

import { afterEach, describe, expect, it, vi } from 'vitest';

import { f15 } from '../../../scripts/e2e-core/cronFlow';
import type { AttemptEnv } from '../../../scripts/e2e-core/types';

const sendMessage = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    on: vi.fn(), removeListener: vi.fn(),
    getAllAccounts: () => [{ id: 'local', type: 'feishu', name: 'test' }],
    sendMessage,
  }),
}));

const dbState = vi.hoisted(() => ({
  cronRows: [] as unknown[],
  lastRunAtByJob: {} as Record<string, number | null>,
  savedRows: [] as unknown[][],
  executionRows: [] as Array<Record<string, unknown>>,
}));

const automationState = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async () => undefined),
  getBySourceRef: vi.fn(() => null),
  upsert: vi.fn(() => undefined),
}));

const CRON_EXECUTION_COLUMNS = [
  'id', 'job_id', 'session_id', 'status', 'scheduled_at', 'started_at',
  'completed_at', 'duration', 'result', 'error', 'retry_attempt', 'exit_code', 'trigger_json', 'cost_usd', 'flat_fee', 'push_note',
] as const;

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      prepare: (sql: string) => ({
        all: () => (sql.includes('FROM cron_jobs') ? dbState.cronRows : []),
        get: (...args: unknown[]) => {
          // loadCronLastRunAt 的 MAX(started_at) 查询；没列出的任务 = 没有执行记录
          if (sql.includes('MAX(started_at)')) return { last_run_at: dbState.lastRunAtByJob[args[0] as string] ?? null };
          return undefined;
        },
        run: (...args: unknown[]) => {
          if (sql.includes('cron_write_grant_migration')) return { changes: 1, lastInsertRowid: 0 };
          if (sql.includes('UPDATE cron_executions') && sql.includes("'interrupted'")) return { changes: 0, lastInsertRowid: 0 };
          if (sql.includes('INSERT OR REPLACE INTO cron_executions')) {
            const row: Record<string, unknown> = {};
            CRON_EXECUTION_COLUMNS.forEach((col, i) => { row[col] = args[i]; });
            const idx = dbState.executionRows.findIndex((r) => r.id === row.id);
            if (idx >= 0) dbState.executionRows[idx] = row; else dbState.executionRows.push(row);
          }
          dbState.savedRows.push(args);
          return { changes: 1, lastInsertRowid: 0 };
        },
      }),
    }),
  }),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => automationState,
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: 'zh' } }),
  }),
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn() },
}));

import { CronService } from '../../../src/host/cron/cronService';
import type { CronJobDefinition } from '../../../src/shared/contract/cron';

const WHOLE_MINUTE_MS = 60_000;

// 至少 1 秒之后的下一个整分（每分钟一次的任务在秒位为 0 时触发），毫秒为 0。
function nextWholeMinute(): number {
  return Math.ceil((Date.now() + 1000) / WHOLE_MINUTE_MS) * WHOLE_MINUTE_MS;
}

afterEach(() => {
  vi.useRealTimers();
  dbState.cronRows = [];
  dbState.lastRunAtByJob = {};
  dbState.savedRows = [];
  dbState.executionRows = [];
});

type ExecuteAction = (
  definition: CronJobDefinition,
  action: unknown,
  timeout?: number,
  executionId?: string,
) => Promise<unknown>;

/** 补跑不真起进程：只把「执行了一趟」记下来。 */
function stubExecuteAction(service: CronService): void {
  (service as unknown as { executeAction: ExecuteAction }).executeAction = async () => ({ ok: true });
}

describe('CronService 调度（croner 11）', () => {
  it('every 任务带 startAt：正好落在 startAt 的那一趟就是首次运行（startAt 是闭区间）', async () => {
    const service = new CronService();
    const startAt = nextWholeMinute();
    const job = await service.createJob({
      name: '从整点开始每分钟',
      scheduleType: 'every',
      schedule: { type: 'every', interval: 1, unit: 'minutes', startAt },
      action: { type: 'shell', command: 'echo ok' },
      enabled: true,
    });

    // croner 11 之前首次运行会落到 startAt 的下一趟（startAt + 60s）
    expect(service.getJob(job.id)?.nextRunAt).toBe(startAt);
    await service.shutdown();
  });

  it('every 任务带 stopAt：与整点同一秒、但早于 stopAt 的那一趟照跑', async () => {
    vi.useFakeTimers();
    // 从整分前 30 秒开始，让 tick 对应下一次每分钟触发。
    vi.setSystemTime(Date.UTC(2026, 11, 11, 6, 46, 30));
    const service = new CronService();
    try {
      const tick = nextWholeMinute();
      const job = await service.createJob({
        name: '到点后半秒截止',
        scheduleType: 'every',
        schedule: { type: 'every', interval: 1, unit: 'minutes', endAt: tick + 500 },
        action: { type: 'shell', command: 'echo ok' },
        enabled: true,
      });

      // 截止时间带毫秒：整点这一趟在窗口内（00:00:00 早于 00:00:00.500），照跑
      expect(service.getJob(job.id)?.nextRunAt).toBe(tick);
    } finally {
      await service.shutdown();
    }
  });

  it('启动落在刚错过的那一趟的同一秒内：宽限窗照样补跑这一趟', async () => {
    vi.useFakeTimers();
    // 09:03:00.400 重启。任务是 09:02:30 建的、一次没跑过；每分钟一趟的 09:03:00 落在重启空档里。
    const createdAt = Date.UTC(2026, 8, 29, 9, 2, 30);
    vi.setSystemTime(Date.UTC(2026, 8, 29, 9, 3, 0, 400));
    dbState.cronRows = [{
      id: 'job-same-second',
      name: '重启前刚错过的循环任务',
      description: null,
      schedule_type: 'cron',
      schedule: JSON.stringify({ type: 'cron', expression: '* * * * *' }),
      action: JSON.stringify({ type: 'shell', command: 'echo ok' }),
      enabled: 1,
      max_retries: 0,
      retry_delay: 5000,
      timeout: 60000,
      tags: null,
      metadata: '{}',
      created_at: createdAt,
      updated_at: createdAt,
    }];

    const service = new CronService();
    stubExecuteAction(service);
    await service.initialize();
    await vi.advanceTimersByTimeAsync(1); // 补跑是 fire-and-forget

    // 参考时刻带毫秒时，启动扫描找「上一趟」不能跳过同一秒里的 09:03:00：
    // 跳过了就会去看 09:02:00（任务建立之前），把刚错过的这一趟当成没错过。
    const statuses = dbState.executionRows
      .filter((row) => row.job_id === 'job-same-second')
      .map((row) => row.status);
    expect(statuses).toEqual(['completed']);
    await service.shutdown();
  });

  it('一次性（at）任务在真实时钟上到点执行，跑完停用', async () => {
    const service = new CronService();
    const dueAt = Date.now() + 1500;
    const job = await service.createJob({
      name: '两分钟后提醒',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: dueAt },
      action: { type: 'shell', command: 'echo ok' },
      enabled: true,
    });

    expect(service.getJob(job.id)?.nextRunAt).toBe(dueAt);

    await vi.waitFor(
      () => expect(service.getJobExecutions(job.id).map((execution) => execution.status)).toEqual(['completed']),
      { timeout: 10_000, interval: 100 },
    );

    const [execution] = service.getJobExecutions(job.id);
    expect(execution.trigger).toBeUndefined(); // 定时触发，不是手动「立即运行」
    // 定时器到点才开跑：不早于计划时间
    expect(execution.scheduledAt).toBeGreaterThanOrEqual(dueAt);
    expect(execution.startedAt! - dueAt).toBeLessThan(8000);
    expect(service.getJob(job.id)?.enabled).toBe(false);
    await service.shutdown();
  });

  it('cron 表达式任务按任务自己的时区算下次运行', async () => {
    const service = new CronService();
    const before = Date.now();
    const job = await service.createJob({
      name: '纽约早上九点',
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * *', timezone: 'America/New_York' },
      action: { type: 'shell', command: 'echo ok' },
      enabled: true,
    });
    const nextRunAt = service.getJob(job.id)?.nextRunAt;

    expect(nextRunAt).toBeDefined();
    const next = nextRunAt!;
    // 下一次纽约时间 09:00 一定在未来 24 小时内
    expect(next).toBeGreaterThan(before);
    expect(next - before).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    const newYorkClock = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(next));
    expect(newYorkClock).toBe('09:00');
    await service.shutdown();
  });
});

describe('F15 自动调度与模拟投递', () => {
  it.each(['off', 'accepted', 'rejected'])('%s', async (mode) => {
    vi.useFakeTimers();
    // 固定随机源，产品错峰窗口内取 0ms，保留真实 croner 回调。
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const due = Date.parse('2027-01-04T09:00:00+08:00');
    vi.setSystemTime(due - 60_000);
    const service = new CronService();
    const prompt = '每周一早上 9 点帮我整理周报';
    const resultChannel = mode === 'off' ? undefined : 'feishu:oc_test';
    const report = '本周周报：完成搜索优化，下周计划发布。';
    sendMessage.mockReset().mockResolvedValue({ success: mode === 'accepted' });
    // 只替换模型动作，继续用产品的推送、落库、计时和执行 ID。
    const runtime = service as unknown as {
      executeAction: ExecuteAction;
      deliverCronResult: (job: CronJobDefinition, text: string, id?: string) => Promise<void>;
    };
    const execute = vi.fn<ExecuteAction>(async (job, _action, _timeout, id) => {
      await runtime.deliverCronResult(job, report, id);
      return { sessionId: 'local-session', digest: { summary: report, artifacts: [] } };
    });
    runtime.executeAction = execute;
    try {
      const job = await service.createJob({
        name: prompt, enabled: true, resultChannel, scheduleType: 'cron',
        schedule: { type: 'cron', expression: '0 9 * * 1', timezone: 'Asia/Shanghai' },
        action: { type: 'agent', agentType: 'default', prompt },
      });
      expect(service.getJob(job.id)?.nextRunAt).toBe(due);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(execute).not.toHaveBeenCalled();
      expect(dbState.executionRows).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(execute).toHaveBeenCalledTimes(1);
      const id = execute.mock.calls[0][3];
      expect(id).toBeTruthy();
      await vi.waitFor(() => expect(dbState.executionRows[0]?.status).toBe('completed'));
      expect(dbState.executionRows).toMatchObject([{
        id, job_id: job.id, status: 'completed', scheduled_at: due, started_at: due, session_id: 'local-session',
      }]);
      const note = vi.fn();
      const env = {
        scratch: { createdJobId: job.id, executionId: id, priorExecutionIds: [] },
        server: { workspace: '' }, note,
        readDb: async () => ({ data: {
          cronJobs: [{ id: job.id, enabled: 1, result_channel: resultChannel }],
          cronExecutions: dbState.executionRows, pendingApprovals: [],
        } }),
      } as unknown as AttemptEnv;
      await f15.steps[3].run(env);
      await f15.steps[4].run(env);
      if (mode === 'rejected') {
        await expect(f15.steps[5].run(env)).rejects.toThrow('没有成功推送回执');
      } else {
        await f15.steps[5].run(env);
        expect(note).toHaveBeenCalledWith(expect.stringContaining(mode === 'off' ? '推送不适用' : '推送成功'));
      }
      await vi.advanceTimersByTimeAsync(due + 510 * 60_000 - Date.now()); // 同周一 17:30
      expect(execute).toHaveBeenCalledTimes(1);
      expect(dbState.executionRows).toHaveLength(1);
      expect(sendMessage).toHaveBeenCalledTimes(resultChannel ? 1 : 0);
      if (resultChannel) expect(sendMessage).toHaveBeenCalledWith('local', 'oc_test', report);
    } finally {
      random.mockRestore();
      await service.shutdown();
    }
  });
});
