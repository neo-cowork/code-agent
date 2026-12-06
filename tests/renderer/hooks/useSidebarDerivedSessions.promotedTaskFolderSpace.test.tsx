// @vitest-environment jsdom
// A task-folder project the user promoted to a space keeps its chats in the space group, and the
// sidebar fetches that space's details (goals, artifacts, roles, folderMissing) like any other space.
// Its chats are not pinned (they predate the promotion), so the task-folder rule alone would send
// them to Quick chats; the space catalog the hook already loads must win before the details fetch.
// An archived space is still a space: its chats are hidden with it and never fall back to Quick chats.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const state = vi.hoisted(() => ({
  session: {
    sessions: [] as any[],
    currentSessionId: null as string | null,
    sessionRuntimes: new Map<string, unknown>(),
    backgroundSessions: [] as any[],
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
  task: { sessionStates: {} as Record<string, { status: string }> },
}));

const TASK_FOLDER = '/x/Neo/任务_1104_family-budget';

const space = vi.hoisted(() => ({ status: 'active' as 'active' | 'archived' }));

const projectClient = vi.hoisted(() => {
  const row = () => ({
    id: 'proj_t',
    name: 'Family budget',
    status: space.status,
    createdAt: 1,
    updatedAt: 10,
    activeTopicCount: 0,
    lastActivityAt: null,
    visibleSessionCount: 1,
    spacePromotedAt: 5,
    workspacePath: '/x/Neo/任务_1104_family-budget',
  });
  return {
    // Same filters as the host query (ProjectRepository.listProjectsWithActivity).
    listProjectsWithActivity: vi.fn(async (includeArchived = false, spacesOnly = false) =>
      [row()].filter((item) => (includeArchived || item.status !== 'archived') && (!spacesOnly || item.spacePromotedAt != null))),
    getProjectDetail: vi.fn(async (projectId: string) => ({
      project: { id: projectId, name: 'Family budget', status: space.status, description: '', updatedAt: 10, spacePromotedAt: 5 },
      sources: [],
      goals: [{ id: 'g1', goal: 'Close November books', status: 'active', updatedAt: 9 }],
      roles: [],
      sessionIds: ['budget'],
    })),
    getProjectArtifacts: vi.fn(async () => []),
  };
});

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

import { useSidebarDerivedSessions } from '../../../src/renderer/components/features/sidebar/useSidebarDerivedSessions';
import { notifyProjectSpaceList } from '../../../src/renderer/services/projectSpaceListEvents';
import { buildSidebarSessionTierSections } from '../../../src/renderer/utils/sidebarSessionTiers';

type Derived = ReturnType<typeof useSidebarDerivedSessions>;

function groupedSessionIds(derived: Derived): string[] {
  return derived.workspaceGroupedSessions.flatMap((group) => group.sessions.map((session) => session.id));
}

// What SidebarSessionList renders as [data-testid="sidebar-tier-quick"].
function quickTierSessionIds(derived: Derived): string[] {
  return buildSidebarSessionTierSections(derived.workspaceGroupedSessions, derived.projectMetaById)
    .filter((section) => section.tier === 'quick')
    .flatMap((section) => section.groups.flatMap((group) => group.sessions.map((session) => session.id)));
}

beforeEach(() => {
  vi.clearAllMocks();
  space.status = 'active';
  state.session.sessions = [
    { id: 'budget', title: 'Sort out the November budget', projectId: 'proj_t', workingDirectory: TASK_FOLDER, status: 'idle', messageCount: 2, turnCount: 1, updatedAt: 300 },
    { id: 'plain', title: 'Weekly report', projectId: 'proj_unsorted', workingDirectory: '/x/Neo/任务_1101_weekly-report', status: 'idle', messageCount: 2, turnCount: 1, updatedAt: 200 },
  ];
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('promoted task-folder space in the sidebar', () => {
  it('keeps its unpinned chats in the space group and fetches the space details', async () => {
    const { result } = renderHook(() => useSidebarDerivedSessions({ canOpenSessionReplay: false }));

    await waitFor(() => expect(projectClient.listProjectsWithActivity).toHaveBeenCalled());
    await waitFor(() => expect(result.current.visibleProjectIds).toContain('proj_t'));
    await waitFor(() => expect(projectClient.getProjectDetail).toHaveBeenCalledWith('proj_t'));
    await waitFor(() => expect(result.current.projectMetaById.proj_t?.goalCount).toBe(1));

    const groups = result.current.workspaceGroupedSessions.map((group) => ({
      key: group.key,
      sessions: group.sessions.map((session) => session.id),
    }));
    expect(groups).toEqual([
      { key: 'project:proj_t', sessions: ['budget'] },
      { key: '__chats__', sessions: ['plain'] },
    ]);
  });

  it('hides the unpinned chats of an archived space with the space instead of moving them to Quick chats', async () => {
    space.status = 'archived';
    const { result } = renderHook(() => useSidebarDerivedSessions({ canOpenSessionReplay: false }));

    // Until the catalog arrives the chat sits in Quick chats, so these waits cannot pass vacuously.
    await waitFor(() => expect(projectClient.listProjectsWithActivity).toHaveBeenCalled());
    await waitFor(() => expect(groupedSessionIds(result.current)).not.toContain('budget'));
    // The space's details still arrive (as on main); they must not bring the chat back.
    await waitFor(() => expect(result.current.projectMetaById.proj_t?.status).toBe('archived'));

    expect(groupedSessionIds(result.current)).toEqual(['plain']);
    expect(quickTierSessionIds(result.current)).toEqual(['plain']);
  });

  it('keeps the chats out of Quick chats when the user archives the space and the catalog refreshes', async () => {
    const quickSeen: string[][] = [];
    const { result } = renderHook(() => {
      const derived = useSidebarDerivedSessions({ canOpenSessionReplay: false });
      quickSeen.push(quickTierSessionIds(derived));
      return derived;
    });
    await waitFor(() => expect(result.current.projectMetaById.proj_t?.goalCount).toBe(1));
    expect(groupedSessionIds(result.current)).toEqual(['budget', 'plain']);

    // setProjectStatus(projectId, 'archived') fires this after the host archives the space.
    quickSeen.length = 0;
    space.status = 'archived';
    act(() => notifyProjectSpaceList('status'));

    await waitFor(() => expect(projectClient.listProjectsWithActivity).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.projectMetaById.proj_t?.status).toBe('archived'));
    expect(groupedSessionIds(result.current)).toEqual(['plain']);
    expect(quickSeen.length).toBeGreaterThan(0);
    expect(quickSeen.flat()).not.toContain('budget');
  });
});
