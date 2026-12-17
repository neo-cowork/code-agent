import { ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS } from '../../shared/constants/envResume';
import { EnvBlockedError } from '../permissions/envAssist/EnvBlockedError';
import { envBlockedNotes } from '../agent/runtime/envBlockedNotes';

interface ActiveCalendarAutoRecovery {
  readonly runId: string;
  readonly sessionId: string;
  readonly timeoutMs: number;
  currentToolCallId: string;
  fenced: boolean;
}

const activeRecoveries = new Map<string, ActiveCalendarAutoRecovery>();

/** Track an active post-restart Calendar automatic recovery attempt across the resumed turn. */
export function beginCalendarAutoRecovery(input: {
  runId: string;
  sessionId: string;
  toolCallId: string;
  timeoutMs?: number;
}): () => void {
  const entry: ActiveCalendarAutoRecovery = {
    runId: input.runId,
    sessionId: input.sessionId,
    timeoutMs: input.timeoutMs ?? ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS,
    currentToolCallId: input.toolCallId,
    fenced: false,
  };
  activeRecoveries.set(input.runId, entry);
  return () => {
    if (activeRecoveries.get(input.runId) === entry) {
      activeRecoveries.delete(input.runId);
    }
  };
}

export function getActiveCalendarAutoRecovery(runId: string | undefined): ActiveCalendarAutoRecovery | undefined {
  return runId ? activeRecoveries.get(runId) : undefined;
}

export function setCalendarAutoRecoveryToolCallId(runId: string | undefined, toolCallId: string | undefined): void {
  if (!runId || !toolCallId) return;
  const entry = activeRecoveries.get(runId);
  if (entry) entry.currentToolCallId = toolCallId;
}

export function markCalendarAutoRecoveryFenced(runId: string | undefined): void {
  if (!runId) return;
  const entry = activeRecoveries.get(runId);
  if (entry) entry.fenced = true;
}

export function clearCalendarAutoRecovery(runId: string | undefined): void {
  if (runId) activeRecoveries.delete(runId);
}

/**
 * Record the post-grant Calendar fallback park note and build a silent EnvBlockedError
 * so ToolExecutionEngine parks the run without publishing a duplicate grant card.
 */
export function buildCalendarFallbackParkError(input: {
  runId: string;
  toolCallId: string;
  reason: 'failed' | 'timeout';
  now?: number;
}): EnvBlockedError {
  const at = input.now ?? Date.now();
  envBlockedNotes.set(input.runId, {
    class: 'perm_calendars',
    target: 'calendar',
    toolCallId: input.toolCallId,
    autoRecoveryFallback: { reason: input.reason, at },
  });
  const error = new EnvBlockedError('perm_calendars', 'calendar', input.toolCallId);
  error.noticePublished = true;
  return error;
}
