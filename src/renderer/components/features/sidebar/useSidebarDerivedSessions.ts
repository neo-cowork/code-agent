import { useCallback, useEffect, useMemo, useReducer, useState, type Dispatch, type SetStateAction } from 'react';
import { IPC_CHANNELS } from '@shared/ipc';
import type { AgentTrajectorySessionQualitySummary } from '@shared/contract/agentTrajectory';
import type { AdminReviewQueueItem } from '@shared/contract/productClosure';
import type { ProjectDetail } from '@shared/contract/project';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import type { CrossSessionSearchProjectScope, CrossSessionSearchResults, SessionReviewItemsRequest } from '@shared/ipc/types';
import { useProjectNameStore } from '../../../stores/projectNameStore';
import { isBlankNewSession, useSessionStore, type SessionWithMeta } from '../../../stores/sessionStore';
import { useSessionUIStore, type TrajectoryReviewFilter } from '../../../stores/sessionUIStore';
import { useAppStore } from '../../../stores/appStore';
import { useBackgroundTaskStore } from '../../../stores/backgroundTaskStore';
import { useCronStore } from '../../../stores/cronStore';
import { useWorkflowStore } from '../../../stores/workflowStore';
import { useTaskStore } from '../../../stores/taskStore';
import ipcService from '../../../services/ipcService';
import { createLogger } from '../../../utils/logger';
import { groupByWorkspace } from '../../../utils/workspaceGrouping';
import { DEFAULT_MODEL, DEFAULT_PROVIDER, DESIGN_WORKSPACE } from '@shared/constants';
import { primarySourceFolderMissing, type SidebarProjectMeta } from '../../../utils/sidebarProjectSummary';
import {
  buildSessionSearchText,
  getSessionStatusPresentation,
  matchesSessionStatusFilter,
} from '../../../utils/sessionPresentation';
import { findCronExecutionForSidebarSession } from './sidebarCronRunFolding';
import { useSidebarCronRunOutcomes } from './useSidebarCronRunOutcomes';
import { getSessionWaitingDetail } from '../../../utils/sessionNeedsInput';
import { sortSidebarSessionsForRecovery } from '../../../utils/sidebarSessionOrdering';
import { hasSessionDeliverySignals } from '../../../utils/sessionRecoveryHints';
import { useI18n } from '../../../hooks/useI18n';
import {
  buildSidebarMessageSearchHitGroups,
  getCurrentProjectSearchSessionIds,
  resolveSidebarSearchScope,
  type SidebarMessageSearchHitGroup,
  type SidebarSearchScope,
} from '../../../utils/sidebarMessageSearch';
import { buildSessionReplayEvidenceMap } from '../../../utils/sessionReplayEvidence';
import { getProjectArtifacts, getProjectDetail } from '../../../services/projectClient';
import { subscribeProjectSourcesSaved } from '../../../services/projectSourceEvents';
import {
  hideArchivedCollaborationSpaces,
  mergeEmptyCollaborationSpaces,
  overlaySpaceCatalogMeta,
} from '../../../utils/emptyCollaborationSpaces';
import { useEmptyCollaborationSpaces } from './useEmptyCollaborationSpaces';
import {
  composerDraftStorageKey,
  readComposerDraft,
  subscribeComposerDraftChanges,
} from '../chat/ChatInput/composerDraftStore';

const logger = createLogger('Sidebar');

const SIDEBAR_MESSAGE_SEARCH_DEBOUNCE_MS = 250;
const TRAJECTORY_QUALITY_SIDEBAR_LIMIT = 250;

export function matchesTrajectoryReviewFilter(
  summary: AgentTrajectorySessionQualitySummary | undefined,
  filter: TrajectoryReviewFilter,
): boolean {
  if (filter === 'all') return true;
  if (!summary) return false;
  const reviewed = summary.collection.source === 'manual_review';
  return filter === 'reviewed' ? reviewed : !reviewed;
}

/** 用主机返回的元数据合成一个最小会话行（会话不在侧栏已加载的那一页里）。 */
function synthesizeSearchSession(
  sessionId: string,
  title: string,
  updatedAt: number,
  messageCount: number,
): SessionWithMeta {
  return {
    id: sessionId,
    title,
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    createdAt: updatedAt,
    updatedAt,
    messageCount,
    turnCount: 0,
  };
}

export interface UseSidebarDerivedSessionsParams {
  canOpenSessionReplay: boolean;
}

export interface SidebarDerivedSessions {
  backgroundSessionMap: Map<string, BackgroundSessionInfo>;
  replayEvidenceBySessionId: ReturnType<typeof buildSessionReplayEvidenceMap>;
  hasNeedsInputForSession: (sessionId: string) => boolean;
  getWaitingDetailForSession: (sessionId: string) => ReturnType<typeof getSessionWaitingDetail>;
  hasPendingApprovalForSession: (sessionId: string) => boolean;
  currentProjectSearchSessionIds: Set<string>;
  effectiveSearchScope: SidebarSearchScope;
  searchScope: SidebarSearchScope;
  setSearchScope: (scope: SidebarSearchScope) => void;
  allowedSearchSessionIds: Set<string>;
  messageSearchHitsBySessionId: Record<string, SidebarMessageSearchHitGroup>;
  messageSearchLoading: boolean;
  /** 最近一次搜索请求失败（与「没搜到」区分）；下一次查询开始时清除 */
  messageSearchFailed: boolean;
  searchResultSessions: SessionWithMeta[];
  reviewItemsBySessionId: Record<string, AdminReviewQueueItem[]>;
  trajectoryQualityBySessionId: Record<string, AgentTrajectorySessionQualitySummary>;
  mergeTrajectoryQualitySummary: (sessionId: string, summary: AgentTrajectorySessionQualitySummary) => void;
  hasAnySessions: boolean;
  filteredSessions: SessionWithMeta[];
  workspaceGroupedSessions: ReturnType<typeof groupByWorkspace>;
  visibleProjectIds: string[];
  visibleSessionIds: string[];
  projectMetaById: Record<string, SidebarProjectMeta>;
  setProjectMetaById: Dispatch<SetStateAction<Record<string, SidebarProjectMeta>>>;
}

function projectSourceMeta(detail: ProjectDetail): Pick<SidebarProjectMeta, 'name' | 'primaryPath' | 'folderMissing'> {
  return {
    name: detail.project.name,
    primaryPath: detail.sources.find((source) => source.role === 'primary')?.path
      || detail.project.workspacePath || undefined,
    folderMissing: primarySourceFolderMissing(detail.sources),
  };
}

/**
 * Sidebar 派生会话数据 hook：把会话分组、搜索范围、消息内容搜索、项目摘要、待审 issue
 * 等纯派生逻辑（8 个 memo + 3 个数据加载 effect + 其内部 state）从 `Sidebar` 巨型组件抽出。
 * 行为与原组件内联实现完全一致——hook 顶层无条件调用保证 hook 顺序，memo/effect 依赖原样保留。
 */
export function useSidebarDerivedSessions(params: UseSidebarDerivedSessionsParams): SidebarDerivedSessions {
  const { canOpenSessionReplay } = params;
  const { t, language } = useI18n();

  const sessions = useSessionStore((state) => state.sessions);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const sessionRuntimes = useSessionStore((state) => state.sessionRuntimes);
  const backgroundSessions = useSessionStore((state) => state.backgroundSessions);
  const pendingUserQuestionsBySessionId = useSessionStore((state) => state.pendingUserQuestionsBySessionId);
  const durableBackgroundTasks = useBackgroundTaskStore((state) => state.tasks);
  const workflowRuns = useWorkflowStore((state) => state.runs);
  const sessionStates = useTaskStore((state) => state.sessionStates);
  const searchQuery = useSessionUIStore((state) => state.searchQuery);
  const sessionStatusFilter = useSessionUIStore((state) => state.sessionStatusFilter);
  const trajectoryTierFilter = useSessionUIStore((state) => state.trajectoryTierFilter);
  const trajectoryFailureFilter = useSessionUIStore((state) => state.trajectoryFailureFilter);
  const trajectoryReviewFilter = useSessionUIStore((state) => state.trajectoryReviewFilter);
  const pendingPermissionRequest = useAppStore((state) => state.pendingPermissionRequest);
  const pendingPermissionSessionId = useAppStore((state) => state.pendingPermissionSessionId);
  const queuedPermissionRequests = useAppStore((state) => state.queuedPermissionRequests);
  const cronExecutionsBySessionId = useCronStore((state) => state.executionsBySessionId);
  const latestCronExecutions = useCronStore((state) => state.latestExecutions);
  const recentCronExecutions = useCronStore((state) => state.recentExecutions);
  const cronExecutionsByJobId = useCronStore((state) => state.executionsByJobId);

  const cronExecutionLookup = useMemo(
    () => ({
      executionsBySessionId: cronExecutionsBySessionId,
      latestExecutions: latestCronExecutions,
      recentExecutions: recentCronExecutions,
      executionsByJobId: cronExecutionsByJobId,
    }),
    [cronExecutionsByJobId, cronExecutionsBySessionId, latestCronExecutions, recentCronExecutions],
  );

  const backgroundSessionMap = useMemo(
    () => new Map(backgroundSessions.map((session) => [session.sessionId, session])),
    [backgroundSessions],
  );

  const replayEvidenceBySessionId = useMemo(
    () => buildSessionReplayEvidenceMap(workflowRuns, durableBackgroundTasks, t, language),
    [durableBackgroundTasks, language, t, workflowRuns],
  );

  const durableWaitingApprovalSessionIds = useMemo(
    () => new Set(sessions.filter((session) => session.durableWaitingInput === true).map((session) => session.id)),
    [sessions],
  );

  const getWaitingDetailForSession = useCallback(
    (sessionId: string) =>
      getSessionWaitingDetail(sessionId, {
        permissionState: {
          pendingPermissionRequest,
          pendingPermissionSessionId,
          queuedPermissionRequests,
        },
        backgroundTasks: durableBackgroundTasks,
        pendingUserQuestionsBySessionId,
        durableWaitingApprovalSessionIds,
      }),
    [
      durableWaitingApprovalSessionIds,
      durableBackgroundTasks,
      pendingPermissionRequest,
      pendingPermissionSessionId,
      pendingUserQuestionsBySessionId,
      queuedPermissionRequests,
    ],
  );
  const hasNeedsInputForSession = useCallback(
    (sessionId: string) => getWaitingDetailForSession(sessionId) !== undefined,
    [getWaitingDetailForSession],
  );
  const hasPendingApprovalForSession = hasNeedsInputForSession;

  const currentProjectSearchSessionIds = useMemo(
    () => getCurrentProjectSearchSessionIds(sessions, currentSessionId),
    [currentSessionId, sessions],
  );

  // 默认全局：搜索从常驻输入框改成放大镜弹窗后，它是一个「全局搜索入口」——
  // 默认只搜当前项目会让人以为搜不到（正文命中的会话若在别的项目下就不出现）。
  // 想收窄仍可在弹窗里点「本项目」。
  const [searchScope, setSearchScope] = useState<SidebarSearchScope>('all');
  const effectiveSearchScope = resolveSidebarSearchScope(searchScope, currentProjectSearchSessionIds);
  const [messageSearchHitsBySessionId, setMessageSearchHitsBySessionId] = useState<
    Record<string, SidebarMessageSearchHitGroup>
  >({});
  const [messageSearchLoading, setMessageSearchLoading] = useState(false);
  const [reviewItemsBySessionId, setReviewItemsBySessionId] = useState<Record<string, AdminReviewQueueItem[]>>({});
  const [trajectoryQualityBySessionId, setTrajectoryQualityBySessionId] = useState<
    Record<string, AgentTrajectorySessionQualitySummary>
  >({});
  // 注意：Sidebar 测试按 useState 调用序号强制注入 reviewItems（sidebar.reviewActions.test），新增 state 一律放其后。
  // 空空间目录的两枚 useState 也在这之后，避免把 reviewItems 的序号从 17 往后挤。
  const {
    spaces: collaborationSpaces,
    archivedSpaces: archivedCollaborationSpaces,
    revision: collaborationSpaceRevision,
  } = useEmptyCollaborationSpaces();
  const [messageSearchFailed, setMessageSearchFailed] = useState(false);
  // 全库搜索命中、但不在侧栏已加载列表里的会话（主机返回的元数据合成，已排除归档）
  const [remoteSearchSessions, setRemoteSearchSessions] = useState<SessionWithMeta[]>([]);
  const [draftRevision, refreshDrafts] = useReducer((revision: number) => revision + 1, 0);

  useEffect(() => subscribeComposerDraftChanges(refreshDrafts), []);

  const { sidebarSessions, remoteSidebarSessions, hiddenSessionCountsByProjectId } = useMemo(() => {
    const shouldShow = (session: SessionWithMeta) => {
      const taskState = sessionStates[session.id];
      return !isBlankNewSession(session, language)
        || sessionRuntimes.has(session.id)
        || (taskState !== undefined && taskState.status !== 'idle')
        || readComposerDraft(composerDraftStorageKey(session.id, false)) !== null;
    };
    const hiddenSessionCountsByProjectId = new Map<string, number>();
    const sidebarSessions = sessions.filter((session) => {
      if (shouldShow(session)) return true;
      const projectId = session.projectId?.trim();
      if (projectId) {
        const count = hiddenSessionCountsByProjectId.get(projectId) ?? 0;
        hiddenSessionCountsByProjectId.set(projectId, count + 1);
      }
      return false;
    });
    // A host hit for a loaded row must use the local row's visibility and status.
    const loadedIds = new Set(sessions.map((session) => session.id));
    return {
      sidebarSessions,
      hiddenSessionCountsByProjectId,
      remoteSidebarSessions: remoteSearchSessions.filter((session) => !loadedIds.has(session.id) && shouldShow(session)),
    };
  }, [draftRevision, language, remoteSearchSessions, sessionRuntimes, sessions, sessionStates]);
  // 定时运行每行的终态认它自己那次执行：列表一加载就按会话补齐执行记录（冷启动缓存里没有旧运行）。
  useSidebarCronRunOutcomes(sessions, remoteSearchSessions);

  const searchableSessions = useMemo(
    () => sidebarSessions.filter((session) => session.status !== 'archived'),
    [sidebarSessions],
  );
  const allowedSearchSessionIds = useMemo(
    () =>
      effectiveSearchScope === 'current-project'
        ? new Set(
            searchableSessions
              .filter((session) => currentProjectSearchSessionIds.has(session.id))
              .map((session) => session.id),
          )
        : new Set(searchableSessions.map((session) => session.id)),
    [currentProjectSearchSessionIds, effectiveSearchScope, searchableSessions],
  );

  const mergeTrajectoryQualitySummary = useCallback(
    (sessionId: string, summary: AgentTrajectorySessionQualitySummary) => {
      setTrajectoryQualityBySessionId((current) => ({
        ...current,
        [sessionId]: summary,
      }));
    },
    [],
  );

  // 「本项目」范围发项目描述符，由主机在 SQL 层按整库过滤；不再用侧栏已加载（最新 50 条）的会话 id 限定。
  const currentSession = sessions.find((session) => session.id === currentSessionId);
  const scopeProjectId = currentSession?.projectId?.trim() || '';
  const scopeWorkingDirectory = currentSession?.workingDirectory?.trim() || '';
  const projectScopeKey =
    effectiveSearchScope === 'current-project'
      ? JSON.stringify(scopeProjectId ? { projectId: scopeProjectId } : { workingDirectory: scopeWorkingDirectory })
      : null;

  // 切范围时先丢掉上一个范围的远端行，避免新结果回来前短暂混入另一个项目的会话
  useEffect(() => {
    setRemoteSearchSessions([]);
  }, [projectScopeKey]);

  useEffect(() => {
    const query = searchQuery.trim();
    setMessageSearchFailed(false);
    if (!query) {
      setMessageSearchHitsBySessionId({});
      setRemoteSearchSessions([]);
      setMessageSearchLoading(false);
      return undefined;
    }

    const projectScope = projectScopeKey === null ? null : (JSON.parse(projectScopeKey) as CrossSessionSearchProjectScope);
    let cancelled = false;
    const timer = setTimeout(() => {
      setMessageSearchLoading(true);
      void ipcService
        .invoke(IPC_CHANNELS.SESSION_SEARCH, {
          query,
          options: projectScope ? { limit: 80, projectScope } : { limit: 80 },
        })
        .then((results) => {
          if (cancelled) return;
          const typedResults = results as CrossSessionSearchResults | null | undefined;
          // 传输层（网页版 httpTransport）把失败吞成 undefined 而不是 reject；
          // 宿主的成功响应一定带 results 数组（没搜到是空数组）——缺了就是失败，不是「没结果」。
          if (!typedResults || !Array.isArray(typedResults.results)) {
            throw new Error('SESSION_SEARCH returned no result payload');
          }
          const messageHits = typedResults.results.filter((item) => item.sessionArchived !== true);
          setMessageSearchHitsBySessionId(buildSidebarMessageSearchHitGroups(messageHits, undefined, 3, language));
          const remote = new Map<string, SessionWithMeta>();
          for (const item of messageHits) {
            if (item.sessionTitle === undefined || remote.has(item.sessionId)) continue;
            remote.set(
              item.sessionId,
              synthesizeSearchSession(item.sessionId, item.sessionTitle, item.sessionUpdatedAt ?? item.timestamp, 1),
            );
          }
          for (const match of typedResults.titleMatches ?? []) {
            if (!match.archived && !remote.has(match.sessionId)) {
              // Older hosts omit the count; preserve their title-only hits when content is unknown.
              remote.set(match.sessionId, synthesizeSearchSession(match.sessionId, match.title, match.updatedAt, match.messageCount ?? 1));
            }
          }
          setRemoteSearchSessions(Array.from(remote.values()));
        })
        .catch((error) => {
          if (cancelled) return;
          logger.warn('Sidebar message search failed', {
            step: 'SESSION_SEARCH',
            errorMessage: error instanceof Error ? error.message : String(error),
          });
          setMessageSearchHitsBySessionId({});
          setRemoteSearchSessions([]);
          setMessageSearchFailed(true);
        })
        .finally(() => {
          if (!cancelled) {
            setMessageSearchLoading(false);
          }
        });
    }, SIDEBAR_MESSAGE_SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [language, projectScopeKey, searchQuery]);

  const hasActiveTrajectoryFilter =
    trajectoryTierFilter !== 'all' || trajectoryFailureFilter !== 'all' || trajectoryReviewFilter !== 'all';

  // Apply local metadata search, message-content hits, and session-native status filter.
  const baseFilteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sidebarSessions.filter((session) => {
      const status = getSessionStatusPresentation({
        backgroundSession: backgroundSessionMap.get(session.id),
        runtime: sessionRuntimes.get(session.id),
        taskState: sessionStates[session.id],
        messageCount: session.messageCount,
        turnCount: session.turnCount,
        sessionStatus: session.status,
        sessionType: session.type,
        originKind: session.origin?.kind,
        cronExecution: findCronExecutionForSidebarSession(session, cronExecutionLookup),
        language,
        hasNeedsInput: hasNeedsInputForSession(session.id),
      });
      const hasPendingReview = (reviewItemsBySessionId[session.id] ?? []).some(
        (item) => item.reviewStatus === 'pending',
      ) || (sessionStatusFilter === 'review' && hasActiveTrajectoryFilter);
      if (
        !matchesSessionStatusFilter(sessionStatusFilter, status.kind, {
          hasDeliverySignals: hasSessionDeliverySignals(session, {
            hasReplay: replayEvidenceBySessionId.has(session.id),
          }),
          hasPendingReview,
        })
      ) {
        return false;
      }

      if (!q) {
        return true;
      }

      if (!allowedSearchSessionIds.has(session.id)) {
        return false;
      }

      if (messageSearchHitsBySessionId[session.id]) {
        return true;
      }

      return buildSessionSearchText({
        language,
        session,
        snapshot: session.workbenchSnapshot,
        status,
      }).includes(q);
    });
  }, [
    backgroundSessionMap,
    cronExecutionLookup,
    hasNeedsInputForSession,
    allowedSearchSessionIds,
    language,
    hasActiveTrajectoryFilter,
    messageSearchHitsBySessionId,
    replayEvidenceBySessionId,
    reviewItemsBySessionId,
    searchQuery,
    sessionRuntimes,
    sessionStatusFilter,
    sidebarSessions,
    sessionStates,
  ]);

  const filteredSessions = useMemo(() => {
    if (!hasActiveTrajectoryFilter) {
      return baseFilteredSessions;
    }
    return baseFilteredSessions.filter((session) => {
      const summary = trajectoryQualityBySessionId[session.id];
      const quality = summary?.quality;
      if (!quality) return false;
      if (trajectoryTierFilter !== 'all' && quality.tier !== trajectoryTierFilter) {
        return false;
      }
      if (trajectoryFailureFilter !== 'all' && !quality.failures.includes(trajectoryFailureFilter)) {
        return false;
      }
      if (!matchesTrajectoryReviewFilter(summary, trajectoryReviewFilter)) {
        return false;
      }
      return true;
    });
  }, [
    baseFilteredSessions,
    hasActiveTrajectoryFilter,
    trajectoryFailureFilter,
    trajectoryQualityBySessionId,
    trajectoryReviewFilter,
    trajectoryTierFilter,
  ]);

  const searchResultSessions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const remoteRows = query ? remoteSidebarSessions : [];
    return [...searchableSessions
      .filter((session) => allowedSearchSessionIds.has(session.id))
      .filter((session) => {
        if (!query || messageSearchHitsBySessionId[session.id]) {
          return true;
        }
        const status = getSessionStatusPresentation({
          backgroundSession: backgroundSessionMap.get(session.id),
          runtime: sessionRuntimes.get(session.id),
          taskState: sessionStates[session.id],
          messageCount: session.messageCount,
          turnCount: session.turnCount,
          sessionStatus: session.status,
          sessionType: session.type,
          originKind: session.origin?.kind,
          cronExecution: findCronExecutionForSidebarSession(session, cronExecutionLookup),
          language,
          hasNeedsInput: hasNeedsInputForSession(session.id),
        });
        return buildSessionSearchText({
          language,
          session,
          snapshot: session.workbenchSnapshot,
          status,
        }).includes(query);
      }), ...remoteRows]
      .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
  }, [
    allowedSearchSessionIds,
    cronExecutionLookup,
    language,
    remoteSidebarSessions,
    backgroundSessionMap,
    hasNeedsInputForSession,
    messageSearchHitsBySessionId,
    searchQuery,
    sessionRuntimes,
    searchableSessions,
    sessionStates,
  ]);

  const trajectoryQualityCandidateSessionIds = useMemo(
    () => baseFilteredSessions.slice(0, TRAJECTORY_QUALITY_SIDEBAR_LIMIT).map((session) => session.id),
    [baseFilteredSessions],
  );
  const trajectoryQualityCandidateKey = trajectoryQualityCandidateSessionIds.join('\n');

  // 这条 effect 只在「候选会话集合真的变了」时才该重跑，判等靠上面那个 key 字符串。
  // 依赖里绝不能带 trajectoryQualityCandidateSessionIds ——它是 baseFilteredSessions 派生的
  // 新数组，而 baseFilteredSessions 依赖 sessionStates/sessionRuntimes，流式期间每来一个
  // 事件就换一个引用。带上它 = key 的去重被彻底废掉：实测流式中 8 秒发了 50 次请求
  // （约 160ms 一次），把浏览器对同一 origin 的连接池（HTTP/1.1 上限 6，SSE 已占 1）打满，
  // 之后任何普通请求排在队尾永远轮不上 —— 用户在运行中发消息时 ensureModelConfigured 的
  // settings/get 就是这么挂死的，输入框已清空、消息三处无痕（2026-08-01 真机取证）。
  // 集合内容进 key，effect 内从 key 现拆 ids，引用变化不再参与判等。
  // ⚠️ 别给这里加 eslint-disable react-hooks/exhaustive-deps：本仓库没启用 react-hooks
  // 插件，豁免一条不存在的规则会让注释本身变成 error（"rule was not found"），顶穿 eslint 棘轮。
  useEffect(() => {
    const sessionIds = trajectoryQualityCandidateKey ? trajectoryQualityCandidateKey.split('\n') : [];
    if (!canOpenSessionReplay || sessionIds.length === 0) {
      setTrajectoryQualityBySessionId({});
      return undefined;
    }

    let cancelled = false;
    void ipcService
      .invoke(IPC_CHANNELS.REPLAY_GET_TRAJECTORY_QUALITY, {
        sessionIds,
      })
      .then((itemsBySessionId) => {
        if (cancelled) return;
        setTrajectoryQualityBySessionId(itemsBySessionId ?? {});
      })
      .catch((error) => {
        if (cancelled) return;
        logger.warn('Failed to load sidebar trajectory quality', {
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        setTrajectoryQualityBySessionId({});
      });

    return () => {
      cancelled = true;
    };
  }, [canOpenSessionReplay, trajectoryQualityCandidateKey]);

  // 空间目录里的项目（已归档的也算）：用户把 Neo 任务文件夹项目升级成空间后，它没钉住的会话也留在空间组，
  // 详情（目标/产物/角色）随 visibleProjectIds 照常拉取；空间归档后会话随空间组一起隐藏
  // （hideArchivedCollaborationSpaces），不回快速对话。join 成稳定 key，目录重拉内容不变时不重新分组。
  const spaceProjectIdsKey = [...collaborationSpaces, ...archivedCollaborationSpaces]
    .map((space) => space.id?.trim())
    .filter((id): id is string => Boolean(id))
    .sort()
    .join('\n');
  const spaceProjectIds = useMemo(
    () => new Set(spaceProjectIdsKey ? spaceProjectIdsKey.split('\n') : []),
    [spaceProjectIdsKey],
  );

  // Pure workspace grouping (Codex-style): one bucket per workingDirectory,
  // sorted by latest activity; sessions without a workingDirectory go into a
  // trailing uncategorized bucket. No time sub-groups inside workspaces.
  const sessionGroupedWorkspaces = useMemo(
    // 设计草稿会话（工作目录在 .code-agent/design 下）不进聊天侧栏——设计模式有自己的历史。
    () =>
      groupByWorkspace(
        filteredSessions.filter((s) => {
          const wd = s.workingDirectory ?? '';
          // 同时匹配设计草稿基目录(.../design)与各 run 子目录(.../design/run-*)。
          const marker = DESIGN_WORKSPACE.DRAFT_PATH_MARKER; // '/.code-agent/design/'
          const base = marker.replace(/\/$/, ''); // '/.code-agent/design'
          return !(wd.includes(marker) || wd.endsWith(base));
        }),
        t.sidebarProject.uncategorizedGroupName,
        t.sidebar.projectsSectionTitle,
        spaceProjectIds,
      ).map((group) => ({
        ...group,
        sessions: sortSidebarSessionsForRecovery(
          group.sessions,
          (session) =>
            getSessionStatusPresentation({
              backgroundSession: backgroundSessionMap.get(session.id),
              runtime: sessionRuntimes.get(session.id),
              taskState: sessionStates[session.id],
              messageCount: session.messageCount,
              turnCount: session.turnCount,
              sessionStatus: session.status,
              sessionType: session.type,
              originKind: session.origin?.kind,
              cronExecution: findCronExecutionForSidebarSession(session, cronExecutionLookup),
              hasNeedsInput: hasNeedsInputForSession(session.id),
            }).kind,
          (session) =>
            Math.max(
              session.updatedAt || 0,
              sessionRuntimes.get(session.id)?.lastActivityAt || 0,
              backgroundSessionMap.get(session.id)?.backgroundedAt || 0,
            ),
        ),
      })),
    [backgroundSessionMap, cronExecutionLookup, filteredSessions, hasNeedsInputForSession, sessionRuntimes, sessionStates, spaceProjectIds, t],
  );
  const groupedWithEmptySpaces = useMemo(
    () => mergeEmptyCollaborationSpaces(
      sessionGroupedWorkspaces,
      collaborationSpaces,
      searchQuery.trim() !== '' || sessionStatusFilter !== 'all' || hasActiveTrajectoryFilter,
      hiddenSessionCountsByProjectId,
    ),
    [collaborationSpaces, hasActiveTrajectoryFilter, hiddenSessionCountsByProjectId, searchQuery, sessionGroupedWorkspaces, sessionStatusFilter],
  );
  // 归档过滤之前取 id：详情回来把空间标成 archived 后组会从展示列表消失，
  // 若这里跟着消失，effect 会清掉 meta，组又出现，来回闪。
  const visibleProjectIds = useMemo(
    () =>
      Array.from(
        new Set(
          groupedWithEmptySpaces
            .filter((group) => !group.isUncategorized)
            .map((group) => group.projectId?.trim())
            .filter((projectId): projectId is string => Boolean(projectId)),
        ),
      ).sort(),
    [groupedWithEmptySpaces],
  );
  const [projectMetaById, setProjectMetaById] = useState<Record<string, SidebarProjectMeta>>({});
  // visibleProjectIds 已 .sort()，join 成内容稳定 key：活动轮里每条 SSE 事件都会重建
  // workspaceGroupedSessions → visibleProjectIds 变成新数组引用（内容不变）。若直接以数组引用做
  // effect 依赖，会随每个 token 重拉 project detail/artifacts 打爆 socket 池（ERR_INSUFFICIENT_RESOURCES）。
  // 与下方 visibleSessionIdsKey / trajectoryQualityCandidateKey 同款处理。
  const visibleProjectIdsKey = visibleProjectIds.join('\n');
  const projectMetaForDisplay = useMemo(
    () => overlaySpaceCatalogMeta(projectMetaById, collaborationSpaces),
    [collaborationSpaces, projectMetaById],
  );
  useEffect(() => {
    useProjectNameStore.getState().remember(projectMetaForDisplay);
  }, [projectMetaForDisplay]);
  // 已归档空间的目录行只用在这里：详情没到也能认出它已归档，组连同会话一起隐藏；不进展示用的 meta。
  const workspaceGroupedSessions = useMemo(
    () => hideArchivedCollaborationSpaces(
      groupedWithEmptySpaces,
      overlaySpaceCatalogMeta(projectMetaForDisplay, archivedCollaborationSpaces),
    ),
    [archivedCollaborationSpaces, groupedWithEmptySpaces, projectMetaForDisplay],
  );
  const visibleSessionIds = useMemo(
    () => workspaceGroupedSessions.flatMap((group) => group.sessions.map((session) => session.id)),
    [workspaceGroupedSessions],
  );
  const visibleSessionIdsKey = visibleSessionIds.join('\n');

  useEffect(() => {
    if (visibleProjectIds.length === 0) {
      setProjectMetaById({});
      return undefined;
    }

    let cancelled = false;
    void Promise.all(
      visibleProjectIds.map(async (projectId): Promise<[string, SidebarProjectMeta] | null> => {
        try {
          const [detail, artifacts] = await Promise.all([getProjectDetail(projectId), getProjectArtifacts(projectId)]);
          const visibleGoals = detail.goals.filter((goal) => goal.status !== 'archived');
          const activeGoals = visibleGoals.filter((goal) => goal.status === 'active');
          const sortedGoals = [...visibleGoals].sort((left, right) => {
            const statusRank = (status: typeof left.status) => (status === 'active' ? 0 : status === 'aborted' ? 1 : 2);
            const rankDiff = statusRank(left.status) - statusRank(right.status);
            if (rankDiff !== 0) return rankDiff;
            return (right.updatedAt || 0) - (left.updatedAt || 0);
          });
          return [
            projectId,
            {
              ...projectSourceMeta(detail),
              status: detail.project.status,
              description: detail.project.description,
              spacePromotedAt: detail.project.spacePromotedAt ?? null,
              cloudProjectId: detail.project.cloudProjectId ?? null,
              goalCount: visibleGoals.length,
              activeGoalTitles: activeGoals.map((goal) => goal.goal),
              goals: sortedGoals.slice(0, 5).map((goal) => ({
                id: goal.id,
                title: goal.goal,
                verify: goal.verify,
                review: goal.review,
                status: goal.status,
                updatedAt: goal.updatedAt,
                lastRunSessionId: goal.lastRunSessionId,
              })),
              roleCount: detail.roles.length,
              roleIds: detail.roles.map((role) => role.roleId),
              artifactCount: artifacts.length,
              recentArtifactTitles: artifacts.map((artifact) => artifact.title || artifact.kind),
              recentArtifacts: artifacts.slice(0, 5).map((artifact) => ({
                id: artifact.id,
                sessionId: artifact.sessionId,
                messageId: artifact.messageId,
                title: artifact.title || artifact.kind,
                kind: artifact.kind,
                sessionTitle: artifact.sessionTitle,
                createdAt: artifact.createdAt,
                path: artifact.path,
                url: artifact.url,
                toolCallId: artifact.toolCallId,
                toolName: artifact.toolName,
                previewItemId: artifact.previewItemId,
              })),
              sessionCount: detail.sessionIds.length,
              updatedAt: detail.project.updatedAt,
            },
          ];
        } catch (error) {
          logger.warn('Failed to load sidebar project summary', {
            projectId,
            errorMessage: error instanceof Error ? error.message : String(error),
          });
          return null;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setProjectMetaById(
        Object.fromEntries(entries.filter((entry): entry is [string, SidebarProjectMeta] => entry !== null)),
      );
    });

    return () => {
      cancelled = true;
    };
    // 依赖 visibleProjectIdsKey（内容稳定）而非 visibleProjectIds（每次渲染新引用），
    // 否则活动轮里每个 SSE tick 都会重拉 → 请求风暴。
    // collaborationSpaceRevision：改名/归档/删除后 id 集合可能不变，仍要重拉详情。
  }, [collaborationSpaceRevision, visibleProjectIdsKey]);

  // 编辑项目保存后只改这一个项目的主文件夹相关字段，其它项目和其余详情不重拉。
  useEffect(() => subscribeProjectSourcesSaved((detail) => {
    const projectId = detail.project.id;
    setProjectMetaById((current) => (current[projectId]
      ? { ...current, [projectId]: { ...current[projectId], ...projectSourceMeta(detail) } }
      : current));
  }), []);

  useEffect(() => {
    if (!canOpenSessionReplay || visibleSessionIds.length === 0) {
      setReviewItemsBySessionId({});
      return undefined;
    }

    let cancelled = false;
    const request: SessionReviewItemsRequest = {
      sessionIds: visibleSessionIds,
      limitPerSession: 3,
    };
    void ipcService
      .invoke(IPC_CHANNELS.SESSION_LIST_REVIEW_ITEMS, request)
      .then((itemsBySessionId) => {
        if (cancelled) return;
        setReviewItemsBySessionId(itemsBySessionId ?? {});
      })
      .catch((error) => {
        if (cancelled) return;
        logger.warn('Failed to load sidebar review items', {
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        setReviewItemsBySessionId({});
      });

    return () => {
      cancelled = true;
    };
  }, [canOpenSessionReplay, visibleSessionIdsKey]);

  return {
    backgroundSessionMap,
    replayEvidenceBySessionId,
    hasNeedsInputForSession,
    hasPendingApprovalForSession,
    getWaitingDetailForSession,
    currentProjectSearchSessionIds,
    effectiveSearchScope,
    searchScope,
    setSearchScope,
    allowedSearchSessionIds,
    messageSearchHitsBySessionId,
    messageSearchLoading,
    messageSearchFailed,
    searchResultSessions,
    reviewItemsBySessionId,
    trajectoryQualityBySessionId,
    mergeTrajectoryQualitySummary,
    hasAnySessions: sidebarSessions.length > 0,
    filteredSessions,
    workspaceGroupedSessions,
    visibleProjectIds,
    visibleSessionIds,
    projectMetaById: projectMetaForDisplay,
    setProjectMetaById,
  };
}
