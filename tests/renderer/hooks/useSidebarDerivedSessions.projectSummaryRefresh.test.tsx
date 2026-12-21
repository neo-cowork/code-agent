// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

// ---- store 状态（selector-mock 读取，测试内可变更后 rerender）----
const state = vi.hoisted(() => ({
  session: {
    sessions: [] as ReturnType<typeof session>[],
    currentSessionId: null as string | null,
    sessionRuntimes: new Map<string, unknown>(),
    backgroundSessions: [] as unknown[],
    pendingUserQuestionsBySessionId: new Map<string, unknown>(),
  },
  ui: {
    searchQuery: '',
    sessionStatusFilter: 'all' as const,
    trajectoryTierFilter: 'all' as const,
    trajectoryFailureFilter: 'all' as const,
    trajectoryReviewFilter: 'all' as const,
  },
  app: {
    pendingPermissionRequest: null as unknown,
    pendingPermissionSessionId: null as string | null,
    queuedPermissionRequests: [] as unknown[],
  },
  backgroundTask: { tasks: [] as unknown[] },
  workflow: { runs: [] as unknown[] },
  task: { sessionStates: {} as Record<string, { status: string; lastActivityAt?: number }> },
}));

const projectClient = vi.hoisted(() => ({
  getProjectDetail: vi.fn(async (projectId: string) => ({
    project: { id: projectId, name: 'P', status: 'active', description: '', updatedAt: 1 },
    sources: [],
    goals: [],
    roles: [],
    sessionIds: state.session.sessions.filter((s) => s.projectId === projectId).map((s) => s.id),
  })),
  getProjectArtifacts: vi.fn(async (_projectId: string) => [] as Array<typeof artifact>),
}));

vi.mock('../../../src/renderer/stores/sessionStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/renderer/stores/sessionStore')>(),
  useSessionStore: (sel: (s: unknown) => unknown) => sel(state.session),
}));
vi.mock('../../../src/renderer/stores/sessionUIStore', () => ({
  useSessionUIStore: (sel: (s: unknown) => unknown) => sel(state.ui),
}));
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (sel: (s: unknown) => unknown) => sel(state.app),
}));
vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (sel: (s: unknown) => unknown) => sel(state.backgroundTask),
}));
vi.mock('../../../src/renderer/stores/workflowStore', () => ({
  useWorkflowStore: (sel: (s: unknown) => unknown) => sel(state.workflow),
}));
vi.mock('../../../src/renderer/stores/taskStore', () => ({
  useTaskStore: (sel: (s: unknown) => unknown) => sel(state.task),
}));
vi.mock('../../../src/renderer/services/projectClient', () => projectClient);
vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  return { useI18n: () => ({ t: zh, language: 'zh' }) };
});

import {
  composerDraftStorageKey,
  removeComposerDraft,
  writeComposerDraft,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { useTerminalRunGuardStore } from '../../../src/renderer/stores/terminalRunGuardStore';
import { useSidebarDerivedSessions } from '../../../src/renderer/components/features/sidebar/useSidebarDerivedSessions';

const artifact = { id: 'diagram', title: 'Flow', sessionId: 's1', kind: 'mermaid', createdAt: 2 };

function session(id: string, projectId = 'proj_x') {
  return { id, projectId, workingDirectory: '/' + projectId, status: 'idle', messageCount: 1, turnCount: 1, updatedAt: 1 };
}

beforeEach(() => {
  vi.useFakeTimers();
  state.session.sessions = [session('s1'), session('other', 'proj_y')];
  state.task.sessionStates = {};
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  projectClient.getProjectArtifacts.mockReset();
  vi.clearAllMocks();
});

async function flush() {
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
}

async function mount() {
  const hook = renderHook(() => useSidebarDerivedSessions({ canOpenSessionReplay: false }));
  await flush();
  expect(hook.result.current.projectMetaById.proj_x).toMatchObject({ sessionCount: 1, artifactCount: 0 });
  expect(hook.result.current.projectMetaById.proj_y.sessionCount).toBe(1);
  vi.clearAllMocks();
  return hook;
}

describe('sidebar project summary refresh with unchanged project IDs', () => {
  it('updates membership only for the changed project', async () => {
    const { result, rerender } = await mount();
    const other = result.current.projectMetaById.proj_y;
    state.session.sessions = [...state.session.sessions, session('s2')];
    rerender();
    await flush();
    expect(result.current.projectMetaById.proj_x.sessionCount).toBe(2);
    expect(result.current.projectMetaById.proj_y).toBe(other);
    state.session.sessions = state.session.sessions.slice(0, 2);
    rerender();
    await flush();
    expect(result.current.projectMetaById.proj_x.sessionCount).toBe(1);
    expect(projectClient.getProjectDetail.mock.calls).toEqual([['proj_x'], ['proj_x']]);
  });

  it('loads the new artifact on turn completion', async () => {
    const { result, rerender } = await mount();
    state.task.sessionStates = { s1: { status: 'running' } };
    rerender();
    projectClient.getProjectArtifacts.mockResolvedValueOnce([artifact]);
    state.task.sessionStates = { s1: { status: 'idle' } };
    rerender();
    await flush();
    expect(result.current.projectMetaById.proj_x).toMatchObject({ artifactCount: 1, recentArtifacts: [artifact] });
  });

  it('waits for stream completion when task idle precedes artifact persistence', async () => {
    const { result, rerender } = await mount();
    const guard = useTerminalRunGuardStore.getState();
    act(() => guard.rearmForNewRun('s1'));
    state.task.sessionStates = { s1: { status: 'running' } };
    rerender();
    state.task.sessionStates = { s1: { status: 'idle' } };
    rerender();
    await flush();
    expect(projectClient.getProjectArtifacts).not.toHaveBeenCalled();
    projectClient.getProjectArtifacts.mockResolvedValueOnce([artifact]);
    act(() => guard.markRunEndObserved('s1'));
    await flush();
    expect(result.current.projectMetaById.proj_x.recentArtifacts).toMatchObject([artifact]);
  });

  it('coalesces a first send and 50 activity updates into one project refresh', async () => {
    const { result, rerender } = await mount();
    const key = composerDraftStorageKey('s2', false);
    state.session.sessions = [...state.session.sessions, { ...session('s2'), messageCount: 0, turnCount: 0 }];
    act(() => { writeComposerDraft(key, 'Draft'); });
    rerender();
    await flush();
    expect(result.current.visibleSessionIds).toContain('s2');
    expect(projectClient.getProjectDetail).not.toHaveBeenCalled();
    act(() => { removeComposerDraft(key); });
    state.session.sessions = [...state.session.sessions.slice(0, 2), session('s2')];
    rerender();
    for (let i = 0; i < 50; i++) {
      state.task.sessionStates = { s2: { status: 'running', lastActivityAt: i } };
      state.session.sessions = [...state.session.sessions].reverse();
      rerender();
      await flush();
    }
    expect(projectClient.getProjectDetail).not.toHaveBeenCalled();
    expect(projectClient.getProjectArtifacts).not.toHaveBeenCalled();
    state.task.sessionStates = {};
    rerender();
    await flush();
    expect(projectClient.getProjectDetail.mock.calls).toEqual([['proj_x']]);
    expect(projectClient.getProjectArtifacts.mock.calls).toEqual([['proj_x']]);
  });

  it('ignores a slow response after a newer summary wins', async () => {
    const { result, rerender } = await mount();
    let resolveOlder!: (items: typeof artifact[]) => void;
    projectClient.getProjectArtifacts.mockImplementationOnce(() => new Promise((resolve) => { resolveOlder = resolve; }));
    state.session.sessions = [...state.session.sessions, session('s2')];
    rerender();
    await flush();
    expect(projectClient.getProjectArtifacts).toHaveBeenCalledTimes(1);
    projectClient.getProjectArtifacts.mockResolvedValueOnce([artifact]);
    state.session.sessions = [...state.session.sessions, session('s3')];
    rerender();
    await flush();
    const newest = result.current.projectMetaById.proj_x;
    expect(newest).toMatchObject({ sessionCount: 3, artifactCount: 1 });
    await act(async () => { resolveOlder([]); });
    expect(result.current.projectMetaById.proj_x).toBe(newest);
  });
});
