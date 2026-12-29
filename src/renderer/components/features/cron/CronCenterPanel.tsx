// ============================================================================
// CronCenterPanel —— 自动化中心整页外壳。
// 2026-07-27 批C4（WorkBuddy 式结构改造，产品负责人拍板）：pill 导航「定时任务 | 运行记录」。
//   * 定时任务 tab：状态条 → 推荐模板（独立成块）→ 任务列表+详情工作台
//   * 运行记录 tab：待过目收件箱（本质是运行结果的子集）→ 跨任务执行流（点击看详情）
// 页首四格状态条是全页状态锚点：数据复用 cronStore.stats（运行中=jobsByStatus.running、
// 成功率=outcomeSuccessRate，缺省回落 successRate）+ 收件箱回传的待过目数（与侧栏角标同一琥珀色视觉语言）。
// 布局契约（2026-07-27 UX 收尾 1.4）：页级横向 padding 统一 px-6（PageContent 契约），
// 状态条卡片走统一卡片语言（rounded-lg border-zinc-800 bg-zinc-900/70）；
// 底部列表+详情双栏为全 bleed 工作台区，padding 由页内面板自管。
// 滚动契约（2026-07-26 打磨批 D D0）：header 以下整体是页级滚动区（overflow-y-auto）——
// 顶区全是 shrink-0，工作台 grid 用 flex-[1_0_420px]：高屏 grow 占满剩余空间，
// 矮屏不低于 420px、整页可滚到达。
// 详情按内容撑高工作台，不能再以 containment/overflow 裁出第二层滚动区。
// ============================================================================

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock3, WalletCards } from 'lucide-react';
import { IPC_CHANNELS, IPC_DOMAINS } from '@shared/ipc';
import { CRON_HISTORY_TIMEOUTS } from '@shared/constants/timeouts';
import { CRON_EVENT_TRIGGER } from '@shared/constants/cronEventTrigger';
import { filterVisibleCronJobs, useCronStore } from '../../../stores/cronStore';
import { useAppStore } from '../../../stores/appStore';
import { useI18n } from '../../../hooks/useI18n';
import ipcService from '../../../services/ipcService';
import { sessionAutomationClient } from '../../../services/sessionAutomationClient';
import type { AwaitingApprovalRun } from '@shared/contract/sessionAutomation';
import { usePageReturnPosition } from '../../../hooks/usePageReturn';
import { createLogger } from '../../../utils/logger';
import { openBudgetSettings } from '../../../utils/budgetSettingsNavigation';
import { CronJobList } from './CronJobList';
import { RoleWakeApprovalRuns } from './RoleWakeApprovalRuns';
import { AutomationReviewInbox } from './AutomationReviewInbox';
import { CronFeaturedTemplates } from './CronFeaturedTemplates';
import { CronJobDetail } from './CronJobDetail';
import { CronJobEditor } from './CronJobEditor';
import { CronExecutionList } from './CronExecutionList';
import { CronExecutionDetail } from './CronExecutionDetail';
import { FlatFeeBudgetNote } from './FlatFeeBudgetNote';
import { CronDailyCostSummary } from './CronDailyCostSummary';
import { getJobDisplayName, isBuiltinMaintenanceJob } from './builtinJobDisplay';
import { WebModeBanner } from '../settings/WebModeBanner';
import { FullScreenPage, FullScreenPageHeader } from '../shared/FullScreenPage';
import { Button } from '../../primitives';

interface CronCenterPanelProps {
  onClose: () => void;
}

type CronCenterTab = 'jobs' | 'runs';

function readCronSearchParam(name: string): string | null {
  if (typeof window === 'undefined') return null;
  return new URLSearchParams(window.location.search).get(name);
}

interface UnattendedBudgetStatus {
  currentCost: number;
  maxBudget: number;
  usagePercentage: number;
}

interface ScopedBudgetStatusResponse {
  scopes?: { unattended?: UnattendedBudgetStatus };
}

function formatUsd(value: number): string {
  return `$${value.toFixed(2)}`;
}

const logger = createLogger('CronCenterPanel');

const StatusTile: React.FC<{ label: string; value: string; attention?: boolean; testId: string }> = ({
  label,
  value,
  attention = false,
  testId,
}) => (
  <div
    className={`rounded-lg border px-4 py-3 ${
      attention ? 'border-badge-warning/30 bg-amber-500/10' : 'border-zinc-800 bg-zinc-900/70'
    }`}
    data-testid={testId}
  >
    <div className={`text-2xl font-semibold tabular-nums ${attention ? 'text-badge-warning' : 'text-zinc-100'}`}>
      {value}
    </div>
    <div className="mt-0.5 whitespace-nowrap text-xs text-zinc-500">{label}</div>
  </div>
);

export const CronCenterPanel: React.FC<CronCenterPanelProps> = ({ onClose }) => {
  const { t, language } = useI18n();
  const cc = t.cronCenter;
  const {
    jobs,
    allJobs,
    jobNamesLoaded,
    stats,
    selectedJobId,
    locationFilter,
    searchQuery,
    isEditorOpen,
    editingJobId,
    copyingJobId,
    isLoading,
    error,
    refresh,
    closeEditor,
    recentExecutions,
    latestExecutions,
    syncMailSourceIssues,
  } = useCronStore();
  const [activeTab, setActiveTab] = useState<CronCenterTab>(
    () => (readCronSearchParam('cronTab') === 'runs' ? 'runs' : 'jobs'),
  );
  usePageReturnPosition({ page: 'automation', runs: activeTab === 'runs' });
  const runsRequested = useAppStore((s) => s.cronCenterRunsRequested);
  const jobDetailRequested = useAppStore((s) => s.cronCenterJobDetailRequested);
  const [jobDetailVisit, setJobDetailVisit] = useState<{ jobId: string; sessionId?: string; visit: number } | null>(null);
  useEffect(() => {
    if (!runsRequested) return;
    setActiveTab('runs');
    useAppStore.getState().clearCronCenterRunsRequest();
  }, [runsRequested]);
  useEffect(() => {
    if (!jobDetailRequested) return;
    setActiveTab('jobs');
    setJobDetailVisit((previous) => ({
      ...jobDetailRequested,
      visit: (previous?.visit ?? 0) + 1,
    }));
    useAppStore.getState().clearCronCenterJobDetailRequest();
  }, [jobDetailRequested]);
  useEffect(() => {
    if (!jobDetailRequested && jobDetailVisit
      && (activeTab === 'runs' || (selectedJobId && selectedJobId !== jobDetailVisit.jobId))) {
      setJobDetailVisit(null);
    }
  }, [activeTab, selectedJobId, jobDetailVisit, jobDetailRequested]);
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(
    () => readCronSearchParam('execution'),
  );
  // 待过目数以 IPC countPendingReview（服务侧按**任务**折算）为真源：收件箱的回传只当
  // 「列表变了，该重取了」的触发信号（回传值是按记录数，同一任务跑 3 轮会虚报 3）。
  // IPC 失败时保留上次值并 warn 留痕（从未成功过为 null，tile 显示破折号），不回落成假 0。
  // 回调必须稳定（收件箱 effect 依赖它）。
  const [pendingReviewCount, setPendingReviewCount] = useState<number | null>(null);
  const refreshPendingReviewCount = useCallback(() => {
    void sessionAutomationClient
      .countPendingReview()
      .then((count) => {
        if (typeof count === 'number') setPendingReviewCount(count);
      })
      .catch((error) => {
        logger.warn('Failed to load per-task pending review count, keeping last known value', {
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      });
  }, []);
  const [parkedPendingCount, setParkedPendingCount] = useState(0);
  const [draftPendingCount, setDraftPendingCount] = useState(0);
  const [unattendedBudgetStatus, setUnattendedBudgetStatus] = useState<UnattendedBudgetStatus | null>(null);
  // 无人值守停车可见性（N-CRON-UNATTENDED-BASH-PARK-STUCK）：仅在面板挂载且存在 running
  // 执行时每 2s 拉「等批准」运行（批准/拒绝后下一轮即消失，任务行回到运行中）。
  const [awaitingRuns, setAwaitingRuns] = useState<AwaitingApprovalRun[]>([]);
  // Skip busy timer ticks. Explicit refreshes (especially after approval) need
  // a fresh response even if a request started before the decision.
  const mounted = useRef(false);
  const historyRequest = useRef<Promise<void> | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const queuedRefresh = useRef<Promise<void> | null>(null);
  const refreshHistory = useCallback(async (reason: 'enter' | 'refresh' | 'poll'): Promise<void> => {
    if (historyRequest.current) {
      if (reason === 'poll') return;
      // Share one trailing read among invalidations received during the same request.
      queuedRefresh.current ??= historyRequest.current.then(() => {
        queuedRefresh.current = null;
        return refreshHistory(reason);
      });
      return queuedRefresh.current;
    }
    if (!mounted.current || document.hidden) return;
    const store = useCronStore.getState();
    historyRequest.current = reason === 'enter' ? store.loadRecentExecutions() : store.syncRunningExecutions();
    try {
      await historyRequest.current;
    } finally {
      historyRequest.current = null;
    }
  }, []);
  const discoverParkedRun = useCallback(() => {
    void refreshHistory('poll');
  }, [refreshHistory]);
  const awaitingLoadVersion = useRef(0);
  const [inboxRefreshVersion, setInboxRefreshVersion] = useState(0);
  const loadAwaitingRuns = useCallback(async () => {
    const version = ++awaitingLoadVersion.current;
    try {
      const runs = await sessionAutomationClient.listAwaitingApprovalRuns();
      if (version === awaitingLoadVersion.current) setAwaitingRuns(Array.isArray(runs) ? runs : []);
    } catch (error) {
      logger.warn('Failed to load awaiting-approval runs', {
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);
  const handleApprovalResolved = useCallback(async () => {
    // Refresh all mounted surfaces even when the request was stale or delivery failed.
    setInboxRefreshVersion((version) => version + 1);
    refreshPendingReviewCount();
    await Promise.all([loadAwaitingRuns(), refreshHistory('refresh')]);
  }, [loadAwaitingRuns, refreshHistory, refreshPendingReviewCount]);
  // A first/event wake may have a parked approval without any cron execution.
  // The always-mounted inbox discovers those rows and supplies its pending count.
  const hasRunningExecution =
    parkedPendingCount > 0 ||
    recentExecutions.some((execution) => execution.status === 'running') ||
    Object.values(latestExecutions).some((execution) => execution?.status === 'running');
  useEffect(() => {
    if (!hasRunningExecution) setAwaitingRuns((prev) => (prev.length === 0 ? prev : []));
    let timer: number | undefined;
    const stop = () => {
      window.clearInterval(timer);
      awaitingLoadVersion.current += 1;
    };
    const start = () => {
      if (hasRunningExecution) void loadAwaitingRuns();
      timer = window.setInterval(() => {
        if (document.hidden) return;
        void refreshHistory('poll');
        if (hasRunningExecution) void loadAwaitingRuns();
      }, hasRunningExecution ? CRON_HISTORY_TIMEOUTS.ACTIVE : CRON_HISTORY_TIMEOUTS.IDLE);
    };
    const onVisibilityChange = () => {
      stop();
      if (!document.hidden) {
        void refreshHistory('refresh');
        start();
      }
    };
    if (!document.hidden) start();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [hasRunningExecution, loadAwaitingRuns, refreshHistory]);
  const awaitingByJobId = useMemo(() => {
    const map = new Map<string, AwaitingApprovalRun>();
    for (const run of awaitingRuns) if (run.jobId) map.set(run.jobId, run);
    return map;
  }, [awaitingRuns]);
  // 等批准集合指纹（Rework r1）：轮询每 2s 换新数组，但内容不变时指纹不变。
  // 集合变化（停车出现/被应答消失）时驱动收件箱重拉，徽章与收件箱不再各说各话。
  const awaitingRefreshSignal = useMemo(
    () => awaitingRuns.map((run) => run.requestId).sort().join('|'),
    [awaitingRuns],
  );

  useEffect(() => {
    refresh();
    // Sync open Automations views whenever a background cron execution settles
    // (including login-wall pause transitions) or the job catalog changes from chat/tools.
    if (typeof ipcService.on !== 'function') return undefined;
    const stops = [
      ipcService.on(IPC_CHANNELS.CRON_EXECUTION_SETTLED, () => { void refresh(); }),
      ipcService.on(IPC_CHANNELS.CRON_JOBS_CHANGED, () => {
        if (!useCronStore.getState().isEditorOpen) void refresh();
      }),
    ];
    return () => stops.forEach((stop) => stop?.());
  }, [refresh]);

  const hasEnabledMailJob = jobs.some(({ enabled, schedule }) =>
    enabled && schedule.type === 'event' && schedule.source === 'connector' && schedule.connector === 'mail',
  );
  useEffect(() => {
    if (activeTab !== 'jobs' || !hasEnabledMailJob) return;
    let busy = false;
    const timer = window.setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        await syncMailSourceIssues();
      } finally {
        busy = false;
      }
    }, CRON_EVENT_TRIGGER.MAIL_POLL_TICK_MS);
    return () => window.clearInterval(timer);
  }, [activeTab, hasEnabledMailJob, syncMailSourceIssues]);

  useEffect(() => {
    let active = true;
    void ipcService
      .invokeDomain<ScopedBudgetStatusResponse>(IPC_DOMAINS.SETTINGS, 'getBudgetStatus')
      .then((status) => {
        if (active) setUnattendedBudgetStatus(status?.scopes?.unattended ?? null);
      })
      .catch(() => {
        if (active) setUnattendedBudgetStatus(null);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'runs' || typeof ipcService.on !== 'function') return;
    let unsubscribe: (() => void) | undefined;
    const listen = () => {
      unsubscribe?.();
      unsubscribe = undefined;
      if (document.hidden) return;
      let lastExecutionId: string | undefined;
      unsubscribe = ipcService.on(IPC_CHANNELS.CRON_EXECUTION_STARTED, ({ executionId, jobId }) => {
        if (document.hidden || lastExecutionId === executionId) return;
        lastExecutionId = executionId;
        void refreshHistory('refresh');
        const store = useCronStore.getState();
        if (!store.isEditorOpen && !store.allJobs.some(job => job.id === jobId) && !store.jobs.some(job => job.id === jobId)) {
          void store.loadJobs();
        }
      });
    };
    listen();
    document.addEventListener('visibilitychange', listen);
    return () => {
      unsubscribe?.();
      document.removeEventListener('visibilitychange', listen);
    };
  }, [activeTab, refreshHistory]);

  // 运行记录 tab 首次进入/切回时拉最新执行流
  useEffect(() => {
    if (activeTab === 'runs') void refreshHistory('enter');
  }, [activeTab, refreshHistory]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isEditorOpen) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isEditorOpen, onClose]);

  const visibleJobs = useMemo(
    () => filterVisibleCronJobs(jobs, searchQuery, locationFilter, language),
    [jobs, searchQuery, locationFilter, language],
  );

  const selectedJob = useMemo(() => {
    if (selectedJobId) {
      const matched = visibleJobs.find((job) => job.id === selectedJobId);
      if (matched) return matched;
    }
    return visibleJobs.find((job) => !isBuiltinMaintenanceJob(job)) ?? null;
  }, [visibleJobs, selectedJobId]);
  const revealLatestRun = !!jobDetailVisit && jobDetailVisit.jobId === selectedJob?.id;

  useEffect(() => {
    // 选中回写只在「可见列表可信」时执行。挂载首轮 render 闭包里的 isLoading 是 false，
    // 但 refresh effect（声明在前）已同步把 store.isLoading 置 true、jobs 尚未返回——
    // 此时可见列表不可信，不能把通知点击在面板挂载前 selectJob 预设好的 selectedJobId
    // 覆写成 null（否则 loadJobs 完成后回落选中第一个任务，PR review r1）。
    // 读 store 的实时 isLoading：加载期间不动 selectedJobId，交给 loadJobs 的
    // resolveSelectedCronJobId 按新可见列表收敛；加载完成后本 effect 随依赖重跑再收敛。
    if (isLoading || useCronStore.getState().isLoading) return;
    const nextSelectedJobId = selectedJob?.id ?? null;
    if (nextSelectedJobId !== selectedJobId) {
      useCronStore.setState({ selectedJobId: nextSelectedJobId });
    }
  }, [isLoading, selectedJob, selectedJobId]);

  const editingJob = useMemo(
    () => jobs.find((job) => job.id === editingJobId) || null,
    [jobs, editingJobId]
  );

  const copyingJob = useMemo(
    () => jobs.find((job) => job.id === copyingJobId) || null,
    [jobs, copyingJobId]
  );

  const jobNameById = useMemo(
    () => Object.fromEntries(
      [...allJobs, ...jobs].map((job) => [job.id, getJobDisplayName(job, language)]),
    ),
    [allJobs, jobs, language]
  );

  // A run can precede the next catalog load when another window creates
  // its job. Check missing IDs once, even if a deleted job stays in history.
  const [checkedCatalog, setCheckedCatalog] = useState(() => ({
    jobs: allJobs,
    ids: new Set<string>(),
  }));
  const missingJobIds = useMemo(() => recentExecutions
    .map(({ jobId }) => jobId)
    .filter((id) => !Object.hasOwn(jobNameById, id)), [recentExecutions, jobNameById]);
  const needsCatalog = checkedCatalog.jobs === allJobs
    && missingJobIds.some((id) => !checkedCatalog.ids.has(id));
  useEffect(() => {
    // loadJobs replaces the editor's job/copySource. Leave missing IDs
    // unchecked until close so the pending lookup resumes without losing a draft.
    if (isEditorOpen || !jobNamesLoaded || isLoading) return;
    if (checkedCatalog.jobs !== allJobs || needsCatalog) {
      setCheckedCatalog({ jobs: allJobs, ids: new Set(missingJobIds) });
      if (needsCatalog) void useCronStore.getState().loadJobs();
    }
  }, [allJobs, checkedCatalog, isEditorOpen, isLoading, jobNamesLoaded, missingJobIds, needsCatalog]);
  const namesReady = jobNamesLoaded && !isLoading && !needsCatalog;

  const runsOnByJobId = useMemo(
    () => Object.fromEntries(jobs.map((job) => [job.id, job.runsOn])),
    [jobs]
  );

  const selectedExecution = useMemo(
    () => recentExecutions.find((execution) => execution.id === selectedExecutionId) || null,
    [recentExecutions, selectedExecutionId]
  );

  // 「运行中」与「待过目」都从列表/卡片实际渲染的行推出，不再读 job 级 stats 或另一路请求
  const runningCount = new Set([
    ...recentExecutions.filter((execution) => execution.status === 'running').map((execution) => execution.id),
    ...Object.values(latestExecutions).flatMap((execution) => (execution?.status === 'running' ? [execution.id] : [])),
  ]).size;

  const pendingActionCount = parkedPendingCount + draftPendingCount;
  const pendingTotal = (pendingReviewCount ?? 0) + pendingActionCount;

  const tabs: Array<{ key: CronCenterTab; label: string }> = [
    { key: 'jobs', label: cc.tabJobs },
    { key: 'runs', label: cc.tabRuns },
  ];
  const hasUsdCap = (unattendedBudgetStatus?.maxBudget ?? 0) > 0 || allJobs.some((job) => (job.maxRunBudget ?? 0) > 0);
  const unattendedBudgetSummary = unattendedBudgetStatus
    ? unattendedBudgetStatus.maxBudget > 0
      ? cc.budgetSummaryLimited
        .replace('{cost}', formatUsd(unattendedBudgetStatus.currentCost))
        .replace('{max}', formatUsd(unattendedBudgetStatus.maxBudget))
        .replace('{percent}', String(Math.round(unattendedBudgetStatus.usagePercentage * 100)))
      : cc.budgetSummaryUnlimited.replace('{cost}', formatUsd(unattendedBudgetStatus.currentCost))
    : cc.budgetSummaryUnavailable;

  // Keep the editor backdrop inside Automation so the sidebar remains clickable.
  return (
    <FullScreenPage testId="cron-center-panel" variant="inline" className={isEditorOpen ? 'contain-layout' : undefined}>
      <FullScreenPageHeader
        icon={<Clock3 className="h-4 w-4 text-badge-warning" />}
        title={cc.title}
        description={cc.subtitle}
        actions={
          <nav className="flex rounded-md border border-zinc-700 p-0.5" role="tablist">
            {tabs.map(({ key, label }) => (
              <button /* ds-allow:button: 自动化页 tab 切换胶囊（role=tab 分段控件），与评测中心同形态，Button primitive 无 tab 语义变体 */
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                data-testid={`cron-center-tab-${key}`}
                onClick={() => setActiveTab(key)}
                className={`relative rounded px-2.5 py-1 text-xs transition-colors ${
                  activeTab === key ? 'bg-zinc-700 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
                {key === 'runs' && pendingTotal > 0 && (
                  <span
                    data-testid="cron-center-runs-badge"
                    className="absolute -right-1 -top-1 rounded-full border border-badge-warning/40 bg-amber-500/20 px-1 text-[9px] leading-3 text-badge-warning"
                  >
                    {pendingTotal}
                  </span>
                )}
              </button>
            ))}
          </nav>
        }
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" data-testid="cron-center-scroll">
        <div className="grid shrink-0 grid-cols-4 gap-3 px-6 pt-4" data-testid="cron-status-bar">
          <StatusTile
            label={cc.statRunning}
            value={stats ? String(runningCount) : '—'}
            testId="cron-status-running"
          />
          <StatusTile
            label={cc.statPendingReview}
            value={String(pendingActionCount)}
            attention={pendingActionCount > 0}
            testId="cron-status-pending"
          />
          <StatusTile
            label={cc.statResultsToView}
            value={pendingReviewCount === null ? '—' : String(pendingReviewCount)}
            attention={(pendingReviewCount ?? 0) > 0}
            testId="cron-status-review"
          />
          <StatusTile
            label={cc.statRate}
            value={stats ? `${(stats.outcomeSuccessRate ?? stats.successRate).toFixed(0)}%` : '—'}
            testId="cron-status-rate"
          />
        </div>

        <WebModeBanner />

        <div
          className="mx-6 mt-4 flex shrink-0 items-center justify-between gap-4 rounded-lg border border-zinc-800 bg-zinc-900/70 px-4 py-3"
          data-testid="automation-budget-summary"
        >
          <div className="flex min-w-0 items-center gap-3">
            <span className="rounded-md border border-zinc-700 bg-zinc-800 p-2 text-zinc-400">
              <WalletCards className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-xs font-medium text-zinc-300">{cc.budgetSummaryLabel}</div>
              <div className="mt-0.5 truncate text-xs tabular-nums text-zinc-500" data-testid="automation-budget-usage">
                {unattendedBudgetSummary}
              </div>
              {hasUsdCap && <FlatFeeBudgetNote variant="center" />}
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={openBudgetSettings}
            data-testid="automation-budget-settings-link"
          >
            {cc.budgetSettingsAction}
          </Button>
        </div>

        {error && (
          <div className="border-b border-red-500/20 bg-red-500/10 px-6 py-2 text-sm text-badge-danger">
            {error}
          </div>
        )}

        {/* 收件箱常驻挂载（两个 tab 共用）：待过目数是状态条与 tab 角标的数据源，
            切 tab 用 CSS 隐藏而不是卸载，不丢数、不重复拉取。收件箱按产品语义
            归属「运行记录」——它是运行结果里需要人过目的子集。refreshSignal 让
            常驻收件箱在停车集合变化时重拉（Rework r1），「去处理」不再落到旧快照。 */}
        <div className={activeTab === 'runs' ? undefined : 'hidden'}>
          <AutomationReviewInbox
            onPendingCountChange={refreshPendingReviewCount}
            onParkedResolved={handleApprovalResolved}
            onParkedChange={discoverParkedRun}
            onParkedPendingChange={setParkedPendingCount}
            onDraftPendingChange={setDraftPendingCount}
            refreshSignal={inboxRefreshVersion ? `${awaitingRefreshSignal}:${inboxRefreshVersion}` : awaitingRefreshSignal}
          />
        </div>

        <RoleWakeApprovalRuns runs={awaitingRuns} onResolved={handleApprovalResolved} />

        {activeTab === 'jobs' ? (
          <>
            {/* 模板区独立成块（拍板）：与任务工作台分离，点一下即建 */}
            <CronFeaturedTemplates />
            <div className="grid flex-[1_0_420px] grid-cols-[360px_1fr]">
              <CronJobList awaitingByJobId={awaitingByJobId} />
              <div className="min-w-0">
                {isLoading && jobs.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-sm text-zinc-500">
                    {cc.loading}
                  </div>
                ) : (
                  <CronJobDetail
                    key={revealLatestRun ? `${jobDetailVisit.jobId}:${jobDetailVisit.visit}` : undefined}
                    revealLatestRun={revealLatestRun}
                    notificationSessionId={revealLatestRun ? jobDetailVisit.sessionId : undefined}
                    job={selectedJob}
                    awaitingRun={selectedJob ? awaitingByJobId.get(selectedJob.id) ?? null : null}
                    onReviewAwaiting={() => setActiveTab('runs')}
                    onApprovalResolved={handleApprovalResolved}
                  />
                )}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="shrink-0 px-6 pt-4" data-testid="cron-runs-daily-cost">
              <CronDailyCostSummary executions={recentExecutions} />
            </div>
            <div className="grid flex-[1_0_420px] grid-cols-[minmax(0,2fr)_minmax(280px,1fr)] items-start gap-4 px-6 py-4" data-testid="cron-runs-workbench">
              <CronExecutionList
                executions={recentExecutions}
                selectedExecutionId={selectedExecutionId}
                onSelectExecution={setSelectedExecutionId}
                jobNameById={jobNameById}
                jobNamesLoaded={namesReady}
                runsOnByJobId={runsOnByJobId}
                awaitingByJobId={awaitingByJobId}
              />
              <div className="min-w-0">
                <CronExecutionDetail
                  execution={selectedExecution}
                  jobName={selectedExecution ? jobNameById[selectedExecution.jobId] : undefined}
                  jobNamesLoaded={namesReady}
                  runsOn={selectedExecution?.runsOn ?? (selectedExecution ? runsOnByJobId[selectedExecution.jobId] : undefined)}
                  hasRunBudget={selectedExecution ? (allJobs.find((job) => job.id === selectedExecution.jobId)?.maxRunBudget ?? 0) > 0 : false}
                  awaitingRun={selectedExecution ? awaitingByJobId.get(selectedExecution.jobId) ?? null : null}
                  onReviewAwaiting={() => setActiveTab('runs')}
                  onDeniedReplayed={handleApprovalResolved}
                />
              </div>
            </div>
          </>
        )}
      </div>

      <CronJobEditor
        isOpen={isEditorOpen}
        job={editingJob}
        copySource={copyingJob}
        onClose={closeEditor}
      />
    </FullScreenPage>
  );
};

export default CronCenterPanel;
