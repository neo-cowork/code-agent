// 日历写回的批准卡要显示的补充信息：只给卡片看，不改工具参数（N-CALENDAR-ONE-PERMISSION-EVENTKIT 真机第四轮）。
// 必须在工具执行前那唯一一次审批里补上：工具体内 canUseTool 一旦拿到和已批准不同的参数，就会再弹一张卡
// （真机第四轮：建 / 删各弹了两张，第二张 sessionId 还是空的）。
// - 建日程没指定日历：补上实际会写进的系统默认日历名；
// - 改 / 删日程：补上那条的标题、时间、地点、所在日历；更新只补模型未传的字段，
//   另带一份改之前的原值（calendarApprovalOriginal），卡片据此显示「旧值 → 新值」。
// 取不到（未授权、桥不通）就什么都不补，卡片照常出，只是少几行；
// 改 / 删的目标日程找不到（not_found）则抛出该 CalendarFailure，调用方据此不弹卡、直接把失败还给模型。
import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getConnectorRegistry } from '../../../connectors';
import { isCalendarFailure } from '../../../connectors/native/calendar';

export function calendarUpdateNoChangeError(args: Record<string, unknown>): string | null {
  // Match the native update predicate, including an empty location that clears the field.
  const hasChange = (typeof args.title === 'string' && args.title.trim().length > 0)
    || (typeof args.start_ms === 'number' && Number.isFinite(args.start_ms))
    || (typeof args.end_ms === 'number' && Number.isFinite(args.end_ms))
    || typeof args.location === 'string';
  if (hasChange) return null;
  return 'calendar_update_event changed nothing: pass at least one of title, start_local or start_ms, '
    + 'end_local or end_ms, or location. Unrecognised fields are ignored.';
}

/** Native update_event refuses an end without a start, so refuse it before anyone is asked to approve it. */
export function calendarUpdateMissingStart(args: Record<string, unknown>): { error: string; userMessage: string } | null {
  if (!Number.isFinite(args.end_ms) || Number.isFinite(args.start_ms)) return null;
  return {
    error: 'start_ms is required when end_ms is provided',
    userMessage: getHostConnectorCopy(getHostUiLocale()).calendar.failureDetails.missing_start_for_end,
  };
}

export async function calendarApprovalDetails(toolName: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const connector = toolName === 'calendar_create_event' || toolName === 'calendar_delete_event' || toolName === 'calendar_update_event'
    ? getConnectorRegistry().get('calendar')
    : undefined;
  if (!connector) return {};
  try {
    if (toolName === 'calendar_create_event') {
      if (typeof params.calendar === 'string' && params.calendar.trim()) return {};
      const { data } = await connector.execute('default_calendar', {});
      return typeof data === 'string' && data ? { calendar: data } : {};
    }
    const { data } = await connector.execute('get_event', params);
    const event = data as { calendar?: unknown; title?: unknown; startAtMs?: unknown; endAtMs?: unknown; location?: unknown };
    const details: Record<string, unknown> = {
      ...(typeof event.calendar === 'string' ? { calendar: event.calendar } : {}),
      ...(typeof event.title === 'string' ? { title: event.title } : {}),
      ...(typeof event.startAtMs === 'number' ? { start_ms: event.startAtMs } : {}),
      ...(typeof event.endAtMs === 'number' ? { end_ms: event.endAtMs } : {}),
      ...(typeof event.location === 'string' && event.location ? { location: event.location } : {}),
    };
    if (toolName === 'calendar_update_event') {
      for (const key of Object.keys(details)) {
        if (Object.hasOwn(params, key)) delete details[key];
      }
      // A start-only change moves the end with it (native keeps the duration), so the old end is never what gets saved.
      if (typeof params.start_ms === 'number' && !Object.hasOwn(params, 'end_ms')) delete details.end_ms;
      // An end-only request is rejected until the user/model supplies a start explicitly.
      if (Object.hasOwn(params, 'end_ms') && !Object.hasOwn(params, 'start_ms')) delete details.start_ms;
      // Preserve provenance: these current values may prefill the form, but are not proposed writes.
      const snapshotFields = Object.keys(details);
      if (snapshotFields.length > 0) details.calendarApprovalSnapshotFields = snapshotFields;
      // What the event holds now, so the card can show what changes. Empty location = had none, not unread. No UID.
      details.calendarApprovalOriginal = {
        ...(typeof event.title === 'string' ? { title: event.title } : {}),
        ...(typeof event.startAtMs === 'number' ? { start_ms: event.startAtMs } : {}),
        ...(typeof event.endAtMs === 'number' ? { end_ms: event.endAtMs } : {}),
        location: typeof event.location === 'string' ? event.location : '',
      };
    }
    return details;
  } catch (error) {
    if (isCalendarFailure(error) && error.code === 'not_found' && toolName !== 'calendar_create_event') throw error;
    return {};
  }
}
