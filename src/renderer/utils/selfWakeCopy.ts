// ============================================================================
// sleep_until / wake_on / wake_on_event 的用户说法：审批卡与步骤行共用。
// until 可能是绝对时间（ISO 8601）或 ISO 8601 时长（PT2H，宿主按自己的时钟换算）；
// 卡面和步骤行都不出原始串：绝对时间按本地 YYYY/MM/DD HH:mm，时长说成「2 小时」。
// ============================================================================

import type { ToolStepStatus } from '@shared/contract';
import type { Translations } from '../i18n';
import { formatDateTime } from './formatDateTime';

export const SELF_WAKE_TOOL_NAMES: ReadonlySet<string> = new Set(['sleep_until', 'wake_on', 'wake_on_event']);

const DURATION_RE = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i;

/** at = 本地时间点，in = 多久以后；认不出的写法（含只有秒数的时长）返回 undefined，调用方说不带时间的句子。 */
export function selfWakeWhen(until: unknown, t: Translations): { kind: 'at' | 'in'; text: string } | undefined {
  if (typeof until !== 'string' || !until.trim()) return undefined;
  const raw = until.trim();
  const match = DURATION_RE.exec(raw);
  if (match) {
    const units = t.toolStepHumanize.selfWakeDurationUnits;
    const parts = ([['day', match[1]], ['hour', match[2]], ['minute', match[3]]] as const)
      .map(([unit, value]) => ({ unit, n: Number(value ?? 0) }))
      .filter(({ n }) => n > 0)
      .map(({ unit, n }) => units[unit][n === 1 ? 'one' : 'other'].replace('{n}', String(n)));
    return parts.length > 0 ? { kind: 'in', text: parts.join(units.separator) } : undefined;
  }
  const ms = Date.parse(raw);
  // 合法时间的格式与界面语言无关（YYYY/MM/DD HH:mm），语言只影响非法值兜底，这里到不了。
  return Number.isNaN(ms) ? undefined : { kind: 'at', text: formatDateTime(ms, 'zh') };
}

/** 步骤行：设唤醒的请求 / 进行 / 完成 / 失败句，带上何时回来或等哪个自动化。 */
export function selfWakeStepSentence(
  name: string,
  args: Record<string, unknown> | undefined,
  t: Translations,
  status: ToolStepStatus,
): string {
  const copy = t.toolStepHumanize.selfWake[status];
  if (name === 'wake_on') return copy.job;
  if (name === 'wake_on_event') {
    const event = typeof args?.event === 'string' ? args.event.trim() : '';
    return event ? copy.event.replace('{event}', event) : copy.job;
  }
  const when = selfWakeWhen(args?.until, t);
  return when ? copy[when.kind].replace('{when}', when.text) : copy.time;
}
