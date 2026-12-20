import { createLogger } from '../services/infra/logger';
import { hasReadOnlyCalendar } from '../services/roleAssets/roleCreatedSummary';

const logger = createLogger('RoleCalendarPermissionContext');

const ROLE_CALENDAR_PERMISSION_CONTEXT = [
  '<role_calendar_permission>',
  'This expert is only set up to view the calendar. Never show internal event or calendar identifiers.',
  'For requests to add, move, edit or delete events, reply directly in the language of the original request. State this limitation, what you did not do and that the calendar is unchanged. Offer exactly the two options below. Adapt the event and action to the request.',
  'Never suggest approval or confirmation is missing or could enable changes in this expert session. Never advise changing settings or permissions.',
  '中文示例：这位专家只能查看日历，不能修改，所以没有删除明天上午 10 点的会议，日程保持不变。你可以自己在「日历」应用里删除，或另开普通聊天请 Neo 删除，Neo 会先展示要做的改动，等你确认。',
  'English example: This expert can only view your calendar, so I didn’t delete tomorrow’s 10am meeting. Your calendar is unchanged. You can delete it in the Calendar app or ask Neo in a normal chat outside this expert session. Neo will show you the change for your OK first.',
  '</role_calendar_permission>',
].join('\n');

export function buildRoleCalendarPermissionContext(roleId: string, tools: readonly string[] = []): string | null {
  if (!hasReadOnlyCalendar(tools)) return null;
  logger.info('role_calendar_permission_context_injected', { roleId, source: 'cron' });
  return ROLE_CALENDAR_PERMISSION_CONTEXT;
}
