// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { deriveSessionWorkbenchSnapshot } from '../../../src/shared/contract/sessionWorkspace';
import { SidebarProjectDrawer } from '../../../src/renderer/components/features/sidebar/SidebarProjectDrawer';
import { SidebarProjectGroup } from '../../../src/renderer/components/features/sidebar/SidebarProjectGroup';
import type { SidebarSessionItemSharedProps } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { SidebarSessionList } from '../../../src/renderer/components/features/sidebar/SidebarSessionList';
import { languages, type Language } from '../../../src/renderer/i18n';
import { interpolatePlural } from '../../../src/renderer/i18n/interpolate';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionListLoadStore } from '../../../src/renderer/stores/sessionListPagination';

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAppStore.setState({ language: 'zh' });
});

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

function renderGroup(overrides: Partial<Parameters<typeof SidebarProjectGroup>[0]> = {}) {
  const props: Parameters<typeof SidebarProjectGroup>[0] = {
    group: {
      key: 'project:p1',
      name: 'report',
      path: '/Users/alice/work/report',
      paths: ['/Users/alice/work/report'],
      projectId: 'p1',
      isUncategorized: false,
      sessions: [],
      latestActivityAt: 1700000000000,
    },
    projectMetaById: { p1: { name: 'report' } },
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
    createWorkspaceChat: vi.fn(),
    openWorkspacePreview: vi.fn(),
    buildProjectDrawerSessions: () => [],
    sessionItemProps: sharedSessionProps(),
    ...overrides,
  };
  return { props, ...render(<SidebarProjectGroup {...props} />) };
}

function renderDrawer(language: Language, sessionSummary?: string) {
  useAppStore.setState({ language });
  return render(
    <SidebarProjectDrawer
      title="foo"
      summaryLine="foo"
      paths={['/Users/alice/work/foo']}
      onClose={vi.fn()}
      onOpenSession={vi.fn()}
      summary={{
        displayName: 'foo',
        sessionCount: 1,
        unfinishedCount: 0,
        needsInputCount: 0,
        pendingApprovalCount: 0,
        attentionCount: 0,
        runningCount: 0,
        reviewIssueCount: 0,
        artifactCount: 0,
        goalCount: 0,
        latestActivityAt: 1700000000000,
      }}
      sessions={[
        {
          id: 'session-1',
          title: 'Q3 revenue summary',
          statusLabel: language === 'zh' ? '空闲' : 'Idle',
          statusToneClassName: 'text-zinc-400',
          showStatusBadge: false,
          typeLabel: null,
          summary: sessionSummary,
          lastActiveTitle: '2026-11-28 12:00:00',
          workingDirectory: '/Users/alice/work/foo',
          isCurrent: false,
          messageCount: 3,
          turnCount: 1,
          hasDeliverySignals: false,
          replayEvidenceCount: 0,
          pendingReviewCount: 0,
        },
      ]}
    />,
  );
}

describe('SidebarProjectDrawer chat subtitle fallback', () => {
  it.each(['zh', 'en'] as const)(
    'shows interpolated messageCount instead of workingDirectory path when summary is absent (%s)',
    (language) => {
      const { getByRole } = renderDrawer(language);
      const t = languages[language];
      const expectedSubtitle = interpolatePlural(t.sidebarProject.messageCount, 3);
      const cardLabel = t.sidebarProject.openProjectSession.replace('{title}', 'Q3 revenue summary');
      const card = getByRole('button', { name: cardLabel });
      const subtitle = card.querySelector('div.mt-0\\.5 > span');

      expect(subtitle?.textContent).toBe(expectedSubtitle);
      expect(card.textContent).not.toContain('/');
      expect(card.textContent).not.toContain('~');
    },
  );

  it('prefers summary over messageCount when summary is present', () => {
    const { getByRole } = renderDrawer('en', 'Key takeaways ready');
    const cardLabel = languages.en.sidebarProject.openProjectSession.replace('{title}', 'Q3 revenue summary');
    const card = getByRole('button', { name: cardLabel });
    const subtitle = card.querySelector('div.mt-0\\.5 > span');

    expect(subtitle?.textContent).toBe('Key takeaways ready');
  });

  it.each([
    { language: 'zh', plainChat: false },
    { language: 'en', plainChat: false },
    { language: 'en', plainChat: true },
  ] as const)(
    'hides workspace-only or plain-chat summaries in SidebarSessionList ($language, plain chat: $plainChat)',
    ({ language, plainChat }) => {
      useAppStore.setState({ language });
      useSessionListLoadStore.setState({ settled: true, loading: false, error: false, errorCode: null });
      const workingDirectory = '/Users/alice/work/foo';
      const group = {
        key: workingDirectory,
        name: 'foo',
        path: workingDirectory,
        paths: [workingDirectory],
        isUncategorized: false,
        latestActivityAt: 1700000000000,
        sessions: [
          {
            id: 'session-ws-1',
            title: 'Q3 revenue summary',
            modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
            createdAt: 1700000000000,
            updatedAt: 1700000000000,
            workingDirectory,
            messageCount: 4,
            turnCount: 2,
            status: 'idle' as const,
            workbenchSnapshot: deriveSessionWorkbenchSnapshot([], {
              workingDirectory: plainChat ? null : workingDirectory,
              locale: language,
            }),
          },
        ],
      };
      const baseGroupProps = {
        projectMetaById: {},
        setProjectMetaById: vi.fn(),
        hasSearchFilters: false,
        expandedWorkspaces: {},
        collapsingWorkspaces: {},
        expandedProjectDetails: {},
        projectDrawerKey: workingDirectory,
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
        createWorkspaceChat: vi.fn(),
        openWorkspacePreview: vi.fn(),
        sessionItemProps: sharedSessionProps(),
      };
      const { getByRole } = render(
        <SidebarSessionList
          {...baseGroupProps}
          groups={[group]}
          isLoading={false}
          hasAnySessions
          filteredSessionsEmpty={false}
          messageSearchLoading={false}
          messageSearchFailed={false}
          searchQuery=""
          sessionStatusFilter="all"
          activeStatusFilterLabel=""
          handleNewChat={vi.fn()}
          handleNewIndependentSpace={vi.fn()}
        />,
      );

      const t = languages[language];
      const expectedSubtitle = interpolatePlural(t.sidebarProject.messageCount, 4);
      const cardLabel = t.sidebarProject.openProjectSession.replace('{title}', 'Q3 revenue summary');
      const card = getByRole('button', { name: cardLabel });
      const subtitle = card.querySelector('div.mt-0\\.5 > span');

      expect(subtitle?.textContent).toBe(expectedSubtitle);
      expect(card.textContent).not.toContain('/');
      expect(card.textContent).not.toContain('~');
    },
  );
});

describe('SidebarProjectGroup header hover title', () => {
  it('appends distinct folder names joined with · and omits paths', () => {
    const { container } = renderGroup({
      group: {
        key: 'project:p1',
        name: 'report',
        path: '/Users/alice/work/report',
        paths: ['/Users/alice/work/report', '/Users/alice/Desktop/report-2'],
        projectId: 'p1',
        isUncategorized: false,
        sessions: [],
        latestActivityAt: 1700000000000,
      },
      projectMetaById: { p1: { name: 'report' } },
    });
    const header = container.querySelector('[data-sidebar-group-phase] > div[title]');

    expect(header?.getAttribute('title')).toBe('report · report-2');
    expect(header?.getAttribute('title')).not.toContain('/');
    expect(header?.getAttribute('title')).not.toContain('~');
  });

  it('shows only displayName when the single path folder name equals displayName', () => {
    const { container } = renderGroup({
      group: {
        key: 'project:p1',
        name: 'report',
        path: '/Users/alice/work/report',
        paths: ['/Users/alice/work/report'],
        projectId: 'p1',
        isUncategorized: false,
        sessions: [],
        latestActivityAt: 1700000000000,
      },
      projectMetaById: { p1: { name: 'report' } },
    });
    const header = container.querySelector('[data-sidebar-group-phase] > div[title]');

    expect(header?.getAttribute('title')).toBe('report');
  });

  it('splits Windows backslashes and de-duplicates extra folder names', () => {
    const { container } = renderGroup({
      group: {
        key: 'project:p1',
        name: 'report',
        path: 'C:\\Users\\alice\\work\\report',
        paths: [
          'C:\\Users\\alice\\work\\report',
          'C:\\Users\\alice\\Desktop\\drafts\\',
          '/Users/alice/Documents/drafts',
        ],
        projectId: 'p1',
        isUncategorized: false,
        sessions: [],
        latestActivityAt: 1700000000000,
      },
      projectMetaById: { p1: { name: 'report' } },
    });
    const header = container.querySelector('[data-sidebar-group-phase] > div[title]');

    expect(header?.getAttribute('title')).toBe('report · drafts');
  });
});
