import { createLogger } from '../services/infra/logger';
import { beginSteerSupersede, hasActiveSteerSupersede } from '../agent/steerSupersedeRegistry';
import type { BackgroundTaskRun } from './taskManagerTypes';
import type { AgentEvent } from '../../shared/contract';
import type { RuntimeInputMode } from '../../shared/contract/conversationEnvelope';

const logger = createLogger('BackgroundApprovalWithdrawal');

export function isAuxiliaryLifecycle(sessionId: string, eventKey: string, event: AgentEvent): boolean {
  return eventKey !== sessionId && ['turn_start', 'turn_end', 'agent_complete', 'agent_cancelled'].includes(event.type);
}

export function isAuxiliaryWithdrawalMarker(sessionId: string, eventKey: string, event: AgentEvent): boolean {
  return eventKey !== sessionId && event.type === 'message' && event.data?.role === 'assistant'
    && Boolean(event.data.content?.includes('[approval-withdrawn]'));
}

/** Withdraw running background tasks that currently wait for approval (used by idle-foreground redirect steer). */
export function cancelBackgroundApprovalsForNewMessage(
  sessionId: string,
  runs: ReadonlyMap<string, BackgroundTaskRun>,
  cancel: (taskId: string) => Promise<boolean>,
): void {
  const supersede = hasActiveSteerSupersede(sessionId);
  for (const run of runs.values()) {
    if (run.sessionId !== sessionId || run.status !== 'running'
      || run.orchestrator.getPendingPermissionRequests().length === 0) continue;
    if (supersede && typeof run.orchestrator.supersedeInteractivePendingApprovals === 'function') {
      run.orchestrator.supersedeInteractivePendingApprovals();
    }
    void cancel(run.taskId).catch((error: unknown) => {
      logger.warn('Background approval cancellation failed', { sessionId, taskId: run.taskId, error: String(error) });
    });
  }
}

/** Idle-foreground redirect steer: open the steer window, supersede+record waiting background approvals, then withdraw those runs. Supplement mode leaves them alone. */
export function withdrawBackgroundApprovalsForIdleSteer(
  sessionId: string,
  runs: ReadonlyMap<string, BackgroundTaskRun>,
  cancel: (taskId: string) => Promise<boolean>,
  clientMessageId?: string,
  mode?: RuntimeInputMode,
): void {
  if (mode === 'supplement') return;
  beginSteerSupersede(sessionId, clientMessageId, { startsNewTurn: true });
  cancelBackgroundApprovalsForNewMessage(sessionId, runs, cancel);
}

/** A redirect steer voids only the live (non-parked) approval cards of this session's background runs; the runs keep going. */
export function supersedeBackgroundApprovalsOnSteer(sessionId: string, runs: ReadonlyMap<string, BackgroundTaskRun>): void {
  for (const run of runs.values()) {
    if (run.sessionId === sessionId && run.status === 'running') run.orchestrator.supersedeInteractivePendingApprovals();
  }
}
