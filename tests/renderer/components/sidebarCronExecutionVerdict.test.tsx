// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SidebarSessionList } from '../../../src/renderer/components/features/sidebar/SidebarSessionList';
import type { SidebarSessionItemSharedProps } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { useSessionListLoadStore } from '../../../src/renderer/stores/sessionListPagination';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { buildSidebarProjectSummary } from '../../../src/renderer/utils/sidebarProjectSummary';

const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const [{ zh }, { en }] = await Promise.all([
    import('../../../src/renderer/i18n/zh'),
    import('../../../src/renderer/i18n/en'),
  ]);
  return {
    useI18n: () => ({ t: i18nState.language === 'zh' ? zh : en, language: i18nState.language }),
  };
});

afterEach(() => {
  i18nState.language = 'zh';
  cleanup();
  useAppStore.setState({ language: 'zh' });
  useSessionStore.setState({ runningSessionIds: new Set(), sessionRuntimes: new Map() });
  useCronStore.setState({ latestExecutions: {}, executionsByJobId: {}, recentExecutions: [] });
});

function makeScheduledSession(
  id: string,
  title: string,
  updatedAt: number,
  jobId: string,
  kind: 'cron' | 'heartbeat' = 'cron',
): SessionWithMeta {
  return {
    id,
    title,
    type: kind === 'heartbeat' ? 'heartbeat' : 'schedule',
    status: 'completed',
    createdAt: updatedAt,
    updatedAt,
    messageCount: 4,
    turnCount: 2,
    workingDirectory: '/repo/workspace',
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    origin: { kind, id: jobId, name: title },
  };
}

function makeSharedSessionProps(): SidebarSessionItemSharedProps {
  return {
    unreadSessionIds: new Set(),
    automationSummariesBySessionId: {},
    cronRunAggregatesByTaskId: {},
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

function seedOutcomeFixture(language: 'zh' | 'en') {
  i18nState.language = language;
  useAppStore.setState({ language });
  useSessionListLoadStore.setState({ settled: true, loading: false, error: false, errorCode: null });

  const sessions: SessionWithMeta[] = [
    makeScheduledSession('cron-clean', '[Schedule] 正常完成运行', 16, 'job-clean'),
    makeScheduledSession('cron-denied', '[Schedule] 权限被拒运行', 15, 'job-denied'),
    makeScheduledSession('cron-partial', '[Schedule] 部分完成运行', 14, 'job-partial'),
    makeScheduledSession('cron-incomplete', '[Schedule] 无产出运行', 13, 'job-incomplete'),
    makeScheduledSession('cron-skipped', '[Heartbeat] 略过唤醒运行', 12, 'job-skipped', 'heartbeat'),
    makeScheduledSession('cron-failed-exec', '[Schedule] 执行记录失败运行', 11, 'job-failed-exec'),
    makeScheduledSession('cron-interrupted-exec', '[Schedule] 执行记录中断运行', 10, 'job-interrupted-exec'),
  ];

  useCronStore.setState({
    latestExecutions: {
      'job-clean': {
        id: 'exec-clean',
        jobId: 'job-clean',
        sessionId: 'cron-clean',
        status: 'completed',
        scheduledAt: 1,
        startedAt: 1,
        completedAt: 2,
        retryAttempt: 0,
        result: { digest: { artifacts: ['report.md'] } },
      },
      'job-denied': {
        id: 'exec-denied',
        jobId: 'job-denied',
        sessionId: 'cron-denied',
        status: 'completed',
        scheduledAt: 1,
        startedAt: 1,
        completedAt: 2,
        retryAttempt: 0,
        result: {
          permissionDenied: {
            count: 1,
            steps: [{ tool: 'Bash', summary: 'Write report', reason: 'user' }],
          },
        },
      },
      'job-partial': {
        id: 'exec-partial',
        jobId: 'job-partial',
        sessionId: 'cron-partial',
        status: 'completed',
        scheduledAt: 1,
        startedAt: 1,
        completedAt: 2,
        retryAttempt: 0,
        result: {
          permissionDenied: {
            count: 1,
            partialReport: true,
            steps: [{ tool: 'Bash', summary: 'Write extra appendix', reason: 'user' }],
          },
        },
      },
    },
    recentExecutions: [
      {
        id: 'exec-incomplete',
        jobId: 'job-incomplete',
        sessionId: 'cron-incomplete',
        status: 'completed',
        scheduledAt: 1,
        startedAt: 1,
        completedAt: 2,
        retryAttempt: 0,
        result: { digest: { notDone: true, summary: 'No report generated' } },
      },
      {
        id: 'exec-skipped',
        jobId: 'job-skipped',
        sessionId: 'cron-skipped',
        status: 'completed',
        scheduledAt: 1,
        startedAt: 1,
        completedAt: 2,
        retryAttempt: 0,
        result: { status: 'skipped', skipReason: 'quiet_hours' },
      },
    ],
    executionsByJobId: {
      'job-failed-exec': [
        {
          id: 'exec-failed',
          jobId: 'job-failed-exec',
          sessionId: 'cron-failed-exec',
          status: 'failed',
          scheduledAt: 1,
          startedAt: 1,
          completedAt: 2,
          retryAttempt: 0,
          error: 'delivery failed',
        },
      ],
      'job-interrupted-exec': [
        {
          id: 'exec-interrupted',
          jobId: 'job-interrupted-exec',
          sessionId: 'cron-interrupted-exec',
          status: 'interrupted',
          scheduledAt: 1,
          startedAt: 1,
          completedAt: 2,
          retryAttempt: 0,
        },
      ],
    },
  });

  const group = {
    key: 'project:p1',
    name: 'workspace',
    path: '/repo/workspace',
    paths: ['/repo/workspace'],
    projectId: 'p1',
    isUncategorized: false,
    sessions,
    latestActivityAt: 16,
  };

  render(
    <SidebarSessionList
      groups={[group]}
      isLoading={false}
      hasAnySessions
      filteredSessionsEmpty={false}
      messageSearchLoading={false}
      messageSearchFailed={false}
      searchQuery=""
      sessionStatusFilter="all"
      activeStatusFilterLabel=""
      projectMetaById={{ p1: { name: 'workspace' } }}
      setProjectMetaById={vi.fn()}
      hasSearchFilters={false}
      expandedWorkspaces={{ 'project:p1': true }}
      collapsingWorkspaces={{}}
      expandedProjectDetails={{}}
      projectDrawerKey="project:p1"
      isCreatingSession={false}
      creatingWorkspaceKey={null}
      setProjectDrawerKey={vi.fn()}
      setExpandedProjectDetails={vi.fn()}
      handleToggleWorkspaceGroup={vi.fn()}
      handleOpenWorkspaceAssets={vi.fn()}
      handleNewWorkspaceChat={vi.fn()}
      handleOpenProjectArtifactSession={vi.fn()}
      handleStartProjectGoal={vi.fn()}
      handleSelectSession={vi.fn()}
      handleRenameSidebarProject={vi.fn()}
      handleSetSidebarProjectStatus={vi.fn()}
      handleSetSidebarProjectDescription={vi.fn()}
      createWorkspaceChat={vi.fn()}
      openWorkspacePreview={vi.fn()}
      handleNewChat={vi.fn()}
      handleNewIndependentSpace={vi.fn()}
      sessionItemProps={makeSharedSessionProps()}
    />,
  );

  const expandAllText = languages[language].sidebarProject.expandAll.replace(
    '{count}',
    String(sessions.length),
  );
  const expandMore = screen.queryByText(expandAllText);
  if (expandMore) {
    fireEvent.click(expandMore);
  }
  return group;
}

describe('SidebarSessionItem and SidebarProjectDrawer cron execution verdict consistency (PR#4613 I1)', () => {
  it.each(['zh', 'en'] as const)(
    'does not fall back to green completed in SidebarSessionItem when cronExecution failed or was incomplete (%s)',
    (language) => {
      seedOutcomeFixture(language);
      const copy = language === 'zh' ? languages.zh : languages.en;

      const cleanRow = screen.getByTestId('sidebar-session-cron-clean');
      expect(cleanRow.querySelector('[data-testid="sidebar-cron-run-completed"]')?.textContent).toBe(
        copy.outcomeWords.completed.badge.label,
      );

      const failedExecRow = screen.getByTestId('sidebar-session-cron-failed-exec');
      expect(failedExecRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
      expect(failedExecRow.querySelector('.bg-mark-danger')).toBeTruthy();

      const interruptedExecRow = screen.getByTestId('sidebar-session-cron-interrupted-exec');
      expect(interruptedExecRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
      expect(interruptedExecRow.querySelector('.bg-mark-warning\\/60')).toBeTruthy();

      const deniedRow = screen.getByTestId('sidebar-session-cron-denied');
      expect(deniedRow.querySelector('[data-testid="sidebar-cron-permission-denied"]')?.textContent).toBe(
        copy.cronCenter.permissionDeniedBadge,
      );
      expect(deniedRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();

      const partialRow = screen.getByTestId('sidebar-session-cron-partial');
      expect(partialRow.querySelector('[data-testid="sidebar-cron-permission-denied"]')?.textContent).toBe(
        copy.cronCenter.partialReportBadge,
      );
      expect(partialRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();

      const incompleteRow = screen.getByTestId('sidebar-session-cron-incomplete');
      expect(incompleteRow.querySelector('[data-testid="sidebar-cron-run-incomplete"]')?.textContent).toBe(
        copy.cronCenter.incompleteBadge,
      );
      expect(incompleteRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();

      const skippedRow = screen.getByTestId('sidebar-session-cron-skipped');
      expect(skippedRow.querySelector('[data-testid="sidebar-cron-run-skipped"]')?.textContent).toBe(
        copy.cronWakeCadence.skippedBadge,
      );
      expect(skippedRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
    },
  );

  it.each(['zh', 'en'] as const)(
    'projects actual cronExecution outcome onto SidebarProjectDrawer cards and project summary instead of green completed (%s)',
    (language) => {
      const group = seedOutcomeFixture(language);
      const copy = language === 'zh' ? languages.zh : languages.en;
      const drawer = screen.getByRole('dialog');
      const findDrawerCard = (nameFragment: string) => {
        const card = Array.from(drawer.querySelectorAll('button')).find((button) =>
          button.textContent?.includes(nameFragment),
        );
        expect(card).toBeTruthy();
        return card!;
      };
      const completedDrawerLabel =
        language === 'zh' ? '已完成' : copy.outcomeWords.completed.timeline.label;

      const cleanCard = findDrawerCard('正常完成运行');
      expect(cleanCard.textContent).toContain(completedDrawerLabel);
      expect(cleanCard.innerHTML).toContain('text-badge-success');

      const deniedCard = findDrawerCard('权限被拒运行');
      expect(deniedCard.textContent).toContain(copy.cronCenter.permissionDeniedBadge);
      expect(deniedCard.textContent).not.toContain(completedDrawerLabel);
      expect(deniedCard.innerHTML).toContain('text-badge-warning');
      expect(deniedCard.innerHTML).not.toContain('text-badge-success');

      const partialCard = findDrawerCard('部分完成运行');
      expect(partialCard.textContent).toContain(
        copy.cronCenter.partialReportBadge ?? copy.cronCenter.incompleteBadge,
      );
      expect(partialCard.textContent).not.toContain(completedDrawerLabel);
      expect(partialCard.innerHTML).toContain('text-badge-warning');
      expect(partialCard.innerHTML).not.toContain('text-badge-success');

      const incompleteCard = findDrawerCard('无产出运行');
      expect(incompleteCard.textContent).toContain(copy.cronCenter.incompleteBadge);
      expect(incompleteCard.textContent).not.toContain(completedDrawerLabel);
      expect(incompleteCard.innerHTML).toContain('text-badge-warning');
      expect(incompleteCard.innerHTML).not.toContain('text-badge-success');

      const skippedCard = findDrawerCard('略过唤醒运行');
      expect(skippedCard.textContent).toContain(copy.cronWakeCadence.skippedBadge);
      expect(skippedCard.textContent).not.toContain(completedDrawerLabel);
      expect(skippedCard.innerHTML).not.toContain('text-badge-success');

      const failedCard = findDrawerCard('执行记录失败运行');
      expect(failedCard.textContent).toContain(copy.common.error);
      expect(failedCard.textContent).not.toContain(completedDrawerLabel);
      expect(failedCard.innerHTML).toContain('text-badge-danger');
      expect(failedCard.innerHTML).not.toContain('text-badge-success');

      const interruptedCard = findDrawerCard('执行记录中断运行');
      expect(interruptedCard.textContent).toContain(copy.common.incomplete);
      expect(interruptedCard.textContent).not.toContain(completedDrawerLabel);
      expect(interruptedCard.innerHTML).toContain('text-badge-warning');
      expect(interruptedCard.innerHTML).not.toContain('text-badge-success');

      // Group summary attention count includes denied + partial + incomplete + failed + interrupted (5)
      const cronState = useCronStore.getState();
      const summary = buildSidebarProjectSummary({
        group,
        backgroundSessionMap: new Map(),
        sessionRuntimes: new Map(),
        sessionStates: {},
        cronExecutionLookup: cronState,
      });
      expect(summary.attentionCount).toBe(5);
    },
  );
});
