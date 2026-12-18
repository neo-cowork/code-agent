import { describe, expect, it } from 'vitest';
import { sidebarEn, sidebarZh } from '../../../src/renderer/i18n/sidebar';
import {
  buildSidebarProjectSummary,
  formatSidebarProjectSummaryLine,
  primarySourceFolderMissing,
} from '../../../src/renderer/utils/sidebarProjectSummary';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import type { WorkspaceGroup } from '../../../src/renderer/utils/workspaceGrouping';

function makeSession(overrides: Partial<SessionWithMeta>): SessionWithMeta {
  return {
    id: overrides.id ?? 'session',
    title: overrides.title ?? 'Session',
    createdAt: overrides.createdAt ?? 1,
    updatedAt: overrides.updatedAt ?? 1,
    modelConfig: { provider: 'test' as any, model: 'test' },
    messageCount: overrides.messageCount ?? 0,
    turnCount: overrides.turnCount ?? 0,
    ...overrides,
  } as SessionWithMeta;
}

function makeGroup(sessions: SessionWithMeta[]): WorkspaceGroup {
  return {
    key: '/repo/code-agent',
    name: 'code-agent',
    path: '/repo/code-agent',
    paths: ['/repo/code-agent'],
    isUncategorized: false,
    projectId: 'proj-code-agent',
    sessions,
    latestActivityAt: Math.max(...sessions.map((session) => session.updatedAt || 0)),
  };
}

describe('buildSidebarProjectSummary', () => {
  it('counts running, pending approval, and attention sessions for a workspace group', () => {
    const sessions = [
      makeSession({ id: 'running', messageCount: 3, turnCount: 1, status: 'running', updatedAt: 100 }),
      makeSession({ id: 'approval', messageCount: 3, turnCount: 1, updatedAt: 90 }),
      makeSession({ id: 'error', messageCount: 3, turnCount: 1, status: 'error', updatedAt: 80 }),
      makeSession({ id: 'done', messageCount: 6, turnCount: 2, status: 'completed', updatedAt: 70 }),
    ];

    const summary = buildSidebarProjectSummary({
      group: makeGroup(sessions),
      backgroundSessionMap: new Map(),
      sessionRuntimes: new Map(),
      sessionStates: {},
      hasNeedsInputForSession: (sessionId) => sessionId === 'approval',
      reviewItemsBySessionId: {
        running: [
          { reviewStatus: 'pending' },
          { reviewStatus: 'approved' },
        ] as any[],
        done: [
          { reviewStatus: 'pending' },
        ] as any[],
      },
      projectMeta: {
        name: 'Agent Neo',
        goalCount: 2,
        activeGoalTitles: ['补齐 Project / Session 组织入口'],
        artifactCount: 4,
        sessionCount: 12,
      },
    });

    expect(summary.displayName).toBe('Agent Neo');
    expect(summary.sessionCount).toBe(12);
    expect(summary.runningCount).toBe(1);
    expect(summary.needsInputCount).toBe(1);
    expect(summary.pendingApprovalCount).toBe(1);
    expect(summary.attentionCount).toBe(1);
    expect(summary.unfinishedCount).toBe(3);
    expect(summary.reviewIssueCount).toBe(2);
    expect(summary.goalCount).toBe(2);
    expect(summary.activeGoalTitle).toBe('补齐 Project / Session 组织入口');
    expect(summary.artifactCount).toBe(4);
    expect(summary.latestActivityAt).toBe(100);
  });

  it('uses the caller-supplied i18n group name for uncategorized blank sessions', () => {
    const summary = buildSidebarProjectSummary({
      group: {
        key: '__chats__',
        name: '快速对话',
        paths: [],
        isUncategorized: true,
        sessions: [makeSession({ id: 'blank' })],
        latestActivityAt: 1,
      },
      backgroundSessionMap: new Map(),
      sessionRuntimes: new Map(),
      sessionStates: {},
      hasNeedsInputForSession: () => false,
    });

    expect(summary.displayName).toBe('快速对话');
  });

  it('marks only a missing primary folder and leaves an idle rejected send out of the unfinished count', () => {
    expect(primarySourceFolderMissing([
      { role: 'additional', trustFailureKind: 'source_missing' },
    ])).toBe(false);
    expect(primarySourceFolderMissing([
      { role: 'primary', trustFailureKind: 'identity_changed' },
      { role: 'additional', trustFailureKind: 'source_missing' },
    ])).toBe(false);
    expect(primarySourceFolderMissing([
      { role: 'primary', trustFailureKind: 'source_missing' },
    ])).toBe(true);
    expect(sidebarZh.sidebarProject.folderMissing).toBe('文件夹已不存在');
    expect(sidebarEn.sidebarProject.folderMissing).toBe('Folder no longer exists');

    const idleSend = buildSidebarProjectSummary({
      group: makeGroup([makeSession({ id: 'missing-send', messageCount: 2, turnCount: 1, status: 'idle', updatedAt: 40 })]),
      backgroundSessionMap: new Map(),
      sessionRuntimes: new Map(),
      sessionStates: { 'missing-send': { status: 'idle' } },
      hasNeedsInputForSession: () => false,
      projectMeta: { name: 'Weekly notes', folderMissing: true },
    });
    expect(idleSend.folderMissing).toBe(true);
    expect(idleSend.attentionCount).toBe(0);
    expect(idleSend.unfinishedCount).toBe(0);

    const errored = buildSidebarProjectSummary({
      group: makeGroup([makeSession({ id: 'still-error', messageCount: 2, turnCount: 1, status: 'error', updatedAt: 40 })]),
      backgroundSessionMap: new Map(),
      sessionRuntimes: new Map(),
      sessionStates: { 'still-error': { status: 'error' } },
      hasNeedsInputForSession: () => false,
      projectMeta: { name: 'Weekly notes', folderMissing: false },
    });
    expect(errored.folderMissing).toBe(false);
    expect(errored.attentionCount).toBe(1);
    expect(errored.unfinishedCount).toBe(1);
  });

  it('formats a scan-friendly project header line with active goal and multiple workspaces', () => {
    const line = formatSidebarProjectSummaryLine({
      summary: {
        displayName: 'Agent Neo',
        sessionCount: 5,
        unfinishedCount: 2,
        needsInputCount: 1,
        pendingApprovalCount: 1,
        attentionCount: 0,
        runningCount: 1,
        reviewIssueCount: 0,
        goalCount: 3,
        activeGoalTitle: '补齐 Project / Session 组织入口',
        artifactCount: 4,
        latestActivityAt: 90_000,
      },
      isUncategorized: false,
      isFiltered: false,
      workspacePaths: ['/repo/code-agent-worktree', '/repo/code-agent'],
      now: 150_000,
    });

    expect(line).toBe('repo/code-agent-worktree +1 工作区 · 目标：补齐 Project / Session 组织… · 1 待确认 · 1 执行中 · 3 目标 · 4 产物 · 5 会话 · 最近 1m');
  });

  it('keeps filtered blank-session groups clear', () => {
    const line = formatSidebarProjectSummaryLine({
      summary: {
        displayName: '未分类',
        sessionCount: 2,
        unfinishedCount: 0,
        needsInputCount: 0,
        pendingApprovalCount: 0,
        attentionCount: 0,
        runningCount: 0,
        reviewIssueCount: 0,
        latestActivityAt: 0,
      },
      isUncategorized: true,
      isFiltered: true,
      workspacePaths: [],
    });

    expect(line).toBe('2 命中');
  });

  it('formats English summary lines with proper 1 vs 2 plurals and keeps zh byte-identical', () => {
    const baseSummary = {
      displayName: 'Agent Neo',
      sessionCount: 1,
      unfinishedCount: 0,
      needsInputCount: 0,
      pendingApprovalCount: 0,
      attentionCount: 0,
      runningCount: 0,
      reviewIssueCount: 0,
      goalCount: 1,
      activeGoalTitle: 'Ship i18n cleanup',
      artifactCount: 1,
      latestActivityAt: 90_000,
    };

    const singleEn = formatSidebarProjectSummaryLine({
      summary: baseSummary,
      isUncategorized: false,
      isFiltered: false,
      workspacePaths: ['/repo/project-a', '/repo/project-b'],
      now: 390_000,
      language: 'en',
    });
    expect(singleEn).toBe('repo/project-a +1 folder · Goal: Ship i18n cleanup · 1 goal · 1 artifact · 1 session · Last active 5m ago');
    expect(singleEn).not.toMatch(/[\u4e00-\u9fff]/);

    const pluralEn = formatSidebarProjectSummaryLine({
      summary: {
        ...baseSummary,
        sessionCount: 2,
        goalCount: 2,
        artifactCount: 3,
      },
      isUncategorized: false,
      isFiltered: false,
      workspacePaths: ['/repo/project-a', '/repo/project-b', '/repo/project-c'],
      now: 390_000,
      language: 'en',
    });
    expect(pluralEn).toBe('repo/project-a +2 folders · Goal: Ship i18n cleanup · 2 goals · 3 artifacts · 2 sessions · Last active 5m ago');
    expect(pluralEn).not.toMatch(/[\u4e00-\u9fff]/);

    const filteredSingleEn = formatSidebarProjectSummaryLine({
      summary: { ...baseSummary, goalCount: undefined, artifactCount: undefined, activeGoalTitle: undefined, latestActivityAt: 0 },
      isUncategorized: true,
      isFiltered: true,
      workspacePaths: [],
      language: 'en',
    });
    expect(filteredSingleEn).toBe('1 match');

    const filteredPluralEn = formatSidebarProjectSummaryLine({
      summary: { ...baseSummary, sessionCount: 2, goalCount: undefined, artifactCount: undefined, activeGoalTitle: undefined, latestActivityAt: 0 },
      isUncategorized: true,
      isFiltered: true,
      workspacePaths: [],
      language: 'en',
    });
    expect(filteredPluralEn).toBe('2 matches');

    const zhLine = formatSidebarProjectSummaryLine({
      summary: {
        ...baseSummary,
        sessionCount: 2,
        goalCount: undefined,
        artifactCount: undefined,
        activeGoalTitle: undefined,
      },
      isUncategorized: true,
      isFiltered: false,
      workspacePaths: [],
      now: 390_000,
      language: 'zh',
    });
    expect(zhLine).toBe('2 会话 · 最近 5m');
  });
});
