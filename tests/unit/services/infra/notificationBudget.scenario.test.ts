import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CronJobDefinition, CronJobExecution } from '../../../../src/shared/contract/cron';
import { NOTIFICATION_BUDGET } from '../../../../src/shared/constants';
import { IPC_CHANNELS } from '../../../../src/shared/ipc';

const broadcastToRenderer = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/host/platform', () => ({
  Notification: { isSupported: () => true },
  AppWindow: { getFocusedWindow: () => null },
  broadcastToRenderer,
}));
vi.mock('../../../../src/host/cron/cronEventDecisionLedger', () => ({
  hasRecordedCronAction: () => false,
}));
vi.mock('../../../../src/host/services/serviceRegistry', () => ({
  getServiceRegistry: () => ({ register: vi.fn() }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

const { notificationService } = await import('../../../../src/host/services/infra/notificationService');
const { CronFailureNoticeGate, notifyCronAgentExecution } = await import('../../../../src/host/cron/cronFailurePolicy');

const definition = {
  id: 'cron-urgent',
  name: '紧急任务',
  action: { type: 'agent', agentType: 'default', prompt: '检查' },
} as CronJobDefinition;

function execution(status: 'completed' | 'failed', result?: unknown): CronJobExecution {
  return {
    id: `execution-${status}`,
    jobId: definition.id,
    status,
    scheduledAt: 0,
    retryAttempt: 0,
    sessionId: `session-${status}`,
    duration: 1,
    ...(result === undefined ? { error: 'provider failed' } : { result }),
  } as CronJobExecution;
}

describe('notification budget one-hour replay', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    process.env.CODE_AGENT_NOTIFICATION_DRY_RUN = '1';
    notificationService.clearRecentNotifications();
  });

  afterEach(() => {
    notificationService.clearRecentNotifications();
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    vi.useRealTimers();
  });

  it('routes a local shell failure by job during the quiet window without echoing stderr', () => {
    const shell: CronJobDefinition = {
      ...definition, id: 'local-check', name: '核对库存', action: { type: 'shell', command: 'wc -l input.txt' },
    };
    const gate = new CronFailureNoticeGate();
    const failed = {
      ...execution('failed'), jobId: shell.id, sessionId: undefined,
      error: 'Command failed: wc -l /private/fixture/inventory.txt: No such file or directory',
    };
    notifyCronAgentExecution(definition, execution('completed', {}), gate);
    notifyCronAgentExecution(shell, { ...failed, status: 'completed' }, gate);
    notifyCronAgentExecution(shell, { ...failed, status: 'cancelled' }, gate);
    expect(notificationService.getRecentNotifications()).toHaveLength(1);
    notifyCronAgentExecution(shell, failed, gate);
    notifyCronAgentExecution(shell, failed, gate);
    const entries = notificationService.getRecentNotifications();
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ type: 'task_failed', jobId: shell.id });
    expect(entries[1]?.title).toContain(shell.name);
    expect(JSON.stringify(entries[1])).not.toContain('inventory.txt');
  });

  it('folds 20 ordinary completions while urgent and failed results arrive immediately', () => {
    const sources = ['role-a', 'role-b', 'role-c', 'cron-a', 'cron-b', 'cron-c', 'cron-d'];
    for (let index = 0; index < 20; index += 1) {
      if (index > 0) vi.advanceTimersByTime(3 * 60_000);
      if (index === 5) {
        notifyCronAgentExecution(
          definition,
          execution('completed', {
            agentType: 'default', prompt: '检查', result: null,
            sessionId: 'session-must-today', urgency: 'must_today',
          }),
          new CronFailureNoticeGate(),
        );
      }
      if (index === 10) {
        notifyCronAgentExecution(definition, execution('failed'), new CronFailureNoticeGate());
      }
      const source = sources[index % sources.length];
      notificationService.notifyTaskComplete({
        sessionId: `session-${index}`,
        sessionTitle: `${source} task ${index}`,
        duration: 1_000,
        toolsUsed: [],
      }, { force: true });
    }
    vi.advanceTimersByTime(3 * 60_000);

    const entries = notificationService.getRecentNotifications();
    console.log(`NOTIFICATION_SCENARIO_DUMP=${JSON.stringify(entries, null, 2)}`);
    const ordinary = entries.filter((entry) => (
      entry.type === 'digest' || (entry.type === 'task_complete' && entry.sessionId === 'session-0')
    ));
    expect(ordinary).toHaveLength(5);
    expect(entries.filter((entry) => entry.type === 'digest')).toHaveLength(4);
    expect(entries[1]).toMatchObject({ type: 'digest', title: '另有 4 条通知' });
    expect(entries[1]?.body.split('\n')).toHaveLength(4);
    expect(entries[1]?.body).toContain('任务完成 - role-b task 1');
    expect(entries[1]?.body).toContain('任务完成 - role-c task 2');
    expect(entries[1]?.body).toContain('任务完成 - cron-a task 3');
    expect(entries[1]?.body).toContain('任务完成 - cron-b task 4');
    expect(entries[1]?.body).not.toContain('…');

    expect(entries[2]).toMatchObject({
      type: 'task_complete',
      sessionId: 'session-completed',
      title: '任务完成 - [定时] 紧急任务',
    });
    expect(entries[4]).toMatchObject({
      type: 'task_failed',
      sessionId: 'session-failed',
      title: '任务失败 - [定时] 紧急任务',
    });
  });

  it('dedupes delivered completions by session and title for the short window', () => {
    const complete = (sessionId: string, sessionTitle: string) => notificationService.notifyTaskComplete({
      sessionId, sessionTitle, toolsUsed: [],
    }, { userInitiated: true });
    complete('weekly', 'Weekly report');
    complete('weekly', 'Weekly report');
    complete('other', 'Weekly report');
    complete('weekly', 'Meeting notes');
    expect(notificationService.getRecentNotifications()).toHaveLength(3);
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.COMPLETION_DEDUPE_MS);
    complete('weekly', 'Weekly report');
    expect(notificationService.getRecentNotifications()).toHaveLength(4);
  });

  it('reduces identical held items to a single ordinary completion at window end', () => {
    const complete = (sessionId: string) => notificationService.notifyTaskComplete({
      sessionId, sessionTitle: 'Meeting notes', toolsUsed: [],
    });
    complete('first');
    complete('held');
    complete('held');
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({
      type: 'task_complete', sessionId: 'held',
    });
    complete('next');
    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({
      type: 'task_complete', sessionId: 'next',
    });
  });

  it('counts three held completions of the same helper in one row', () => {
    notificationService.notifyPlugin({ title: 'First', body: '' });
    for (const sessionId of ['a', 'b', 'c']) {
      notificationService.notifyTaskComplete({ sessionId, sessionTitle: '周报', subTaskName: '风险', toolsUsed: [] });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({
      type: 'digest', title: '另有 3 条通知', body: '共 3 条通知：\n任务完成 - 周报·风险 ×3',
      sessionIds: ['a', 'b', 'c'],
    });
  });

  it('counts hidden copies as well as visible copies when helper rows exceed 320 characters', () => {
    notificationService.notifyPlugin({ title: 'First', body: '' });
    for (let i = 0; i < 40; i++) {
      for (const sessionId of ['a', 'b']) {
        notificationService.notifyTaskComplete({ sessionId, sessionTitle: '周报', subTaskName: `区域·风险 ${i}`, toolsUsed: [] });
      }
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const [, digest] = notificationService.getRecentNotifications();
    const [header, ...rows] = digest.body.split('\n');
    expect(digest.title).toBe('另有 80 条通知');
    expect(digest.body.length).toBeLessThanOrEqual(320);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(40);
    expect(rows).toEqual(rows.map((_, i) => `任务完成 - 周报·区域·风险 ${i} ×2`));
    expect(header).toBe(`列出 ${rows.length * 2} 条通知（另有 ${80 - rows.length * 2} 条未列出）：`);
  });

  it('counts distinct held notifications and lists identical titles once across their sessions', () => {
    notificationService.notifyPlugin({ title: 'First', body: '' });
    for (const sessionId of ['a', 'a', 'b', 'b']) {
      notificationService.notifyTaskComplete({ sessionId, sessionTitle: 'Meeting notes', toolsUsed: [] });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({
      type: 'digest',
      title: '另有 2 条通知',
      body: '共 2 条通知： 任务完成 - Meeting notes',
      sessionIds: ['a', 'b'],
    });
  });

  it('digest carries three non-user-initiated completion sessionIds in held order', () => {
    const complete = (sessionId: string) => notificationService.notifyTaskComplete({
      sessionId,
      sessionTitle: `Weekly report ${sessionId}`,
      duration: 1_000,
      toolsUsed: [],
    }, { force: true, userInitiated: false });

    complete('session-first');
    complete('session-a');
    complete('session-b');
    complete('session-c');
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);

    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({
      type: 'digest',
      sessionId: '',
      sessionIds: ['session-a', 'session-b', 'session-c'],
    });
  });

  it('appends an ellipsis only when the 320-character digest body is cut', () => {
    notificationService.notifyPlugin({ title: 'First', body: '' });
    for (let i = 0; i < 4; i++) {
      notificationService.notifyTaskComplete({ sessionId: `long-${i}`, sessionTitle: `${i} ${'Project plan '.repeat(9)}`, toolsUsed: [] });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const digest = notificationService.getRecentNotifications().at(-1);
    expect(digest?.body.length).toBeLessThanOrEqual(320);
    expect(digest?.body.endsWith('…')).toBe(true);
  });

  it('marks held scheduled results immediately and gives each task one native digest row', () => {
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    broadcastToRenderer.mockClear();
    const gate = new CronFailureNoticeGate();
    const names = ['一月捐书分类草案', '下月西馆布展交接', '西馆展品档案写入后的交接', '整理开馆交接资料'];
    for (const [index, name] of ['首条', ...names].entries()) {
      notifyCronAgentExecution(
        { ...definition, id: 'job-' + index, name },
        { ...execution('completed', { text: 'done' }), id: 'run-' + index, sessionId: 'session-' + index },
        gate,
      );
    }
    expect(notificationService.getRecentNotifications()).toHaveLength(1);
    const events = () => broadcastToRenderer.mock.calls.map(([, event]) => event);
    const held = names.map((_, i) => 'session-' + (i + 1));
    expect(events().slice(1)).toEqual(held.map(sessionId => expect.objectContaining({
      sessionId, markSessionUnread: true, attentionOnly: true,
    })));
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(events().filter(e => e.attentionOnly)).toHaveLength(4);
    expect(events().filter(e => !e.attentionOnly)).toHaveLength(2);
    expect(events().at(-1)).toMatchObject({
      title: '另有 4 条通知', body: names.join('\n'), sessionIds: held,
    });
  });

  it('does not mark an immediate job, a sessionless result or the window-end banner unread', () => {
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    broadcastToRenderer.mockClear();
    for (const sessionId of ['first', 'held']) {
      notificationService.notifyTaskComplete({
        sessionId, sessionTitle: '[定时] 周报', jobId: sessionId, toolsUsed: [],
      }, { force: true });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    const events = () => broadcastToRenderer.mock.calls.map(([, event]) => event);
    expect(events().filter(e => e.markSessionUnread).map(e => e.sessionId)).toEqual(['held']);
    expect(events().at(-1)).toMatchObject({ sessionId: 'held', jobId: 'held', title: '任务完成 - [定时] 周报' });
    notificationService.notifyPlugin({ title: 'Next', body: 'new window' });
    notificationService.notifyTaskComplete({
      sessionId: '', sessionTitle: '[定时] 云端任务', jobId: 'remote', toolsUsed: [],
    }, { force: true });
    expect(events().filter(e => e.markSessionUnread)).toHaveLength(1);
  });

  it('fits six scheduled results into four native rows without losing the unfinished status', () => {
    const jobs = ['儿童读书活动提醒', '旧书捐赠分类提纲', '志愿物资清点安排',
      '阅读角陈列筹备稿', '图书捐赠值班提示', '开馆交接备忘录'];
    for (const name of ['首条', ...jobs]) {
      notificationService.notifyTaskComplete({
        sessionId: 'session-' + name, sessionTitle: '[定时] ' + name, jobId: name,
        incomplete: name === jobs[1], toolsUsed: [],
      }, { force: true });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({
      title: '另有 6 条通知',
      body: [
        jobs[0], '任务未完成 - [定时] 旧书捐赠分类提纲',
        '志愿物资清点安排、阅读角陈列筹备稿', '图书捐赠值班提示、开馆交接备忘录',
      ].join('\n'),
    });
  });

  it('packs short successes in order while leaving ambiguous job names on separate rows', () => {
    for (const name of ['首条', '甲、乙', '丙', '丁', '戊', '己']) {
      notificationService.notifyTaskComplete({
        sessionId: 'session-' + name, sessionTitle: '[定时] ' + name, jobId: name, toolsUsed: [],
      }, { force: true });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().at(-1)?.body).toBe('甲、乙\n丙、丁\n戊\n己');
  });

  it('keeps the incomplete status when one scheduled job did not finish', () => {
    for (const name of ['首条', '月报', '日报', '周报']) {
      notificationService.notifyTaskComplete({
        sessionId: 'session-' + name, sessionTitle: '[定时] ' + name, jobId: name,
        incomplete: name === '日报', toolsUsed: [],
      }, { force: true });
    }
    vi.advanceTimersByTime(NOTIFICATION_BUDGET.WINDOW_MS);
    expect(notificationService.getRecentNotifications().at(-1)?.body).toContain('任务未完成 - [定时] 日报');
  });

  it('marks held resume and voice sessions unread before folding their notifications', () => {
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    broadcastToRenderer.mockClear();
    notificationService.notifyTaskComplete({
      sessionId: 'session-first',
      sessionTitle: 'first completion',
      duration: 1_000,
      toolsUsed: [],
    }, { force: true });
    notificationService.notifyTaskResuming({
      sessionId: 'session-resume-held',
      sessionTitle: 'held resume',
      autoResumeCount: 1,
    });
    notificationService.notifyVoiceWorkSettled({
      sessionId: 'session-voice-held',
      taskTitle: 'held voice task',
      status: 'done',
    });

    for (const sessionId of ['session-resume-held', 'session-voice-held']) {
      expect(broadcastToRenderer).toHaveBeenCalledWith(
        IPC_CHANNELS.NOTIFICATION_SHOW,
        expect.objectContaining({
          sessionId,
          markSessionUnread: true,
          attentionOnly: true,
        }),
      );
    }
    expect(notificationService.getRecentNotifications()).toHaveLength(1);

    vi.advanceTimersByTime(15 * 60_000);
    expect(notificationService.getRecentNotifications().at(-1)).toMatchObject({ type: 'digest' });
    const unreadSessionIds = broadcastToRenderer.mock.calls
      .map(([, event]) => event)
      .filter((event) => event.attentionOnly === true)
      .map((event) => event.sessionId);
    expect(unreadSessionIds).toEqual(['session-resume-held', 'session-voice-held']);
  });

  it('delivers a single held resume at window end without re-marking the session unread', () => {
    delete process.env.CODE_AGENT_NOTIFICATION_DRY_RUN;
    broadcastToRenderer.mockClear();
    notificationService.notifyTaskComplete({
      sessionId: 'session-first',
      sessionTitle: 'first completion',
      duration: 1_000,
      toolsUsed: [],
    }, { force: true });
    notificationService.notifyTaskResuming({
      sessionId: 'session-single-held',
      sessionTitle: 'single held resume',
      autoResumeCount: 2,
    });

    expect(broadcastToRenderer).toHaveBeenCalledWith(
      IPC_CHANNELS.NOTIFICATION_SHOW,
      expect.objectContaining({ sessionId: 'session-single-held', attentionOnly: true }),
    );

    vi.advanceTimersByTime(15 * 60_000);
    const windowEndEvent = broadcastToRenderer.mock.calls
      .map(([, event]) => event)
      .filter((event) => event.attentionOnly !== true)
      .at(-1);
    expect(windowEndEvent).toMatchObject({ sessionId: 'session-single-held' });
    // 未读标记在暂存当下已送达，窗尾补投只弹通知、不重复标未读。
    expect(windowEndEvent?.markSessionUnread).toBeUndefined();
  });
});
