// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

const invokeDomain = vi.hoisted(() => vi.fn());

let mockLanguage: 'zh' | 'en' = 'zh';

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
}));

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain },
}));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh }, { en }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return {
    useI18n: () => ({
      t: mockLanguage === 'en' ? en : zh,
      language: mockLanguage,
    }),
  };
});

const listLoadState = { settled: true, loading: false, error: false, errorCode: null };
vi.mock('../../../src/renderer/stores/sessionListPagination', () => ({
  useSessionListLoadStore: () => listLoadState,
}));

const sessionUiState = {
  collapsedTiers: {} as Record<string, boolean>,
  setTierCollapsed: vi.fn(),
};
vi.mock('../../../src/renderer/stores/sessionUIStore', () => ({
  useSessionUIStore: (selector?: (state: typeof sessionUiState) => unknown) =>
    selector ? selector(sessionUiState) : sessionUiState,
}));

const appState = { openProjectSpacePage: vi.fn() };
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector?: (state: typeof appState) => unknown) =>
    selector ? selector(appState) : appState,
}));

import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { SidebarSessionList } from '../../../src/renderer/components/features/sidebar/SidebarSessionList';
import { SidebarProjectGroup } from '../../../src/renderer/components/features/sidebar/SidebarProjectGroup';
import type { SidebarSessionItemSharedProps } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { useSidebarSessionActions } from '../../../src/renderer/components/features/sidebar/useSidebarSessionActions';

const PICKED_FOLDER = '/workspace/weekly-report-helper';

function sharedSessionProps(): SidebarSessionItemSharedProps {
  return {
    unreadSessionIds: new Set(),
    automationSummariesBySessionId: {},
    currentSessionId: null,
    selectedSessionIds: new Set(),
    pinnedSessionIds: new Set(),
    renamingId: null,
    sessionRuntimes: new Map(),
    backgroundSessionMap: new Map(),
    sessionStates: {},
    hasNeedsInputForSession: () => false,
    searchQuery: '',
    messageSearchHitsBySessionId: {},
    replayEvidenceBySessionId: new Map(),
    reviewItemsBySessionId: {},
    trajectoryQualityBySessionId: {},
    multiSelectMode: false,
    hoveredSession: null,
    renameValue: '',
    renameInputRef: { current: null },
    setHoveredSession: vi.fn(),
    setRenameValue: vi.fn(),
    handleSelectSession: vi.fn(),
    handleContextMenu: vi.fn(),
    handleRenameSubmit: vi.fn(),
    handleRenameKeyDown: vi.fn(),
    handleDoubleClick: vi.fn(),
    handleOpenReplayEvidence: vi.fn(),
    handleSelectMessageSearchHit: vi.fn(),
    handleArchiveSession: vi.fn(),
  };
}

function mountSidebarList(lang: 'zh' | 'en') {
  mockLanguage = lang;
  const translations = lang === 'en' ? en : zh;
  const createSession = vi.fn(async () => ({ id: 'session-created' }));
  const setWorkingDirectory = vi.fn();
  const params = {
    collapseTimersRef: { current: {} },
    setCollapsingWorkspaces: vi.fn(),
    setWorkspaceExpanded: vi.fn(),
    isCreatingSession: false,
    creatingWorkspaceKey: null,
    setCreatingSessionMode: vi.fn(),
    setCreatingWorkspaceKey: vi.fn(),
    createSession,
    clearPlanningState: vi.fn(),
    setWorkingDirectory,
    multiSelectMode: false,
    toggleSelection: vi.fn(),
    searchQuery: '',
    messageSearchHitsBySessionId: {},
    setPendingSearchJump: vi.fn(),
    currentSessionId: null,
    switchSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    archiveSession: vi.fn(async () => undefined),
    openWorkspacePreview: vi.fn(),
    setProjectMetaById: vi.fn(),
    t: translations,
  } as unknown as Parameters<typeof useSidebarSessionActions>[0];

  const Harness: React.FC = () => {
    const actions = useSidebarSessionActions(params);
    const props = {
      groups: [
        {
          key: '__uncategorized__',
          name: translations.sidebarProject.plainChatTitle,
          path: '',
          paths: [],
          projectId: null,
          isUncategorized: true,
          sessions: [],
          latestActivityAt: 1700000000000,
        },
      ],
      isLoading: false,
      hasAnySessions: true,
      filteredSessionsEmpty: false,
      messageSearchLoading: false,
      messageSearchFailed: false,
      searchQuery: '',
      sessionStatusFilter: 'all',
      activeStatusFilterLabel: '',
      hasSearchFilters: false,
      projectMetaById: {},
      setProjectMetaById: vi.fn(),
      expandedWorkspaces: {},
      collapsingWorkspaces: {},
      expandedProjectDetails: {},
      projectDrawerKey: null,
      isCreatingSession: false,
      creatingWorkspaceKey: null,
      setProjectDrawerKey: vi.fn(),
      setExpandedProjectDetails: vi.fn(),
      handleToggleWorkspaceGroup: vi.fn(),
      handleOpenWorkspaceAssets: vi.fn(),
      handleNewWorkspaceChat: vi.fn(),
      handleOpenProjectArtifactSession: vi.fn(),
      handleStartProjectGoal: vi.fn(),
      handleSelectSession: vi.fn(),
      handleRenameSidebarProject: vi.fn(),
      handleSetSidebarProjectStatus: vi.fn(),
      handleSetSidebarProjectDescription: vi.fn(),
      createWorkspaceChat: actions.createWorkspaceChat,
      openWorkspacePreview: vi.fn(),
      sessionItemProps: sharedSessionProps(),
      cloudBadge: false,
      handleNewChat: vi.fn(),
      handleNewIndependentSpace: actions.handleNewIndependentSpace,
    } as unknown as React.ComponentProps<typeof SidebarSessionList>;
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(SidebarSessionList, props),
      React.createElement(ToastContainer),
    );
  };

  return {
    view: render(React.createElement(Harness)),
    createSession,
    setWorkingDirectory,
    translations,
  };
}

function mountProjectGroup(lang: 'zh' | 'en') {
  mockLanguage = lang;
  const translations = lang === 'en' ? en : zh;
  const createSession = vi.fn(async () => ({ id: 'session-group-created' }));
  const setWorkingDirectory = vi.fn();
  const params = {
    collapseTimersRef: { current: {} },
    setCollapsingWorkspaces: vi.fn(),
    setWorkspaceExpanded: vi.fn(),
    isCreatingSession: false,
    creatingWorkspaceKey: null,
    setCreatingSessionMode: vi.fn(),
    setCreatingWorkspaceKey: vi.fn(),
    createSession,
    clearPlanningState: vi.fn(),
    setWorkingDirectory,
    multiSelectMode: false,
    toggleSelection: vi.fn(),
    searchQuery: '',
    messageSearchHitsBySessionId: {},
    setPendingSearchJump: vi.fn(),
    currentSessionId: null,
    switchSession: vi.fn(async () => undefined),
    unarchiveSession: vi.fn(async () => undefined),
    archiveSession: vi.fn(async () => undefined),
    openWorkspacePreview: vi.fn(),
    setProjectMetaById: vi.fn(),
    t: translations,
  } as unknown as Parameters<typeof useSidebarSessionActions>[0];

  const Harness: React.FC = () => {
    const actions = useSidebarSessionActions(params);
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(SidebarProjectGroup, {
        group: {
          key: 'project:p1',
          name: 'weekly-report-helper',
          path: PICKED_FOLDER,
          paths: [PICKED_FOLDER],
          projectId: 'p1',
          isUncategorized: false,
          sessions: [],
          latestActivityAt: 1700000000000,
        },
        projectMetaById: { p1: { name: 'weekly-report-helper' } },
        setProjectMetaById: vi.fn(),
        hasSearchFilters: false,
        expandedWorkspaces: {},
        collapsingWorkspaces: {},
        expandedProjectDetails: {},
        projectDrawerKey: null,
        isCreatingSession: false,
        creatingWorkspaceKey: null,
        setProjectDrawerKey: vi.fn(),
        setExpandedProjectDetails: vi.fn(),
        handleToggleWorkspaceGroup: vi.fn(),
        handleOpenWorkspaceAssets: vi.fn(),
        handleNewWorkspaceChat: vi.fn(),
        handleOpenProjectArtifactSession: vi.fn(),
        handleStartProjectGoal: vi.fn(),
        handleSelectSession: vi.fn(),
        handleRenameSidebarProject: vi.fn(),
        handleSetSidebarProjectStatus: vi.fn(),
        handleSetSidebarProjectDescription: vi.fn(),
        createWorkspaceChat: actions.createWorkspaceChat,
        openWorkspacePreview: vi.fn(),
        buildProjectDrawerSessions: () => [],
        sessionItemProps: sharedSessionProps(),
      }),
      React.createElement(ToastContainer),
    );
  };

  return {
    view: render(React.createElement(Harness)),
    createSession,
    setWorkingDirectory,
    translations,
  };
}

describe('sidebar choose-folder entry points in Web mode vs Tauri mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLanguage = 'zh';
    useToastStore.setState({ toasts: [] });
    delete (window as any).__CODE_AGENT_TOKEN__;
    delete (window as any).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    cleanup();
    useToastStore.setState({ toasts: [] });
    delete (window as any).__CODE_AGENT_TOKEN__;
    delete (window as any).__TAURI_INTERNALS__;
  });

  for (const lang of ['zh', 'en'] as const) {
    describe(`Web mode (${lang})`, () => {
      it('clicking sidebar-choose-folder-entry shows deduplicated reselectWebHint toast with zero selectDirectory/createSession calls', async () => {
        (window as any).__CODE_AGENT_TOKEN__ = 'test-token';
        const { view, createSession, translations } = mountSidebarList(lang);
        const hint = translations.settings.workspace.actions.reselectWebHint;

        const entry = view.getByTestId('sidebar-choose-folder-entry');
        expect(entry.getAttribute('title')).toBe(hint);

        fireEvent.click(entry);
        await waitFor(() => {
          const alerts = view.getAllByRole('alert');
          expect(alerts).toHaveLength(1);
          expect(alerts[0].textContent).toContain(hint);
        });

        // Rapid second click must not stack duplicate toasts
        fireEvent.click(entry);
        await waitFor(() => {
          const alerts = view.getAllByRole('alert');
          expect(alerts).toHaveLength(1);
          expect(alerts[0].textContent).toContain(hint);
        });

        expect(invokeDomain).not.toHaveBeenCalled();
        expect(dialogMocks.open).not.toHaveBeenCalled();
        expect(createSession).not.toHaveBeenCalled();
      });

      it('clicking sidebar-tier-new-project shows deduplicated reselectWebHint toast and preserves aria-label', async () => {
        (window as any).__CODE_AGENT_TOKEN__ = 'test-token';
        const { view, createSession, translations } = mountSidebarList(lang);
        const hint = translations.settings.workspace.actions.reselectWebHint;

        const tierButton = view.getByTestId('sidebar-tier-new-project');
        expect(tierButton.getAttribute('title')).toBe(hint);
        expect(tierButton.getAttribute('aria-label')).toBe(translations.sidebarProject.tierNewProject);

        fireEvent.click(tierButton);
        await waitFor(() => {
          const alerts = view.getAllByRole('alert');
          expect(alerts).toHaveLength(1);
          expect(alerts[0].textContent).toContain(hint);
        });

        fireEvent.click(tierButton);
        await waitFor(() => {
          const alerts = view.getAllByRole('alert');
          expect(alerts).toHaveLength(1);
          expect(alerts[0].textContent).toContain(hint);
        });

        expect(invokeDomain).not.toHaveBeenCalled();
        expect(dialogMocks.open).not.toHaveBeenCalled();
        expect(createSession).not.toHaveBeenCalled();
      });

      it('clicking group more-menu choose-working-directory renders deduplicated reselectWebHint toast with zero selectDirectory/createSession calls', async () => {
        (window as any).__CODE_AGENT_TOKEN__ = 'test-token';
        const { view, createSession, translations } = mountProjectGroup(lang);
        const hint = translations.settings.workspace.actions.reselectWebHint;
        const moreLabel = translations.sidebarProject.moreActions.replace('{name}', 'weekly-report-helper');

        fireEvent.click(view.getByRole('button', { name: moreLabel }));
        const menuItem = view.getByRole('menuitem', { name: translations.sidebar.selectDirectoryTitle });
        expect(menuItem.getAttribute('title')).toBe(hint);
        fireEvent.click(menuItem);

        await waitFor(() => {
          const alerts = view.getAllByRole('alert');
          expect(alerts).toHaveLength(1);
          expect(alerts[0].textContent).toContain(hint);
        });
        expect(view.queryByRole('menuitem')).toBeNull();

        // Click again to verify deduplication
        fireEvent.click(view.getByRole('button', { name: moreLabel }));
        fireEvent.click(view.getByRole('menuitem', { name: translations.sidebar.selectDirectoryTitle }));
        await waitFor(() => {
          const alerts = view.getAllByRole('alert');
          expect(alerts).toHaveLength(1);
          expect(alerts[0].textContent).toContain(hint);
        });

        expect(invokeDomain).not.toHaveBeenCalled();
        expect(dialogMocks.open).not.toHaveBeenCalled();
        expect(createSession).not.toHaveBeenCalled();
      });
    });
  }

  describe('Tauri mode', () => {
    it('clicking sidebar-choose-folder-entry calls pickNativeDirectory, WORKSPACE.setCurrent, and creates a session bound to the chosen directory', async () => {
      (window as any).__TAURI_INTERNALS__ = {};
      dialogMocks.open.mockResolvedValueOnce(PICKED_FOLDER);
      invokeDomain.mockResolvedValueOnce(PICKED_FOLDER);

      const { view, createSession, setWorkingDirectory, translations } = mountSidebarList('zh');
      const entry = view.getByTestId('sidebar-choose-folder-entry');
      expect(entry.getAttribute('title')).toBeNull();

      fireEvent.click(entry);

      await waitFor(() => {
        expect(createSession).toHaveBeenCalledTimes(1);
      });
      expect(dialogMocks.open).toHaveBeenCalledWith({
        directory: true,
        multiple: false,
        title: translations.sidebar.selectDirectoryTitle,
      });
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.WORKSPACE, 'setCurrent', {
        dir: PICKED_FOLDER,
      });
      expect(createSession).toHaveBeenCalledWith(translations.sidebar.newSessionTitle, {
        workingDirectory: PICKED_FOLDER,
      });
      expect(setWorkingDirectory).toHaveBeenCalledWith(PICKED_FOLDER);
      expect(view.queryByRole('alert')).toBeNull();
    });

    it('clicking sidebar-tier-new-project calls pickNativeDirectory, WORKSPACE.setCurrent, and creates a session bound to the chosen directory', async () => {
      (window as any).__TAURI_INTERNALS__ = {};
      dialogMocks.open.mockResolvedValueOnce(PICKED_FOLDER);
      invokeDomain.mockResolvedValueOnce(PICKED_FOLDER);

      const { view, createSession, setWorkingDirectory, translations } = mountSidebarList('zh');
      const tierButton = view.getByTestId('sidebar-tier-new-project');
      expect(tierButton.getAttribute('title')).toBe(translations.sidebarProject.tierNewProject);

      fireEvent.click(tierButton);

      await waitFor(() => {
        expect(createSession).toHaveBeenCalledTimes(1);
      });
      expect(dialogMocks.open).toHaveBeenCalledWith({
        directory: true,
        multiple: false,
        title: translations.sidebar.selectDirectoryTitle,
      });
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.WORKSPACE, 'setCurrent', {
        dir: PICKED_FOLDER,
      });
      expect(createSession).toHaveBeenCalledWith(translations.sidebar.newSessionTitle, {
        workingDirectory: PICKED_FOLDER,
      });
      expect(setWorkingDirectory).toHaveBeenCalledWith(PICKED_FOLDER);
      expect(view.queryByRole('alert')).toBeNull();
    });

    it('clicking group more-menu choose-working-directory calls pickNativeDirectory, WORKSPACE.setCurrent, and creates a session bound to the chosen directory', async () => {
      (window as any).__TAURI_INTERNALS__ = {};
      dialogMocks.open.mockResolvedValueOnce(PICKED_FOLDER);
      invokeDomain.mockResolvedValueOnce(PICKED_FOLDER);

      const { view, createSession, setWorkingDirectory, translations } = mountProjectGroup('zh');
      const moreLabel = translations.sidebarProject.moreActions.replace('{name}', 'weekly-report-helper');

      fireEvent.click(view.getByRole('button', { name: moreLabel }));
      const menuItem = view.getByRole('menuitem', { name: translations.sidebar.selectDirectoryTitle });
      expect(menuItem.getAttribute('title')).toBeNull();
      fireEvent.click(menuItem);

      await waitFor(() => {
        expect(createSession).toHaveBeenCalledTimes(1);
      });
      expect(dialogMocks.open).toHaveBeenCalledWith({
        directory: true,
        multiple: false,
        title: translations.sidebar.selectDirectoryTitle,
      });
      expect(invokeDomain).toHaveBeenCalledWith(IPC_DOMAINS.WORKSPACE, 'setCurrent', {
        dir: PICKED_FOLDER,
      });
      expect(createSession).toHaveBeenCalledWith(translations.sidebar.newSessionTitle, {
        workingDirectory: PICKED_FOLDER,
      });
      expect(setWorkingDirectory).toHaveBeenCalledWith(PICKED_FOLDER);
      expect(view.queryByRole('alert')).toBeNull();
    });
  });
});
