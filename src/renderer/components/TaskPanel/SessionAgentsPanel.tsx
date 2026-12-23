// ============================================================================
// SessionAgentsPanel - 右栏「专家」一级页签内容（N-L6-AGENTVIEW S2）
// ----------------------------------------------------------------------------
// 爸 08-22 拍板改形：不做 pill 展开态，借鉴 Codex App / Cursor 的右侧代理面板——
// 本会话所有代理（专家 + 普通代理 + delegate_task 后台任务）一列看完，点一行进
// 该代理的对话视图（S3）。顶部 标题 + 「合没合」一句 + 停止全部；行级「停」；
// 「讨论流」收为面板内「事件」折叠区；底部 token/耗时一行。
// 一根脊柱：全部数据来自 useSessionAgentRows（useSessionMembers + agentTree 快照
// + backgroundTaskStore），本组件不另起第二份状态、不自己拉 IPC 轮询。
// 面板不画输入框：对代理续话是后置单 N-SUBAGENT-INPUT。
// ============================================================================

import React, { useState } from 'react';
import { Bot, ChevronDown, ChevronRight, Clock, GitBranch, Square, X, Zap } from 'lucide-react';
import { cancelSwarmRunOrFallback } from '../features/swarm/SwarmInlineMonitor';
import { useI18n } from '../../hooks/useI18n';
import { interpolate, interpolatePlural } from '../../i18n/interpolate';
import { useSessionAgentRows } from '../../hooks/useSessionAgentRows';
import { useDurableSwarmRunDetail } from '../../hooks/useDurableSwarmRunDetail';
import { useSessionStore } from '../../stores/sessionStore';
import { useAppStore } from '../../stores/appStore';
import { useSwarmStore } from '../../stores/swarmStore';
import { useComposerStore } from '../../stores/composerStore';
import { useMemberViewStore } from '../../stores/memberViewStore';
import { isTerminalTaskStatus } from '@shared/contract/backgroundTask';
import { useBackgroundTaskStore } from '../../stores/backgroundTaskStore';
import { useVoiceLiveRuntime } from '../../hooks/useVoiceLiveRuntime';
import { deriveAgentMergeState } from '../../utils/agentMergeState';
import { useAgentRowStallLevels } from '../../hooks/useAgentRowStallLevels';
import { stopSessionAgent, type StopSessionAgentTarget } from '../../utils/stopSessionAgent';
import { isStandaloneSpawnTrace } from '../../utils/agentNodeLifecycle';
import type { AgentRow, AgentRowWorktreeInfo } from '../../utils/agentRows';
import { RoleInitialAvatar } from '../features/expert/RoleInitialAvatar';
import { Button } from '../primitives/Button';
import { usePanelRecord, usePendingTeamLaunch } from '../../hooks/useTeamRecord';
import { teamMemberModelText } from '../../utils/teamMemberModel';
import { IPC_DOMAINS } from '@shared/ipc';
import type { WorkspaceWorktreeRecord } from '@shared/contract/worktree';
import ipcService from '../../services/ipcService';
import { TeamHistory } from '../features/swarm/TeamHistory';
import { DiscussionStream } from '../features/swarm/DiscussionStream';
import { WorktreeReviewModal } from '../features/worktree/WorktreeReviewModal';


// ponytail: 三行格式化，与成员条历史实现同口径，不提前抽 util
function formatPanelTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}K`;
  return `${(tokens / 1_000_000).toFixed(2)}M`;
}

function formatPanelDuration(ms: number, copy: { seconds: string; minutes: string }): string {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return interpolate(minutes > 0 ? copy.minutes : copy.seconds, { minutes, seconds });
}

interface SessionAgentsPanelProps {
  /** Optional integration hook to open the isolated-copy review modal for a member row. */
  onReviewMemberWorktree?: (row: AgentRow, worktree: AgentRowWorktreeInfo) => void;
}

export const SessionAgentsPanel: React.FC<SessionAgentsPanelProps> = ({ onReviewMemberWorktree } = {}) => {
  const { t, language } = useI18n();
  const text = t.expert.memberBar;
  const sessionId = useSessionStore((state) => state.currentSessionId);
  const providerNames = useAppStore((state) => state.providerDisplayNames);
  const { rows, conflicts } = useSessionAgentRows(sessionId);
  const team = usePanelRecord(sessionId, rows, t);
  const copy = t.expert.teamRecord;
  const launch = usePendingTeamLaunch(sessionId);
  const durableDetail = useDurableSwarmRunDetail(sessionId);
  const activeRunId = useSwarmStore((state) => state.activeRunId);
  const eventLogLength = useSwarmStore((state) => (state.eventLog ?? []).length);
  const setViewingMemberId = useMemberViewStore((state) => state.setViewingMemberId);
  const setWorkbenchCollapsed = useAppStore((state) => state.setWorkbenchCollapsed);
  // 通话中高亮通话身份（与旧成员条 pill 同口径，S1 后落在面板行上）
  const voiceRuntime = useVoiceLiveRuntime();
  const voiceCallLive = voiceRuntime.phase === 'live' || voiceRuntime.phase === 'connecting';
  const voiceActiveAgentId = voiceRuntime.activeAgentId;
  const [stoppingKey, setStoppingKey] = useState<string | null>(null);
  const [stopHintKey, setStopHintKey] = useState<string | null>(null);
  const [stoppingAll, setStoppingAll] = useState(false);
  const [clearingFinished, setClearingFinished] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);
  const [reviewWorktree, setReviewWorktree] = useState<WorkspaceWorktreeRecord | null>(null);

  const handleReviewMemberWorktree = async (row: AgentRow, worktree: AgentRowWorktreeInfo) => {
    if (onReviewMemberWorktree) {
      onReviewMemberWorktree(row, worktree);
      return;
    }
    if (!sessionId) return;
    try {
      const list = await ipcService.invokeDomain<WorkspaceWorktreeRecord[]>(
        IPC_DOMAINS.WORKTREE,
        'list',
        { sessionId, includeInactive: true },
      );
      if (!Array.isArray(list)) return;
      const matched = list.find(
        (item) => (worktree.path && item.worktreePath === worktree.path)
          || (worktree.branch && item.branchName === worktree.branch),
      );
      if (matched) setReviewWorktree(matched);
    } catch {
      // Best-effort lookup; modal stays closed if host has no matching record
    }
  };

  const mergeState = deriveAgentMergeState(rows, conflicts);
  const stoppableRows = rows.filter((row) => row.stoppable);
  // 「清除已结束」只认后台任务行（kind=task + 终态）；成员/专家行不算
  const hasEndedTaskRows = rows.some((row) => (
    row.kind === 'task' && row.task !== undefined && isTerminalTaskStatus(row.task.status)
  ));
  // 「暂无进展」档位与输入框上方的「卡住了」提示共用同一个 hook（useAgentRowStallLevels）
  const stallLevels = useAgentRowStallLevels(rows);
  const totalTokens = durableDetail
    ? durableDetail.run.totalTokensIn + durableDetail.run.totalTokensOut
    : 0;
  const elapsedMs = durableDetail
    ? (durableDetail.run.endedAt ?? Date.now()) - durableDetail.run.startedAt
    : null;

  const nameOf = (agentId: string): string =>
    (() => { const row = rows.find((item) => item.key === agentId); return row ? row.displayName ?? row.name : agentId; })();

  // standby ×：把该成员从本次预选排除（启动时少起这个人）；
  // × 到最后一个不剩 = 整团取消，清掉配方预选本身（排除标记随 setSelectedTeamRecipeId 一并复位）
  const removeStandbyMember = (row: AgentRow) => {
    const standbyKey = row.member?.standbyKey;
    if (!standbyKey) return;
    const isViewingRemovedRow = useMemberViewStore.getState().viewingMemberId === row.key;
    const store = useComposerStore.getState();
    const remaining = rows.filter((candidate) => candidate.member?.standbyKey !== standbyKey);
    if (remaining.length === 0) {
      store.setSelectedTeamRecipeId(null);
      if (isViewingRemovedRow) setViewingMemberId(null);
      return;
    }
    store.setStandbyExcludedMemberKeys([...store.standbyExcludedMemberKeys, standbyKey]);
    if (isViewingRemovedRow) setViewingMemberId(null);
  };

  // A standalone background helper can also have a synthetic team row.
  // Its live cancellation handle is the ordinary agent in the parent session.
  const stopTarget = (row: AgentRow): StopSessionAgentTarget => (
    row.node?.background && isStandaloneSpawnTrace(row.key, row.member?.record?.runId)
      ? { kind: 'agent', key: row.key }
      : row
  );

  // 行级停：三类通道在 stopSessionAgent 里（成员视图顶栏「停掉这位成员」共用）
  const stopRow = async (row: AgentRow) => {
    if (stoppingKey) return;
    setStoppingKey(row.key);
    setStopHintKey(null);
    try {
      const result = await stopSessionAgent(stopTarget(row), sessionId, activeRunId ?? undefined);
      if (result !== 'stopped') setStopHintKey(row.key);
      if (row.kind === 'task') {
        await useBackgroundTaskStore.getState().refreshTasks().catch(() => undefined);
      }
    } finally {
      setStoppingKey(null);
    }
  };

  const stopAll = async () => {
    if (stoppingAll || stoppableRows.length === 0) return;
    setStoppingAll(true);
    try {
      const targets = stoppableRows.map(stopTarget);
      const expertRows = targets.filter((target) => target.kind === 'expert');
      const swarmStop = sessionId && activeRunId && expertRows.length > 0
        ? cancelSwarmRunOrFallback({ sessionId, runId: activeRunId }, expertRows.map((row) => ({ id: row.key })))
        : Promise.resolve();
      await Promise.all([swarmStop, ...targets.filter((target) => target.kind !== 'expert').map((target) => stopSessionAgent(target, sessionId))]);
    } finally {
      setStoppingAll(false);
    }
  };

  const clearFinished = async () => {
    if (!sessionId || clearingFinished) return;
    setClearingFinished(true);
    try {
      await useBackgroundTaskStore.getState().dismissEndedTasks(sessionId);
    } catch {
      // 清除失败时行原样留着，用户可再点；下一轮 3s 轮询会重新对齐
    } finally {
      setClearingFinished(false);
    }
  };

  const statusLabel = (row: AgentRow): string => {
    const labels = text.panel.status;
    if (row.hold === 'approval') return t.taskStatusPanels.runWorkbench.statusWaitingApproval;
    if (row.task?.kind === 'cron' && row.task.metadata?.cronStatus === 'incomplete') return t.cronCenter.incompleteBadge;
    const outcomeKey = row.outcomeKey;
    const label = outcomeKey ? t.outcomeWords[outcomeKey].badge.label : labels[row.status];
    if (row.status === 'failed') {
      const reason = row.failureReason;
      return reason
        ? t.chat.delegationReceipt.failureDetail.replace('{status}', label).replace('{reason}', reason)
        : label;
    }
    return label;
  };

  const mergeLabel = mergeState === 'merged'
    ? interpolatePlural(text.mergeState.merged, rows.filter((row) => row.status !== 'standby').length)
    : mergeState === 'reported'
      ? interpolatePlural(text.mergeState.reported, rows.filter((row) => row.status !== 'standby').length)
      : mergeState === 'conflict'
      ? interpolatePlural(text.mergeState.conflict, conflicts.length)
        : mergeState === 'waiting'
          ? text.mergeState.waiting
          : null;

  return (
    <div data-testid="session-agents-panel" className="flex h-full flex-col">
      <header className="flex items-center gap-2">
        <h2 className="flex-1 text-xs font-semibold text-zinc-200">{text.panel.title}</h2>
        {stoppableRows.length > 0 && (
          <button /* ds-allow:button: 面板顶部停止全部是超小文本按钮，与 TaskPanel tab 同档 */
            type="button"
            data-testid="agents-panel-stop-all"
            onClick={() => { void stopAll(); }}
            disabled={stoppingAll}
            className="whitespace-nowrap rounded-md px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-badge-danger disabled:cursor-not-allowed disabled:opacity-50"
          >
            {stoppingAll ? text.stopAllStopping : text.stopAll}
          </button>
        )}
        {hasEndedTaskRows && (
          <button /* ds-allow:button: 面板顶部清除已结束与停止全部同档的超小文本按钮 */
            type="button"
            data-testid="agents-panel-clear-finished"
            onClick={() => { void clearFinished(); }}
            disabled={clearingFinished}
            className="whitespace-nowrap rounded-md px-2 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {text.clearFinished}
          </button>
        )}
        <button /* ds-allow:button: 关闭右栏是图标级小按钮，Button primitive 无此紧凑图标变体 */
          type="button"
          data-testid="agents-panel-close"
          onClick={() => setWorkbenchCollapsed(true)}
          aria-label={text.panel.closeAria}
          className="rounded-md p-1 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </header>

      {!team && mergeLabel && (
        <p data-testid="agents-panel-merge-state" className="mt-2 text-[11px] text-zinc-400">
          {mergeLabel}
        </p>
      )}

      {conflicts.length > 0 && (
        <ul data-testid="agents-panel-conflicts" className="mt-2 space-y-1">
          {conflicts.map((conflict) => (
            <li
              key={`${conflict.path}-${conflict.ownerAgentId}-${conflict.requesterAgentId}`}
              className="rounded-md bg-zinc-950/40 px-2 py-1.5 text-[11px] text-badge-warning"
            >
              {text.panel.conflictLine
                .replace('{left}', nameOf(conflict.ownerAgentId))
                .replace('{right}', nameOf(conflict.requesterAgentId))
                .replace('{file}', conflict.path.split('/').pop() ?? conflict.path)}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex-1 space-y-1 overflow-y-auto">
        {launch && <Button size="sm" variant="secondary" onClick={() => {
          useMemberViewStore.getState().revealLaunch({ sessionId: launch.sessionId, launchId: launch.id });
        }}>{copy.approval} · {t.decisionCard.swarm.title}</Button>}
        {team?.record && <TeamHistory key={team.record.key} record={team.record} progress={team.progress} />}
        {!launch && rows.length === 0 && (
          <p data-testid="agents-panel-empty" className="text-[11px] text-zinc-500">{text.panel.empty}</p>
        )}
        {rows.map((row) => {
          const voiceActive = voiceCallLive && (row.key === voiceActiveAgentId || row.roleId === voiceActiveAgentId);
          const stallLevel = stallLevels.get(row.key) ?? 'none';
          const name = team?.progress.names.get(row.key);
          const last = team?.progress.last.get(row.key);
          const duties = team?.progress.all.filter(item => item.owner === row.key).map(item => item.title);
          const model = teamMemberModelText(team?.record?.models, row.key, row.member?.record?.status, t, language, providerNames);
          const toolSteps = row.task?.progress?.toolSteps;
          return (
            <div
              key={row.key}
              data-testid={`agents-panel-row-${row.key}`}
              data-voice-active={voiceActive || undefined}
              className={`group flex items-center gap-2 rounded-lg border px-2 py-1.5 ${
                voiceActive
                  ? 'border-badge-success/70 bg-emerald-500/10 ring-1 ring-emerald-400/40'
                  : 'border-zinc-800 bg-zinc-900/60'
              }`}
            >
              <button /* ds-allow:button: 行本体（头像+两行文字）是进成员对话视图的入口，Button primitive 无此形态 */
                type="button"
                data-testid={`agents-panel-open-${row.key}`}
                onClick={() => setViewingMemberId(row.key)}
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
              >
                {row.kind === 'expert' ? (
                  <RoleInitialAvatar
                    roleId={row.roleId ?? row.name}
                    name={name ?? row.displayName ?? row.name}
                    icon={row.icon}
                    className="h-6 w-6 shrink-0 text-[10px]"
                  />
                ) : (
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-800 text-zinc-400">
                    <Bot className="h-3.5 w-3.5" aria-hidden />
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <span className="flex items-center gap-1">
                    <span className={`text-xs font-medium text-zinc-100 ${row.task?.metadata?.titleFromUser === true ? 'min-w-0 break-words' : 'truncate'}`}>
                      {name ?? row.displayName ?? row.name}
                    </span>
                    {row.isLead && (
                      <span
                        data-testid={`member-lead-badge-${row.roleId ?? row.key}`}
                        className="shrink-0 rounded bg-amber-400/15 px-1 py-0.5 text-[9px] font-medium leading-none text-badge-warning"
                      >
                        {text.leadLabel}
                      </span>
                    )}
                    {row.kind === 'task' && (
                      <span className="shrink-0 rounded bg-zinc-800 px-1 py-0.5 text-[9px] leading-none text-zinc-400">
                        {text.panel.backgroundBadge}
                      </span>
                    )}
                    {row.worktreeInfo && (
                      <span
                        data-testid={`agents-panel-worktree-${row.key}`}
                        data-worktree-status={row.worktreeInfo.status}
                        title={row.worktreeInfo.branch
                          ? interpolate(text.panel.worktreeBranchTitle, { branch: row.worktreeInfo.branch })
                          : undefined}
                        className={`inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded px-1 py-0.5 text-[9px] font-medium leading-none ${
                          row.worktreeInfo.status === 'preserved'
                            ? 'bg-amber-400/15 text-badge-warning'
                            : 'bg-sky-500/15 text-badge-info'
                        }`}
                      >
                        <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden />
                        {row.worktreeInfo.status === 'preserved'
                          ? text.panel.worktreePendingReview
                          : text.panel.worktreeActive}
                      </span>
                    )}
                  </span>
                  {name && <span className="mt-1 space-y-1 text-[11px] text-zinc-400">
                    <span className="block">{copy.duty} · {duties?.join(', ') || name}</span>
                    <span className="block">{copy.last} · {last ? copy.kinds[last.kind] + ' · ' + last.seq : copy.none}</span>
                    {model && <span className="block">{model}</span>}
                  </span>}
                  <span className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 leading-relaxed">
                    <span
                      data-testid={`agents-panel-status-${row.key}`}
                      className={`min-w-0 break-words text-[11px] ${
                        row.hold === 'approval' || row.status === 'waiting'
                          ? 'text-badge-warning'
                          : row.status === 'failed'
                            ? 'text-badge-danger'
                            : 'text-zinc-500'
                      }`}
                    >
                      {name ? copy.activity + ' · ' + team?.progress.activity.get(row.key) : statusLabel(row)}
                    </span>
                    {toolSteps !== undefined && (
                      <span className="shrink-0 whitespace-nowrap text-[10px] text-zinc-500" data-testid="agents-panel-tool-steps">
                        {interpolatePlural(t.expert.workRecord.tools, toolSteps)}
                      </span>
                    )}
                    {stopHintKey === row.key && (
                      <span
                        data-testid={`agents-panel-stop-hint-${row.key}`}
                        className="text-[10px] text-badge-warning"
                      >
                        · {text.panel.stopFailedHint}
                      </span>
                    )}
                    {/* spawn_agent 静默子代理的行级两档提示：quiet 复用 workflowStall.quiet； */}
                    {/* long 用 rowLong（不复用 long：它声称已提醒 Neo，行级并没有）。 */}
                    {stallLevel === 'quiet' && (
                      <span
                        data-testid={`agents-panel-quiet-${row.key}`}
                        className="truncate text-[10px] text-badge-warning"
                      >
                        · {t.workflowStall.quiet}
                      </span>
                    )}
                    {stallLevel === 'long' && (
                      <span
                        data-testid={`agents-panel-long-${row.key}`}
                        className="truncate text-[10px] text-badge-warning"
                      >
                        · {t.workflowStall.rowLong}
                      </span>
                    )}
                  </span>
                </span>
              </button>
              {row.status === 'standby' && row.member?.standbyKey && (
                <button /* ds-allow:button: standby 成员的删除是图标级小按钮，Button primitive 无此紧凑图标变体 */
                  type="button"
                  data-testid={`member-standby-remove-${row.roleId ?? row.key}`}
                  onClick={() => removeStandbyMember(row)}
                  aria-label={text.standbyRemoveAria.replace('{name}', row.displayName ?? row.name)}
                  className="shrink-0 rounded-full p-0.5 text-zinc-500 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              )}
              {row.worktreeInfo?.status === 'preserved' && (
                <button /* ds-allow:button: 行级查看独立副本改动是超小文本按钮，与行级停同档 */
                  type="button"
                  data-testid={`agents-panel-worktree-review-${row.key}`}
                  onClick={() => { if (row.worktreeInfo) void handleReviewMemberWorktree(row, row.worktreeInfo); }}
                  className="shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] text-badge-warning transition-colors hover:bg-zinc-800"
                >
                  {text.panel.worktreeReviewAction}
                </button>
              )}
              {row.stoppable && (
                <button /* ds-allow:button: 行级停是超小文本按钮，与面板顶部停止全部同档 */
                  type="button"
                  data-testid={`agents-panel-stop-${row.key}`}
                  onClick={() => { void stopRow(row); }}
                  disabled={stoppingKey === row.key}
                  className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] transition-colors hover:bg-zinc-800 hover:text-badge-danger disabled:cursor-not-allowed disabled:opacity-50 ${
                    stallLevel === 'long' ? 'text-badge-danger' : 'text-zinc-400'
                  }`}
                >
                  <Square className="mr-0.5 inline h-2.5 w-2.5" aria-hidden />
                  {stoppingKey === row.key ? text.stopAllStopping : text.panel.stopRow}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {!team && eventLogLength > 0 && (
        <div className="mt-2 border-t border-white/[0.06] pt-2">
          <button /* ds-allow:button: 事件折叠区开关是超小文本按钮，与 TaskPanel tab 同档 */
            type="button"
            data-testid="agents-panel-events-toggle"
            onClick={() => setEventsOpen((open) => !open)}
            className="flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-300"
          >
            {eventsOpen
              ? <ChevronDown className="h-3 w-3" aria-hidden />
              : <ChevronRight className="h-3 w-3" aria-hidden />}
            {text.panel.eventsToggle.replace('{count}', String(eventLogLength))}
          </button>
          {eventsOpen && (
            <div data-testid="agents-panel-events" className="mt-1 max-h-64 overflow-y-auto">
              <DiscussionStream />
            </div>
          )}
        </div>
      )}

      {(totalTokens > 0 || (elapsedMs !== null && elapsedMs > 0)) && (
        <div data-testid="agents-panel-usage" className="mt-2 flex items-center gap-3 border-t border-white/[0.06] pt-2 text-[11px] text-zinc-500">
          {totalTokens > 0 && (
            <span className="inline-flex items-center gap-1" title={text.tokensTitle}>
              <Zap className="h-3 w-3" aria-hidden />
              {formatPanelTokens(totalTokens)}
            </span>
          )}
          {elapsedMs !== null && elapsedMs > 0 && (
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" aria-hidden />
              {formatPanelDuration(elapsedMs, text.panel.duration)}
            </span>
          )}
        </div>
      )}
      <WorktreeReviewModal
        worktree={reviewWorktree}
        projectId={reviewWorktree?.projectId ?? undefined}
        isOpen={Boolean(reviewWorktree)}
        onClose={() => setReviewWorktree(null)}
      />
    </div>
  );
};
