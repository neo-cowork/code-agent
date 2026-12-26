// 从自然语言里读出「时段词 / 星期词」（每晚、每周五、工作日、nightly…），供添加自动化表单与
// 模板频率输入共用同一份词表。纯函数，不碰 LLM。词表刻意很小：不含中午/下午默认钟点。

import { SCHEDULE_MATCH_WORDS } from '../../../i18n/scheduleMatchWords';

export interface SchedulePeriodWords {
  freq?: 'weekdays' | 'weekly';
  /** cron day-of-week 0-6，0=周日（freq 为 weekly 时） */
  weekday?: string;
  /** HH:MM */
  time?: string;
  /** 命中并决定了 time 的原词（时段词或钟点原文），用于提示行 */
  matchedWord: string;
}

const EVENING_TIME = '22:00';
const MORNING_TIME = '09:00';

const PERIOD_PATTERNS: Array<{ re: RegExp; time: string }> = [
  { re: /每天晚上|每晚|每夜|晚上|夜里|nightly|every night|every evening/i, time: EVENING_TIME },
  { re: /每天早上|每早|早晨|every morning/i, time: MORNING_TIME },
];

const ZH_DIGITS: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const ZH_WEEKDAY: Record<string, string> = { 日: '0', 天: '0', 一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6' };
const WEEK_CLOCK_LEAD = /(?:周一\s*(?:到|至|-|~)\s*周?五|(?:周|星期|礼拜)[一二三四五六日天]|工作日|weekdays?|\bevery\s+(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)day)[\s,，的]*(?:(?:上午|早上|清晨|早晨|凌晨|中午|下午|午后|傍晚|晚上|夜里|早|晚)\s*)?$/i;
const EN_WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function clockNumber(raw: string): number | null {
  if (/^\d{1,2}$/.test(raw)) return Number(raw);
  if (raw.length === 1 && raw in ZH_DIGITS) return ZH_DIGITS[raw];
  if (/^[零〇][一二三四五六七八九]$/.test(raw)) return ZH_DIGITS[raw[1]];
  const parts = raw.split(SCHEDULE_MATCH_WORDS.zhTen);
  if (parts.length !== 2 || parts.some((part) => part.length > 1)) return null;
  return (parts[0] ? ZH_DIGITS[parts[0]] : 1) * 10 + (parts[1] ? ZH_DIGITS[parts[1]] : 0);
}

const pad = (n: number) => String(n).padStart(2, '0');

function readWeekday(text: string): Pick<SchedulePeriodWords, 'freq' | 'weekday'> {
  if (/周一\s*(?:到|至|-|~)\s*周?五|工作日|weekdays?\b/i.test(text)) return { freq: 'weekdays' };
  if (/周[一二三四五六日天]\s*(?:到|至|-|~)\s*周?[一二三四五六日天]/.test(text)) return {};
  const zh = text.match(/(?:周|星期|礼拜)([一二三四五六日天])/);
  if (zh) return { freq: 'weekly', weekday: ZH_WEEKDAY[zh[1]] };
  const en = text.toLowerCase().match(/\bevery\s+(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)day\b/);
  if (en) return { freq: 'weekly', weekday: String(EN_WEEKDAYS.indexOf(en[1].slice(0, 3))) };
  return {};
}

/** 显式钟点：HH:MM、8pm 总是生效；「8点」需要时段词、每天或紧邻星期词；星期任务中明确的分钟也可确定钟点，避免误读目标里的无关数字。 */
function readClock(text: string, allowBare: boolean, hasWeekday: boolean): { hour: number; minute: number; text: string; index: number; meridiem?: 'am' | 'pm' } | null {
  const colon = text.match(/(\d{1,2})\s*[:：]\s*(\d{2})/);
  if (colon) return { hour: Number(colon[1]), minute: Number(colon[2]), text: colon[0], index: colon.index ?? 0 };
  const ampm = text.match(/(\d{1,2})\s*([ap])\.?m\b\.?/i);
  if (ampm) return { hour: Number(ampm[1]), minute: 0, text: ampm[0], index: ampm.index ?? 0, meridiem: ampm[2].toLowerCase() === 'p' ? 'pm' : 'am' };
  if (!allowBare && !hasWeekday) return null;
  const clocks = /([零〇一二两三四五六七八九十]{1,3}|\d{1,2})\s*点(?:\s*(半|([一三])刻|([零〇一二两三四五六七八九十]{1,3}|\d{1,2})\s*分|(\d{1,2})))?/g;
  for (const zh of text.matchAll(clocks)) {
    const [, hours, phrase, quarters, minutes, digits] = zh;
    const explicitMinutes = phrase && !digits;
    if (!allowBare && !explicitMinutes && !WEEK_CLOCK_LEAD.test(text.slice(0, zh.index))) continue;
    const hour = clockNumber(hours);
    const minute = phrase === SCHEDULE_MATCH_WORDS.zhHalf ? 30
      : quarters ? ZH_DIGITS[quarters] * 15 : clockNumber(minutes ?? digits ?? '0');
    if (hour === null || minute === null || hour >= 24 || minute >= 60) continue;
    return { hour, minute, text: zh[0].trim(), index: zh.index };
  }
  return null;
}

export function parseSchedulePeriodWords(text: string): SchedulePeriodWords | null {
  if (!text.trim()) return null;
  let period: { word: string; time: string; index: number } | null = null;
  for (const { re, time } of PERIOD_PATTERNS) {
    const m = re.exec(text);
    if (m && (!period || m.index < period.index)) period = { word: m[0], time, index: m.index };
  }
  const week = readWeekday(text);
  const allowBare = period !== null || /每天|every day|daily|下午|傍晚|午后|中午/i.test(text);
  const clock = readClock(text, allowBare, Boolean(week.freq));

  let time: string | undefined;
  let word = period?.word ?? '';
  if (clock && clock.hour < 24 && clock.minute < 60) {
    let { hour } = clock;
    // 上下午只认紧挨钟点前面的那个词，文本别处的「下午/早上」不参与换算。
    const lead = text.slice(0, clock.index);
    const evening = /(?:每天晚上|每晚|每夜|晚上|夜里|晚|nightly|every night|every evening)\s*$/i.test(lead);
    const afternoon = /(?:下午|傍晚|午后)\s*$/.test(lead);
    const noon = /中午\s*$/.test(lead);
    if (clock.meridiem === 'pm' && hour < 12) hour += 12;
    else if (clock.meridiem === 'am' && hour === 12) hour = 0;
    else if (!clock.meridiem && evening && hour === 12) hour = 0;
    else if (!clock.meridiem && (evening || afternoon) && hour < 12) hour += 12;
    else if (!clock.meridiem && noon && hour < 6) hour += 12;
    time = `${pad(hour)}:${pad(clock.minute)}`;
    word = clock.text;
  } else if (period) {
    time = period.time;
  }

  if (!time && !week.freq) return null;
  return { ...week, ...(time ? { time } : {}), matchedWord: word };
}
