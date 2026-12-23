// ============================================================================
// LaunchRequestCard —— swarm 启动审批卡（消息流内联，TraceNodeRenderer
// swarm_launch_request 节点）
//
// 施工单二 B：pending 态改为轻量 inline 问答（一次问完「批准 N 个成员启动？」
// + 任务摘要一句 + 批准/拒绝），复用 DecisionCard / UserQuestionCard 视觉骨架。
// 重型 stats+任务清单决策区退役；approved/rejected 保留紧凑历史卡（C4）。
// approve/reject 仍走 SWARM_APPROVE_LAUNCH / SWARM_REJECT_LAUNCH IPC。
// ============================================================================

import React, { useCallback, useEffect, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { IPC_CHANNELS } from '@shared/ipc';
import { defaultLaunchSummary } from '@shared/constants/pendingApproval';
import type { SwarmLaunchRequest } from '@shared/contract/swarm';
import ipcService from '../../../services/ipcService';
import { useSwarmStore } from '../../../stores/swarmStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useI18n } from '../../../hooks/useI18n';
import { DecisionCard, DecisionCollapsedBar, type DecisionOption } from '../../DecisionCard';
import { interpolate, interpolatePlural } from '../../../i18n/interpolate';
import { agentRoleLabel } from '../../../utils/agentRoleLabel';

function formatTaskPreview(task: string): string {
  return task
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|[\s:：])#{1,6}\s+/g, '$1');
}

export const LaunchRequestCard: React.FC<{
  request: SwarmLaunchRequest;
  onInspectIsolatedCopy?: (taskId: string, branch?: string) => void;
}> = ({ request, onInspectIsolatedCopy }) => {
  const { t } = useI18n();
  const [submitting, setSubmitting] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>('approve');
  const [collapsed, setCollapsed] = useState(false);
  const expand = useCallback(() => setCollapsed(false), []);

  useEffect(() => {
    setSelected('approve');
    setCollapsed(false);
  }, [request.id]);

  const s = t.decisionCard.swarm;
  const summary = request.summary === defaultLaunchSummary(request.agentCount) ? null : request.summary;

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
    return (
      <div
        data-testid="swarm-launch-history"
        className="rounded-lg border-2 border-border-subtle bg-surface p-3 shadow-md dark:shadow-2xl"
      >
        <div className="flex items-center gap-2">
          <GitBranch className="w-4 h-4 text-badge-accent" />
          <div className="text-sm text-zinc-100 font-medium">
            {request.status === 'approved'
              ? interpolatePlural(s.historyApproved, request.agentCount)
              : s.historyRejected}
          </div>
          <span className={`ml-auto rounded-full px-1.5 py-0.5 text-[10px] ${badgeClass}`}>
            {badge}
          </span>
        </div>

        {historySummary && <div className="mt-2 text-xs leading-5 text-zinc-400">{historySummary}</div>}

        {reason && (
          <div className="mt-2 rounded bg-zinc-900/80 px-2 py-1.5 text-xs text-zinc-400">
            {reason}
          </div>
        )}

        {/* 2026-07-29 review P1 拍板：历史回看要能核对「当时批了什么」——默认折叠。 */}
        {request.tasks.length > 0 && (
          <details className="mt-2">
            <summary className="cursor-pointer text-[11px] text-zinc-500 hover:text-zinc-300">
              {s.detailToggle}（{request.agentCount}）
            </summary>
            <ul className="mt-2 space-y-1">
              {request.tasks.map((task) => (
                <li key={task.id} className="rounded bg-zinc-900/60 px-2 py-1.5 text-[11px] text-zinc-400">
                  <span className="font-medium text-zinc-300">
                    {Object.hasOwn(t.agentRoleLabels.roles, task.role) ? agentRoleLabel(task.role, t.agentRoleLabels) : task.role}
                  </span>
                  <span className={`ml-2 rounded-full px-1.5 py-0.5 text-[10px] ${
                    task.writeAccess ? 'bg-amber-500/15 text-badge-warning' : 'bg-emerald-500/15 text-badge-success'
                  }`}
                  >
                    {task.writeAccess ? s.taskWritable : s.taskReadOnly}
                  </span>
                  {task.writeAccess && (
                    onInspectIsolatedCopy ? (
                      <button /* ds-allow:button: 历史审批项内的紧凑副本徽标动作，Button primitive 无此形态 */
                        type="button"
                        data-testid={`swarm-launch-task-isolated-${task.id}`}
                        onClick={() => onInspectIsolatedCopy(task.id, task.worktreeBranch)}
                        className="ml-1.5 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-badge-info hover:bg-sky-500/25"
                      >
                        {s.taskIsolatedCopy}
                      </button>
                    ) : (
                      <span
                        data-testid={`swarm-launch-task-isolated-${task.id}`}
                        className="ml-1.5 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-badge-info"
                      >
                        {s.taskIsolatedCopy}
                      </span>
                    )
                  )}
                  <p className="mt-0.5 line-clamp-2 text-zinc-500">{formatTaskPreview(task.task)}</p>
                </li>
              ))}
            </ul>
          </details>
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
