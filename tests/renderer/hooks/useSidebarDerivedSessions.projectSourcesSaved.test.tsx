// @vitest-environment jsdom
// FB-5226: a chat whose project folder went missing opens Edit project from the chat card. After the
// user picks another folder and saves there, the sidebar row of the same project must drop its
// "folder no longer exists" warning at once, without a reload, and other projects stay as they were.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ProjectDetail, ProjectSource } from '../../../src/shared/contract/project';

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

function source(projectId: string, path: string, missing: boolean): ProjectSource {
  return {
    id: `src_${projectId}_${path.split('/').pop()}`,
    projectId,
    path,
    canonicalPath: path,
    role: 'primary',
    access: 'read_write',
    trustState: missing ? 'blocked' : 'trusted',
    ...(missing ? { trustFailureKind: 'source_missing' as const } : {}),
    identityDev: '1',
    identityIno: missing ? '2' : '3',
    createdAt: 1,
    updatedAt: 1,
  };
}

function detail(projectId: string, name: string, primary: ProjectSource): ProjectDetail {
  return {
    project: {
      id: projectId, name, description: '', workspacePath: primary.path, workspaceKey: projectId,
      status: 'active', createdAt: 1, updatedAt: 1, archivedAt: null, sourceRevision: 1,
    },
    sources: [primary],
    goals: [],
    roles: [],
    sessionIds: [`chat_${projectId}`],
  };
}

const mocks = vi.hoisted(() => ({
  getProjectDetail: vi.fn(),
  updateProject: vi.fn(),
  invokeDomain: vi.fn(),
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
vi.mock('../../../src/renderer/services/projectClient', () => ({
  listProjectsWithActivity: vi.fn(async () => []),
  getProjectDetail: mocks.getProjectDetail,
  getProjectArtifacts: vi.fn(async () => []),
  getProjectSourceGitStates: vi.fn(async () => []),
  updateProject: mocks.updateProject,
  deleteProject: vi.fn(),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: vi.fn(async () => ({})), invokeDomain: mocks.invokeDomain, on: () => () => undefined },
}));
vi.mock('../../../src/renderer/utils/platform', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/renderer/utils/platform')>(),
  isWebMode: () => true,
  isTauriMode: () => false,
}));
vi.mock('../../../src/renderer/utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: en, language: 'en' }) };
});

import { useSidebarDerivedSessions } from '../../../src/renderer/components/features/sidebar/useSidebarDerivedSessions';
import { ProjectSettingsDialog } from '../../../src/renderer/components/ProjectSettingsDialog';

const FLOWERS = '/x/neo-e2e/flowers';
const GARDEN = '/x/neo-e2e/garden';
const OTHER = '/x/neo-e2e/other';

beforeEach(() => {
  vi.clearAllMocks();
  state.session.sessions = [
    { id: 'chat_proj_flowers', title: 'Flower show names', projectId: 'proj_flowers', workingDirectory: FLOWERS, status: 'idle', messageCount: 2, turnCount: 1, updatedAt: 300 },
    { id: 'chat_proj_other', title: 'Other chat', projectId: 'proj_other', workingDirectory: OTHER, status: 'idle', messageCount: 2, turnCount: 1, updatedAt: 200 },
  ];
  mocks.getProjectDetail.mockImplementation(async (projectId: string) => (projectId === 'proj_flowers'
    ? detail('proj_flowers', 'Flowers', source('proj_flowers', FLOWERS, true))
    : detail('proj_other', 'Other', source('proj_other', OTHER, true))));
  mocks.updateProject.mockImplementation(async () => detail('proj_flowers', 'Flowers', source('proj_flowers', GARDEN, false)));
  mocks.invokeDomain.mockResolvedValue({ state: 'trusted' });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('sidebar missing-folder warning after Edit project save', () => {
  it('clears the warning of the saved project only, without refetching the sidebar details', async () => {
    const { result } = renderHook(() => useSidebarDerivedSessions({ canOpenSessionReplay: false }));
    await waitFor(() => expect(result.current.projectMetaById.proj_flowers?.folderMissing).toBe(true));
    await waitFor(() => expect(result.current.projectMetaById.proj_other?.folderMissing).toBe(true));
    const otherBefore = result.current.projectMetaById.proj_other;
    const sidebarFetches = mocks.getProjectDetail.mock.calls.length;

    // Same dialog the chat card's Re-select folder opens (ProjectTrustConfirmCard → ProjectSettingsDialog).
    const onSaved = vi.fn();
    render(<ProjectSettingsDialog projectId="proj_flowers" open onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Re-select folder' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Re-select folder' }), { target: { value: GARDEN } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this folder' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    });
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(result.current.projectMetaById.proj_flowers?.folderMissing).toBe(false));
    expect(result.current.projectMetaById.proj_flowers?.primaryPath).toBe(GARDEN);
    expect(result.current.projectMetaById.proj_other).toBe(otherBefore);
    expect(result.current.projectMetaById.proj_other?.folderMissing).toBe(true);
    // Only the dialog's own load (one call) happened after the sidebar fetched; the save did not refetch.
    expect(mocks.getProjectDetail.mock.calls.length).toBe(sidebarFetches + 1);
  });
});
