const LEASE_MS = 120_000;
const claims = new Map<string, { windowId: string; pageId: string; expiresAt: number }>();

export function claimBlankSession(sessionId: string, windowId: string, pageId = windowId): boolean {
  const now = Date.now();
  for (const [id, claim] of claims) {
    if (claim.expiresAt <= now) claims.delete(id);
  }
  const owner = claims.get(sessionId);
  if (owner && owner.windowId !== windowId) return false;
  claims.set(sessionId, { windowId, pageId, expiresAt: now + LEASE_MS });
  return true;
}

export function releaseBlankSessions(windowId: string, pageId: string): void {
  for (const [id, claim] of claims) {
    if (claim.windowId === windowId && claim.pageId === pageId) claims.delete(id);
  }
}
