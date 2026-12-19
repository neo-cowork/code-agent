// ============================================================================
// Cron mail sync gate — a run that read Mac Mail's local copy without a confirmed refresh
// ----------------------------------------------------------------------------
// The mail tool refreshes Mail before list_messages and records the outcome as metadata.mailSync.
// When the last list of some mailbox in the run came after a refresh that was not confirmed (Mail
// failed it: 'failed'; or Mail took it but the inbox on this Mac has nothing recent: 'stale'), the
// host (not the model) treats what was read as possibly out of date: tasks with urgency criteria do
// not interrupt, must_today drops to can_wait (the run, and every must-do-today item line about mail),
// and a plain sentence opens the summary and the pushed text. The run itself still completes.
// ============================================================================

import type { Message } from '../../shared/contract/message';
import type { AgentAction } from '../../shared/contract/cron';
import { normalizePersonalSkillIds } from '../../shared/cronPersonalSkills';
import { createLogger } from '../services/infra/logger';
import {
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX,
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN,
  CRON_MAIL_SYNC_FAILED_NOTICE,
  CRON_MAIL_SYNC_FAILED_NOTICE_EN,
  CRON_MAIL_SYNC_STALE_NOTICE,
  CRON_MAIL_SYNC_STALE_NOTICE_EN,
  resolveCronReplyLanguage,
} from './cronAgentPrompt';
import type { CronAgentActionResult } from './cronNormalizers';
import { sanitizePushBody } from './cronResultDelivery';

const logger = createLogger('CronMailSyncGate');

const URGENCY_HEADER_LINE = /^\s*urgency\s*:/i;
const MUST_TODAY_HEADER_LINE = /^(\s*urgency\s*:\s*)must_today(\s*)$/gim;
/** An item line the model marked must-do-today with the item prefixes cronAgentPrompt asks for. */
const MUST_TODAY_ITEM_LINE = /^([^\S\r\n]*(?:[-*][^\S\r\n]+)?)(今日必办|must do today)[^\S\r\n]*[:：][^\S\r\n]*(.*)$/gim;
/** The item is about mail (the unconfirmed source), not about a calendar event or another source that was read fine. */
const MAIL_ITEM = /邮件|邮箱|来信|信件|收件箱|发件人|e-?mail|mail|inbox|@/i;

/**
 * The cap also covers each item: a due-today item taken from the unconfirmed mailbox is shown as what
 * the email says, to be checked before anything is treated as due. Items from other sources keep their tier.
 */
function capMustTodayItems(text: string): string {
  return text.replace(MUST_TODAY_ITEM_LINE, (line: string, lead: string, label: string, item: string) => {
    if (!MAIL_ITEM.test(item)) return line;
    return `${lead}${/^must do today$/i.test(label) ? CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN : CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}${item}`;
  });
}

/** Why a run's mail read is not confirmed fresh: Mail failed the refresh, or took it but its inbox has nothing recent. */
type CronMailSyncState = 'failed' | 'stale';

function syncState(sync: object): CronMailSyncState | undefined {
  const { ok, failures } = sync as { ok?: unknown; failures?: unknown };
  if (ok !== false) return undefined;
  const reasons = Array.isArray(failures) ? failures.map((failure) => (failure as { reason?: unknown })?.reason) : [];
  return reasons.length > 0 && reasons.every((reason) => reason === 'stale') ? 'stale' : 'failed';
}

/** For each mailbox (account + folder) the run listed, the latest successful list decides; 'failed' outranks 'stale'. */
export function cronRunReadStaleMail(messages: readonly Pick<Message, 'role' | 'toolCalls' | 'toolResults'>[]): CronMailSyncState | undefined {
  const callArgs = new Map<string, Record<string, unknown>>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) callArgs.set(call.id, call.arguments ?? {});
  }
  const stateByMailbox = new Map<string, CronMailSyncState | undefined>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      const sync = result.metadata?.mailSync;
      if (!result.success || typeof sync !== 'object' || sync === null) continue;
      const args = callArgs.get(result.toolCallId);
      const key = args
        ? JSON.stringify([String(args.account ?? '').trim(), String(args.mailbox ?? '').trim()])
        : result.toolCallId;
      stateByMailbox.set(key, syncState(sync));
    }
  }
  const states = [...stateByMailbox.values()];
  return states.includes('failed') ? 'failed' : states.includes('stale') ? 'stale' : undefined;
}

function noticeFor(prompt: string, state: CronMailSyncState): string {
  const en = resolveCronReplyLanguage(prompt) === 'en';
  if (state === 'stale') return en ? CRON_MAIL_SYNC_STALE_NOTICE_EN : CRON_MAIL_SYNC_STALE_NOTICE;
  return en ? CRON_MAIL_SYNC_FAILED_NOTICE_EN : CRON_MAIL_SYNC_FAILED_NOTICE;
}

/**
 * Tasks with urgency criteria only interrupt for must_today: an out-of-date read never qualifies.
 * This holds whenever urgency criteria are set, also when notifyWhen is set as well (a notifyWhen
 * alert drawn from an out-of-date read does not interrupt either). External-watch rounds are left
 * alone: they ignore urgency criteria, and a held alert would turn the round into a skipped one that
 * never reaches the review list.
 */
export function cronMailSyncHoldsAlert(
  action: { urgencyCriteria?: string },
  mailSync: CronMailSyncState | undefined,
  isExternalWatch: boolean,
): boolean {
  return Boolean(mailSync) && !isExternalWatch && Boolean(action.urgencyCriteria?.trim());
}

/** The notice goes first; a leading urgency header stays the first line so it is still read as the header. */
function withNotice(summary: string | undefined, notice: string): string {
  const text = capMustTodayItems(summary?.replace(MUST_TODAY_HEADER_LINE, '$1can_wait$2') ?? '').trim();
  if (!text) return notice;
  const [first, ...rest] = text.split(/\r?\n/);
  return URGENCY_HEADER_LINE.test(first) ? [first, notice, ...rest].join('\n') : `${notice}\n${text}`;
}

/** Add the warning to a sendable body, keeping personal-skill digests tagged for delivery. */
export function withCronMailSyncPushNotice(
  finalAssistantText: string,
  { prompt, allowedPersonalSkillIds }: Pick<AgentAction, 'prompt' | 'allowedPersonalSkillIds'>,
  mailSync: CronMailSyncState,
): string {
  const personalSkillPush = Boolean(normalizePersonalSkillIds(allowedPersonalSkillIds)?.length);
  const body = sanitizePushBody(finalAssistantText, personalSkillPush);
  if (body === null) return finalAssistantText;
  if (!body) return '';
  const warnedBody = `${noticeFor(prompt, mailSync)}\n\n${capMustTodayItems(body)}`;
  return personalSkillPush ? `<cron_summary>\n${warnedBody}\n</cron_summary>` : warnedBody;
}

export function applyCronMailSyncGate<T extends CronAgentActionResult>(
  result: T,
  mailSync: CronMailSyncState | undefined,
  prompt: string,
  jobId: string,
): T {
  if (!mailSync) return result;
  const notice = noticeFor(prompt, mailSync);
  const digest = result.digest ?? { artifacts: [] };
  logger.warn('Cron run read Mail without a confirmed sync; summary warned and must_today capped', {
    jobId,
    mailSync,
    urgency: result.urgency ?? null,
  });
  return {
    ...result,
    urgency: result.urgency === 'must_today' ? 'can_wait' : result.urgency,
    digest: {
      ...digest,
      summary: withNotice(digest.summary, notice),
      ...(digest.fullSummary !== undefined ? { fullSummary: withNotice(digest.fullSummary, notice) } : {}),
    },
    mailSyncFailed: true,
    ...(mailSync === 'stale' ? { mailSyncStale: true as const } : {}),
  };
}
