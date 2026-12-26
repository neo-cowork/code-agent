import { createLogger } from '../services/infra/logger';
import { hasReadOnlyCalendar } from '../services/roleAssets/roleCreatedSummary';

const logger = createLogger('RoleCalendarPermissionContext');

const ROLE_CALENDAR_PERMISSION_CONTEXT = [
  '<role_calendar_permission>',
  'This expert is only set up to view the calendar. Never show internal event or calendar identifiers.',
  'For requests to add, move, edit or delete events, reply directly in the language of the original request. State this limitation, what you did not do and that the calendar is unchanged. Give only one next step: make the change yourself in the Calendar app. Do not suggest another chat or expert. Use only the event and action in the request. Omit extra advice and unrelated details.',
  'A request to add, move, edit or delete an event is not completed: write outcome: not_done on its own line inside <cron_summary>, never in the user-facing reply. A task that only asks to view the calendar and does so is complete; omit the outcome line.',
  'Never suggest approval or confirmation is missing or could enable changes in this expert session. Never advise changing settings or permissions.',
  '中文示例：这位专家只能查看日历，不能修改，所以没有删除明天上午 10 点的会议，日程保持不变。你可以自己在「日历」应用里删除。',
  'English example: This expert can only view your calendar, so I didn’t delete tomorrow’s 10am meeting. Your calendar is unchanged. You can delete it in the Calendar app.',
  '</role_calendar_permission>',
].join('\n');

export function buildRoleCalendarPermissionContext(roleId: string, tools: readonly string[] = []): string | null {
  if (!hasReadOnlyCalendar(tools)) return null;
  logger.info('role_calendar_permission_context_injected', { roleId, source: 'cron' });
  return ROLE_CALENDAR_PERMISSION_CONTEXT;
}
