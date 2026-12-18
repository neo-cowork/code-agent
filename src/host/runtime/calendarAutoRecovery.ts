import { ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS } from '../../shared/constants/envResume';
import { EnvBlockedError } from '../permissions/envAssist/EnvBlockedError';
import { envBlockedNotes } from '../agent/runtime/envBlockedNotes';

export interface ActiveCalendarAutoRecovery {
  readonly runId: string;
  readonly sessionId: string;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  currentToolCallId: string;
  pendingReads: number;
  fenced: boolean;
  released: boolean;
}

export class CalendarAutoRecoveryFallbackParkError extends EnvBlockedError {
  readonly fallbackReason: 'failed' | 'timeout';

  constructor(toolCallId: string, fallbackReason: 'failed' | 'timeout') {
    super('perm_calendars', 'calendar', toolCallId);
    this.name = 'CalendarAutoRecoveryFallbackParkError';
    this.fallbackReason = fallbackReason;
    this.noticePublished = true;
  }
}

interface StoredCalendarAutoRecovery {
  readonly entry: ActiveCalendarAutoRecovery;
  readonly controller: AbortController;
}

const activeRecoveries = new Map<string, StoredCalendarAutoRecovery>();

/** Track an active post-restart Calendar automatic recovery attempt across the resumed turn. */
export function beginCalendarAutoRecovery(input: {
  runId: string;
  sessionId: string;
  toolCallId: string;
  timeoutMs?: number;
}): () => void {
  clearCalendarAutoRecovery(input.runId);
  const controller = new AbortController();
  const entry: ActiveCalendarAutoRecovery = {
    runId: input.runId,
    sessionId: input.sessionId,
    timeoutMs: input.timeoutMs ?? ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS,
    signal: controller.signal,
    currentToolCallId: input.toolCallId,
    pendingReads: 0,
    fenced: false,
    released: false,
  };
  const stored: StoredCalendarAutoRecovery = { entry, controller };
  activeRecoveries.set(input.runId, stored);
  return () => {
    if (activeRecoveries.get(input.runId) === stored) {
      activeRecoveries.delete(input.runId);
    }
    if (!entry.released) {
      entry.released = true;
      controller.abort();
    }
  };
}

export function getActiveCalendarAutoRecovery(runId: string | undefined): ActiveCalendarAutoRecovery | undefined {
  return runId ? activeRecoveries.get(runId)?.entry : undefined;
}

export function isCalendarAutoRecoveryCurrent(entry: ActiveCalendarAutoRecovery | undefined): boolean {
  if (!entry || entry.released || entry.fenced || entry.signal.aborted) return false;
  return activeRecoveries.get(entry.runId)?.entry === entry;
}

export function setCalendarAutoRecoveryToolCallId(runId: string | undefined, toolCallId: string | undefined): void {
  if (!runId || !toolCallId) return;
  const entry = activeRecoveries.get(runId)?.entry;
  if (entry) entry.currentToolCallId = toolCallId;
}

export function markCalendarAutoRecoveryFenced(runId: string | undefined): void {
  if (!runId) return;
  const entry = activeRecoveries.get(runId)?.entry;
  if (entry) entry.fenced = true;
}

export function clearCalendarAutoRecovery(runId: string | undefined): void {
  if (!runId) return;
  const stored = activeRecoveries.get(runId);
  if (!stored) return;
  activeRecoveries.delete(runId);
  if (!stored.entry.released) {
    stored.entry.released = true;
    stored.controller.abort();
  }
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
}): CalendarAutoRecoveryFallbackParkError {
  const at = input.now ?? Date.now();
  envBlockedNotes.set(input.runId, {
    class: 'perm_calendars',
    target: 'calendar',
    toolCallId: input.toolCallId,
    autoRecoveryFallback: { reason: input.reason, at },
  });
  return new CalendarAutoRecoveryFallbackParkError(input.toolCallId, input.reason);
}
