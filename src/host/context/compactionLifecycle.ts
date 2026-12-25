// ============================================================================
// Compaction Lifecycle — Abort-vs-Failure Separation & Paired Closure (PM-469/470)
// ============================================================================
// Enforces two invariants for compaction flows:
//   1. User/signal aborts (AbortError / signal.aborted) are distinct from real
//      compaction failures and MUST NOT trip failure circuit breakers or cooldowns.
//   2. Any opened compaction lifecycle MUST close exactly once (via try/finally
//      or forceClose on turn end), even on abort or unexpected throw.
// ============================================================================

export type CompactionOutcomeKind = 'succeeded' | 'aborted' | 'failed' | 'skipped';

const SKIPPED_COMPACTION_REASONS = new Set<string>([
  'too_few_messages',
  'no_safe_compaction_span',
  'net_savings_below_threshold',
  'summary_not_smaller',
  'cooldown',
  'skipped',
]);

function isAbortLikeSingle(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as { name?: unknown; code?: unknown; message?: unknown };
  if (record.name === 'AbortError') return true;
  if (record.code === 'ABORT_ERR' || record.code === 'ERR_ABORTED') return true;
  if (typeof record.message === 'string') {
    const msg = record.message.trim();
    if (
      msg === 'This operation was aborted'
      || msg === 'Aborted'
      || msg === 'Compaction aborted'
      || msg === 'The user aborted a request.'
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true when the error or caller signal represents a user/caller abort
 * rather than a genuine compaction failure. Checks nested `.cause` up to depth 4.
 */
export function isCompactionAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth += 1) {
    if (isAbortLikeSingle(current)) return true;
    if (typeof current !== 'object') break;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Classifies a compaction attempt into a single lifecycle outcome so callers
 * never conflate aborts or economic skips with real failures.
 */
export function classifyCompactionOutcome(input: {
  success: boolean;
  reason?: string;
  error?: unknown;
  signal?: AbortSignal;
}): CompactionOutcomeKind {
  if (input.signal?.aborted || input.reason === 'aborted' || isCompactionAbortError(input.error, input.signal)) {
    return 'aborted';
  }
  if (input.success) return 'succeeded';
  if (input.reason && SKIPPED_COMPACTION_REASONS.has(input.reason)) return 'skipped';
  return 'failed';
}

/**
 * Only genuine compaction failures should trip consecutive-failure breakers
 * or cooldowns. Aborts, skips, and successes never count as failures.
 */
export function shouldTripCompactionFailureBreaker(outcome: CompactionOutcomeKind): boolean {
  return outcome === 'failed';
}

export interface CompactionLifecycleHandle {
  /** Idempotently closes the compaction lifecycle; subsequent calls are no-ops. */
  close: (outcome: CompactionOutcomeKind) => void;
  /** Whether this handle's compaction is still open in its tracker. */
  isOpen: () => boolean;
}

interface OpenEntry {
  token: symbol;
  closed: boolean;
  onClose?: (sessionId: string, outcome: CompactionOutcomeKind) => void;
}

/**
 * Tracks sessions with an open compaction (started and not yet closed).
 * Inspired by Alma's ACP Host `compacting` set + `EndCompaction` hook (PM-470):
 * if a turn stops or throws before closing, `forceClose(sessionId)` closes it.
 */
export class CompactionLifecycleTracker {
  private readonly openBySession = new Map<string, OpenEntry>();

  begin(
    sessionId: string,
    onClose?: (sessionId: string, outcome: CompactionOutcomeKind) => void,
  ): CompactionLifecycleHandle {
    const token = Symbol('compaction');
    const entry: OpenEntry = { token, closed: false, onClose };
    this.openBySession.set(sessionId, entry);

    const close = (outcome: CompactionOutcomeKind): void => {
      if (entry.closed) return;
      entry.closed = true;
      const current = this.openBySession.get(sessionId);
      if (current?.token === token) {
        // Clear open state before invoking callback so a throwing listener
        // can never leave the session stuck in "compacting".
        this.openBySession.delete(sessionId);
      }
      entry.onClose?.(sessionId, outcome);
    };

    return {
      close,
      isOpen: () => !entry.closed && this.openBySession.get(sessionId)?.token === token,
    };
  }

  isOpen(sessionId: string): boolean {
    return this.openBySession.has(sessionId);
  }

  getOpenSessionIds(): string[] {
    return Array.from(this.openBySession.keys());
  }

  /**
   * Closes an open compaction for the session if one is still active.
   * Returns true if an open compaction was closed, false if none was open.
   */
  forceClose(sessionId: string, outcome: CompactionOutcomeKind = 'aborted'): boolean {
    const entry = this.openBySession.get(sessionId);
    if (!entry || entry.closed) return false;
    entry.closed = true;
    this.openBySession.delete(sessionId);
    entry.onClose?.(sessionId, outcome);
    return true;
  }

  clear(): void {
    this.openBySession.clear();
  }
}

export const compactionLifecycleTracker = new CompactionLifecycleTracker();

export interface PairedCompactionLifecycleInput<T> {
  sessionId: string;
  signal?: AbortSignal;
  tracker?: CompactionLifecycleTracker;
  onStarted?: (sessionId: string) => void;
  onClosed?: (sessionId: string, outcome: CompactionOutcomeKind) => void;
  run: (ctx: {
    signal?: AbortSignal;
    setOutcome: (outcome: CompactionOutcomeKind) => void;
  }) => Promise<T>;
}

/**
 * Guarantees paired open/close lifecycle delivery around an async compaction
 * operation using `try/finally`. Even if `onStarted`, `run`, or an abort fires,
 * the open entry is cleared and `onClosed` executes exactly once.
 */
export async function withPairedCompactionLifecycle<T>(
  input: PairedCompactionLifecycleInput<T>,
): Promise<T> {
  const tracker = input.tracker;
  let closedLocally = false;
  const localHandle: CompactionLifecycleHandle = {
    close: (outcome) => {
      if (closedLocally) return;
      closedLocally = true;
      input.onClosed?.(input.sessionId, outcome);
    },
    isOpen: () => !closedLocally,
  };
  const handle = tracker
    ? tracker.begin(input.sessionId, input.onClosed)
    : localHandle;

  let outcome: CompactionOutcomeKind = input.signal?.aborted ? 'aborted' : 'failed';
  let outcomeExplicitlySet = false;

  try {
    input.onStarted?.(input.sessionId);
    const result = await input.run({
      signal: input.signal,
      setOutcome: (next) => {
        outcome = next;
        outcomeExplicitlySet = true;
      },
    });
    if (!outcomeExplicitlySet) {
      outcome = input.signal?.aborted ? 'aborted' : 'succeeded';
    }
    return result;
  } catch (error) {
    if (!outcomeExplicitlySet) {
      outcome = isCompactionAbortError(error, input.signal) ? 'aborted' : 'failed';
    }
    throw error;
  } finally {
    // Always close regardless of AbortSignal state (PM-469 lesson #2).
    handle.close(outcome);
  }
}
