// Exposure only: the user message always reaches the model unchanged.
// Shared by foreground tools, deferred preload and native-reminder exclusion.
const DIRECT_SCHEDULE_CUE_RE =
  /定时(?:任务|提醒|执行|运行|发送|汇总|整理|检查|备份)|自动化任务|周期任务|一次性任务|每天|每日|每晚|每早|每晨|每小时|每隔|每\s*\d+\s*(?:分钟|小时|天|周|星期|礼拜|个?月)|每周|每(?:个)?(?:周末|月|星期|礼拜)|每年|每个工作日|工作日.{0,12}(?:点|时|执行)|自动(?:执行|运行|生成|导出|汇总|备份)|\b(?:scheduled?\s+(?:(?:a|an|the)\s+)?(?:(?:one[ -]time|recurring|automation)\s+)?tasks?|automation\s+tasks?|auto[ -]run|every\s+(?:day|week|month|weekday|night|morning|evening|hour|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)|every\s+\d+\s*(?:minutes?|hours?|days?|weeks?|months?))\b/i;

// Bare English frequency words can be noun modifiers ("Weekly sync notes for review").
// Keep loose exposure via SCHEDULE_TASK_INTENT_RE, but require a schedule/time action
// cue before withholding delegate_task.
const BARE_EN_FREQUENCY_RE = /\b(?:recurring|hourly|daily|weekly|monthly|automatically)\b/i;
const BARE_EN_FREQUENCY_ACTION_OR_TIME_RE =
  /\b(?:remind|schedule|create|set\s+up|make\s+(?:this|it)\s+recurring|export|send|generate|prepare|organize|organise|back\s*up|backup|notify|alert|at\s+\d{1,2}|\d{1,2}\s*(?::\d{2}|am|pm))\b/i;

// Non-creation signals where schedule_task stays loosely exposed (guided by turn rules)
// while delegate_task remains available on the foreground tool face.
const SCHEDULE_QUESTION_OR_HOWTO_RE =
  /怎么|如何|怎样|为什么|为何|为啥|是什么|什么意思|原理|解释|介绍一下|说明一下|支持吗|有没有|[？?]\s*$|\b(?:how\s+(?:do|can|to|does|should|would)|what\s+(?:is|are)|why\s+(?:did|does|do|is|are|won't|wouldn't)|explain|can\s+neo|does\s+neo|is\s+it\s+possible)\b/i;

const SCHEDULE_FAILURE_OR_LOG_RE =
  /失败|报错|错误|异常|崩溃|卡死|卡住|没跑|没执行|没触发|未执行|未触发|不执行|不触发|日志|排查|调试|修复|修一下|出问题|故障|\b(?:fail(?:ed|s|ing|ure)?|error(?:s)?|bug(?:s)?|crash(?:ed|es|ing)?|broken|stuck|didn'?t\s+(?:run|fire|trigger|work)|not\s+(?:running|working|firing|triggering)|logs?|debug(?:ging)?|troubleshoot(?:ing)?|investigat(?:e|ing)|diagnos(?:e|ing)|fix(?:ing)?)\b/i;

const SCHEDULE_MANAGEMENT_RE =
  /查看|查询|查找|列出|显示|有哪些|有什么|修改|更改|调整|改到|改成|改一下|删除|删掉|移除|取消|停用|禁用|暂停|关闭|启用|开启|恢复|重命名|完成|推迟|提前|已有|现有的|当前的|\b(?:show|list|view|find|search|update|edit|change|modify|move|reschedule|delete|remove|cancel|disable|pause|stop|enable|resume|rename|complete)\b|\b(?:read|get|check)\s+(?:my|the|all|existing|current)\s+(?:(?:daily|weekly|monthly|hourly|recurring|scheduled|automation)\s+)?(?:tasks?|reminders?|schedules?|jobs?|logs?)\b/i;

const SCHEDULE_EXPLICIT_CLI_DEV_OR_ROLE_RE =
  /终端|命令行|脚本|代码|代码库|代码仓|这个仓库|仓库里|git\s*提交|代码提交|代码分支|git\s*分支|重构|编译|构建|安装依赖|角色|指派|委派|派给|\b(?:bash|zsh|shell|terminal|cli|command\s+line|script|crontab|launchd|launchctl|systemd|osascript|python|node|npm|git|code|repo(?:sitory)?|branch|commit|refactor|build|compile|deploy|role|agent|spawn_agent)\b/i;

export function isScheduleTaskChatIntent(text: string): boolean {
  return DIRECT_SCHEDULE_CUE_RE.test(text) || BARE_EN_FREQUENCY_RE.test(text);
}

/**
 * Unambiguous new-schedule creation in plain chat: lets the text foreground face
 * withhold `delegate_task` so the model calls `schedule_task` directly instead of
 * routing through a background shell turn. Non-creation prompts keep `delegate_task`.
 */
export function isDirectScheduleTaskCreationIntent(text: string): boolean {
  const hasCreationCue = DIRECT_SCHEDULE_CUE_RE.test(text)
    || (BARE_EN_FREQUENCY_RE.test(text) && BARE_EN_FREQUENCY_ACTION_OR_TIME_RE.test(text));
  return hasCreationCue
    && !SCHEDULE_QUESTION_OR_HOWTO_RE.test(text)
    && !SCHEDULE_FAILURE_OR_LOG_RE.test(text)
    && !SCHEDULE_MANAGEMENT_RE.test(text)
    && !SCHEDULE_EXPLICIT_CLI_DEV_OR_ROLE_RE.test(text);
}
