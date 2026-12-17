// ============================================================================
// Native connector intent matching — single regex table shared by host tool
// exposure and the renderer schedule confirm card precheck. Two entry points:
//   - explicitNativeConnectorIntent: host tool exposure (foreground allowlist +
//     deferred preload, including scheduled runs). Loose on purpose: a missed
//     connector means TOOL_DISABLED_FOR_RUN, so it keeps the original rule.
//   - explicitSchedulePrecheckConnectorIntent: confirm card "will use" rows only.
//     Stricter so the card does not warn about connectors the task never reads.
// ============================================================================

export type NativeConnectorIntentId = 'reminders' | 'mail' | 'calendar';

// Intent regex rules (issue #322): English words require \b boundaries and
// common context words require explicit app/action phrasing to avoid false hits.
const NATIVE_CONNECTOR_INTENT_RES: ReadonlyArray<readonly [NativeConnectorIntentId, RegExp]> = [
  ['reminders', /提醒(?:事项|我)?|待办|\breminders?\b|\bto-?do\b|\bremind\s+me\b/i],
  ['mail', /邮件|邮箱|草稿|收件箱|发件箱|信箱|\be-?mails?\b|\bmail\b|\bdraft\b|\binbox(?:es)?\b|\bmailbox(?:es)?\b/i],
  ['calendar', /日程|日历|\bcalendar\b|\bschedule\s+(?:a|an|the)\s+(?:meeting|event)\b/i],
];

const CLAUSE_SPLIT_RE = /[，。,.;；\n]+/;

// In a scheduled task, bare "草稿" / "draft" commonly names local document drafts
// (e.g. "项目文件夹里的合同草稿", "contract draft in the project folder"). Require
// an explicit mail cue or a reply draft. Saving a draft alone is ambiguous.
const SCHEDULE_MAIL_INTENT_RE = /邮件|邮箱|草稿箱|收件箱|发件箱|信箱|回复草稿|\be-?mails?\b|\bmail\b|\binbox(?:es)?\b|\bmailbox(?:es)?\b|\b(?:reply\s+draft|draft\s+reply)\b/i;

const REMINDER_READ_VERB_RE = /查看|查询|查找|列出|显示|\b(?:show|list|view|read|find|search|get|check)\b/i;
const REMINDER_MUTATE_VERB_RE = /修改|更改|调整|改到|改成|删除|取消|完成|推迟|提前|\b(?:update|edit|change|move|reschedule|delete|remove|cancel|complete)\b/i;
// Recurrence is only a loose scheduling exposure signal. Existing reminder reads
// and edits must keep their connector tools; foreground cannot discover them later.
const REMINDER_MANAGEMENT_INTENT_RE = /查看|查询|查找|列出|显示|修改|更改|调整|改到|改成|删除|取消|完成|推迟|提前|\b(?:show|list|view|read|find|search|get|update|edit|change|move|reschedule|delete|remove|cancel|complete|check)\b/i;

// In a scheduled task, "提醒我" / "remind me" requests a task notification rather than
// reading or editing the Reminders app. Require a strong reminder entity or a
// management verb applied directly to a reminder within the same clause.
const STRONG_REMINDER_ENTITY_RE = /提醒事项|的提醒(?!我)|\breminders?\b/i;
const DIRECT_REMINDER_VERB_RE = /(?:查看|查询|查找|列出|显示|修改|更改|调整|删除|取消|完成|推迟|提前)[^，。,.;；\n]{0,12}提醒(?!我)|提醒(?!我)[^，。,.;；\n]{0,6}(?:改到|改成|修改|更改|调整|删除|取消|完成|推迟|提前)/i;

// "待办" / "to-do" can refer to the Reminders app OR action items extracted from
// emails/documents/meetings (e.g. "列出邮件正文中的待办问题"). Exclude non-app
// compounds and content-sourced extractions; for read/list verbs require an
// owned/list-scoped Reminders phrasing.
const TODO_ENTITY_RE = /待办|\bto-?do\b/i;
const NON_APP_TODO_RE = /待办(?:问题|议题|需求|审批|工单|单据|缺陷|异常|风险|案件|合同|客户|订单|评论|批注|注释)|\bto-?do\s+(?:questions?|issues?|problems?|tickets?|approvals?|comments?|annotations?|markers?)\b/i;
const CONTENT_SOURCED_TODO_RE = /(?:邮件|邮箱|信件|正文|合同|文档|文件|文件夹|报告|纪要|笔记|消息|聊天|对话|群聊|项目|表格|代码|仓库|网页|页面|文章|材料|里面|其中|文中)[^，。,.;；\n]{0,10}待办|\b(?:e-?mails?|mail|messages?|contracts?|docs?|documents?|files?|folders?|reports?|meetings?|notes?|chats?|pages?)\s+to-?do\b|\bto-?do(?:\s+items?)?\s+(?:in|from|inside|within|of)\s+(?:the\s+|these\s+|those\s+|new\s+|my\s+)?(?:e-?mails?|mail|messages?|bod(?:y|ies)|threads?|contracts?|docs?|documents?|files?|folders?|reports?|meetings?|notes?|chats?|pages?|code|repos?)\b/i;
const OWNED_TODO_RE = /(?:我的|今天|今日|明天|本周|每周|每天|每日|每月|所有|全部)[^，。,.;；\n]{0,4}待办|待办(?:清单|列表)|\b(?:my|daily|weekly|monthly|today'?s)\s+(?:[\w-]+\s+){0,2}to-?do\b|\bto-?do\s+lists?\b/i;

function isTodoReminderClause(clause: string): boolean {
  if (!TODO_ENTITY_RE.test(clause)) return false;
  if (NON_APP_TODO_RE.test(clause) || CONTENT_SOURCED_TODO_RE.test(clause)) return false;
  if (REMINDER_MUTATE_VERB_RE.test(clause)) return true;
  return REMINDER_READ_VERB_RE.test(clause) && OWNED_TODO_RE.test(clause);
}

function isScheduleReminderManagementIntent(text: string): boolean {
  return text.split(CLAUSE_SPLIT_RE).some((clause) => (
    DIRECT_REMINDER_VERB_RE.test(clause)
    || (STRONG_REMINDER_ENTITY_RE.test(clause) && REMINDER_MANAGEMENT_INTENT_RE.test(clause))
    || isTodoReminderClause(clause)
  ));
}

export function explicitNativeConnectorIntent(
  text: string,
  isScheduleTask: boolean,
): NativeConnectorIntentId[] {
  return NATIVE_CONNECTOR_INTENT_RES
    .filter(([id, re]) => re.test(text)
      && !(id === 'reminders' && isScheduleTask && !REMINDER_MANAGEMENT_INTENT_RE.test(text)))
    .map(([id]) => id);
}

export function explicitSchedulePrecheckConnectorIntent(text: string): NativeConnectorIntentId[] {
  return NATIVE_CONNECTOR_INTENT_RES
    .filter(([id, re]) => {
      if (!re.test(text)) return false;
      if (id === 'reminders') return isScheduleReminderManagementIntent(text);
      if (id === 'mail') return SCHEDULE_MAIL_INTENT_RE.test(text);
      return true;
    })
    .map(([id]) => id);
}
