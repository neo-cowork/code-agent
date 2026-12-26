import { create } from 'zustand';
import type { CloudQueueSnapshot } from '@shared/ipc/schemas/cloudQueue';

interface CloudQueueEntry {
  position: number;
  budgetBlock?: CloudQueueSnapshot[number]['budgetBlock'];
  estimatedStartAt?: number;
}

interface CloudQueueState {
  entries: ReadonlyMap<string, CloudQueueEntry>;
  replace: (snapshot: CloudQueueSnapshot) => void;
}

export const useCloudQueueStore = create<CloudQueueState>((set) => ({
  entries: new Map(),
  replace(snapshot) {
    const entries = new Map<string, CloudQueueEntry>();
    // A session can have several waiting turns. Show the first in FIFO order.
    for (const row of snapshot) {
      if (!entries.has(row.sessionId)) {
        entries.set(
          row.sessionId,
          row.budgetBlock ? { position: row.queuePosition, budgetBlock: row.budgetBlock } : row.estimatedStartAt !== undefined
            ? { position: row.queuePosition, estimatedStartAt: row.estimatedStartAt }
            : { position: row.queuePosition },
        );
      }
    }
    set({ entries });
  },
}));
