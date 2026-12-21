import { DAGGraphSchedulerAdapter } from '../orchestration';
import type { AgentTask } from './parallelAgentCoordinatorTypes';
import type { AgentTeamMailboxMessage } from './agentTeamDurableTypes';
import type { AgentMessage } from './messageOrigin';

// DAG readiness remains necessary. Only trusted, committed inputs can lift an additional hold.
export class TeamWakeScheduler extends DAGGraphSchedulerAdapter {
  private readonly held = new Map<string, 'input' | 'assignment'>();
  private resolve?: () => void;
  private change?: Promise<void>;

  constructor(tasks: AgentTask[], queues: Map<string, AgentMessage[]>) {
    super();
    for (const task of tasks) {
      if (task.waitFor === 'input' || task.waitFor === 'assignment'
        || (task.waitFor === 'handoff' && !task.dependsOn?.length)) {
        this.held.set(task.id, task.waitFor === 'input' ? 'input' : 'assignment');
        for (const message of queues.get(task.id) ?? []) this.delivered(task.id, message);
      }
    }
  }

  override nextReadyNodes(limit: number) {
    return super.nextReadyNodes(Infinity).filter(node => !this.held.has(node.nodeId)).slice(0, limit);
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
