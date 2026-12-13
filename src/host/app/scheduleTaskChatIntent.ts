// Exposure only: the user message always reaches the model unchanged.
// Shared by foreground tools, deferred preload and native-reminder exclusion.
const EXPLICIT_SCHEDULE_TASK_RE =
  /定时(?:任务|执行|运行|发送|汇总|整理|检查|备份)|自动化任务|周期任务|一次性任务|\b(?:scheduled?\s+(?:(?:a|an|the)\s+)?(?:(?:one[ -]time|recurring|automation)\s+)?tasks?|automation\s+tasks?|auto[ -]run)\b/i;

// Loose exposure signal kept for backward compatibility (e.g. "自动生成报表"),
// not treated as standalone proof of direct schedule creation without a cadence.
const AUTO_ACTION_LOOSE_RE = /自动(?:执行|运行|生成|导出|汇总|备份)/;

const TIMED_REMINDER_RE = /定时提醒/;
const ONE_SHOT_DATE_RE =
  /今天|今晚|今夜|今早|今晨|明天|明日|明早|明晚|后天|后日|大后天|(?:本|这|下)个?(?:周|星期|礼拜)(?:[一二三四五六日天]|末)?|本月|下个?月|(?<!每)(?:\d{4}\s*年\s*)?(?:\d{1,2}|[一二三四五六七八九十]+)\s*月\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*[日号]|(?<!每)\d{1,2}\s*[日号]|\d+\s*(?:分钟|小时|天)后|[一二两三四五六七八九十半]+\s*(?:个)?(?:分钟|小时|天)后|过(?:[一二两三四五六七八九十]+|\d+)天|过几天|过一会儿|一会儿|待会儿?|等下|等会儿?|等一会儿?|稍后|(?<!每)(?<!每个)周末|(?<!每)(?<!每个)(?<!(?:到|至|[-—~～－])\s*)(?:周|星期|礼拜)[一二三四五六日天](?!\s*(?:到|至|[-—~～－])\s*(?:周|星期|礼拜)?[一二三四五六日天])|\b(?:today|tonight|tomorrow|next\s+(?:week|month|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)|this\s+(?:morning|afternoon|evening|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)|in\s+\d+\s*(?:minutes?|hours?|days?))\b/i;

const RECURRING_CADENCE_RE =
  /每天|每日|每晚|每早|每晨|每小时|每隔\s*(?:(?:[一二两三四五六七八九十半\d]+\s*(?:个)?)?(?:分钟|小时|天|日|周|星期|礼拜|月|年))|每\s*(?:\d+|[一二两三四五六七八九十半]+)\s*(?:个)?(?:分钟|小时|天|周|星期|礼拜|月)|每周|每(?:个)?(?:周末|月|星期|礼拜)|每年|每个工作日|工作日.{0,12}(?:点|时|执行)|\b(?:every\s+(?:day|week|month|weekday|night|morning|evening|hour|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|every\s+\d+\s*(?:minutes?|hours?|days?|weeks?|months?))\b/i;

// Bare English frequency words can be noun modifiers ("Weekly sync notes for review",
// "send the weekly update"). Keep loose exposure via isScheduleTaskChatIntent, and
// require an explicit scheduling/reminder/time-of-day anchor before withholding delegate_task.
const BARE_EN_FREQUENCY_RE = /\b(?:recurring|hourly|daily|weekly|monthly|automatically)\b/i;
const BARE_EN_SCHEDULE_ANCHOR_RE =
  /\b(?:remind\s+me|schedule\s+(?:a|an|the|this|it)|set\s+up\s+(?:a|an|the)?\s*(?:daily|weekly|monthly|hourly|recurring)\b|make\s+(?:this|it)\s+recurring|at\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b|\d{1,2}\s*(?::\d{2}|am|pm)\b)\b/i;

// Non-cadence schedule/time/action anchors that separate real recurring creation from
// noun-modifier mentions like "总结一下每小时的价格变化" or "帮我查一下每天的行业新闻".
const DIRECT_CADENCE_ANCHOR_RE =
  /\d+\s*(?:点|时|分|号|日|[:：]\d{2})|[一二三四五六七八九十两半]+\s*点|早上|上午|中午|下午|晚上|晚间|凌晨|北京时间|纽约时间|东京时间|伦敦时间|太平洋时间|时区|提醒我|检查一次|执行一次|运行一次|备份一次|汇总一次|帮我(?:导出|汇总|整理|备份|发送|生成|检查)|自动(?:执行|运行|生成|导出|汇总|备份)|\b(?:remind\s+me|schedule|at\s+\d{1,2}|\d{1,2}\s*(?::\d{2}|am|pm)|beijing|shanghai|new\s+york|tokyo|london|utc|gmt|timezone|time\s+zone)\b/i;

const ADJECTIVAL_OR_ONEOFF_LOOKUP_RE =
  /(?:每天|每日|每晚|每早|每晨|每小时|每周|每(?:个)?(?:周末|月|星期|礼拜)|每年|每个工作日)的|总结一下|分析一下|看一下|看看|查一下|搜一下|联网|调研|查证|今天的(?:简报|新闻|报告|摘要)|\b(?:summarize\s+(?:the|this|my)|search\s+the\s+web|look\s+up|today'?s\s+(?:brief|news|report))\b/i;

// Non-creation signals where schedule_task stays loosely exposed (guided by turn rules)
// while delegate_task remains available on the foreground tool face.
const SCHEDULE_QUESTION_OR_HOWTO_RE =
  /怎么|如何|怎样|为什么|为何|为啥|是什么|什么意思|原理|解释|介绍一下|说明一下|支持吗|有没有|[？?]\s*$|\b(?:how\s+(?:do|can|to|does|should|would)|what\s+(?:is|are)|why\s+(?:did|does|do|is|are|won't|wouldn't)|explain|can\s+neo|does\s+neo|is\s+it\s+possible)\b/i;

const SCHEDULE_FAILURE_OR_LOG_RE =
  /失败|报错|错误|异常|崩溃|卡死|卡住|没跑|没执行|没触发|未执行|未触发|不执行|不触发|日志|排查|调试|修复|修一下|出问题|故障|\b(?:fail(?:ed|s|ing|ure)?|error(?:s)?|bug(?:s)?|crash(?:ed|es|ing)?|broken|stuck|didn'?t\s+(?:run|fire|trigger|work)|not\s+(?:running|working|firing|triggering)|logs?|debug(?:ging)?|troubleshoot(?:ing)?|investigat(?:e|ing)|diagnos(?:e|ing)|fix(?:ing)?)\b/i;

const SCHEDULE_MANAGEMENT_RE =
  /查看|查询|查找|列出|显示|有哪些|有什么|修改|更改|调整|改到|改成|改一下|删除|删掉|移除|取消|停用|禁用|暂停|启用|重命名|完成.{0,6}(?:提醒|待办|任务)|(?:关闭|开启|恢复).{0,10}(?:定时|任务|提醒|自动化)|把.{0,12}(?:提醒|待办|任务).{0,6}(?:提前|推迟)|(?:提前|推迟)到|已有|现有的|当前的|\b(?:show|list|view|find|search|edit|change|modify|move|reschedule|delete|remove|cancel|disable|pause|stop|enable|resume|rename)\b|\b(?:read|get|check|update|complete)\s+(?:my|the|all|existing|current)\s+(?:(?:daily|weekly|monthly|hourly|recurring|scheduled|automation)\s+)?(?:tasks?|reminders?|schedules?|jobs?|logs?)\b/i;

const SCHEDULE_EXPLICIT_CLI_DEV_OR_ROLE_RE =
  /终端|命令行|脚本|代码|代码库|代码仓|这个仓库|仓库里|git\s*提交|代码提交|代码分支|git\s*分支|重构|编译|构建|安装依赖|角色|指派|委派|派给|\b(?:bash|zsh|shell|terminal|cli|command\s+line|script|crontab|launchd|launchctl|systemd|applescript|spawn_agent|codebase|repo(?:sitory)?|refactor|compile|deploy|role|sub-?agent)\b|\b(?:python|node|npm|git)\s+(?:script|command|repo|branch|commit|test|install|run|build)\b|\b(?:write|run|fix|debug|review)\s+(?:a\s+)?(?:python|node|shell|bash)?\s*(?:script|code)\b/i;

function isRecurringOrExplicitTask(text: string): boolean {
  return EXPLICIT_SCHEDULE_TASK_RE.test(text)
    || AUTO_ACTION_LOOSE_RE.test(text)
    || RECURRING_CADENCE_RE.test(text)
    || BARE_EN_FREQUENCY_RE.test(text);
}

export function isScheduleTaskChatIntent(text: string): boolean {
  if (isRecurringOrExplicitTask(text)) return true;
  // "定时提醒" without recurrence and with a one-shot date (e.g. "明天", "下周三", "3月5号")
  // belongs to the native Reminders connector, not a scheduled-task draft.
  return TIMED_REMINDER_RE.test(text) && !ONE_SHOT_DATE_RE.test(text);
}

/**
 * Unambiguous new-schedule creation in plain chat: lets the text foreground face
 * withhold `delegate_task` so the model calls `schedule_task` directly instead of
 * routing through a background shell turn. Non-creation prompts keep `delegate_task`.
 */
export function isDirectScheduleTaskCreationIntent(text: string): boolean {
  const hasExplicitTask = EXPLICIT_SCHEDULE_TASK_RE.test(text)
    || (TIMED_REMINDER_RE.test(text) && !ONE_SHOT_DATE_RE.test(text));
  const hasCadenceWithAnchor = RECURRING_CADENCE_RE.test(text)
    && DIRECT_CADENCE_ANCHOR_RE.test(text)
    && !ADJECTIVAL_OR_ONEOFF_LOOKUP_RE.test(text);
  const hasBareEnWithAnchor = BARE_EN_FREQUENCY_RE.test(text)
    && BARE_EN_SCHEDULE_ANCHOR_RE.test(text)
    && !ADJECTIVAL_OR_ONEOFF_LOOKUP_RE.test(text);
  return (hasExplicitTask || hasCadenceWithAnchor || hasBareEnWithAnchor)
    && !SCHEDULE_QUESTION_OR_HOWTO_RE.test(text)
    && !SCHEDULE_FAILURE_OR_LOG_RE.test(text)
    && !SCHEDULE_MANAGEMENT_RE.test(text)
    && !SCHEDULE_EXPLICIT_CLI_DEV_OR_ROLE_RE.test(text);
}
