import { create } from 'zustand';

const filters = { member: '', sender: '', recipient: '', task: '', search: '' };
export const initialReading = { ...filters, following: true, top: 0, seen: 0 };
type Reading = typeof initialReading;
type Position = Reading & { back?: Reading };
interface ReadingStore {
  positions: Record<string, Position>;
  save: (key: string, position: Position) => void;
}

export const useTeamReadingStore = create<ReadingStore>((set) => ({
  positions: {},
  save: (key, position) => set(({ positions }) => {
    const next = { ...positions };
    delete next[key];
    if (Object.keys(next).length >= 32) delete next[Object.keys(next)[0]];
    next[key] = position;
    return { positions: next };
  }),
}));
