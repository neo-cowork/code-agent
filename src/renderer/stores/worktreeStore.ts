// ============================================================================
// Worktree Store - Renderer state for Isolated Copies & Changes
// ============================================================================

import { create } from 'zustand';
import { IPC_DOMAINS } from '@shared/ipc';
import type {
  ProjectGitRepoInfo,
  SessionExecutionMode,
  WorkspaceWorktreeKind,
  WorkspaceWorktreeRecord,
  WorkspaceWorktreeStatus,
  WorktreeDiffSummary,
  WorktreeMergeResult,
  WorktreeMergeStrategy,
} from '@shared/contract/worktree';
import ipcService from '../services/ipcService';

interface WorktreeState {
  reposByProject: Record<string, ProjectGitRepoInfo[]>;
  worktreesByProject: Record<string, WorkspaceWorktreeRecord[]>;
  executionModeByProject: Record<string, SessionExecutionMode>;
  loadingByProject: Record<string, boolean>;
  diffByWorktreeId: Record<string, WorktreeDiffSummary>;
  diffLoadingId: string | null;
  busyWorktreeId: string | null;
  errorCode: string | null;
  error: string | null;

  detectRepos: (projectId: string, fallbackCwd?: string) => Promise<ProjectGitRepoInfo[]>;
  loadWorktrees: (projectId: string, includeInactive?: boolean) => Promise<WorkspaceWorktreeRecord[]>;
  setProjectExecutionMode: (projectId: string, mode: SessionExecutionMode) => void;
  createWorktree: (input: {
    projectId?: string;
    sessionId?: string;
    repoRoot: string;
    baseBranch?: string;
    parentWorktreeId?: string;
    kind: WorkspaceWorktreeKind;
    name?: string;
    note?: string;
  }) => Promise<WorkspaceWorktreeRecord | null>;
  attachRepoWorktree: (input: {
    projectId: string;
    repoPath: string;
    sessionId?: string;
    name?: string;
    note?: string;
  }) => Promise<WorkspaceWorktreeRecord | null>;
  loadWorktreeDiff: (worktreeId: string) => Promise<WorktreeDiffSummary | null>;
  mergeWorktree: (
    worktreeId: string,
    strategy: WorktreeMergeStrategy,
    projectId?: string,
  ) => Promise<WorktreeMergeResult | null>;
  discardWorktree: (worktreeId: string, projectId?: string) => Promise<boolean>;
  updateWorktreeStatus: (
    worktreeId: string,
    patch: { status?: WorkspaceWorktreeStatus; note?: string | null },
    projectId?: string,
  ) => Promise<WorkspaceWorktreeRecord | null>;
  clearError: () => void;
}

function extractErrorInfo(err: unknown): { code: string | null; message: string } {
  if (err && typeof err === 'object') {
    const rec = err as { code?: unknown; message?: unknown };
    return {
      code: typeof rec.code === 'string' ? rec.code : null,
      message: typeof rec.message === 'string' ? rec.message : String(err),
    };
  }
  return { code: null, message: String(err) };
}

function isWorktreeRecord(value: unknown): value is WorkspaceWorktreeRecord {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.id === 'string'
    && typeof rec.repoRoot === 'string'
    && typeof rec.worktreePath === 'string'
    && typeof rec.branchName === 'string';
}

function isProjectGitRepoInfo(value: unknown): value is ProjectGitRepoInfo {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return typeof rec.sourcePath === 'string' && typeof rec.isGitRepo === 'boolean';
}

function unwrapFiltered<T>(value: unknown, guard: (item: unknown) => item is T): T[] {
  return Array.isArray(value) ? value.filter(guard) : [];
}

export const useWorktreeStore = create<WorktreeState>()((set, get) => ({
  reposByProject: {},
  worktreesByProject: {},
  executionModeByProject: {},
  loadingByProject: {},
  diffByWorktreeId: {},
  diffLoadingId: null,
  busyWorktreeId: null,
  errorCode: null,
  error: null,

  detectRepos: async (projectId, fallbackCwd) => {
    try {
      const result = await ipcService.invokeDomain<ProjectGitRepoInfo[]>(
        IPC_DOMAINS.WORKTREE,
        'detectRepos',
        { projectId, ...(fallbackCwd ? { fallbackCwd } : {}) },
      );
      const repos = unwrapFiltered(result, isProjectGitRepoInfo);
      set((state) => ({
        reposByProject: { ...state.reposByProject, [projectId]: repos },
      }));
      return repos;
    } catch {
      set((state) => ({
        reposByProject: { ...state.reposByProject, [projectId]: [] },
      }));
      return [];
    }
  },

  loadWorktrees: async (projectId, includeInactive = false) => {
    set((state) => ({
      loadingByProject: { ...state.loadingByProject, [projectId]: true },
    }));
    try {
      const result = await ipcService.invokeDomain<WorkspaceWorktreeRecord[]>(
        IPC_DOMAINS.WORKTREE,
        'list',
        { projectId, includeInactive },
      );
      const list = unwrapFiltered(result, isWorktreeRecord);
      set((state) => ({
        worktreesByProject: { ...state.worktreesByProject, [projectId]: list },
        loadingByProject: { ...state.loadingByProject, [projectId]: false },
      }));
      return list;
    } catch (err) {
      const info = extractErrorInfo(err);
      set((state) => ({
        loadingByProject: { ...state.loadingByProject, [projectId]: false },
        errorCode: info.code,
        error: info.message,
      }));
      return [];
    }
  },

  setProjectExecutionMode: (projectId, mode) => {
    set((state) => ({
      executionModeByProject: { ...state.executionModeByProject, [projectId]: mode },
    }));
  },

  createWorktree: async (input) => {
    set({ error: null, errorCode: null });
    try {
      const created = await ipcService.invokeDomain<WorkspaceWorktreeRecord>(
        IPC_DOMAINS.WORKTREE,
        'create',
        input,
      );
      if (!created) return null;
      const pid = created.projectId ?? input.projectId;
      if (pid) {
        set((state) => ({
          worktreesByProject: {
            ...state.worktreesByProject,
            [pid]: [...(state.worktreesByProject[pid] ?? []).filter((w) => w.id !== created.id), created],
          },
        }));
      }
      return created;
    } catch (err) {
      const info = extractErrorInfo(err);
      set({ errorCode: info.code, error: info.message });
      throw err;
    }
  },

  attachRepoWorktree: async (input) => {
    set({ error: null, errorCode: null });
    try {
      const created = await ipcService.invokeDomain<WorkspaceWorktreeRecord>(
        IPC_DOMAINS.WORKTREE,
        'attach',
        input,
      );
      if (!created) return null;
      set((state) => ({
        worktreesByProject: {
          ...state.worktreesByProject,
          [input.projectId]: [
            ...(state.worktreesByProject[input.projectId] ?? []).filter((w) => w.id !== created.id),
            created,
          ],
        },
      }));
      return created;
    } catch (err) {
      const info = extractErrorInfo(err);
      set({ errorCode: info.code, error: info.message });
      throw err;
    }
  },

  loadWorktreeDiff: async (worktreeId) => {
    set({ diffLoadingId: worktreeId, error: null, errorCode: null });
    try {
      const diff = await ipcService.invokeDomain<WorktreeDiffSummary>(
        IPC_DOMAINS.WORKTREE,
        'getDiff',
        { worktreeId },
      );
      if (diff) {
        set((state) => ({
          diffByWorktreeId: { ...state.diffByWorktreeId, [worktreeId]: diff },
          diffLoadingId: state.diffLoadingId === worktreeId ? null : state.diffLoadingId,
        }));
        return diff;
      }
      set((state) => ({
        diffLoadingId: state.diffLoadingId === worktreeId ? null : state.diffLoadingId,
      }));
      return null;
    } catch (err) {
      const info = extractErrorInfo(err);
      set((state) => ({
        diffLoadingId: state.diffLoadingId === worktreeId ? null : state.diffLoadingId,
        errorCode: info.code,
        error: info.message,
      }));
      return null;
    }
  },

  mergeWorktree: async (worktreeId, strategy, projectId) => {
    set({ busyWorktreeId: worktreeId, error: null, errorCode: null });
    try {
      const result = await ipcService.invokeDomain<WorktreeMergeResult>(
        IPC_DOMAINS.WORKTREE,
        'merge',
        { worktreeId, strategy },
      );
      if (result && projectId) {
        await get().loadWorktrees(projectId);
      }
      set({ busyWorktreeId: null });
      return result ?? null;
    } catch (err) {
      const info = extractErrorInfo(err);
      set({ busyWorktreeId: null, errorCode: info.code, error: info.message });
      throw err;
    }
  },

  discardWorktree: async (worktreeId, projectId) => {
    set({ busyWorktreeId: worktreeId, error: null, errorCode: null });
    try {
      await ipcService.invokeDomain<WorkspaceWorktreeRecord>(
        IPC_DOMAINS.WORKTREE,
        'discard',
        { worktreeId },
      );
      if (projectId) {
        set((state) => ({
          worktreesByProject: {
            ...state.worktreesByProject,
            [projectId]: (state.worktreesByProject[projectId] ?? []).filter((w) => w.id !== worktreeId),
          },
        }));
      }
      set({ busyWorktreeId: null });
      return true;
    } catch (err) {
      const info = extractErrorInfo(err);
      set({ busyWorktreeId: null, errorCode: info.code, error: info.message });
      throw err;
    }
  },

  updateWorktreeStatus: async (worktreeId, patch, projectId) => {
    set({ busyWorktreeId: worktreeId, error: null, errorCode: null });
    try {
      const updated = await ipcService.invokeDomain<WorkspaceWorktreeRecord>(
        IPC_DOMAINS.WORKTREE,
        'updateStatus',
        { worktreeId, ...patch },
      );
      if (updated && projectId) {
        set((state) => ({
          worktreesByProject: {
            ...state.worktreesByProject,
            [projectId]: (state.worktreesByProject[projectId] ?? []).map((item) => (
              item.id === worktreeId ? updated : item
            )),
          },
        }));
      }
      set({ busyWorktreeId: null });
      return updated ?? null;
    } catch (err) {
      const info = extractErrorInfo(err);
      set({ busyWorktreeId: null, errorCode: info.code, error: info.message });
      throw err;
    }
  },

  clearError: () => set({ error: null, errorCode: null }),
}));
