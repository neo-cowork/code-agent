import { CRON_SOURCE_CHAT_CONTEXT, MAILBOX_FORWARD } from '../../shared/constants';
import { normalizePersonalSkillIds } from '../../shared/cronPersonalSkills';
import type { AgentAction, CronJobAction, CronJobDefinition, CronMailForwardRoute } from '../../shared/contract/cron';
import type { Message } from '../../shared/contract/message';
import { cronSourceSessionIdFromDefinition } from '../../shared/cronWriteScope';
import { cronSourceChatContextCopy } from '../../shared/i18n/cronSourceChatContext';
import { getAuthService } from '../services/auth/authService';
import { getDatabase } from '../services/core/databaseService';
import { createLogger } from '../services/infra/logger';
import { resolveCronReplyLanguage } from './cronAgentPrompt';
import type { CronAgentActionResult } from './cronNormalizers';
import { sanitizePushBody } from './cronResultDelivery';

const logger = createLogger('CronSourceChatContext');

const URGENCY_HEADER_LINE = /^\s*urgency\s*:/i;
const SOURCE_CONVERSATION_CLOSE_TAG = /<\/\s*source_conversation\s*>/gi;
const SOURCE_CONVERSATION_OPEN_TAG = /<\s*source_conversation\b[^>]*>/gi;

export type CronSourceChatPromptContext =
  | { kind: 'live'; excerpt: string }
  | { kind: 'unavailable' };

function currentOwnerUserId(): string | null {
  try {
    return getAuthService().getCurrentUser()?.id ?? null;
  } catch {
    return null;
  }
}

function escapeSourceConversationTags(text: string): string {
  return text
    .replace(SOURCE_CONVERSATION_CLOSE_TAG, '&lt;/source_conversation&gt;')
    .replace(SOURCE_CONVERSATION_OPEN_TAG, '&lt;source_conversation&gt;');
}

function capChars(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return text.slice(0, Math.max(0, maxChars));
  return `${text.slice(0, maxChars - 1)}…`;
}

function isEligibleSourceMessage(message: Message): boolean {
  if (message.role !== 'user' && message.role !== 'assistant') return false;
  if (message.visibility === 'rewound') return false;
  if (message.source === 'automation') return false;
  if (message.isMeta === true) return false;
  if (message.compaction) return false;
  const meta = message.metadata as Record<string, unknown> | undefined;
  if (meta?.source === 'automation' || meta?.automation || meta?.isMeta === true || meta?.compacted) return false;
  if ((message as { compacted?: unknown }).compacted) return false;
  return typeof message.content === 'string' && message.content.trim().length > 0;
}

function formatBoundedExcerpt(messages: readonly Message[]): string {
  const recent = messages.filter(isEligibleSourceMessage).slice(-CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES);
  if (recent.length === 0) return '';

  const formatted = recent.map((message) => {
    const roleLabel = message.role === 'user' ? 'User' : 'Assistant';
    const body = capChars(escapeSourceConversationTags(message.content.trim()), CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGE_CHARS);
    return `${roleLabel}: ${body}`;
  });

  const selectedReversed: string[] = [];
  let totalChars = 0;
  for (let i = formatted.length - 1; i >= 0; i -= 1) {
    const line = formatted[i];
    const separator = selectedReversed.length > 0 ? 1 : 0;
    if (totalChars + separator + line.length > CRON_SOURCE_CHAT_CONTEXT.MAX_TOTAL_CHARS) {
      if (selectedReversed.length === 0) {
        selectedReversed.push(capChars(line, CRON_SOURCE_CHAT_CONTEXT.MAX_TOTAL_CHARS));
      }
      break;
    }
    selectedReversed.push(line);
    totalChars += separator + line.length;
  }

  return selectedReversed.reverse().join('\n');
}

export function loadCronSourceChatContext(
  definition: Pick<CronJobDefinition, 'id' | 'metadata' | 'action'>,
  action: CronJobAction,
  mailForward?: CronMailForwardRoute,
): CronSourceChatPromptContext | undefined {
  if (mailForward) return undefined;
  const sourceSessionId = cronSourceSessionIdFromDefinition(definition, action);
  if (!sourceSessionId) return undefined;

  // Availability is a `sessions`-row-only, owner-scoped lookup: no messages JOIN/COUNT over the
  // source history. A miss (no row, or another owner's row), an archived/deleted row, or a failed
  // read means unavailable; there is no fallback to getSession or any message-loading API.
  let session: ReturnType<ReturnType<typeof getDatabase>['getOwnedSessionRow']>;
  try {
    session = getDatabase().getOwnedSessionRow(sourceSessionId, currentOwnerUserId());
  } catch (error) {
    logger.warn('Could not read source session row for cron context; treating source chat as unavailable', {
      jobId: definition.id,
      sourceSessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return { kind: 'unavailable' };
  }

  if (!session || session.isArchived || session.isDeleted) {
    return { kind: 'unavailable' };
  }

  let messages: Message[];
  try {
    messages = getDatabase().getRecentConversationalMessages(sourceSessionId, CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES);
  } catch (error) {
    logger.warn('Could not read messages from source session for cron context', {
      jobId: definition.id,
      sourceSessionId,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }

  const excerpt = formatBoundedExcerpt(messages);
  return excerpt ? { kind: 'live', excerpt } : undefined;
}

/**
 * Whether a scheduled routine uses read-only source-chat context and therefore
 * must not persist execution receipts back into the source conversation.
 */
export function isReadOnlySourceChatCronRoutine(
  definition: Pick<CronJobDefinition, 'runsOn' | 'metadata' | 'action'>,
  resultRecord?: Record<string, unknown>,
): boolean {
  if (definition.runsOn === 'cloud') return false;
  if (definition.action.type !== 'agent') return false;
  if (definition.metadata?.[MAILBOX_FORWARD.JOB_METADATA_KEY]) return false;
  if (!cronSourceSessionIdFromDefinition(definition)) return false;
  if (definition.metadata?.createdVia === 'slash_schedule') return true;
  const ctxSource = definition.action.context?.sourceSessionId;
  if (typeof ctxSource === 'string' && ctxSource.trim().length > 0) return true;
  return resultRecord?.sourceChatContextReadOnly === true;
}

export function sourceChatUnavailableNoticeFor(prompt: string): string {
  return cronSourceChatContextCopy[resolveCronReplyLanguage(prompt)].unavailableNotice;
}

export function hasSourceChatUnavailableNotice(text: string, prompt: string): boolean {
  const lang = resolveCronReplyLanguage(prompt);
  const marker = cronSourceChatContextCopy[lang].unavailableMarker;
  return lang === 'en'
    ? text.toLowerCase().includes(marker.toLowerCase())
    : text.includes(marker);
}

function prependNoticePreservingUrgency(
  text: string | undefined,
  notice: string,
  prompt: string,
  separator: string,
): string {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return notice;
  if (hasSourceChatUnavailableNotice(trimmed, prompt)) return trimmed;
  const [first, ...rest] = trimmed.split(/\r?\n/);
  return URGENCY_HEADER_LINE.test(first)
    ? [first, notice, ...rest].join('\n')
    : `${notice}${separator}${trimmed}`;
}

export function withCronSourceChatUnavailablePushNotice(
  text: string,
  { prompt, allowedPersonalSkillIds }: Pick<AgentAction, 'prompt' | 'allowedPersonalSkillIds'>,
): string {
  const notice = sourceChatUnavailableNoticeFor(prompt);
  const personalSkillPush = Boolean(normalizePersonalSkillIds(allowedPersonalSkillIds)?.length);
  const body = sanitizePushBody(text, personalSkillPush);
  if (body === null) return text;
  const warnedBody = prependNoticePreservingUrgency(body, notice, prompt, '\n\n');
  return personalSkillPush ? `<cron_summary>\n${warnedBody}\n</cron_summary>` : warnedBody;
}

export function applyCronSourceChatUnavailableGate<T extends CronAgentActionResult>(
  result: T,
  unavailable: boolean,
  prompt: string,
  jobId: string,
): T {
  if (!unavailable) return result;
  const notice = sourceChatUnavailableNoticeFor(prompt);
  const digest = result.digest ?? { artifacts: [] };
  logger.info('Cron source conversation is unavailable; applying deterministic notice', { jobId });
  return {
    ...result,
    digest: {
      ...digest,
      summary: prependNoticePreservingUrgency(digest.summary, notice, prompt, '\n'),
      ...(digest.fullSummary !== undefined
        ? { fullSummary: prependNoticePreservingUrgency(digest.fullSummary, notice, prompt, '\n') }
        : {}),
    },
  };
}
