// Process-local tracking of live approval requests currently waiting on the user.
// - `liveAttendedApprovalIds`: attended requests mirrored to pending_approvals
//   while their live chat card is displayed (cleared on resolution, timeout, drain,
//   supersede, detach-to-parked transition, or process restart).
// - `liveApprovalAgentIds`: requestId -> agentId for any pending subagent/helper
//   approval (attended or parked), so `task_status` can report that the helper is
//   waiting for user approval.

const liveAttendedApprovalIds = new Set<string>();
const liveApprovalAgentIds = new Map<string, string>();

export function markAttendedApprovalLive(requestId: string, agentId?: string): void {
  liveAttendedApprovalIds.add(requestId);
  if (agentId) liveApprovalAgentIds.set(requestId, agentId);
}

export function trackAgentApprovalPending(requestId: string, agentId?: string): void {
  if (agentId) liveApprovalAgentIds.set(requestId, agentId);
}

export function clearAttendedApprovalLive(requestId: string): void {
  liveAttendedApprovalIds.delete(requestId);
  liveApprovalAgentIds.delete(requestId);
}

export function isAttendedApprovalLive(requestId: string): boolean {
  return liveAttendedApprovalIds.has(requestId);
}

export function isAgentAwaitingApproval(agentId: string): boolean {
  if (!agentId) return false;
  for (const id of liveApprovalAgentIds.values()) {
    if (id === agentId) return true;
  }
  return false;
}
