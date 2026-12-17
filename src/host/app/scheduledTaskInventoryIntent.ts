import { isScheduleTaskChatIntent } from './scheduleTaskChatIntent';

// A cadence alone can be a creation request. Without a schedule noun, only
// recognize ownership questions about what runs, not arbitrary possessions.
const ROLE_RUN_QUERY = /名下(?:现在|目前)?(?:都|还)?(?:正在|在)?(?:跑|执行|运行)(?:着|了)?(?:什么|哪些|多少)(?:个?任务)?[呢吗呀？?！!。\s]*$/;
const INVENTORY_SUBJECT = /定时任务|自动化任务|周期任务|例行任务|计划任务|自动化(?=清单|列表|[呢吗？?。\s]*$)|\b(?:(?:scheduled|recurring|automation)\s+(?:tasks?|jobs?)|automations|routines)\b/i;
const INVENTORY_LOOKUP = /查看|查询|查一下|看看|列出|列一下|显示|\b(?:list|show|view|find)\b/i;
const INVENTORY_QUESTION = /哪些|有什么|多少|几个|有没有|清单|列表|下次|\b(?:which|how many|do i have|next run|inventory|what(?:'s| is| are)? (?:my|our|the current))\b/i;
const NON_INVENTORY = /怎么|如何|怎样|为什么|是什么|什么是|解释|故障|日志|报错|新建|新增|创建|添加|删除|删掉|修改|更改|调整|改到|改成|改一下|重命名|取消|恢复|(?:暂停|启用|停用|关闭|开启)(?!的|中|了的|状态|任务列表)|\b(?:how (?:do|can|to)|why|explain|logs?|error|create|add|delete|remove|edit|modify|update|cancel|pause|disable|enable|stop|resume|rename|reschedule)\b/i;

// Creation verbs/frames whose task payload often includes lookup/display verbs
// (e.g. "设一个定时任务…查一下天气", "Set up a scheduled task to show me the news").
const SCHEDULE_CREATION_RE =
  /(?:设(?:立|定|成|为|一?个)|设置(?:一?个|定时|自动化|周期|例行|计划)|建(?:立|成|一?个)|定(?:成|为|一?个)|加一?个|安排|配置(?:一?个|定时|自动化|周期|例行|计划)|配一?个|(?:做|弄|搞)一?个|提醒我|帮我(?:设|定|建|配)|用(?:定时|自动化|周期|例行|计划)任务)|\b(?:set\s+up|set\s+(?:a|an)|schedule\s+(?:a|an|this|it|one|me)|make\s+(?:a|an|this|it|me)|configure\s+(?:a|an)|build\s+(?:a|an)|remind\s+me|(?:want|need)\s+(?:a|an)\s+(?:(?:scheduled|recurring|automation)\s+)?(?:task|job|routine)|new\s+(?:(?:scheduled|recurring|automation)\s+)?(?:task|job|routine)|(?:tasks?|jobs?|automations?|routines?)\s+(?:to|that(?:\s+will)?)\s+(?:list|show|view|find))\b/i;

// Recurring cadence or concrete schedule time/date anchors. Adjectival filters
// ("每天的定时任务", "my daily scheduled tasks") and "next run"/"下次" stay eligible.
const SCHEDULE_CADENCE_OR_TIME_RE =
  /(?:每天|每日|每晚|每早|每晨|每小时|每年|工作日|每周[一二三四五六日天末]|每周(?![一二三四五六日天末])|每个?(?:周末|月|工作日|星期[一二三四五六日天]|星期(?![一二三四五六日天])|礼拜[一二三四五六日天]|礼拜(?![一二三四五六日天])))(?!的)|每隔\s*(?:(?:[一二两三四五六七八九十半\d]+\s*(?:个)?)?(?:分钟|小时|天|日|周|星期|礼拜|月|年))|每\s*(?:\d+|[一二两三四五六七八九十半]+)\s*(?:个)?(?:分钟|小时|天|周|星期|礼拜|月)|(?:明天|明日|明早|明晚|后天|后日|大后天|今晚|今夜|今早|今晨|下个?(?:周|星期|礼拜|月))|(?<!每)(?:\d{4}\s*年\s*)?(?:\d{1,2}|[一二三四五六七八九十]+)\s*月\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*[日号]|(?:\d+|[一二两三四五六七八九十半]+)\s*(?:个)?(?:分钟|小时|天)后|(?:早上|上午|中午|下午|晚上|晚间|凌晨)|(?:\d{1,2}\s*点|(?:[二三四五六七八九十两]|十[一二])\s*点)|\b\d{1,2}:\d{2}\b|\b(?:every\s+(?:day|week|month|weekday|night|morning|evening|hour|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|every\s+\d+\s*(?:minutes?|hours?|days?|weeks?|months?)|(?:daily|weekly|monthly|hourly)(?!\s+(?:(?:scheduled|recurring|automation)\s+)?(?:tasks?|jobs?|automations?|routines?)\b)|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{1,2}\s*(?:am|pm)|tomorrow|tonight|next\s+(?:week|month|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)|in\s+\d+\s*(?:minutes?|hours?|days?))\b/i;

function isScheduledTaskInventoryIntent(text: string): boolean {
  if (NON_INVENTORY.test(text) || SCHEDULE_CREATION_RE.test(text)) return false;
  if (ROLE_RUN_QUERY.test(text) || /\blist_scheduled_tasks\b/i.test(text)) return true;

  const subject = INVENTORY_SUBJECT.exec(text);
  if (!subject) return false;
  const prefix = text.slice(0, subject.index);
  if (/\bas\s+an?\s*$/i.test(prefix)) return false;
  const lookup = INVENTORY_LOOKUP.exec(text);
  const question = INVENTORY_QUESTION.exec(text);
  if (!SCHEDULE_CADENCE_OR_TIME_RE.test(text)) return Boolean(lookup || question);

  // A time can qualify the task noun or a question about it. A lookup
  // following a cadence or task header can instead be the scheduled action.
  if (question && (!lookup || question.index < lookup.index)) {
    // After a task header, "有哪些会议" asks about meetings, while a
    // trailing "有哪些？" refers back to the tasks themselves.
    return question.index < subject.index
      || /^(?:下次|next run)/i.test(question[0])
      || /^[呢吗呀？?！!。\s]*$/.test(text.slice(question.index + question[0].length));
  }
  return Boolean(lookup && lookup.index < subject.index
    && !SCHEDULE_CADENCE_OR_TIME_RE.test(text.slice(0, lookup.index)));
}

export function resolveScheduledTaskChatRoute(text: string): 'inventory' | 'draft' | 'none' {
  if (isScheduledTaskInventoryIntent(text)) return 'inventory';
  return isScheduleTaskChatIntent(text) ? 'draft' : 'none';
}
