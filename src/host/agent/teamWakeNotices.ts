import { noteStreamProgress } from './stallObserver';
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
    const { stallBlockers } = teamProgress(state);
    const copy = teamWakeCopy[getHostUiLocale()];
    // Number the visible approved roster, even after some members finish.
    const labels = Object.fromEntries(state.taskGraph.filter(node => node.definition?.waitFor !== 'observe').map((node, i) =>
      [node.id, copy.member(node.role, i + 1, node.definition?.explicitName)]));
    if (status !== 'running' || !stallBlockers?.length) this.clear();
    else if (!this.active) {
      this.active = true;
      const body = copy.actions(stallBlockers.map(({ taskId, blocker }) => {
        const label = labels[taskId];
        return blocker === 'assignment' ? copy.assignmentTo(label) : copy.handoffTo(label);
      }));
      notificationService.notifyNeedsInput({
        sessionId: this.scope.sessionId, dedupeKey: this.key,
        title: copy.title, body,
      });
    }
    if (state.cancelled) return;
    for (const node of state.taskGraph) {
      if (!node.revision || node.definition?.waitFor === 'observe') continue;
      const pending = state.mailbox.pending.some(m => m.agentId === node.id && m.revision === node.revision);
      const key = [node.id, node.revision, pending ? 'received' : 'applied'].join(':');
      if (this.reports.get(node.id) === key) continue;
      this.reports.set(node.id, key);
      getSwarmEventEmitter().contextUpdate(this.scope, {
        key, kind: 'status', agentId: node.id, role: labels[node.id],
        content: pending ? copy.received : copy.applied, at: state.updatedAt,
      });
    }
  }

  clear(): void {
    if (!this.active) return;
    this.active = false;
    noteStreamProgress(this.scope.sessionId);
    notificationService.retractNeedsInput(this.key, { reusable: true });
  }
}
