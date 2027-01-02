import type { HostUiLocale } from '../../../config/hostUiLocale';
import { getBackgroundTaskUiLanguage } from '../../../config/backgroundTaskLocale';
import { getHeldBackgroundShellCopy } from '../../../../shared/i18n/heldBackgroundShell';

/** What the runtime keeps about a command that its own time limit ended. */
interface CommandRecord {
  status: string;
  timedOut?: boolean;
  maxRuntime?: number;
}

export function describeTimeLimit(limitMs: number, locale: HostUiLocale): string {
  return getHeldBackgroundShellCopy(locale).timeout(limitMs / 60_000);
}

/** Why a command ended when its time limit did it. Nothing for a failure of its own, a user stop or a command still running. */
export function timeLimitNote(
  record: CommandRecord | undefined,
  locale: HostUiLocale = getBackgroundTaskUiLanguage(),
): string | undefined {
  if (!record?.timedOut || !record.maxRuntime || record.status === 'running') return undefined;
  return describeTimeLimit(record.maxRuntime, locale);
}

/** The status of a command as a tool result shows it. "failed" alone reads like a fault in the command. */
export function statusLines(status: string | undefined, record: CommandRecord | undefined, indent = ''): string {
  const note = timeLimitNote(record);
  return `${indent}Status: ${status}${note ? `\n${indent}Reason: ${note}` : ''}`;
}
