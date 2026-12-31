// ============================================================================
// Source days — 把材料里的“周四”“12 月 15 日前”算成具体哪几天
//
// 周报写“12 月 15 日前完成”，会上说“周四才能导完”，对不对得上要先知道周四是哪天。
// 让模型自己算，算漏了就把真冲突写成“材料没说是否一致”，或者把对得上的两处报成冲突。
// 这里只做日历算术：说不准是哪天的一律返回 undefined，不猜。
// ============================================================================

export type DateMeaning = 'inclusive' | 'before' | 'earliest' | 'tentative';

/** 从 1970-01-01 起的天数，两头都含。 */
export interface DayRange {
  from: number;
  to: number;
  /** 写的是周几时，算出来的那一天 */
  resolved?: string;
}

const DAY_MS = 86_400_000;
export const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const EN_WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const ZH_WEEKDAYS = '一二三四五六日';

const dayNumber = (year: number, month: number, day: number): number => Date.UTC(year, month - 1, day) / DAY_MS;
export const isoDay = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
/** 周一是 0。1970-01-01 是周四。 */
const weekdayOf = (day: number): number => (day + 3) % 7;
export const weekdayName = (day: number, locale: 'zh' | 'en'): string => (
  locale === 'zh' ? `周${ZH_WEEKDAYS[weekdayOf(day)]}` : new Date(day * DAY_MS).toLocaleDateString('en', { weekday: 'long', timeZone: 'UTC' }));

/** 材料自己的日期：题目里写的，写了一段时间就取最后一天。 */
export function documentDay(text: string): number | undefined {
  const title = text.split(/\r?\n/).find((line) => line.trim()) ?? '';
  const written = [...title.matchAll(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/gu)].at(-1);
  return written && dayNumber(Number(written[1]), Number(written[2]), Number(written[3]));
}

function calendarDay(written: string, base: number): number | undefined {
  const full = /(\d{4})\s*[-年]\s*(\d{1,2})\s*[-月]\s*(\d{1,2})/u.exec(written);
  if (full) return dayNumber(Number(full[1]), Number(full[2]), Number(full[3]));
  const zh = /(\d{1,2})\s*[-月]\s*(\d{1,2})/u.exec(written);
  const en = /\b([a-z]{3})[a-z]*\.?\s+(\d{1,2})/iu.exec(written);
  const month = zh ? Number(zh[1]) : EN_MONTHS.indexOf(en?.[1].toLowerCase() ?? '') + 1;
  const day = Number(zh?.[2] ?? en?.[2]);
  if (!month || !day || month > 12 || day > 31) return undefined;
  // 没写年份，取离材料日期最近的那一年：12 月的会上说“1 月 5 日”是下一年。
  const year = Number(isoDay(base).slice(0, 4));
  return [year - 1, year, year + 1].map((candidate) => dayNumber(candidate, month, day))
    .reduce((best, candidate) => (Math.abs(candidate - base) < Math.abs(best - base) ? candidate : best));
}

function weekday(written: string, base: number): number | undefined {
  const zh = /(下|本|这)?(?:周|星期|礼拜)([一二三四五六日天])/u.exec(written);
  const target = zh ? ZH_WEEKDAYS.indexOf(zh[2].replace('天', '日')) : EN_WEEKDAYS.indexOf(written.slice(0, 3).toLowerCase());
  if (target < 0) return undefined;
  const monday = base - weekdayOf(base);
  if (zh?.[1]) return monday + target + (zh[1] === '下' ? 7 : 0);
  // 只说周几，指开会以后最近的那一个；会就是那天开的，说不准是今天还是下周。
  const ahead = (target - weekdayOf(base) + 7) % 7;
  return ahead > 0 ? base + ahead : undefined;
}

/** 一个日期加上它的限定词，允许的是哪几天。暂定的日子还会变，不拿来比。 */
export function dayRange(written: string, meaning: DateMeaning | null, base: number): DayRange | undefined {
  const calendar = calendarDay(written, base);
  const day = calendar ?? weekday(written, base);
  if (day === undefined || meaning === 'tentative') return undefined;
  return {
    from: meaning === 'before' || meaning === 'inclusive' ? -Infinity : day,
    to: meaning === 'earliest' ? Infinity : meaning === 'before' ? day - 1 : day,
    ...(calendar === undefined ? { resolved: isoDay(day) } : {}),
  };
}

export const daysOverlap = (left: DayRange, right: DayRange): boolean => Math.max(left.from, right.from) <= Math.min(left.to, right.to);

const WRITTEN_WEEKDAY = `(?<![/、至到~～—–=-]\\s?)(?:下|本|这)?(?:周|星期|礼拜)[一二三四五六日天]|(?<!=\\s?)\\b(?:${EN_WEEKDAYS.join('|')})(?:s|nes|rs|ur)?(?:day)?\\b`;
/** “周三 10-12 点”是钟点，不是 10 月 12 日。 */
const WRITTEN_DAY = `(?:\\d{4}\\s*[-年]\\s*)?\\d{1,2}\\s*[-月]\\s*\\d{1,2}(?!\\d|\\s*(?:[:：点时人条个份天项]|[ap]m\\b))(?:\\s*[日号])?|\\b(?:${EN_MONTHS.join('|')})[a-z]*\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)`;
/** 周几和日期紧挨着写、说的是同一天的几种样子：“周二（12-15）”“周四才能导完（2026-12-17）”“Tue, Dec 15”“12 月 15 日（周二）”。 */
const DAY_PAIRS = [
  `(?<weekday>${WRITTEN_WEEKDAY})[^\\s，,。.；;、（()）|为日]{0,8}\\s*[（(]\\s*(?:最早|即|约)?\\s*(?<day>${WRITTEN_DAY})\\s*(?=[）)])`,
  `(?<weekday>${WRITTEN_WEEKDAY})[*_]*,?\\s*(?<day>${WRITTEN_DAY})`,
  `(?<day>${WRITTEN_DAY})[*_]*\\s*[（(]\\s*(?<weekday>${WRITTEN_WEEKDAY})\\s*(?=[）),，；;])`,
  `(?<day>${WRITTEN_DAY})[*_]*\\s*(?<weekday>${WRITTEN_WEEKDAY})(?=[，,。.；;、（()）|*_“”"]|\\s(?!\\s*[=\\d])|$)`,
].map((pattern) => new RegExp(pattern, 'giu'));

export interface MisnamedDay {
  weekday: string;
  day: string;
  /** 那一天其实是周几 */
  actual: string;
  /** 从材料日期往后数，这个周几是哪天；材料就是那天写的，说不准 */
  meant?: string;
}

/** 写在一起、说的是同一天，可是那天不是那个周几。只看日历，不管材料说的是哪天。 */
export function misnamedDays(text: string, base: number): MisnamedDay[] {
  return DAY_PAIRS.flatMap((pattern) => [...text.matchAll(pattern)]).flatMap(({ groups }) => {
    const { weekday: name = '', day: written = '' } = groups ?? {};
    const day = calendarDay(written, base);
    const target = weekday(name, base);
    if (day === undefined || weekdayOf(day) === weekdayOf(target ?? base)) return [];
    return [{ weekday: name, day: written.trim(), actual: weekdayName(day, 'zh'), ...(target === undefined ? {} : { meant: isoDay(target) }) }];
  });
}
