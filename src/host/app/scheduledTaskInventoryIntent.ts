import type { NativeConnectorIntentInput } from '../connectors/nativeConnectorIntent';
import { isScheduleTaskChatIntent } from './scheduleTaskChatIntent';

// Exposure only. The read-only list is added beside schedule_task, never instead
// of it, so this errs toward recall and has no exclusions: a false positive only
// adds a read. It covers every turn where the schedule draft rule is active (that
// rule sends existing-task questions to the list), ownership questions about what
// a role runs, and generic task nouns ("routines", "计划任务") asked about directly.
const ROLE_RUN_QUERY = /名下(?:现在|目前)?(?:都|还)?(?:正在|在)?(?:跑|执行|运行)(?:着|了)?(?:什么|哪些|多少)(?:个?任务)?[呢吗呀？?！!。\s]*$/;
const SCHEDULED_TASK_NOUN = /定时任务|自动化任务|周期任务|例行任务|计划任务|自动化(?=清单|列表|[呢吗？?。\s]*$)|\b(?:(?:scheduled|recurring|automation)\s+(?:tasks?|jobs?)|automations|routines)\b/i;
const INVENTORY_LOOKUP_OR_QUESTION = /查看|查询|查一下|看看|列出|列一下|显示|哪些|有什么|多少|几个|有没有|清单|列表|下次|\b(?:list|show|view|find|which|how many|do i have|next run|inventory|what(?:'s| is| are)? (?:my|our|the current))\b/i;

function isScheduledTaskInventoryIntent(text: string): boolean {
  return isScheduleTaskChatIntent(text)
    || ROLE_RUN_QUERY.test(text)
    || /\blist_scheduled_tasks\b/i.test(text)
    || (SCHEDULED_TASK_NOUN.test(text) && INVENTORY_LOOKUP_OR_QUESTION.test(text));
}

// Follow-ups such as "再查一次" or "那分析师呢？" carry no schedule words, so the
// list stays exposed while either of the last two real user turns asked about it.
const FOLLOWUP_USER_TURNS = 2;

export function isScheduledTaskInventoryTurn(
  text: string,
  priorMessages?: NativeConnectorIntentInput['priorMessages'],
): boolean {
  if (isScheduledTaskInventoryIntent(text)) return true;
  const history = priorMessages ?? [];
  let checked = 0;
  for (let index = history.length - 1; index >= 0 && checked < FOLLOWUP_USER_TURNS; index -= 1) {
    const message = history[index];
    if (message.role !== 'user' || message.isMeta || message.visibility === 'rewound'
      || (message.source && message.source !== 'user')) continue;
    checked += 1;
    if (isScheduledTaskInventoryIntent(message.content)) return true;
  }
  return false;
}
