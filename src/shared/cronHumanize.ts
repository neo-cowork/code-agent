// ============================================================================
// cronHumanize —— cron/every 调度 → 人话文案（host 自动化记录 + renderer 通知共用）。
// 只覆盖常见形态：每天|工作日|每周单天|每月 D 号 HH:MM、每 N 分钟、每 N 小时、每 N <unit>；
// 覆盖不了的返回 null，由调用方回退原 cron 表达式——宁缺毋滥，不瞎猜。
// 纯函数、零依赖，host 与 renderer 都可以 import。
// ============================================================================

export type CronHumanLang = 'zh' | 'en';

const WEEKDAYS = {
  zh: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  enShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
} as const;
const DAY_JOINER = { zh: '、', en: ', ' } as const;

/** "8" "30" → "08:30"；非数字或超界返回 null */
function parseClock(minute: string, hour: string): string | null {
  if (!/^\d{1,2}$/.test(minute) || !/^\d{1,2}$/.test(hour)) return null;
  const m = Number(minute);
  const h = Number(hour);
  if (m > 59 || h > 23) return null;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** 星期字段 → 人话；只认 `*`、`1-5`、逗号分隔的 0-6 单天，其余 null */
function describeDaysOfWeek(dayOfWeek: string, lang: CronHumanLang): string | null {
  const everyDay = { zh: '每天', en: 'every day' } as const;
  const weekdays = { zh: '工作日', en: 'Mon–Fri' } as const;
  if (dayOfWeek === '*') return everyDay[lang];
  if (dayOfWeek === '1-5') return weekdays[lang];
  if (!/^[0-6](,[0-6])*$/.test(dayOfWeek)) return null;
  const days = dayOfWeek.split(',').map(Number);
  const names = lang === 'zh' ? WEEKDAYS.zh : WEEKDAYS.enShort;
  return days.map((d) => names[d]).join(DAY_JOINER[lang]);
}

/**
 * 5 段 cron 表达式 → 人话；不认识的形态返回 null。
 * 覆盖：分钟步进（每 n 分钟）、小时步进（每 n 小时）、
 * `m h * * *`（每天）、`m h * * 1-5`（工作日）、`m h * * d`（每周单天）、`m h D * *`（每月 D 号）。
 * 模块内构件：生产消费方一律走 formatCronExpressionLabel（含回退），不单独导出。
 */
function humanizeCronExpression(expression: string, lang: CronHumanLang): string | null {
  const fields = expression.trim().split(/\s+/);
  if (fields.length === 6) {
    if (fields[0] !== '0') return null;
    fields.shift();
  }
  if (fields.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  if (month !== '*') return null;

  const minuteStep = /^\*\/(\d+)$/.exec(minute);
  if (minuteStep && hour === '*' && dayOfMonth === '*' && dayOfWeek === '*') {
    const n = Number(minuteStep[1]);
    if (n <= 0 || n > 59) return null;
    const everyMinutes = {
      zh: `每 ${n} 分钟`,
      en: n === 1 ? 'Every minute' : `Every ${n} minutes`,
    };
    return everyMinutes[lang];
  }

  // 窗口内按分钟步进：`*/N A-B * * <dow>`（如 */15 9-17 * * 1-5）
  const hourRange = /^(\d{1,2})-(\d{1,2})$/.exec(hour);
  if (minuteStep && hourRange && dayOfMonth === '*') {
    const n = Number(minuteStep[1]);
    const from = Number(hourRange[1]);
    const to = Number(hourRange[2]);
    const days = describeDaysOfWeek(dayOfWeek, lang);
    if (n <= 0 || n > 59 || from > to || to > 23 || !days) return null;
    const window = `${String(from).padStart(2, '0')}:00–${String(to).padStart(2, '0')}:59`;
    const windowed = {
      zh: `${days} ${window} 每 ${n} 分钟`,
      en: `Every ${n === 1 ? 'minute' : `${n} minutes`}, ${window}, ${days}`,
    };
    return windowed[lang];
  }

  const hourStep = /^\*\/(\d+)$/.exec(hour);
  if (hourStep && /^\d{1,2}$/.test(minute) && Number(minute) <= 59 && dayOfMonth === '*' && dayOfWeek === '*') {
    const n = Number(hourStep[1]);
    if (n <= 0 || n > 23) return null;
    const everyHours = {
      zh: `每 ${n} 小时`,
      en: n === 1 ? 'Every hour' : `Every ${n} hours`,
    };
    return everyHours[lang];
  }

  const clock = parseClock(minute, hour);
  if (!clock) return null;

  // 每月 D 号：`m h D * *`。D 超出 1-31、dayOfWeek 也有限制的（cron 语义变 OR）不猜。
  if (dayOfMonth !== '*') {
    if (dayOfWeek !== '*') return null;
    if (!/^\d{1,2}$/.test(dayOfMonth)) return null;
    const day = Number(dayOfMonth);
    if (day < 1 || day > 31) return null;
    const monthly = { zh: `每月 ${day} 号 ${clock}`, en: `Monthly on day ${day} at ${clock}` };
    return monthly[lang];
  }

  if (dayOfWeek === '*') {
    const daily = { zh: `每天 ${clock}`, en: `Daily at ${clock}` };
    return daily[lang];
  }
  if (dayOfWeek === '1-5') {
    const weekdays = { zh: `工作日 ${clock}`, en: `Weekdays at ${clock}` };
    return weekdays[lang];
  }
  if (/^[0-6]$/.test(dayOfWeek)) {
    const day = Number(dayOfWeek);
    const weekly = {
      zh: `每${WEEKDAYS.zh[day]} ${clock}`,
      en: `Weekly on ${WEEKDAYS.en[day]} at ${clock}`,
    };
    return weekly[lang];
  }
  return null;
}

const EVERY_UNIT_ZH: Record<string, { zh: string }> = {
  seconds: { zh: '秒' },
  minutes: { zh: '分钟' },
  hours: { zh: '小时' },
  days: { zh: '天' },
};

const EVERY_UNIT_EN: Record<string, [singular: string, plural: string]> = {
  seconds: ['second', 'seconds'],
  minutes: ['minute', 'minutes'],
  hours: ['hour', 'hours'],
  days: ['day', 'days'],
};

/** every 调度 → 人话（`每 3 小时` / `Every 3 hours`）；unit 未知时原样带上 */
export function humanizeEverySchedule(interval: number, unit: string, lang: CronHumanLang): string {
  if (lang === 'zh') {
    const every = { zh: `每 ${interval} ${EVERY_UNIT_ZH[unit]?.zh ?? unit}` };
    return every.zh;
  }
  const [singular, plural] = EVERY_UNIT_EN[unit] ?? [unit, unit];
  return interval === 1 ? `Every ${singular}` : `Every ${interval} ${plural}`;
}

/**
 * cron 表达式 → 展示标签：能翻译就说人话（不带时区后缀——"每天 08:17"与墙钟时间对应，
 * 时区只是执行侧细节）；翻译不了的复杂表达式回退「自定义时间 · 原表达式[ · 时区]」，
 * 宁可露出原文也不给出错误的猜测。
 */
export function formatCronExpressionLabel(
  expression: string,
  timezone: string | undefined,
  lang: CronHumanLang,
): string {
  const human = humanizeCronExpression(expression, lang);
  if (human) return human;
  const raw = timezone ? `${expression} · ${timezone}` : expression;
  const custom = { zh: `自定义时间 · ${raw}`, en: `Custom schedule · ${raw}` };
  return custom[lang];
}
