// Process-local set of attended chat approval request IDs whose live card is
// currently displayed in chat. Cleared on any resolution, timeout, drain,
// supersede, detach-to-parked transition, or process restart (set starts empty).

const liveAttendedApprovalIds = new Set<string>();

export function markAttendedApprovalLive(requestId: string): void {
  liveAttendedApprovalIds.add(requestId);
}

export function clearAttendedApprovalLive(requestId: string): void {
  liveAttendedApprovalIds.delete(requestId);
}

export function isAttendedApprovalLive(requestId: string): boolean {
  return liveAttendedApprovalIds.has(requestId);
}
