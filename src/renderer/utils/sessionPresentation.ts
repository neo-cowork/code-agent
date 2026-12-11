import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';
import { mailboxFollowUpReceiptCopy } from '@shared/i18n/mailboxFollowUp';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { localizeCronSessionTitle, parseCronSessionTitle } from '@shared/cronSessionTitle';
import type { CronJobExecution } from '@shared/contract';
import type { SessionOriginKind, SessionStatus, SessionType } from '@shared/contract/session';
import type { SessionWorkbenchSnapshot } from '@shared/contract/sessionWorkspace';
import type { SessionRuntimeSummary } from '@shared/ipc';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { stripAppshotBlocks } from '@shared/contract/appshot';
import { isIncompleteCronResult } from '@shared/cronRunDigest';
import { readWakeSkipFromResult } from '@shared/cronRunLedger';
import { stripPastedContentTitle } from '@shared/pastedContentTitle';
import { localizeAppshotSessionTitle, rewriteSessionTitlePaths } from '@shared/sessionTitlePlaceholder';
import { getLatestExecutionStatus, isPermissionDeniedExecution } from '../components/features/cron/types';
import type { SessionWithMeta } from '../stores/sessionStore';
import type { SessionStatusFilter } from '../stores/sessionUIStore';
import type { SessionState as TaskSessionState } from '../stores/taskStore';
import { languages, type Language } from '../i18n';
import { getSessionTitlePlaceholder } from './sessionTitlePlaceholder';
import { formatEditRoleUserPrompt } from './formatEditRoleUserPrompt';
import { useRoleLabelsStore } from '../stores/roleLabelsStore';

export type SessionStatusKind = 'background' | 'live' | 'approval' | 'paused' | 'error' | 'done' | 'incomplete' | 'idle';

export interface SessionStatusPresentation {
  kind: SessionStatusKind;
  label: string;
  toneClassName: string;
  showBadge: boolean;
}

const PRESENTATION: Record<SessionStatusKind, SessionStatusPresentation> = {
  // 每种状态用各自精确的词，不再把 error/paused/incomplete 全叫"待处理"（同词三义、且红色误导）。
  error:      { kind: 'error',      label: '出错',   toneClassName: 'text-badge-danger bg-red-500/10 border-red-500/20', showBadge: true },
  background: { kind: 'background', label: '执行中', toneClassName: 'text-badge-info bg-sky-500/10 border-badge-info/20', showBadge: true },
  paused:     { kind: 'paused',     label: '已暂停', toneClassName: 'text-badge-warning bg-amber-500/10 border-badge-warning/20', showBadge: true },
  live:       { kind: 'live',       label: '执行中', toneClassName: 'text-badge-success bg-emerald-500/10 border-badge-success/20', showBadge: true },
  approval:   { kind: 'approval',   label: '待确认', toneClassName: 'text-badge-accent bg-violet-500/10 border-badge-accent/20', showBadge: true },
  done:       { kind: 'done',       label: '已完成', toneClassName: 'text-zinc-300 bg-zinc-700/40 border-zinc-600/50', showBadge: false },
  incomplete: { kind: 'incomplete', label: '未完成', toneClassName: 'text-badge-warning bg-amber-500/10 border-badge-warning/20', showBadge: true },
  idle:       { kind: 'idle',       label: '就绪',   toneClassName: 'text-zinc-400 bg-zinc-700/30 border-zinc-600/40', showBadge: false },
};

const SCHEDULED_DONE_PRESENTATION: SessionStatusPresentation = {
  ...PRESENTATION.done,
  toneClassName: 'text-badge-success bg-emerald-500/10 border-badge-success/20',
  showBadge: true,
};

function isAutomatedRunSession(args: {
  sessionType?: SessionType;
  originKind?: SessionOriginKind;
}): boolean {
  return (
    args.originKind === 'cron' ||
    args.originKind === 'heartbeat' ||
    args.sessionType === 'schedule' ||
    args.sessionType === 'heartbeat'
  );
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
  if (!cronState || !isAutomatedRunSession({ sessionType: session.type, originKind: session.origin?.kind })) {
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

function resolveAutomatedExecutionPresentation(
  execution: CronJobExecution,
  sessionStatus: SessionStatus | undefined,
  language?: Language,
): SessionStatusPresentation | null {
  const pack = languages[language ?? 'zh'];
  const verdict = getLatestExecutionStatus(execution, pack.cronCenter, pack.cronWakeCadence);
  if (isPermissionDeniedExecution(execution)) {
    return {
      kind: 'incomplete',
      label: verdict.label,
      toneClassName: 'text-badge-warning bg-amber-500/10 border-badge-warning/20',
      showBadge: true,
    };
  }
  if (readWakeSkipFromResult(execution.result)) {
    return {
      kind: 'idle',
      label: verdict.label,
      toneClassName: 'text-zinc-300 bg-zinc-500/10 border-zinc-500/20',
      showBadge: sessionStatus === 'completed',
    };
  }
  if (execution.status === 'completed' && execution.runsOn !== 'cloud' && isIncompleteCronResult(execution.result)) {
    return {
      kind: 'incomplete',
      label: verdict.label,
      toneClassName: 'text-badge-warning bg-amber-500/10 border-badge-warning/20',
      showBadge: true,
    };
  }
  switch (execution.status) {
    case 'failed':
      return localizeStatusPresentation(PRESENTATION.error, language);
    case 'interrupted':
      return localizeStatusPresentation(PRESENTATION.incomplete, language);
    case 'cancelled':
      return {
        kind: 'idle',
        label: verdict.label,
        toneClassName: 'text-zinc-300 bg-zinc-500/10 border-zinc-500/20',
        showBadge: false,
      };
    case 'paused':
      return localizeStatusPresentation(PRESENTATION.paused, language);
    case 'running':
    case 'pending':
      return localizeStatusPresentation(PRESENTATION.live, language);
    case 'completed':
      return null;
  }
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

function localizeStatusPresentation(
  presentation: SessionStatusPresentation,
  language?: Language,
): SessionStatusPresentation {
  if (!language || language === 'zh') {
    return presentation;
  }
  const pack = languages[language];
  let label = presentation.label;
  switch (presentation.kind) {
    case 'error':
      label = pack.common.error;
      break;
    case 'background':
    case 'live':
      label = pack.sidebarFilters.running;
      break;
    case 'paused':
      label = pack.cronCenter.status.paused;
      break;
    case 'approval':
      label = pack.sidebarFilters.approval;
      break;
    case 'done':
      label = pack.outcomeWords.completed.timeline.label;
      break;
    case 'incomplete':
      label = pack.common.incomplete;
      break;
    case 'idle':
      label = pack.deliverable.statusVerified;
      break;
  }
  return { ...presentation, label };
}
const UNFINISHED_STATUS_KINDS: ReadonlySet<SessionStatusKind> = new Set([
  'approval',
  'background',
  'live',
  'paused',
  'error',
  'incomplete',
]);

const ATTENTION_STATUS_KINDS: ReadonlySet<SessionStatusKind> = new Set([
  'paused',
  'error',
  'incomplete',
]);

export function matchesSessionStatusFilter(
  filter: SessionStatusFilter,
  kind: SessionStatusKind,
  options: { hasDeliverySignals?: boolean; hasPendingReview?: boolean } = {},
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'unfinished':
      return UNFINISHED_STATUS_KINDS.has(kind);
    case 'approval':
      return kind === 'approval';
    case 'running':
      return kind === 'background' || kind === 'live';
    case 'attention':
      return ATTENTION_STATUS_KINDS.has(kind);
    case 'artifact':
      return options.hasDeliverySignals === true;
    case 'review':
      return options.hasPendingReview === true;
    case 'background':
      return kind === 'background';
    default:
      return true;
  }
}

/**
 * 对话式建/改角色会话的固定名：库里存的是创建那一刻界面语言的写法，
 * 展示时按当前界面语言换回来（存量中文名在英文界面下不再原样露出）。
 */
function localizeRoleChatSessionTitle(title: string, language: Language): string {
  const target = languages[language];
  for (const pack of Object.values(languages)) {
    if (title === pack.settings.roles.newRole) return target.settings.roles.newRole;
    const prefix = pack.sidebar.editRoleSessionTitlePrefix;
    if (title.startsWith(prefix)) return `${target.sidebar.editRoleSessionTitlePrefix}${title.slice(prefix.length)}`;
  }
  return title;
}

export function getDisplaySessionTitle(title: string | null | undefined, language: Language): string {
  // 种子标题 `/edit-role <roleId>` 先投影成人话，再走 humanize（后者会把 id 抹掉）。
  // 旧版本自动标题会把种子截成 `/edit-role <id 前缀>...`：前缀在已加载专家里唯一命中时还原成完整 id。
  const labels = useRoleLabelsStore.getState().labels[language];
  const rawTitle = stripPastedContentTitle(title ?? '');
  const truncated = /^\/edit-role\s+(\S+?)(?:\.{3}|…)$/.exec(rawTitle.trim());
  const prefixMatches = truncated ? Object.keys(labels).filter((id) => id.startsWith(truncated[1])) : [];
  const seedTitle = prefixMatches.length === 1 ? `/edit-role ${prefixMatches[0]}` : rawTitle;
  const projectedTitle = formatEditRoleUserPrompt(seedTitle, languages[language].roleEditReceipt.userPrompt, labels, language);
  const cleanTitle = humanizeInternalText(projectedTitle, language, { omitIds: true }).text;
  // Expert threads are titled with the roleId; show the localized nickname. Display only: never write this back.
  const roleTitle = cleanTitle.trim();
  return localizeDisplaySessionTitle(rewriteSessionTitlePaths(localizeBuiltinRole(roleTitle, { name: roleTitle }, language).name), language);
}

const channelTitleLabels = Object.fromEntries(
  Object.entries(languages).map(([language, t]) => [language, `[${t.automationPresentation.channel}]`]),
);
const opaqueChannelId = /^(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:oc|ou|chat|ch)_[\w-]+|(?=[a-z\d_-]*\d)[a-z\d_-]{24,}|\d{8,})$/i;

function localizeDisplaySessionTitle(title: string, language: Language): string {
  const rawTitle = title?.trim() ?? '';
  if (rawTitle === mailboxFollowUpReceiptCopy.zh.thread || rawTitle === mailboxFollowUpReceiptCopy.en.thread) {
    return mailboxFollowUpReceiptCopy[language].thread;
  }
  const placeholder = getSessionTitlePlaceholder(rawTitle, language);
  if (placeholder !== null) return placeholder;
  const stripped = stripAppshotBlocks(rawTitle);
  if (stripped && !stripped.trim().startsWith('<appshot')) {
    const channelMatch = /^\[Channel\]\s*(.*)$/i.exec(stripped);
    if (channelMatch) {
      const tail = channelMatch[1].trim();
      // The producer puts the account first. Keep all subsequent separators in the group name.
      const separator = tail.indexOf(' · ');
      const group = separator === -1 ? '' : tail.slice(separator + 3).trim();
      const legacySeparator = tail.lastIndexOf('·');
      const fallback = legacySeparator !== -1 && opaqueChannelId.test(tail.slice(legacySeparator + 1).trim())
        ? tail.slice(0, legacySeparator).trim() : tail;
      const name = group && !opaqueChannelId.test(group) ? group : fallback;
      const prefix = channelTitleLabels[language];
      return name && !opaqueChannelId.test(name) ? `${prefix} ${name}` : prefix;
    }
    return localizeCronSessionTitle(
      localizeRoleChatSessionTitle(localizeAppshotSessionTitle(stripped, language), language),
      language,
      languages[language].sidebar.cronTitlePrefixes,
    );
  }
  if (rawTitle.startsWith('<appshot')) {
    return languages[language].sidebar.appshotSessionTitle;
  }
  return localizeCronSessionTitle(rawTitle, language, languages[language].sidebar.cronTitlePrefixes) || languages[language].sidebar.unnamedSessionTitle;
}

/** Split the display prefix from the truncatable task name in either locale. */
export function splitCronSessionTitleParts(title: string): { prefix: string; name: string } | null {
  const channelPrefix = Object.values(channelTitleLabels).find((prefix) => title === prefix || title.startsWith(`${prefix} `));
  if (channelPrefix) return { prefix: channelPrefix, name: title.slice(channelPrefix.length).trimStart() };
  const parts = parseCronSessionTitle(title);
  return parts?.name ? { prefix: parts.prefix, name: parts.name } : null;
}

/** Display only: editing and stored-prefix detection must keep using the raw title. */
export function getLocalizedSessionTitle(title: string | null | undefined, language: Language): string {
  const displayTitle = getDisplaySessionTitle(title, language);
  const parts = parseCronSessionTitle(displayTitle);
  if (!parts?.name || language === 'en') return displayTitle;
  const labels = languages[language].sidebar;
  const prefix = parts.kind === 'heartbeat'
    ? labels.heartbeatSessionPrefix : labels.scheduleSessionPrefix;
  return `${prefix} ${parts.name}`;
}

/**
 * Classify a session's status for sidebar display.
 *
 * Three priority tiers:
 * - P1 action signals (pending approval / backgroundSession / runtime / taskState):
 *   win first, these reflect whether the user needs to look at the session now.
 * - P2 DB-persisted sessionStatus: survives restart; when the process is gone
 *   but the database remembers 'running'/'completed'/'error', trust it.
 * - P3 messageCount fallback: for sessions with no status but a history,
 *   hide completed/idle badges and only surface prompt-only sessions as
 *   needing attention.
 */
export function getSessionStatusPresentation(args: {
  backgroundSession?: BackgroundSessionInfo;
  runtime?: SessionRuntimeSummary;
  taskState?: TaskSessionState | null;
  messageCount?: number;
  turnCount?: number;
  sessionStatus?: SessionStatus;
  sessionType?: SessionType;
  originKind?: SessionOriginKind;
  cronExecution?: CronJobExecution | null;
  language?: Language;
  hasPendingApproval?: boolean;
  hasNeedsInput?: boolean;
}): SessionStatusPresentation {
  const {
    backgroundSession,
    runtime,
    taskState,
    messageCount,
    turnCount,
    sessionStatus,
    cronExecution,
    language,
    hasPendingApproval,
    hasNeedsInput,
  } = args;
  const finish = (presentation: SessionStatusPresentation) =>
    localizeStatusPresentation(presentation, language);

  // P1: Actionable live signals
  if (backgroundSession?.status === 'failed' || taskState?.status === 'error') {
    return finish(PRESENTATION.error);
  }
  if (hasNeedsInput || hasPendingApproval) {
    return finish(PRESENTATION.approval);
  }
  if (backgroundSession?.status === 'running') {
    return finish(PRESENTATION.background);
  }
  if (runtime?.status === 'paused') {
    return finish(PRESENTATION.paused);
  }
  if (
    taskState?.status === 'running' ||
    taskState?.status === 'queued' ||
    runtime?.status === 'running'
  ) {
    return finish(PRESENTATION.live);
  }

  // P2: DB-persisted status survives restart
  // 只有真正出错才标红「出错」；interrupted/orphaned 只是"上次没跑完/进程没了"（常见于关 app），
  // 不是错误，降级为安静的「未完成」，别让一周前的历史会话全顶红吓人。
  if (sessionStatus === 'error') {
    return finish(PRESENTATION.error);
  }
  if (sessionStatus === 'interrupted' || sessionStatus === 'orphaned') {
    return finish(PRESENTATION.incomplete);
  }
  if (sessionStatus === 'running' || sessionStatus === 'queued' || sessionStatus === 'paused' || sessionStatus === 'cancelling') {
    return finish(PRESENTATION.live);
  }
  if (isAutomatedRunSession(args) && cronExecution) {
    const executionPresentation = resolveAutomatedExecutionPresentation(cronExecution, sessionStatus, language);
    if (executionPresentation) {
      return executionPresentation;
    }
  }
  if (sessionStatus === 'completed') {
    return finish(isAutomatedRunSession(args) ? SCHEDULED_DONE_PRESENTATION : PRESENTATION.done);
  }
  if (sessionStatus === 'cancelled') {
    return finish(PRESENTATION.idle);
  }

  // P3: messageCount fallback for sessions without explicit status
  const hasHistory = typeof messageCount === 'number' && messageCount > 0;
  if (hasHistory) {
    if (
      typeof turnCount === 'number' &&
      turnCount > 0 &&
      messageCount <= turnCount
    ) {
      return finish(PRESENTATION.incomplete);
    }
    return finish(PRESENTATION.done);
  }

  const hasNoInMemoryRuntime = !runtime && !taskState && !backgroundSession;
  if (hasNoInMemoryRuntime) {
    return finish(PRESENTATION.idle);
  }

  return finish(PRESENTATION.done);
}

export function buildSessionSearchText(args: {
  session: SessionWithMeta;
  language: Language;
  snapshot?: SessionWorkbenchSnapshot;
  status: SessionStatusPresentation;
}): string {
  const { session, snapshot, status } = args;
  return [
    session.title,
    getDisplaySessionTitle(session.title, args.language),
    session.type,
    session.origin?.name,
    session.workingDirectory,
    session.gitBranch,
    status.showBadge ? status.label : undefined,
    snapshot?.summary,
    snapshot?.labels.join(' '),
    snapshot?.recentToolNames.join(' '),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}
