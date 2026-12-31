// Each local cron attempt owns a fresh session. Only retain the primary verdict
// while the agent is running and its terminal event queue is draining.
const active = new Map<string, CronTerminalVerdict>();

interface CronTerminalVerdict {
  notDone: boolean;
  /** The turn was stopped or ended in an error. sendMessage returns normally in both cases. */
  cutShort?: 'interrupted' | 'error';
}

export function trackCronTerminalVerdict(sessionId: string) {
  const verdict: CronTerminalVerdict = { notDone: false };
  active.set(sessionId, verdict);
  return {
    verdict,
    release: () => active.delete(sessionId),
  };
}

export function recordCronNotDone(sessionId: string): void {
  const verdict = active.get(sessionId);
  if (verdict) verdict.notDone = true;
}

export function recordCronCutShort(sessionId: string, status: 'interrupted' | 'error'): void {
  const verdict = active.get(sessionId);
  if (verdict) verdict.cutShort = status;
}

// Host-only handoff to the execution ledger. JSON results keep their public shape.
export const CRON_NOT_DONE = Symbol('cron_not_done');
