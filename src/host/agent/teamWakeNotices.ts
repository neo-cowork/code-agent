import { getSwarmRunScopeKey, type SwarmRunScope } from '../../shared/contract/swarm';
import { teamWakeCopy } from '../../shared/i18n/teamWake';
import { getHostUiLocale } from '../config/hostUiLocale';
import { notificationService } from '../services/infra/notificationService';
import { getSwarmEventEmitter } from './swarmEventPublisher';
import type { AgentTeamCheckpointState } from './agentTeamDurableTypes';
import { teamProgress } from './teamProgress';

/** Project committed changes only. Reads never produce events or notifications. */
export class TeamWakeNotices {
  private active = false;
  private readonly key: string;
  private readonly reports = new Map<string, string>();

  constructor(private readonly scope: SwarmRunScope) {
    this.key = 'team-stall:' + getSwarmRunScopeKey(scope);
  }

  project(state: AgentTeamCheckpointState, status: string): void {
    const { stall } = teamProgress(state);
    const copy = teamWakeCopy[getHostUiLocale()];
    if (status !== 'running' || !stall) this.clear();
    else if (!this.active) {
      this.active = true;
      notificationService.notifyNeedsInput({
        sessionId: this.scope.sessionId, dedupeKey: this.key,
        title: copy.title, body: stall.blocker === 'assignment' ? copy.body : copy.handoff,
      });
    }
    if (state.cancelled) return;
    for (const node of state.taskGraph) {
      if (!node.revision) continue;
      const pending = state.mailbox.pending.some(m => m.agentId === node.id && m.revision === node.revision);
      const key = [node.id, node.revision, pending ? 'received' : 'applied'].join(':');
      if (this.reports.get(node.id) === key) continue;
      this.reports.set(node.id, key);
      getSwarmEventEmitter().contextUpdate(this.scope, {
        key, kind: 'status', agentId: node.id, role: node.definition?.name ?? node.role,
        content: pending ? copy.received : copy.applied, at: state.updatedAt,
      });
    }
  }

  clear(): void {
    if (!this.active) return;
    this.active = false;
    notificationService.retractNeedsInput(this.key, { reusable: true });
  }
}
