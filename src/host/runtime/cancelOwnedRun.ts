import type { RunHandle } from './runContext';
import { createLogger } from '../services/infra/logger';

const logger = createLogger('CancelOwnedRun');

export interface BackgroundRunOwner {
  getBackgroundTaskState(id: string): { status: string } | undefined;
  cancelBackgroundTask(id: string): Promise<boolean>;
}

// A delegated run uses its task id. A previous stop during preparation may
// have marked it cancelling before the orchestrator had a loop to abort.
export async function cancelOwnedRun(handle: RunHandle, owner?: BackgroundRunOwner): Promise<void> {
  const id = handle.context.runId;
  const task = owner?.getBackgroundTaskState(id);
  if (owner && task) {
    // Marking and abort dispatch are synchronous. The returned promise also waits
    // for active tools, which must never hold the parent's terminal transition.
    void owner.cancelBackgroundTask(id).catch((error: unknown) => {
      logger.warn('Delegated cancellation failed', { taskId: id, error: String(error) });
    });
    return;
  }
  await handle.cancel('user');
}
