// @vitest-environment jsdom
// D0 回归（2026-07-26 打磨批 D）：自动化页「整页无法滚动」。
// 根因：#731 叠加三个 shrink-0 顶区（状态条/收件箱/推荐模板）后，底部工作台
// grid overflow-hidden 且全页没有任何页级滚动容器，矮窗口下顶区吃光高度、
// 列表区被压没且永远滚不到。本测试锁住布局契约：
// 1) header 以下存在页级滚动容器（overflow-y-auto），且顶区与工作台都在其中；
// 2) 工作台 grid 不再 flex-1 min-h-0（会被压到 0），而是 flex-[1_0_420px]
//    （高屏占满、矮屏保底可滚）。
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeDomain = vi.hoisted(() => vi.fn());
const openBudgetSettings = vi.hoisted(() => vi.fn());
const countPendingReview = vi.hoisted(() => vi.fn());
const realDetail = vi.hoisted(() => ({ enabled: false }));
const realInbox = vi.hoisted(() => ({ enabled: false }));
const listParkedApprovals = vi.hoisted(() => vi.fn());
const listPendingReview = vi.hoisted(() => vi.fn());
const inboxProps = vi.hoisted(() => ({
  notify: (() => undefined) as (n: number) => void,
  notifyParked: (() => undefined) as (n: number) => void,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain, on: vi.fn(() => vi.fn()), invoke: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../../../src/renderer/utils/budgetSettingsNavigation', () => ({ openBudgetSettings }));

vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    listJobs: vi.fn().mockResolvedValue([]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn().mockResolvedValue([]),
    getRecentExecutions: vi.fn().mockResolvedValue([
      { id: 'exec-1', jobId: 'job-1', status: 'completed', scheduledAt: 1, startedAt: 1, completedAt: 2, duration: 1, retryAttempt: 0 },
    ]),
  },
}));

// 重子组件打桩：本测试只锁 CronCenterPanel 的布局契约，不递归验子树。
vi.mock('../../../src/renderer/services/sessionAutomationClient', () => ({
  sessionAutomationClient: {
    countPendingReview: () => countPendingReview(),
    listAwaitingApprovalRuns: () => Promise.resolve([]),
    listOutboundDrafts: async () => [],
    listParkedApprovals: () => listParkedApprovals(),
    listPendingReview: () => listPendingReview(),
  },
}));
vi.mock('../../../src/renderer/components/features/cron/AutomationReviewInbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/components/features/cron/AutomationReviewInbox')>();
  return {
    AutomationReviewInbox: ({ onPendingCountChange, onParkedPendingChange }: {
      onPendingCountChange?: (n: number) => void;
      onParkedPendingChange?: (n: number) => void;
    }) => {
      if (realInbox.enabled) return <actual.AutomationReviewInbox onPendingCountChange={onPendingCountChange} onParkedPendingChange={onParkedPendingChange} />;
      inboxProps.notify = (n) => onPendingCountChange?.(n);
      inboxProps.notifyParked = (n) => onParkedPendingChange?.(n);
      return <div data-testid="stub-inbox" />;
    },
  };
});
vi.mock('../../../src/renderer/components/features/cron/CronFeaturedTemplates', () => ({
  CronFeaturedTemplates: () => <div data-testid="stub-templates" />,
}));
vi.mock('../../../src/renderer/components/features/cron/CronJobList', () => ({
  CronJobList: () => <div data-testid="stub-job-list" />,
}));
vi.mock('../../../src/renderer/components/features/cron/CronJobDetail', async (importOriginal) => {
  const { CronJobDetail } = await importOriginal<typeof import('../../../src/renderer/components/features/cron/CronJobDetail')>();
  return {
    CronJobDetail: (props: React.ComponentProps<typeof CronJobDetail>) =>
      realDetail.enabled ? <CronJobDetail {...props} /> : <div data-testid="stub-job-detail" />,
  };
});
vi.mock('../../../src/renderer/components/features/cron/CronJobEditor', () => ({
  CronJobEditor: () => null,
}));
vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({
  WebModeBanner: () => null,
}));

import { CronCenterPanel } from '../../../src/renderer/components/features/cron/CronCenterPanel';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

beforeEach(() => {
  realDetail.enabled = false;
  realInbox.enabled = false;
  listParkedApprovals.mockResolvedValue([]);
  listPendingReview.mockResolvedValue([]);
  invokeDomain.mockReset();
  invokeDomain.mockResolvedValue({
    scopes: {
      unattended: { currentCost: 2.5, maxBudget: 3, usagePercentage: 2.5 / 3 },
    },
  });
  openBudgetSettings.mockReset();
  useCronStore.setState({
    jobs: [],
    allJobs: [],
    jobNamesLoaded: false,
    stats: null,
    latestExecutions: {},
    executionsByJobId: {},
    selectedJobId: null,
    filterMode: 'all',
    searchQuery: '',
    isLoading: false,
    isEditorOpen: false,
    editingJobId: null,
    error: null,
    recentExecutions: [],
  });
  useAppStore.setState({ language: 'zh' });
  useSessionStore.setState({ sessions: [] });
});

afterEach(() => {
  cleanup();
});

describe('CronCenterPanel 页级滚动契约（D0）', () => {
  it('header 以下的内容区是页级滚动容器，状态条/收件箱/工作台都在其中', () => {
    render(<CronCenterPanel onClose={() => undefined} />);
    const scrollRegion = screen.getByTestId('cron-center-scroll');
    expect(scrollRegion.className).toContain('overflow-y-auto');
    expect(scrollRegion.className).toContain('flex-1');
    // 顶区与工作台都必须挂在滚动容器内，矮窗口才能滚到
    expect(scrollRegion.contains(screen.getByTestId('cron-status-bar'))).toBe(true);
    expect(scrollRegion.contains(screen.getByTestId('stub-inbox'))).toBe(true);
    expect(scrollRegion.contains(screen.getByTestId('stub-job-list'))).toBe(true);
  });

  it('reveals the requested session in the single page scroller even when a newer run exists', async () => {
    realDetail.enabled = true;
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    const job = {
      id: 'morning', name: '晨报', runsOn: 'local', enabled: true, createdAt: 1, updatedAt: 1,
      scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'general', prompt: '整理晨报' }, maxRetries: 0,
    } as const;
    const target = {
      id: 'requested', jobId: job.id, sessionId: 'morning-session', status: 'completed' as const,
      scheduledAt: 1, startedAt: 1, completedAt: 2, retryAttempt: 0,
    };
    const newer = { ...target, id: 'newer', sessionId: 'other', scheduledAt: 3, startedAt: 3, completedAt: 4 };
    useSessionStore.setState({ sessions: [{ id: target.sessionId, title: '昨日晨报' } as never] });
    vi.mocked(cronClient.listJobs).mockResolvedValueOnce([job]);
    vi.mocked(cronClient.getExecutions).mockImplementation(async (_, limit) => [newer, target].slice(0, limit));

    // jsdom has no layout. Capture the native request and check its actual scroll ancestors.
    const reveal = vi.fn();
    const prototype = HTMLHeadingElement.prototype;
    const previous = Object.getOwnPropertyDescriptor(prototype, 'scrollIntoView');
    Object.defineProperty(prototype, 'scrollIntoView', { configurable: true, value: reveal });
    try {
      useAppStore.getState().openCronCenterJobDetail(job.id, target.sessionId);
      render(<CronCenterPanel onClose={() => undefined} />);
      await screen.findByText('昨日晨报');
      const heading = screen.getByRole('heading', { name: '执行历史' });
      expect(reveal.mock.contexts).toEqual([heading]);
      expect(reveal).toHaveBeenCalledWith({ block: 'start' });
      const scroll = screen.getByTestId('cron-center-scroll');
      const scrollers = [];
      for (let node = heading.parentElement; node; node = node.parentElement) {
        if (node.matches('.overflow-y-auto, .overflow-auto, .overflow-y-scroll, .overflow-scroll, .overflow-hidden, .overflow-y-hidden')) scrollers.push(node);
        if (node !== scroll) expect(node.scrollTop).toBe(0);
      }
      expect(scrollers).toEqual([scroll]);
      expect(scroll.contains(screen.getByRole('tablist'))).toBe(false);
    } finally {
      if (previous) Object.defineProperty(prototype, 'scrollIntoView', previous);
      else Reflect.deleteProperty(prototype, 'scrollIntoView');
      vi.mocked(cronClient.getExecutions).mockResolvedValue([]);
    }
  });

  it('工作台 grid 保底 420px 且可 grow（不再 flex-1 min-h-0 被压没）', () => {
    render(<CronCenterPanel onClose={() => undefined} />);
    const workbench = screen.getByTestId('stub-job-list').parentElement!;
    expect(workbench.className).toContain('flex-[1_0_420px]');
    expect(workbench.className).not.toContain('min-h-0');
  });
});

describe('CronCenterPanel 双 tab（批C4 WorkBuddy 式改造）', () => {
  it('只读展示无人值守预算，并只提供去主家设置的跳转', async () => {
    render(<CronCenterPanel onClose={() => undefined} />);

    await vi.waitFor(() => {
      expect(screen.getByTestId('automation-budget-usage').textContent).toContain('$2.50 / $3.00');
    });
    screen.getByTestId('automation-budget-settings-link').click();
    expect(openBudgetSettings).toHaveBeenCalledOnce();
    expect(invokeDomain).toHaveBeenCalledWith('domain:settings', 'getBudgetStatus');
    expect(invokeDomain).not.toHaveBeenCalledWith('domain:settings', 'setBudgetConfig', expect.anything());
  });

  it('默认落「定时任务」：模板区与任务工作台可见，收件箱隐藏（保活挂载）', () => {
    render(<CronCenterPanel onClose={() => undefined} />);
    expect(screen.getByTestId('cron-center-tab-jobs').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('stub-templates')).toBeTruthy();
    expect(screen.getByTestId('stub-job-list')).toBeTruthy();
    // 收件箱仍在 DOM（待过目数据源），但被 hidden 收起
    expect(screen.getByTestId('stub-inbox').parentElement!.className).toContain('hidden');
  });

  it('面板已开在 jobs 时 openCronCenterRuns() 切到 runs 并清掉一次性请求', async () => {
    render(<CronCenterPanel onClose={() => undefined} />);
    expect(screen.getByTestId('cron-center-tab-jobs').getAttribute('aria-selected')).toBe('true');
    act(() => { useAppStore.getState().openCronCenterRuns(); });
    await vi.waitFor(() => {
      expect(screen.getByTestId('cron-center-tab-runs').getAttribute('aria-selected')).toBe('true');
    });
    expect(useAppStore.getState().cronCenterRunsRequested).toBe(false);
  });

  it('returns an open Runs tab to a fresh job detail on notification navigation', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    vi.mocked(cronClient.listJobs).mockResolvedValueOnce([{ id: 'job-1', name: '每日晨报' } as never]);
    render(<CronCenterPanel onClose={() => undefined} />);
    await screen.findByTestId('stub-job-detail');
    act(() => useAppStore.getState().openCronCenterRuns());
    expect(screen.getByTestId('cron-center-tab-runs').getAttribute('aria-selected')).toBe('true');

    act(() => useAppStore.getState().openCronCenterJobDetail('job-1'));
    expect(screen.getByTestId('cron-center-tab-jobs').getAttribute('aria-selected')).toBe('true');
    expect(useAppStore.getState().cronCenterJobDetailRequested).toBeNull();
    const detail = await screen.findByTestId('stub-job-detail');

    act(() => useAppStore.getState().openCronCenterJobDetail('job-1'));
    expect(screen.getByTestId('stub-job-detail')).not.toBe(detail);
  });

  it('切「运行记录」：拉跨任务执行流并渲染任务名列，任务工作台让位', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    // refresh() 挂载即拉任务列表并覆写 store，任务名要从 mock 供给
    vi.mocked(cronClient.listJobs).mockResolvedValue([{ id: 'job-1', name: '每日晨报' } as never]);
    render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    // loadRecentExecutions 异步落 store
    await vi.waitFor(() => {
      expect(cronClient.getRecentExecutions).toHaveBeenCalled();
      expect(screen.getByTestId('cron-runs-workbench')).toBeTruthy();
    });
    expect(screen.queryByTestId('stub-job-list')).toBeNull();
    expect(screen.getByTestId('stub-inbox').parentElement!.className).not.toContain('hidden');
    await vi.waitFor(() => {
      expect(screen.getByText('每日晨报')).toBeTruthy();
    });
  });

  it('任务列表按启用状态过滤时，运行记录仍使用完整任务目录', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    const disabledJob = { id: 'job-disabled', name: '停用任务', enabled: false };
    vi.mocked(cronClient.listJobs).mockImplementation(async (filter) => (filter ? [] : [disabledJob] as never));
    vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([{
      id: 'exec-disabled',
      jobId: disabledJob.id,
      status: 'completed',
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 2,
      duration: 1,
      retryAttempt: 0,
    } as never]);
    useCronStore.setState({ filterMode: 'enabled' });

    render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    expect(await screen.findByText('停用任务')).toBeTruthy();
    expect(screen.queryByText('已删除的任务')).toBeNull();
    screen.getByText('停用任务').click();
    await waitFor(() => expect(screen.getByText(/停用任务 ·/)).toBeTruthy());
    expect(screen.queryByText('已删除的任务')).toBeNull();
  });

  it('任务目录仍在加载或加载失败时，不把运行误报为已删除', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    let resolveAllJobs!: (jobs: never[]) => void;
    vi.mocked(cronClient.listJobs).mockImplementation((filter) => filter
      ? Promise.resolve([])
      : new Promise((resolve) => { resolveAllJobs = resolve; }));
    vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([{
      id: 'exec-loading',
      jobId: 'job-loading',
      status: 'completed',
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 2,
      duration: 1,
      retryAttempt: 0,
    } as never]);
    useCronStore.setState({ filterMode: 'enabled' });

    render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    expect(await screen.findByText('任务名称暂不可用')).toBeTruthy();
    expect(screen.queryByText('已删除的任务')).toBeNull();

    await act(async () => { resolveAllJobs([]); });
    await waitFor(() => expect(screen.getByText('已删除的任务')).toBeTruthy());
  });

  it('任务目录初次加载失败时，不把运行误报为已删除', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    vi.mocked(cronClient.listJobs).mockRejectedValue(new Error('catalog unavailable'));
    vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([{
      id: 'exec-failed-catalog',
      jobId: 'job-failed-catalog',
      status: 'completed',
      scheduledAt: 1,
      startedAt: 1,
      completedAt: 2,
      duration: 1,
      retryAttempt: 0,
    } as never]);
    useCronStore.setState({ filterMode: 'enabled' });

    render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    expect(await screen.findByText('任务名称暂不可用')).toBeTruthy();
    expect(screen.queryByText('已删除的任务')).toBeNull();
  });

  it('运行记录 tab 用同一日归集函数显示今天的成本小计', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    const now = Date.now();
    vi.mocked(cronClient.listJobs).mockResolvedValue([{ id: 'job-1', name: '日报' } as never]);
    vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([{
      id: 'exec-cost',
      jobId: 'job-1',
      runsOn: 'local',
      status: 'completed',
      scheduledAt: now,
      startedAt: now,
      duration: 10,
      retryAttempt: 0,
      cost: 0.0123,
    } as never]);
    render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    await vi.waitFor(() => {
      const summary = screen.getByTestId('cron-daily-cost-summary');
      expect(summary.textContent).toContain('今天');
      expect(summary.textContent).toContain('$0.0123');
    });
  });

  it('缺失任务和关联会话只显示人话，运行记录与详情不泄露机器 id', async () => {
    const { cronClient } = await import('../../../src/renderer/services/cronClient');
    const executionId = '123e4567-e89b-42d3-a456-426614174000';
    const jobId = '223e4567-e89b-42d3-a456-426614174001';
    const sessionId = 'session_323e4567-e89b-42d3-a456-426614174002';
    const startedAt = new Date(2026, 10, 7, 8, 9).getTime();
    vi.mocked(cronClient.listJobs).mockResolvedValue([]);
    vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([{
      id: executionId,
      jobId,
      sessionId,
      runsOn: 'local',
      status: 'completed',
      scheduledAt: startedAt - 60_000,
      startedAt,
      completedAt: startedAt + 1_000,
      duration: 1_000,
      retryAttempt: 0,
    } as never]);

    const { container } = render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    const deletedTask = await screen.findByText('已删除的任务');
    deletedTask.click();

    await waitFor(() => {
      expect(screen.getByText('已关联的会话')).toBeTruthy();
      expect(screen.getByText('执行详情').parentElement?.querySelector('p')?.textContent)
        .toBe('已删除的任务 · 2026/11/07 08:09');
    });
    expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(container.textContent).not.toContain('session_');

    act(() => {
      useSessionStore.setState({ sessions: [{ id: sessionId, title: '季度复盘会话' } as never] });
    });
    expect(await screen.findByText('季度复盘会话')).toBeTruthy();
    expect(screen.queryByText('已关联的会话')).toBeNull();
    expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    expect(container.textContent).not.toContain('session_');
  });
});

describe('pending review tile (N-CRON-REVIEW-COUNT-LIVE)', () => {
  it('从未成功前显示破折号，成功后显示数字，之后计数失败保留上次值而非 0', async () => {
    countPendingReview.mockReset();
    countPendingReview.mockRejectedValueOnce(new Error('Load failed'));
    render(<CronCenterPanel onClose={() => undefined} />);
    expect(screen.getByTestId('cron-status-review').textContent).toContain('—');

    // 首次失败（收件箱回报 0 条也不能变成 0）
    await act(async () => { inboxProps.notify(0); });
    expect(screen.getByTestId('cron-status-review').textContent).toContain('—');

    countPendingReview.mockResolvedValueOnce(3);
    await act(async () => { inboxProps.notify(3); });
    await waitFor(() => expect(screen.getByTestId('cron-status-review').textContent).toContain('3'));

    countPendingReview.mockRejectedValueOnce(new Error('Load failed'));
    await act(async () => { inboxProps.notify(0); });
    expect(screen.getByTestId('cron-status-review').textContent).toContain('3');
    expect(screen.getByTestId('cron-status-review').textContent).not.toContain('0');
  });
});

describe('状态条数字与列表/卡片同源（N-FIX-STATUS-WORD-CONTRADICTION）', () => {
  it('「运行中」= 运行记录里 running 行数，不读 job 级 stats', async () => {
    countPendingReview.mockReset();
    countPendingReview.mockResolvedValue(0);
    const exec = (id: string, status: string) => ({
      id, jobId: `job-${id}`, status, scheduledAt: 1, startedAt: 1, completedAt: 2, duration: 1, retryAttempt: 0,
    });
    useCronStore.setState({
      stats: { jobsByStatus: { running: 0 }, successRate: 100 } as never,
      recentExecutions: [exec('a', 'running'), exec('b', 'completed'), exec('c', 'running')] as never,
    });
    render(<CronCenterPanel onClose={() => undefined} />);
    expect(screen.getByTestId('cron-status-running').textContent).toContain('2');
  });

  it('结果数保持任务折算口径，审批变化只更新审批 tile', async () => {
    countPendingReview.mockReset();
    countPendingReview.mockResolvedValue(1);
    render(<CronCenterPanel onClose={() => undefined} />);
    await act(async () => { inboxProps.notify(1); });
    await act(async () => { inboxProps.notifyParked(5); });
    await waitFor(() => expect(screen.getByTestId('cron-status-pending').querySelector('.text-2xl')?.textContent).toBe('5'));
    // 批准后卡片数下降，tile 随之变
    await act(async () => { inboxProps.notifyParked(4); });
    await waitFor(() => expect(screen.getByTestId('cron-status-pending').querySelector('.text-2xl')?.textContent).toBe('4'));
    expect(screen.getByTestId('cron-status-review').querySelector('.text-2xl')?.textContent).toBe('1');
  });
});

describe('approval and result tiles with the real AutomationReviewInbox', () => {
  beforeEach(() => {
    listPendingReview.mockResolvedValue(Array.from({ length: 3 }, (_, i) => ({
      id: `result-${i}`, sourceSessionId: `source-${i}`, type: 'cron', status: 'active',
      title: 'Weekly report', config: { pendingReview: { at: 1 } }, createdAt: 1, updatedAt: 1,
    })));
  });
  it.each(['zh', 'en'] as const)('① %s: two parked approvals match the real card title; three results stay separate', async (language) => {
    realInbox.enabled = true;
    useAppStore.setState({ language });
    countPendingReview.mockResolvedValue(3);
    listParkedApprovals.mockResolvedValue(Array.from({ length: 2 }, (_, i) => ({
      id: `approval-${i}`, sessionId: `session-${i}`, tool: 'Write',
      status: 'pending', requestedAt: 1, sessionTitle: 'Weekly report',
    })));
    render(<CronCenterPanel onClose={() => undefined} />);
    screen.getByTestId('cron-center-tab-runs').click();
    const bar = within(screen.getByTestId('cron-status-bar'));
    const approvals = bar.getByTestId('cron-status-pending');
    const results = bar.getByTestId('cron-status-review');
    const cardTitle = await screen.findByText(language === 'zh' ? '2 个操作等你确认' : /2 actions waiting for you to confirm/);
    await waitFor(() => {
      const tileNumber = Number(approvals.querySelector('.text-2xl')?.textContent);
      const cardNumber = Number(cardTitle.textContent?.match(/\d+/)?.[0]);
      expect(tileNumber).toBe(2);
      expect(tileNumber).toBe(cardNumber);
      expect(results.querySelector('.text-2xl')?.textContent).toBe('3');
    });
    expect(approvals.textContent).toContain(language === 'zh' ? '待审批' : 'To approve');
    expect(results.textContent).toContain(language === 'zh' ? '结果待看' : 'Results to view');
    expect(approvals.className).toContain('border-badge-warning/30');
    expect(results.className).toContain('border-badge-warning/30');
    expect(screen.getByTestId('cron-status-bar').className).toContain('grid-cols-4');
    for (const tile of [approvals, results]) {
      expect(tile.lastElementChild?.className).toContain('whitespace-nowrap');
    }
  });

  it.each(['zh', 'en'] as const)('② %s: zero approvals stay quiet with three results to view', async (language) => {
    realInbox.enabled = true;
    useAppStore.setState({ language });
    countPendingReview.mockResolvedValue(3);
    render(<CronCenterPanel onClose={() => undefined} />);
    const bar = within(screen.getByTestId('cron-status-bar'));
    await waitFor(() => expect(bar.getByTestId('cron-status-review').querySelector('.text-2xl')?.textContent).toBe('3'));
    const approvals = bar.getByTestId('cron-status-pending');
    expect(approvals.querySelector('.text-2xl')?.textContent).toBe('0');
    expect(approvals.className).not.toContain('border-badge-warning/30');
    expect(approvals.className).not.toContain('bg-amber-500/10');
    expect(screen.queryByTestId('parked-approval-group')).toBeNull();
    expect(approvals.textContent).toContain(language === 'zh' ? '待审批' : 'To approve');
    expect(bar.getByTestId('cron-status-review').textContent).toContain(language === 'zh' ? '结果待看' : 'Results to view');
  });
});
