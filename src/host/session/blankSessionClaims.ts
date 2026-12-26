const LEASE_MS = 120_000;
const claims = new Map<string, { windowId: string; expiresAt: number }>();

export function claimBlankSession(sessionId: string, windowId: string, now = Date.now()): boolean {
  for (const [id, claim] of claims) {
    if (claim.expiresAt <= now) claims.delete(id);
  }
  const owner = claims.get(sessionId);
  if (owner && owner.windowId !== windowId) return false;
  claims.set(sessionId, { windowId, expiresAt: now + LEASE_MS });
  return true;
}
