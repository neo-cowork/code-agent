// Each local cron attempt owns a fresh session. Only retain the primary verdict
// while the agent is running and its terminal event queue is draining.
const active = new Map<string, { notDone: boolean }>();

export function trackCronTerminalVerdict(sessionId: string) {
  const verdict = { notDone: false };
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

// Host-only handoff to the execution ledger. JSON results keep their public shape.
export const CRON_NOT_DONE = Symbol('cron_not_done');
