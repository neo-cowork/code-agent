// Process-local tracking of live approval requests currently waiting on the user.
// - `liveAttendedApprovalIds`: attended requests mirrored to pending_approvals
//   while their live chat card is displayed (cleared on resolution, timeout, drain,
//   supersede, detach-to-parked transition, or process restart).
// - `liveApprovalAgentIds`: requestId -> agentId for any pending subagent/helper
//   approval (attended or parked), so `task_status` can report that the helper is
//   waiting for user approval.

const liveAttendedApprovalIds = new Set<string>();
const liveApprovalAgentIds = new Map<string, string>();

export function markAttendedApprovalLive(requestId: string): void {
  liveAttendedApprovalIds.add(requestId);
}

export function trackAgentApprovalPending(requestId: string, agentId: string | undefined): void {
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
  return [...liveApprovalAgentIds.values()].includes(agentId);
}
