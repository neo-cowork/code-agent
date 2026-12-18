// ============================================================================
// Explorer Store - File Explorer Panel State Management
// ============================================================================

import { create } from 'zustand';
import type { FileInfo } from '@shared/contract';

export interface ExplorerTab {
  id: string;
  rootPath: string;
  label: string;
}

interface ExplorerState {
  // Panel visibility (controlled by appStore.showFileExplorer)
  tabs: ExplorerTab[];
  activeTabId: string;

  // Directory contents cache
  dirContents: Record<string, FileInfo[]>;
  expandedPaths: Set<string>;
  loadingPaths: Set<string>;

  // Selection for drag
  selectedPaths: string[];

  // Inline create under a folder path (or tab root). null = not active.
  pendingCreate: { parentPath: string; kind: 'file' | 'folder' } | null;

  // 标签属于哪个会话、会话自己的目录是哪个。undefined = 还没认领（首次挂载沿用现有标签）。
  ownerSessionId: string | null | undefined;
  sessionRoot: string | null;

  // Actions
  addTab: (rootPath: string, label: string) => void;
  openOrFocusTab: (rootPath: string, label: string) => void;
  syncSession: (sessionId: string | null, rootPath: string | null, label: string) => void;
  closeTab: (id: string) => void;
  setActiveTab: (id: string) => void;
  setDirContents: (path: string, contents: FileInfo[]) => void;
  toggleExpanded: (path: string) => void;
  setExpanded: (path: string, expanded: boolean) => void;
  setLoading: (path: string, loading: boolean) => void;
  toggleSelection: (path: string) => void;
  clearSelection: () => void;
  startCreate: (parentPath: string, kind: 'file' | 'folder') => void;
  cancelCreate: () => void;
  reset: () => void;
}

let tabCounter = 0;

export const useExplorerStore = create<ExplorerState>((set) => ({
  tabs: [],
  activeTabId: '',
  dirContents: {},
  expandedPaths: new Set<string>(),
  loadingPaths: new Set<string>(),
  selectedPaths: [],
  pendingCreate: null,
  ownerSessionId: undefined,
  sessionRoot: null,

  addTab: (rootPath, label) => {
    const id = `tab-${++tabCounter}`;
    set((state) => ({
      tabs: [...state.tabs, { id, rootPath, label }],
      activeTabId: id,
    }));
  },

  openOrFocusTab: (rootPath, label) => {
    set((state) => {
      const existing = state.tabs.find((t) => t.rootPath === rootPath);
      if (existing) {
        return state.activeTabId === existing.id
          ? state
          : { ...state, activeTabId: existing.id };
      }
      const id = `tab-${++tabCounter}`;
      return {
        ...state,
        tabs: [...state.tabs, { id, rootPath, label }],
        activeTabId: id,
      };
    });
  },

  // 面板只显示当前会话的目录（FB-5623）：换会话就丢掉上一个会话的全部标签；同一会话里目录变了，
  // 只换掉会话自己的那个标签，用户用「＋」另开的保留。
  syncSession: (sessionId, rootPath, label) => {
    set((state) => {
      const switched = state.ownerSessionId !== undefined && state.ownerSessionId !== sessionId;
      let tabs = switched
        ? []
        : state.tabs.filter((t) => t.rootPath !== state.sessionRoot || t.rootPath === rootPath);
      let activeTabId = tabs.some((t) => t.id === state.activeTabId) ? state.activeTabId : (tabs[tabs.length - 1]?.id ?? '');
      if (rootPath) {
        const existing = tabs.find((t) => t.rootPath === rootPath);
        if (existing) {
          activeTabId = existing.id;
        } else {
          const id = `tab-${++tabCounter}`;
          tabs = [...tabs, { id, rootPath, label }];
          activeTabId = id;
        }
      }
      return {
        tabs,
        activeTabId,
        ownerSessionId: sessionId,
        sessionRoot: rootPath,
        ...(switched ? { pendingCreate: null, selectedPaths: [] } : {}),
      };
    });
  },

  closeTab: (id) => {
    set((state) => {
      const newTabs = state.tabs.filter((t) => t.id !== id);
      const newActiveId = state.activeTabId === id
        ? (newTabs[newTabs.length - 1]?.id ?? '')
        : state.activeTabId;
      return { tabs: newTabs, activeTabId: newActiveId };
    });
  },

  setActiveTab: (id) => set({ activeTabId: id }),

  setDirContents: (path, contents) =>
    set((state) => ({
      dirContents: { ...state.dirContents, [path]: contents },
    })),

  toggleExpanded: (path) =>
    set((state) => {
      const next = new Set(state.expandedPaths);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return { expandedPaths: next };
    }),

  setExpanded: (path, expanded) =>
    set((state) => {
      const next = new Set(state.expandedPaths);
      if (expanded) next.add(path);
      else next.delete(path);
      return { expandedPaths: next };
    }),

  setLoading: (path, loading) =>
    set((state) => {
      const next = new Set(state.loadingPaths);
      if (loading) next.add(path);
      else next.delete(path);
      return { loadingPaths: next };
    }),

  toggleSelection: (path) =>
    set((state) => {
      const idx = state.selectedPaths.indexOf(path);
      if (idx >= 0) {
        return { selectedPaths: state.selectedPaths.filter((p) => p !== path) };
      }
      return { selectedPaths: [...state.selectedPaths, path] };
    }),

  clearSelection: () => set({ selectedPaths: [] }),

  startCreate: (parentPath, kind) => set({ pendingCreate: { parentPath, kind } }),
  cancelCreate: () => set({ pendingCreate: null }),

  reset: () => set({
    tabs: [],
    activeTabId: '',
    dirContents: {},
    expandedPaths: new Set(),
    loadingPaths: new Set(),
    selectedPaths: [],
    pendingCreate: null,
    ownerSessionId: undefined,
    sessionRoot: null,
  }),
}));
