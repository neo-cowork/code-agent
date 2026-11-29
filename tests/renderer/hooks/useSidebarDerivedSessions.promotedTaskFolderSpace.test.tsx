// @vitest-environment jsdom
// A task-folder project the user promoted to a space keeps its chats in the space group, and the
// sidebar fetches that space's details (goals, artifacts, roles, folderMissing) like any other space.
// Its chats are not pinned (they predate the promotion), so the task-folder rule alone would send
// them to Quick chats; the space catalog the hook already loads must win before the details fetch.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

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

const projectClient = vi.hoisted(() => ({
  listProjectsWithActivity: vi.fn(async () => [
    {
      id: 'proj_t',
      name: 'Family budget',
      status: 'active',
      createdAt: 1,
      updatedAt: 10,
      activeTopicCount: 0,
      lastActivityAt: null,
      visibleSessionCount: 1,
      spacePromotedAt: 5,
      workspacePath: '/x/Neo/任务_1104_family-budget',
    },
  ]),
  getProjectDetail: vi.fn(async (projectId: string) => ({
    project: { id: projectId, name: 'Family budget', status: 'active', description: '', updatedAt: 10, spacePromotedAt: 5 },
    sources: [],
    goals: [{ id: 'g1', goal: 'Close November books', status: 'active', updatedAt: 9 }],
    roles: [],
    sessionIds: ['budget'],
  })),
  getProjectArtifacts: vi.fn(async () => []),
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

import { useSidebarDerivedSessions } from '../../../src/renderer/components/features/sidebar/useSidebarDerivedSessions';

beforeEach(() => {
  vi.clearAllMocks();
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
});
