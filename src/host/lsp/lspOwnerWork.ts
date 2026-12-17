// ============================================================================
// LSP owner work invalidation — leaf module, zero imports
// ============================================================================
// setWorkingDirectory queues workspace-service work behind an async chain. A
// session can be archived or deleted before that chain reaches the LSP import,
// so cancellation must exist from enqueue time rather than from acquisition time.
// Tokens are deliberately object-scoped: invalidating one outstanding item is not
// a permanent tombstone for the session, so genuine later reactivation still works.
// ============================================================================

export interface LSPOwnerWork {
  readonly ownerId: string;
  cancelled: boolean;
}

const outstandingWorkByOwner = new Map<string, Set<LSPOwnerWork>>();

export function beginLSPOwnerWork(ownerId: string | null | undefined): LSPOwnerWork | null {
  if (!ownerId) return null;
  const work: LSPOwnerWork = { ownerId, cancelled: false };
  let works = outstandingWorkByOwner.get(ownerId);
  if (!works) {
    works = new Set();
    outstandingWorkByOwner.set(ownerId, works);
  }
  works.add(work);
  return work;
}

export function finishLSPOwnerWork(work: LSPOwnerWork | null): void {
  if (!work) return;
  const works = outstandingWorkByOwner.get(work.ownerId);
  if (!works) return;
  works.delete(work);
  if (works.size === 0) outstandingWorkByOwner.delete(work.ownerId);
}

export function invalidateLSPOwnerWork(ownerId: string): number {
  const works = outstandingWorkByOwner.get(ownerId);
  if (!works) return 0;
  for (const work of works) work.cancelled = true;
  outstandingWorkByOwner.delete(ownerId);
  return works.size;
}
