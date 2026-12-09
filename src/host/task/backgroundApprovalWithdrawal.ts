import { createLogger } from '../services/infra/logger';
import type { BackgroundTaskRun } from './taskManagerTypes';
import type { AgentEvent } from '../../shared/contract';

const logger = createLogger('BackgroundApprovalWithdrawal');

export function isAuxiliaryLifecycle(sessionId: string, eventKey: string, event: AgentEvent): boolean {
  return eventKey !== sessionId && ['turn_start', 'turn_end', 'agent_complete', 'agent_cancelled'].includes(event.type);
}

export function isAuxiliaryWithdrawalMarker(sessionId: string, eventKey: string, event: AgentEvent): boolean {
  return eventKey !== sessionId && event.type === 'message' && event.data?.role === 'assistant'
    && Boolean(event.data.content?.includes('[approval-withdrawn]'));
}

export function cancelBackgroundApprovalsForNewMessage(
  sessionId: string,
  runs: ReadonlyMap<string, BackgroundTaskRun>,
  cancel: (taskId: string) => Promise<boolean>,
): void {
  for (const run of runs.values()) {
    if (run.sessionId !== sessionId || run.status !== 'running'
      || run.orchestrator.getPendingPermissionRequests().length === 0) continue;
    void cancel(run.taskId).catch((error: unknown) => {
      logger.warn('Background approval cancellation failed', { sessionId, taskId: run.taskId, error: String(error) });
    });
  }
}

/** A steer voids only the live (non-parked) approval cards of this session's background runs; the runs keep going. */
export function supersedeBackgroundApprovalsOnSteer(sessionId: string, runs: ReadonlyMap<string, BackgroundTaskRun>): void {
  for (const run of runs.values()) {
    if (run.sessionId === sessionId && run.status === 'running') run.orchestrator.supersedeInteractivePendingApprovals();
  }
}
