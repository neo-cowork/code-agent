import { createLogger } from '../services/infra/logger';
import type { BackgroundTaskRun } from './taskManagerTypes';

const logger = createLogger('BackgroundApprovalWithdrawal');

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
