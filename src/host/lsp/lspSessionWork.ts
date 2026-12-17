// ============================================================================
// LSP session work invalidation — leaf module, zero imports
// ============================================================================
// setWorkingDirectory queues workspace-service work behind an async chain. A
// session can be archived or deleted before that chain reaches the LSP import,
// so cancellation must exist from enqueue time rather than from acquisition time.
// Tokens are deliberately object-scoped: invalidating one outstanding item is not
// a permanent tombstone for the session, so genuine later reactivation still works.
// ============================================================================

export interface LSPSessionWork {
  readonly sessionId: string;
  cancelled: boolean;
}

const outstandingWorkBySession = new Map<string, Set<LSPSessionWork>>();

export function beginLSPSessionWork(sessionId: string | null | undefined): LSPSessionWork | null {
  if (!sessionId) return null;
  const work: LSPSessionWork = { sessionId, cancelled: false };
  let works = outstandingWorkBySession.get(sessionId);
  if (!works) {
    works = new Set();
    outstandingWorkBySession.set(sessionId, works);
  }
  works.add(work);
  return work;
}

export function finishLSPSessionWork(work: LSPSessionWork | null): void {
  if (!work) return;
  const works = outstandingWorkBySession.get(work.sessionId);
  if (!works) return;
  works.delete(work);
  if (works.size === 0) outstandingWorkBySession.delete(work.sessionId);
}

export function invalidateLSPSessionWork(sessionId: string): number {
  const works = outstandingWorkBySession.get(sessionId);
  if (!works) return 0;
  for (const work of works) work.cancelled = true;
  outstandingWorkBySession.delete(sessionId);
  return works.size;
}
