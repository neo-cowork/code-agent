import type { RunHandle } from './runContext';

export interface BackgroundRunOwner {
  getBackgroundTaskState(id: string): { status: string } | undefined;
  cancelBackgroundTask(id: string): Promise<boolean>;
}

// Delegated runs use the task id as their auxiliary run id. Never bypass the
// owner's cancelling transition, or re-enter an abort already sent by session Stop.
export async function cancelOwnedRun(handle: RunHandle, owner?: BackgroundRunOwner): Promise<void> {
  const id = handle.context.runId;
  const task = owner?.getBackgroundTaskState(id);
  if (owner && task) {
    if (task.status !== 'cancelling') await owner.cancelBackgroundTask(id);
    return;
  }
  await handle.cancel('user');
}
