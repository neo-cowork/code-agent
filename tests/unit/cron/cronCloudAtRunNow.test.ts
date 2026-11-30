import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordAutomationEventInput } from '../../../src/host/services/sessionAutomation/sessionAutomationService';

const dbState = vi.hoisted(() => ({
  cronRows: [] as Record<string, unknown>[],
  executions: new Map<string, Record<string, unknown>>(),
  manualRunIds: new Map<string, string>(),
}));

const channelState = vi.hoisted(() => ({
  sendMessage: vi.fn(async (): Promise<{ success: boolean; messageId?: string; error?: string }> => ({
    success: true,
    messageId: 'om_stub',
  })),
  on: vi.fn(),
  removeListener: vi.fn(),
}));

const automationState = vi.hoisted(() => ({
  recordCreated: vi.fn(async () => undefined),
  recordEvent: vi.fn(async (_event: RecordAutomationEventInput) => undefined),
  getBySourceRef: vi.fn(() => null),
  upsert: vi.fn(() => undefined),
}));

const notificationState = vi.hoisted(() => ({
  notifyTaskComplete: vi.fn(),
}));

const wakeState = vi.hoisted(() => ({
  onJobCompleted: vi.fn(async () => undefined),
  onEvent: vi.fn(async () => undefined),
}));

const configState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => ({
      transaction: (write: () => void) => write,
      prepare: (sql: string) => ({
        all: (...args: unknown[]) => {
          if (sql.includes('FROM cron_jobs')) return dbState.cronRows;
          if (sql.includes('FROM cron_executions')) {
            const jobId = typeof args[0] === 'string' ? args[0] : undefined;
            return [...dbState.executions.values()].filter((row) => !jobId || row.job_id === jobId);
          }
          return [];
        },
        get: (id: string, runId?: string) => {
          if (sql.includes('FROM cron_cloud_manual_runs')) {
            const executionId = dbState.manualRunIds.get(JSON.stringify([id, runId]));
            return executionId && dbState.executions.has(executionId) ? { execution_id: executionId } : undefined;
          }
          if (sql.includes('SELECT status FROM cron_executions WHERE id = ?')) {
            const row = dbState.executions.get(id);
            return row ? { status: row.status } : undefined;
          }
          return undefined;
        },
        run: (...args: unknown[]) => {
          if (sql.includes('INSERT INTO cron_jobs')) {
            const [id, name, description, scheduleType, schedule, action, runsOn, maxRunBudget, maxRuns,
              runCount, minIntervalSeconds, resultChannel, cloudJobId, enabled, maxRetries, retryDelay,
              timeout, tags, metadata, createdAt, updatedAt] = args;
            const row = {
              id, name, description, schedule_type: scheduleType, schedule, action, runs_on: runsOn,
              max_run_budget: maxRunBudget, max_runs: maxRuns, run_count: runCount,
              min_interval_seconds: minIntervalSeconds, result_channel: resultChannel,
              cloud_job_id: cloudJobId, enabled, max_retries: maxRetries, retry_delay: retryDelay,
              timeout, tags, metadata, created_at: createdAt, updated_at: updatedAt,
            };
            const index = dbState.cronRows.findIndex((item) => item.id === id);
            if (index >= 0) dbState.cronRows[index] = row;
            else dbState.cronRows.push(row);
          } else if (sql.includes('INSERT OR REPLACE INTO cron_cloud_manual_runs')) {
            const [jobId, runId, executionId] = args;
            dbState.manualRunIds.set(JSON.stringify([jobId, runId]), String(executionId));
          } else if (sql.includes('INSERT OR REPLACE INTO cron_executions')) {
            const [id, jobId, sessionId, status, scheduledAt, startedAt, completedAt, duration, result,
              error, retryAttempt, exitCode, triggerJson, costUsd, flatFee, pushNote] = args;
            dbState.executions.set(String(id), {
              id, job_id: jobId, session_id: sessionId, status, scheduled_at: scheduledAt,
              started_at: startedAt, completed_at: completedAt, duration, result, error,
              retry_attempt: retryAttempt, exit_code: exitCode, trigger_json: triggerJson,
              cost_usd: costUsd, flat_fee: flatFee, push_note: pushNote,
            });
          } else if (sql.includes("SET status = 'interrupted'")) {
            let changes = 0;
            for (const row of dbState.executions.values()) {
              if (row.status === 'running') {
                row.status = 'interrupted';
                if (row.completed_at == null) row.completed_at = args[0];
                changes += 1;
              }
            }
            return { changes };
          } else if (sql.includes('DELETE FROM cron_executions')) {
            let changes = 0;
            for (const [key, row] of [...dbState.executions]) {
              const isGhost = String(row.id).startsWith('cloud:')
                && (row.status === 'running' || row.status === 'interrupted')
                && [...dbState.executions.values()].some((sibling) => sibling.id !== row.id
                  && sibling.job_id === row.job_id && sibling.started_at === row.started_at
                  && (sibling.status === 'completed' || sibling.status === 'failed' || sibling.status === 'cancelled'));
              if (isGhost) {
                dbState.executions.delete(key);
                changes += 1;
              }
            }
            return { changes };
          }
          return { changes: 1 };
        },
      }),
    }),
    getSession: () => null,
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getSettings: () => ({ ui: { language: configState.language } }),
  }),
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    getAccount: (id: string) => (id === 'feishu-account' ? { type: 'feishu' } : { type: 'telegram' }),
    getAllAccounts: () => [{ id: 'feishu-account', type: 'feishu', name: '工作飞书' }],
    sendMessage: channelState.sendMessage,
    on: channelState.on,
    removeListener: channelState.removeListener,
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
  getSessionAutomationService: () => automationState,
}));

vi.mock('../../../src/host/services/core/notificationService', () => ({
  notificationService: notificationState,
}));

vi.mock('../../../src/host/services/wake/wakeService', () => ({
  getWakeService: () => wakeState,
}));

import { CronService } from '../../../src/host/cron/cronService';
import type { CronApiRun } from '../../../src/host/cron/cronApiClient';
import { CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR } from '../../../src/shared/constants/cronErrors';
import { shutdownEventBus } from '../../../src/host/services/eventing/bus';

afterEach(() => {
  dbState.cronRows = [];
  dbState.executions.clear();
  dbState.manualRunIds.clear();
  channelState.sendMessage.mockClear();
  channelState.on.mockClear();
  channelState.removeListener.mockClear();
  automationState.recordCreated.mockClear();
  automationState.recordEvent.mockClear();
  automationState.getBySourceRef.mockClear();
  automationState.getBySourceRef.mockReturnValue(null);
  automationState.upsert.mockClear();
  notificationState.notifyTaskComplete.mockClear();
  wakeState.onJobCompleted.mockClear();
  wakeState.onEvent.mockClear();
  configState.language = 'zh';
  shutdownEventBus();
});

function installCloudClient(
  service: CronService,
  overrides: Partial<{
    addJob: (params: Record<string, unknown>) => Promise<string>;
    updateJob: (params: Record<string, unknown>) => Promise<void>;
    removeJob: (remoteJobId: string) => Promise<void>;
    listJobs: () => Promise<Array<{ id: string; declarationKey?: string }>>;
    runJob: (remoteJobId: string) => Promise<unknown>;
  }> = {},
) {
  let onRunCallback: ((run: CronApiRun) => Promise<void> | void) | undefined;
  const client = {
    isConfigured: () => true,
    start: vi.fn((onRun: (run: CronApiRun) => Promise<void> | void) => {
      onRunCallback = onRun;
    }),
    stop: vi.fn(),
    addJob: vi.fn(overrides.addJob ?? (async () => 'remote-job-1')),
    updateJob: vi.fn(overrides.updateJob ?? (async () => undefined)),
    removeJob: vi.fn(overrides.removeJob ?? (async () => undefined)),
    listJobs: vi.fn(overrides.listJobs ?? (async () => [{ id: 'remote-job-1' }])),
    runJob: vi.fn(overrides.runJob ?? (async (remoteJobId: string) => ({
      ok: true,
      enqueued: true,
      runId: `manual:${remoteJobId}:1795880186670:1`,
    }))),
  };
  const cloudRuntime = (service as unknown as {
    cloudRuntime: {
      client: typeof client;
      start: () => void;
    };
  }).cloudRuntime;
  cloudRuntime.client = client;
  cloudRuntime.start();
  return {
    client,
    pushRun: async (run: CronApiRun) => {
      if (!onRunCallback) throw new Error('Cloud stream callback not registered');
      await onRunCallback(run);
    },
  };
}

describe('Cloud one-time (at) job manual Run now', () => {
  it('keeps cloud at-job enabled, keeps one execution row from running to completed, and fires side effects once', async () => {
    const service = new CronService();
    const { client, pushRun } = installCloudClient(service);
    const scheduledAtIso = '2028-12-31T00:00:00.000Z';

    const job = await service.createJob({
      name: 'Morning industry brief',
      runsOn: 'cloud',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: scheduledAtIso },
      action: { type: 'agent', agentType: 'default', prompt: 'Write a three-line morning note.' },
      resultChannel: 'feishu:oc_group1',
      enabled: true,
    });

    const triggered = await service.triggerJob(job.id);
    expect(triggered).not.toBeNull();
    expect(triggered?.status).toBe('running');
    expect(triggered?.completedAt).toBeUndefined();
    expect(triggered?.duration).toBeUndefined();

    // Never disables the cloud at-job on manual run dispatch
    expect(client.updateJob).not.toHaveBeenCalled();
    expect(service.getJob(job.id)?.enabled).toBe(true);
    expect(service.getJob(job.id)?.schedule).toEqual({ type: 'at', datetime: scheduledAtIso });

    // No completion side effects fired for the enqueue-time running record
    expect(automationState.recordEvent).not.toHaveBeenCalled();
    expect(channelState.sendMessage).not.toHaveBeenCalled();
    expect(notificationState.notifyTaskComplete).not.toHaveBeenCalled();
    expect(wakeState.onJobCompleted).not.toHaveBeenCalled();

    // Started frame (no runId) updates the SAME local execution row
    await pushRun({
      jobId: 'remote-job-1',
      action: 'started',
      ts: 1795880186707,
      runAtMs: 1795880186707,
    });
    expect(service.getJobExecutions(job.id)).toHaveLength(1);
    expect(service.getJobExecutions(job.id)[0]?.id).toBe(triggered?.id);
    expect(service.getJobExecutions(job.id)[0]?.status).toBe('running');
    expect(automationState.recordEvent).not.toHaveBeenCalled();
    expect(channelState.sendMessage).not.toHaveBeenCalled();
    expect(wakeState.onJobCompleted).not.toHaveBeenCalled();

    // Finished frame with matching runId settles the SAME local execution row
    const runId = 'manual:remote-job-1:1795880186670:1';
    await pushRun({
      jobId: 'remote-job-1',
      action: 'finished',
      ts: 1795880189907,
      runAtMs: 1795880186707,
      durationMs: 3200,
      runId,
      status: 'ok',
      summary: 'Stand-up at 10, design review at 3, ship notes by 6.',
    });

    const executions = service.getJobExecutions(job.id);
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({
      id: triggered?.id,
      jobId: job.id,
      runsOn: 'cloud',
      status: 'completed',
      duration: 3200,
      result: { summary: 'Stand-up at 10, design review at 3, ship notes by 6.' },
    });

    // Still enabled with original one-shot schedule intact; updateJob never called with enabled:false
    const disabledCalls = client.updateJob.mock.calls.filter(
      ([params]) => (params as { patch?: { enabled?: boolean } })?.patch?.enabled === false,
    );
    expect(disabledCalls).toHaveLength(0);
    expect(service.getJob(job.id)?.enabled).toBe(true);
    expect(service.getJob(job.id)?.schedule).toEqual({ type: 'at', datetime: scheduledAtIso });

    // Completion side effects fired exactly once at terminal frame
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(automationState.recordEvent).toHaveBeenCalledTimes(1);
    expect(automationState.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      event: 'completed',
      status: 'completed',
      recordStatus: 'active',
      nextRunAt: Date.parse(scheduledAtIso),
    }));
    expect(channelState.sendMessage).toHaveBeenCalledTimes(1);
    expect(wakeState.onJobCompleted).toHaveBeenCalledTimes(1);

    const replayedFrame: CronApiRun = {
      jobId: 'remote-job-1',
      action: 'finished',
      ts: 1795880189907,
      runAtMs: 1795880186707,
      durationMs: 3200,
      runId,
      status: 'ok',
      summary: 'Stand-up at 10, design review at 3, ship notes by 6.',
    };
    await pushRun(replayedFrame);
    expect(service.getJobExecutions(job.id)).toHaveLength(1);
    expect(automationState.recordEvent).toHaveBeenCalledTimes(1);
    expect(channelState.sendMessage).toHaveBeenCalledTimes(1);
    expect(wakeState.onJobCompleted).toHaveBeenCalledTimes(1);

    await service.shutdown();
    const restarted = new CronService();
    const replay = installCloudClient(restarted);
    try {
      await restarted.initialize();
      await replay.pushRun(replayedFrame);
      expect(restarted.getJobExecutions(job.id).map(({ id, status }) => ({ id, status })))
        .toEqual([{ id: triggered?.id, status: 'completed' }]);
      expect(automationState.recordEvent).toHaveBeenCalledTimes(1);
      expect(channelState.sendMessage).toHaveBeenCalledTimes(1);
      expect(wakeState.onJobCompleted).toHaveBeenCalledTimes(1);
      expect(restarted.getJob(job.id)?.enabled).toBe(true);
    } finally {
      await restarted.shutdown();
    }
  });

  it('marks the automation completed when a cloud one-time job runs at its scheduled time', async () => {
    const service = new CronService();
    const { client, pushRun } = installCloudClient(service);
    const scheduledAt = Date.now() + 60_000;
    const job = await service.createJob({
      name: 'Scheduled morning note',
      runsOn: 'cloud',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: scheduledAt },
      action: { type: 'agent', agentType: 'default', prompt: 'Write a morning note.' },
      enabled: true,
    });

    const completedAt = scheduledAt + 1_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(completedAt);
    try {
      await pushRun({
        jobId: 'remote-job-1',
        action: 'finished',
        ts: completedAt,
        runAtMs: scheduledAt,
        durationMs: 1_000,
        status: 'ok',
        summary: 'Morning note.',
      });
    } finally {
      clock.mockRestore();
    }

    expect(client.runJob).not.toHaveBeenCalled();
    expect(service.getJobExecutions(job.id)[0]?.status).toBe('completed');
    expect(automationState.recordEvent).toHaveBeenCalledTimes(1);
    expect(automationState.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      event: 'completed',
      status: 'completed',
      recordStatus: 'completed',
      nextRunAt: undefined,
    }));
  });

  it('maps OpenClaw operator-cancel errors to cancelled + stable code and logs raw reason once', async () => {
    const reasons = [
      'Cron job disabled by operator.',
      'Cron job ownership transferred.',
      'Template agent removal.',
    ];

    for (let i = 0; i < reasons.length; i += 1) {
      const reason = reasons[i];
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const service = new CronService();
        const runId = `manual:remote-job-1:1795880186670:${i + 1}`;
        const { pushRun } = installCloudClient(service, {
          runJob: async () => ({ ok: true, enqueued: true, runId }),
        });

        const job = await service.createJob({
          name: `Cancel test ${i}`,
          runsOn: 'cloud',
          scheduleType: 'at',
          schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
          action: { type: 'agent', agentType: 'default', prompt: 'Hello' },
          resultChannel: 'feishu:oc_group1',
          enabled: true,
        });

        const triggered = await service.triggerJob(job.id);
        expect(triggered?.status).toBe('running');

        await pushRun({
          jobId: 'remote-job-1',
          action: 'started',
          ts: 1795880186707,
          runAtMs: 1795880186707,
        });
        await service.updateJob(job.id, { enabled: false });
        automationState.recordEvent.mockClear();
        await pushRun({
          jobId: 'remote-job-1',
          action: 'finished',
          ts: 1795880188711,
          runAtMs: 1795880186707,
          durationMs: 2004,
          runId,
          status: 'error',
          error: reason,
        });

        const executions = service.getJobExecutions(job.id);
        expect(executions).toHaveLength(1);
        expect(executions[0]).toMatchObject({
          id: triggered?.id,
          status: 'cancelled',
          error: CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR,
        });
        expect(executions[0]?.error).not.toContain(reason);

        expect(automationState.recordEvent).toHaveBeenCalledTimes(1);
        const recorded = automationState.recordEvent.mock.calls[0]?.[0];
        expect(recorded).toMatchObject({
          event: 'cancelled',
          status: 'cancelled',
          recordStatus: 'paused',
          summary: '任务在运行中被关闭，这次没有跑完。',
          error: undefined,
        });
        expect(recorded?.summary).not.toBe('定时任务已完成。');
        const serializedEvent = JSON.stringify(recorded);
        expect(serializedEvent).not.toContain(CRON_CLOUD_RUN_CANCELLED_BY_OPERATOR);
        expect(serializedEvent).not.toContain(reason);

        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]?.join(' ')).toContain(reason);
        expect(notificationState.notifyTaskComplete).not.toHaveBeenCalled();
        expect(channelState.sendMessage).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    }
  });

  it('keeps non-operator cloud errors as failed with original error text', async () => {
    const service = new CronService();
    const runId = 'manual:remote-job-1:1795880186670:9';
    const { pushRun } = installCloudClient(service, {
      runJob: async () => ({ ok: true, enqueued: true, runId }),
    });

    const job = await service.createJob({
      name: 'Other cloud error test',
      runsOn: 'cloud',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
      action: { type: 'agent', agentType: 'default', prompt: 'Hello' },
      enabled: true,
    });

    const triggered = await service.triggerJob(job.id);
    await pushRun({
      jobId: 'remote-job-1',
      action: 'finished',
      ts: 1795880188711,
      runAtMs: 1795880186707,
      durationMs: 2004,
      runId,
      status: 'error',
      error: 'Upstream model timeout',
    });

    const executions = service.getJobExecutions(job.id);
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({
      id: triggered?.id,
      status: 'failed',
      error: 'Upstream model timeout',
    });
  });

  it('logs a warning and falls back to default projection when cloud receipt has no runId', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const service = new CronService();
      const { client, pushRun } = installCloudClient(service, {
        runJob: async () => ({ ok: true, enqueued: true }),
      });

      const job = await service.createJob({
        name: 'No runId receipt',
        runsOn: 'cloud',
        scheduleType: 'at',
        schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
        action: { type: 'agent', agentType: 'default', prompt: 'Hello' },
        enabled: true,
      });

      const triggered = await service.triggerJob(job.id);
      expect(triggered?.status).toBe('completed');
      expect(triggered?.result).toEqual({ ok: true, enqueued: true });
      expect(client.updateJob).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);

      await pushRun({
        jobId: 'remote-job-1',
        action: 'finished',
        ts: 1795880188711,
        runAtMs: 1795880186707,
        durationMs: 500,
        status: 'ok',
        summary: 'Done',
      });
      const executions = service.getJobExecutions(job.id);
      expect(executions.some((row) => row.id === 'cloud:remote-job-1:1795880186707' && row.status === 'completed')).toBe(true);
    } finally {
      warn.mockRestore();
    }
  });

  it('joins scheduled-run started (no runId) and finished (runId, same runAtMs) frames into one row', async () => {
    const service = new CronService();
    const { pushRun } = installCloudClient(service);

    const job = await service.createJob({
      name: 'Scheduled cloud note',
      runsOn: 'cloud',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
      action: { type: 'agent', agentType: 'default', prompt: 'Write a morning note.' },
      enabled: true,
    });

    // 帧字段与 11-28 云端探针 sse-events.log 同形：started 无 runId；finished 带 runId 且 runAtMs 相同。
    await pushRun({
      jobId: 'remote-job-1',
      action: 'started',
      ts: 1795880325302,
      runAtMs: 1795880325302,
    });
    expect(service.getJobExecutions(job.id)).toHaveLength(1);
    expect(service.getJobExecutions(job.id)[0]).toMatchObject({
      id: 'cloud:remote-job-1:1795880325302',
      status: 'running',
    });

    const finishedFrame: CronApiRun = {
      jobId: 'remote-job-1',
      action: 'finished',
      ts: 1795880342113,
      runAtMs: 1795880325302,
      durationMs: 16811,
      runId: 'sched:remote-job-1:1795880325290:4',
      status: 'ok',
      summary: 'Weekly status reports keep stakeholders aligned.',
    };
    await pushRun(finishedFrame);

    const executions = service.getJobExecutions(job.id);
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({
      id: 'cloud:remote-job-1:1795880325302',
      jobId: job.id,
      runsOn: 'cloud',
      status: 'completed',
      duration: 16811,
      result: { summary: 'Weekly status reports keep stakeholders aligned.' },
    });
    expect(automationState.recordEvent).toHaveBeenCalledTimes(1);

    // 重放同一 finished 帧仍只有一行，终态去重不再触发第二次收尾副作用。
    await pushRun({ ...finishedFrame });
    expect(service.getJobExecutions(job.id)).toHaveLength(1);
    expect(automationState.recordEvent).toHaveBeenCalledTimes(1);

    await service.shutdown();
  });

  it('joins a cloud-side manual run Neo did not register (finished runId manual:...) into one row', async () => {
    const service = new CronService();
    const { pushRun } = installCloudClient(service);

    const job = await service.createJob({
      name: 'Cloud manual run without receipt',
      runsOn: 'cloud',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
      action: { type: 'agent', agentType: 'default', prompt: 'Write a morning note.' },
      enabled: true,
    });

    await pushRun({
      jobId: 'remote-job-1',
      action: 'started',
      ts: 1795880325302,
      runAtMs: 1795880325302,
    });
    await pushRun({
      jobId: 'remote-job-1',
      action: 'finished',
      ts: 1795880342113,
      runAtMs: 1795880325302,
      durationMs: 16811,
      runId: 'manual:remote-job-1:1795880325290:4',
      status: 'ok',
      summary: 'Weekly status reports keep stakeholders aligned.',
    });

    const executions = service.getJobExecutions(job.id);
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({
      id: 'cloud:remote-job-1:1795880325302',
      jobId: job.id,
      status: 'completed',
      duration: 16811,
      result: { summary: 'Weekly status reports keep stakeholders aligned.' },
    });

    await service.shutdown();
  });

  it('overwrites an interrupted started row when the finished frame arrives after a restart', async () => {
    const service = new CronService();
    const { pushRun } = installCloudClient(service);

    const job = await service.createJob({
      name: 'Restarted cloud run',
      runsOn: 'cloud',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
      action: { type: 'agent', agentType: 'default', prompt: 'Write a morning note.' },
      enabled: true,
    });

    await pushRun({
      jobId: 'remote-job-1',
      action: 'started',
      ts: 1795880325302,
      runAtMs: 1795880325302,
    });
    expect(service.getJobExecutions(job.id)[0]?.status).toBe('running');
    await service.shutdown();

    // 重启：启动扫描把残留 running 行翻成 interrupted，finished 帧随后到达。
    const restarted = new CronService();
    const replay = installCloudClient(restarted);
    try {
      await restarted.initialize();
      await replay.pushRun({
        jobId: 'remote-job-1',
        action: 'finished',
        ts: 1795880342113,
        runAtMs: 1795880325302,
        durationMs: 16811,
        runId: 'sched:remote-job-1:1795880325290:4',
        status: 'ok',
        summary: 'Weekly status reports keep stakeholders aligned.',
      });

      const executions = restarted.getJobExecutions(job.id);
      expect(executions).toHaveLength(1);
      expect(executions[0]).toMatchObject({
        id: 'cloud:remote-job-1:1795880325302',
        status: 'completed',
        duration: 16811,
        result: { summary: 'Weekly status reports keep stakeholders aligned.' },
      });
    } finally {
      await restarted.shutdown();
    }
  });

  it('preserves disable-after-run behaviour for local one-time (at) jobs', async () => {
    const service = new CronService();
    const executeAction = vi.fn(async () => ({ ok: true }));
    (service as unknown as { executeAction: typeof executeAction }).executeAction = executeAction;

    const localJob = await service.createJob({
      name: 'Local one-time job',
      runsOn: 'local',
      scheduleType: 'at',
      schedule: { type: 'at', datetime: '2028-12-31T00:00:00.000Z' },
      action: { type: 'shell', command: 'echo ok' },
      enabled: true,
    });

    const execution = await service.triggerJob(localJob.id);
    expect(execution?.status).toBe('completed');
    expect(service.getJob(localJob.id)?.enabled).toBe(false);
    expect(executeAction).toHaveBeenCalledTimes(1);
    expect(automationState.recordEvent).toHaveBeenCalledWith(expect.objectContaining({
      event: 'completed',
      status: 'completed',
      recordStatus: 'completed',
      nextRunAt: undefined,
    }));
  });
});
