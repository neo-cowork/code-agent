import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../../src/shared/contract/cron';
import { parseScheduledJobName } from '../../../../src/shared/i18n/cronNotificationTitle';
import { CRON_CLOUD_UNAVAILABLE_MESSAGE_EN } from '../../../../src/shared/utils/cronCloudUnavailable';
import { cronFailureSourceText } from '../../../../src/shared/utils/cronFailureClassification';
import { ProjectSourceTrustError } from '../../../../src/host/services/project/projectSourceTrustError';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../../src/shared/ipc';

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
// These runs have no observe-mode action in the decision ledger.
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined }) }) }),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: language.value } }) }),
}));

const { notificationService } = await import('../../../../src/host/services/infra/notificationService');
const { broadcastToRenderer } = await import('../../../../src/host/platform');
const { CronFailureNoticeGate, notifyCronAgentExecution, notifyCronJobDisabled } =
  await import('../../../../src/host/cron/cronFailurePolicy');

const { buildCronAgentActionResult } = await import('../../../../src/host/cron/cronNormalizers');

function successfulStep(name: string, args: Record<string, string>) {
  return [
    { role: 'assistant' as const, toolCalls: [{ id: name, name, arguments: args }] },
    { role: 'tool' as const, toolResults: [{
      toolCallId: name, success: true, output: 'OK',
      metadata: name === 'MemoryWrite' ? { action: 'write' } : {},
    }] },
  ];
}

const memory = successfulStep('MemoryWrite', { action: 'write', filename: 'weekly.md' });
const weekly = [
  ...successfulStep('Read', { file_path: 'notes.md' }),
  ...memory,
  ...successfulStep('Write', { file_path: 'weekly.md', content: 'Report' }),
];
const deal = successfulStep('mcp__acme-crm__close_deal', { deal: 'Northwind' });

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
      consecutive: '连续失败 5 次已自动停用。最后错误：运行失败。可在「自动化 → 自动化任务」重新启用。',
      permanent: '因配置/鉴权类错误停用（重试无效）。错误：运行失败。修正配置后可在「自动化 → 自动化任务」重新启用。',
    },
    {
      lang: 'en',
      duration: 'Duration: 2 sec',
      success: 'Scheduled task completed',
      failure: 'Scheduled task failed: The run failed.',
      unknownFailure: 'Scheduled task failed: The run failed.',
      consecutive: 'The task was disabled after 5 consecutive failures. '
        + 'Re-enable it under Automations → Automation tasks. Last error: The run failed.',
      permanent: 'The task was disabled because of a configuration or authentication error. '
        + 'Fix the configuration, then re-enable it under Automations → Automation tasks. Error: The run failed.',
    },
  ])('$lang bodies', ({ lang, duration, success, failure, unknownFailure, consecutive, permanent }) => {
    beforeEach(() => {
      language.value = lang;
    });

    const zh = lang === 'zh';
    const prefix = zh ? '任务完成 - [定时]' : 'Task completed - [Schedule]';
    const saved = zh ? '已保存到记忆。' : 'Saved to memory.';
    const memoryLabel = zh ? '保存到记忆' : 'Save to memory';
    const crmLabel = zh ? 'Acme Crm · 外部工具' : 'Acme Crm · External tool';

    it.each([
      { name: 'Weekly report', messages: weekly, sentence: success },
      { name: 'Weekly report (memory only)', messages: memory, sentence: saved },
      { name: 'Northwind follow-up', messages: deal, sentence: success },
      { name: 'MemoryWrite weekly report', messages: weekly, sentence: success, label: memoryLabel },
      { name: 'mcp__acme-crm__close_deal close deal', messages: deal, sentence: success, label: crmLabel },
    ])('records one readable completion for $name', ({ name, messages, sentence, label }) => {
      const run = execution('completed');
      run.result = buildCronAgentActionResult(
        { agentType: 'default', prompt: name }, {}, run.sessionId!, '', false, false, undefined, { messages },
      );
      notifyCronAgentExecution({ ...definition, name }, run, new CronFailureNoticeGate());
      const records = notificationService.getRecentNotifications();
      expect(records).toHaveLength(1);
      const [{ type, title, body }] = records;
      console.log('[completion]', JSON.stringify({ lang, name, type, title, body }));
      expect(type).toBe('task_complete');
      expect(`${title} ${body}`).not.toMatch(/mcp__|close_deal|MemoryWrite/i);
      expect(title.startsWith(prefix)).toBe(true);
      expect(title).toContain(label ?? name);
      expect(body).toBe(`${sentence} ${duration}`);
    });

    it('uses the localized success fallback', () => {
      notifyCronAgentExecution(definition, execution('completed'), new CronFailureNoticeGate());
      expect(notificationService.getRecentNotifications().at(-1)?.body).toBe(`${success} ${duration}`);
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

  it.each([
    [
      'identity_changed',
      'zh',
      '定时任务失败：项目文件夹“notes-proj”已被替换，请重新选择并确认。',
      '连续失败 5 次已自动停用。最后错误：项目文件夹“notes-proj”已被替换，请重新选择并确认。可在「自动化 → 自动化任务」重新启用。',
    ],
    [
      'source_missing',
      'zh',
      '定时任务失败：找不到项目文件夹“notes-proj”。它可能已被移动或删除。',
      '连续失败 5 次已自动停用。最后错误：找不到项目文件夹“notes-proj”。它可能已被移动或删除。可在「自动化 → 自动化任务」重新启用。',
    ],
    [
      'not_trusted',
      'zh',
      '定时任务失败：项目文件夹“notes-proj”尚未获得信任，请在「编辑空间」中确认。',
      '连续失败 5 次已自动停用。最后错误：项目文件夹“notes-proj”尚未获得信任，请在「编辑空间」中确认。可在「自动化 → 自动化任务」重新启用。',
    ],
    [
      'identity_changed',
      'en',
      'Scheduled task failed: Project folder “notes-proj” has been replaced. Re-select and confirm it.',
      'The task was disabled after 5 consecutive failures. Re-enable it under Automations → Automation tasks. Last error: Project folder “notes-proj” has been replaced. Re-select and confirm it.',
    ],
    [
      'source_missing',
      'en',
      'Scheduled task failed: Cannot find project folder “notes-proj”. It may have been moved or deleted.',
      'The task was disabled after 5 consecutive failures. Re-enable it under Automations → Automation tasks. Last error: Cannot find project folder “notes-proj”. It may have been moved or deleted.',
    ],
    [
      'not_trusted',
      'en',
      'Scheduled task failed: Project folder “notes-proj” is not trusted. Confirm it in “Edit space”.',
      'The task was disabled after 5 consecutive failures. Re-enable it under Automations → Automation tasks. Last error: Project folder “notes-proj” is not trusted. Confirm it in “Edit space”.',
    ],
  ] as const)('project_trust (%s, %s): broadcasts trustKind/folderName and names the folder in host & disabled notices', (trustKind, lang, expectedSummary, expectedDisabled) => {
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    vi.mocked(broadcastToRenderer).mockClear();
    language.value = lang;
    const storedError = cronFailureSourceText(new ProjectSourceTrustError(trustKind, '/Users/someone/work/notes-proj'));

    notifyCronAgentExecution(definition, execution('failed', { error: storedError }), new CronFailureNoticeGate());
    const broadcastCall = vi.mocked(broadcastToRenderer).mock.calls.find(([ch]) => ch === IPC_CHANNELS.NOTIFICATION_SHOW);
    expect(broadcastCall).toBeTruthy();
    const event = broadcastCall![1] as NotificationShowEvent;
    expect(event.code).toBe('CRON_FAILURE');
    expect(event.failureKind).toBe('project_trust');
    expect(event.trustKind).toBe(trustKind);
    expect(event.folderName).toBe('notes-proj');
    expect(event.body).toContain(expectedSummary);
    expect(event.body).not.toMatch(/\/Users\/|Project Source|PROJECT_SOURCE_TRUST/);

    notifyCronJobDisabled(definition, execution('failed', { error: storedError }), 'consecutive');
    const disabledBody = notificationService.getRecentNotifications().at(-1)?.body ?? '';
    expect(disabledBody).toContain(expectedDisabled);
    expect(disabledBody).not.toMatch(/\/Users\/|Project Source|PROJECT_SOURCE_TRUST/);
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
