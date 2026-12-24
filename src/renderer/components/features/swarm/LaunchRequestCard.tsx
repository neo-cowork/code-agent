// ============================================================================
// LaunchRequestCard —— swarm 启动审批卡（消息流内联，TraceNodeRenderer
// swarm_launch_request 节点）
//
// 施工单二 B：pending 态改为轻量 inline 问答（一次问完「批准 N 个成员启动？」
// + 任务摘要一句 + 批准/拒绝），复用 DecisionCard / UserQuestionCard 视觉骨架。
// 重型 stats+任务清单决策区退役；approved/rejected 保留紧凑历史卡（C4）。
// approve/reject 仍走 SWARM_APPROVE_LAUNCH / SWARM_REJECT_LAUNCH IPC。
// ============================================================================

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, GitBranch } from 'lucide-react';
import { IPC_CHANNELS } from '@shared/ipc';
import { defaultLaunchSummary } from '@shared/constants/pendingApproval';
import {
  createSwarmTraceStorageId,
  getSwarmRunScopeKey,
  parseScopedSwarmAgentId,
  type SwarmAgentState,
  type SwarmLaunchRequest,
  type SwarmLaunchTaskPreview,
} from '@shared/contract/swarm';
import type { SwarmRunDetail } from '@shared/contract/swarmTrace';
import ipcService from '../../../services/ipcService';
import { useAppStore } from '../../../stores/appStore';
import { useSwarmStore } from '../../../stores/swarmStore';
import { useMemberViewStore } from '../../../stores/memberViewStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useTeamReadingStore } from '../../../stores/teamReadingStore';
import { useI18n } from '../../../hooks/useI18n';
import { useTeamRecord } from '../../../hooks/useTeamRecord';
import { teamProgress } from '../../../utils/teamProgress';
import { DecisionCard, DecisionCollapsedBar, type DecisionOption } from '../../DecisionCard';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { teamWakeCopy } from '@shared/i18n/teamWake';
import { agentRoleLabel } from '../../../utils/agentRoleLabel';

const EMPTY_AGENTS: SwarmAgentState[] = [];

interface MatchedMemberInfo {
  id: string;
  name: string;
  role: string;
  status: SwarmAgentState['status'];
}

function formatTaskPreview(task: string): string {
  return task
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[\s:：])#{1,6}\s+/g, '$1')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
}

function isGenericMemberName(name: string, role: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed === role) return true;
  return trimmed.startsWith(`${role}-`) && /^\d+$/.test(trimmed.slice(role.length + 1));
}

function resolveTaskRoleName(
  task: SwarmLaunchTaskPreview,
  matched: MatchedMemberInfo | undefined,
  roleLabels: ReturnType<typeof useI18n>['t']['agentRoleLabels'],
): { displayName: string; roleLabel: string; hasBusinessName: boolean } {
  const roleLabel = Object.hasOwn(roleLabels.roles, task.role)
    ? agentRoleLabel(task.role, roleLabels)
    : task.role;
  const explicitName = task.explicitName?.trim() ?? '';
  const matchedName = matched?.name && !isGenericMemberName(matched.name, task.role)
    ? matched.name.trim()
    : '';
  const businessName = explicitName || matchedName;
  const hasBusinessName = Boolean(businessName) && businessName !== roleLabel;
  return {
    displayName: hasBusinessName ? businessName : roleLabel,
    roleLabel,
    hasBusinessName,
  };
}

export const LaunchRequestCard: React.FC<{
  request: SwarmLaunchRequest;
  onInspectIsolatedCopy?: (taskId: string, branch?: string) => void;
}> = ({ request, onInspectIsolatedCopy }) => {
  const { t, language } = useI18n();
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>('approve');
  const [collapsed, setCollapsed] = useState(false);
  const [rawPromptsOpen, setRawPromptsOpen] = useState(false);
  const [durableDetail, setDurableDetail] = useState<SwarmRunDetail | null>(null);
  const expand = useCallback(() => setCollapsed(false), []);

  useEffect(() => {
    setSelected('approve');
    setCollapsed(false);
    setRawPromptsOpen(false);
  }, [request.id]);

  const matchingSnapshot = useSwarmStore((state) => {
    if (request.status !== 'approved') return undefined;
    for (const snap of Object.values(state.runSnapshots ?? {})) {
      if (snap.sessionId === request.sessionId && snap.runId === request.runId) {
        return snap;
      }
    }
    return undefined;
  });
  const isActiveRun = useSwarmStore((state) => (
    request.status === 'approved'
    && state.activeSessionId === request.sessionId
    && state.activeRunId === request.runId
  ));
  const activeAgents = useSwarmStore((state) => (isActiveRun ? state.agents : EMPTY_AGENTS));
  const activePhase = useSwarmStore((state) => (isActiveRun ? state.executionPhase : 'idle'));
  const refreshSignal = useSwarmStore((state) => (
    request.status === 'approved' && state.activeSessionId === request.sessionId
      ? state.lastEventAt
      : undefined
  ));
  const highlightedMemberId = useTeamReadingStore((state) => state.highlightedMemberId);
  const highlightedScopeKey = useTeamReadingStore((state) => state.highlightedScopeKey);

  const scope = useMemo(
    () => ({ sessionId: request.sessionId, runId: request.runId, treeId: request.treeId }),
    [request.sessionId, request.runId, request.treeId],
  );
  const scopeKey = useMemo(() => getSwarmRunScopeKey(scope), [scope]);

  useEffect(() => {
    if (request.status !== 'approved') {
      setDurableDetail(null);
      return;
    }
    let active = true;
    const storageRunId = createSwarmTraceStorageId(scope);
    void ipcService.invoke(IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL, {
      sessionId: request.sessionId,
      runId: storageRunId,
    }).then((detail) => {
      if (!active) return;
      if (
        detail
        && typeof detail === 'object'
        && 'run' in detail
        && detail.run?.sessionId === request.sessionId
        && Array.isArray(detail.agents)
      ) {
        setDurableDetail(detail);
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [request.status, request.sessionId, scope, refreshSignal]);

  // A division counts only accepted work, so the card and the progress panel share one public record.
  const divisionStorageId = request.status === 'approved' && request.tasks.some(task => task.divisionDuty)
    ? createSwarmTraceStorageId(scope) : undefined;
  const divisionRecord = useTeamRecord(request.sessionId, divisionStorageId, durableDetail);
  const accepted = divisionStorageId && new Set(teamProgress([], divisionStorageId, divisionRecord?.posts ?? [], t)
    .all.filter(item => item.done).map(item => item.id));

  const s = t.decisionCard.swarm;
  const summary = request.summary === defaultLaunchSummary(request.agentCount) ? null : request.summary;

  const handleSelectMember = useCallback((memberId: string) => {
    const viewingId = useMemberViewStore.getState().viewingMemberId;
    if (viewingId) {
      const parsed = parseScopedSwarmAgentId(viewingId);
      if (!parsed || getSwarmRunScopeKey(parsed.scope) !== scopeKey) {
        useMemberViewStore.getState().setViewingMemberId(null);
      }
    }
    useAppStore.getState().openWorkbenchTab('experts', { source: 'user' });
    useTeamReadingStore.getState().focusMember(scopeKey, memberId, scope);
  }, [scope, scopeKey]);

  const handleApprove = async () => {
    if (submitting !== null) return;
    const selectedSessionIdAtSubmit = useSessionStore.getState().currentSessionId;
    const activeRunIdAtSubmit = useSwarmStore.getState().activeRunId;
    setSubmitting('approve');
    setError(null);
    try {
      const success = await ipcService.invoke(IPC_CHANNELS.SWARM_APPROVE_LAUNCH, {
        sessionId: request.sessionId,
        runId: request.runId,
        requestId: request.id,
      });
      if (!success) {
        setError(s.approveFailed);
      } else {
        const currentSessionId = useSessionStore.getState().currentSessionId;
        const swarmState = useSwarmStore.getState();
        if (
          selectedSessionIdAtSubmit === request.sessionId
          && currentSessionId === request.sessionId
          && swarmState.activeSessionId === request.sessionId
          && swarmState.activeRunId === activeRunIdAtSubmit
        ) {
          swarmState.activateScope(request.sessionId, request.runId);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : s.approveFailedGeneric);
    } finally {
      setSubmitting(null);
    }
  };

  const handleReject = async (reason?: string) => {
    if (submitting !== null) return;
    const feedback = (reason?.trim() || s.defaultRejectReason);
    setSubmitting('reject');
    setError(null);
    try {
      const success = await ipcService.invoke(IPC_CHANNELS.SWARM_REJECT_LAUNCH, {
        sessionId: request.sessionId,
        runId: request.runId,
        requestId: request.id,
        feedback,
      });
      if (!success) {
        setError(s.rejectFailed);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : s.rejectFailedGeneric);
    } finally {
      setSubmitting(null);
    }
  };

  // approved / rejected = 消息流里的紧凑历史记录（C4：resolved 后节点不消失）
  if (request.status !== 'pending') {
    let reason = request.feedback;
    if (request.voidReason === 'run_ended') {
      reason = s.voidRunEnded;
    } else if (request.voidReason === 'timeout') {
      reason = request.waitedMinutes === undefined
        ? s.voidTimeoutUnknown
        : interpolate(s.voidTimeout, { count: request.waitedMinutes });
    }
    const badge = request.voidReason ? s.badgeVoided
      : request.status === 'approved' ? s.badgeApproved : s.badgeRejected;
    const historySummary = summary ?? (request.status === 'rejected'
      ? interpolatePlural(s.planMemberCount, request.agentCount)
      : null);
    const badgeClass =
      request.status === 'approved'
        ? 'bg-emerald-500/15 text-badge-success'
        : 'bg-red-500/15 text-badge-danger';

    const matchedMembers: MatchedMemberInfo[] = request.status === 'approved'
      ? durableDetail && durableDetail.agents.length > 0
        ? durableDetail.agents.map((agent) => ({
            id: agent.agentId,
            name: agent.name,
            role: agent.role,
            status: agent.status,
          }))
        : (matchingSnapshot?.agents ?? activeAgents).map((agent) => ({
            id: agent.id,
            name: agent.name,
            role: agent.role,
            status: agent.status,
          }))
      : [];
    const memberById = new Map(matchedMembers.map((member) => [member.id, member]));

    const rosterItems = request.tasks.map((task, index) => {
      const matched = memberById.get(task.id)
        ?? (matchedMembers.length === request.tasks.length && matchedMembers[index]?.role === task.role
          ? matchedMembers[index]
          : undefined);
      // A one-off division names people by duty, as its preview and progress do.
      const { displayName, roleLabel, hasBusinessName } = task.divisionDuty ? {
        displayName: task.divisionDuty === 'lead' ? t.expert.teamRecord.lead : teamWakeCopy[language].member(task.role, index + 1),
        roleLabel: '',
        hasBusinessName: false,
      } : resolveTaskRoleName(
        task,
        matched,
        t.agentRoleLabels,
      );
      return {
        task,
        memberId: matched?.id ?? task.id,
        displayName,
        roleLabel,
        hasBusinessName,
        status: matched?.status,
        inReview: Boolean(accepted && matched?.status === 'completed' && !accepted.has(task.id)),
        preview: formatTaskPreview(task.task),
      };
    });

    const hasMatchedStatus = rosterItems.some((item) => item.status !== undefined);
    const deliveredCount = rosterItems.filter((item) => item.status === 'completed' && !item.inReview).length;
    const cancelledCount = rosterItems.filter((item) => item.status === 'cancelled').length;
    const runningCount = rosterItems.filter((item) => item.status === 'running').length;

    const derivedRunStatus = request.status === 'approved'
      ? durableDetail?.run.status
        ?? (matchingSnapshot
          ? (matchingSnapshot.executionPhase === 'cancelled' ? 'cancelled'
            : matchingSnapshot.executionPhase === 'failed' ? 'failed'
            : matchingSnapshot.executionPhase === 'completed' ? 'completed'
            : matchingSnapshot.isRunning ? 'running' : undefined)
          : isActiveRun
            ? (activePhase === 'cancelled' ? 'cancelled'
              : activePhase === 'failed' ? 'failed'
              : activePhase === 'completed' ? 'completed'
              : activePhase === 'executing' ? 'running' : undefined)
            : undefined)
      : undefined;

    const runStatePill = request.status !== 'approved' ? null
      : (derivedRunStatus === 'cancelled' || (hasMatchedStatus && cancelledCount > 0 && runningCount === 0 && derivedRunStatus !== 'completed'))
        ? s.runStopped
        : derivedRunStatus === 'failed'
          ? s.runFailed
          : (derivedRunStatus === 'running' || runningCount > 0)
            ? s.runRunning
            : null;

    const statusBadgeFor = (status: SwarmAgentState['status'] | undefined) => {
      if (!status) return null;
      if (status === 'completed') return { label: s.memberStatusDone, cls: 'bg-emerald-500/15 text-badge-success' };
      if (status === 'running') return { label: s.memberStatusRunning, cls: 'bg-blue-500/15 text-badge-accent' };
      if (status === 'failed') return { label: s.memberStatusFailed, cls: 'bg-red-500/15 text-badge-danger' };
      if (status === 'cancelled') return { label: s.memberStatusCancelled, cls: 'bg-zinc-800/80 text-zinc-400' };
      return { label: s.memberStatusWaiting, cls: 'bg-amber-500/15 text-badge-warning' };
    };

    const isApproved = request.status === 'approved';

    return (
      <div
        data-testid="swarm-launch-history"
        className="rounded-lg border-2 border-border-subtle bg-surface p-3 shadow-md dark:shadow-2xl"
      >
        <div className="flex flex-wrap items-center gap-2">
          <GitBranch className="h-4 w-4 shrink-0 text-badge-accent" aria-hidden />
          <div className="text-sm font-medium text-zinc-100">
            {isApproved
              ? interpolatePlural(s.historyApproved, request.agentCount)
              : s.historyRejected}
          </div>
          {runStatePill && (
            <span
              data-testid="launch-run-state-pill"
              className="whitespace-nowrap shrink-0 rounded-full border border-border-subtle bg-zinc-800/70 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400"
            >
              {runStatePill}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {isApproved && hasMatchedStatus && rosterItems.length > 0 && (
              <span
                data-testid="launch-delivery-pill"
                className={`whitespace-nowrap shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                  deliveredCount > 0 ? 'bg-emerald-500/15 text-badge-success' : 'bg-zinc-800/80 text-zinc-400'
                }`}
              >
                {interpolate(s.deliveredCount, { done: deliveredCount, total: rosterItems.length })}
              </span>
            )}
            <span className={`whitespace-nowrap shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${badgeClass}`}>
              {badge}
            </span>
          </div>
        </div>

        {historySummary && <div className="mt-2 text-xs leading-5 text-zinc-400">{historySummary}</div>}

        {reason && (
          <div className="mt-2 rounded bg-zinc-900/80 p-2">
            <p className="text-xs text-zinc-400">{reason}</p>
          </div>
        )}

        {rosterItems.length > 0 && (
          <div
            data-testid="launch-role-roster"
            className="mt-2.5 divide-y divide-border-subtle/70 overflow-hidden rounded-md border border-border-subtle bg-zinc-950/30"
          >
            {rosterItems.map(({ task, memberId, displayName, roleLabel, hasBusinessName, status, inReview, preview }) => {
              const permLabel = task.writeAccess ? s.taskWritable : s.taskReadOnly;
              // A one-off lead writes only the brief the host saves, so there is no copy to open.
              const isolatedCopy = task.writeAccess && !task.divisionDuty;
              const typeBadgeLabel = hasBusinessName ? `${roleLabel} · ${permLabel}` : permLabel;
              const statusBadge = inReview
                ? { label: t.expert.teamRecord.review, cls: 'bg-amber-500/15 text-badge-warning' }
                : statusBadgeFor(status);
              const isCancelled = status === 'cancelled';
              const isSelected = isApproved
                && highlightedScopeKey === scopeKey
                && highlightedMemberId === memberId;

              const rowContent = (
                <>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`text-xs font-medium ${
                          isCancelled ? 'text-zinc-400 line-through' : 'text-zinc-100'
                        }`}
                      >
                        {displayName}
                      </span>
                      <span
                        className={`whitespace-nowrap shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                          task.writeAccess
                            ? 'bg-amber-500/15 text-badge-warning'
                            : 'bg-emerald-500/15 text-badge-success'
                        }`}
                      >
                        {typeBadgeLabel}
                      </span>
                      {isolatedCopy && !onInspectIsolatedCopy && (
                        <span
                          data-testid={`swarm-launch-task-isolated-${task.id}`}
                          className="whitespace-nowrap shrink-0 rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-badge-info"
                        >
                          {s.taskIsolatedCopy}
                        </span>
                      )}
                    </div>
                    {preview && (
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">{preview}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {statusBadge && (
                      <span
                        className={`whitespace-nowrap shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${statusBadge.cls}`}
                      >
                        {statusBadge.label}
                      </span>
                    )}
                    {isApproved && (
                      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" aria-hidden />
                    )}
                  </div>
                </>
              );

              if (isApproved) {
                return (
                  <div key={task.id} className="flex items-center">
                    <button /* ds-allow:button: 成员名册行是整行联动入口（选中并定位右栏对应成员），Button primitive 无此行级形态 */
                      type="button"
                      data-testid={`launch-roster-row-${memberId}`}
                      onClick={() => handleSelectMember(memberId)}
                      className={`flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-2 text-left transition-colors hover:bg-zinc-800/60 ${
                        isSelected ? 'bg-blue-500/10 ring-1 ring-inset ring-blue-500/30' : ''
                      } ${isCancelled ? 'opacity-70' : ''}`}
                    >
                      {rowContent}
                    </button>
                    {isolatedCopy && onInspectIsolatedCopy && (
                      <button /* ds-allow:button: 历史审批项内的紧凑副本徽标动作，Button primitive 无此形态 */
                        type="button"
                        data-testid={`swarm-launch-task-isolated-${task.id}`}
                        onClick={() => onInspectIsolatedCopy(task.id, task.worktreeBranch)}
                        className="mr-2 shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-badge-info hover:bg-sky-500/25"
                      >
                        {s.taskIsolatedCopy}
                      </button>
                    )}
                  </div>
                );
              }

              return (
                <div
                  key={task.id}
                  data-testid={`launch-roster-row-${memberId}`}
                  className="flex items-center gap-2.5 px-2.5 py-2"
                >
                  {rowContent}
                  {isolatedCopy && onInspectIsolatedCopy && (
                    <button /* ds-allow:button: 历史审批项内的紧凑副本徽标动作，Button primitive 无此形态 */
                      type="button"
                      data-testid={`swarm-launch-task-isolated-${task.id}`}
                      onClick={() => onInspectIsolatedCopy(task.id, task.worktreeBranch)}
                      className="shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-badge-info hover:bg-sky-500/25"
                    >
                      {s.taskIsolatedCopy}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* 2026-07-29 review P1 拍板：历史回看要能核对「当时批了什么」——原始提示词默认折叠。 */}
        {rosterItems.length > 0 && (
          <div className="mt-2">
            {isApproved && (
              <div className="mb-1 text-[11px] text-zinc-500">{s.clickRoleHint}</div>
            )}
            <details open={rawPromptsOpen} data-testid="launch-raw-prompts">
              <summary
                onClick={(event) => {
                  event.preventDefault();
                  setRawPromptsOpen((open) => !open);
                }}
                className="cursor-pointer select-none text-[11px] text-zinc-500 hover:text-zinc-300"
              >
                {interpolate(s.rawPromptsToggle, { count: rosterItems.length })}
              </summary>
              {rawPromptsOpen && (
                <ul className="mt-2 space-y-1.5">
                  {rosterItems.map(({ task, displayName, roleLabel, hasBusinessName }) => (
                    <li key={task.id} className="rounded bg-zinc-900/60 p-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-zinc-300">{displayName}</span>
                        <span
                          className={`whitespace-nowrap shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                            task.writeAccess
                              ? 'bg-amber-500/15 text-badge-warning'
                              : 'bg-emerald-500/15 text-badge-success'
                          }`}
                        >
                          {hasBusinessName
                            ? `${roleLabel} · ${task.writeAccess ? s.taskWritable : s.taskReadOnly}`
                            : (task.writeAccess ? s.taskWritable : s.taskReadOnly)}
                        </span>
                      </div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-[11px] leading-relaxed text-zinc-400">
                        {task.task}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </details>
          </div>
        )}
      </div>
    );
  }

  const options: DecisionOption[] = [
    { id: 'approve', label: s.optionApprove, description: s.optionApproveDesc },
    { id: 'reject', label: s.optionReject, description: s.optionRejectDesc },
  ];

  if (collapsed) {
    return (
      <DecisionCollapsedBar
        label={t.decisionCard.pendingLabel}
        expandLabel={t.decisionCard.expand}
        count={1}
        onExpand={expand}
        testId="swarm-launch-collapsed"
      />
    );
  }

  return (
    <DecisionCard
      testId="swarm-launch-card"
      className="w-full animate-slideUp"
      tone="neutral"
      icon={<GitBranch className="w-4 h-4" />}
      title={s.title}
      question={interpolatePlural(s.question, request.agentCount)}
      details={summary && (
        <div className="text-xs leading-5 text-zinc-400 line-clamp-2">
          {summary}
        </div>
      )}
      options={options}
      selectedId={selected}
      onSelect={setSelected}
      onConfirm={() => {
        if (selected === 'approve') void handleApprove();
        else if (selected === 'reject') void handleReject();
      }}
      onCollapse={() => setCollapsed(true)}
      onCancel={() => void handleReject()}
      confirmLabel={t.decisionCard.confirm}
      cancelLabel={s.cancel}
      submitting={submitting !== null}
      footerExtra={error ? <div className="mt-2 text-xs text-badge-danger">{error}</div> : null}
    />
  );
};

export default LaunchRequestCard;
