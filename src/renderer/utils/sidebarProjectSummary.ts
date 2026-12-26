import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import type { AdminReviewQueueItem } from '@shared/contract/productClosure';
import type { ProjectArtifact, ProjectGoalStatus, ProjectStatus } from '@shared/contract/project';
import type { SessionRuntimeSummary } from '@shared/ipc';
import type { SessionState as TaskSessionState } from '../stores/taskStore';
import type { WorkspaceGroup } from './workspaceGrouping';
import {
  findCronExecutionForSidebarSession,
  type CronExecutionLookupState,
} from '../components/features/sidebar/sidebarCronRunFolding';
import { defaultLanguage, type Language } from '../i18n';
import { SIDEBAR_PROJECT_SUMMARY_COPY } from '../i18n/sidebarUtilsCopy';
import { getSessionStatusPresentation } from './sessionPresentation';

export interface SidebarProjectGoalMeta {
  id: string;
  title: string;
  verify?: string | null;
  review?: string | null;
  status: ProjectGoalStatus;
  updatedAt?: number;
  lastRunSessionId?: string | null;
}

export interface SidebarProjectArtifactMeta {
  id: string;
  sessionId: string;
  messageId?: string;
  title: string;
  kind: ProjectArtifact['kind'];
  sessionTitle?: string;
  createdAt: number;
  path?: string;
  url?: string;
  toolCallId?: string;
  toolName?: string;
  previewItemId?: string;
}

export interface SidebarProjectMeta {
  name?: string;
  primaryPath?: string;
  status?: ProjectStatus;
  description?: string;
  /** 项目升级为协作空间的时间（ADR-053 三分区判据）；null/缺省 = 独立空间。 */
  spacePromotedAt?: number | null;
  /** 云项目映射（非空 = 已绑云身份的协作空间，侧栏云标判据）。 */
  cloudProjectId?: string | null;
  goalCount?: number;
  activeGoalTitles?: string[];
  goals?: SidebarProjectGoalMeta[];
  roleCount?: number;
  roleIds?: string[];
  artifactCount?: number;
  recentArtifactTitles?: string[];
  recentArtifacts?: SidebarProjectArtifactMeta[];
  sessionCount?: number;
  updatedAt?: number;
  /** Primary source's folder is gone. Additional sources do not set this. */
  folderMissing?: boolean;
}

export interface SidebarProjectSummary {
  displayName: string;
  sessionCount: number;
  unfinishedCount: number;
  needsInputCount: number;
  pendingApprovalCount: number;
  attentionCount: number;
  runningCount: number;
  reviewIssueCount: number;
  artifactCount?: number;
  goalCount?: number;
  activeGoalTitle?: string;
  latestActivityAt: number;
  /** True when the primary project folder is gone. */
  folderMissing?: boolean;
}

/** Only the primary source drives the sidebar "folder missing" mark. */
export function primarySourceFolderMissing(
  sources: readonly { role?: string; trustFailureKind?: string | null }[] | undefined,
): boolean {
  return sources?.some((source) => source.role === 'primary' && source.trustFailureKind === 'source_missing') === true;
}

export interface BuildSidebarProjectSummaryArgs {
  group: WorkspaceGroup;
  backgroundSessionMap: Map<string, BackgroundSessionInfo>;
  sessionRuntimes: Map<string, SessionRuntimeSummary>;
  sessionStates: Record<string, TaskSessionState | undefined>;
  hasNeedsInputForSession?: (sessionId: string) => boolean;
  hasPendingApprovalForSession?: (sessionId: string) => boolean;
  reviewItemsBySessionId?: Record<string, AdminReviewQueueItem[]>;
  projectMeta?: SidebarProjectMeta;
  cronExecutionLookup?: CronExecutionLookupState;
}

export function buildSidebarProjectSummary({
  group,
  backgroundSessionMap,
  sessionRuntimes,
  sessionStates,
  hasNeedsInputForSession,
  hasPendingApprovalForSession,
  reviewItemsBySessionId,
  projectMeta,
  cronExecutionLookup,
}: BuildSidebarProjectSummaryArgs): SidebarProjectSummary {
  const needsInputForSession = hasNeedsInputForSession ?? hasPendingApprovalForSession ?? (() => false);
  let needsInputCount = 0;
  let attentionCount = 0;
  let runningCount = 0;
  let reviewIssueCount = 0;
  let latestActivityAt = group.latestActivityAt || 0;

  for (const session of group.sessions) {
    const backgroundSession = backgroundSessionMap.get(session.id);
    const runtime = sessionRuntimes.get(session.id);
    const status = getSessionStatusPresentation({
      backgroundSession,
      runtime,
      taskState: sessionStates[session.id],
      messageCount: session.messageCount,
      turnCount: session.turnCount,
      sessionStatus: session.status,
      sessionType: session.type,
      originKind: session.origin?.kind,
      cronExecution: findCronExecutionForSidebarSession(session, cronExecutionLookup),
      hasNeedsInput: needsInputForSession(session.id),
    });

    if (status.kind === 'approval') {
      needsInputCount += 1;
    } else if (status.kind === 'background' || status.kind === 'live') {
      runningCount += 1;
    } else if (status.kind === 'paused' || status.kind === 'error' || status.kind === 'incomplete') {
      attentionCount += 1;
    }
    reviewIssueCount += (reviewItemsBySessionId?.[session.id] ?? [])
      .filter((item) => item.reviewStatus === 'pending')
      .length;

    latestActivityAt = Math.max(
      latestActivityAt,
      session.updatedAt || 0,
      runtime?.lastActivityAt || 0,
      backgroundSession?.backgroundedAt || 0,
    );
  }

  return {
    // 未分类组没有 projectMeta，displayName 落到 group.name——即 groupByWorkspace
    // 由调用方按 i18n 传入的未分类组名（「快速对话」），这里不再硬编码。
    displayName: projectMeta?.name || group.name,
    // A scheduled run may be displayed here while keeping a separate runtime project.
    sessionCount: Math.max(projectMeta?.sessionCount ?? 0, group.sessions.length),
    unfinishedCount: needsInputCount + attentionCount + runningCount,
    needsInputCount,
    pendingApprovalCount: needsInputCount,
    attentionCount,
    runningCount,
    reviewIssueCount,
    artifactCount: projectMeta?.artifactCount,
    goalCount: projectMeta?.goalCount,
    activeGoalTitle: projectMeta?.activeGoalTitles?.find((title) => title.trim())?.trim(),
    latestActivityAt,
    folderMissing: projectMeta?.folderMissing === true,
  };
}

function formatWorkspacePathLabel(path?: string): string | null {
  const trimmed = path?.trim().replace(/[\\/]+$/, '');
  if (!trimmed) {
    return null;
  }
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) {
    return parts.join('/');
  }
  return `.../${parts.slice(-2).join('/')}`;
}

function truncateSummaryItem(value: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  return `${trimmed.slice(0, Math.max(0, maxLength - 1))}…`;
}

function formatCompactRelativeTime(timestamp: number, language: Language, now = Date.now()): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diff = now - timestamp;
  if (!Number.isFinite(diff) || diff < 0) return '';
  const minutes = Math.floor(diff / (1000 * 60));
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const copy = SIDEBAR_PROJECT_SUMMARY_COPY[language];

  if (minutes < 1) return copy.justNow;
  if (minutes < 60) return copy.minutesAgo(minutes);
  if (hours < 24) return copy.hoursAgo(hours);
  if (days < 7) return copy.daysAgo(days);
  if (days < 30) return copy.weeksAgo(Math.floor(days / 7));
  return copy.monthsAgo(Math.floor(days / 30));
}

export interface FormatSidebarProjectSummaryLineOptions {
  summary: SidebarProjectSummary;
  isUncategorized: boolean;
  isFiltered: boolean;
  workspacePaths: string[];
  now?: number;
  language?: Language;
}

export function formatSidebarProjectSummaryLine({
  summary,
  isUncategorized,
  isFiltered,
  workspacePaths,
  now,
  language = defaultLanguage,
}: FormatSidebarProjectSummaryLineOptions): string {
  const copy = SIDEBAR_PROJECT_SUMMARY_COPY[language];
  const items: string[] = [];
  if (!isUncategorized) {
    // 未分类组不再前缀「空白会话」——与组名重复、且用户反馈该措辞看不懂；
    // 「N 会话 · 最近 X」已足够表达，完整解释保留在组标题 hover tooltip。
    const pathLabel = formatWorkspacePathLabel(workspacePaths[0]);
    if (pathLabel) {
      items.push(workspacePaths.length > 1 ? copy.extraFolders(pathLabel, workspacePaths.length - 1) : pathLabel);
    }
    if (summary.activeGoalTitle) {
      items.push(copy.activeGoal(truncateSummaryItem(summary.activeGoalTitle, 24)));
    }
  }
  if (summary.needsInputCount > 0) {
    items.push(copy.needsInputCount(summary.needsInputCount));
  }
  if (summary.runningCount > 0) {
    items.push(copy.runningCount(summary.runningCount));
  }
  if (summary.attentionCount > 0) {
    // 与头部聚合「未完成」区分：这里是其中需要你看一眼的子集（出错/暂停/未跑完），用"需关注"避免同词歧义。
    items.push(copy.attentionCount(summary.attentionCount));
  }
  if (summary.reviewIssueCount > 0) {
    items.push(copy.reviewIssueCount(summary.reviewIssueCount));
  }
  if (typeof summary.goalCount === 'number') {
    items.push(copy.goalCount(summary.goalCount));
  }
  if (typeof summary.artifactCount === 'number') {
    items.push(copy.artifactCount(summary.artifactCount));
  }
  items.push(copy.sessionCount(summary.sessionCount, isFiltered));
  const relative = formatCompactRelativeTime(summary.latestActivityAt, language, now);
  if (relative) {
    items.push(copy.lastActive(relative));
  }
  return items.join(' · ');
}
