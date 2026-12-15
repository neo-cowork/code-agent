// ============================================================================
// Native connector intent matching — single source of truth shared by host
// tool preloading and renderer schedule confirmation precheck.
// ============================================================================

export type NativeConnectorIntentId = 'reminders' | 'mail' | 'calendar';

// Intent regex rules (issue #322): English words require \b boundaries and
// common context words require explicit app/action phrasing to avoid false hits.
const NATIVE_CONNECTOR_INTENT_RES: ReadonlyArray<readonly [NativeConnectorIntentId, RegExp]> = [
  ['reminders', /提醒(?:事项|我)?|待办|\breminders?\b|\bto-?do\b|\bremind\s+me\b/i],
  ['mail', /邮件|邮箱|草稿|收件箱|发件箱|信箱|\be-?mails?\b|\bmail\b|\bdraft\b|\binbox(?:es)?\b|\bmailbox(?:es)?\b/i],
  ['calendar', /日程|日历|\bcalendar\b|\bschedule\s+(?:a|an|the)\s+(?:meeting|event)\b/i],
];

// Recurrence is only a loose scheduling exposure signal. Existing reminder reads
// and edits must keep their connector tools; foreground cannot discover them later.
const REMINDER_MANAGEMENT_INTENT_RE = /查看|查询|查找|列出|显示|修改|更改|调整|改到|改成|删除|取消|完成|推迟|提前|\b(?:show|list|view|read|find|search|get|update|edit|change|move|reschedule|delete|remove|cancel|complete|check)\b/i;

// In a scheduled task, "提醒我" / "remind me" requests a task notification rather than
// reading or editing the Reminders app. Require an actual reminder entity or a
// management verb applied directly to a reminder (not e.g. "查看邮箱...并提醒我").
const REMINDER_ENTITY_RE = /提醒事项|待办|的提醒(?!我)|\breminders?\b|\bto-?do\b/i;
const DIRECT_REMINDER_VERB_RE = /(?:查看|查询|查找|列出|显示|修改|更改|调整|删除|取消|完成|推迟|提前)[^，。,.;；\n]{0,12}提醒(?!我)|提醒(?!我)[^，。,.;；\n]{0,6}(?:改到|改成|修改|更改|调整|删除|取消|完成|推迟|提前)/i;

function isScheduleReminderManagementIntent(text: string): boolean {
  return (REMINDER_ENTITY_RE.test(text) && REMINDER_MANAGEMENT_INTENT_RE.test(text))
    || DIRECT_REMINDER_VERB_RE.test(text);
}

export function explicitNativeConnectorIntent(
  text: string,
  isScheduleTask = false,
): NativeConnectorIntentId[] {
  return NATIVE_CONNECTOR_INTENT_RES
    .filter(([id, re]) => re.test(text)
      && !(id === 'reminders' && isScheduleTask && !isScheduleReminderManagementIntent(text)))
    .map(([id]) => id);
}
