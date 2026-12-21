import { create } from 'zustand';

interface ProjectNameState {
  names: ReadonlyMap<string, string>;
  remember: (projects: Record<string, { name?: string }>) => void;
}

// Only project metadata is authoritative. Sidebar group titles can be folder names.
export const useProjectNameStore = create<ProjectNameState>((set) => ({
  names: new Map(),
  remember: (projects) => set((state) => {
    const names = new Map(state.names);
    for (const [id, project] of Object.entries(projects)) {
      if (project.name?.trim()) names.set(id, project.name);
    }
    return { names };
  }),
}));
