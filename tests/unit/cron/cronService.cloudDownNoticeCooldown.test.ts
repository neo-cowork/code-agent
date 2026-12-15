// ============================================================================
// 云端调度器不可用时的同因失败通知 1 小时冷却集成测试（N-CRON-FAIL-PLAIN-CLOUD-DOWN-FU1-FU1）：
// 真 CronService + 真 CronCloudRuntime + 真 fetch 连本机已关闭端口（ECONNREFUSED）：
//   - Case A（生产路径）：createJob / updateJob 触发云端同步失败 → 首次通知、10 分钟内同因抑制
//     （两次失败均落库）、跨过 1 小时冷却窗后再次通知（1 → 1 → 2）；
//   - Case B（owner 点名的 runScheduledJob 路径；生产中云端任务不挂本地定时器）：
//     run #1 → 1 次通知，+10 分钟 run #2 → 仍 1 次 + 抑制日志，跨窗 run #3 → 2 次；
//   - Case C（对照）：1 小时内连续两次手动 triggerJob 均放行通知（解释手动触发为何测不出冷却）。
// ============================================================================
import { createServer } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbState = vi.hoisted(() => ({
  cronRows: [] as unknown[],
  runs: [] as Array<{ sql: string; args: unknown[] }>,
  executionRows: [] as Array<Record<string, unknown>>,
  lastRunAtByJob: {} as Record<string, number | null>,
}));

const configState = vi.hoisted(() => ({
  cronCloud: undefined as { baseUrl: string; token: string } | undefined,
}));

const automationState = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async () => undefined),
  getBySourceRef: vi.fn(() => null),
  upsert: vi.fn(() => undefined),
}));

const notifyState = vi.hoisted(() => ({
  notifyTaskComplete: vi.fn(),
}));

const CRON_EXECUTION_COLUMNS = [
  'id', 'job_id', 'session_id', 'status', 'scheduled_at', 'started_at',
  'completed_at', 'duration', 'result', 'error', 'retry_attempt', 'exit_code',
  'trigger_json', 'cost_usd', 'flat_fee', 'push_note',
] as const;

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getAgentWakeRepo: () => ({ listPendingByTrigger: () => [] }),
    getDb: () => ({
      transaction: <T>(fn: () => T) => fn,
      prepare: (sql: string) => ({
        all: () => (sql.includes('FROM cron_jobs') ? dbState.cronRows : []),
        get: (...args: unknown[]) => {
          if (sql.includes('MAX(started_at)')) {
            return { last_run_at: dbState.lastRunAtByJob[args[0] as string] ?? null };
          }
          return undefined;
        },
        run: (...args: unknown[]) => {
          dbState.runs.push({ sql, args });
          if (sql.includes('UPDATE cron_executions') && sql.includes("'interrupted'")) {
            return { changes: 0, lastInsertRowid: 0 };
          }
          if (sql.includes('INSERT OR REPLACE INTO cron_executions')) {
            const row: Record<string, unknown> = {};
            CRON_EXECUTION_COLUMNS.forEach((col, i) => { row[col] = args[i]; });
            const idx = dbState.executionRows.findIndex((r) => r.id === row.id);
            if (idx >= 0) dbState.executionRows[idx] = row; else dbState.executionRows.push(row);
          }
          return { changes: 1, lastInsertRowid: 0 };
        },
      }),
    }),
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({
      ui: { language: 'zh' },
      ...(configState.cronCloud ? { cronCloud: configState.cronCloud } : {}),
    }),
  }),
}));

vi.mock('../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => automationState,
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: notifyState.notifyTaskComplete },
}));

import { CronApiClient } from '../../../src/host/cron/cronApiClient';
import { CronCloudRuntime } from '../../../src/host/cron/cronCloudRuntime';
import { CronService } from '../../../src/host/cron/cronService';
import { CRON_GUARDRAILS } from '../../../src/shared/constants';
import { CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH } from '../../../src/shared/utils/cronCloudUnavailable';

const NOW = Date.UTC(2026, 8, 29, 9, 0, 0);

/**
 * 分配一个立即关闭的本机临时端口：Node WHATWG fetch（undici）对 127.0.0.1:9 会在建连前按
 * Fetch Standard bad-port 列表直接抛 `Error: bad port`，无法触发真实 TCP ECONNREFUSED；
 * 绑定 127.0.0.1:0 取临时高端口并关闭后，真实 fetch 会走到内核 TCP connect 并收到 ECONNREFUSED。
 */
async function allocateClosedLoopbackUrl(): Promise<string> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Expected ephemeral TCP port on 127.0.0.1')));
        return;
      }
      const { port } = address;
      server.close((err) => {
        if (err) reject(err);
        else resolve(`http://127.0.0.1:${port}`);
      });
    });
  });
}

function cloudAgentJob() {
  return {
    name: '云端巡检任务',
    scheduleType: 'every' as const,
    schedule: { type: 'every' as const, interval: 12, unit: 'hours' as const },
    action: { type: 'agent' as const, agentType: 'default', prompt: '巡检线上服务状态' },
    runsOn: 'cloud' as const,
    enabled: true,
  };
}

function runScheduledJob(service: CronService, jobId: string): Promise<void> {
  return (service as unknown as { runScheduledJob: (id: string) => Promise<void> }).runScheduledJob(jobId);
}

beforeEach(async () => {
  const baseUrl = await allocateClosedLoopbackUrl();
  configState.cronCloud = { baseUrl, token: 'test-token' };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  dbState.cronRows = [];
  dbState.runs = [];
  dbState.executionRows = [];
  dbState.lastRunAtByJob = {};
  configState.cronCloud = undefined;
  notifyState.notifyTaskComplete.mockClear();
  automationState.upsert.mockClear();
});

describe('云端调度器断连（真实 ECONNREFUSED）下的失败通知 1 小时同因冷却', () => {
  it('Case A (production path): createJob + updateJob sync failures notify once per hour while persisting every failed attempt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const warnSpy = vi.spyOn(console, 'warn');
    const addJobSpy = vi.spyOn(CronApiClient.prototype, 'addJob');
    const service = new CronService();

    try {
      const job = await service.createJob(cloudAgentJob());
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
      expect(notifyState.notifyTaskComplete).toHaveBeenLastCalledWith(
        expect.objectContaining({
          succeeded: false,
          failureKind: 'cloud_unavailable',
          jobId: job.id,
        }),
        expect.anything(),
      );

      // 确认真实走到了内核拒绝连接的 socket（未 stub fetch）：
      expect(warnSpy).toHaveBeenCalledWith(
        `[CronService] Cloud job operation failed for ${job.id}:`,
        'Cloud cron API is unavailable.',
      );
      const clientErr = await addJobSpy.mock.results[0]?.value.catch((err: unknown) => err) as Error;
      expect(clientErr).toBeInstanceOf(Error);
      expect(clientErr.message).toBe('Cloud cron API is unavailable.');
      const fetchErr = clientErr.cause as Error;
      expect(fetchErr).toBeInstanceOf(Error);
      expect(fetchErr.message).toBe('fetch failed');
      const socketErr = fetchErr.cause as NodeJS.ErrnoException;
      expect(socketErr?.code).toBe('ECONNREFUSED');
      expect(String(socketErr?.message)).toContain('ECONNREFUSED 127.0.0.1:');
      console.info(
        `[CaseA:socket] [CronService] Cloud job operation failed for ${job.id}: ${clientErr.message} | cause=${fetchErr.message} | rootCause=${socketErr?.message}`,
      );

      // +10 分钟编辑任务（如改名）：第二次同步同样失败并落库，但同因通知被 1 小时冷却拦截
      vi.setSystemTime(NOW + 10 * 60_000);
      await service.updateJob(job.id, { name: '云端巡检任务（十分钟后改名）' });
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);

      const cooldownWarn = `[CronService] Job ${job.id} failure notice suppressed by same-cause cooldown`;
      expect(warnSpy).toHaveBeenCalledWith(cooldownWarn);

      const failedAfterSecond = dbState.executionRows.filter(
        (row) => row.job_id === job.id && row.status === 'failed',
      );
      expect(failedAfterSecond).toHaveLength(2);
      expect(failedAfterSecond[0]?.id).not.toBe(failedAfterSecond[1]?.id);
      expect(failedAfterSecond[0]?.error).toBe(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH);
      expect(failedAfterSecond[1]?.error).toBe(CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH);
      console.info(
        `[CaseA:executions] attempt1={id:${String(failedAfterSecond[0]?.id)}, status:${String(failedAfterSecond[0]?.status)}, error:${JSON.stringify(failedAfterSecond[0]?.error)}} attempt2={id:${String(failedAfterSecond[1]?.id)}, status:${String(failedAfterSecond[1]?.status)}, error:${JSON.stringify(failedAfterSecond[1]?.error)}}`,
      );

      // 跨过 1 小时冷却窗后再次编辑：放行第 2 次通知
      vi.setSystemTime(NOW + CRON_GUARDRAILS.FAILURE_NOTICE_COOLDOWN_MS + 1_000);
      await service.updateJob(job.id, { name: '云端巡检任务（一小时后改名）' });
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(2);
      expect(notifyState.notifyTaskComplete).toHaveBeenLastCalledWith(
        expect.objectContaining({
          succeeded: false,
          failureKind: 'cloud_unavailable',
          jobId: job.id,
        }),
        expect.anything(),
      );
      console.info(
        `[CaseA:counts] notifyTaskComplete call counts = [1, 1, ${notifyState.notifyTaskComplete.mock.calls.length}]`,
      );
    } finally {
      await service.shutdown();
    }
  });

  it('Case B (owner-named runScheduledJob path; cloud jobs have no production local timer): suppresses repeat notice within 1 hour and notifies again past cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const warnSpy = vi.spyOn(console, 'warn');
    const runJobSpy = vi.spyOn(CronCloudRuntime.prototype, 'runJob');
    const service = new CronService();

    try {
      // createJob 本身会触发一次同步失败并告警（累计失败 = 1）；先清计数并跨过首个冷却窗，
      // 再独立验证 runScheduledJob 三次调度的冷却门行为（总失败数 = 4 < MAX_CONSECUTIVE_FAILURES=5）。
      const job = await service.createJob(cloudAgentJob());
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
      notifyState.notifyTaskComplete.mockClear();
      warnSpy.mockClear();

      const scheduledStart = NOW + CRON_GUARDRAILS.FAILURE_NOTICE_COOLDOWN_MS + 1_000;
      vi.setSystemTime(scheduledStart);

      // run #1 → 1 次通知
      await runScheduledJob(service, job.id);
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
      expect(notifyState.notifyTaskComplete).toHaveBeenLastCalledWith(
        expect.objectContaining({
          succeeded: false,
          failureKind: 'cloud_unavailable',
          jobId: job.id,
        }),
        expect.anything(),
      );

      const runErr = await runJobSpy.mock.results[0]?.value.catch((err: unknown) => err) as Error;
      const apiErr = runErr?.cause as Error;
      const fetchErr = apiErr?.cause as Error;
      const socketErr = fetchErr?.cause as NodeJS.ErrnoException;
      expect(fetchErr?.message).toBe('fetch failed');
      expect(socketErr?.code).toBe('ECONNREFUSED');

      // run #2（+10 分钟）→ 仍 1 次通知 + 同因冷却抑制 warn
      vi.setSystemTime(scheduledStart + 10 * 60_000);
      await runScheduledJob(service, job.id);
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        `[CronService] Job ${job.id} failure notice suppressed by same-cause cooldown`,
      );

      // run #3（跨过冷却窗）→ 第 2 次通知，且未达 5 连败自动停用阈值
      vi.setSystemTime(scheduledStart + CRON_GUARDRAILS.FAILURE_NOTICE_COOLDOWN_MS + 1_000);
      await runScheduledJob(service, job.id);
      expect(service.getJob(job.id)?.enabled).toBe(true);
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(2);
      expect(notifyState.notifyTaskComplete).toHaveBeenLastCalledWith(
        expect.objectContaining({
          succeeded: false,
          failureKind: 'cloud_unavailable',
          jobId: job.id,
        }),
        expect.anything(),
      );
      console.info(
        `[CaseB:counts] notifyTaskComplete call counts = [1, 1, ${notifyState.notifyTaskComplete.mock.calls.length}] (jobStillEnabled=${String(service.getJob(job.id)?.enabled)})`,
      );
    } finally {
      await service.shutdown();
    }
  });

  it('Case C (control): two manual triggerJob runs within 1 hour both notify because manual runs deliberately bypass cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const warnSpy = vi.spyOn(console, 'warn');
    const service = new CronService();

    try {
      const job = await service.createJob(cloudAgentJob());
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
      notifyState.notifyTaskComplete.mockClear();
      warnSpy.mockClear();

      vi.setSystemTime(NOW + 60_000);
      const firstManual = await service.triggerJob(job.id);
      expect(firstManual).toMatchObject({
        status: 'failed',
        error: CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH,
      });
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);

      vi.setSystemTime(NOW + 10 * 60_000);
      const secondManual = await service.triggerJob(job.id);
      expect(secondManual).toMatchObject({
        status: 'failed',
        error: CRON_CLOUD_UNAVAILABLE_MESSAGE_ZH,
      });
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(2);
      expect(warnSpy).not.toHaveBeenCalledWith(
        `[CronService] Job ${job.id} failure notice suppressed by same-cause cooldown`,
      );
      console.info(
        `[CaseC:counts] manual triggerJob notifyTaskComplete call counts within 1h = [1, ${notifyState.notifyTaskComplete.mock.calls.length}]`,
      );
    } finally {
      await service.shutdown();
    }
  });
});
