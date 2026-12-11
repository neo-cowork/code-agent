import { WAKE_NOOP_TOOL_NAME } from '../constants/agent';

/**
 * Planning and session-bookkeeping meta-tools.
 * They manage task checklists, plan mode, notes, or self-wake scheduling rather than
 * producing user deliverables, so they do not count as deliverable writes or work steps.
 * `space_create` is intentionally excluded because it creates a user-requested Neo Space.
 */
const PLANNING_BOOKKEEPING_TOOL_NAMES: ReadonlySet<string> = new Set([
  'task_create',
  'task_update',
  'task_get',
  'task_list',
  'TaskManager',
  'enter_plan_mode',
  'exit_plan_mode',
  // Legacy / synthetic plan-approval tool-call aliases kept in persisted transcripts.
  'EnterPlanMode',
  'ExitPlanMode',
  'plan_update',
  'plan_read',
  'plan_recover_recent_work',
  'Plan',
  'PlanMode',
  'findings_write',
  'sleep_until',
  'wake_on',
  'wake_on_event',
  WAKE_NOOP_TOOL_NAME,
]);

export function isPlanningBookkeepingToolName(name: string | undefined): boolean {
  return typeof name === 'string' && PLANNING_BOOKKEEPING_TOOL_NAMES.has(name);
}
