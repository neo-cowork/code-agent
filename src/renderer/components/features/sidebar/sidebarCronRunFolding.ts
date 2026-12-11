import { MAILBOX_FORWARD } from '@shared/constants';
import type { CronJobExecution } from '@shared/contract';
import type { SessionOriginKind, SessionType } from '@shared/contract/session';
import { isIncompleteCronResult } from '@shared/cronRunDigest';
import { readWakeSkipFromResult } from '@shared/cronRunLedger';
import type { CronTaskRunAggregate } from '../../../hooks/useCronRunGroups';
import { languages, type Language } from '../../../i18n';
import type { SessionStatusPresentation } from '../../../utils/sessionPresentation';
import { getLatestExecutionStatus, isPermissionDeniedExecution } from '../cron/types';

interface SidebarCronRunSession {
  id: string;
  origin?: {
    kind?: string;
    id?: string;
    metadata?: Record<string, unknown>;
  };
}

interface SidebarCronRunFoldingInput {
  session: SidebarCronRunSession;
  aggregate?: CronTaskRunAggregate;
  currentSessionId: string | null;
  hasSearchFilters: boolean;
  expanded: boolean;
  isRunning: boolean;
}

interface SidebarCronRunFoldingDecision {
  taskId?: string;
  isLatest: boolean;
  shouldHide: boolean;
}

export function getSidebarCronTaskId(session: SidebarCronRunSession): string | undefined {
  if (session.origin?.kind !== 'cron' && session.origin?.kind !== 'heartbeat') return undefined;
  // A forwarded mail is its own task with its own title, not one more run of the mail automation.
  if (session.origin.metadata?.[MAILBOX_FORWARD.JOB_METADATA_KEY] === true) return undefined;
  const taskId = session.origin.id?.trim();
  return taskId || undefined;
}

function getSidebarCronRunFoldingDecision({
  session,
  aggregate,
  currentSessionId,
  hasSearchFilters,
  expanded,
  isRunning,
}: SidebarCronRunFoldingInput): SidebarCronRunFoldingDecision {
  const taskId = getSidebarCronTaskId(session);
  const isLatest = aggregate?.latestSessionId === session.id;
  const canFold = Boolean(taskId && aggregate && aggregate.runCount > 1 && !hasSearchFilters && !isLatest && !isRunning);
  return {
    ...(taskId ? { taskId } : {}),
    isLatest,
    // 展开时旧运行从原时间位置拿掉，改挂到该任务最新一行下面。
    // 收起时当前正在看的那次旧运行仍留在原位，避免把打开的会话藏掉。
    shouldHide: Boolean(canFold && (expanded || currentSessionId !== session.id)),
  };
}

interface SidebarCronVisibleRow<T> {
  session: T;
  indented: boolean;
}

/**
 * Flat cap still applies to the chronological rows. Expanding a task inserts
 * that task's older runs directly under its latest row and does not uncap
 * the rest of the group.
 */
export function assembleSidebarCronRows<T extends SidebarCronRunSession & { id: string; updatedAt: number }>(args: {
  sessions: readonly T[];
  aggregatesByTaskId: Record<string, { runCount: number; latestSessionId: string } | undefined> | undefined;
  expandedTaskIds: ReadonlySet<string>;
  currentSessionId: string | null;
  hasSearchFilters: boolean;
  rowCap: number;
  showAllRows: boolean;
  runningSessionIds?: ReadonlySet<string>;
}): Array<SidebarCronVisibleRow<T>> {
  const isRunningCron = (session: T) => Boolean(getSidebarCronTaskId(session) && args.runningSessionIds?.has(session.id));
  const flat: T[] = [];
  for (const session of args.sessions) {
    const taskId = getSidebarCronTaskId(session);
    const aggregate = taskId ? args.aggregatesByTaskId?.[taskId] : undefined;
    const decision = getSidebarCronRunFoldingDecision({
      session,
      aggregate,
      currentSessionId: args.currentSessionId,
      hasSearchFilters: args.hasSearchFilters,
      expanded: Boolean(taskId && args.expandedTaskIds.has(taskId)),
      isRunning: isRunningCron(session),
    });
    if (!decision.shouldHide) flat.push(session);
  }
  const currentIndex = flat.findIndex((session) => session.id === args.currentSessionId);
  // 当前会话是展开任务的旧运行时已不在 flat 里（缩进挂到该任务最新行下），
  // cap 的保护点改落在那条最新行上；否则回落 rowCap 会把最新行连同
  // 缩进旧行（含当前会话）和 xN 开关一起截掉。
  let anchorIndex = currentIndex;
  if (anchorIndex === -1 && args.currentSessionId) {
    const currentSession = args.sessions.find((session) => session.id === args.currentSessionId);
    const currentTaskId = currentSession ? getSidebarCronTaskId(currentSession) : undefined;
    const latestSessionId = currentTaskId && args.expandedTaskIds.has(currentTaskId)
      ? args.aggregatesByTaskId?.[currentTaskId]?.latestSessionId
      : undefined;
    if (latestSessionId) anchorIndex = flat.findIndex((session) => session.id === latestSessionId);
  }
  const cap = args.hasSearchFilters || args.showAllRows
    ? flat.length
    : Math.max(args.rowCap, anchorIndex + 1, flat.findLastIndex(isRunningCron) + 1);
  const rows: Array<SidebarCronVisibleRow<T>> = [];
  for (const session of flat.slice(0, cap)) {
    rows.push({ session, indented: false });
    const taskId = getSidebarCronTaskId(session);
    if (!taskId || args.hasSearchFilters || !args.expandedTaskIds.has(taskId)) continue;
    const aggregate = args.aggregatesByTaskId?.[taskId];
    if (aggregate?.latestSessionId !== session.id) continue;
    const older = args.sessions
      .filter((candidate) => candidate.id !== session.id && getSidebarCronTaskId(candidate) === taskId && !isRunningCron(candidate))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt || 0);
    for (const run of older) rows.push({ session: run, indented: true });
  }
  return rows;
}

export interface CronExecutionLookupState {
  latestExecutions?: Record<string, CronJobExecution | null | undefined>;
  recentExecutions?: readonly CronJobExecution[];
  executionsByJobId?: Record<string, readonly CronJobExecution[] | undefined>;
}

export function findCronExecutionForSidebarSession(
  session: {
    id: string;
    type?: SessionType;
    sourceRunId?: string;
    origin?: {
      kind?: SessionOriginKind;
      id?: string;
      metadata?: Record<string, unknown>;
    };
  },
  cronState?: CronExecutionLookupState,
): CronJobExecution | undefined {
  const isAutomated =
    session.origin?.kind === 'cron' ||
    session.origin?.kind === 'heartbeat' ||
    session.type === 'schedule' ||
    session.type === 'heartbeat';
  if (!cronState || !isAutomated) {
    return undefined;
  }
  const cronJobId =
    session.origin?.kind === 'cron' || session.origin?.kind === 'heartbeat'
      ? session.origin.id?.trim() || undefined
      : undefined;
  const latest = cronJobId ? cronState.latestExecutions?.[cronJobId] : undefined;
  const history = cronJobId ? cronState.executionsByJobId?.[cronJobId] : undefined;
  const candidates: CronJobExecution[] = [];
  if (latest) candidates.push(latest);
  if (cronState.recentExecutions?.length) {
    for (const item of cronState.recentExecutions) candidates.push(item);
  }
  if (history?.length) {
    for (const item of history) candidates.push(item);
  }
  if (!cronJobId) {
    for (const item of Object.values(cronState.latestExecutions ?? {})) {
      if (item) candidates.push(item);
    }
    for (const items of Object.values(cronState.executionsByJobId ?? {})) {
      if (items?.length) {
        for (const item of items) candidates.push(item);
      }
    }
  }
  if (session.sourceRunId) {
    const byRunId = candidates.find(
      (execution) =>
        execution.id === session.sourceRunId &&
        execution.status !== 'running' &&
        execution.status !== 'pending' &&
        (!execution.sessionId || execution.sessionId === session.id),
    );
    if (byRunId) return byRunId;
  }
  return candidates.find((execution) => execution.sessionId === session.id);
}

export function getSidebarCronRunStatusLabel(args: {
  status: SessionStatusPresentation;
  cronExecution?: CronJobExecution | null;
  language?: Language;
}):
  | {
      testId:
        | 'sidebar-cron-permission-denied'
        | 'sidebar-cron-run-incomplete'
        | 'sidebar-cron-run-skipped'
        | 'sidebar-cron-run-completed';
      label: string;
      className: string;
    }
  | undefined {
  const { status, cronExecution, language } = args;
  const pack = languages[language ?? 'zh'];
  if (cronExecution) {
    const verdict = getLatestExecutionStatus(cronExecution, pack.cronCenter, pack.cronWakeCadence);
    if (isPermissionDeniedExecution(cronExecution)) {
      return {
        testId: 'sidebar-cron-permission-denied',
        label: verdict.label,
        className: verdict.className,
      };
    }
    if (readWakeSkipFromResult(cronExecution.result)) {
      return status.showBadge
        ? {
            testId: 'sidebar-cron-run-skipped',
            label: verdict.label,
            className: verdict.className,
          }
        : undefined;
    }
    if (cronExecution.status === 'completed' && cronExecution.runsOn !== 'cloud' && isIncompleteCronResult(cronExecution.result)) {
      return {
        testId: 'sidebar-cron-run-incomplete',
        label: verdict.label,
        className: verdict.className,
      };
    }
    if (cronExecution.status !== 'completed') {
      return undefined;
    }
    if (status.kind === 'done' && status.showBadge) {
      return {
        testId: 'sidebar-cron-run-completed',
        label: verdict.label,
        className: verdict.className,
      };
    }
    return undefined;
  }
  if (status.kind === 'done' && status.showBadge) {
    return {
      testId: 'sidebar-cron-run-completed',
      label: pack.outcomeWords.completed.badge.label,
      className: 'text-badge-success bg-emerald-500/10',
    };
  }
  return undefined;
}
