// 提醒改 / 删的批准卡要显示的标题和时间：只给卡片看，不改工具参数。
// 必须在工具执行前那唯一一次审批里补上。更新只补模型未传的字段，并记在
// calendarApprovalSnapshotFields 上，确认修改时不会把查出来的旧值写回去。
// 删除始终以查到的标题和时间为准。找不到（或删除时任何查询失败）则抛出，调用方不弹卡。
// Permission failures from the read-only lookup are handled before showing any approval.
import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getConnectorRegistry } from '../../../connectors';
import { AUTOMATION_BUNDLE_IDS } from '../../../../shared/constants/envAssist';
import { isDataAccessRefused } from '../../../connectors/native/passiveAutomation';
import { createLogger } from '../../../services/infra/logger';
import type { ToolResult } from '../../../protocol/tools';
import { appleScriptFailureForDisplay, appleScriptWriteFailureCode, describeAppleScriptWriteFailure } from './appleScriptWriteFailure';

const logger = createLogger('RemindersApprovalDetails');

const NOT_FOUND = /-1728|can['’]t get|\bnot found\b/i;
const NOT_FOUND_MESSAGE = 'No reminder matches that list and reminder_id. Call reminders list_reminders again and use the id it returns.';
const DELETE_LOOKUP_FAILED = 'Could not look up the reminder before delete, so nothing was changed. Call reminders list_reminders and try again.';

function reminderLookupNotFound(error: unknown): boolean {
  const record = (typeof error === 'object' && error !== null ? error : {}) as { stderr?: unknown };
  const text = [
    error instanceof Error ? error.message : String(error ?? ''),
    typeof record.stderr === 'string' ? record.stderr : '',
  ].join('\n');
  return NOT_FOUND.test(text);
}

/**
 * reminders_update 是否带了至少一个真正的变更字段（与 reminders.ts updateReminder 的判定同一谓词）。
 * 一个都没有（模型传了认不出的字段名，如 remind_at 别名）时返回给模型看的英文提示，否则 null。
 * 调用方据此在弹批准卡前拒绝：空更新不该借查出来的旧时间伪装成一次时间修改。
 */
export function remindersUpdateNoChangeError(args: Record<string, unknown>): string | null {
  const hasChange = typeof args.title === 'string'
    || typeof args.notes === 'string'
    || typeof args.completed === 'boolean'
    || (typeof args.remind_at_ms === 'number' && Number.isFinite(args.remind_at_ms))
    || args.clear_remind_at === true;
  if (hasChange) return null;
  return 'reminders_update changed nothing: pass at least one of title, notes, completed, '
    + 'remind_at_ms (Unix milliseconds) or clear_remind_at=true. Unrecognised fields are ignored.';
}

/**
 * The lookup used up the one permission wait of this call: stop before any approval card, with the same
 * failure the tool itself reports. A card here would lead to a second wait once the user approves it.
 */
export function remindersAutomationFailureResult(toolName: string, error: unknown): Extract<ToolResult, { ok: false }> | null {
  const { code } = appleScriptWriteFailureCode(error);
  if (!code && !isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders)) return null;
  const locale = getHostUiLocale();
  return {
    ok: false,
    error: describeAppleScriptWriteFailure('Reminders', 'Reminders lookup failed', error, logger, toolName),
    ...(locale === 'en'
      ? { userMessage: appleScriptFailureForDisplay(error, 'Reminders', getHostConnectorCopy(locale).appleScriptFailure, code) }
      : {}),
    code,
    meta: { connector: 'reminders' },
  };
}

export async function remindersApprovalDetails(
  toolName: string,
  params: Record<string, unknown>,
  canPark = false,
): Promise<Record<string, unknown>> {
  if (toolName !== 'reminders_update' && toolName !== 'reminders_delete') return {};
  const connector = getConnectorRegistry().get('reminders');
  if (!connector) {
    if (toolName === 'reminders_delete') throw new Error(DELETE_LOOKUP_FAILED);
    return {};
  }
  try {
    const { data } = await connector.execute('get_reminder', params);
    const reminder = (data && typeof data === 'object' ? data : null) as { title?: unknown; remindAtMs?: unknown } | null;
    if (!reminder) throw new Error(NOT_FOUND_MESSAGE);
    const details: Record<string, unknown> = {
      ...(typeof reminder.title === 'string' && reminder.title ? { title: reminder.title } : {}),
      ...(typeof reminder.remindAtMs === 'number' ? { remind_at_ms: reminder.remindAtMs } : {}),
    };
    if (toolName === 'reminders_update') {
      for (const key of Object.keys(details)) {
        if (Object.hasOwn(params, key)) delete details[key];
      }
      const snapshotFields = Object.keys(details);
      if (snapshotFields.length > 0) details.calendarApprovalSnapshotFields = snapshotFields;
    }
    return details;
  } catch (error) {
    const { code } = appleScriptWriteFailureCode(error);
    if (code === 'awaiting_permission' || (canPark && code === 'not_authorized')
      || isDataAccessRefused(AUTOMATION_BUNDLE_IDS.reminders)) throw error;
    if (error instanceof Error && (error.message === NOT_FOUND_MESSAGE || error.message === DELETE_LOOKUP_FAILED)) throw error;
    const notFound = reminderLookupNotFound(error);
    if (notFound || toolName === 'reminders_delete') {
      throw new Error(notFound ? NOT_FOUND_MESSAGE : DELETE_LOOKUP_FAILED, { cause: error });
    }
    return {};
  }
}
