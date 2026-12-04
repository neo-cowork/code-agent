import { localizeBuiltinRole } from '@shared/localizeBuiltinRole';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { localizeCronSessionTitle, parseCronSessionTitle } from '@shared/cronSessionTitle';
import type { SessionStatus } from '@shared/contract/session';
import type { SessionWorkbenchSnapshot } from '@shared/contract/sessionWorkspace';
import type { SessionRuntimeSummary } from '@shared/ipc';
import type { BackgroundSessionInfo } from '@shared/contract/sessionState';
import { stripAppshotBlocks } from '@shared/contract/appshot';
import { stripPastedContentTitle } from '@shared/pastedContentTitle';
import { localizeAppshotSessionTitle } from '@shared/sessionTitlePlaceholder';
import type { SessionWithMeta } from '../stores/sessionStore';
import type { SessionStatusFilter } from '../stores/sessionUIStore';
import type { SessionState as TaskSessionState } from '../stores/taskStore';
import { languages, type Language } from '../i18n';
import { getSessionTitlePlaceholder } from './sessionTitlePlaceholder';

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
  const cleanTitle = humanizeInternalText(stripPastedContentTitle(title ?? ''), language, { omitIds: true }).text;
  // Expert threads are titled with the roleId; show the localized nickname. Display only: never write this back.
  const roleTitle = cleanTitle.trim();
  return localizeDisplaySessionTitle(localizeBuiltinRole(roleTitle, { name: roleTitle }, language).name, language);
}

function localizeDisplaySessionTitle(title: string, language: Language): string {
  const rawTitle = title?.trim() ?? '';
  const placeholder = getSessionTitlePlaceholder(rawTitle, language);
  if (placeholder !== null) return placeholder;
  const stripped = stripAppshotBlocks(rawTitle);
  if (stripped && !stripped.trim().startsWith('<appshot')) {
    // [Channel] 档沿用 #3218 的渲染（本地化渠道前缀 + 剥离尾部群聊 UUID）；
    // Schedule/Heartbeat/Cron 走共享 localizer。
    const channelMatch = /^\[Channel\]\s*(.*)$/i.exec(stripped);
    if (channelMatch) {
      const t = languages[language];
      const name = channelMatch[1]
        .replace(/\s*·\s*(?:[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}|(?:oc|ou|chat|ch)_[\w-]+|(?=[a-z\d_-]*\d)[a-z\d_-]{24,}|\d{8,})$/i, '')
        .trim();
      return name ? `${t.automationPresentation.channel} · ${name}` : t.automationPresentation.channel;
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
  const parts = parseCronSessionTitle(title);
  return parts?.name ? { prefix: parts.prefix, name: parts.name } : null;
}

/** Display only: editing and stored-prefix detection must keep using the raw title. */
export function getLocalizedSessionTitle(title: string | null | undefined, language: Language): string {
  const displayTitle = getDisplaySessionTitle(title, language);
  const parts = splitCronSessionTitleParts(displayTitle);
  if (!parts || language === 'en') return displayTitle;
  const labels = languages[language].sidebar;
  // 本地化后的 zh 前缀是 [心跳]，英文章节只认 [heartbeat]：两种写法都要认出心跳类
  const isHeartbeat = parts.prefix.toLowerCase() === '[heartbeat]'
    || parts.prefix === labels.heartbeatSessionPrefix;
  const prefix = isHeartbeat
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
    hasPendingApproval,
    hasNeedsInput,
  } = args;

  // P1: Actionable live signals
  if (backgroundSession?.status === 'failed' || taskState?.status === 'error') {
    return PRESENTATION.error;
  }
  if (hasNeedsInput || hasPendingApproval) {
    return PRESENTATION.approval;
  }
  if (backgroundSession?.status === 'running') {
    return PRESENTATION.background;
  }
  if (runtime?.status === 'paused') {
    return PRESENTATION.paused;
  }
  if (
    taskState?.status === 'running' ||
    taskState?.status === 'queued' ||
    runtime?.status === 'running'
  ) {
    return PRESENTATION.live;
  }

  // P2: DB-persisted status survives restart
  // 只有真正出错才标红「出错」；interrupted/orphaned 只是"上次没跑完/进程没了"（常见于关 app），
  // 不是错误，降级为安静的「未完成」，别让一周前的历史会话全顶红吓人。
  if (sessionStatus === 'error') {
    return PRESENTATION.error;
  }
  if (sessionStatus === 'interrupted' || sessionStatus === 'orphaned') {
    return PRESENTATION.incomplete;
  }
  if (sessionStatus === 'running' || sessionStatus === 'queued' || sessionStatus === 'paused' || sessionStatus === 'cancelling') {
    return PRESENTATION.live;
  }
  if (sessionStatus === 'completed') {
    return PRESENTATION.done;
  }
  if (sessionStatus === 'cancelled') {
    return PRESENTATION.idle;
  }

  // P3: messageCount fallback for sessions without explicit status
  const hasHistory = typeof messageCount === 'number' && messageCount > 0;
  if (hasHistory) {
    if (
      typeof turnCount === 'number' &&
      turnCount > 0 &&
      messageCount <= turnCount
    ) {
      return PRESENTATION.incomplete;
    }
    return PRESENTATION.done;
  }

  const hasNoInMemoryRuntime = !runtime && !taskState && !backgroundSession;
  if (hasNoInMemoryRuntime) {
    return PRESENTATION.idle;
  }

  return PRESENTATION.done;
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
