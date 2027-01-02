// ============================================================================
// CronRunSessionStatusBar — 定时任务运行记录的状态行（N-UI-CRON-RUN-RECORD-CLEAR）
// ----------------------------------------------------------------------------
// 挂在运行记录会话第一条任务气泡下方（原型 role-wake-prototype-v2 屏四）：
//   运行中   呼吸点 + 「正在运行 · 已 N 秒」（每秒跳动，状态来自执行记录轮询）
//   等批准   「等你确认：<在干什么>」 + 批准 / 拒绝（复用停车审批 IPC，先到先得）
//   已中断   「已中断，没有结果」 + 再跑一次（复用 triggerJob，跑的是新一次运行）
//   已完成   「已完成 · 用时 N」
// 数据真源：cronClient.getExecutions（执行记录）+ listParkedApprovals（等批准）。
// ============================================================================

import { useApprovalPathContext } from '../../PermissionDialog/useApprovalPathContext';
import { approvalMcpLabel, resolvedApprovalLabel, formatApprovalCommand, formatApprovalText } from '../../PermissionDialog/approvalText';
import { ROLE_PROACTIVITY } from '@shared/constants';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CronJobExecution } from '@shared/contract/cron';
import type { ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import type { ResolvedParkedApprovalReceipt, RoleWakeRunStatus } from '@shared/contract/sessionAutomation';
import { isIncompleteCronExecution } from '@shared/cronRunDigest';
import { getLatestExecutionStatus } from '../cron/types';
import { resolveUnattendedRunIdentity } from '@shared/unattendedRunIdentity';
import { toolUserLabel } from '@shared/utils/toolUserLabel';
import type { PermissionResponse } from '@shared/contract/permission';
import { IPC_CHANNELS } from '@shared/ipc';
import { Check, X } from 'lucide-react';
import { Button } from '../../primitives/Button';
import { cronClient } from '../../../services/cronClient';
import { sessionAutomationClient } from '../../../services/sessionAutomationClient';
import ipcService from '../../../services/ipcService';
import { refreshParkedApprovals } from '../../../stores/parkedApprovalStore';
import { useAppStore } from '../../../stores/appStore';
import { useCronStore } from '../../../stores/cronStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useI18n } from '../../../hooks/useI18n';
import type { Translations } from '../../../i18n';
import { classifyToolName, humanizeToolStep, usableBashDescription } from '../../../utils/humanizeToolStep';
import { approvalPreviewBasename } from '../../../utils/approvalPreviewBasename';
import { toast } from '../../../hooks/useToast';
import { classifyPermissionDelivery } from '../../PermissionDialog/permissionDelivery';
import { ApprovalTechnicalDetails } from '../../PermissionDialog/ApprovalTechnicalDetails';
import { UserRequestQuote } from '../../PermissionDialog/UserRequestQuote';
import {
  clearObservedCronRunStatusForSession,
  composeElapsed,
  deriveCronRunStatusLine,
  findCronExecutionForSession,
  isLiveCronRunStatusKind,
  isTerminalCronRunStatusKind,
  setObservedCronRunStatusForSession,
  splitElapsedParts,
  type CronRunAwaitingApproval,
  type CronRunStatusLine,
} from './cronRunSessionStatus';

/** 运行中/等批准才轮询；终态定格（再跑一次会开新会话，不会改写本记录）。 */
const POLL_INTERVAL_MS = 2000;

function findParkedApprovalForSession(
  rows: ParkedApprovalInboxItem[] | undefined,
  sessionId: string,
  t: Translations,
  language: 'zh' | 'en',
): CronRunAwaitingApproval | null {
  const pending = (rows ?? []).find((item) => item.sessionId === sessionId && item.status === 'pending' && !item.sensitiveStep);
  if (!pending) return null;
  const category = classifyToolName(pending.tool);
  const basename = approvalPreviewBasename(pending.argsPreview);
  const args = ['read', 'write', 'edit'].includes(category) && basename ? { file_path: basename } : undefined;
  // 团队启动审批没有工具人话名可查：用会话卡同一个标题（「启动团队」），不落到泛称「操作」。
  const bashDescription = category === 'bash'
    ? usableBashDescription('Bash', { description: pending.displayAction, command: pending.commandPreview ?? pending.argsPreview }, t)
    : undefined;
  const mcpLabel = approvalMcpLabel(pending.tool, language);
  const label = pending.kind === 'launch'
    ? t.decisionCard.swarm.title
    : mcpLabel ?? (args ? humanizeToolStep(pending.tool, args, t, undefined, 'pending-approval') : toolUserLabel(pending.tool, language));
  return {
    id: pending.id,
    requestedAt: pending.requestedAt,
    label: category === 'bash' ? (bashDescription ?? t.automationPresentation.runCommand) : label,
    command: category === 'bash' ? pending.commandPreview ?? pending.argsPreview : undefined,
    detail: mcpLabel ? pending.argsPreview : undefined,
    tool: pending.tool,
    origin: pending,
  };
}

function WakeRetry({ roleId, sessionId }: { roleId: string; sessionId: string }) {
  const { t: { cronRunRecord: copy } } = useI18n();
  const [jobId, setJobId] = useState<string>();
  const [phase, setPhase] = useState<'idle' | 'pending' | 'found' | 'skipped'>('idle');
  const active = useRef(false);
  const stopWatching = useRef<() => void>(() => {});
  const findJob = useCallback(async () => (await cronClient.listJobs()).find((item) =>
    item.enabled && item.action.type === 'role-wake' && item.action.roleId === roleId), [roleId]);

  useEffect(() => {
    active.current = true;
    void findJob().then((job) => {
      if (active.current) setJobId(job?.id);
    }).catch(() => { /* No confirmed schedule to offer. */ });
    return () => { active.current = false; stopWatching.current(); };
  }, [findJob]);

  const retry = async () => {
    if (!jobId || phase === 'pending' || phase === 'found') return;
    setPhase('pending');
    const clickedAt = Date.now();
    let found = false;
    const follow = () => {
      const state = useSessionStore.getState();
      if (!active.current || found || state.currentSessionId !== sessionId) return;
      const next = state.sessions.find((item) => item.id !== sessionId && item.createdAt >= clickedAt
        && item.origin?.name === ROLE_PROACTIVITY.CADENCE_JOB_TAG && item.origin.metadata?.roleId === roleId);
      if (!next) return;
      found = true;
      stopWatching.current();
      setPhase('found');
      void state.switchSession(next.id).catch(() => toast.error(copy.wakeRetryFailed));
    };

    // A parked approval can keep triggerJob pending until the user opens the new session.
    try {
      const job = await findJob();
      if (!active.current) return;
      if (job?.id !== jobId) {
        setJobId(job?.id);
        setPhase('idle');
        toast.error(copy.wakeRetryFailed);
        return;
      }
      const unsubscribe = useSessionStore.subscribe(follow);
      const timer = window.setInterval(() => {
        void useSessionStore.getState().loadSessions({ silent: true });
      }, POLL_INTERVAL_MS);
      stopWatching.current = () => {
        unsubscribe();
        window.clearInterval(timer);
      };
      await useCronStore.getState().triggerJob(jobId);
      if (!active.current || found) return;
      await useSessionStore.getState().loadSessions({ silent: true });
      follow();
      if (!found) setPhase('skipped');
    } catch {
      if (active.current && !found) {
        setPhase('idle');
        toast.error(copy.wakeRetryFailed);
      }
    } finally {
      stopWatching.current();
    }
  };

  if (!jobId) return null;
  return <>
    <Button variant="secondary" size="sm" loading={phase === 'pending'} disabled={phase === 'found'} onClick={() => void retry()}>
      {copy.wakeRetry}
    </Button>
    {phase === 'skipped' && <>
      <span>{copy.wakeNotRestarted}</span>
      <Button variant="ghost" size="sm" onClick={() => useAppStore.getState().openCronCenterJobDetail(jobId)}>
        {copy.history}
      </Button>
    </>}
  </>;
}

export const CronRunSessionStatusBar: React.FC<{ sessionId: string }> = ({ sessionId }) => {
  const { t, language } = useI18n();
  const copy = t.cronRunRecord;
  const session = useSessionStore((state) => state.sessions.find((item) => item.id === sessionId) ?? null);
  const pathContext = useApprovalPathContext(sessionId);
  const identity = resolveUnattendedRunIdentity(session);
  const jobId = identity?.kind === 'cron' ? identity.jobId : undefined;
  const isWake = identity?.kind === 'role_wake';
  const executionId = session?.sourceRunId;
  const [execution, setExecution] = useState<CronJobExecution | null>(null);
  const [wakeRun, setWakeRun] = useState<RoleWakeRunStatus | null>(null);
  const [pendingApproval, setPendingApproval] = useState<CronRunAwaitingApproval | null>(null);
  const [resolvedApprovals, setResolvedApprovals] = useState<ResolvedParkedApprovalReceipt[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [isRerunning, setIsRerunning] = useState(false);
  // 终态后停轮询：completed/interrupted/failed/cancelled 不会自己变回来。
  const status = useMemo(
    () => deriveCronRunStatusLine({ execution, pendingApproval, wakeRun }),
    [execution, pendingApproval, wakeRun],
  );
  useEffect(() => {
    setObservedCronRunStatusForSession(sessionId, status);
  }, [sessionId, status]);
  // 卸载时清掉本会话的观测值：模块级 Map 不随打开过的记录会话一条条涨。
  useEffect(() => {
    return () => { clearObservedCronRunStatusForSession(sessionId); };
  }, [sessionId]);
  const statusRef = useRef<CronRunStatusLine | null>(null);
  statusRef.current = status;
  const refreshResolvedApprovals = useCallback(async () => {
    try {
      const receipts = await sessionAutomationClient.listResolvedParkedApprovals(sessionId);
      // 读侧返回非数组（旧宿主没有这个接口 / 桩返回 null）时当作没有回执，别让整条状态栏崩掉。
      setResolvedApprovals(Array.isArray(receipts) ? receipts : []);
    } catch {
      // Keep the last truthful projection when the read side is temporarily unavailable.
    }
  }, [sessionId]);
  // 找不到执行记录的连续次数：老会话缺 sourceRunId/sessionId 关联时别无限轮询。
  const missingFetchesRef = useRef(0);
  const refresh = useCallback(async () => {
    if (!jobId && !isWake) return;
    void refreshResolvedApprovals();
    try {
      if (isWake) {
        const [nextWake, parked] = await Promise.all([
          sessionAutomationClient.getRoleWakeRun(sessionId),
          sessionAutomationClient.listParkedApprovals(),
        ]);
        setWakeRun(nextWake);
        setPendingApproval(findParkedApprovalForSession(parked, sessionId, t, language));
        if (nextWake) missingFetchesRef.current = 0;
        else missingFetchesRef.current += 1;
        // 只在确有 role_wake 运行记录且仍在跑/等批准时强刷：首次唤醒/会议纪要同打
        // cadence 标签但没有记录，终态也不再新增步骤——强刷会翻 isLoading、冲掉往上翻的历史。
        const parkedForWake = findParkedApprovalForSession(parked, sessionId, t, language);
        const wakeKind = nextWake ? deriveCronRunStatusLine({ execution: null, pendingApproval: parkedForWake, wakeRun: nextWake })?.kind : undefined;
        const state = useSessionStore.getState();
        if (window.domainAPI && isLiveCronRunStatusKind(wakeKind) && state.currentSessionId === sessionId && !state.isHydratingSession) {
          await state.switchSession(sessionId, { force: true });
        }
        return;
      }
      if (!jobId) return;
      const executions = await cronClient.getExecutions(jobId, 20);
      const nextExecution = findCronExecutionForSession(executions, { executionId, sessionId });
      useCronStore.setState((state) => ({ executionsByJobId: { ...state.executionsByJobId, [jobId]: executions } }));
      if (nextExecution) missingFetchesRef.current = 0;
      else missingFetchesRef.current += 1;
      setExecution(nextExecution);
      // 等批准列表只为 running 期间服务（等批准的运行 execution 必是 running）。
      if (nextExecution?.status === 'running') {
        const parked = await sessionAutomationClient.listParkedApprovals();
        setPendingApproval(findParkedApprovalForSession(parked, sessionId, t, language));
      } else {
        setPendingApproval((previous) => (nextExecution ? null : previous));
      }
      // 后台 cron 不向已打开页面发送完整 message/tool-call 快照；运行中沿用会话
      // 强制刷新路径拉取 DB 已保存步骤。isHydratingSession 防止慢 IPC 发生重叠轮询。
      const sessionState = useSessionStore.getState();
      const nextKind = deriveCronRunStatusLine({ execution: nextExecution, pendingApproval: null })?.kind;
      if (window.domainAPI && isLiveCronRunStatusKind(nextKind) && sessionState.currentSessionId === sessionId && !sessionState.isHydratingSession) {
        await sessionState.switchSession(sessionId, { force: true });
      }
    } catch {
      // 拉不到就不改状态：宁可停在上一拍的真实值，也不显示编出来的状态。
    }
  }, [t, language, executionId, isWake, jobId, refreshResolvedApprovals, sessionId]);

  const activeKind = status?.kind ?? null;
  const pollingFinished = isTerminalCronRunStatusKind(activeKind)
    || (activeKind === 'approval-expired' && wakeRun?.run.status !== 'running');
  useEffect(() => {
    if (!jobId && !isWake) return;
    void refresh();
    if (pollingFinished) return;
    const timer = window.setInterval(() => {
      if (statusRef.current === null && missingFetchesRef.current >= 5) return;
      void refresh();
    }, POLL_INTERVAL_MS);
    return () => { window.clearInterval(timer); };
    // activeKind 变化时重建定时器：进入终态撤轮询，回到运行态接上。
  }, [pollingFinished, isWake, jobId, refresh]);

  // 运行中的流逝时间每秒跳动（终态不挂定时器）。
  const runningStartedAt = status?.kind === 'running' ? status.startedAt : null;
  useEffect(() => {
    if (runningStartedAt == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { window.clearInterval(timer); };
  }, [runningStartedAt]);

  const handleApproval = useCallback(async (response: PermissionResponse) => {
    if (!pendingApproval || approvalBusy) return;
    setApprovalBusy(true);
    try {
      // 与待过目收件箱同一条链路（first-responder-wins）。返回值按真实形状收窄
      // （见 classifyPermissionDelivery）：已失效如实说「已失效」，台账写不进说
      // 「没生效，请重试」——不让点击看起来「没反应」。
      const result: unknown = await ipcService.invoke(
        IPC_CHANNELS.AGENT_PERMISSION_RESPONSE, pendingApproval.id, response, sessionId,
      );
      const delivery = classifyPermissionDelivery(result);
      if (delivery === 'stale') {
        toast.info(copy.approvalStale);
      } else if (delivery === 'retryable') {
        toast.error(copy.approvalFailed);
      }
    } catch {
      toast.error(copy.approvalFailed);
    } finally {
      setApprovalBusy(false);
      // stale/失败也要立即刷新：等批准多半已不在，别等下一拍轮询才变。
      void refresh();
      void refreshParkedApprovals();
    }
  }, [approvalBusy, copy.approvalFailed, copy.approvalStale, pendingApproval, refresh, sessionId]);

  const handleRerun = useCallback(async () => {
    if (!jobId || isRerunning) return;
    setIsRerunning(true);
    try {
      await useCronStore.getState().triggerJob(jobId);
    } catch {
      toast.error(copy.rerunFailed);
    } finally {
      setIsRerunning(false);
    }
  }, [copy.rerunFailed, isRerunning, jobId]);

  const receiptLines = resolvedApprovals.length > 0 ? (
    <div className="space-y-0.5 py-1 text-xs text-zinc-500" data-testid="cron-run-approval-receipts">
      {resolvedApprovals.map((receipt) => (
        <div key={receipt.id}>
          <p data-testid="cron-run-approval-receipt">
            {(receipt.decision === 'approved'
              ? copy.approvalApprovedReceipt
              : copy.approvalRejectedReceipt).replace('{summary}', () => resolvedApprovalLabel(receipt, language))}
          </p>
          <ApprovalTechnicalDetails tool={receipt.toolName} />
        </div>
      ))}
    </div>
  ) : null;

  if (!identity) return null;
  const history = jobId && session?.origin?.kind === 'cron' && (
    <Button variant="ghost" size="sm" onClick={() => useAppStore.getState().openCronCenterJobDetail(jobId, sessionId)}>
      {copy.history}
    </Button>
  );
  const rerun = jobId && (
    <Button variant="secondary" size="sm" disabled={isRerunning} onClick={() => void handleRerun()} data-testid="cron-run-status-rerun">
      {copy.rerun}
    </Button>
  );


  if (status?.kind === 'awaiting') {
    // 冒号进模板（zh 全角 / en 半角），不在组件里拼硬编码标点（N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-FU3）。
    const approvalLabel = status.approval.label;
    return (<>
      <div
        className="flex flex-wrap items-center gap-2 py-1 text-[13px] text-badge-warning"
        role="status"
        data-testid="cron-run-status"
        data-state="awaiting"
      >
        <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-mark-warning" aria-hidden="true" />
        <span data-testid="cron-run-status-text">
          {approvalLabel
            ? copy.awaitingWithLabel.replace('{label}', () => formatApprovalText(approvalLabel, pathContext))
            : copy.awaiting}
        </span>
        {status.approval.command !== undefined && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={expandedApprovalId === status.approval.id}
            aria-controls={`cron-command-${status.approval.id}`}
            onClick={() => { setExpandedApprovalId(expandedApprovalId === status.approval.id ? null : status.approval.id); }}
            data-testid="cron-run-command-toggle"
          >
            {expandedApprovalId === status.approval.id ? t.automationPresentation.hideCommand : t.automationPresentation.showCommand}
          </Button>
        )}
        <span className="flex items-center gap-1.5">
          <button /* ds-allow:button: 状态行内超小批准按钮（h-6 px-2 text-xs），Button primitive 最小 sm 档更高 */
            type="button"
            onClick={() => { void handleApproval('allow'); }}
            disabled={approvalBusy}
            className="shrink-0 whitespace-nowrap inline-flex h-6 items-center gap-1 rounded-md border border-badge-success/40 bg-emerald-500/10 px-2 text-xs text-badge-success transition-colors hover:bg-emerald-500/20 disabled:opacity-50"
            data-testid="cron-run-status-approve"
          >
            <Check className="h-3 w-3" />
            {copy.approve}
          </button>
          <button /* ds-allow:button: 状态行内超小拒绝按钮，同上 */
            type="button"
            onClick={() => { void handleApproval('deny'); }}
            disabled={approvalBusy}
            className="shrink-0 whitespace-nowrap inline-flex h-6 items-center gap-1 rounded-md border border-border-muted px-2 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:opacity-50"
            data-testid="cron-run-status-reject"
          >
            <X className="h-3 w-3" />
            {copy.reject}
          </button>
        </span>
        {status.approval.detail && (
          <p className="basis-full min-w-0 whitespace-pre-wrap break-words text-xs text-zinc-300" data-testid="cron-run-approval-detail">
            {formatApprovalText(status.approval.detail, pathContext)}
          </p>
        )}
        {status.approval.origin && (
          <div className="basis-full empty:hidden">
            <UserRequestQuote pathContext={pathContext} details={status.approval.origin} labels={t.decisionCard.permission} />
          </div>
        )}
        <ApprovalTechnicalDetails key={status.approval.id} tool={status.approval.tool} />
        {status.approval.command !== undefined && expandedApprovalId === status.approval.id && (
          <pre
            id={`cron-command-${status.approval.id}`}
            className="basis-full min-w-0 whitespace-pre-wrap break-all rounded-md bg-surface-subtle p-2 text-xs text-zinc-300"
            data-testid="cron-run-command"
          >{formatApprovalCommand(status.approval.command, pathContext)}</pre>
        )}
        {history}
      </div>
      {receiptLines}
    </>);
  }

  if (status?.kind === 'running') {
    return (<>
      <div
        className="flex flex-wrap items-center gap-2 py-1 text-[13px] text-badge-warning"
        role="status"
        data-testid="cron-run-status"
        data-state="running"
      >
        <span className="cron-run-pulse-dot inline-block h-2 w-2 shrink-0 rounded-full bg-mark-warning" aria-hidden="true" />
        <span data-testid="cron-run-status-text">
          {copy.running.replace('{elapsed}', composeElapsed(splitElapsedParts(now - status.startedAt), {
            hm: copy.elapsedHm,
            ms: copy.elapsedMs,
            s: copy.elapsedS,
          }))}
        </span>
        {history}
      </div>
      {receiptLines}
    </>);
  }

  if (
    status?.kind === 'approval-expired'
    || status?.kind === 'interrupted'
    || status?.kind === 'failed-denied'
    || status?.kind === 'failed-timeout'
    || status?.kind === 'failed-generic'
    || status?.kind === 'cancelled'
  ) {
    const label = status.kind === 'failed-timeout'
      ? (status.seconds ? t.cronCenter.runTimeExceeded.replace('{seconds}', status.seconds) : t.cronCenter.failureTimeout)
      : status.kind === 'approval-expired' ? copy.approvalExpired : status.kind === 'failed-denied'
      ? copy.failedDenied
      : status.kind === 'failed-generic'
        ? copy.failedGeneric
        : status.kind === 'cancelled'
          ? copy.cancelled
          : status.wakeRestart ? copy.wakeRestart : copy.interrupted;
    return (<>
      <div
        className="flex flex-wrap items-center gap-2 py-1 text-[13px] text-zinc-400"
        role="status"
        data-testid="cron-run-status"
        data-state={status.kind}
      >
        <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-mark-neutral" aria-hidden="true" />
        <span data-testid="cron-run-status-text">{label}</span>
        {rerun}
        {isWake && status.kind === 'interrupted' && status.wakeRestart
          && (!wakeRun?.run.resultSessionId || wakeRun.run.resultSessionId === sessionId)
          && wakeRun?.run.config?.trigger === 'cadence' && typeof wakeRun.run.config.roleId === 'string' && (
            <WakeRetry key={sessionId} sessionId={sessionId} roleId={wakeRun.run.config.roleId} />
          )}
        {history}
      </div>
      {receiptLines}
    </>);
  }

  if (status?.kind === 'finished') {
    // Execution has stopped polling, but the task may still be incomplete.
    const verdict = !isWake && execution && isIncompleteCronExecution(execution)
      ? getLatestExecutionStatus(execution, t.cronCenter)
      : null;
    return (<>
      <div
        className="flex flex-wrap items-center gap-2 py-1 text-[13px] text-zinc-400"
        role="status"
        data-testid="cron-run-status"
        data-state={verdict ? 'incomplete' : 'finished'}
      >
        <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${verdict ? 'bg-mark-warning' : 'bg-mark-success'}`} aria-hidden="true" />
        <span data-testid="cron-run-status-text">
          {verdict?.label ?? copy.finished.replace('{duration}', composeElapsed(splitElapsedParts(status.durationMs), {
            hm: copy.elapsedHm,
            ms: copy.elapsedMs,
            s: copy.elapsedS,
          }))}
        </span>
        {history && rerun}
        {history}
      </div>
      {receiptLines}
    </>);
  }

  return receiptLines;
};
