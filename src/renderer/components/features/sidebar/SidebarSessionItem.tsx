import { formatDateTime } from '../../../utils/formatDateTime';
import { useSessionStore } from '../../../stores/sessionStore';
import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '@shared/constants';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { useCronStore } from '../../../stores/cronStore';
import { useAppStore } from '../../../stores/appStore';
import { isSecondaryPageActive } from '../../../utils/secondaryPageActive';
import { hasFailedCurrentRequest } from '../../../utils/overviewRunHeader';
import { useLiveBackgroundAgentCount } from '../../../hooks/useLiveBackgroundAgentCount';
import React from 'react';
import { CircleAlert, Archive, ArchiveRestore, AudioLines, CheckSquare, ChevronRight, GitFork, Loader2, Pin, Square } from 'lucide-react';
import type { SessionRuntimeSummary } from '@shared/ipc';
import type { SessionAutomationSessionSummary } from '@shared/contract';
import { GhostButton, IconButton } from '../../primitives';
import type { SessionWithMeta } from '../../../stores/sessionStore';
import type { CronTaskRunAggregate } from '../../../hooks/useCronRunGroups';
import type { SessionState } from '../../../stores/taskStore';
import {
  getDisplaySessionTitle,
  getLocalizedSessionTitle,
  getSessionStatusPresentation,
  splitCronSessionTitleParts,
} from '../../../utils/sessionPresentation';
import { formatLocalDateTime } from '../../../utils/i18nTime';
import { useCloudQueueStore } from '../../../stores/cloudQueueStore';
import { useCloudQueueEtaTime } from '../../../hooks/useCloudQueueEtaTime';
import { useI18n } from '../../../hooks/useI18n';
import { SidebarMessageHitList } from './SidebarMessageHitList';
import {
  findCronExecutionForSidebarSession,
  getSidebarCronRunStatusLabel,
  getSidebarCronTaskId,
  usesCronCenterHistory,
} from './sidebarCronRunFolding';
import type { useSidebarAttention } from './useSidebarAttention';
import type { SidebarDerivedSessions } from './useSidebarDerivedSessions';
import type { SidebarSessionActions } from './useSidebarSessionActions';
import type { SidebarRowActions } from './useSidebarRowActions';
import {
  SurfaceExecutionRunStatus,
  useSurfaceExecutionRunSession,
} from '../surfaceExecution/SurfaceExecutionRunStatus';
import { useSessionTurnActive } from '../../../hooks/useSessionTurnActive';

/**
 * 需要关注但非运行中的状态，行尾显一个安静的小圆点（不是带文字的彩色 chip），
 * 颜色对齐 sessionPresentation 的语义色。状态点与时间二选一：有状态点时时间让位，
 * 行尾同一时刻只讲一件事。
 */
function getAttentionDotClassName(kind: string): string | null {
  switch (kind) {
    case 'error':
      return 'bg-mark-danger';
    case 'approval':
      return 'bg-mark-accent';
    case 'paused':
      return 'bg-mark-warning';
    case 'incomplete':
      return 'bg-mark-warning/60';
    default:
      return null;
  }
}

function getForkParentSessionId(session: SessionWithMeta): string | null {
  const lineage = session.metadata?.forkLineage;
  if (lineage && typeof lineage === 'object' && !Array.isArray(lineage)) {
    const parentSessionId = (lineage as Record<string, unknown>).parentSessionId;
    if (typeof parentSessionId === 'string' && parentSessionId.trim()) {
      return parentSessionId;
    }
  }
  return null;
}

export interface SidebarSessionItemProps {
  attention?: ReturnType<typeof useSidebarAttention>;
  session: SessionWithMeta;
  overlapTarget?: 'latest' | 'activity';
  unreadSessionIds: Set<string>;
  automationSummariesBySessionId: Record<string, SessionAutomationSessionSummary>;
  /** cron/heartbeat 任务 id → { runCount, latestSessionId }；由 Sidebar.tsx 计算。 */
  cronRunAggregatesByTaskId?: Record<string, CronTaskRunAggregate>;
  currentSessionId: string | null;
  selectedSessionIds: Set<string>;
  pinnedSessionIds: Set<string>;
  renamingId: string | null;
  sessionRuntimes: Map<string, SessionRuntimeSummary>;
  backgroundSessionMap: SidebarDerivedSessions['backgroundSessionMap'];
  sessionStates: Record<string, SessionState>;
  hasNeedsInputForSession: SidebarDerivedSessions['hasNeedsInputForSession'];
  getWaitingDetailForSession?: SidebarDerivedSessions['getWaitingDetailForSession'];
  searchQuery: string;
  messageSearchHitsBySessionId: SidebarDerivedSessions['messageSearchHitsBySessionId'];
  replayEvidenceBySessionId: SidebarDerivedSessions['replayEvidenceBySessionId'];
  reviewItemsBySessionId: SidebarDerivedSessions['reviewItemsBySessionId'];
  trajectoryQualityBySessionId: SidebarDerivedSessions['trajectoryQualityBySessionId'];
  multiSelectMode: boolean;
  hoveredSession: string | null;
  renameValue: string;
  renameInputRef: React.RefObject<HTMLInputElement | null>;
  setHoveredSession: (id: string | null) => void;
  setRenameValue: (value: string) => void;
  handleSelectSession: SidebarSessionActions['handleSelectSession'];
  handleContextMenu: SidebarRowActions['handleContextMenu'];
  handleRenameSubmit: SidebarRowActions['handleRenameSubmit'];
  handleRenameKeyDown: SidebarRowActions['handleRenameKeyDown'];
  handleDoubleClick: SidebarRowActions['handleDoubleClick'];
  handleOpenReplayEvidence: SidebarRowActions['handleOpenReplayEvidence'];
  handleSelectMessageSearchHit: SidebarSessionActions['handleSelectMessageSearchHit'];
  handleArchiveSession: SidebarSessionActions['handleArchiveSession'];
  /** 该任务的旧运行是否已展开。只有最新一行上的 xN 会用到。 */
  cronRunsExpanded?: boolean;
  /** 搜索态不传：xN 保持纯文本，不充当开关。 */
  onToggleCronRuns?: (taskId: string) => void;
}

/** SidebarSessionItem 除 `session` 外的共享 props，供 SidebarProjectGroup 按会话批量透传。 */
export type SidebarSessionItemSharedProps = Omit<SidebarSessionItemProps, 'session' | 'overlapTarget'>;

/**
 * 单条会话行（Codex 风极简版）：默认只显「标题 + 右侧时间」，运行中显 spinner，
 * 需关注状态显一个安静小圆点；hover 只浮现归档（2026-07-29：Replay/产物图标已撤，
 * 入口保留在右键菜单与项目 ⋯ 菜单）。
 * eval 诊断（轨迹质量 / 证据等级）、类型/自动化徽标、摘要行、Replay 证据按钮
 * 全部移出默认行——它们仍可经项目控制台 / Replay 面板查看，不再喧宾夺主。
 */
export const SidebarSessionItem: React.FC<SidebarSessionItemProps> = ({
  session,
  overlapTarget,
  attention,
  unreadSessionIds,
  currentSessionId,
  cronRunAggregatesByTaskId,
  selectedSessionIds,
  pinnedSessionIds,
  renamingId,
  sessionRuntimes,
  backgroundSessionMap,
  sessionStates,
  hasNeedsInputForSession,
  getWaitingDetailForSession,
  searchQuery,
  messageSearchHitsBySessionId,
  multiSelectMode,
  renameValue,
  renameInputRef,
  setRenameValue,
  handleSelectSession,
  handleContextMenu,
  handleRenameSubmit,
  handleRenameKeyDown,
  handleDoubleClick,
  handleSelectMessageSearchHit,
  handleArchiveSession,
  cronRunsExpanded = false,
  onToggleCronRuns,
}) => {
  const { t, language } = useI18n();
  const s = t.sidebarSession;
  const projectCopy = t.sidebarProject;
  const cronTaskId = usesCronCenterHistory(session) ? undefined : getSidebarCronTaskId(session);
  const cronExecution = useCronStore((state) => findCronExecutionForSidebarSession(session, state));
  const isUnread = unreadSessionIds.has(session.id);
  // 二级页（Spaces/能力中心/设置等）盖住会话区时，旧会话行不再高亮；选一个布尔避免无谓重渲染。
  const secondaryPageActive = useAppStore((state) => isSecondaryPageActive(state));
  const isSelected = !secondaryPageActive && currentSessionId === session.id;
  const isChecked = selectedSessionIds.has(session.id);
  const isPinned = pinnedSessionIds.has(session.id);
  const isRenaming = renamingId === session.id;
  const sessionRuntime = sessionRuntimes.get(session.id);
  const backgroundSession = backgroundSessionMap.get(session.id);
  const surfaceExecutionSession = useSurfaceExecutionRunSession(session.id);
  const sessionTurnActive = useSessionTurnActive(session.id);
  const browserTakeoverWaiting = useBackgroundTaskStore((state) => state.tasks.some(
    (task) => task.sessionId === session.id && task.failure?.reason === BACKGROUND_TASK_BROWSER_TAKEOVER,
  ));
  const failedCurrentRequest = useSessionStore((state) => state.currentSessionId === session.id && hasFailedCurrentRequest(state.messages));
  const liveBackgroundCount = useLiveBackgroundAgentCount(session.id, session.status === 'error' || session.status === 'running', session.status === 'running' && !failedCurrentRequest);
  const terminalFailure = liveBackgroundCount === 0 && (failedCurrentRequest || session.status === 'error');
  const parkedBackground = backgroundSession?.completionMessage === BACKGROUND_TASK_BROWSER_TAKEOVER;
  const status = getSessionStatusPresentation(terminalFailure && !parkedBackground ? { sessionStatus: 'error', language } : {
    backgroundSession,
    runtime: sessionRuntime,
    taskState: sessionStates[session.id],
    messageCount: session.messageCount,
    turnCount: session.turnCount,
    sessionStatus: session.status,
    sessionType: session.type,
    originKind: session.origin?.kind,
    cronExecution,
    hasNeedsInput: hasNeedsInputForSession(session.id),
    browserTakeoverWaiting: !sessionTurnActive && browserTakeoverWaiting,
    language,
  });
  const isRunning = liveBackgroundCount > 0 || (!failedCurrentRequest && session.status !== 'error' && sessionTurnActive && (status.kind === 'live' || status.kind === 'background'));
  const queueEntry = useCloudQueueStore(state => state.entries.get(session.id));
  const showQueue = queueEntry && !isRunning && status.kind !== 'approval';
  const queueEta = useCloudQueueEtaTime(showQueue ? queueEntry.estimatedStartAt : undefined);
  const takeover = status.outcomeKey === 'waiting-user-action';
  // 定时运行的终态标签（完成 / 需处理 / 未完成 / 未运行）挂在标题下方的状态行，不进行尾：
  const cronRunStatusLabel = !isRenaming && !isRunning
    ? getSidebarCronRunStatusLabel({ status, cronExecution, language })
    : undefined;
  const visible = isSelected && attention?.visibleSessionId === session.id;
  const acknowledged = (status.kind === 'approval' && visible)
    || (status.kind === 'error' && attention?.viewedFailure(session));
  const attentionDotClass = takeover ? 'bg-mark-warning' : cronRunStatusLabel || acknowledged ? null : getAttentionDotClassName(status.kind);
  const waitingDetail = status.kind === 'approval' ? getWaitingDetailForSession?.(session.id) : undefined;
  const waitingAppName = waitingDetail?.kind === 'permission' ? waitingDetail.appName : undefined;
  const waitingText = takeover ? status.label : waitingDetail?.kind === 'permission'
    ? waitingAppName
      ? s.waitingPermissionApp.replace('{app}', () => waitingAppName)
      : s.waitingPermission
    : waitingDetail?.kind === 'question' ? s.waitingQuestion
    : waitingDetail?.kind === 'background' ? s.waitingBackground
    : s.waitingInput;
  const shortReason = !takeover && waitingDetail && waitingDetail.kind !== 'other'
    ? s.waitingShort[waitingDetail.kind] : undefined;
  const localizedStatusLabel = status.kind === 'error' ? t.common.error : status.label;
  const importSourceLabel = session.origin?.kind === 'import'
    ? session.engine?.kind === 'claude_code'
      ? s.importedFromClaudeCode
      : session.engine?.kind === 'codex_cli'
        ? s.importedFromCodex
        : undefined
    : undefined;
  const latestActivityAt = Math.max(
    session.updatedAt || 0,
    sessionRuntime?.lastActivityAt || 0,
    backgroundSession?.backgroundedAt || 0,
  );
  const messageSearchHitGroup = searchQuery.trim() ? messageSearchHitsBySessionId[session.id] : undefined;
  const displayTitle = getLocalizedSessionTitle(session.title, language);
  // 这条会话用过实时语音（host 在建连时写进会话 metadata）。是身份不是状态，
  // 所以走行尾的身份轴（右槽），不进讲「此刻怎么了」的状态槽——详见下方渲染处。
  const hadLiveVoice = session.metadata?.hadLiveVoice === true;
  const titleToneClass = isSelected ? 'text-zinc-100' : isUnread ? 'text-zinc-200' : 'text-zinc-400';
  const forkParentSessionId = getForkParentSessionId(session);
  const cronRunAggregate = cronTaskId ? cronRunAggregatesByTaskId?.[cronTaskId] : undefined;
  const latestRunTime = formatLocalDateTime(latestActivityAt, language);
  if (overlapTarget === 'activity') {
    const waiting = status.kind === 'approval';
    const label = s.earlierRun
      .replace('{time}', formatLocalDateTime(session.createdAt, language))
      .replace('{status}', () => waiting ? shortReason ?? waitingText : t.sidebarFilters.running)
      .replace('{title}', () => displayTitle);
    return (
      <IconButton
        variant="ghost"
        size="sm"
        className={isSelected && !multiSelectMode ? 'shrink-0 bg-zinc-700/60' : 'shrink-0'}
        aria-current={isSelected && !multiSelectMode ? 'true' : undefined}
        data-session-id={session.id}
        data-testid={`sidebar-session-${session.id}`}
        aria-label={label}
        title={label}
        onClick={() => handleSelectSession(session.id)}
        icon={waiting
          ? <CircleAlert className="text-badge-warning" />
          : <Loader2 data-testid="session-active-dot" className="animate-spin text-badge-success" />}
      />
    );
  }
  const cronRunsToggleLabel = cronRunsExpanded
    ? projectCopy.cronRunsCollapseWithLatestTime.replace('{time}', latestRunTime)
    : projectCopy.cronRunsExpandWithLatestTime.replace('{time}', latestRunTime);
  // 档位前缀（[Schedule] 等）不进截断段：前缀固定宽，名字才是截断的尾巴，
  // 行宽吃紧时先省略名字尾部，不让「[Schedule] …」把任务名整个吞掉。
  const cronTitleParts = splitCronSessionTitleParts(getDisplaySessionTitle(session.title, language));
  // 该任务的 xN 开关：有状态行时跟着终态标签落到状态行，没有时仍在标题行的行尾。
  const isLatestCronRun = Boolean(
    !isRenaming && cronRunAggregate && cronRunAggregate.runCount > 1 && cronRunAggregate.latestSessionId === session.id,
  );
  const renderCronRunToggle = () => {
    if (!isLatestCronRun || !cronRunAggregate) return null;
    return onToggleCronRuns && cronTaskId ? (
      <GhostButton
        type="button"
        size="sm"
        data-testid="sidebar-cron-run-toggle"
        data-task-id={cronTaskId}
        aria-expanded={cronRunsExpanded}
        aria-label={cronRunsToggleLabel}
        title={cronRunsToggleLabel}
        onClick={(event) => {
          event.stopPropagation();
          onToggleCronRuns(cronTaskId);
        }}
        leftIcon={<ChevronRight className={`h-3 w-3 transition-transform ${cronRunsExpanded ? 'rotate-90' : ''}`} />}
        /* 尺寸覆盖必须带 v4 尾缀 !：GhostButton 的 size 样式同场写 px-3/gap-1.5，
           平写 px-1 会被样式表顺序压掉（实测 57px 开关就是这样来的），标题被挤成「[Schedule] …」。 */
        className="h-auto shrink-0 px-0.5! py-0! gap-0.5! text-[11px]! tabular-nums text-zinc-500"
      >
        <span data-testid="sidebar-cron-run-count">x{cronRunAggregate.runCount}</span>
      </GhostButton>
    ) : (
      <span
        className="shrink-0 text-[11px] tabular-nums text-zinc-500"
        data-testid="sidebar-cron-run-count"
      >
        x{cronRunAggregate.runCount}
      </span>
    );
  };
  const cronRunStatusLine = cronRunStatusLabel ? (
    <div data-testid="sidebar-cron-run-status-line" className="mt-0.5 flex items-center gap-1.5">
      <span
        data-testid={cronRunStatusLabel.testId}
        className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] ${cronRunStatusLabel.className}`}
      >
        {cronRunStatusLabel.label}
      </span>
      {renderCronRunToggle()}
    </div>
  ) : null;

  return (
    <div
      key={session.id}
      onClick={() => handleSelectSession(session.id)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          void handleSelectSession(session.id);
        }
      }}
      onContextMenu={(e) => handleContextMenu(e, session)}
      role="button"
      tabIndex={0}
      aria-current={isSelected && !multiSelectMode ? 'true' : undefined}
      aria-label={s.openSession.replace('{title}', displayTitle)}
      data-session-id={session.id}
      data-testid={`sidebar-session-${session.id}`}
      title={formatDateTime(latestActivityAt, language)}
      className={`group relative min-w-0 flex-1 pl-0 pr-1.5 py-1.5 rounded-lg cursor-pointer transition-colors duration-150 ${isSelected && !multiSelectMode ? 'bg-zinc-700/60' : isChecked ? 'bg-blue-500/10 border border-badge-info/20' : 'hover:bg-zinc-800'}`}
    >
      <div className="flex items-center gap-2">
        {/* 多选 Checkbox */}
        {multiSelectMode && (
          isChecked ? <CheckSquare className="w-4 h-4 text-badge-info shrink-0" /> : <Square className="w-4 h-4 text-zinc-500 shrink-0" />
        )}

        {/* 前导槽：重叠运行时由行首活动按钮占位，其余宽度恒定 16px，有没有置顶标记标题左缘都不动
            （此前置顶 12px / 未读 6px / 无标记 0px 三档，标题左缘跟着漂移）。
            未读点已挪到行尾状态列。 */}
        {!multiSelectMode && (overlapTarget !== 'latest' || isPinned) && (
          <span className="w-4 shrink-0 flex items-center justify-center">
            {isPinned && <Pin className="w-3 h-3 text-badge-warning -rotate-45" />}
          </span>
        )}

        {/* 标题：重命名模式 vs 普通 */}
        {isRenaming ? (
          <input
            data-neo-owns-escape
            ref={renameInputRef}
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={handleRenameSubmit}
            onKeyDown={handleRenameKeyDown}
            onClick={(e) => e.stopPropagation()}
            className="flex-1 text-sm bg-zinc-600/80 text-zinc-200 px-1.5 py-0.5 rounded border border-zinc-600 focus:border-badge-info focus:outline-hidden"
          />
        ) : cronTitleParts ? (
          <div className="min-w-0 flex-1">
            <span
              onDoubleClick={(e) => handleDoubleClick(e, session)}
              className="flex min-w-0 items-baseline gap-1"
            >
              <span data-testid="sidebar-cron-task-prefix" className="shrink-0 text-[11px] text-zinc-500">{cronTitleParts.prefix}</span>
              <span
                data-testid="sidebar-cron-task-name"
                className={`min-w-0 flex-1 truncate text-sm ${titleToneClass}`}
              >
                {cronTitleParts.name}
              </span>
            </span>
            {cronRunStatusLine}
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <span
              onDoubleClick={(e) => handleDoubleClick(e, session)}
              className={`block min-w-0 flex-1 truncate text-sm ${titleToneClass}`}
            >
              {displayTitle}
            </span>
            {status.kind === 'approval' && (
              /* 审批副标题：应用名必须留在视野内，放不下就折行（最多 2 行截断），
                  不用单行 truncate——英文长文案会把应用名整段吃掉（2026-10-16 返修）。 */
              <div
                className={`line-clamp-2 break-words text-[11px] ${takeover ? 'text-badge-warning' : 'text-badge-accent'}`}
                title={waitingText}
                data-testid="sidebar-session-waiting-text"
              >
                {waitingText}
              </div>
            )}
            {showQueue && (
              <div className="truncate text-[11px] text-text-secondary" data-testid="sidebar-session-cloud-queue">
                {(queueEta ? s.cloudQueueWithEta.replace('{time}', queueEta) : s.cloudQueue)
                  .replace('{n}', String(queueEntry.position))}
              </div>
            )}
            {!showQueue && status.kind !== 'approval' && importSourceLabel && (
              <div className="truncate text-[11px] text-zinc-500" data-testid="sidebar-session-import-source">
                {importSourceLabel}
              </div>
            )}
            {cronRunStatusLine}
          </div>
        )}
        {!cronRunStatusLine && renderCronRunToggle()}

        {/* 行尾状态轴：**一个**固定 16px 槽，内容按优先级互斥 ——
            临时状态 > 分叉标记 > 用过实时语音。
            · 状态压身份（2026-07-28 产品负责人拍板，推翻「两槽并存、身份占最右轴」）：
              分叉/语音这类身份标记绝大多数会话都没有，让身份单独占最右轴 ⇒ 那一格常年空着，
              肉眼看到的最右元素变成状态点，落在 190.8 而不是全栏右轨 214.8，
              与分组角标 / 账号箭头错开 24（= 16 槽 + 8 gap，实测截图）。
            · 身份内部分叉压语音（#756 定的次序，保留）：两者都在说这会话**是什么**，
              但分叉标记可点击、能跳回父会话，信息量更大。
            代价说清楚：分叉/语音会话正在运行或需关注时，这一刻只显示状态，身份标记等状态清了再回来。
            分叉标记点击跳回父会话；hover 动作簇上来时本槽让位。 */}
        {!isRenaming && (
          <span className="flex h-5 w-4 shrink-0 items-center justify-center">
            <span className={multiSelectMode ? 'flex' : 'flex group-hover:hidden group-focus-visible:hidden group-has-[[data-archive]:focus-visible]:hidden'}>
              {surfaceExecutionSession ? (
                <SurfaceExecutionRunStatus session={surfaceExecutionSession} />
              ) : isRunning ? (
                <Loader2 data-testid="session-active-dot" className="w-3 h-3 text-badge-success/80 animate-spin" aria-label={localizedStatusLabel} />
              ) : attentionDotClass ? (
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${attentionDotClass}`} title={shortReason} aria-label={localizedStatusLabel} />
              ) : isUnread && !(visible && acknowledged) && !multiSelectMode ? (
                <span className="w-1.5 h-1.5 rounded-full bg-mark-accent shrink-0" aria-label={s.unread} />
              ) : forkParentSessionId && !multiSelectMode ? (
                <button /* ds-allow:button: 侧栏最右状态轴上的分叉身份小图标，Button primitive 动作按钮形状不适配列表行 */
                  type="button"
                  data-testid="fork-lineage-marker"
                  aria-label={s.forkedFrom.replace('{sessionId}', forkParentSessionId)}
                  title={s.openForkParent.replace('{sessionId}', forkParentSessionId)}
                  onClick={(event) => {
                    event.stopPropagation();
                    void handleSelectSession(forkParentSessionId);
                  }}
                  className="shrink-0 rounded p-0.5 text-badge-accent transition-colors hover:bg-violet-500/15 hover:text-badge-accent focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-violet-400"
                >
                  <GitFork className="h-3.5 w-3.5" />
                </button>
              ) : hadLiveVoice ? (
                <AudioLines
                  className="h-3.5 w-3.5 shrink-0 text-zinc-500"
                  aria-label={s.liveVoiceSession}
                  data-testid="session-live-voice-badge"
                />
              ) : null}
            </span>
            {!multiSelectMode && (
              <IconButton
                data-archive=""
                className={`hidden! shrink-0 group-hover:inline-flex! group-focus-visible:inline-flex! focus-visible:inline-flex! ${isSelected ? "hover:bg-transparent!" : "group-hover:bg-zinc-800!"}`}
                icon={session.isArchived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                aria-label={`${session.isArchived ? s.unarchiveSession : s.archiveSession} ${displayTitle}`}
                onClick={(e) => handleArchiveSession(session.id, !!session.isArchived, e)}
                variant="ghost"
                size="sm"
                title={session.isArchived ? s.unarchive : s.archive}
              />
            )}
          </span>
        )}
      </div>

      {/* 搜索命中列表（仅搜索态展开） */}
      {!isRenaming && messageSearchHitGroup && (
        <SidebarMessageHitList
          sessionId={session.id}
          hits={messageSearchHitGroup.hits}
          onSelectHit={handleSelectMessageSearchHit}
        />
      )}
    </div>
  );
};
