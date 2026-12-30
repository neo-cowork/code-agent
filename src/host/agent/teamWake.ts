import type { AgentTask } from './parallelAgentCoordinatorTypes';
import type { AgentTeamCheckpointNode, AgentTeamMailboxMessage } from './agentTeamDurableTypes';
import { isTeamAssignment, type AgentMessage } from './messageOrigin';

export function needsTeamInput(task: AgentTask): boolean {
  return task.waitFor === 'input' || task.waitFor === 'assignment'
    || (task.waitFor === 'handoff' && !task.dependsOn?.length);
}

/**
 * Members nobody can start once the launching run is gone. Only a redirect naming them in that conversation
 * lifts an assignment or bare handoff wait, and its next message starts a new run. Having received a revision
 * without being named changes nothing. Their dependents are stuck too.
 */
export function unreachableMembers(graph: AgentTeamCheckpointNode[]): ReadonlySet<string> {
  const stuck = new Set(graph.filter(n => n.status === 'prepared' && n.definition && n.definition.waitFor !== 'input'
    && needsTeamInput(n.definition) && !n.assigned).map(n => n.id));
  // A Set also visits entries added during the walk, which reaches indirect dependents.
  for (const id of stuck) for (const n of graph) if (n.dependsOn.includes(id)) stuck.add(n.id);
  return stuck;
}

// DAG readiness remains necessary. Only trusted, committed inputs can lift an additional hold.
export class TeamWakeScheduler {
  private readonly held = new Map<string, 'input' | 'assignment'>();
  private resolve?: () => void;
  private change?: Promise<void>;

  constructor(tasks: AgentTask[], queues: Map<string, AgentMessage[]>) {
    for (const task of tasks) {
      if (needsTeamInput(task)) {
        this.held.set(task.id, task.waitFor === 'input' ? 'input' : 'assignment');
        for (const message of queues.get(task.id) ?? []) this.delivered(task.id, message);
      }
    }
  }

  ready(id: string): boolean {
    return !this.held.has(id);
  }

  delivered(id: string, message: AgentMessage): void {
    if (message.origin?.senderKind !== 'user') return;
    // Everyone present receives a revision. Only the members it names start working.
    if (!isTeamAssignment(message) && (message.teamRevision || this.held.get(id) !== 'input')) return;
    if (this.held.delete(id)) this.signal();
  }

  signal(): void {
    this.resolve?.();
    this.change = undefined;
  }

  wait(): Promise<void> | undefined {
    if (!this.held.size) return;
    return this.change ??= new Promise(resolve => { this.resolve = resolve; });
  }
}

export function teamMessage(message: AgentTeamMailboxMessage): AgentMessage {
  return {
    id: message.id, seq: message.seq, type: message.type as AgentMessage['type'],
    from: message.from, payload: message.body, timestamp: message.createdAt,
    origin: message.origin, teamRevision: message.revision, teamAssigned: message.assigned,
  };
}
