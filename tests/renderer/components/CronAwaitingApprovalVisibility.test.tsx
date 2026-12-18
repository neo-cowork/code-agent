// @vitest-environment jsdom
// N-CRON-UNATTENDED-BASH-PARK-STUCK-VISIBLE：无人值守任务停在审批时，任务行/详情/运行记录
// 都要能看到 amber「等你确认」，且「去处理」把用户带到运行记录 tab（审批卡在收件箱顶部）。
// 面板级走真子组件（CronJobList/CronJobDetail/CronExecutionList），只打桩收件箱/横幅和传输边界。
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const starts = vi.hoisted(() => new Set<(event: { jobId: string; executionId: string }) => void>());
const invokeDomain = vi.hoisted(() => vi.fn());
const invoke = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('../../../src/renderer/hooks/useToast', () => ({ toast }));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  // invoke/on 供 useChannelCatalog 等子树读取频道列表/监听变更，与本文无关，给空实现即可
  default: {
    invokeDomain,
    invoke,
    on: vi.fn((channel, listener) => {
      if (channel === IPC_CHANNELS.CRON_EXECUTION_STARTED) starts.add(listener);
      return () => { starts.delete(listener); };
    }),
  },
}));
vi.mock('../../../src/renderer/utils/budgetSettingsNavigation', () => ({ openBudgetSettings: vi.fn() }));
vi.mock('../../../src/renderer/services/cronClient', () => ({
  cronClient: {
    listJobs: vi.fn().mockResolvedValue([
      { id: 'job-1', name: '每日晨报', runsOn: 'local', scheduleType: 'cron', schedule: { type: 'cron', expression: '30 8 * * *' }, action: { type: 'agent', agentType: 'default', prompt: '晨报' }, enabled: true, createdAt: 1, updatedAt: 1 },
      { id: 'job-2', name: '周报盘点', runsOn: 'local', scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * 1' }, action: { type: 'agent', agentType: 'default', prompt: '周报' }, enabled: true, createdAt: 1, updatedAt: 1 },
    ]),
    getStats: vi.fn().mockResolvedValue(null),
    getExecutions: vi.fn(),
    getRecentExecutions: vi.fn().mockResolvedValue([]),
  },
}));
// 收件箱打桩并记录收到的 refreshSignal（Rework r1：停车集合变化要传导给常驻收件箱）
const inboxSignals = vi.hoisted(() => [] as unknown[]);
vi.mock('../../../src/renderer/components/features/cron/AutomationReviewInbox', () => ({
  AutomationReviewInbox: (props: { refreshSignal?: string | number }) => {
    inboxSignals.push(props.refreshSignal);
    return <div data-testid="stub-inbox" />;
  },
}));
vi.mock('../../../src/renderer/components/features/settings/WebModeBanner', () => ({
  WebModeBanner: () => null,
}));

import { CronExecutionList } from '../../../src/renderer/components/features/cron/CronExecutionList';
import { CronExecutionDetail } from '../../../src/renderer/components/features/cron/CronExecutionDetail';
import { CronJobApprovalHint } from '../../../src/renderer/components/features/cron/CronJobApprovalHint';
import { CronCenterPanel } from '../../../src/renderer/components/features/cron/CronCenterPanel';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { cronClient } from '../../../src/renderer/services/cronClient';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { useAppStore } from '../../../src/renderer/stores/appStore';

let awaitingRunsMock: unknown[] = [];

beforeEach(() => {
  awaitingRunsMock = [];
  inboxSignals.length = 0;
  invokeDomain.mockReset();
  invoke.mockReset().mockResolvedValue([]);
  toast.info.mockReset();
  toast.error.mockReset();
  useAppStore.setState({ language: 'zh' });
  invokeDomain.mockImplementation((_domain: string, action: string) => {
    if (action === 'listAwaitingApprovalRuns') return Promise.resolve(awaitingRunsMock);
    return Promise.resolve({
      scopes: { unattended: { currentCost: 0, maxBudget: 3, usagePercentage: 0 } },
    });
  });
  // loadLatestExecution 拉 jobId 最近 1 条：job-1 给 running，其余空（loadJobs 时落 latestExecutions）
  vi.mocked(cronClient.getExecutions).mockImplementation(async (jobId: string) =>
    jobId === 'job-1'
      ? [{ id: 'exec-1', jobId: 'job-1', status: 'running', scheduledAt: 1, startedAt: 1, retryAttempt: 0 }]
      : []);
  vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([
    { id: 'exec-1', jobId: 'job-1', status: 'running', scheduledAt: 1, startedAt: 1, retryAttempt: 0 },
    { id: 'exec-2', jobId: 'job-2', status: 'completed', scheduledAt: 1, startedAt: 1, completedAt: 2, duration: 1, retryAttempt: 0 },
  ] as never);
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
    copyingJobId: null,
    error: null,
    recentExecutions: [],
  });
});

afterEach(() => {
  cleanup();
});

describe('visible run history', () => {
  const prior = { id: 'prior', jobId: 'job-2', status: 'completed', scheduledAt: 1, completedAt: 2, retryAttempt: 0 } as const;
  const next = { id: 'external', jobId: 'job-1', status: 'running', scheduledAt: 3, startedAt: 3, retryAttempt: 0 } as const;
  const history = vi.mocked(cronClient.getRecentExecutions);
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const first = () => screen.getByTestId('cron-execution-table-scroll').querySelector('tbody tr')?.textContent;
  const awaitingCalls = () => invokeDomain.mock.calls.filter(([, action]) => action === 'listAwaitingApprovalRuns');
  const visibility = async (hidden: boolean) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  };

  beforeEach(async () => {
    vi.useFakeTimers();
    history.mockClear().mockResolvedValue([prior]);
    vi.mocked(cronClient.getExecutions).mockResolvedValue([]);
    await act(async () => { render(<CronCenterPanel onClose={() => undefined} />); });
    await act(async () => { fireEvent.click(screen.getByTestId('cron-center-tab-runs')); });
    expect(first()).toContain('周报盘点完成');
    expect(history).toHaveBeenCalledTimes(1);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('shows the exact terminal first row after approval elsewhere before inbox discovery', async () => {
    const trigger = Date.now();
    history.mockResolvedValue([next, prior]);
    awaitingRunsMock = [{ executionId: next.id, requestId: 'external-card' }];
    await advance(2500);
    awaitingRunsMock = []; // B approved before A could see the card.
    expect(Date.now() - trigger).toBeLessThanOrEqual(3000);
    await advance(600);
    const completedAt = Date.now();
    history.mockResolvedValue([{ ...next, status: 'completed', completedAt }, prior]);
    await advance(900);
    expect(useCronStore.getState().recentExecutions[0]).toMatchObject({ id: next.id, status: 'completed', completedAt });
    expect(first()).toContain('每日晨报完成');
    expect(Date.now() - completedAt).toBeLessThanOrEqual(5000);
    expect(awaitingCalls()).toHaveLength(0);
  });

  it('switches a single idle timer to fast sync before parking and back on completion', async () => {
    await advance(3999);
    expect(history).toHaveBeenCalledTimes(1);
    expect(awaitingCalls()).toHaveLength(0);
    history.mockResolvedValue([next, prior]);
    await advance(1);
    expect(first()).toContain('每日晨报运行中');
    expect(history).toHaveBeenCalledTimes(2);
    expect(awaitingCalls()).toHaveLength(1);
    await advance(2000);
    expect(history).toHaveBeenCalledTimes(3);
    history.mockResolvedValue([{ ...next, status: 'completed', completedAt: 9 }, prior]);
    await advance(2000);
    expect(first()).toContain('每日晨报完成');
    expect(history).toHaveBeenCalledTimes(4);
    const count = awaitingCalls().length;
    await advance(3999);
    expect(history).toHaveBeenCalledTimes(4);
    await advance(1);
    expect(history).toHaveBeenCalledTimes(5);
    expect(awaitingCalls()).toHaveLength(count);
  });

  const start = (jobId: string, executionId = next.id as string) => {
    for (const listener of starts) listener({ jobId, executionId });
  };

  it('shows the named scheduled start before the next idle tick despite a stale history request', async () => {
    const jobs = useCronStore.getState().allJobs;
    const added = { ...jobs[0], id: 'new-job', name: '会议议程预览' };
    const catalog = vi.mocked(cronClient.listJobs).mockClear().mockResolvedValueOnce([...jobs, added]);
    let finish!: () => void;
    history.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([prior]); }))
      .mockResolvedValue([{ ...next, jobId: added.id }, prior]);
    await advance(4062);
    await act(async () => { start(added.id); start(added.id); });
    expect(catalog).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledTimes(2);
    await act(async () => { finish(); });
    await advance(1);
    expect(first()).toContain('会议议程预览运行中');
    expect(useCronStore.getState().jobs).toContainEqual(added);
    expect(useCronStore.getState().latestExecutions).toHaveProperty(added.id);
    expect(history).toHaveBeenCalledTimes(3);
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it('keeps a draft opened while the start catalog is in flight and adds the new task', async () => {
    const store = useCronStore.getState();
    const added = { ...store.jobs[0], id: 'new-job', name: '会议议程预览' };
    let finish!: () => void;
    vi.mocked(cronClient.listJobs).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve([...store.jobs.map(job => ({ ...job })), added]);
    }));
    history.mockResolvedValue([{ ...next, jobId: added.id }]);
    await act(async () => { start(added.id); });
    fireEvent.click(screen.getByTestId('cron-center-tab-jobs'));
    await act(async () => { store.openEditEditor('job-1'); });
    fireEvent.change(screen.getByDisplayValue(/^每日晨报/), { target: { value: '未保存的晨报' } });
    await act(async () => { finish(); });
    expect(screen.getByDisplayValue('未保存的晨报')).toBeTruthy();
    expect(useCronStore.getState().jobs).toContainEqual(added);
  });

  it('keeps the new name when a cold catalog arrives late', async () => {
    const jobs = useCronStore.getState().allJobs;
    const added = { ...jobs[0], id: 'cold', name: '会议议程预览' };
    let finish!: () => void;
    const catalog = vi.mocked(cronClient.listJobs).mockClear()
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(jobs); }))
      .mockResolvedValueOnce([...jobs, added]);
    await act(async () => {
      useCronStore.setState({ allJobs: [], jobs: [], jobNamesLoaded: false });
      void useCronStore.getState().loadJobs();
    });
    history.mockResolvedValue([{ ...next, jobId: added.id }]);
    await act(async () => { start(added.id); });
    expect(first()).toContain('会议议程预览运行中');
    await act(async () => { finish(); });
    expect(first()).toContain('会议议程预览运行中');
    expect(useCronStore.getState().jobs).toContainEqual(added);
    expect(catalog).toHaveBeenCalledTimes(2);
  });

  it('listens only in visible history and skips catalog reads for known starts', async () => {
    const catalog = vi.mocked(cronClient.listJobs).mockClear();
    expect(starts.size).toBe(1);
    history.mockResolvedValue([next]);
    await act(async () => { start(next.jobId); });
    expect(first()).toContain('每日晨报运行中');
    expect(catalog).not.toHaveBeenCalled();
    await visibility(true);
    expect(starts.size).toBe(0);
    await visibility(false);
    expect(starts.size).toBe(1);
    fireEvent.click(screen.getByTestId('cron-center-tab-jobs'));
    expect(starts.size).toBe(0);
    await act(async () => { fireEvent.click(screen.getByTestId('cron-center-tab-runs')); });
    cleanup();
    expect(starts.size).toBe(0);
  });

  it('resolves an externally created job once and keeps genuinely deleted jobs distinct', async () => {
    const catalog = vi.mocked(cronClient.listJobs);
    const jobs = useCronStore.getState().allJobs;
    const added = { ...jobs[0], id: 'new-job', name: '会议议程预览' };
    catalog.mockClear().mockResolvedValueOnce([...jobs, added]);
    const external = { ...next, jobId: added.id };
    const deleted = { ...prior, id: 'older', jobId: 'deleted-job' };
    history.mockResolvedValue([external, prior, deleted]);
    await advance(4000);
    expect(first()).toContain('会议议程预览运行中');
    expect(screen.getAllByText('已删除的任务')).toHaveLength(1);
    history.mockResolvedValue([{ ...external, status: 'completed', completedAt: 9 }, prior, deleted]);
    await advance(2000);
    expect(first()).toContain('会议议程预览完成');
    await advance(8000);
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  it.each(['openEditEditor', 'openCopyEditor'] as const)(
    'keeps the unsaved draft in %s when another window creates a scheduled run',
    async (open) => {
      fireEvent.click(screen.getByTestId('cron-center-tab-jobs'));
      const store = useCronStore.getState();
      await act(async () => { store[open]('job-1'); });
      const draft = '周一会议议程（尚未保存）';
      fireEvent.change(screen.getByDisplayValue(/^每日晨报/), { target: { value: draft } });
      expect(screen.getByDisplayValue(draft)).toBeTruthy();

      // IPC deserializes fresh objects even for unchanged jobs.
      const added = { ...store.jobs[0], id: 'external-job', name: '会议议程预览' };
      const catalog = vi.mocked(cronClient.listJobs).mockClear();
      catalog.mockResolvedValueOnce([...store.jobs.map(job => ({ ...job })), added]);
      history.mockResolvedValue([{ ...next, jobId: added.id }, prior]);
      await advance(4000);
      expect(useCronStore.getState().recentExecutions[0].jobId).toBe(added.id);
      expect((screen.getByDisplayValue(/每日晨报|周一会议议程/) as HTMLInputElement).value).toBe(draft);

      expect(catalog).not.toHaveBeenCalled();
      await act(async () => { store.closeEditor(); });
      expect(catalog).toHaveBeenCalledTimes(1);
      await act(async () => { fireEvent.click(screen.getByTestId('cron-center-tab-runs')); });
      expect(first()).toContain('会议议程预览运行中');
    },
  );

  it('skips busy ticks, catches up on return and stops when hidden or unmounted', async () => {
    let finish!: () => void;
    history.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve([prior]); }));
    await advance(12000);
    expect(history).toHaveBeenCalledTimes(2);
    await visibility(true);
    await act(async () => { finish(); });
    await advance(8000);
    expect(history).toHaveBeenCalledTimes(2);
    history.mockResolvedValue([next, prior]);
    await visibility(false);
    expect(first()).toContain('每日晨报运行中');
    expect(history).toHaveBeenCalledTimes(3);
    await visibility(true);
    await advance(8000);
    expect(history).toHaveBeenCalledTimes(3);
    await visibility(false);
    expect(history).toHaveBeenCalledTimes(4);
    cleanup();
    await advance(8000);
    expect(history).toHaveBeenCalledTimes(4);
  });
});

describe('无人值守等批准可见性（N-CRON-UNATTENDED-BASH-PARK-STUCK-VISIBLE）', () => {
  it.each(['allow', 'deny'] as const)('history row shares the inline approval state and clears immediately after %s', async (response) => {
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', sessionId: 'sess-1', requestedAt: 1 }];
    const scroll = vi.fn();
    const originalScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scroll;
    invoke.mockImplementation(async (channel: string) => {
      if (channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE) {
        awaitingRunsMock = [];
        return { outcome: 'delivered' };
      }
      return [];
    });
    try {
      render(<CronCenterPanel onClose={() => undefined} />);
      const badge = await screen.findByTestId('cron-exec-awaiting-approval');
      expect(badge.textContent).toBe('等你确认');
      fireEvent.click(badge);
      const entry = screen.getByTestId('cron-detail-awaiting-approval-hint').parentElement;
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
      expect(document.activeElement).toBe(entry);
      expect(screen.getByTestId('cron-center-tab-jobs').getAttribute('aria-selected')).toBe('true');
      expect(screen.getAllByTestId('cron-detail-parked-approve')).toHaveLength(1);
      fireEvent.click(screen.getByTestId(response === 'allow' ? 'cron-detail-parked-approve' : 'cron-detail-parked-reject'));
      await vi.waitFor(() => {
        expect(screen.queryByTestId('cron-exec-awaiting-approval')).toBeNull();
        expect(screen.queryByTestId('cron-detail-awaiting-approval-hint')).toBeNull();
      }, { timeout: 900 });
      expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, 'req-1', response, 'sess-1');
    } finally {
      HTMLElement.prototype.scrollIntoView = originalScroll;
    }
  });

  it.each(['allow', 'deny'] as const)('Jobs inline %s sends requestId/sessionId and refreshes every surface before the next poll', async (response) => {
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', sessionId: 'sess-1', requestedAt: 1 }];
    let finish!: (result: { outcome: string }) => void;
    invoke.mockImplementation((channel: string) => channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE
      ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve([]));
    render(<CronCenterPanel onClose={() => undefined} />);
    const approve = await screen.findByTestId('cron-detail-parked-approve');
    const reject = screen.getByTestId('cron-detail-parked-reject');
    expect(approve.textContent).toBe('批准');
    expect(reject.textContent).toBe('拒绝');
    const sync = vi.spyOn(useCronStore.getState(), 'syncRunningExecutions');
    const loadsBefore = invokeDomain.mock.calls.filter(([, action]) => action === 'listAwaitingApprovalRuns').length;
    fireEvent.click(response === 'allow' ? approve : reject);
    expect(invoke).toHaveBeenCalledWith(IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, 'req-1', response, 'sess-1');
    expect((approve as HTMLButtonElement).disabled).toBe(true);
    expect((reject as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(reject);
    expect(invoke.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE)).toHaveLength(1);
    awaitingRunsMock = [];
    finish({ outcome: 'delivered' });
    await vi.waitFor(() => {
      expect(screen.queryByTestId('cron-detail-awaiting-approval-hint')).toBeNull();
      expect(screen.queryByTestId('cron-job-awaiting-approval')).toBeNull();
      expect(sync).toHaveBeenCalled();
      expect(inboxSignals.at(-1)).toBe(':1');
      expect(invokeDomain.mock.calls.filter(([, action]) => action === 'listAwaitingApprovalRuns').length).toBeGreaterThan(loadsBefore);
    }, { timeout: 900 });
    expect(screen.getByTestId('cron-center-tab-jobs').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('cron-center-tab-runs'));
    await vi.waitFor(() => expect(screen.queryByTestId('cron-exec-awaiting-approval')).toBeNull());
    sync.mockRestore();
  });

  it.each([{ outcome: 'lost_race' }, { orphaned: true }])('Jobs inline stale approval %j shows the inbox toast and refreshes', async (result) => {
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-stale', requestedAt: 1 }];
    invoke.mockImplementation(async (channel: string) => {
      if (channel !== IPC_CHANNELS.AGENT_PERMISSION_RESPONSE) return [];
      awaitingRunsMock = [];
      return result;
    });
    render(<CronCenterPanel onClose={() => undefined} />);
    fireEvent.click(await screen.findByTestId('cron-detail-parked-approve'));
    await vi.waitFor(() => {
      expect(toast.info).toHaveBeenCalledWith(expect.any(String));
      expect(screen.queryByTestId('cron-detail-awaiting-approval-hint')).toBeNull();
      expect(inboxSignals.at(-1)).toBe(':1');
    }, { timeout: 900 });
    expect(toast.info.mock.calls[0][0]).toBe('该审批已失效（发起它的运行已结束），已标记过期');
  });

  // N-FIX-PARKED-APPROVAL-CHANNEL-WRITE-VOIDED-ON-RESTART-FU1 r2：重启后由台账执行了的批准不是「已失效」。
  it('Jobs inline approval executed from the ledger after restart shows no stale toast', async () => {
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-resumed', requestedAt: 1 }];
    invoke.mockImplementation(async (channel: string) => {
      if (channel !== IPC_CHANNELS.AGENT_PERMISSION_RESPONSE) return [];
      awaitingRunsMock = [];
      return { requestId: 'req-resumed', outcome: 'no_orchestrator', resumed: 'executed' };
    });
    render(<CronCenterPanel onClose={() => undefined} />);
    fireEvent.click(await screen.findByTestId('cron-detail-parked-approve'));
    await vi.waitFor(() => {
      expect(screen.queryByTestId('cron-detail-awaiting-approval-hint')).toBeNull();
      expect(inboxSignals.at(-1)).toBe(':1');
    }, { timeout: 900 });
    expect(toast.info).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('Jobs inline IPC failure shows the inbox error toast, refreshes and re-enables controls', async () => {
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', requestedAt: 1 }];
    invoke.mockImplementation(async (channel: string) => {
      if (channel === IPC_CHANNELS.AGENT_PERMISSION_RESPONSE) throw new Error('delivery failed');
      return [];
    });
    render(<CronCenterPanel onClose={() => undefined} />);
    fireEvent.click(await screen.findByTestId('cron-detail-parked-reject'));
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expect.any(String));
      expect((screen.getByTestId('cron-detail-parked-approve') as HTMLButtonElement).disabled).toBe(false);
      expect(inboxSignals.at(-1)).toBe('req-1:1');
    }, { timeout: 900 });
  });

  it('Jobs inline controls reuse English approval labels', async () => {
    useAppStore.setState({ language: 'en' });
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', requestedAt: 1 }];
    render(<CronCenterPanel onClose={() => undefined} />);
    expect((await screen.findByTestId('cron-detail-parked-approve')).textContent).toBe('Approve');
    expect(screen.getByTestId('cron-detail-parked-reject').textContent).toBe('Reject');
  });

  it('有 running 执行且该 job 停在审批：任务列表只给命中 job 换 badge，收尾后 badge 消失', async () => {
    render(<CronCenterPanel onClose={() => undefined} />);

    // 面板挂载后拉到 running 执行 → 立即发起第一轮 listAwaitingApprovalRuns
    await vi.waitFor(() => {
      expect(invokeDomain).toHaveBeenCalledWith('domain:sessionAutomation', 'listAwaitingApprovalRuns', {});
    });
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', requestedAt: 1 }];

    await vi.waitFor(
      () => {
        const badges = screen.getAllByTestId('cron-job-awaiting-approval');
        expect(badges).toHaveLength(1);
        expect(badges[0].textContent).toBe('等你确认');
        expect(badges[0].closest('button')!.textContent).toContain('每日晨报');
      },
      { timeout: 3000 },
    );
    const otherRow = screen.getByText('周报盘点').closest('button')!;
    expect(otherRow.querySelector('[data-testid="cron-job-awaiting-approval"]')).toBeNull();

    // Rework r1：停车集合出现 → 常驻收件箱收到变化的 refreshSignal（停车审批卡要重拉）
    expect(inboxSignals).toContain('req-1');

    // 批准/拒绝后下一轮轮询返回空 → badge 消失（2s 间隔，放宽到 3s）
    awaitingRunsMock = [];
    await vi.waitFor(
      () => {
        expect(screen.queryByTestId('cron-job-awaiting-approval')).toBeNull();
      },
      { timeout: 3000 },
    );
    // 集合清空 → 信号回到空串，收件箱随之再拉一轮（卡撤下）
    expect(inboxSignals[inboxSignals.length - 1]).toBe('');
  });

  it('没有任何 running 执行时不发起等批准轮询', async () => {
    vi.mocked(cronClient.getRecentExecutions).mockResolvedValue([
      { id: 'exec-2', jobId: 'job-2', status: 'completed', scheduledAt: 1, startedAt: 1, completedAt: 2, duration: 1, retryAttempt: 0 },
    ] as never);
    // 两个 running 信号源（latestExecutions / recentExecutions）都得是完成态
    vi.mocked(cronClient.getExecutions).mockResolvedValue([] as never);
    render(<CronCenterPanel onClose={() => undefined} />);

    // 任务 tab 的挂载刷新走 listJobs + getExecutions（每 job 最近一次），不拉运行记录；
    // 等任务列表真正渲染出来（latestExecutions 已落 store），再断言没发起过轮询。
    await vi.waitFor(() => {
      expect(screen.getByText('周报盘点')).toBeTruthy();
    });
    expect(
      invokeDomain.mock.calls.filter(([, action]) => action === 'listAwaitingApprovalRuns'),
    ).toHaveLength(0);
  });

  it('任务详情显示等批准提示，「去处理」切到运行记录 tab，运行行也带 badge（④）', async () => {
    render(<CronCenterPanel onClose={() => undefined} />);
    awaitingRunsMock = [{ jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', requestedAt: 1 }];

    await vi.waitFor(
      () => {
        expect(screen.getAllByTestId('cron-job-awaiting-approval')).toHaveLength(1);
      },
      { timeout: 3000 },
    );

    // loadJobs 后默认选中 jobs[0]（job-1），任务详情已在右侧
    expect(screen.getByTestId('cron-detail-awaiting-approval').textContent).toBe('等你确认');
    expect(screen.getByTestId('cron-detail-awaiting-approval-hint').textContent).toContain('等你确认操作');

    fireEvent.click(screen.getByTestId('cron-detail-awaiting-approval-action'));
    expect(screen.getByTestId('cron-center-tab-runs').getAttribute('aria-selected')).toBe('true');

    await vi.waitFor(
      () => {
        const execBadge = screen.getByTestId('cron-exec-awaiting-approval');
        expect(execBadge.textContent).toBe('等你确认');
      },
      { timeout: 3000 },
    );
  });
  it('⑤ 带 commandPreview：详情提示与运行行 chip 显示「等你确认：<预览>」；无预览保持原文案', async () => {
    render(<CronCenterPanel onClose={() => undefined} />);
    awaitingRunsMock = [{
      jobId: 'job-1', executionId: 'exec-1', requestId: 'req-1', requestedAt: 1,
      tool: 'Bash', commandPreview: 'node scripts/refresh-wechat.js --since yesterday --verbose-long-flag',
    }];

    await vi.waitFor(
      () => {
        expect(screen.getAllByTestId('cron-job-awaiting-approval')).toHaveLength(1);
      },
      { timeout: 3000 },
    );
    const hint = screen.getByTestId('cron-detail-awaiting-approval-hint').textContent ?? '';
    expect(hint).toContain('等你确认：运行命令');
    expect(hint).not.toContain('node scripts/refresh-wechat');
    expect(hint).not.toContain('--verbose-long-flag');

    fireEvent.click(screen.getByTestId('cron-detail-awaiting-approval-action'));
    await vi.waitFor(
      () => {
        const chip = screen.getByTestId('cron-exec-awaiting-approval');
        expect(chip.textContent).toContain('等你确认：运行命令');
        expect(chip.className).toContain('whitespace-nowrap');
        expect(chip.className).toContain('max-w-[180px]');
        expect(chip.getAttribute('title')).toBe('等你确认：运行命令');
      },
      { timeout: 3000 },
    );
  });
});


describe.each(['zh', 'en'] as const)('shared approval labels (%s)', (language) => {
  describe.each(['list', 'detail', 'hint'] as const)('%s surface', (surface) => {
    it.each([
      { tool: 'Write', preview: '/Users/example/Documents/morning-notes/today-plan.md', name: 'today-plan.md' },
      { tool: 'Edit', preview: '/Users/example/Documents/morning-notes/today-plan.md', name: 'today-plan.md' },
      { tool: 'Append', preview: '/Users/example/Documents/morning-notes/today-plan.md', name: 'today-plan.md' },
      { tool: 'Write', preview: 'C:\\Users\\example\\Documents\\reading-list.md', name: 'reading-list.md' },
      { tool: 'Write', preview: 'weekly-report.md', name: 'weekly-report.md' },
      { tool: 'Write', preview: '周报.md', name: '周报.md' },
      { tool: 'Bash', preview: 'ls -la /Users/example/Documents && echo ready', name: null },
      { tool: 'Bash', preview: '/usr/bin/id', name: null },
    ])('does not expose raw $tool preview: $preview', (item) => {
      useAppStore.setState({ language });
      const run = { jobId: 'job-1', executionId: 'exec-1', requestId: 'request-1', sessionId: 'session-1', requestedAt: 1, tool: item.tool, commandPreview: item.preview };
      const execution = { id: 'exec-1', jobId: 'job-1', status: 'running' as const, scheduledAt: 1, retryAttempt: 0 };
      render(surface === 'list'
        ? <CronExecutionList executions={[execution]} selectedExecutionId={null} onSelectExecution={() => undefined} awaitingByJobId={new Map([['job-1', run]])} />
        : surface === 'detail'
          ? <CronExecutionDetail execution={execution} awaitingRun={run} />
          : <CronJobApprovalHint run={run} />);
      const name = item.name ?? (language === 'zh' ? '运行命令' : 'Run command');
      const expected = `${language === 'zh' ? '等你确认：' : 'Needs your approval: '}${name}`;
      const id = surface === 'list' ? 'cron-exec-awaiting-approval' : surface === 'detail' ? 'cron-exec-detail-awaiting-approval-hint' : 'cron-detail-awaiting-approval-hint';
      const element = screen.getByTestId(id);
      expect(element.textContent).toContain(expected);
      if (item.preview !== item.name) expect(element.textContent).not.toContain(item.preview);
      expect(element.textContent).not.toMatch(/\/Users\/|C:\\|ls -la|echo ready/);
      if (surface === 'list') expect(element.getAttribute('title')).toBe(expected);
    });
  });
});
