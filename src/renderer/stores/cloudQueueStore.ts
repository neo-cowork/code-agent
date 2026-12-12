import { create } from 'zustand';
import type { CloudQueueSnapshot } from '@shared/ipc/schemas/cloudQueue';

interface CloudQueueState {
  positions: ReadonlyMap<string, number>;
  replace: (snapshot: CloudQueueSnapshot) => void;
}

export const useCloudQueueStore = create<CloudQueueState>((set) => ({
  positions: new Map(),
  replace(snapshot) {
    const positions = new Map<string, number>();
    // A session can have several waiting turns. Show the first in FIFO order.
    for (const row of snapshot) {
      if (!positions.has(row.sessionId)) positions.set(row.sessionId, row.queuePosition);
    }
    set({ positions });
  },
}));
