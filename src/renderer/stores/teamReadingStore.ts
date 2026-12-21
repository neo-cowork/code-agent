import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

const filters = { member: '', sender: '', recipient: '', task: '', search: '' };
export const initialReading = { ...filters, following: true, top: 0, seen: 0 };
type Reading = typeof initialReading;
type Position = Reading & { back?: Reading; target?: number };
interface ReadingStore {
  positions: Record<string, Position>;
  jump: (key: string, seq: number, top?: number) => void;
  save: (key: string, position: Position) => void;
}

export const useTeamReadingStore = create<ReadingStore>()(persist((set, get) => ({
  positions: {},
  jump: (key, target, top) => {
    const current = get().positions[key] ?? initialReading;
    const back = current.back ?? { ...current, top: top ?? current.top };
    get().save(key, { ...initialReading, seen: current.seen, following: false, target, back });
  },
  save: (key, position) => set(({ positions }) => {
    const next = { ...positions };
    delete next[key];
    if (Object.keys(next).length >= 32) delete next[Object.keys(next)[0]];
    next[key] = position;
    return { positions: next };
  }),
}), {
  name: 'team-reading',
  storage: createJSONStorage(() => sessionStorage),
  partialize: ({ positions }) => ({ positions }),
}));
