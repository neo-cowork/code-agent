import { DELEGATION_TIMEOUTS } from '../../../shared/constants/timeouts';

type Admission =
  | { kind: 'blocked'; block: import('../../../shared/contract/cloudBudget').CloudBudgetBlock }
  | { kind: 'queued'; queuePosition: number; ahead: number }
  | { kind: 'started' | 'direct' | 'unknown' };

const pending = new Map<string, Set<(result: Admission) => void>>();

// Subscribe before notifying the drain. A replay can join an in-flight admission.
export function waitForCloudAdmission(id: string): Promise<Admission> {
  return new Promise((resolve) => {
    const listeners = pending.get(id) ?? new Set();
    const finish = (result: Admission) => {
      clearTimeout(timer);
      listeners.delete(finish);
      if (!listeners.size) pending.delete(id);
      resolve(result);
    };
    const timer = setTimeout(() => finish({ kind: 'unknown' }), DELEGATION_TIMEOUTS.CLOUD_ADMISSION_WAIT_MS);
    listeners.add(finish);
    pending.set(id, listeners);
  });
}

export function reportCloudAdmission(id: string | undefined, result: Admission): void {
  if (id) pending.get(id)?.forEach((finish) => finish(result));
}
