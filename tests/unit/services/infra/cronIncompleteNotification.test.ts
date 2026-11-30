import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../../src/shared/contract/cron';

vi.unmock('electron');

let dir: string;
let setLocale: (language: 'en' | 'zh') => Promise<void>;
let notify: typeof import('../../../../src/host/cron/cronFailurePolicy');
let sink: typeof import('../../../../src/host/services/infra/notificationService').notificationService;

const definition: CronJobDefinition = {
  id: 'weekly-report', name: 'Weekly report', runsOn: 'local', enabled: true,
  scheduleType: 'every', schedule: { type: 'every', interval: 1, unit: 'days' },
  action: { type: 'agent', agentType: 'default', prompt: 'Summarize this week.' },
  createdAt: 1, updatedAt: 1,
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cron-incomplete-notification-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  vi.resetModules();
  const { getConfigService } = await import('../../../../src/host/services/core/configService');
  ({ notificationService: sink } = await import('../../../../src/host/services/infra/notificationService'));
  notify = await import('../../../../src/host/cron/cronFailurePolicy');
  const config = getConfigService();
  setLocale = (language) => config.updateSettings({ ui: { ...config.getSettings().ui, language } });
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  sink.clearRecentNotifications();
});

describe.each([
  {
    locale: 'zh', scheduledTitle: '[定时] Weekly report', duration: '耗时: 2 秒',
    done: '任务完成', doneBody: '定时任务已完成',
    incomplete: '任务未完成', fallback: '定时任务未完成。',
    reason: '请先选择工作文件夹。', step: '保存周报',
    denied: '定时任务需处理：「保存周报」没有获批准（你当时拒绝了它），没有产出。',
  },
  {
    locale: 'en', scheduledTitle: '[Schedule] Weekly report', duration: 'Duration: 2 sec',
    done: 'Task completed', doneBody: 'Scheduled task completed',
    incomplete: 'Task incomplete', fallback: 'Scheduled task did not finish.',
    reason: 'Choose a working folder first.', step: 'Save the report',
    denied: 'Scheduled task needs attention: "Save the report" was not approved (you declined it); nothing was produced.',
  },
] as const)('scheduled completion notification ($locale)', (copy) => {
  it.each(['digest', 'fallback', 'permission', 'success'] as const)('uses the %s title and body', async (kind) => {
    await setLocale(copy.locale);
    const digest = {
      artifacts: [], notDone: true,
      summary: kind === 'fallback' ? 'urgency: fyi' : `urgency: fyi\n${copy.reason}`,
    };
    const permissionDenied = {
      count: 1,
      steps: [{ tool: 'write', summary: copy.step, reason: 'user' }],
    };
    const execution: CronJobExecution = {
      id: 'run', jobId: definition.id, status: 'completed', scheduledAt: 1,
      retryAttempt: 0, sessionId: 'result-session', duration: 2000,
      result: {
        agentType: 'default', prompt: 'Summarize this week.', sessionId: 'result-session',
        ...(kind === 'permission' ? { permissionDenied } : {}),
        ...(kind === 'success' ? {} : { digest }),
      },
    };
    const reason = {
      digest: copy.reason, fallback: copy.fallback, permission: copy.denied, success: copy.doneBody,
    }[kind];
    notify.notifyCronAgentExecution(definition, execution, new notify.CronFailureNoticeGate());
    const shell = kind === 'success' ? copy.done : copy.incomplete;
    expect(sink.getRecentNotifications()).toEqual([
      expect.objectContaining({
        title: `${shell} - ${copy.scheduledTitle}`,
        body: `${reason} ${copy.duration}`,
        type: 'task_complete',
        delivery: 'dry_run',
      }),
    ]);
  });
});
