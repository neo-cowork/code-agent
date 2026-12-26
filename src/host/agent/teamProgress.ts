import type { TeamRecordPage } from '../../shared/contract/teamRecord';
import type { AgentTeamCheckpointState } from './agentTeamDurableTypes';
import { needsTeamInput } from './teamWake';

export function teamProgress(state: AgentTeamCheckpointState, filter?: string): Partial<TeamRecordPage> {
  const members = state.taskGraph.filter(n => !filter || n.id === filter).map(n => ({
    ...(n.definition?.division ? { divisionDuty: n.definition.check?.kind } : {}),
    memberId: n.id, role: n.role, explicitName: n.definition?.explicitName ?? undefined,
    status: n.definition?.waitFor === 'observe' ? 'observing' : n.status,
    received: n.received ?? 0, applied: n.applied ?? 0, revision: n.revision ?? 0,
    ...(n.assigned ? { assigned: n.assigned } : {}),
    ...(n.status === 'prepared' && !n.unreachable && !n.assigned && n.definition && needsTeamInput(n.definition) ? { assignable: true as const } : {}),
  }));
  if (state.cancelled || filter) return { members };
  if (state.brief) return { members, brief: state.brief };
  if (state.pendingApprovalRefs.some(a => a.status === 'waiting')) return { members, waiting: 'approval' };
  if (!state.pendingApprovalRefs.length || state.pendingApprovalRefs.some(a => a.status !== 'approved')
    || state.runningChildRefs.length) return { members };
  const ready = state.taskGraph.filter(n => n.status === 'prepared' && !n.unreachable && n.definition?.waitFor !== 'observe'
    && n.dependsOn.every(id => state.taskGraph.some(d => d.id === id && d.status === 'completed')));
  // A revision nobody was named for leaves the same people waiting for the same decision.
  if (!ready.length || ready.some(n => !n.definition?.waitFor || n.assigned
    || (n.definition.waitFor === 'handoff' && n.dependsOn.length)
    || (n.definition.waitFor === 'input' && state.mailbox.pending.some(m =>
      m.agentId === n.id && m.origin?.senderKind === 'user' && !m.revision)))) return { members };
  if (ready.some(n => n.definition?.waitFor === 'input')) return { members, waiting: 'input' };
  // Dependency handoffs can advance automatically and were excluded above.
  // Only a revision that names the member can unblock these waits.
  const stallBlockers: TeamRecordPage['stallBlockers'] = ready.map(task => ({
    taskId: task.id, owner: state.parentRunId,
    blocker: task.definition?.waitFor === 'assignment' ? 'assignment' : 'handoff',
  }));
  return { members, stall: stallBlockers[0], stallBlockers };
}
