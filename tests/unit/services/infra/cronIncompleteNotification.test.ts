import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../../src/shared/contract/cron';

import { chineseIncompleteCronReply } from '../../../fixtures/cronIncompleteReply';

vi.unmock('electron');

let dir: string;
let setLocale: (language: 'en' | 'zh') => Promise<void>;
let notify: typeof import('../../../../src/host/cron/cronFailurePolicy');
let normalizers: typeof import('../../../../src/host/cron/cronNormalizers');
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
  normalizers = await import('../../../../src/host/cron/cronNormalizers');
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

const COPY = [
  {
    locale: 'zh', scheduledTitle: '[定时] Weekly report', duration: '耗时: 2 秒',
    done: '任务完成', doneBody: '定时任务已完成',
    incomplete: '任务未完成', fallback: '定时任务未完成。',
    reason: '请先选择工作文件夹。',
    deniedReason: '你拒绝了保存周报这一步，所以没有生成周报。',
    denied: '有操作没有获批准（你当时拒绝了它），这次运行没有产出。',
  },
  {
    locale: 'en', scheduledTitle: '[Schedule] Weekly report', duration: 'Duration: 2 sec',
    done: 'Task completed', doneBody: 'Scheduled task completed',
    incomplete: 'Task incomplete', fallback: 'Scheduled task did not finish.',
    reason: 'Choose a working folder first.',
    deniedReason: 'You declined the step that saves the report, so no report was made.',
    denied: 'An action was not approved (you declined it); this run produced nothing.',
  },
] as const;

function completedRun(result: object): CronJobExecution {
  return {
    id: 'run', jobId: definition.id, status: 'completed', scheduledAt: 1,
    retryAttempt: 0, sessionId: 'result-session', duration: 2000,
    result: { agentType: 'default', prompt: 'Summarize this week.', sessionId: 'result-session', ...result },
  };
}

describe.each(COPY)('scheduled completion notification ($locale)', (copy) => {
  it.each(['digest', 'fallback', 'permission', 'permission-plain', 'success'] as const)('uses the %s title and body', async (kind) => {
    await setLocale(copy.locale);
    const summaryLine = kind === 'digest' ? copy.reason : kind === 'permission' ? copy.deniedReason : undefined;
    const digest = {
      artifacts: [], notDone: true,
      summary: summaryLine ? `urgency: fyi\n${summaryLine}` : 'urgency: fyi',
    };
    const permissionDenied = {
      count: 1,
      steps: [{ tool: 'Write', summary: 'out/weekly-report.md', reason: 'user' }],
    };
    const execution = completedRun({
      ...(kind === 'permission' || kind === 'permission-plain' ? { permissionDenied } : {}),
      ...(kind === 'success' ? {} : { digest }),
    });
    const reason = {
      digest: copy.reason, fallback: copy.fallback, permission: copy.deniedReason,
      'permission-plain': copy.denied, success: copy.doneBody,
    }[kind];
    notify.notifyCronAgentExecution(definition, execution, new notify.CronFailureNoticeGate());
    const shell = kind === 'success' ? copy.done : copy.incomplete;
    expect(sink.getRecentNotifications()).toEqual([
      expect.objectContaining({
        title: `${shell} - ${copy.scheduledTitle}`,
        body: kind === 'digest' ? reason : `${reason} ${copy.duration}`,
        type: 'task_complete',
        delivery: 'dry_run',
      }),
    ]);
  });

  it.each([
    ['no summary', 'pwd && ls -la notes 2>/dev/null | head -20', undefined],
    ['a summary that quotes the command as code', 'pwd && ls -la notes 2>/dev/null | head -20',
      'urgency: fyi\nYou declined `pwd && ls -la notes 2>/dev/null | head -20`, so nothing was read.'],
    ['a summary that repeats the command', 'ls -la notes', 'urgency: fyi\nYou declined ls -la notes, so nothing was read.'],
  ] as const)('keeps a declined Bash step out of the body with %s', async (_label, command, summary) => {
    await setLocale(copy.locale);
    notify.notifyCronAgentExecution(definition, completedRun({
      permissionDenied: { count: 1, steps: [{ tool: 'Bash', summary: command, reason: 'user' }] },
      digest: { artifacts: [], ...(summary ? { summary } : {}) },
    }), new notify.CronFailureNoticeGate());
    const [notification] = sink.getRecentNotifications();
    expect(notification.title).toBe(`${copy.incomplete} - ${copy.scheduledTitle}`);
    expect(notification.body).toBe(`${copy.denied} ${copy.duration}`);
    expect(notification.body).not.toMatch(/[`|]/);
    expect(notification.body).not.toContain('&&');
    expect(notification.body).not.toContain('ls -la');
    expect(notification.body).not.toContain('pwd');
  });

  it('uses the alert sentence when the digest only marks the run as not done', async () => {
    await setLocale(copy.locale);
    const action = { agentType: 'default', prompt: 'Check the production build.', notifyWhen: 'the production build fails' };
    const alertOnly = normalizers.buildCronAgentActionResult(action, undefined, 'result-session',
      'Checked the build.\n<cron_alert>生产构建失败</cron_alert>\n<cron_summary>\noutcome: not_done\n</cron_summary>', false);
    notify.notifyCronAgentExecution(definition, completedRun(alertOnly), new notify.CronFailureNoticeGate());
    const [notification] = sink.getRecentNotifications();
    expect(notification.title).toBe(`${copy.incomplete} - ${copy.scheduledTitle}`);
    expect(notification.body).toBe(`生产构建失败 ${copy.duration}`);
    expect(notification.body).not.toContain(copy.fallback);
    expect(notification.body).not.toMatch(/outcome:|urgency:|not_done/i);

    sink.clearRecentNotifications();
    const withReason = normalizers.buildCronAgentActionResult(action, undefined, 'result-session',
      `<cron_alert>生产构建失败</cron_alert>\n<cron_summary>\nurgency: fyi\n${copy.reason}\noutcome: not_done\n</cron_summary>`, false);
    notify.notifyCronAgentExecution(definition, completedRun(withReason), new notify.CronFailureNoticeGate());
    expect(sink.getRecentNotifications()[0].body).toBe(copy.reason);
  });
});

it.each([
  {
    locale: 'zh', name: '产品组周报整理', title: '任务未完成 - [定时] 产品组周报整理',
    reply: chineseIncompleteCronReply,
    body: '本次没能生成周报：这个定时任务还没有选择工作文件夹，因此找不到本周进展记录文件，也无法把周报写到指定的输出位置。',
  },
  {
    locale: 'en', name: 'Product weekly report', title: 'Task incomplete - [Schedule] Product weekly report',
    reply: `[cron_summary]
urgency: can_wait
No working folder has been selected for this scheduled task, so the weekly report could not be created. Both required steps are blocked: reading the notes and writing the report. No files were created or modified. Please edit the task, choose the folder that contains the notes, and run it again.
outcome: not_done
[/cron_summary]`,
    body: 'No working folder has been selected for this scheduled task, so the weekly report could not be created.',
  },
] as const)('delivers one sentence from the square-bracket digest ($locale)', async ({ locale, name, title, reply, body }) => {
  await setLocale(locale);
  const result = normalizers.buildCronAgentActionResult(
    { agentType: 'default', prompt: 'Summarize this week.' }, undefined, 'result-session', reply, false,
  );
  notify.notifyCronAgentExecution({ ...definition, name }, completedRun(result), new notify.CronFailureNoticeGate());
  expect(sink.getRecentNotifications()).toEqual([
    expect.objectContaining({ title, body, type: 'task_complete', delivery: 'dry_run' }),
  ]);
});

// Adapted from morning triage run 0960a843, with the calendar unavailable in two different ways.
it.each([
  {
    title: '任务完成 - [定时] 晨间分诊',
    ending: '日历和提醒事项还没连接，可在能力中心的连接器里开启。',
  },
  {
    title: '任务未完成 - [定时] 晨间分诊',
    ending: '未读取：日历。日历已连接，但这次读取失败，没能确认日程变动。\noutcome: not_done',
  },
])('delivers $title from the morning triage reply', async ({ title, ending }) => {
  await setLocale('zh');
  const reply = `<cron_summary>
urgency: must_today
结果摘要：邮箱已连接并读取完成，共 13 封未读。今早最要紧的是 1 条：云桥合同要你今天 18:00 前本人回信确认签署时间。
另有 4 条可以稍后处理，4 条只需知道。即时消息按默认设置未读取。${ending}
</cron_summary>`;
  const result = normalizers.buildCronAgentActionResult(
    { agentType: 'default', prompt: '晨间分诊，有什么用什么。' }, undefined, 'result-session', reply, false,
  );
  notify.notifyCronAgentExecution({ ...definition, name: '晨间分诊' }, completedRun(result), new notify.CronFailureNoticeGate());
  expect(sink.getRecentNotifications()).toEqual([
    expect.objectContaining({ title, type: 'task_complete', delivery: 'dry_run' }),
  ]);
});
