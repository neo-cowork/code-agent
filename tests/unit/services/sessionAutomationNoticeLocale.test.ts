// 自动化通告与侧栏摘要跟随界面语言：全部从公开入口进——
// recordCronAutomationCreated / recordCronAutomationExecution / recordCronAutomationArchived、
// getSessionAutomationService().recordCreated / recordEvent / summarizeSessions、withRoleWakeAutomation、
// LoopController.start、settleCronRunLimit、recordCronConnectorLost。
// 界面语言走真的 getHostUiLocale()，只把 ConfigService 的 ui.language 换成可控值。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { CronJobDefinition, CronJobExecution } from '../../../src/shared/contract/cron';
import type { Message, SessionAutomationStatus } from '../../../src/shared/contract';
import { applySchema } from '../../../src/host/services/core/database/schema';
import type { Logger } from '../../../src/host/services/core/database/schemaHelpers';

const state = vi.hoisted(() => ({
  db: null as import('better-sqlite3').Database | null,
  language: 'zh' as string,
  sessionStatus: 'idle' as string,
  messages: [] as Array<{ sessionId: string; message: Message }>,
  ledgerWrites: [] as unknown[],
  systemNotifications: [] as unknown[],
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: state.language } }) }),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => state.db, getSession: () => null }),
}));

vi.mock('../../../src/host/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/platform')>(),
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (sessionId: string, message: Message) => {
      state.messages.push({ sessionId, message });
    },
    getSession: async () => ({ messages: [{ id: 'reply-1', role: 'assistant', content: 'Build is green.', timestamp: 2 }] }),
  }),
}));

vi.mock('../../../src/host/task/backgroundTaskLedger', () => ({
  getBackgroundTaskLedger: () => ({
    upsertTask: (task: unknown) => { state.ledgerWrites.push(task); },
    queueNotification: (notification: unknown) => { state.ledgerWrites.push(notification); },
  }),
}));

vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: new Proxy({}, {
    get: () => (payload: unknown) => { state.systemNotifications.push(payload); },
  }),
}));

vi.mock('../../../src/host/services/infra/logger', () => {
  const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };
  return { logger, createLogger: () => logger };
});

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    getSessionState: () => ({ status: state.sessionStatus }),
    startTask: async () => undefined,
    getOrCreateCurrentOrchestrator: () => ({ sendMessage: async () => undefined }),
  }),
}));

import {
  formatCronScheduleLabel,
  recordCronAutomationArchived,
  recordCronAutomationCreated,
  recordCronAutomationExecution,
} from '../../../src/host/cron/cronAutomationBridge';
import { getSessionAutomationService } from '../../../src/host/services/sessionAutomation';
import { withRoleWakeAutomation } from '../../../src/host/services/roleAssets/roleWakeAutomation';
import { LoopController } from '../../../src/host/loop/loopController';
import { resetLoopDurableLedger } from '../../../src/host/loop/loopDurableLedger';
import { settleCronRunLimit } from '../../../src/host/cron/cronRunLimit';
import { recordCronConnectorLost } from '../../../src/host/cron/cronConnectorLost';

const HAN = /[一-鿿]/;
const NOW = Date.parse('2026-06-18T02:00:00.000Z');
const NEXT_RUN = NOW + 9 * 60 * 60_000 - 1;
const SOURCE = 'source-session';
const RESULT = 'result-session';

const dateText = (locale: 'zh' | 'en', ts: number) => new Date(ts).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

const cronDef = (over: Partial<CronJobDefinition> = {}): CronJobDefinition => ({
  id: 'job-notes',
  runsOn: 'local',
  name: 'Daily notes digest',
  scheduleType: 'cron',
  schedule: { type: 'cron', expression: '0 8 * * *' },
  action: { type: 'agent', agentType: 'default', prompt: 'Summarize notes.txt into 3 key points' },
  metadata: { sourceSessionId: SOURCE },
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
  nextRunAt: NEXT_RUN,
  ...over,
});

const execution = (over: Partial<CronJobExecution> = {}): CronJobExecution => ({
  id: 'exec-1',
  jobId: 'job-notes',
  status: 'completed',
  scheduledAt: NOW,
  startedAt: NOW,
  completedAt: NOW,
  ...over,
} as CronJobExecution);

const identityRuntime = (definition: CronJobDefinition) => definition;
const contents = () => state.messages.map((entry) => entry.message.content as string);
const messageById = (id: string) => state.messages.find((entry) => entry.message.id === id)?.message;
const messageByEvent = (event: string, sourceRefId?: string) => state.messages.find((entry) => {
  const automation = entry.message.metadata?.automation;
  return automation?.event === event && (!sourceRefId || automation.sourceRefId === sourceRefId);
})?.message;

// 宿主在两种界面语言下写入的自动化通告。
const EXPECTED = {
  zh: {
    creationHeading: '自动化已创建：Daily notes digest',
    nextRunLine: `下次运行：${dateText('zh', NEXT_RUN)}`,
    activeAtCreation: '创建时状态：已启用',
    pausedAtCreation: '创建时状态：已暂停',
    everyFrequency: '频率：每 3 小时',
    oneShotCompleted: '自动化已完成：Daily notes digest\n定时任务已完成。\n结果在单独的会话里。',
    created: `自动化已创建：Daily notes digest\n频率：每天 08:00\n下次运行：${dateText('zh', NEXT_RUN)}\n创建时状态：已启用`,
    cadence: '每天 08:00',
    completed: `自动化已完成：Daily notes digest\n定时任务已完成。\n结果在单独的会话里。\n下次运行：${dateText('zh', NEXT_RUN)}`,
    failed: `自动化失败：Daily notes digest\n错误：model request timed out\n下次运行：${dateText('zh', NEXT_RUN)}`,
    skipped: `自动化已跳过：Daily notes digest\n当前触发被跳过。\n下次运行：${dateText('zh', NEXT_RUN)}`,
    deleted: '自动化已停止：Daily notes digest\n定时任务已删除。',
    headings: {
      active: '自动化已启用：Nightly check',
      running: '自动化运行中：Nightly check',
      completed: '自动化已完成：Nightly check',
      pending_review: '自动化待过目：Nightly check',
      failed: '自动化失败：Nightly check',
      paused: '自动化已暂停：Nightly check',
      cancelled: '自动化已停止：Nightly check',
      skipped: '自动化已跳过：Nightly check',
      archived: '自动化已归档：Nightly check',
    } as Record<SessionAutomationStatus, string>,
    stageReady: '阶段已就绪：Nightly check\n下一步：已发送交接提示词「Continue review」',
    stageReadyUntitled: '阶段已就绪：Nightly check\n下一步：已发送交接提示词',
    busyHandoff: '下一步已就绪，但当前会话正忙，未自动执行。可在空闲后手动发送：\nRead the result and continue.',
    remaining: { now: '现在', minutes: '5 分', hours: '9 小时', days: '2 天' },
    activeCount: '2 个',
    running: '运行中',
    tooltip: `Daily notes digest · 已启用 · ${dateText('zh', NEXT_RUN)}\nHourly sync · 已暂停 · 每 3 小时`,
    every: '每 3 小时',
    once: '一次性',
    customExpression: '自定义时间 · 0 9 1,15 * *',
    asConfigured: '按配置',
    wakeAfterTask: '任务完成后唤醒',
    wakeScheduled: '定时醒来',
    wakeSilent: '自动化已跳过：Analyst wake\n巡检无需行动。\n结果在单独的会话里。',
    wakeFallback: '自动化已完成：Analyst wake\n[report] 角色醒来产出了新内容\n结果在单独的会话里。',
    loopCreated: '自动化已创建：循环 · check the build\n频率：自定步调\n创建时状态：运行中',
    loopCompleted: '自动化已完成：循环 · check the build\n已完成 1 轮\n下一步：已发送交接提示词「循环完成后继续」',
    loopTitle: '循环 · check the build',
    loopTurns: ['0 轮', '1 轮'],
    loopSummary: '已完成 1 轮',
    maxRuns: '自动化已完成：Daily notes digest\n已达运行次数上限（1 次），任务已自动停用。可在「自动化中心 → 定时任务」重新启用，重新启用后计数清零。',
    connectorLost: `自动化待过目：Daily notes digest\n今天的定时运行没能读取「飞书」：它当前未登录。请在聊天或设置里重新连接后再运行。\n下次运行：${dateText('zh', NEXT_RUN)}`,
  },
  en: {
    creationHeading: 'Automation created: Daily notes digest',
    nextRunLine: `Next run: ${dateText('en', NEXT_RUN)}`,
    activeAtCreation: 'Status at creation: Active',
    pausedAtCreation: 'Status at creation: Paused',
    everyFrequency: 'Frequency: Every 3 hours',
    oneShotCompleted: 'Automation completed: Daily notes digest\nThe scheduled task finished.\nThe result is in a separate conversation.',
    created: `Automation created: Daily notes digest\nFrequency: Daily at 08:00\nNext run: ${dateText('en', NEXT_RUN)}\nStatus at creation: Active`,
    cadence: 'Daily at 08:00',
    completed: `Automation completed: Daily notes digest\nThe scheduled task finished.\nThe result is in a separate conversation.\nNext run: ${dateText('en', NEXT_RUN)}`,
    failed: `Automation failed: Daily notes digest\nError: model request timed out\nNext run: ${dateText('en', NEXT_RUN)}`,
    skipped: `Automation skipped: Daily notes digest\nThis run was skipped.\nNext run: ${dateText('en', NEXT_RUN)}`,
    deleted: 'Automation stopped: Daily notes digest\nThe scheduled task was deleted.',
    headings: {
      active: 'Automation active: Nightly check',
      running: 'Automation running: Nightly check',
      completed: 'Automation completed: Nightly check',
      pending_review: 'Automation needs review: Nightly check',
      failed: 'Automation failed: Nightly check',
      paused: 'Automation paused: Nightly check',
      cancelled: 'Automation stopped: Nightly check',
      skipped: 'Automation skipped: Nightly check',
      archived: 'Automation archived: Nightly check',
    } as Record<SessionAutomationStatus, string>,
    stageReady: 'Stage ready: Nightly check\nNext step: handoff prompt sent (“Continue review”)',
    stageReadyUntitled: 'Stage ready: Nightly check\nNext step: handoff prompt sent',
    busyHandoff: 'The next step is ready, but this conversation is busy, so it was not run automatically. Send this when you are free:\nRead the result and continue.',
    remaining: { now: 'now', minutes: '5 min', hours: '9 h', days: '2 d' },
    activeCount: '2 automations',
    running: 'Running',
    tooltip: `Daily notes digest · Active · ${dateText('en', NEXT_RUN)}\nHourly sync · Paused · Every 3 hours`,
    every: 'Every 3 hours',
    once: 'One-time',
    customExpression: 'Custom schedule · 0 9 1,15 * *',
    asConfigured: 'As configured',
    wakeAfterTask: 'Wakes after a task finishes',
    wakeScheduled: 'Scheduled wake-up',
    wakeSilent: 'Automation skipped: Analyst wake\nNo action was needed.\nThe result is in a separate conversation.',
    wakeFallback: 'Automation completed: Analyst wake\n[report] The role wake produced new content\nThe result is in a separate conversation.',
    loopCreated: 'Automation created: Loop · check the build\nFrequency: Self-paced\nStatus at creation: Running',
    loopCompleted: 'Automation completed: Loop · check the build\nCompleted 1 turn\nNext step: handoff prompt sent (“Continue after the loop finishes”)',
    loopTitle: 'Loop · check the build',
    loopTurns: ['0 turns', '1 turn'],
    loopSummary: 'Completed 1 turn',
    maxRuns: 'Automation completed: Daily notes digest\nRun limit reached (1 run), so the task was turned off. Turn it back on in Automations → Automation tasks; the count restarts from zero.',
    connectorLost: `Automation needs review: Daily notes digest\nToday's scheduled run could not read “Feishu”: it is signed out. Reconnect it in chat or Settings, then run again.\nNext run: ${dateText('en', NEXT_RUN)}`,
  },
} as const;

describe.each(['zh', 'en'] as const)('automation notices follow ui.language=%s', (locale) => {
  const expected = EXPECTED[locale];
  const service = getSessionAutomationService();

  beforeEach(() => {
    state.language = locale;
    state.sessionStatus = 'idle';
    state.messages = [];
    state.ledgerWrites = [];
    state.systemNotifications = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    state.db = new Database(':memory:');
    state.db.pragma('foreign_keys = ON');
    applySchema(state.db, { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger);
    for (const id of [SOURCE, RESULT]) {
      state.db.prepare(`
        INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(id, id, 'test', 'test', NOW, NOW);
    }
  });

  afterEach(() => {
    // en 下这份文件里写出去的每条通告、每个频率标签都不许带汉字（标题、错误、提示词都是 ASCII）。
    if (locale === 'en') {
      for (const content of contents()) expect(content).not.toMatch(HAN);
      const rows = state.db?.prepare('SELECT cadence_label FROM session_automations').all() as Array<{ cadence_label: string | null }>;
      for (const row of rows) expect(row.cadence_label ?? '').not.toMatch(HAN);
      expect(JSON.stringify([state.ledgerWrites, state.systemNotifications])).not.toMatch(HAN);
    }
    state.db?.close();
    state.db = null;
    vi.useRealTimers();
  });

  it('cron creation receipt written by recordCronAutomationCreated', async () => {
    await recordCronAutomationCreated(cronDef(), identityRuntime);

    const message = messageById('automation:created:cron:job-notes');
    expect(message?.content).toBe(expected.created);
    expect(message?.metadata?.automation?.cadenceLabel).toBe(expected.cadence);
    expect(service.getById('cron:job-notes')?.cadenceLabel).toBe(expected.cadence);
    console.log(`[automation-notice ${locale}] created`, JSON.stringify(message?.content));
  });

  const oneShot = () => cronDef({ scheduleType: 'at', schedule: { type: 'at', datetime: NEXT_RUN } });

  it('direct recordCreated writes the scheduled time and active status for a one-shot', async () => {
    await service.recordCreated({
      id: 'cron:job-notes', sourceSessionId: SOURCE, type: 'cron', status: 'active', title: 'Daily notes digest',
      sourceRefId: 'job-notes', nextRunAt: NEXT_RUN, cadenceLabel: dateText(locale, NEXT_RUN),
      config: { scheduleType: 'at' },
    });

    expect(messageById('automation:created:cron:job-notes')?.content)
      .toBe([expected.creationHeading, expected.nextRunLine, expected.activeAtCreation].join('\n'));
  });

  it('a disabled one-shot records paused at creation', async () => {
    await recordCronAutomationCreated({ ...oneShot(), enabled: false, nextRunAt: undefined }, identityRuntime);

    expect(messageById('automation:created:cron:job-notes')?.content)
      .toBe([expected.creationHeading, expected.pausedAtCreation].join('\n'));
    expect(service.getById('cron:job-notes')?.status).toBe('paused');
  });

  it('an interval receipt includes both its frequency and scheduled run time', async () => {
    await recordCronAutomationCreated(cronDef({
      scheduleType: 'every', schedule: { type: 'every', interval: 3, unit: 'hours' },
    }), identityRuntime);

    expect(messageById('automation:created:cron:job-notes')?.content)
      .toBe([expected.creationHeading, expected.everyFrequency, expected.nextRunLine, expected.activeAtCreation].join('\n'));
  });

  it('one-shot completion appends a separate notice and preserves the creation snapshot', async () => {
    const job = oneShot();
    await recordCronAutomationCreated(job, identityRuntime);
    const creation = structuredClone(state.messages[0]);
    expect(creation?.message.content)
      .toBe([expected.creationHeading, expected.nextRunLine, expected.activeAtCreation].join('\n'));

    await recordCronAutomationExecution(
      job,
      execution({ sessionId: RESULT, scheduledAt: NEXT_RUN, startedAt: NEXT_RUN, completedAt: NEXT_RUN }),
      () => ({ ...job, enabled: false, nextRunAt: undefined }),
    );

    expect(state.messages).toHaveLength(2);
    expect(state.messages[0]).toEqual(creation);
    expect(state.messages[1]).toMatchObject({
      sessionId: SOURCE,
      message: { id: 'automation:execution:exec-1', content: expected.oneShotCompleted },
    });
    expect(service.getById('cron:job-notes')?.status).toBe('pending_review');
  });

  it('cron run events: completed, failed, skipped and deleted', async () => {
    await recordCronAutomationCreated(cronDef(), identityRuntime);
    state.messages = [];

    await recordCronAutomationExecution(cronDef(), execution({ id: 'exec-ok', sessionId: RESULT }), identityRuntime);
    expect(messageById('automation:execution:exec-ok')?.content).toBe(expected.completed);

    await recordCronAutomationExecution(
      cronDef(),
      execution({ id: 'exec-failed', status: 'failed', error: 'model request timed out' }),
      identityRuntime,
    );
    expect(messageById('automation:execution:exec-failed')?.content).toBe(expected.failed);

    await recordCronAutomationExecution(cronDef(), execution({ id: 'exec-skip', result: { skipped: true } }), identityRuntime);
    expect(messageById('automation:execution:exec-skip')?.content).toBe(expected.skipped);

    await recordCronAutomationArchived(cronDef());
    expect(messageById('automation:cancelled:job-notes')?.content).toBe(expected.deleted);
    console.log(`[automation-notice ${locale}] events`, JSON.stringify(contents()));
  });

  it('every status word in the event heading', async () => {
    await service.recordCreated({
      id: 'loop:nightly', sourceSessionId: SOURCE, type: 'loop', status: 'running', title: 'Nightly check', sourceRefId: 'nightly',
    });
    for (const status of Object.keys(expected.headings) as SessionAutomationStatus[]) {
      await service.recordEvent({
        automationId: 'loop:nightly', event: 'completed', status, recordStatus: 'paused', eventId: `status:${status}`,
      });
      expect(messageById(`automation:status:${status}`)?.content.split('\n')[0]).toBe(expected.headings[status]);
    }
  });

  it.each([
    ['Continue review', 'stageReady'],
    [undefined, 'stageReadyUntitled'],
  ] as const)('stage-ready notice and busy handoff (next stage title: %s)', async (title, key) => {
    state.sessionStatus = 'running';
    const prompt = 'Read the result and continue.';
    service.upsert({
      id: 'loop:nightly', sourceSessionId: SOURCE, type: 'loop', status: 'running', title: 'Nightly check', sourceRefId: 'nightly',
      config: { handoffPrompt: prompt, nextStage: { prompt, ...(title ? { title } : {}) } },
    });

    await service.recordEvent({ automationId: 'loop:nightly', event: 'stage_ready', status: 'completed', eventId: 'stage-1' });

    expect(messageById('automation:stage-1')?.content).toBe(expected[key]);
    await vi.waitFor(() => expect(state.messages).toHaveLength(2));
    expect(state.messages[1].message.id).toMatch(/^automation:handoff:stage-1:loop:nightly:/);
    expect(state.messages[1].message.content).toBe(expected.busyHandoff);
  });

  it('sidebar chip label and tooltip from summarizeSessions', () => {
    const summaryLabel = () => service.summarizeSessions([SOURCE])[SOURCE].label;
    const base = { sourceSessionId: SOURCE, type: 'cron', status: 'active' } as const;

    service.upsert({ ...base, id: 'cron:job-notes', title: 'Daily notes digest', sourceRefId: 'job-notes', nextRunAt: NEXT_RUN });
    expect(summaryLabel()).toBe(expected.remaining.hours);
    service.upsert({ ...base, id: 'cron:job-notes', title: 'Daily notes digest', sourceRefId: 'job-notes', nextRunAt: NOW + 5 * 60_000 });
    expect(summaryLabel()).toBe(expected.remaining.minutes);
    service.upsert({ ...base, id: 'cron:job-notes', title: 'Daily notes digest', sourceRefId: 'job-notes', nextRunAt: NOW + 47 * 60 * 60_000 });
    expect(summaryLabel()).toBe(expected.remaining.days);
    service.upsert({ ...base, id: 'cron:job-notes', title: 'Daily notes digest', sourceRefId: 'job-notes', nextRunAt: NOW - 1 });
    expect(summaryLabel()).toBe(expected.remaining.now);

    service.upsert({ ...base, id: 'cron:job-notes', title: 'Daily notes digest', sourceRefId: 'job-notes', nextRunAt: NEXT_RUN });
    service.upsert({
      ...base, id: 'cron:job-sync', status: 'paused', title: 'Hourly sync', sourceRefId: 'job-sync',
      cadenceLabel: formatCronScheduleLabel({ type: 'every', interval: 3, unit: 'hours' }),
    });
    const summary = service.summarizeSessions([SOURCE])[SOURCE];
    expect(summary.label).toBe(expected.activeCount);
    expect(summary.tooltip).toBe(expected.tooltip);
    if (locale === 'en') expect(`${summary.label}\n${summary.tooltip}`).not.toMatch(HAN);
    console.log(`[automation-notice ${locale}] summary`, JSON.stringify({ label: summary.label, tooltip: summary.tooltip }));

    service.upsert({ ...base, id: 'cron:job-sync', status: 'running', title: 'Hourly sync', sourceRefId: 'job-sync' });
    expect(summaryLabel()).toBe(expected.running);
  });

  it('cadence labels from cron schedules and role wakes', async () => {
    expect(formatCronScheduleLabel({ type: 'every', interval: 3, unit: 'hours' })).toBe(expected.every);
    expect(formatCronScheduleLabel({ type: 'at', datetime: 'not-a-date' })).toBe(expected.once);
    expect(formatCronScheduleLabel({ type: 'at', datetime: NEXT_RUN })).toBe(dateText(locale, NEXT_RUN));
    expect(formatCronScheduleLabel({ type: 'cron', expression: '0 9 1,15 * *' })).toBe(expected.customExpression);
    expect(formatCronScheduleLabel({ type: 'webhook' } as never)).toBe(expected.asConfigured);

    for (const [trigger, label] of [['event', expected.wakeAfterTask], ['cadence', expected.wakeScheduled]] as const) {
      const sessionId = `wake-${trigger}`;
      state.db?.prepare(`
        INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(sessionId, sessionId, 'test', 'test', NOW, NOW);
      await withRoleWakeAutomation(
        { sessionId, roleId: 'analyst', trigger, title: 'Analyst wake', sourceSessionId: SOURCE },
        async () => ({ roleId: 'analyst', trigger, status: 'completed', decision: 'report', sessionId, summary: 'Weekly numbers are ready.' }),
      );
      const created = state.messages.find((entry) => entry.message.metadata?.automation?.resultSessionId === sessionId
        && entry.message.metadata.automation.event === 'created')?.message;
      expect(created?.metadata?.automation?.cadenceLabel).toBe(label);
      expect(created?.content.split('\n')[1]).toBe(locale === 'en' ? `Frequency: ${label}` : `频率：${label}`);
    }
  });

  it('role-wake summaries written by the host: silent wake and empty report', async () => {
    const wake = async (sessionId: string, decision: 'silence' | 'report') => {
      state.db?.prepare(`
        INSERT INTO sessions (id, title, model_provider, model_name, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(sessionId, sessionId, 'test', 'test', NOW, NOW);
      await withRoleWakeAutomation(
        { sessionId, roleId: 'analyst', trigger: 'cadence', title: 'Analyst wake', sourceSessionId: SOURCE },
        async () => ({ roleId: 'analyst', trigger: 'cadence', status: 'completed', decision, sessionId }),
      );
    };

    await wake('wake-silent', 'silence');
    expect(messageByEvent('skipped', 'wake-silent')?.content).toBe(expected.wakeSilent);
    await wake('wake-report', 'report');
    expect(messageByEvent('completed', 'wake-report')?.content).toBe(expected.wakeFallback);
  });

  it('loop notices from LoopController.start: title, turn summary and next-stage title', async () => {
    resetLoopDurableLedger();
    const controller = new LoopController();
    const run = await controller.start({
      sessionId: SOURCE, prompt: 'check the build', maxTurns: 1, handoffPrompt: 'Summarize the loop result.',
    });
    await vi.waitFor(() => expect(messageByEvent('completed', run.id)).toBeDefined());

    expect(messageByEvent('created', run.id)?.content).toBe(expected.loopCreated);
    expect(messageByEvent('completed', run.id)?.content).toBe(expected.loopCompleted);
    const ledger = JSON.stringify(state.ledgerWrites);
    expect(ledger).toContain(JSON.stringify(expected.loopTitle));
    for (const label of expected.loopTurns) expect(ledger).toContain(JSON.stringify(label));
    expect(JSON.stringify(state.systemNotifications)).toContain(JSON.stringify(expected.loopSummary));
  });

  it('run-limit and connector-lost summaries written into the notice', async () => {
    const job = cronDef({ maxRuns: 1, runCount: 0 });
    await recordCronAutomationCreated(job, identityRuntime);

    await recordCronConnectorLost(job, ['feishu'], () => NOW + (locale === 'en' ? 2 : 0) * 86_400_000);
    expect(state.messages.find((entry) => entry.message.id.startsWith('automation:connector_lost:feishu:'))?.message.content)
      .toBe(expected.connectorLost);

    const disabled = await settleCronRunLimit(job.id, execution({ id: 'exec-limit', retryAttempt: 0 }), false, {
      getDefinition: () => job,
      updateJob: async () => job,
    });
    expect(disabled).toBe(true);
    expect(messageById('automation:max_runs:job-notes')?.content).toBe(expected.maxRuns);
  });
});
