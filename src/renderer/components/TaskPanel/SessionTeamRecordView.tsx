import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, RotateCcw, Square } from 'lucide-react';
import { getSwarmRunScopeKey, parseScopedSwarmAgentId, type SwarmLaunchRequest } from '@shared/contract/swarm';
import type { TeamPost } from '@shared/contract/teamRecord';
import type { SwarmRunDetail } from '@shared/contract/swarmTrace';
import { useI18n } from '../../hooks/useI18n';
import { interpolate, interpolatePlural } from '../../i18n/interpolate';
import { formatDateTime } from '../../utils/formatDateTime';
import { formatPathForDisplay } from '../../utils/formatPathForDisplay';
import { useAppStore } from '../../stores/appStore';
import { useMemberViewStore } from '../../stores/memberViewStore';
import { type TeamPanelTab, useTeamReadingStore } from '../../stores/teamReadingStore';
import type { AgentRow, AgentRowWorktreeInfo } from '../../utils/agentRows';
import type { useAgentRowStallLevels } from '../../hooks/useAgentRowStallLevels';
import { taskTeamScope, type usePanelRecord } from '../../hooks/useTeamRecord';
import { summarizeTeamModels } from '../../utils/teamMemberModel';
import { currentAssignment, hasUnstartedRevision, type teamProgress } from '../../utils/teamProgress';
import { teamWakeCopy } from '@shared/i18n/teamWake';
import { RoleInitialAvatar } from '../features/expert/RoleInitialAvatar';
import { Badge } from '../primitives/Badge';
import { Button } from '../primitives/Button';
import { TeamHistory } from '../features/swarm/TeamHistory';
import { useSwarmStore } from '../../stores/swarmStore';
import { DivisionBrief, DivisionRevision } from './DivisionRevision';
import { MemberWorktreeBadge, MemberWorktreeReviewButton } from './MemberWorktreeBadge';

type PanelTeam = NonNullable<ReturnType<typeof usePanelRecord>>;
type Progress = ReturnType<typeof teamProgress>;
type StatusTone = 'success' | 'info' | 'warning' | 'danger' | 'neutral';

function extractDeliverableSnippet(output: string): string {
  for (const rawLine of output.split('\n')) {
    const cleaned = rawLine
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .trim();
    if (cleaned) return cleaned.length > 72 ? `${cleaned.slice(0, 71)}…` : cleaned;
  }
  return '';
}

function trimDeliverableBody(output: string): string {
  const trimmed = output.trim();
  return trimmed.length > 1500 ? `${trimmed.slice(0, 1499)}…` : trimmed;
}

function fileBasename(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? filePath;
}

function statusBadgeToneClass(tone: StatusTone): string {
  switch (tone) {
    case 'success':
      return 'border-badge-success bg-badge-success text-badge-success';
    case 'info':
      return 'border-badge-info bg-badge-info text-badge-info';
    case 'warning':
      return 'border-badge-warning bg-badge-warning text-badge-warning';
    case 'danger':
      return 'border-badge-danger bg-badge-danger text-badge-danger';
    case 'neutral':
      return 'border-zinc-700 bg-zinc-800/70 text-zinc-400';
  }
}

function dotToneClass(tone: StatusTone): string {
  switch (tone) {
    case 'success':
      return 'bg-mark-success';
    case 'info':
      return 'bg-mark-info';
    case 'warning':
      return 'bg-mark-warning';
    case 'danger':
      return 'bg-mark-danger';
    case 'neutral':
      return 'bg-zinc-600';
  }
}

interface FlowNodeView {
  id: string;
  taskTitle: string;
  ownerId?: string;
  ownerName: string;
  showTaskTitle: boolean;
  statusText: string;
  tone: StatusTone;
  relationText: string;
  cancelled: boolean;
}

interface FlowStageView {
  key: string;
  title: string;
  tone: StatusTone;
  nodes: FlowNodeView[];
}

function buildFlowStages(
  progress: Progress,
  posts: TeamPost[],
  copy: ReturnType<typeof useI18n>['t']['expert']['teamRecord'],
): FlowStageView[] {
  if (progress.all.length === 0) return [];
  const nameOf = (id: string) => progress.displayNames.get(id) ?? progress.names.get(id) ?? copy.member;
  const memberStatusById = new Map(progress.members.map(row => [row.key, row.member?.record?.status]));
  const tasksPerOwner = new Map<string, number>();
  for (const task of progress.all) {
    if (task.owner) tasksPerOwner.set(task.owner, (tasksPerOwner.get(task.owner) ?? 0) + 1);
  }

  const upstreamByTarget = new Map<string, Set<string>>();
  for (const post of posts) {
    if (post.kind === 'submit' && post.memberId) {
      for (const targetId of post.audience) {
        const set = upstreamByTarget.get(targetId) ?? new Set<string>();
        set.add(post.memberId);
        upstreamByTarget.set(targetId, set);
      }
    }
  }

  const makeNode = (task: Progress['all'][number]): FlowNodeView & { hasUpstream: boolean; isWaitingOrCancelled: boolean; stream?: string } => {
    const ownerStatus = task.owner ? memberStatusById.get(task.owner) : undefined;
    const ownerName = task.owner ? nameOf(task.owner) : task.title;
    const showTaskTitle = Boolean(task.owner && (tasksPerOwner.get(task.owner) ?? 0) > 1);
    const upstreamIds = new Set<string>([
      ...(upstreamByTarget.get(task.id) ?? []),
      ...(task.owner ? (upstreamByTarget.get(task.owner) ?? []) : []),
    ]);
    if (task.owner) upstreamIds.delete(task.owner);
    const downstreamIds = (task.submission?.audience ?? []).filter(id => id !== task.owner);

    let statusText: string;
    let tone: StatusTone;
    let cancelled = false;
    if (task.returns.length > 0) {
      statusText = copy.kinds.return;
      tone = 'warning';
    } else if (task.done) {
      statusText = task.latest?.kind === 'accept' ? copy.kinds.accept : copy.groupDelivered;
      tone = 'success';
    } else if (task.submission) {
      statusText = copy.review;
      tone = 'warning';
    } else if (task.latest?.kind === 'cancel' || ownerStatus === 'cancelled') {
      statusText = copy.states.cancelled;
      tone = 'neutral';
      cancelled = true;
    } else if (task.latest?.kind === 'block' || ownerStatus === 'failed') {
      statusText = task.latest?.kind === 'block' ? copy.kinds.block : copy.states.failed;
      tone = 'danger';
    } else if (ownerStatus === 'pending' || ownerStatus === 'ready') {
      statusText = copy.states.pending;
      tone = 'warning';
    } else if (ownerStatus === 'running') {
      statusText = copy.states.running;
      tone = 'info';
    } else if (task.latest) {
      statusText = copy.kinds[task.latest.kind];
      tone = 'info';
    } else {
      statusText = copy.none;
      tone = 'neutral';
    }

    const relations: string[] = [];
    if (upstreamIds.size > 0) {
      relations.push(interpolate(copy.flowReceivesFrom, {
        sources: Array.from(upstreamIds, nameOf).join(', '),
      }));
    }
    if (downstreamIds.length > 0) {
      relations.push(interpolate(copy.flowHandoffTo, {
        targets: downstreamIds.map(nameOf).join(', '),
      }));
    }
    if (relations.length === 0) {
      relations.push(cancelled ? copy.cancelledNoOutput : copy.flowImmediate);
    }

    const isWaitingOrCancelled = !task.submission && !task.done && (
      cancelled || ownerStatus === 'pending' || ownerStatus === 'ready'
    );

    return {
      id: task.id,
      taskTitle: task.title,
      ownerId: task.owner,
      ownerName,
      showTaskTitle,
      statusText,
      tone,
      relationText: relations.join(' · '),
      cancelled,
      hasUpstream: upstreamIds.size > 0,
      isWaitingOrCancelled,
      stream: task.stream,
    };
  };

  const nodes = progress.all.map(makeNode);
  const stageTone = (list: FlowNodeView[]): StatusTone => {
    if (list.some(item => item.tone === 'danger')) return 'danger';
    if (list.some(item => item.tone === 'warning')) return 'warning';
    if (list.some(item => item.tone === 'info')) return 'info';
    if (list.every(item => item.cancelled)) return 'neutral';
    return 'success';
  };

  const streams = Array.from(new Set(nodes.map(item => item.stream).filter(Boolean)));
  if (streams.length > 1) {
    return streams.map((stream, index) => {
      const grouped = nodes.filter(item => item.stream === stream);
      return {
        key: `stream-${stream}`,
        title: `${copy.stream} ${index + 1}`,
        tone: stageTone(grouped),
        nodes: grouped,
      };
    });
  }

  const startNodes = nodes.filter(item => !item.hasUpstream && !item.isWaitingOrCancelled);
  const handoffNodes = nodes.filter(item => item.hasUpstream && !item.isWaitingOrCancelled);
  const pendingNodes = nodes.filter(item => item.isWaitingOrCancelled);

  const stages: FlowStageView[] = [];
  if (startNodes.length > 0) {
    stages.push({ key: 'start', title: copy.flowStageStart, tone: stageTone(startNodes), nodes: startNodes });
  }
  if (handoffNodes.length > 0) {
    stages.push({ key: 'handoff', title: copy.flowStageHandoff, tone: stageTone(handoffNodes), nodes: handoffNodes });
  }
  if (pendingNodes.length > 0) {
    stages.push({ key: 'pending', title: copy.flowStagePending, tone: stageTone(pendingNodes), nodes: pendingNodes });
  }
  return stages;
}

interface SessionTeamRecordViewProps {
  sessionId: string | null;
  rows: AgentRow[];
  team: PanelTeam;
  launch: SwarmLaunchRequest | undefined;
  durableDetail: SwarmRunDetail | null;
  voiceCallLive: boolean;
  voiceActiveAgentId: string | null | undefined;
  stallLevels: ReturnType<typeof useAgentRowStallLevels>;
  stoppingKey: string | null;
  stopHintKey: string | null;
  onStopRow: (row: AgentRow) => void;
  onReviewMemberWorktree?: (row: AgentRow, worktree: AgentRowWorktreeInfo) => void;
  renderOrdinaryRow: (row: AgentRow) => React.ReactNode;
}

export const SessionTeamRecordView: React.FC<SessionTeamRecordViewProps> = ({
  sessionId,
  rows,
  team,
  launch,
  durableDetail,
  voiceCallLive,
  voiceActiveAgentId,
  stallLevels,
  stoppingKey,
  stopHintKey,
  onStopRow,
  onReviewMemberWorktree,
  renderOrdinaryRow,
}) => {
  const { t, language } = useI18n();
  const text = t.expert.memberBar;
  const copy = t.expert.teamRecord;
  const providerNames = useAppStore((state) => state.providerDisplayNames);
  const setViewingMemberId = useMemberViewStore((state) => state.setViewingMemberId);
  const [expandedPreviews, setExpandedPreviews] = useState<Record<string, boolean>>({});
  const memberCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const teamStorageId = rows.find(row => row.member?.record)?.member?.record?.runId;
  const teamScope = taskTeamScope(sessionId, teamStorageId);
  const teamKey = team.record?.key ?? (teamScope ? getSwarmRunScopeKey(teamScope) : null);

  const activeTab: TeamPanelTab = useTeamReadingStore(
    (state) => (teamKey ? state.activeTabs[teamKey] : undefined) ?? 'members',
  );
  const selectedRunScope = useTeamReadingStore(
    (state) => (sessionId ? state.selectedRunScopes[sessionId] : undefined),
  );
  const highlightedScopeKey = useTeamReadingStore((state) => state.highlightedScopeKey);
  const highlightedMemberId = useTeamReadingStore((state) => state.highlightedMemberId);
  const setActiveTab = useTeamReadingStore((state) => state.setActiveTab);
  const focusMember = useTeamReadingStore((state) => state.focusMember);
  const clearRunScope = useTeamReadingStore((state) => state.clearRunScope);

  const finalOutputById = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of durableDetail?.agents ?? []) {
      const out = item.finalOutput?.trim();
      if (out) map.set(item.agentId, out);
    }
    return map;
  }, [durableDetail?.agents]);

  const filesChangedById = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const item of durableDetail?.agents ?? []) {
      if (item.filesChanged?.length) map.set(item.agentId, item.filesChanged);
    }
    return map;
  }, [durableDetail?.agents]);

  const modelSummary = useMemo(
    () => summarizeTeamModels(team.record?.models, t, language, providerNames),
    [team.record?.models, t, language, providerNames],
  );

  const flowStages = useMemo(
    () => buildFlowStages(team.progress, team.record?.posts ?? [], copy),
    [team.progress, team.record?.posts, copy],
  );

  const matchesHighlight = (rowKey: string): boolean => {
    if (!highlightedMemberId) return false;
    if (highlightedScopeKey && teamKey && highlightedScopeKey !== teamKey) return false;
    if (highlightedMemberId === rowKey) return true;
    const localId = parseScopedSwarmAgentId(rowKey)?.localAgentId;
    return Boolean(localId && localId === highlightedMemberId);
  };

  const memberFilesOf = (row: AgentRow): readonly string[] => {
    const fromDetail = filesChangedById.get(row.key);
    const fromRow = row.filesChanged;
    if (fromDetail?.length) return fromDetail;
    return fromRow?.length ? fromRow : [];
  };

  const memberHasPreview = (row: AgentRow): boolean => (
    finalOutputById.has(row.key)
    || memberFilesOf(row).length > 0
    || team.progress.all.some(item => item.owner === row.key && Boolean(item.submission))
  );

  useEffect(() => {
    if (activeTab !== 'members' || !highlightedMemberId) return;
    const matched = team.progress.members.find((row) => matchesHighlight(row.key));
    if (!matched) return;
    if (memberHasPreview(matched)) {
      setExpandedPreviews((prev) => (prev[matched.key] ? prev : { ...prev, [matched.key]: true }));
    }
    memberCardRefs.current.get(matched.key)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [highlightedMemberId, highlightedScopeKey, activeTab, teamKey]);

  const { progress, record } = team;
  const activeRunId = useSwarmStore((state) => state.activeRunId);
  const brief = record?.progress.brief;
  const briefTitle = brief && progress.titles.get(brief.taskId);
  // Only the run in progress can still take a new scope.
  const runId = taskTeamScope(sessionId, progress.members[0]?.member?.record?.runId)?.runId;
  const revisable = sessionId && record && runId && runId === activeRunId && record.progress.members?.some(member =>
    member.divisionDuty === 'author' && (member.status === 'prepared' || member.status === 'dispatched'));
  const { counts, taskCounts } = progress;
  const teamMemberKeys = new Set(progress.members.map(row => row.key));
  const extraRows = rows.filter(row => !teamMemberKeys.has(row.key));

  const deliveredRows: AgentRow[] = [];
  const activeRows: AgentRow[] = [];
  const isDivision = record?.progress.members?.some(member => member.divisionDuty);
  const cancelledRows: AgentRow[] = [];

  for (const row of progress.members) {
    const status = row.member?.record?.status;
    const owned = progress.all.filter(item => item.owner === row.key);
    const ownedDone = owned.length > 0 && owned.every(item => item.done);
    if (status === 'cancelled') {
      cancelledRows.push(row);
    } else if ((ownedDone || status === 'completed') && !row.hold && !owned.some(item => item.returns.length > 0)
      && !(isDivision && owned.some(item => !item.done))) {
      deliveredRows.push(row);
    } else {
      activeRows.push(row);
    }
  }

  const activeGroupCount = [deliveredRows.length > 0, activeRows.length > 0, cancelledRows.length > 0].filter(Boolean).length;
  const showGroupHeaders = activeGroupCount > 1 || cancelledRows.length > 0 || deliveredRows.length > 0;

  const approvalHolds = progress.members.filter(row => row.hold);
  const pinnedReturns = progress.all.flatMap(({ returns, title }) => returns.map(post => ({ post, title })));
  const hasUrgentBanners = Boolean(
    launch || record?.failed || record?.incomplete || approvalHolds.length > 0 || pinnedReturns.length > 0,
  );

  const tabs: Array<{ id: TeamPanelTab; label: string }> = [
    { id: 'members', label: copy.tabMembers },
    { id: 'flow', label: copy.tabFlow },
    { id: 'logs', label: record ? `${copy.tabLogs} (${record.posts.length})` : copy.tabLogs },
  ];

  const renderTeamMemberCard = (row: AgentRow) => {
    const voiceActive = voiceCallLive && (row.key === voiceActiveAgentId || row.roleId === voiceActiveAgentId);
    const stallLevel = stallLevels.get(row.key) ?? 'none';
    const isHighlighted = matchesHighlight(row.key);
    const primaryName = progress.displayNames.get(row.key) ?? progress.names.get(row.key) ?? row.displayName ?? row.name;
    const roleLabel = progress.roleLabels.get(row.key);
    const showRoleTag = Boolean(
      !row.isLead && roleLabel && roleLabel !== primaryName && !primaryName.startsWith(roleLabel),
    );
    const ownedTasks = progress.all.filter(item => item.owner === row.key);
    const hasReturn = ownedTasks.some(item => item.returns.length > 0);
    const awaitingReview = ownedTasks.some(item => item.submission && !item.done && item.returns.length === 0);
    const allOwnedDone = ownedTasks.length > 0 && ownedTasks.every(item => item.done);
    const recordStatus = row.member?.record?.status;
    const isCancelled = recordStatus === 'cancelled';

    let badgeText: string;
    let badgeTone: StatusTone;
    if (row.hold) {
      badgeText = copy.approval;
      badgeTone = 'warning';
    } else if (hasReturn) {
      badgeText = copy.kinds.return;
      badgeTone = 'warning';
    } else if (awaitingReview) {
      badgeText = copy.review;
      badgeTone = 'warning';
    } else if (allOwnedDone) {
      badgeText = copy.groupDelivered;
      badgeTone = 'success';
    } else if (recordStatus === 'completed') {
      badgeText = copy.states.completed;
      badgeTone = 'success';
    } else if (recordStatus === 'running') {
      badgeText = copy.states.running;
      badgeTone = 'info';
    } else if (recordStatus === 'pending' || recordStatus === 'ready') {
      badgeText = copy.states.pending;
      badgeTone = 'warning';
    } else if (recordStatus === 'failed') {
      badgeText = copy.states.failed;
      badgeTone = 'danger';
    } else if (recordStatus === 'cancelled') {
      badgeText = copy.states.cancelled;
      badgeTone = 'neutral';
    } else {
      badgeText = progress.activity.get(row.key) ?? copy.none;
      badgeTone = 'neutral';
    }

    const perRowModel = modelSummary?.rowModelText(row.key, recordStatus) ?? null;
    const finalOutput = finalOutputById.get(row.key);
    const filesChanged = memberFilesOf(row);
    const submittedTasks = ownedTasks.filter((item): item is typeof item & { submission: TeamPost } => Boolean(item.submission));
    const hasPreview = Boolean(finalOutput) || filesChanged.length > 0 || submittedTasks.length > 0;
    const previewLabel = finalOutput
      ? (extractDeliverableSnippet(finalOutput) || copy.deliverableSummary)
      : filesChanged.length === 1
        ? fileBasename(filesChanged[0])
        : filesChanged.length > 1
          ? interpolatePlural(copy.filesCountSummary, filesChanged.length, { file: fileBasename(filesChanged[0]) })
        : submittedTasks.length === 1
          ? `${submittedTasks[0].title} · ${copy.submittedDeliverable} #${submittedTasks[0].submission.seq}`
          : interpolatePlural(copy.submittedCount, submittedTasks.length);
    const last = progress.last.get(row.key);
    const isExpanded = Boolean(expandedPreviews[row.key]);
    const assignment = currentAssignment(record?.posts, row.key);

    return (
      <div
        key={row.key}
        ref={(el) => {
          if (el) memberCardRefs.current.set(row.key, el);
          else memberCardRefs.current.delete(row.key);
        }}
        data-testid={`agents-panel-row-${row.key}`}
        data-voice-active={voiceActive || undefined}
        data-highlighted={isHighlighted || undefined}
        className={`rounded-lg border p-2 transition-colors ${
          isHighlighted
            ? 'border-badge-info bg-zinc-900/90 ring-1 ring-badge-info/50'
            : voiceActive
              ? 'border-badge-success/70 bg-emerald-500/10 ring-1 ring-emerald-400/40'
              : isCancelled
                ? 'border-dashed border-zinc-800 bg-zinc-950/30 opacity-75'
                : 'border-zinc-800 bg-zinc-900/60'
        }`}
      >
        <div className="flex items-center gap-1.5">
          <button /* ds-allow:button: 成员卡头部是进成员对话视图的入口，Button primitive 无此形态 */
            type="button"
            data-testid={`agents-panel-open-${row.key}`}
            onClick={() => setViewingMemberId(row.key)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <RoleInitialAvatar
              roleId={row.roleId ?? row.name}
              name={primaryName}
              icon={row.icon}
              className="h-6 w-6 shrink-0 text-[10px]"
            />
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              <span className={`truncate text-xs font-medium ${isCancelled ? 'text-zinc-400' : 'text-zinc-100'}`}>
                {primaryName}
              </span>
              {showRoleTag && (
                <Badge className="border-zinc-700/80 bg-zinc-800/80 text-[10px] leading-none text-zinc-400">
                  {roleLabel}
                </Badge>
              )}
              {row.isLead && (
                <Badge
                  data-testid={`member-lead-badge-${row.roleId ?? row.key}`}
                  className="border-badge-warning bg-badge-warning text-[9px] font-medium leading-none text-badge-warning"
                >
                  {text.leadLabel}
                </Badge>
              )}
              {row.worktreeInfo && (
                <MemberWorktreeBadge rowKey={row.key} worktree={row.worktreeInfo} copy={text.panel} />
              )}
            </span>
          </button>
          <Badge
            data-testid={`agents-panel-status-${row.key}`}
            className={`text-[10px] leading-none ${statusBadgeToneClass(badgeTone)}`}
          >
            {badgeText}
          </Badge>
          {row.worktreeInfo?.status === 'preserved' && onReviewMemberWorktree && (
            <MemberWorktreeReviewButton
              row={row}
              worktree={row.worktreeInfo}
              copy={text.panel}
              onReview={onReviewMemberWorktree}
            />
          )}
          {row.stoppable && (
            <button /* ds-allow:button: 行级停是超小文本按钮，与面板顶部停止全部同档 */
              type="button"
              data-testid={`agents-panel-stop-${row.key}`}
              onClick={() => onStopRow(row)}
              disabled={stoppingKey === row.key}
              className={`shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] transition-colors hover:bg-zinc-800 hover:text-badge-danger disabled:cursor-not-allowed disabled:opacity-50 ${
                stallLevel === 'long' ? 'text-badge-danger' : 'text-zinc-400'
              }`}
            >
              <Square className="mr-0.5 inline h-2.5 w-2.5" aria-hidden />
              {stoppingKey === row.key ? text.stopAllStopping : text.panel.stopRow}
            </button>
          )}
        </div>

        {assignment && (
          <div data-testid={`team-member-assignment-${row.key}`} className="mt-1.5 line-clamp-3 text-[11px] text-zinc-200">
            {interpolate(copy.newDuty, { assignment })}
          </div>
        )}
        {hasUnstartedRevision(record?.progress.members, row.key, recordStatus) && (
          <div data-testid={`team-member-received-${row.key}`} className="mt-1.5 text-[11px] text-badge-warning">
            {teamWakeCopy[language].received}
          </div>
        )}

        {perRowModel && (
          <div data-testid={`agents-panel-model-${row.key}`} className="mt-1.5 text-[10px] text-zinc-400">
            {perRowModel}
          </div>
        )}

        {hasPreview && (
          <div className="mt-1.5">
            <button /* ds-allow:button: 产物内联预览条是紧凑折叠行，Button primitive 无此形态 */
              type="button"
              data-testid={`team-member-preview-toggle-${row.key}`}
              aria-expanded={isExpanded}
              onClick={() => setExpandedPreviews(prev => ({ ...prev, [row.key]: !prev[row.key] }))}
              className="flex w-full items-center justify-between gap-2 whitespace-nowrap rounded-md border border-zinc-800 bg-zinc-950/50 px-2 py-1 text-left text-[11px] text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <FileText className="h-3 w-3 shrink-0 text-zinc-400" aria-hidden />
                <span className="truncate">{previewLabel}</span>
              </span>
              <span className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap text-[10px] text-badge-info">
                {isExpanded ? copy.deliverableCollapse : copy.deliverablePreview}
                {isExpanded
                  ? <ChevronDown className="h-3 w-3" aria-hidden />
                  : <ChevronRight className="h-3 w-3" aria-hidden />}
              </span>
            </button>
            {isExpanded && (
              <div
                data-testid={`team-member-preview-${row.key}`}
                className="mt-1.5 space-y-2 rounded-md border border-zinc-800/80 bg-zinc-950/60 p-2 text-[11px] leading-relaxed text-zinc-200"
              >
                {submittedTasks.length > 0 && (
                  <div className="space-y-1.5">
                    {submittedTasks.map(task => {
                      const recipients = task.submission.audience.map(
                        id => progress.displayNames.get(id) ?? progress.names.get(id) ?? copy.member,
                      );
                      const taskTone: StatusTone = task.returns.length > 0 ? 'warning' : task.done ? 'success' : 'warning';
                      const taskStatusLabel = task.returns.length > 0
                        ? copy.kinds.return
                        : task.done
                          ? (task.latest?.kind === 'accept' ? copy.kinds.accept : copy.groupDelivered)
                          : copy.review;
                      return (
                        <div key={task.id} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate font-medium text-zinc-200">{task.title}</span>
                            <Badge className={`text-[10px] leading-none ${statusBadgeToneClass(taskTone)}`}>
                              {taskStatusLabel}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-zinc-400">
                            <span className="min-w-0 truncate">
                              <time dateTime={new Date(task.submission.recordedAt).toISOString()}>
                                {formatDateTime(task.submission.recordedAt, language)}
                              </time>
                              {recipients.length > 0 && ` · ${interpolate(copy.flowHandoffTo, { targets: recipients.join(', ') })}`}
                            </span>
                            {teamKey && (
                              <button /* ds-allow:button: 预览区跳转日志原帖的紧凑行内链接 */
                                type="button"
                                data-testid={`team-member-preview-post-${task.submission.seq}`}
                                onClick={() => useTeamReadingStore.getState().jump(teamKey, task.submission.seq)}
                                className="shrink-0 whitespace-nowrap text-[10px] text-badge-info hover:underline"
                              >
                                {copy.original} {task.submission.seq} ›
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {filesChanged.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] font-medium text-zinc-400">
                      {copy.changedFiles} ({filesChanged.length})
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {filesChanged.map(filePath => (
                        <Badge
                          key={filePath}
                          title={formatPathForDisplay(filePath, { keepLocation: true })}
                          className="max-w-full truncate border-zinc-700/80 bg-zinc-900 text-[10px] text-zinc-300"
                        >
                          {fileBasename(filePath)}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {finalOutput && (
                  <div className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">
                    {trimDeliverableBody(finalOutput)}
                  </div>
                )}

                <div className="flex justify-end border-t border-zinc-800/70 pt-1">
                  <button /* ds-allow:button: 内联预览区底部跳转完整对话的小链接按钮 */
                    type="button"
                    onClick={() => setViewingMemberId(row.key)}
                    className="whitespace-nowrap text-[10px] font-medium text-badge-info hover:underline"
                  >
                    {copy.openConversation} ›
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {!hasPreview && (last || isCancelled) && (
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            {last ? (
              <>
                <span className="truncate">
                  {copy.kinds[last.kind]} · #{last.seq}
                </span>
                {teamKey && (
                  <button /* ds-allow:button: 跳转日志原帖的紧凑行内链接 */
                    type="button"
                    onClick={() => useTeamReadingStore.getState().jump(teamKey, last.seq)}
                    className="shrink-0 whitespace-nowrap text-[10px] text-zinc-400 hover:text-zinc-200"
                  >
                    {copy.original} {last.seq} ›
                  </button>
                )}
              </>
            ) : (
              <span className="truncate text-zinc-500">{copy.cancelledNoOutput}</span>
            )}
          </div>
        )}

        {(stopHintKey === row.key || stallLevel !== 'none') && (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-badge-warning">
            {stopHintKey === row.key && (
              <span data-testid={`agents-panel-stop-hint-${row.key}`}>
                {text.panel.stopFailedHint}
              </span>
            )}
            {stallLevel === 'quiet' && (
              <span data-testid={`agents-panel-quiet-${row.key}`}>
                {t.workflowStall.quiet}
              </span>
            )}
            {stallLevel === 'long' && (
              <span data-testid={`agents-panel-long-${row.key}`}>
                {t.workflowStall.rowLong}
              </span>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <div data-testid="team-panel-header" className="mt-2 space-y-1.5 border-b border-zinc-800/80 pb-2.5">
        {taskCounts.total > 0 && (
          <div
            data-testid="team-progress-bar"
            className="flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-zinc-800"
            aria-hidden
          >
            {taskCounts.done > 0 && <div style={{ flex: taskCounts.done }} className="rounded-full bg-mark-success" />}
            {taskCounts.active > 0 && <div style={{ flex: taskCounts.active }} className="rounded-full bg-mark-info" />}
            {taskCounts.blocked > 0 && <div style={{ flex: taskCounts.blocked }} className="rounded-full bg-mark-danger" />}
            {taskCounts.cancelled > 0 && <div style={{ flex: taskCounts.cancelled }} className="rounded-full bg-zinc-600" />}
          </div>
        )}

        <div
          role="status"
          data-testid="team-progress-summary"
          className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] leading-4"
        >
          <span className="font-medium text-zinc-100">
            {taskCounts.done}/{taskCounts.total} {copy.delivered}
            {counts.executing > 0 && (
              <span className="font-normal text-zinc-400"> · {counts.executing} {copy.executing}</span>
            )}
            {counts.waiting > 0 && (
              <span className="font-normal text-zinc-400"> · {counts.waiting} {copy.waiting}</span>
            )}
          </span>
          <span className="flex items-center gap-2 text-zinc-400">
            {counts.failed > 0 && (
              <span className="text-badge-danger">{counts.failed} {copy.failedCount}</span>
            )}
            {counts.cancelled > 0 && (
              <span>{counts.cancelled} {copy.cancelledCount}</span>
            )}
          </span>
        </div>

        {(modelSummary?.shared || (sessionId && selectedRunScope)) && (
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            {modelSummary?.shared ? (
              <Badge
                data-testid="team-shared-model"
                title={modelSummary.shared.fullText}
                className="max-w-full truncate border-zinc-700/80 bg-zinc-900 text-[10px] text-zinc-300"
              >
                {modelSummary.shared.label}{modelSummary.shared.count > 1 ? ` × ${modelSummary.shared.count}` : ''}
              </Badge>
            ) : <span />}
            {sessionId && selectedRunScope && (
              <button /* ds-allow:button: 返回最新运行的紧凑头栏动作按钮，Button primitive 无此超小胶囊形态 */
                type="button"
                data-testid="team-return-latest"
                onClick={() => {
                  clearRunScope(sessionId);
                  if (useMemberViewStore.getState().viewingMemberId) {
                    setViewingMemberId(null);
                  }
                }}
                className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-zinc-700/80 bg-zinc-900 px-1.5 py-0.5 text-[10px] text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100"
              >
                <RotateCcw className="h-2.5 w-2.5" aria-hidden />
                {copy.returnToLatest}
              </button>
            )}
          </div>
        )}
      </div>

      {hasUrgentBanners && (
        <div data-testid="team-urgent-actions" className="mt-2 space-y-1.5">
          {launch && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                useMemberViewStore.getState().revealLaunch({ sessionId: launch.sessionId, launchId: launch.id });
              }}
            >
              {copy.approval} · {t.decisionCard.swarm.title}
            </Button>
          )}
          {record && (record.failed || record.incomplete) && (
            <div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-badge-warning/50 bg-badge-warning p-2 text-[11px] text-badge-warning">
              <span>{record.failed ? copy.failed : copy.missing}</span>
              <Button size="sm" variant="ghost" onClick={record.retry}>{copy.retry}</Button>
            </div>
          )}
          {approvalHolds.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {approvalHolds.map(row => (
                <Button
                  key={row.key}
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    useMemberViewStore.getState().revealApproval(row.key);
                  }}
                >
                  {copy.approval} · {progress.displayNames.get(row.key) ?? progress.names.get(row.key)}
                </Button>
              ))}
            </div>
          )}
          {pinnedReturns.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {pinnedReturns.map(({ post, title }) => (
                <Button
                  key={post.postId}
                  size="sm"
                  variant="secondary"
                  className="text-badge-warning"
                  onClick={() => {
                    if (teamKey) useTeamReadingStore.getState().jump(teamKey, post.seq);
                  }}
                >
                  {copy.kinds.return} · {title} · {post.seq}
                </Button>
              ))}
            </div>
          )}
        </div>
      )}

      {briefTitle && <DivisionBrief itemId={brief.itemId} title={briefTitle} />}
      {revisable && <DivisionRevision key={record.key} sessionId={sessionId} runId={runId} refresh={record.retry} />}

      <div
        role="tablist"
        data-testid="team-panel-tabs"
        className="mt-2.5 grid grid-cols-3 gap-0.5 rounded-lg border border-zinc-800 bg-zinc-900/80 p-0.5"
      >
        {tabs.map(tab => {
          const selected = activeTab === tab.id;
          return (
            <button /* ds-allow:button: 右栏三视图分段 Tab 是紧凑分段控件，Button primitive 无此形态 */
              key={tab.id}
              type="button"
              role="tab"
              data-testid={`team-tab-${tab.id}`}
              aria-selected={selected}
              onClick={() => { if (teamKey) setActiveTab(teamKey, tab.id); }}
              className={`truncate whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors ${
                selected
                  ? 'bg-zinc-800 text-zinc-100 shadow-xs'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="mt-2.5 flex-1 space-y-2.5 overflow-y-auto">
        {activeTab === 'members' && (
          <div data-testid="team-tabpanel-members" className="space-y-2.5">
            {deliveredRows.length > 0 && (
              <div className="space-y-1.5">
                {showGroupHeaders && (
                  <div className="flex items-center justify-between text-[11px] font-medium text-zinc-400">
                    <span>{copy.groupDelivered} ({deliveredRows.length})</span>
                    {deliveredRows.some(memberHasPreview) && (
                      <span className="font-normal text-zinc-500">{copy.clickToPreview}</span>
                    )}
                  </div>
                )}
                {deliveredRows.map(renderTeamMemberCard)}
              </div>
            )}

            {activeRows.length > 0 && (
              <div className="space-y-1.5">
                {showGroupHeaders && (
                  <div className="text-[11px] font-medium text-zinc-400">
                    {copy.groupActive} ({activeRows.length})
                  </div>
                )}
                {activeRows.map(renderTeamMemberCard)}
              </div>
            )}

            {cancelledRows.length > 0 && (
              <div className="space-y-1.5">
                {showGroupHeaders && (
                  <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500">
                    <span>{copy.groupCancelled} ({cancelledRows.length})</span>
                    <span className="font-normal">{copy.cancelledNoOutput}</span>
                  </div>
                )}
                {cancelledRows.map(renderTeamMemberCard)}
              </div>
            )}

            {extraRows.length > 0 && (
              <div className="space-y-1 border-t border-zinc-800/80 pt-2">
                {extraRows.map(renderOrdinaryRow)}
              </div>
            )}
          </div>
        )}

        {activeTab === 'flow' && (
          <div data-testid="team-tabpanel-flow" className="space-y-3">
            {flowStages.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-zinc-500">{copy.flowEmpty}</p>
            ) : (
              flowStages.map((stage, stageIndex) => (
                <div key={stage.key} className="relative pl-4">
                  {stageIndex < flowStages.length - 1 && (
                    <span
                      aria-hidden
                      className="absolute bottom-[-12px] left-[5px] top-4 w-px bg-zinc-800"
                    />
                  )}
                  <span
                    aria-hidden
                    className={`absolute left-0.5 top-1 h-2.5 w-2.5 rounded-full ring-2 ring-zinc-950 ${dotToneClass(stage.tone)}`}
                  />
                  <div className="mb-1.5 text-[11px] font-medium text-zinc-400">
                    {stage.title}
                  </div>
                  <div className="space-y-1.5">
                    {stage.nodes.map(node => (
                      <button /* ds-allow:button: 协作流节点卡是点击定位成员的交互卡片，Button primitive 无此形态 */
                        key={node.id}
                        type="button"
                        data-testid={`team-flow-node-${node.id}`}
                        onClick={() => {
                          if (teamKey && node.ownerId) focusMember(teamKey, node.ownerId);
                        }}
                        className={`block w-full rounded-lg border p-2 text-left transition-colors ${
                          node.cancelled
                            ? 'border-dashed border-zinc-800 bg-zinc-950/30 opacity-75 hover:border-zinc-700'
                            : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className={`truncate text-xs font-medium ${node.cancelled ? 'text-zinc-400' : 'text-zinc-100'}`}>
                              {node.ownerName}
                            </span>
                            {node.showTaskTitle && (
                              <Badge className="border-zinc-700/80 bg-zinc-800/80 text-[10px] leading-none text-zinc-400">
                                {node.taskTitle}
                              </Badge>
                            )}
                          </span>
                          <Badge className={`text-[10px] leading-none ${statusBadgeToneClass(node.tone)}`}>
                            {node.statusText}
                          </Badge>
                        </div>
                        <div className="mt-1 truncate text-[11px] text-zinc-400">
                          {node.relationText}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activeTab === 'logs' && (
          <div data-testid="team-tabpanel-logs">
            {record ? (
              <TeamHistory key={record.key} record={record} progress={progress} />
            ) : (
              <p className="py-4 text-center text-[11px] text-zinc-500">{copy.empty}</p>
            )}
          </div>
        )}
      </div>
    </>
  );
};
