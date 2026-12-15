// A cadence alone can be a creation request. Without a schedule noun, only
// recognize ownership questions about what runs, not arbitrary possessions.
const ROLE_RUN_QUERY = /名下(?:现在|目前)?(?:都|还)?(?:正在|在)?(?:跑|执行|运行)(?:着|了)?(?:什么|哪些|多少)(?:个?任务)?[呢吗呀？?！!。\s]*$/;
const INVENTORY_SUBJECT = /定时任务|自动化任务|周期任务|例行任务|计划任务|自动化(?=清单|列表|[呢吗？?。\s]*$)|\b(?:(?:scheduled|recurring|automation)\s+(?:tasks?|jobs?)|automations|routines)\b/i;
const INVENTORY_QUERY = /哪些|有什么|多少|几个|有没有|查看|查询|查一下|看看|列出|列一下|显示|清单|列表|下次|\b(?:list|show|view|find|which|how many|do i have|next run|inventory|what(?:'s| is| are)? (?:my|our|the current))\b/i;
const NON_INVENTORY = /怎么|如何|怎样|为什么|是什么|什么是|解释|故障|日志|报错|新建|创建|添加|删除|删掉|修改|取消|(?:暂停|启用|停用)(?!的|中|了的|状态|任务列表)|\b(?:how (?:do|can|to)|why|explain|logs?|error|create|add|delete|remove|edit|cancel|pause|disable|enable|reschedule)\b/i;

export function isScheduledTaskInventoryIntent(text: string): boolean {
  if (NON_INVENTORY.test(text)) return false;
  return ROLE_RUN_QUERY.test(text) || /\blist_scheduled_tasks\b/i.test(text)
    || (INVENTORY_SUBJECT.test(text) && INVENTORY_QUERY.test(text));
}
