// 预算窗口暂存队列落盘：退出（dispose）/ 崩溃（无 dispose）后，下次启动补发一条汇总。
// 全部走生产入口 notificationService；「重启」= resetModules 后在同一数据目录上重新 import。
import type { CronJobDefinition, CronJobExecution } from '../../../../src/shared/contract/cron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTIFICATION_BUDGET } from '../../../../src/shared/constants';

const state = vi.hoisted(() => ({ dir: '', language: 'en', warn: vi.fn(), info: vi.fn() }));

vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer: vi.fn(),
  getUserDataPath: () => state.dir,
}));
vi.mock('../../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: state.info, warn: state.warn, error: vi.fn() }),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: state.language } }) }),
}));

type Svc = typeof import('../../../../src/host/services/infra/notificationService').notificationService;

async function boot(): Promise<Svc> {
  vi.resetModules();
  return (await import('../../../../src/host/services/infra/notificationService')).notificationService;
}

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => ({ prepare: () => ({ get: () => undefined }) }) }),
}));

let service: Svc;
let cron: typeof import('../../../../src/host/cron/cronFailurePolicy');
const file = () => path.join(state.dir, NOTIFICATION_BUDGET.HELD_FILE_NAME);

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
  state.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
  service = await boot();
  cron = await import('../../../../src/host/cron/cronFailurePolicy');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  fs.rmSync(state.dir, { recursive: true, force: true });
});

function job(name: string, incomplete = false) {
  cron.notifyCronAgentExecution(
    { id: name, name, action: { type: 'agent', agentType: 'default', prompt: 'Check' } } as CronJobDefinition,
    { id: name, jobId: name, sessionId: name, status: incomplete ? 'incomplete' : 'completed',
      scheduledAt: 0, retryAttempt: 0 } as CronJobExecution,
    new cron.CronFailureNoticeGate(),
  );
}

function check(title: string, body: string) {
  const entry = service.getRecentNotifications().at(-1);
  console.log(JSON.stringify({ title: entry?.title, body: entry?.body, sessions: entry?.sessionIds }));
  expect(entry).toMatchObject({ title, body, delivery: 'dry_run' });
}

describe.each(['en', 'zh'])('switch to %s', target => {
  const en = target === 'en';
  const title = en ? 'Task completed - [Schedule] 周报' : '任务完成 - [定时] 周报';
  const summary = en ? 'Scheduled task completed' : '定时任务已完成';
  const six = en ? '6 more notifications' : '另有 6 条通知';
  const overflow = en ? '3 notifications (3 more not shown):' : '列出 3 条通知（另有 3 条未列出）：';

  beforeEach(() => {
    state.language = en ? 'zh' : 'en';
    service.notifyPlugin({ title: 'Start', body: '' });
  });

  function flush() {
    state.language = target;
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
  }

  it.each(['single window', 'digest window', 'single replay', 'digest replay'])('%s', async variant => {
    job('周报');
    const digest = variant.startsWith('digest');
    if (digest) service.notifyTaskResuming({ sessionId: 'b', sessionTitle: 'Plan', autoResumeCount: 1 });
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).items).toHaveLength(digest ? 2 : 1);
    state.language = target;
    if (variant.endsWith('replay')) {
      service = await boot();
      service.replayPersistedHeld();
    } else flush();
    expect(fs.existsSync(file())).toBe(false);
    if (digest) check(en ? '2 more notifications' : '另有 2 条通知', en
      ? '2 notifications:\nTask completed - [Schedule] 周报\nTask resuming - Plan'
      : '共 2 条通知：\n任务完成 - [定时] 周报\n任务正在继续 - Plan');
    else check(title, summary);
  });

  it('renders unfinished host copy', () => {
    job('周报', true);
    flush();
    check(en ? 'Task incomplete - [Schedule] 周报' : '任务未完成 - [定时] 周报',
      en ? 'Scheduled task did not finish.' : '定时任务未完成。');
  });

  it('preserves a model summary and localizes duration', () => {
    service.notifyTaskComplete({ sessionId: 'notes', sessionTitle: 'Notes', summary: '已写好', duration: 2000, toolsUsed: [] });
    flush();
    check(en ? 'Task completed - Notes' : '任务完成 - Notes', en ? '已写好 Duration: 2 sec' : '已写好 耗时: 2 秒');
  });

  it('keeps plugin text unchanged', () => {
    service.notifyPlugin({ title: '更新', body: 'New report' });
    flush();
    check('更新', 'New report');
  });

  it('localizes role wake fallback copy', () => {
    service.notifyRoleWakeOutput({ sessionId: 'role', title: 'Notes', body: '[goal:met]', roleId: 'writer' });
    flush();
    check('Notes', en ? 'The check is complete. Open the conversation to see the results.' : '巡检已完成，打开会话查看结果。');
  });

  it('localizes a held voice result', () => {
    service.notifyVoiceWorkSettled({ sessionId: 'voice', taskTitle: '会议', status: 'done' });
    flush();
    check(en ? 'Voice task completed - 会议' : '语音任务完成 - 会议',
      en ? 'This voice task finished after the call ended.' : '这件语音派出的任务在通话结束后完成了。');
  });

  it('deduplicates across a switch', () => {
    job('周报');
    state.language = target;
    job('周报');
    flush();
    check(title, summary);
    expect(service.getRecentNotifications()).toHaveLength(2);
  });

  it('six mixed results with unfinished last', () => {
    job('周报');
    service.notifyPlugin({ title: 'News', body: 'Hello' });
    service.notifyRoleWakeOutput({ sessionId: 'role', title: 'Plan', body: 'Notes', roleId: 'writer' });
    job('Report');
    service.notifyVoiceWorkSettled({ sessionId: 'voice', taskTitle: 'A', status: 'unverified' });
    job('月报', true);
    flush();
    check(six, [overflow, en ? 'Voice task ended · Needs checking - A' : '语音任务已结束 · 待核验 - A',
      en ? 'Task incomplete - [Schedule] 月报' : '任务未完成 - [定时] 月报', '周报'].join('\n'));
    expect(service.getRecentNotifications().at(-1)?.sessionIds).toEqual(['周报', 'role', 'Report', 'voice', '月报']);
  });

  it('six long scheduled names', () => {
    const names = ['华东区门店销售数据周度整理', '供应商合同到期情况逐项提醒', '新员工入职培训材料更新检查',
      '客户回访记录汇总与跟进建议', '办公用品库存盘点与补货清单', '年度财务审计工作计划与提醒'];
    names.forEach(name => job(name));
    flush();
    check(six, [overflow, ...names.slice(0, 3)].join('\n'));
  });

  it('counts clipped collisions', () => {
    for (const tail of ['A', 'B']) job('全'.repeat(20) + tail);
    flush();
    check(en ? '2 more notifications' : '另有 2 条通知',
      (en ? '1 notifications (1 more not shown):' : '列出 1 条通知（另有 1 条未列出）：') + '\n' + '全'.repeat(18) + '…');
  });

  it.each(['legacy', 'malformed'])('replays %s text', async kind => {
    const renderings = kind === 'legacy' ? undefined : { zh: null, en: { title: 'Wrong', body: 3 } };
    fs.writeFileSync(file(), JSON.stringify({ version: 1, items: [{ renderings, id: 'old', sessionId: 'old',
      intent: 'task_complete', type: 'task_complete', delivery: {}, title: '原题', body: 'Original' }] }));
    state.language = target;
    service = await boot();
    service.replayPersistedHeld();
    check('原题', 'Original');
  });
});

it.each([
  ['done', 'Voice task completed', 'This voice task finished after the call ended.'],
  ['unverified', 'Voice task ended · Needs checking', 'This voice task ended after the call but left no output. Please check the result yourself.'],
  ['failed', 'Voice task failed', 'This voice task failed after the call ended. Open the conversation to see why.'],
] as const)('English voice %s', (status, title, body) => {
  state.language = 'en';
  service.notifyVoiceWorkSettled({ sessionId: 'voice', taskTitle: '会议', status, detail: '中文原因' });
  check(title + ' - 会议', body);
});

// Keep producers and delivery real. Isolate session storage, automation and task bookkeeping.
vi.mock('../../../../src/host/services', async () => ({
  notificationService: (await import('../../../../src/host/services/infra/notificationService')).notificationService,
  getSessionManager: () => ({
    getSession: async () => ({ title: 'Notes', origin: { kind: 'cron' } }),
    getSessionTitle: () => 'Notes',
  }),
}));
vi.mock('../../../../src/host/lightMemory/failureJournal', () => import('../../../../src/host/lightMemory/normalizeErrorMessage'));
vi.mock('../../../../src/host/cron/cronPersistence', () => ({ loadCronExecutionsByJob: () => [] }));
vi.mock('../../../../src/host/services/roleAssets/wakeRunGuard', () => ({ isRoleWakeRunActive: () => false }));
vi.mock('../../../../src/host/session/backgroundSettlementHold', () => ({ holdBackgroundSessionOnMove: vi.fn() }));
vi.mock('../../../../src/host/services/commandCenter/browserTakeoverTaskHandoff', () => ({}));
vi.mock('../../../../src/host/app/applicationRunRegistry', () => ({ getConfiguredApplicationRunRegistry: () => null }));
vi.mock('../../../../src/host/task', () => ({}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({}));
vi.mock('../../../../src/host/loop/loopDurableLedger', () => ({ isLoopDurableArmed: () => false, getLoopDurableLedger: () => null }));
vi.mock('../../../../src/host/loop/loopOwnership', () => ({ captureLoopOwnerStamp: () => ({}) }));
vi.mock('../../../../src/host/loop/loopDurableParent', () => ({}));
vi.mock('../../../../src/host/task/backgroundTaskLedger', () => ({
  getBackgroundTaskLedger: () => ({ upsertTask: vi.fn(), queueNotification: vi.fn() }),
}));
vi.mock('../../../../src/host/services/sessionAutomation', () => ({
  getSessionAutomationService: () => ({ recordCreated: async () => {}, recordEvent: async () => {} }),
}));

it('replays loop, background, cron and voice results in one prioritized English digest', async () => {
  state.language = 'zh';
  service.notifyPlugin({ title: 'Start', body: '' });
  const { LoopController } = await import('../../../../src/host/loop/loopController');
  const { BackgroundTaskManager } = await import('../../../../src/host/session/backgroundTaskManager');
  const loop = new LoopController({
    getOrchestrator: () => ({ sendMessage: async () => {} }),
    readSession: async () => ({ messages: [] }),
  });
  const run = await loop.start({ sessionId: 'loop', prompt: '巡检', maxTurns: 1, durable: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(loop.get(run.id)?.status).toBe('completed');

  const background = new BackgroundTaskManager();
  expect(await background.moveToBackground('bg')).toBe(true);
  await background.markCompleted('bg');
  job('周报');
  service.notifyVoiceWorkSettled({ sessionId: 'voice', taskTitle: 'A', status: 'unverified' });
  job('月报', true);

  // The digest omits two titles and all summaries. Verify those at the persistence boundary.
  const { items } = JSON.parse(fs.readFileSync(file(), 'utf8'));
  expect(items.map((item: { renderings: { en: unknown } }) => item.renderings.en)).toEqual([
    { title: 'Task completed - Loop · 巡检', body: 'Completed 1 turn' },
    { title: 'Task completed - Notes', body: 'Task completed' },
    { title: 'Task completed - [Schedule] 周报', body: 'Scheduled task completed' },
    { title: 'Voice task ended · Needs checking - A',
      body: 'This voice task ended after the call but left no output. Please check the result yourself.' },
    { title: 'Task incomplete - [Schedule] 月报', body: 'Scheduled task did not finish.' },
  ]);

  state.language = 'en';
  service = await boot();
  service.replayPersistedHeld();
  check('5 more notifications', [
    '3 notifications (2 more not shown):',
    'Voice task ended · Needs checking - A',
    'Task incomplete - [Schedule] 月报',
    'Task completed - Loop · 巡检',
  ].join('\n'));
  expect(service.getRecentNotifications().at(-1)?.sessionIds).toEqual(['loop', 'bg', '周报', 'voice', '月报']);
  expect(fs.existsSync(file())).toBe(false);
});
