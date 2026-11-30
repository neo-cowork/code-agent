import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../../src/shared/contract/cron';
import { parseScheduledJobName } from '../../../../src/shared/i18n/cronNotificationTitle';
import { CRON_CLOUD_UNAVAILABLE_MESSAGE_EN } from '../../../../src/shared/utils/cronCloudUnavailable';

const language = vi.hoisted(() => ({ value: 'zh' }));

vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
}));
vi.mock('../../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: language.value } }) }),
}));

const { notificationService } = await import('../../../../src/host/services/infra/notificationService');
const { CronFailureNoticeGate, notifyCronAgentExecution, notifyCronJobDisabled } =
  await import('../../../../src/host/cron/cronFailurePolicy');

const definition = {
  id: 'cron-1',
  name: 'Morning notes',
  maxRuns: 1,
  action: { type: 'agent', agentType: 'default', prompt: 'summarize' },
} as CronJobDefinition;

function execution(status: 'completed' | 'failed', extra: Partial<CronJobExecution> = {}): CronJobExecution {
  return {
    id: `e-${status}`, jobId: definition.id, status, scheduledAt: 0, retryAttempt: 0,
    sessionId: 'session-1', duration: 2_000, ...extra,
  } as CronJobExecution;
}

function titles(): string[] {
  return notificationService.getRecentNotifications().map((entry) => entry.title);
}

describe('scheduled-task notifications follow ui.language', () => {
  beforeEach(() => {
    process.env.CODE_AGENT_NOTIFICATION_DRY_RUN = '1';
    notificationService.clearRecentNotifications();
  });
  afterEach(() => {
    notificationService.clearRecentNotifications();
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    language.value = 'zh';
  });

  it.each([
    ['zh', '任务完成 - [定时] Morning notes', '任务失败 - [定时] Morning notes'],
    ['en', 'Task completed - [Schedule] Morning notes', 'Task failed - [Schedule] Morning notes'],
  ])('%s: notifyCronAgentExecution success + notifyCronJobDisabled', (lang, done, disabled) => {
    language.value = lang;
    notifyCronAgentExecution(definition, execution('completed'), new CronFailureNoticeGate());
    notifyCronJobDisabled(definition, execution('completed'), 'max_runs');
    expect(titles()).toEqual([done, disabled]);
  });

  it('en: cloud-unavailable failure keeps a parseable English host title', () => {
    language.value = 'en';
    notifyCronAgentExecution(
      definition,
      execution('failed', { sessionId: undefined, error: CRON_CLOUD_UNAVAILABLE_MESSAGE_EN }),
      new CronFailureNoticeGate(),
    );
    const [title] = titles();
    expect(title).toBe('Task failed - [Schedule] Morning notes');
    expect(parseScheduledJobName(title)).toBe('Morning notes');
  });

  describe.each([
    {
      lang: 'zh',
      duration: '耗时: 2 秒',
      success: '定时任务已完成',
      failure: '定时任务失败：运行失败',
      unknownFailure: '定时任务失败：运行失败',
      consecutive: '连续失败 5 次已自动停用。最后错误：运行失败。可在「自动化中心 → 定时任务」重新启用。',
      permanent: '因配置/鉴权类错误停用（重试无效）。错误：运行失败。修正配置后可在「自动化中心 → 定时任务」重新启用。',
    },
    {
      lang: 'en',
      duration: 'Duration: 2 sec',
      success: 'Scheduled task completed',
      failure: 'Scheduled task failed: The run failed.',
      unknownFailure: 'Scheduled task failed: The run failed.',
      consecutive: 'The task was disabled after 5 consecutive failures. '
        + 'Re-enable it under Automation Center → Scheduled tasks. Last error: The run failed.',
      permanent: 'The task was disabled because of a configuration or authentication error. '
        + 'Fix the configuration, then re-enable it under Automation Center → Scheduled tasks. Error: The run failed.',
    },
  ])('$lang bodies', ({ lang, duration, success, failure, unknownFailure, consecutive, permanent }) => {
    beforeEach(() => {
      language.value = lang;
    });

    it('uses the localized success fallback', () => {
      notifyCronAgentExecution(definition, execution('completed'), new CronFailureNoticeGate());
      expect(notificationService.getRecentNotifications().at(-1)?.body).toBe(`${success} ${duration}`);
    });

    it.each(['digest', 'fallback', 'permission'] as const)('uses the incomplete title and %s reason', (kind) => {
      const en = lang === 'en';
      const reason = en ? 'Choose a working folder first.' : '请先选择工作文件夹。';
      const digest = {
        artifacts: [], notDone: true,
        summary: kind === 'fallback' ? 'urgency: fyi' : `urgency: fyi\n${reason}`,
      };
      const permissionDenied = {
        count: 1,
        steps: [{ tool: 'write', summary: en ? 'Save the report' : '保存周报', reason: 'user' }],
      };
      const expectedReason = {
        digest: reason,
        fallback: en ? 'Scheduled task did not finish.' : '定时任务未完成。',
        permission: en
          ? 'Scheduled task needs attention: "Save the report" was not approved (you declined it); nothing was produced.'
          : '定时任务需处理：「保存周报」没有获批准（你当时拒绝了它），没有产出。',
      }[kind];
      notifyCronAgentExecution(definition, execution('completed', {
        result: { agentType: 'default', prompt: 'summarize', sessionId: 'session-1',
          ...(kind === 'permission' ? { permissionDenied } : { digest }) },
      }), new CronFailureNoticeGate());
      expect(notificationService.getRecentNotifications()).toEqual([
        expect.objectContaining({
          title: en ? 'Task incomplete - [Schedule] Morning notes' : '任务未完成 - [定时] Morning notes',
          body: `${expectedReason} ${duration}`,
          type: 'task_complete',
        }),
      ]);
    });

    it.each([
      { error: 'Provider unavailable', summary: failure },
      { error: undefined, summary: unknownFailure },
    ])('localizes the failure body for error=$error', ({ error, summary }) => {
      notifyCronAgentExecution(definition, execution('failed', { error }), new CronFailureNoticeGate());
      expect(notificationService.getRecentNotifications().at(-1)?.body).toBe(`${summary} ${duration}`);
    });

    it.each([
      { reason: 'consecutive', error: 'Provider unavailable', summary: consecutive },
      { reason: 'permanent', error: undefined, summary: permanent },
    ] as const)('localizes the $reason disabled notice', ({ reason, error, summary }) => {
      notifyCronJobDisabled(definition, execution('failed', { error }), reason);
      expect(notificationService.getRecentNotifications().at(-1)?.body).toBe(`${summary} ${duration}`);
    });
  });

  it('notifyTaskComplete shell and body lines: zh unchanged, en localized', () => {
    const body = () => notificationService.getRecentNotifications().at(-1)?.body;
    notificationService.notifyTaskComplete(
      { sessionId: 's', sessionTitle: 'T', duration: 1_000, toolsUsed: ['a', 'b'] }, { force: true });
    expect(titles()).toEqual(['任务完成 - T']);
    expect(body()).toBe('使用了 2 个工具 耗时: 1 秒');

    notificationService.clearRecentNotifications();
    language.value = 'en';
    notificationService.notifyTaskComplete(
      { sessionId: 's', sessionTitle: 'T', duration: 65_000, toolsUsed: ['a', 'b'] }, { force: true });
    expect(titles()).toEqual(['Task completed - T']);
    expect(body()).toBe('Used 2 tools Duration: 1 min 5 sec');
  });
});

describe('parseScheduledJobName', () => {
  it.each([
    ['任务失败 - [定时] 整理邮件', '整理邮件'],
    ['Task failed - [Schedule] Morning notes', 'Morning notes'],
    ['Task failed - [Scheduled] Morning notes', 'Morning notes'],
    ['[Scheduled] [Work] weekly report [v2]', '[Work] weekly report [v2]'],
    ['任务完成 - [定时] [日报] 汇总', '[日报] 汇总'],
  ])('%s -> %s', (title, name) => {
    expect(parseScheduledJobName(title)).toBe(name);
  });
  it('returns undefined without the marker', () => {
    expect(parseScheduledJobName('Task failed - something')).toBeUndefined();
  });
});
