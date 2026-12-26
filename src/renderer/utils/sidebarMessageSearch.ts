import { parseCronSessionTitle } from '@shared/cronSessionTitle';
import { ASK_USER_QUESTION_UNANSWERED_PREFIX } from '@shared/contract/askUserQuestion';
import { hideReceiptUrgency } from '@shared/cronReceiptPresentation';
import { extractUserRequest, stripSystemReminderBlocks } from '@shared/utils/turnScaffold';
import type { CrossSessionSearchResultItem } from '@shared/ipc/types';
import { languages, defaultLanguage, type Language } from '../i18n';
import { SIDEBAR_MESSAGE_SEARCH_COPY } from '../i18n/sidebarUtilsCopy';
import { isInternalBackgroundDispatchPrompt } from './userBubbleSanitizer';

const INTERNAL_TOOL_PROMPT_PATTERNS = [
  /<system-reminder>/i,
  /<\/system-reminder>/i,
  /<user_request>/i,
  /<tool_result>/i,
  /\[system\s+reminder\]/i,
  /\b(?:You are an? (?:AI|helpful|autonomous)|CRITICAL:|IMPORTANT:\s*You MUST|DO NOT reveal|protocol tool|tool_call_id|__INTERACTIVE_TEST__)\b/i,
  /\b(?:Use the [`'"]?(?:Read|Write|Edit|Bash|Glob|Grep|delegate_task|spawn_agent|task_create|task_update)[`'"]? tool|Call [`'"]?(?:Read|Write|Edit|Bash|delegate_task)[`'"]?)\b/i,
];

/** 判断跨会话搜索命中的片段是否为内部工具指令/系统脚手架，避免露出给用户（NEO-042）。 */
export function isInternalSearchResultItem(item: CrossSessionSearchResultItem): boolean {
  const raw = item.snippet.replace(/\*\*/g, '').trim();
  if (!raw) return true;
  if (item.role === 'user' && isInternalBackgroundDispatchPrompt(raw)) return true;
  if (INTERNAL_TOOL_PROMPT_PATTERNS.some((pattern) => pattern.test(raw))) return true;
  return false;
}

export type SidebarSearchScope = 'current-project' | 'all';

export interface SidebarSearchSession {
  id: string;
  projectId?: string | null;
  workingDirectory?: string | null;
}

export interface SidebarMessageSearchHit {
  sessionId: string;
  messageId?: string;
  messageIndex?: number;
  turnNumber?: number;
  snippet: string;
  messagePositionLabel: string;
  role: CrossSessionSearchResultItem['role'];
  timestamp: number;
  matchOffset?: number;
  matchCount: number;
  relevance: number;
}

export interface SidebarMessageSearchHitGroup {
  sessionId: string;
  bestHit: SidebarMessageSearchHit;
  hits: SidebarMessageSearchHit[];
  totalHitCount: number;
}

/** Keep match offsets and navigation bound to the original message. */
export function displaySearchSnippet(item: CrossSessionSearchResultItem, language: Language): string {
  const rawText = item.snippet.replace(/\*\*/g, '');
  const text = item.role === 'user'
    ? extractUserRequest(stripSystemReminderBlocks(rawText))
    : stripSystemReminderBlocks(rawText);
  const copy = languages[language];
  if (item.role === 'tool' && text.trimStart().startsWith(ASK_USER_QUESTION_UNANSWERED_PREFIX)) {
    return copy.deliveryExperience.questionUnavailable;
  }
  if (!parseCronSessionTitle(item.sessionTitle ?? '')) return text;
  // The host appends this machine instruction to the scheduled user prompt.
  if (item.role === 'user' && /摘要的第一行可以标注紧急程度，格式为 urgency: must_today\|can_wait\|fyi/.test(text)) {
    return copy.cronRunRecord.kindLabel;
  }
  if (item.role !== 'assistant') return text;
  // Search windows can begin or end inside a block. Keep the surrounding prose.
  return hideReceiptUrgency(text.replace(/<\/?cron_(?:summary|alert|snapshot)>/gi, '\n'))
    || copy.cronRunRecord.kindLabel;
}

export function stripSearchHighlightMarkers(snippet: string): string {
  return snippet.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

export interface SidebarMessageSearchHitPrefixes {
  messageHitPrefix: string;
  toolHitPrefix: string;
}

export function formatSidebarMessageSearchHitLabel(
  hit: SidebarMessageSearchHit,
  prefixes: SidebarMessageSearchHitPrefixes,
): string {
  const prefix = hit.role === 'tool' ? prefixes.toolHitPrefix : prefixes.messageHitPrefix;
  return `${prefix} · ${hit.snippet}`;
}

export function formatSidebarMessageSearchHitMeta(
  hit: SidebarMessageSearchHit,
  now = Date.now(),
  language: Language = defaultLanguage,
): string {
  const items = [hit.messagePositionLabel];
  const relativeTime = formatRelativeTimestamp(hit.timestamp, now, language);
  if (relativeTime) {
    items.push(relativeTime);
  }
  return items.join(' · ');
}

function formatRelativeTimestamp(timestamp: number, now: number, language: Language): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const diff = now - timestamp;
  if (!Number.isFinite(diff) || diff < 0) return '';
  const minutes = Math.floor(diff / (1000 * 60));
  const hours = Math.floor(diff / (1000 * 60 * 60));
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const copy = SIDEBAR_MESSAGE_SEARCH_COPY[language];

  if (minutes < 1) return copy.justNow;
  if (minutes < 60) return copy.minutesAgo(minutes);
  if (hours < 24) return copy.hoursAgo(hours);
  if (days < 7) return copy.daysAgo(days);
  if (days < 30) return copy.weeksAgo(Math.floor(days / 7));
  return copy.monthsAgo(Math.floor(days / 30));
}

function formatMessagePositionLabel(
  messageIndex: number | undefined,
  turnNumber: number | undefined,
  language: Language,
): string {
  const copy = SIDEBAR_MESSAGE_SEARCH_COPY[language];
  if (typeof turnNumber === 'number' && turnNumber > 0) {
    return copy.turnNumber(turnNumber);
  }
  if (typeof messageIndex !== 'number' || messageIndex < 0) {
    return copy.messageFallback;
  }
  return copy.messageAt(messageIndex + 1);
}

function getProjectSearchKey(session: SidebarSearchSession | undefined): string | null {
  const projectId = session?.projectId?.trim();
  if (projectId) {
    return `project:${projectId}`;
  }

  const workingDirectory = session?.workingDirectory?.trim();
  return workingDirectory ? `workspace:${workingDirectory}` : null;
}

export function getCurrentProjectSearchSessionIds(
  sessions: SidebarSearchSession[],
  currentSessionId: string | null | undefined,
): Set<string> {
  const current = sessions.find((session) => session.id === currentSessionId);
  const currentKey = getProjectSearchKey(current);
  if (!currentKey) {
    return new Set();
  }

  return new Set(
    sessions
      .filter((session) => getProjectSearchKey(session) === currentKey)
      .map((session) => session.id),
  );
}

export function resolveSidebarSearchScope(
  requestedScope: SidebarSearchScope,
  currentProjectSessionIds: Set<string>,
): SidebarSearchScope {
  if (requestedScope === 'current-project' && currentProjectSessionIds.size === 0) {
    return 'all';
  }
  return requestedScope;
}

function normalizeSidebarMessageSearchHit(
  result: CrossSessionSearchResultItem,
  language: Language,
): SidebarMessageSearchHit {
  return {
    sessionId: result.sessionId,
    messageId: result.messageId,
    messageIndex: result.messageIndex,
    turnNumber: result.turnNumber,
    snippet: stripSearchHighlightMarkers(displaySearchSnippet(result, language)),
    messagePositionLabel: formatMessagePositionLabel(result.messageIndex, result.turnNumber, language),
    role: result.role,
    timestamp: result.timestamp,
    matchOffset: result.matchOffset,
    matchCount: result.matchCount,
    relevance: result.relevance,
  };
}

function compareSidebarMessageSearchHits(
  left: SidebarMessageSearchHit,
  right: SidebarMessageSearchHit,
): number {
  if (left.relevance !== right.relevance) {
    return right.relevance - left.relevance;
  }
  if ((left.role === 'tool') !== (right.role === 'tool')) {
    return left.role === 'tool' ? 1 : -1;
  }
  return right.timestamp - left.timestamp;
}

export function buildSidebarMessageSearchHitGroups(
  results: CrossSessionSearchResultItem[],
  allowedSessionIds?: Set<string>,
  limitPerSession = 3,
  language: Language = defaultLanguage,
): Record<string, SidebarMessageSearchHitGroup> {
  const grouped: Record<string, SidebarMessageSearchHit[]> = {};

  for (const result of results) {
    if (allowedSessionIds && !allowedSessionIds.has(result.sessionId)) {
      continue;
    }
    if (isInternalSearchResultItem(result)) {
      continue;
    }

    grouped[result.sessionId] ??= [];
    grouped[result.sessionId].push(normalizeSidebarMessageSearchHit(result, language));
  }

  return Object.fromEntries(
    Object.entries(grouped).map(([sessionId, hits]) => {
      const sortedHits = hits
        .sort(compareSidebarMessageSearchHits)
        .slice(0, Math.max(1, limitPerSession));
      return [sessionId, {
        sessionId,
        bestHit: sortedHits[0],
        hits: sortedHits,
        totalHitCount: hits.length,
      }];
    }),
  );
}

export function buildSidebarMessageSearchHitMap(
  results: CrossSessionSearchResultItem[],
  allowedSessionIds?: Set<string>,
  language: Language = defaultLanguage,
): Record<string, SidebarMessageSearchHit> {
  return Object.fromEntries(
    Object.entries(buildSidebarMessageSearchHitGroups(results, allowedSessionIds, 1, language))
      .map(([sessionId, group]) => [sessionId, group.bestHit]),
  );
}
