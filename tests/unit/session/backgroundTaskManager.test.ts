// N-BGPANEL-STOP-TERMINAL：后台任务终态行的宿主真源契约。
// FB-536/FB-518：完成/停止的行 3 秒自动消失、运行中的行没法停。现在终态行常驻列表
// 直到用户清除（dismissTerminal），Stop 走 AGENT_CANCEL → agent_cancelled →
// resolveBackgroundRunSettlement(interrupted) → markCompleted(USER_CANCELLED)。
// 这里用真 BackgroundTaskManager 钉三件事：
//   1. markCompleted/markFailed 后条目仍在（不再 3 秒自动删，也不排任何定时器）；
//   2. 用户停止的通知恰好一次（running-guard 挡掉重放/迟到收口）；
//   3. dismissTerminal 只清终态；终态残留条目再次 moveToBackground 重置回 running。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_TASK_CANCELLED, ROLE_PROACTIVITY, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../../src/shared/constants';
import { backgroundTaskFailureSummary } from '../../../src/shared/i18n/backgroundTaskFailureCopy';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { withWakeRunTimeout } from '../../../src/host/services/roleAssets/wakeRunGuard';
import type { BackgroundTaskUpdateEvent } from '../../../src/shared/contract/sessionState';

const sessionManagerState = vi.hoisted(() => ({
  getSession: vi.fn(),
  getSessionTitle: () => undefined,
}));

const locale = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/host/session/sessionTitleHostPrompt', () => ({ readUiLanguage: () => locale.language }));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: locale.language } }) }),
}));
vi.mock('../../../src/host/services/infra/notificationHeldStore', () => ({
  readHeldFile: () => [],
  writeHeldFile: () => undefined,
}));

const notifyState = vi.hoisted(() => ({
  notifyTaskComplete: vi.fn(),
  notifyNeedsInput: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManagerState,
  notificationService: notifyState,
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: {},
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/platform', () => ({
  AppWindow: class MockAppWindow {},
  broadcastToRenderer: vi.fn(),
}));

import {
  getBackgroundTaskManager,
  resetBackgroundTaskManager,
} from '../../../src/host/session/backgroundTaskManager';
import {
  closeBackgroundRunAtTerminal,
  settleBackgroundOnTaskComplete,
} from '../../../src/host/task/backgroundTaskTerminal';

async function backgroundSession(sessionId: string): Promise<void> {
  const moved = await getBackgroundTaskManager().moveToBackground(sessionId);
  expect(moved).toBe(true);
}

function collectUpdates(): BackgroundTaskUpdateEvent[] {
  const events: BackgroundTaskUpdateEvent[] = [];
  getBackgroundTaskManager().on('update', (event: BackgroundTaskUpdateEvent) => events.push(event));
  return events;
}

beforeEach(() => {
  resetBackgroundTaskManager();
  locale.language = 'zh';
  sessionManagerState.getSession.mockReset().mockResolvedValue({
    id: 'session-1',
    title: '长任务',
  });
  notifyState.notifyTaskComplete.mockClear();
});

afterEach(() => {
  resetBackgroundTaskManager();
});

describe('终态行常驻（不自动删除）', () => {
  it('markCompleted 后条目仍是 completed，不排定时器也不发 removed', async () => {
    vi.useFakeTimers();
    try {
      await backgroundSession('session-1');
      const events = collectUpdates();

      await getBackgroundTaskManager().markCompleted('session-1');

      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);

      const tasks = getBackgroundTaskManager().getAllTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].status).toBe('completed');
      expect(events.some((event) => event.type === 'removed')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('用户停止（USER_CANCELLED 收线）后条目仍是 completed 常驻', async () => {
    await backgroundSession('session-1');

    // Stop 的真实收线路径：agent_cancelled → settlement(interrupted)
    await closeBackgroundRunAtTerminal('session-1', 'agent_cancelled', new Map());

    const tasks = getBackgroundTaskManager().getAllTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('completed');
    expect(tasks[0].completionMessage).toBe(BACKGROUND_TASK_CANCELLED);
    expect(getBackgroundTaskManager().isTaskRunning('session-1')).toBe(false);
  });

  it('markFailed 后条目常驻（此前也不删，钉住防回归）', async () => {
    await backgroundSession('session-1');

    await getBackgroundTaskManager().markFailed('session-1', 'Provider auth failure');

    const tasks = getBackgroundTaskManager().getAllTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('failed');
  });
});

describe('role wake background completion owns no generic notification', () => {
  const wakeOrigin = { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG };
  const runAsWake = (body: () => Promise<void>) => withWakeRunTimeout(body, {
    roleId: '研究员', sessionId: 'session-1', phase: 'wake-run', timeoutMs: 60_000, cancel: () => undefined,
  });

  it.each(['task_complete', 'agent_complete'] as const)('%s inside the wake run settles the role panel without a competing notice', async (event) => {
    sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title: '研究员 · 主动巡检', origin: wakeOrigin });
    await backgroundSession('session-1');
    await runAsWake(async () => {
      if (event === 'task_complete') await settleBackgroundOnTaskComplete('session-1', 'session-1', { summary: '观察有新变化' });
      await closeBackgroundRunAtTerminal('session-1', 'agent_complete', new Map());
    });
    expect(getBackgroundTaskManager().getAllTasks()).toEqual([
      expect.objectContaining({ sessionId: 'session-1', status: 'completed', progress: 100 }),
    ]);
    expect(notifyState.notifyTaskComplete).not.toHaveBeenCalled();
  });

  it('a follow-up on the kept wake session (outside any wake run) still gets its completion notice', async () => {
    sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title: '研究员 · 主动巡检', origin: wakeOrigin });
    await runAsWake(async () => undefined);
    await backgroundSession('session-1');
    await closeBackgroundRunAtTerminal('session-1', 'agent_complete', new Map());
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1' }),
      expect.objectContaining({ force: true }),
    );
  });
});

describe('用户停止的通知恰好一次', () => {
  it('agent_cancelled 收线 → 一次「任务已停止」（force）；SSE 重放/迟到收口不再响', async () => {
    await backgroundSession('session-1');

    await closeBackgroundRunAtTerminal('session-1', 'agent_cancelled', new Map());
    // 重放的 agent_cancelled（SSE at-least-once）
    await closeBackgroundRunAtTerminal('session-1', 'agent_cancelled', new Map());
    // 迟到的 task_complete 收口
    await settleBackgroundOnTaskComplete('session-1', 'session-1', { summary: '周报已写好' });

    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1', summary: '任务已停止' }),
      expect.objectContaining({ force: true }),
    );
  });

  it('成功收口（task_complete）后 agent_cancelled 迟到：仍只响一次（完成文案）', async () => {
    await backgroundSession('session-1');

    await settleBackgroundOnTaskComplete('session-1', 'session-1', { summary: '周报已写好' });
    await closeBackgroundRunAtTerminal('session-1', 'agent_cancelled', new Map());

    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'session-1', summary: '周报已写好' }),
      expect.objectContaining({ force: true }),
    );
  });
});

describe('dismissTerminal（终态行手动清除）', () => {
  it('running 条目 no-op：不清除、不发 removed', async () => {
    await backgroundSession('session-1');
    const events = collectUpdates();

    expect(getBackgroundTaskManager().dismissTerminal('session-1')).toBe(false);

    expect(getBackgroundTaskManager().getAllTasks()).toHaveLength(1);
    expect(events.some((event) => event.type === 'removed')).toBe(false);
  });

  it('终态条目清除：条目消失并发 removed（completed 与 stopped 同形）', async () => {
    await backgroundSession('session-1');
    await closeBackgroundRunAtTerminal('session-1', 'agent_cancelled', new Map());
    const events = collectUpdates();

    expect(getBackgroundTaskManager().dismissTerminal('session-1')).toBe(true);

    expect(getBackgroundTaskManager().getAllTasks()).toHaveLength(0);
    expect(events.filter((event) => event.type === 'removed')).toHaveLength(1);
  });

  it('不在后台的会话 no-op', () => {
    expect(getBackgroundTaskManager().dismissTerminal('nope')).toBe(false);
  });
});

describe('终态残留条目再次转后台（重置回 running）', () => {
  it('同一会话停止后再次 moveToBackground：旧终态行被移除、新行 running，终态收线能重新生效', async () => {
    await backgroundSession('session-1');
    await closeBackgroundRunAtTerminal('session-1', 'agent_cancelled', new Map());
    const events = collectUpdates();

    await backgroundSession('session-1');

    const tasks = getBackgroundTaskManager().getAllTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('running');
    // 旧终态行先 removed（renderer 才不会因 added 去重把新行丢掉）
    expect(events.some((event) => event.type === 'removed')).toBe(true);
    expect(getBackgroundTaskManager().isTaskRunning('session-1')).toBe(true);

    // 新 run 的终态能再次收线（没有被旧终态条目挡住）
    await closeBackgroundRunAtTerminal('session-1', 'agent_complete', new Map());
    expect(getBackgroundTaskManager().getAllTasks()[0].status).toBe('completed');
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(2);
  });

  it('running 条目重复 moveToBackground 仍是 no-op（不重置计时）', async () => {
    await backgroundSession('session-1');
    const before = getBackgroundTaskManager().getAllTasks()[0];

    await backgroundSession('session-1');

    expect(getBackgroundTaskManager().getAllTasks()[0]).toBe(before);
  });
});


describe('background notification locale', () => {
  it.each([
    ['en', 'Weekly report', 'Task failed', 'Reached the maximum number of steps'],
    ['zh', '周报', '任务失败', '已达最大执行轮次'],
  ] as const)('delivers the %s max-steps failure title and reason', async (language, title, shell, reason) => {
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    notificationService.clearRecentNotifications();
    try {
      locale.language = language;
      sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title });
      notifyState.notifyTaskComplete.mockImplementationOnce((data, options) => notificationService.notifyTaskComplete(data, options));
      await backgroundSession('session-1');
      await getBackgroundTaskManager().markFailed('session-1', RUN_ERROR_CODE_MAX_ITERATIONS);

      const summary = backgroundTaskFailureSummary(language, 'maxIterations');
      expect(notifyState.notifyTaskComplete).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ succeeded: false, summary }),
        { force: true },
      );
      const notice = notificationService.getRecentNotifications().at(-1);
      expect(notice?.title).toBe(`${shell} - ${title}`);
      expect(notice?.body.startsWith(reason)).toBe(true);
    } finally {
      notificationService.clearRecentNotifications();
      vi.unstubAllEnvs();
    }
  });

  it('uses English for default completion and failure messages', async () => {
    locale.language = 'en';
    await backgroundSession('english-complete');
    await getBackgroundTaskManager().markCompleted('english-complete');
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Task completed' }), { force: true, userInitiated: true });
    await backgroundSession('english-failure');
    await getBackgroundTaskManager().markFailed('english-failure');
    expect(getBackgroundTaskManager().getAllTasks().find((task) => task.sessionId === 'english-failure')?.completionMessage).toBe('Task failed');
  });

  it.each([
    ['en', 'Weekly report', 'Task failed - Weekly report', 'Task failed: Access was refused — missing permission or a login'],
    ['zh', '周报', '任务失败 - 周报', '任务失败: 未认证或登录已过期'],
  ] as const)('delivers the %s Chinese auth failure without leaking Han script in English', async (language, title, expectedTitle, expectedBody) => {
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    notificationService.clearRecentNotifications();
    try {
      locale.language = language;
      sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title });
      notifyState.notifyTaskComplete.mockImplementationOnce((data, options) => notificationService.notifyTaskComplete(data, options));
      await backgroundSession('session-1');
      await getBackgroundTaskManager().markFailed('session-1', '未认证或登录已过期');

      const notice = notificationService.getRecentNotifications().at(-1);
      expect(notice?.title).toBe(expectedTitle);
      if (language === 'en') {
        expect(notice?.title).not.toMatch(/\p{Script=Han}/u);
        expect(notice?.body).not.toMatch(/\p{Script=Han}/u);
        expect(notice?.body).toContain('Access was refused');
      } else {
        expect(notice?.body.startsWith('任务失败: 未认证或登录已过期')).toBe(true);
      }
      expect(notice?.body).toBe(expectedBody);
    } finally {
      notificationService.clearRecentNotifications();
      vi.unstubAllEnvs();
    }
  });
});

describe('通知读实时会话标题（不吃 moveToBackground 时的快照）', () => {
  it('后台后改名 → markCompleted 通知与终态更新都带新标题', async () => {
    await backgroundSession('session-1');
    const events = collectUpdates();
    sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title: '服务合同要点' });

    await getBackgroundTaskManager().markCompleted('session-1');

    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(notifyState.notifyTaskComplete.mock.calls[0][0]).toMatchObject({ sessionTitle: '服务合同要点' });
    expect(events.find((e) => e.type === 'completed')?.task.title).toBe('服务合同要点');
  });

  it('后台后改名 → markFailed 通知带新标题；取不到会话时回落快照', async () => {
    await backgroundSession('session-1');
    sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title: '服务合同要点' });
    await getBackgroundTaskManager().markFailed('session-1', 'boom');
    expect(notifyState.notifyTaskComplete.mock.calls[0][0]).toMatchObject({ sessionTitle: '服务合同要点', succeeded: false });

    notifyState.notifyTaskComplete.mockClear();
    sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title: '长任务' });
    await backgroundSession('session-1');
    sessionManagerState.getSession.mockResolvedValue(null);
    await getBackgroundTaskManager().markFailed('session-1', 'boom');
    expect(notifyState.notifyTaskComplete.mock.calls[0][0]).toMatchObject({ sessionTitle: '长任务' });
  });

  it('并发重复收线仍只通知一次', async () => {
    await backgroundSession('session-1');
    await Promise.all([
      getBackgroundTaskManager().markCompleted('session-1'),
      getBackgroundTaskManager().markCompleted('session-1'),
    ]);
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
  });
});

describe('终态先落定、后读标题（读会话慢/卡住不拖收线）', () => {
  it.each(['markCompleted', 'markFailed'] as const)('%s：getSession 挂起时条目已同步收线，通知在读完后才发', async (method) => {
    await backgroundSession('session-1');
    const events = collectUpdates();
    let release!: (value: unknown) => void;
    sessionManagerState.getSession.mockReturnValue(new Promise((resolve) => { release = resolve; }));

    const pending = getBackgroundTaskManager()[method]('session-1');

    // 调用刚返回 promise（未 await）：面板条目已是终态、已发终态更新
    expect(getBackgroundTaskManager().getAllTasks()[0].status).toBe(method === 'markCompleted' ? 'completed' : 'failed');
    expect(events.map((e) => e.type)).toEqual([method === 'markCompleted' ? 'completed' : 'failed']);
    expect(notifyState.notifyTaskComplete).not.toHaveBeenCalled();

    release({ id: 'session-1', title: '服务合同要点' });
    await pending;
    expect(notifyState.notifyTaskComplete).toHaveBeenCalledTimes(1);
    expect(notifyState.notifyTaskComplete.mock.calls[0][0]).toMatchObject({ sessionTitle: '服务合同要点' });
  });

  it.each(['markCompleted', 'markFailed'] as const)('%s：读标题期间条目被切前台后重新入后台 → 旧调用不通知、不动新的 running 条目', async (method) => {
    await backgroundSession('session-1');
    let release!: (value: unknown) => void;
    sessionManagerState.getSession.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    const pending = getBackgroundTaskManager()[method]('session-1');

    getBackgroundTaskManager().moveToForeground('session-1');
    sessionManagerState.getSession.mockResolvedValue({ id: 'session-1', title: '长任务' });
    await backgroundSession('session-1');
    const events = collectUpdates();

    release({ id: 'session-1', title: '旧调用读到的标题' });
    await pending;

    expect(notifyState.notifyTaskComplete).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    const tasks = getBackgroundTaskManager().getAllTasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ status: 'running', title: '长任务' });
  });
});
