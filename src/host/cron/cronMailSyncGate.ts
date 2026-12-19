// ============================================================================
// Cron mail sync gate — a run that read Mac Mail's local copy without a confirmed refresh
// ----------------------------------------------------------------------------
// The mail tool refreshes Mail before list_messages and records the outcome as metadata.mailSync.
// When the last list of some mailbox in the run came after a refresh that was not confirmed (Mail
// failed it: 'failed'; Mail took it but the inbox on this Mac has nothing recent: 'stale'; or Mail
// took it but its sync log shows no fetch of the inbox from the server, or the account offline: 'unconfirmed'), the host
// (not the model) treats what was read as possibly out of date: tasks with urgency criteria do not
// interrupt, must_today drops to can_wait, and a plain sentence opens the summary and the pushed text.
// Item lines and headings the model labelled as due today are rewritten too (summary, full report,
// pushed text; the review card reads the summary): the label becomes "can wait" with a check-first
// note and the item is quoted as what was written, unless the item contains the title of a calendar
// event or reminder this run actually read and does not mention mail. The run itself still completes.
// ============================================================================

import type { Message } from '../../shared/contract/message';
import type { AgentAction } from '../../shared/contract/cron';
import { normalizePersonalSkillIds } from '../../shared/cronPersonalSkills';
import { createLogger } from '../services/infra/logger';
import { calendarSchema } from '../tools/modules/connectors/calendar.schema';
import { remindersSchema } from '../tools/modules/connectors/reminders.schema';
import {
  CRON_MAIL_SYNC_CAPPED_HEADING,
  CRON_MAIL_SYNC_CAPPED_HEADING_EN,
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX,
  CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN,
  CRON_MAIL_SYNC_FAILED_NOTICE,
  CRON_MAIL_SYNC_FAILED_NOTICE_EN,
  CRON_MAIL_SYNC_STALE_NOTICE,
  CRON_MAIL_SYNC_STALE_NOTICE_EN,
  CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
  CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN,
  resolveCronReplyLanguage,
} from './cronAgentPrompt';
import type { CronAgentActionResult } from './cronNormalizers';
import { sanitizePushBody } from './cronResultDelivery';

const logger = createLogger('CronMailSyncGate');

const URGENCY_HEADER_LINE = /^\s*urgency\s*:/i;
const MUST_TODAY_HEADER_LINE = /^(\s*urgency\s*:\s*)must_today(\s*)$/gim;
/** A labelled line: optional list marker and bold, a short label without digits, a colon, the item. */
const LABELLED_LINE = /^([^\S\r\n]*(?:[-*•][^\S\r\n]+|\d{1,2}[.、)][^\S\r\n]*)?)(?:\*\*|__)?([^:：\r\n\d]{1,24}?)(?:\*\*|__)?[^\S\r\n]*[:：](?:\*\*|__)?[^\S\r\n]*(\S.*)$/gm;
/** A line that is only a label: a markdown heading, a bold label, or a label with a colon and nothing after. */
const LABEL_ONLY_LINES = [
  /^([^\S\r\n]*#{1,6}[^\S\r\n]*)(?:\*\*|__)?([^:：\r\n\d*_#]{1,24}?)(?:\*\*|__)?[^\S\r\n]*[:：]?[^\S\r\n]*$/,
  /^([^\S\r\n]*(?:[-*•][^\S\r\n]+)?)(?:\*\*|__)([^:：\r\n\d*_#]{1,24}?)(?:\*\*|__)[^\S\r\n]*[:：]?[^\S\r\n]*$/,
  /^([^\S\r\n]*(?:[-*•][^\S\r\n]+)?)([^:：\r\n\d*_#]{1,24}?)[^\S\r\n]*[:：][^\S\r\n]*$/,
];
/** A list item under a heading: its marker, then the item. */
const LIST_ITEM_LINE = /^([^\S\r\n]*(?:[-*•]|\d{1,2}[.、)])[^\S\r\n]+)(\S.*)$/;
/** The item mentions mail, the source that is not confirmed. */
const MAIL_MARKER = /邮件|邮箱|来信|信件|收件箱|发件人|e-?mail|mail|inbox|@/i;

/**
 * Reads other than mail that confirm an item: the titles of the calendar events and reminders this run
 * actually got back (tool result metadata). An empty read, or a mere mention of the calendar, confirms nothing.
 */
const SOURCE_READS = [
  { tool: calendarSchema.name, action: 'list_events', key: 'events' },
  { tool: remindersSchema.name, action: 'list_reminders', key: 'reminders' },
] as const;
/** Shorter titles would match too much unrelated text. */
const MIN_CONFIRMING_TITLE_LENGTH = 3;

const normalizeForMatch = (text: string) => text.toLowerCase().replace(/\s+/g, '');

function readTitles(metadata: Record<string, unknown> | undefined, key: string): string[] {
  const items = metadata?.[key];
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => normalizeForMatch(String((item as { title?: unknown } | null)?.title ?? '')))
    .filter((title) => [...title].length >= MIN_CONFIRMING_TITLE_LENGTH);
}

/**
 * Labels that put an item at must-do-today: the prompt's own "今日必办" / "Must do today", and the same
 * idea in other words ("今天必须处理", "Due today", "紧急"). Anything ambiguous is handled as due today.
 */
function isMustTodayLabel(label: string): boolean {
  const text = label.replace(/[*_\s]+/g, ' ').trim().toLowerCase();
  if (/^(?:紧急|urgent|asap)$/.test(text)) return true;
  return /今天|今日|今晚|当天|today|tonight/.test(text)
    && /必|须|需|待办|待处理|要办|要处理|要做|紧急|must|need|due|have to|urgent|asap|action/.test(text);
}

const isChineseLabel = (label: string) => /[\u4e00-\u9fff]/.test(label);

/** The item contains the title of a calendar event or reminder this run read, and says nothing of mail. */
function confirmedElsewhere(item: string, confirmedTitles: ReadonlySet<string>): boolean {
  if (MAIL_MARKER.test(item)) return false;
  const text = normalizeForMatch(item);
  return [...confirmedTitles].some((title) => text.includes(title));
}

const cappedItem = (item: string, chinese: boolean) => (chinese
  ? `${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX}「${item.trim()}」`
  : `${CRON_MAIL_SYNC_CAPPED_ITEM_PREFIX_EN}"${item.trim()}"`);

/**
 * A due-today heading ("## 今日必办") and the list items under it: if any item is confirmed by a calendar
 * event or reminder read this run, the heading stays and only the other items are capped one by one;
 * otherwise the heading itself is relabelled and the items under it read as that note.
 */
function capMustTodaySections(lines: string[], confirmedTitles: ReadonlySet<string>): string[] {
  const out = [...lines];
  for (let index = 0; index < out.length; index += 1) {
    const heading = LABEL_ONLY_LINES.map((pattern) => out[index].match(pattern)).find(Boolean);
    if (!heading || !isMustTodayLabel(heading[2])) continue;
    const chinese = isChineseLabel(heading[2]);
    let end = index + 1;
    while (end < out.length && LIST_ITEM_LINE.test(out[end])) end += 1;
    const items = out.slice(index + 1, end).map((line) => line.match(LIST_ITEM_LINE) as RegExpMatchArray);
    if (!items.some((item) => confirmedElsewhere(item[2], confirmedTitles))) {
      out[index] = `${heading[1]}${chinese ? CRON_MAIL_SYNC_CAPPED_HEADING : CRON_MAIL_SYNC_CAPPED_HEADING_EN}`;
    } else {
      items.forEach((item, offset) => {
        if (!confirmedElsewhere(item[2], confirmedTitles)) out[index + 1 + offset] = `${item[1]}${cappedItem(item[2], chinese)}`;
      });
    }
    index = end - 1;
  }
  return out;
}

/**
 * The cap also covers each due-today item and heading: it is relabelled "can wait", with a note that it
 * may come from an email no longer in the inbox and should be checked first, and the item is quoted as
 * what was written, so it no longer reads as something to act on now. Items confirmed by a calendar
 * event or reminder read this run keep their tier.
 */
function capMustTodayItems(text: string, confirmedTitles: ReadonlySet<string>): string {
  const items = text.replace(LABELLED_LINE, (line: string, lead: string, label: string, item: string) => {
    if (!isMustTodayLabel(label) || confirmedElsewhere(item, confirmedTitles)) return line;
    return `${lead}${cappedItem(item, isChineseLabel(label))}`;
  });
  return capMustTodaySections(items.split('\n'), confirmedTitles).join('\n');
}

/**
 * Why a run's mail read is not confirmed fresh: Mail failed the refresh; or took it but its inbox has
 * nothing recent; or took it but did not fetch the inbox from the server (or has the account offline).
 */
type CronMailSyncState = 'failed' | 'stale' | 'unconfirmed';

/** A run whose mail read is not confirmed, and the calendar event / reminder titles it read fine. */
interface CronMailSyncRead {
  state: CronMailSyncState;
  confirmedTitles: ReadonlySet<string>;
}

function syncState(sync: object): CronMailSyncState | undefined {
  const { ok, failures } = sync as { ok?: unknown; failures?: unknown };
  if (ok !== false) return undefined;
  const reasons = Array.isArray(failures) ? failures.map((failure) => (failure as { reason?: unknown })?.reason) : [];
  if (reasons.length === 0 || !reasons.every((reason) => reason === 'stale' || reason === 'offline' || reason === 'not_fetched')) return 'failed';
  return reasons.every((reason) => reason === 'stale') ? 'stale' : 'unconfirmed';
}

/**
 * For each mailbox (account + folder) the run listed, the latest successful list decides; 'failed'
 * outranks 'unconfirmed', which outranks 'stale'. Also collects the calendar event / reminder titles read.
 */
export function cronRunReadStaleMail(messages: readonly Pick<Message, 'role' | 'toolCalls' | 'toolResults'>[]): CronMailSyncRead | undefined {
  const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const call of message.toolCalls ?? []) calls.set(call.id, { name: call.name, args: call.arguments ?? {} });
  }
  const stateByMailbox = new Map<string, CronMailSyncState | undefined>();
  const confirmedTitles = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'tool') continue;
    for (const result of message.toolResults ?? []) {
      if (!result.success) continue;
      const call = calls.get(result.toolCallId);
      for (const read of SOURCE_READS) {
        if (call?.name !== read.tool || call.args.action !== read.action) continue;
        for (const title of readTitles(result.metadata, read.key)) confirmedTitles.add(title);
      }
      const sync = result.metadata?.mailSync;
      if (typeof sync !== 'object' || sync === null) continue;
      const key = call
        ? JSON.stringify([String(call.args.account ?? '').trim(), String(call.args.mailbox ?? '').trim()])
        : result.toolCallId;
      stateByMailbox.set(key, syncState(sync));
    }
  }
  const states = [...stateByMailbox.values()];
  const state = (['failed', 'unconfirmed', 'stale'] as const).find((item) => states.includes(item));
  return state ? { state, confirmedTitles } : undefined;
}

function noticeFor(prompt: string, state: CronMailSyncState): string {
  const en = resolveCronReplyLanguage(prompt) === 'en';
  if (state === 'stale') return en ? CRON_MAIL_SYNC_STALE_NOTICE_EN : CRON_MAIL_SYNC_STALE_NOTICE;
  if (state === 'unconfirmed') return en ? CRON_MAIL_SYNC_UNCONFIRMED_NOTICE_EN : CRON_MAIL_SYNC_UNCONFIRMED_NOTICE;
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
  mailSync: CronMailSyncRead | undefined,
  isExternalWatch: boolean,
): boolean {
  return Boolean(mailSync) && !isExternalWatch && Boolean(action.urgencyCriteria?.trim());
}

/** The notice goes first; a leading urgency header stays the first line so it is still read as the header. */
function withNotice(summary: string | undefined, notice: string, confirmedTitles: ReadonlySet<string>): string {
  const text = capMustTodayItems(summary?.replace(MUST_TODAY_HEADER_LINE, '$1can_wait$2') ?? '', confirmedTitles).trim();
  if (!text) return notice;
  const [first, ...rest] = text.split(/\r?\n/);
  return URGENCY_HEADER_LINE.test(first) ? [first, notice, ...rest].join('\n') : `${notice}\n${text}`;
}

/** Add the warning to a sendable body, keeping personal-skill digests tagged for delivery. */
export function withCronMailSyncPushNotice(
  finalAssistantText: string,
  { prompt, allowedPersonalSkillIds }: Pick<AgentAction, 'prompt' | 'allowedPersonalSkillIds'>,
  mailSync: CronMailSyncRead,
): string {
  const personalSkillPush = Boolean(normalizePersonalSkillIds(allowedPersonalSkillIds)?.length);
  const body = sanitizePushBody(finalAssistantText, personalSkillPush);
  if (body === null) return finalAssistantText;
  if (!body) return '';
  const warnedBody = `${noticeFor(prompt, mailSync.state)}\n\n${capMustTodayItems(body, mailSync.confirmedTitles)}`;
  return personalSkillPush ? `<cron_summary>\n${warnedBody}\n</cron_summary>` : warnedBody;
}

export function applyCronMailSyncGate<T extends CronAgentActionResult>(
  result: T,
  mailSync: CronMailSyncRead | undefined,
  prompt: string,
  jobId: string,
): T {
  if (!mailSync) return result;
  const { state, confirmedTitles } = mailSync;
  const notice = noticeFor(prompt, state);
  const digest = result.digest ?? { artifacts: [] };
  logger.warn('Cron run read Mail without a confirmed sync; summary warned and must_today capped', {
    jobId,
    mailSync: state,
    urgency: result.urgency ?? null,
  });
  return {
    ...result,
    urgency: result.urgency === 'must_today' ? 'can_wait' : result.urgency,
    digest: {
      ...digest,
      summary: withNotice(digest.summary, notice, confirmedTitles),
      ...(digest.fullSummary !== undefined ? { fullSummary: withNotice(digest.fullSummary, notice, confirmedTitles) } : {}),
    },
    mailSyncFailed: true,
    ...(state === 'stale' ? { mailSyncStale: true as const } : {}),
    ...(state === 'unconfirmed' ? { mailSyncUnconfirmed: true as const } : {}),
  };
}
