import type { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import type { Logger } from '../../../protocol/tools';
import {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  isAppleScriptFailure,
} from '../../../connectors/native/osascript';
import { type AppleScriptFailureCode, AwaitingAutomationPermission, isAppleEventsDenied } from '../../../connectors/native/appleScriptFailure';
import { getCalendarFailureCopy, isCalendarFailure } from '../../../connectors/native/calendar';

const NO_BASH_GUIDANCE =
  'Do not work around this by running osascript or AppleScript through Bash or any script; tell the user what failed.';

const UNSTARTED_WRITE: Readonly<Record<string, string>> = {
  mail_draft: 'The draft was not created.',
  mail_send: 'The email was not sent.',
  reminders_update: 'The reminder was not changed.',
  reminders_delete: 'The reminder was not deleted.',
};

export function describeAppleScriptWriteFailure(
  connectorLabel: string,
  failurePrefix: string,
  error: unknown,
  logger: Logger,
  toolName: string,
  includeDetail = true,
): string {
  if (isAppleScriptFailure(error)) {
    const described = describeAppleScriptFailure(connectorLabel, error, { timeoutContext: 'write' });
    logger.warn(`${toolName} osascript failed`, {
      connector: connectorLabel.toLowerCase(),
      code: described.code,
      ...(includeDetail ? { detail: appleScriptFailureLogDetail(error) } : {}),
    });
    const unstarted = described.code === 'awaiting_permission' ? UNSTARTED_WRITE[toolName] : undefined;
    return [described.message, unstarted, NO_BASH_GUIDANCE].filter(Boolean).join(' ');
  }

  return includeDetail ? `${failurePrefix}: ${error instanceof Error ? error.message : String(error)}` : failurePrefix;
}

export function appleScriptFailureForDisplay(
  error: unknown,
  label: string,
  copy: ReturnType<typeof getHostConnectorCopy>['appleScriptFailure'],
  code?: AppleScriptFailureCode,
): string {
  const reason = code ?? (isAppleScriptFailure(error)
    ? describeAppleScriptFailure(label, error, { timeoutContext: 'write' }).code
    : 'read_failed');
  return copy[reason];
}

/** Calendar writes go through EventKit (no Apple-events script); the failure keeps its machine code for the permission card. */
export function describeCalendarWriteFailure(failurePrefix: string, error: unknown, logger: Logger, toolName: string): string {
  if (isCalendarFailure(error)) {
    logger.warn(`${toolName} failed`, { connector: 'calendar', code: error.code });
    return error.message;
  }
  return `${failurePrefix}: ${error instanceof Error ? error.message : String(error)}`;
}

export function describeCalendarFailureForUser(
  copy: ReturnType<typeof getHostConnectorCopy>['calendar'],
  separator: string,
  error: unknown,
): string {
  const failure = getCalendarFailureCopy(error);
  const detail = copy.failureDetails[failure.key];
  return failure.availableCalendars.length
    ? `${detail} ${copy.availableCalendars}${separator}${failure.availableCalendars.join(', ')}`
    : detail;
}

export function calendarFailureCode(error: unknown): { code?: string } {
  return isCalendarFailure(error) ? { code: error.code } : {};
}

/**
 * Machine code of a refused AppleScript write. `not_authorized` drives the permission card / park, and
 * the resume text then states nothing was saved. Read denial from the script runner's stderr only: `error.message` embeds the script
 * (the draft body), and a timed-out/killed run may already have saved, so neither may be classified as a refusal.
 */
export function appleScriptWriteFailureCode(error: unknown): { code?: 'not_authorized' | 'awaiting_permission' } {
  if (error instanceof AwaitingAutomationPermission) return { code: error.code };
  if (!isAppleScriptFailure(error)) return {};
  const { stderr, killed, signal } = error as { stderr?: unknown; killed?: unknown; signal?: unknown };
  if (killed === true || (typeof signal === 'string' && signal !== '')) return {};
  return typeof stderr === 'string' && isAppleEventsDenied(stderr) ? { code: 'not_authorized' } : {};
}

export function connectorNotFoundCode(error: unknown): 'not_found' | undefined {
  if (typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'not_found') {
    return 'not_found';
  }
  if (error instanceof Error && /no reminder list named/i.test(error.message)) {
    return 'not_found';
  }
  return undefined;
}
