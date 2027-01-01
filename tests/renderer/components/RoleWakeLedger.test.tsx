// @vitest-environment jsdom
// N-CRON-RUN-LEDGER-VISIBLE：角色页「最近唤醒」——
// 1) 只聚合该角色 role-wake 任务的执行记录（其他角色/agent 任务不进来）；
// 2) 行内显示成本或未运行原因；
// 3) 每日小计与自动化中心共用 CronDailyCostSummary（同一纯函数口径）。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoleWakeFunnel, RoleWakeLedgerRecentRow } from '@shared/contract/roleAssets';
const { listJobs, getExecutions, getRoleWakeFunnel, getRoleWakeLedgerRecent } = vi.hoisted(() => ({
  listJobs: vi.fn(),
  getExecutions: vi.fn(),
  getRoleWakeFunnel: vi.fn(async (): Promise<RoleWakeFunnel> => ({ wakes: 0, reports: 0, suppressed: 0, fallbackSent: 0, duplicates: [] as Array<{ at: number; firstReportedAt: number }> })),
  getRoleWakeLedgerRecent: vi.fn(async (): Promise<RoleWakeLedgerRecentRow[]> => []),
}));
vi.mock('../../../src/renderer/services/rolesClient', () => ({ getRoleWakeFunnel, getRoleWakeLedgerRecent }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: vi.fn() },
}));
vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: { listJobs, getExecutions },
}));
import type { CronJobDefinition, CronJobExecution } from '@shared/contract';
import { RoleWakeLedger } from '../../../src/renderer/components/features/expert/RoleWakeLedger';
import { goToExpertThread } from '../../../src/renderer/utils/inviteExpert';
import { useAppStore } from '../../../src/renderer/stores/appStore';
vi.mock('../../../src/renderer/utils/inviteExpert', () => ({ goToExpertThread: vi.fn() }));
import { formatDateTime } from '../../../src/renderer/utils/formatDateTime';

const todayAtNine = new Date();
todayAtNine.setHours(9, 0, 0, 0);
const NOW = todayAtNine.getTime();
const yesterdayAtNine = new Date(todayAtNine);
yesterdayAtNine.setDate(yesterdayAtNine.getDate() - 1);
const YESTERDAY = yesterdayAtNine.getTime();

function job(id: string, action: CronJobDefinition['action']): CronJobDefinition {
  return {
    id,
    name: id,
    scheduleType: 'every',
    schedule: { type: 'every', interval: 1, unit: 'hours' },
    action,
    runsOn: 'local',
    enabled: true,
    maxRetries: 0,
    timeout: 60_000,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function wakeExecution(id: string, overrides: Partial<CronJobExecution> = {}): CronJobExecution {
  return {
    id,
    jobId: 'wake-a',
    runsOn: 'local',
    status: 'completed',
    scheduledAt: NOW,
    startedAt: NOW,
    duration: 2_000,
    retryAttempt: 0,
    ...overrides,
  };
}

// The daily cap and quiet hours decide how many scheduled times become wakes, so the message never counts them.
const DAILY_RATE_CLAIM = /每天计划唤醒 \d+ 次|\d+ wakes per day/;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
});

describe('RoleWakeLedger', () => {
  it('shows the seven-day counts and the previous report date, including wakes absent from cron', async () => {
    listJobs.mockResolvedValue([]);
    getRoleWakeFunnel.mockResolvedValueOnce({
      wakes: 7, reports: 2, suppressed: 1, fallbackSent: 1,
      duplicates: [{ at: NOW, firstReportedAt: YESTERDAY }],
    });
    render(<RoleWakeLedger roleId="role-a" />);
    expect((await screen.findByTestId('role-wake-weekly-funnel')).textContent).toBe(
      '过去 7 天 · 查了 7 轮 · 报了 2 条 · 压下重复 1 条',
    );
    expect(screen.getByText(/未重复推送，已于 .* 报告/)).toBeTruthy();
    expect(getRoleWakeFunnel).toHaveBeenCalledWith('role-a');
  });

  it.each([
    {
      language: 'zh' as const,
      summary: '过去 7 天有 3 次空转唤醒（主要来源：定时唤醒）',
      settingLine: '当前设置：实时介入（每 3 小时）',
      action: '交给它处理',
      promptFragment: '确认卡上批准',
    },
    {
      language: 'en' as const,
      summary: '3 idle wakes in the last 7 days (primary source: schedule)',
      settingLine: 'Current setting: Real-time (Every 3 hours)',
      action: 'Hand this to it',
      promptFragment: 'approve the confirmation card',
    },
  ])('hands the weekly idle-wake review to the role in plain user language ($language)', async ({ language, summary, settingLine, action, promptFragment }) => {
    useAppStore.setState({ language });
    listJobs.mockResolvedValue([]);
    getRoleWakeFunnel.mockResolvedValueOnce({
      wakes: 3, reports: 0, suppressed: 0, fallbackSent: 0, duplicates: [],
      idleWakes: { count: 3, topSource: 'schedule', currentLevel: 'realtime', currentCadence: '0 0 */3 * * *', wakesRepeatDaily: true },
    });
    render(<RoleWakeLedger roleId="role-a" />);
    expect(await screen.findByText(summary)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(goToExpertThread).toHaveBeenCalledExactlyOnceWith('role-a', {
      title: 'role-a',
      seed: expect.stringContaining(promptFragment),
    });
    const seed = vi.mocked(goToExpertThread).mock.calls[0]?.[1]?.seed ?? '';
    expect(seed).toContain(summary);
    expect(seed).toContain(language === 'en' ? 'Reply in English throughout' : '请用中文回复');
    expect(seed).toContain(language === 'en' ? 'plain text' : '纯文本');
    expect(seed).toContain(language === 'en' ? 'send me a card' : '请发一张确认卡');
    expect(seed).toContain(settingLine);
    expect(seed).toContain(language === 'en' ? 'schedule one wake per day' : '每天只定时唤醒一次');
    expect(seed).toContain(language === 'en' ? 'more than once a day' : '每天会定时唤醒不止一次');
    expect(seed).not.toMatch(DAILY_RATE_CLAIM);
    expect(seed).toContain(language === 'en' ? 'send me a card proposing to schedule' : '请发一张确认卡，提议改为');
    expect(seed).toContain(language === 'en' ? 'schedule stays the same' : '定时唤醒不变');
    expect(seed).not.toContain('0 0 */3 * * *');
    expect(seed).not.toContain('set_role_proactivity');
    expect(seed).not.toMatch(/\b[a-z]+_[a-z_]+\b/);
    if (language === 'zh') {
      expect(seed).not.toMatch(/\b(?:silent|daily|realtime)\b/i);
    }
  });

  it.each(['zh', 'en'] as const)('states a limited-hours schedule without a daily rate before the first run (%s)', async (language) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 28, 0, 30) });
    useAppStore.setState({ language });
    listJobs.mockResolvedValue([]);
    getRoleWakeFunnel.mockResolvedValueOnce({
      wakes: 4, reports: 0, suppressed: 0, fallbackSent: 0, duplicates: [],
      idleWakes: { count: 4, topSource: 'schedule', currentLevel: 'realtime', currentCadence: '0 */30 9-17 * * *', wakesRepeatDaily: true },
    });
    render(<RoleWakeLedger roleId="role-a" />);
    fireEvent.click(await screen.findByRole('button', { name: language === 'en' ? 'Hand this to it' : '交给它处理' }));
    const seed = vi.mocked(goToExpertThread).mock.calls[0]?.[1]?.seed ?? '';
    expect(seed).toContain(language === 'en' ? 'Every 30 minutes, 09:00–17:59, every day' : '每天 09:00–17:59 每 30 分钟');
    expect(seed).toContain(language === 'en' ? '4 idle wakes in the last 7 days' : '过去 7 天有 4 次空转唤醒');
    expect(seed).not.toMatch(DAILY_RATE_CLAIM);
    expect(seed).toContain(language === 'en' ? 'schedule one wake per day' : '每天只定时唤醒一次');
    expect(seed).toContain(language === 'en' ? 'approve the confirmation card' : '确认卡上批准');
  });

  it.each([
    ['schedule', 'daily', '0 0 9 * * *', undefined],
    ['schedule', 'silent', undefined, undefined],
    ['schedule', 'realtime', '0 */30 9-17 * * 1-5', undefined],
    ['event', 'realtime', '0 0 */3 * * *', true],
  ] as const)('keeps a general review for %s / %s / %s', async (topSource, currentLevel, currentCadence, wakesRepeatDaily) => {
    useAppStore.setState({ language: 'en' });
    listJobs.mockResolvedValue([]);
    getRoleWakeFunnel.mockResolvedValueOnce({
      wakes: 4, reports: 0, suppressed: 0, fallbackSent: 0, duplicates: [],
      idleWakes: { count: 4, topSource, currentLevel, currentCadence, wakesRepeatDaily },
    });
    render(<RoleWakeLedger roleId="role-a" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hand this to it' }));
    const seed = vi.mocked(goToExpertThread).mock.calls[0]?.[1]?.seed ?? '';
    expect(seed).toContain('4 idle wakes');
    expect(seed).toContain('approve the confirmation card');
    expect(seed).not.toContain('schedule one wake per day');
    expect(seed).not.toContain('more than once a day');
    expect(seed).not.toMatch(DAILY_RATE_CLAIM);
  });

  it('hides the idle insight and its action when the count is zero', async () => {
    listJobs.mockResolvedValue([]);
    getRoleWakeFunnel.mockResolvedValueOnce({
      wakes: 2, reports: 2, suppressed: 0, fallbackSent: 0, duplicates: [],
      idleWakes: { count: 0, topSource: 'event' },
    });
    render(<RoleWakeLedger roleId="role-a" />);
    await screen.findByTestId('role-wake-weekly-funnel');
    expect(screen.queryByTestId('role-idle-wake-insight')).toBeNull();
    expect(screen.queryByRole('button', { name: '交给它处理' })).toBeNull();
  });

  it('a flat-fee wake reads "not billed in USD" in the row and the daily line', async () => {
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('w1', { flatFee: true, result: { roleId: 'role-a', trigger: 'cadence', status: 'completed', sessionId: 'session-1' } }),
    ]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => expect(screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent)).toContain('不按美元计费'));
    expect(screen.getByTestId('role-wake-daily-cost').textContent).toContain('不按美元计费 · 1 次');
    expect(screen.getByTestId('role-wake-daily-cost').textContent).not.toContain('成本未完整记录');
  });
  it('does not infer no model call or a zero total from a missing cost', async () => {
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('w1', { result: { roleId: 'role-a', trigger: 'cadence', status: 'completed', sessionId: 'session-1' } }),
      wakeExecution('w2', { cost: 0.03 }),
    ]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => expect(screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent)).toContain('成本未记录'));
    expect(screen.getByTestId('role-wake-daily-cost').textContent).toContain('成本未完整记录');
    expect(screen.getByTestId('role-wake-daily-cost').textContent).not.toContain('$0.0000');
    expect(screen.getByTestId('role-wake-daily-cost').textContent).not.toContain('$0.0300');
  });
  it('只聚合该角色 role-wake 任务的执行记录，行内显示成本与未运行原因', async () => {
    listJobs.mockResolvedValue([
      job('wake-a', { type: 'role-wake', roleId: 'role-a' }),
      job('wake-b', { type: 'role-wake', roleId: 'role-b' }),
      job('agent-a', { type: 'agent', agentType: 'default', prompt: 'p' }),
    ]);
    getExecutions.mockImplementation((jobId: string) =>
      Promise.resolve(
        jobId === 'wake-a'
          ? [
              wakeExecution('w1', { cost: 0.03 }),
              wakeExecution('w2', {
                result: { roleId: 'role-a', trigger: 'cadence', status: 'skipped', skipReason: 'daily_budget_exceeded (3/3)' },
              }),
              wakeExecution('w4', {
                result: { roleId: 'role-a', trigger: 'cadence', status: 'skipped', skipReason: 'silent_level' },
              }),
              wakeExecution('w5', {
                result: { roleId: 'role-a', trigger: 'cadence', status: 'skipped', skipReason: 'quiet_hours' },
              }),
              wakeExecution('w3', { scheduledAt: YESTERDAY, startedAt: YESTERDAY, cost: 0.11 }),
            ]
          : [wakeExecution('foreign')],
      ),
    );
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => {
      expect(screen.getByTestId('role-wake-ledger-list')).toBeTruthy();
    });
    expect(getExecutions).toHaveBeenCalledTimes(1);
    expect(getExecutions).toHaveBeenCalledWith('wake-a', 20);
    const values = screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent);
    expect(values).toContain('$0.0300');
    expect(values).toContain('未运行：今日唤醒次数已用满（3/3）');
    expect(values).toContain('未运行：角色处于静默档，不主动醒来');
    expect(values).toContain('未运行：处于免打扰时段，本次不补');
    expect(values).toContain('$0.1100');
  });

  it('connector_lost 行显示飞书，不露连接器 id', async () => {
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('w-lost', {
        result: { status: 'skipped', skipReason: 'connector_lost:feishu', skipped: true },
      }),
    ]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => {
      expect(screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent))
        .toContain('未运行：飞书已退出登录，重新连接后会继续');
    });
    expect(screen.getByTestId('role-wake-ledger-list').textContent).not.toContain('feishu');
    expect(screen.getByTestId('role-wake-ledger-list').textContent).not.toContain('connector_lost');
  });

  it('每日小计出现在角色页（与自动化中心同组件同口径）', async () => {
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('w1', { cost: 0.03 }),
      wakeExecution('w2', {
        result: { roleId: 'role-a', trigger: 'cadence', status: 'skipped', skipReason: 'quiet_hours' },
      }),
      wakeExecution('w3', { scheduledAt: YESTERDAY, startedAt: YESTERDAY, cost: 0.11 }),
    ]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => {
      expect(screen.getByTestId('role-wake-daily-cost')).toBeTruthy();
    });
    const summaryText = screen.getByTestId('role-wake-daily-cost').textContent ?? '';
    expect(summaryText).toContain('今天');
    expect(summaryText).toContain('$0.0300');
    expect(summaryText).toContain('昨天');
    expect(summaryText).toContain('$0.1100');
    expect(summaryText).toContain('跳过 1 次');
  });

  it('没有唤醒记录时显示空态', async () => {
    listJobs.mockResolvedValue([]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => {
      expect(screen.getByTestId('role-wake-ledger-empty')).toBeTruthy();
    });
  });

  // ai-review Important（PR #2556）：角色页「现在运行」结束后，最近唤醒账本仍是点击前的快照。
  // 回归钉子：refreshToken 变化必须重拉执行记录，且重拉期间旧列表不闪回空态。
  it('refreshToken 变化后重拉最近唤醒，且重拉期间旧列表不闪空', async () => {
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    let releaseSecondFetch: (list: CronJobExecution[]) => void = () => {};
    const secondFetch = new Promise<CronJobExecution[]>((resolve) => {
      releaseSecondFetch = resolve;
    });
    getExecutions
      .mockImplementationOnce(() => Promise.resolve([wakeExecution('w1', { cost: 0.03 })]))
      .mockImplementationOnce(() => secondFetch);
    const view = render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => {
      expect(screen.getByTestId('role-wake-ledger-list')).toBeTruthy();
    });
    expect(getExecutions).toHaveBeenCalledTimes(1);

    // 「现在运行」结束 → 父级 bump 刷新令牌
    view.rerender(<RoleWakeLedger roleId="role-a" refreshToken={1} />);
    await waitFor(() => {
      expect(getExecutions).toHaveBeenCalledTimes(2);
    }, { timeout: 2_000 });

    // 第二次拉取还在途：旧列表原样可见，不闪回空态/加载态
    expect(screen.getAllByTestId('role-wake-ledger-row')).toHaveLength(1);
    expect(screen.getByTestId('role-wake-ledger-list')).toBeTruthy();

    releaseSecondFetch([
      wakeExecution('w-new', { cost: 0.05 }),
      wakeExecution('w1', { cost: 0.03 }),
    ]);
    await waitFor(() => {
      expect(screen.getAllByTestId('role-wake-ledger-row')).toHaveLength(2);
    });
    const values = screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent);
    expect(values).toContain('$0.0500');
    expect(values).toContain('$0.0300');
  });

  it('merges a silent ledger row with the work-history sentence, and shows a no-cron row', async () => {
    const historySilence = '巡检无需行动';
    const historyExcluded = '命中排除话题，已停止汇报';
    const noCronAt = NOW + 60 * 60 * 1000;
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('w-silent', { cost: 0.01 }),
    ]);
    getRoleWakeLedgerRecent.mockResolvedValueOnce([
      {
        at: NOW,
        decision: 'silent',
        reason: 'no_action_needed',
        newBasis: { mail: 0, calendar: 0 },
      },
      {
        at: NOW + 60_000,
        decision: 'silent',
        reason: 'excluded_topic',
        newBasis: { mail: 0, calendar: 0 },
      },
      {
        at: noCronAt,
        decision: 'silent',
        reason: 'no_products',
        newBasis: { mail: 0, calendar: 0 },
      },
    ] satisfies RoleWakeLedgerRecentRow[]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => expect(screen.getAllByTestId('role-wake-ledger-row')).toHaveLength(3));
    const values = screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent);
    expect(values).toContain(`保持沉默 · ${historySilence} · $0.0100`);
    expect(values).toContain(`保持沉默 · ${historyExcluded}`);
    expect(values).toContain('保持沉默 · 巡检无需行动（履历中没有产物）');
    expect(screen.getByTestId('role-wake-ledger-list').textContent).not.toContain('no_action_needed');
    expect(screen.getByTestId('role-wake-ledger-list').textContent).not.toContain('excluded_topic');
    expect(screen.getByTestId('role-wake-ledger-list').textContent).not.toContain('no_products');
  });

  it('shows when a duplicate was first reported, what was new, and no raw basis id', async () => {
    const firstReportedAt = YESTERDAY;
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('w-report', { cost: 0.04 }),
      wakeExecution('w-dup', { startedAt: NOW + 30 * 60 * 1000, scheduledAt: NOW + 30 * 60 * 1000, cost: 0.002 }),
    ]);
    getRoleWakeLedgerRecent.mockResolvedValueOnce([
      {
        at: NOW,
        decision: 'report',
        reason: '今早有两封新邮件。',
        newBasis: { mail: 2, calendar: 1 },
      },
      {
        at: NOW + 30 * 60 * 1000,
        decision: 'suppressed_duplicate',
        reason: 'previously_reported',
        newBasis: { mail: 0, calendar: 0 },
        firstReportedAt,
      },
    ] satisfies RoleWakeLedgerRecentRow[]);
    render(<RoleWakeLedger roleId="role-a" />);
    await waitFor(() => expect(screen.getAllByTestId('role-wake-ledger-row')).toHaveLength(2));
    const values = screen.getAllByTestId('role-wake-ledger-value').map((node) => node.textContent ?? '');
    expect(values).toContain('已汇报 · 今早有两封新邮件。 · 比上一轮新增 2 封邮件、1 个日程 · $0.0400');
    expect(values).toContain(`未重复推送 · 此前已于 ${formatDateTime(firstReportedAt, 'zh')} 汇报过 · $0.0020`);
    const list = screen.getByTestId('role-wake-ledger-list').textContent ?? '';
    expect(list).not.toContain('mail:');
    expect(list).not.toContain('calendar:');
    expect(list).not.toContain('previously_reported');
    expect(list).not.toContain('suppressed_duplicate');
  });

  it('matches an unchanged check once even after a failed execution and localizes unreadable input', async () => {
    listJobs.mockResolvedValue([job('wake-a', { type: 'role-wake', roleId: 'role-a' })]);
    getExecutions.mockResolvedValue([
      wakeExecution('earlier', { status: 'failed', startedAt: NOW - 1000, completedAt: NOW - 500 }),
      wakeExecution('quiet', { result: { status: 'skipped', skipReason: 'no_delta' } }),
    ]);
    getRoleWakeLedgerRecent.mockResolvedValueOnce([
      { at: NOW, decision: 'skipped_no_delta', reason: 'no_delta', newBasis: { mail: 0, calendar: 0 } },
      { at: NOW + 500, decision: 'silent', reason: 'no_action_needed', preflightUnreadable: true, newBasis: { mail: 0, calendar: 0 } },
    ]);
    render(<RoleWakeLedger roleId="role-a" />);
    const rows = await screen.findByTestId('role-wake-ledger-list');
    expect(rows.textContent?.match(/跳过：无新增/g)).toHaveLength(1);
    expect(rows.textContent).toContain('巡检前未能读取全部来源');
    expect(rows.textContent).not.toContain('no_delta');
  });
});
