import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { SwarmRunScope } from '@shared/contract/swarm';
import type { WaitingMember } from '../utils/teamProgress';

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
  selectedRunScopes: Record<string, SwarmRunScope>;
  highlightedScopeKey: string | null;
  highlightedMemberId: string | null;
  /** Members of the open conversation the host still holds for the user to name. */
  waitingMembers: WaitingMember[];
  jump: (key: string, seq: number, top?: number) => void;
  save: (key: string, position: Position) => void;
  setActiveTab: (key: string, tab: TeamPanelTab) => void;
  selectRunScope: (scope: SwarmRunScope) => void;
  clearRunScope: (sessionId: string) => void;
  focusMember: (key: string, memberId: string, scope?: SwarmRunScope) => void;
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
  selectedRunScopes: {},
  highlightedScopeKey: null,
  highlightedMemberId: null,
  waitingMembers: [],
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
  selectRunScope: (scope) => set(({ selectedRunScopes }) => ({
    selectedRunScopes: putBounded(selectedRunScopes, scope.sessionId, scope),
  })),
  clearRunScope: (sessionId) => set(({ selectedRunScopes }) => {
    if (!Object.hasOwn(selectedRunScopes, sessionId)) return {};
    const next = { ...selectedRunScopes };
    delete next[sessionId];
    return {
      selectedRunScopes: next,
      highlightedScopeKey: null,
      highlightedMemberId: null,
    };
  }),
  focusMember: (key, memberId, scope) => set(({ activeTabs, selectedRunScopes }) => ({
    activeTabs: putBounded(activeTabs, key, 'members'),
    highlightedScopeKey: key,
    highlightedMemberId: memberId,
    ...(scope ? { selectedRunScopes: putBounded(selectedRunScopes, scope.sessionId, scope) } : {}),
  })),
}), {
  name: 'team-reading',
  storage: createJSONStorage(() => sessionStorage),
  partialize: ({ positions }) => ({ positions }),
}));
