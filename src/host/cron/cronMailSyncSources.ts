// ============================================================================
// Which due-today items in a run with an unconfirmed mail read are confirmed by another source
// ----------------------------------------------------------------------------
// cronMailSyncGate keeps a due-today item as it is only when this run read it from somewhere other than
// the unconfirmed mailbox. An item counts as confirmed when all of these hold:
//   - it says nothing of mail;
//   - it contains the title of a calendar event or reminder this run actually got back (tool result
//     metadata), so an empty read or a sentence like "nothing on the calendar" confirms nothing;
//   - when it gives clock times, one of them is the start of that event (or the reminder's time): a
//     10:00-11:00 event titled with a place does not confirm an 11:00 contract signing at that place;
//   - the rest of its words (outside the title) share no three-character run with the subject of a
//     message listed from the unconfirmed mailbox (the cached contract mail cannot vouch for itself).
// ============================================================================

import { calendarSchema } from '../tools/modules/connectors/calendar.schema';
import { remindersSchema } from '../tools/modules/connectors/reminders.schema';

interface ConfirmingEntry {
  /** Normalized title. */
  title: string;
  /** Minutes after local midnight of the event's start, or of the reminder's due time (an end time confirms nothing). */
  minutes: number[];
}

/** What the run read besides the unconfirmed mailbox, and what that mailbox listed. */
export interface CronMailSyncSources {
  entries: ConfirmingEntry[];
  unconfirmedSubjects: string[];
}

const SOURCE_READS = [
  { tool: calendarSchema.name, action: 'list_events', key: 'events', times: ['startAtMs'] },
  { tool: remindersSchema.name, action: 'list_reminders', key: 'reminders', times: ['remindAtMs'] },
] as const;
/** Shorter titles would match too much unrelated text. */
const MIN_CONFIRMING_TITLE_LENGTH = 3;
/** A run of this many characters (with at least one letter) shared with an unconfirmed subject ties the item to that mail. */
const SHARED_WITH_MAIL_RUN = 3;
const MAIL_MARKER = /邮件|邮箱|来信|信件|收件箱|发件人|e-?mail|mail|inbox|@/i;

const normalizeForMatch = (text: string) => text.toLowerCase().replace(/\s+/g, '');

function localMinutes(ms: unknown): number | undefined {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return undefined;
  const date = new Date(ms);
  return date.getHours() * 60 + date.getMinutes();
}

/** Calendar events / reminders a successful read returned; nothing for any other tool call. */
export function readConfirmingEntries(tool: string, action: unknown, metadata: Record<string, unknown> | undefined): ConfirmingEntry[] {
  const read = SOURCE_READS.find((item) => item.tool === tool && item.action === action);
  const items = read ? metadata?.[read.key] : undefined;
  if (!read || !Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const record = (item ?? {}) as Record<string, unknown>;
    const title = normalizeForMatch(String(record.title ?? ''));
    if ([...title].length < MIN_CONFIRMING_TITLE_LENGTH) return [];
    const minutes = read.times.map((key) => localMinutes(record[key])).filter((value): value is number => value !== undefined);
    return [{ title, minutes }];
  });
}

/** Subjects of the messages a mail list returned (used for lists whose refresh was not confirmed). */
export function readListedSubjects(metadata: Record<string, unknown> | undefined): string[] {
  const messages = metadata?.messages;
  if (!Array.isArray(messages)) return [];
  return messages.map((message) => normalizeForMatch(String((message as { subject?: unknown } | null)?.subject ?? ''))).filter(Boolean);
}

/** Clock times an item gives: "11:00", "11：00", "下午3点", "3点半", "3pm". */
function itemMinutes(item: string): number[] {
  const out: number[] = [];
  const add = (hourText: string, minute: number, period: string) => {
    let hour = Number(hourText);
    if (/下午|晚上|傍晚|p/i.test(period) && hour < 12) hour += 12;
    if (/^a/i.test(period) && hour === 12) hour = 0;
    if (hour < 24 && minute < 60) out.push(hour * 60 + minute);
  };
  for (const match of item.matchAll(/(上午|早上|中午|下午|晚上|傍晚)?\s*(\d{1,2})\s*(?:[:：]\s*(\d{2})|点\s*(半|(\d{1,2})\s*分?)?)/g)) {
    add(match[2], match[3] ? Number(match[3]) : match[4] === '半' ? 30 : match[5] ? Number(match[5]) : 0, match[1] ?? '');
  }
  for (const match of item.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/gi)) add(match[1], match[2] ? Number(match[2]) : 0, match[3]);
  return out;
}

function sharesRunWith(text: string, subject: string): boolean {
  const chars = [...subject];
  for (let index = 0; index + SHARED_WITH_MAIL_RUN <= chars.length; index += 1) {
    const run = chars.slice(index, index + SHARED_WITH_MAIL_RUN).join('');
    if (/\p{L}/u.test(run) && text.includes(run)) return true;
  }
  return false;
}

/** The item is confirmed by a calendar event or reminder this run read (see the header for the rules). */
export function confirmedElsewhere(item: string, sources: CronMailSyncSources): boolean {
  if (MAIL_MARKER.test(item)) return false;
  const text = normalizeForMatch(item);
  const times = itemMinutes(item);
  return sources.entries.some((entry) => {
    if (!text.includes(entry.title)) return false;
    if (times.length > 0 && !times.some((minute) => entry.minutes.includes(minute))) return false;
    const rest = text.split(entry.title).join('\u0000');
    return !sources.unconfirmedSubjects.some((subject) => sharesRunWith(rest, subject));
  });
}
