import { MAILBOX_FORWARD, ROLE_PROACTIVITY } from '@shared/constants';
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
    name?: string;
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

export function usesCronCenterHistory(session: SidebarCronRunSession): boolean {
  return session.origin?.kind === 'cron' && session.origin.name !== ROLE_PROACTIVITY.CADENCE_JOB_TAG;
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
    // 定时任务历史已迁至「自动化」，侧栏一个定时任务只占一行、只代表最近一次运行：
    // 从「自动化」打开旧会话时也不再弹出第二行。心跳/节奏仍走本地折叠，收起时保留已打开旧运行。
    shouldHide: Boolean(canFold && (usesCronCenterHistory(session) || expanded || currentSessionId !== session.id)),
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
  const activeTaskAnchors = new Set<string>();
  for (const session of args.sessions) {
    const taskId = getSidebarCronTaskId(session);
    const aggregate = taskId ? args.aggregatesByTaskId?.[taskId] : undefined;
    // Recovery sorting can put the active run above the cap and its latest sibling below it.
    if (aggregate && usesCronCenterHistory(session) && isRunningCron(session)) {
      activeTaskAnchors.add(aggregate.latestSessionId);
    }
    const decision = getSidebarCronRunFoldingDecision({
      session,
      aggregate,
      currentSessionId: args.currentSessionId,
      hasSearchFilters: args.hasSearchFilters,
      expanded: Boolean(!usesCronCenterHistory(session) && taskId && args.expandedTaskIds.has(taskId)),
      isRunning: isRunningCron(session),
    });
    if (!decision.shouldHide) flat.push(session);
  }
  const currentIndex = flat.findIndex((session) => session.id === args.currentSessionId);
  // 当前会话是展开任务或已迁至「自动化」历史的旧运行时已不在 flat 里，
  // cap 的保护点改落在那条最新行上；否则回落 rowCap 会把最新行截掉。
  let anchorIndex = currentIndex;
  if (anchorIndex === -1 && args.currentSessionId) {
    const currentSession = args.sessions.find((session) => session.id === args.currentSessionId);
    const currentTaskId = currentSession ? getSidebarCronTaskId(currentSession) : undefined;
    const latestSessionId = currentSession && currentTaskId && (usesCronCenterHistory(currentSession) || args.expandedTaskIds.has(currentTaskId))
      ? args.aggregatesByTaskId?.[currentTaskId]?.latestSessionId
      : undefined;
    if (latestSessionId) anchorIndex = flat.findIndex((session) => session.id === latestSessionId);
  }
  const cap = args.hasSearchFilters || args.showAllRows
    ? flat.length
    : Math.max(args.rowCap, anchorIndex + 1, flat.findLastIndex((session) => isRunningCron(session) || activeTaskAnchors.has(session.id)) + 1);
  const rows: Array<SidebarCronVisibleRow<T>> = [];
  for (const session of flat.slice(0, cap)) {
    rows.push({ session, indented: false });
    const taskId = getSidebarCronTaskId(session);
    if (usesCronCenterHistory(session) || !taskId || args.hasSearchFilters || !args.expandedTaskIds.has(taskId)) continue;
    const aggregate = args.aggregatesByTaskId?.[taskId];
    if (aggregate?.latestSessionId !== session.id) continue;
    const older = args.sessions
      .filter((candidate) => !usesCronCenterHistory(candidate) && candidate.id !== session.id && getSidebarCronTaskId(candidate) === taskId && !isRunningCron(candidate))
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt || 0);
    for (const run of older) rows.push({ session: run, indented: true });
  }
  return rows;
}

export interface CronExecutionLookupState {
  /** host 按会话查到的「这次运行自己」的执行记录（cronStore.executionsBySessionId；null = 查过、没有）。 */
  executionsBySessionId?: Record<string, CronJobExecution | null | undefined>;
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
  const own = cronState.executionsBySessionId?.[session.id];
  // 按会话查到、已收尾的这次运行自己的记录就是答案，不用再翻各任务的缓存。
  if (own && isSettledExecution(own) && isOwnRunExecution(own, session)) return own;
  const latest = cronJobId ? cronState.latestExecutions?.[cronJobId] : undefined;
  const history = cronJobId ? cronState.executionsByJobId?.[cronJobId] : undefined;
  const candidates: CronJobExecution[] = [];
  if (own) candidates.push(own);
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
  const ownRuns = candidates.filter((execution) => isOwnRunExecution(execution, session));
  // 同一次运行可能同时躺在几份缓存里：先认已收尾的那份，别让停在 running 的旧快照盖住落定结果。
  return ownRuns.find(isSettledExecution) ?? ownRuns[0];
}

function isSettledExecution(execution: CronJobExecution): boolean {
  return execution.status !== 'running' && execution.status !== 'pending';
}

/**
 * 只认这次运行自己的记录：按 sessionId，或按会话记下的 sourceRunId（还没绑定会话的 running/pending
 * 占位快照不认）。同一任务别的运行（例如最近一次）绝不顶替。
 */
function isOwnRunExecution(execution: CronJobExecution, session: { id: string; sourceRunId?: string }): boolean {
  return execution.sessionId === session.id || (
    Boolean(session.sourceRunId) &&
    execution.id === session.sourceRunId &&
    isSettledExecution(execution) &&
    !execution.sessionId
  );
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
  // 没对上这次运行自己的执行记录（冷启动缓存未命中、记录已清理）：不给绿色完成，留空。
  return undefined;
}
