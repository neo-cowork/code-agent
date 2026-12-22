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
//   - apart from that title it only has everyday words for when, attending and where it was read
//     ("10:00 到…开会（日历）", "meeting at … (calendar), about 2 hours from now"): the entry has to
//     support the action itself, so a calendar entry named after a place does not vouch for "sign the
//     contract there", with or without a time.
// ============================================================================

import { calendarSchema } from '../tools/modules/connectors/calendar.schema';
import { remindersSchema } from '../tools/modules/connectors/reminders.schema';

interface ConfirmingEntry {
  /** Normalized title. */
  title: string;
  /** Minutes after local midnight of the event's start, or of the reminder's due time (an end time confirms nothing). */
  minutes: number[];
}

/** The calendar events and reminders the run read besides the unconfirmed mailbox. */
export interface CronMailSyncSources {
  entries: ConfirmingEntry[];
}

const SOURCE_READS = [
  { tool: calendarSchema.name, action: 'list_events', key: 'events', times: ['startAtMs'] },
  { tool: remindersSchema.name, action: 'list_reminders', key: 'reminders', times: ['remindAtMs'] },
] as const;
/** Shorter titles would match too much unrelated text. */
const MIN_CONFIRMING_TITLE_LENGTH = 3;
/**
 * Words an item about a calendar event or reminder may add without saying anything the entry does not:
 * when (today, 10 点半, about 2 hours from now), attending (到/参加/meeting at) and the source tag.
 * Chinese ones are removed as substrings, longest first; English ones as whole words.
 */
const ZH_FILLERS = [
  '提醒事项', '今天', '今日', '今晚', '明天', '上午', '下午', '中午', '早上', '晚上', '傍晚', '凌晨', '小时', '分钟',
  '之前', '以前', '之后', '以后', '开始', '结束', '准时', '按时', '记得', '参加', '出席', '开会', '会议', '日历',
  '日程', '提醒', '事项', '安排', '下班', '上班', '当天', '届时', '前', '后', '点', '分', '半', '到', '去', '在',
  '有', '的', '和', '与', '约',
];
const EN_FILLERS = new Set([
  'a', 'an', 'the', 'at', 'in', 'on', 'to', 'for', 'of', 'with', 'from', 'by', 'until', 'till', 'and', 'or', 'is',
  'are', 'be', 'you', 'your', 'there', 'today', 'tonight', 'this', 'morning', 'afternoon', 'evening', 'noon', 'now',
  'about', 'around', 'hour', 'hours', 'minute', 'minutes', 'min', 'mins', 'later', 'soon', 'start', 'starts',
  'starting', 'begin', 'begins', 'end', 'ends', 'meeting', 'meet', 'attend', 'join', 'event', 'calendar', 'reminder',
  'reminders', 'due', 'scheduled', 'appointment', 'am', 'pm',
]);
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

/** An English word, with a possessive or contraction kept on it ("today's"). */
const ENGLISH_WORD = /[a-z]+(?:['’][a-z]+)*/g;

/** Whether the item says anything besides the entry's title and everyday words (digits and punctuation never count). */
function saysMoreThan(item: string, title: string): boolean {
  // The title was matched with whitespace removed; allow any whitespace between its characters here.
  const titlePattern = new RegExp([...title].map((char) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'g');
  const rest = item.toLowerCase().replace(titlePattern, ' ');
  const english = (rest.match(ENGLISH_WORD) ?? []).filter((word) => !EN_FILLERS.has(word.replace(/['’]s$/, '')));
  if (english.length > 0) return true;
  let chinese = rest.replace(ENGLISH_WORD, ' ');
  for (const filler of ZH_FILLERS) chinese = chinese.split(filler).join(' ');
  return /\p{L}/u.test(chinese);
}

/** The item is confirmed by a calendar event or reminder this run read (see the header for the rules). */
export function confirmedElsewhere(item: string, sources: CronMailSyncSources): boolean {
  if (MAIL_MARKER.test(item)) return false;
  const text = normalizeForMatch(item);
  const times = itemMinutes(item);
  return sources.entries.some((entry) => {
    if (!text.includes(entry.title)) return false;
    if (times.length > 0 && !times.some((minute) => entry.minutes.includes(minute))) return false;
    return !saysMoreThan(item, entry.title);
  });
}
