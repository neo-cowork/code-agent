import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type TeamPanelTab = 'members' | 'flow' | 'logs';
export type TeamLogCategory = 'all' | 'deliver' | 'dispatch';

const filters = {
  member: '',
  sender: '',
  recipient: '',
  task: '',
  search: '',
  category: 'all' as TeamLogCategory,
};
export const initialReading = { ...filters, following: true, top: 0, seen: 0 };
type Reading = typeof initialReading;
type Position = Reading & { back?: Reading; target?: number };
interface ReadingStore {
  positions: Record<string, Position>;
  activeTabs: Record<string, TeamPanelTab>;
  highlightedMemberId: string | null;
  jump: (key: string, seq: number, top?: number) => void;
  save: (key: string, position: Position) => void;
  setActiveTab: (key: string, tab: TeamPanelTab) => void;
  focusMember: (key: string, memberId: string) => void;
}

function putBounded<T>(record: Record<string, T>, key: string, value: T): Record<string, T> {
  const next = { ...record };
  delete next[key];
  if (Object.keys(next).length >= 32) delete next[Object.keys(next)[0]];
  next[key] = value;
  return next;
}

export const useTeamReadingStore = create<ReadingStore>()(persist((set, get) => ({
  positions: {},
  activeTabs: {},
  highlightedMemberId: null,
  jump: (key, target, top) => {
    const current = get().positions[key] ?? initialReading;
    const back = current.back ?? { ...current, top: top ?? current.top };
    set(({ positions, activeTabs }) => ({
      positions: putBounded(positions, key, { ...initialReading, seen: current.seen, following: false, target, back }),
      activeTabs: putBounded(activeTabs, key, 'logs'),
    }));
  },
  save: (key, position) => set(({ positions }) => ({
    positions: putBounded(positions, key, position),
  })),
  setActiveTab: (key, tab) => set(({ activeTabs }) => ({
    activeTabs: putBounded(activeTabs, key, tab),
  })),
  focusMember: (key, memberId) => set(({ activeTabs }) => ({
    activeTabs: putBounded(activeTabs, key, 'members'),
    highlightedMemberId: memberId,
  })),
}), {
  name: 'team-reading',
  storage: createJSONStorage(() => sessionStorage),
  partialize: ({ positions }) => ({ positions }),
}));
