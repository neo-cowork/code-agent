import type { AgentTask } from './parallelAgentCoordinatorTypes';
import type { AgentTeamCheckpointNode, AgentTeamMailboxMessage } from './agentTeamDurableTypes';
import type { AgentMessage } from './messageOrigin';

export function needsTeamInput(task: AgentTask): boolean {
  return task.waitFor === 'input' || task.waitFor === 'assignment'
    || (task.waitFor === 'handoff' && !task.dependsOn?.length);
}

/** Only a redirect in the conversation that launched the Team can lift this wait. A private message cannot. */
export function awaitsLeadRevision(node: AgentTeamCheckpointNode): boolean {
  return node.definition !== undefined && node.definition.waitFor !== 'input' && needsTeamInput(node.definition) && !node.revision;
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
    if (this.held.get(id) !== (message.teamRevision ? 'assignment' : 'input')) return;
    this.held.delete(id);
    this.signal();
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
    origin: message.origin, teamRevision: message.revision,
  };
}
