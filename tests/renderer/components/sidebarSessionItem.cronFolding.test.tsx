// @vitest-environment jsdom
import React, { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { assembleSidebarCronRows } from '../../../src/renderer/components/features/sidebar/sidebarCronRunFolding';
import { SidebarProjectGroup } from '../../../src/renderer/components/features/sidebar/SidebarProjectGroup';
import type { SidebarSessionItemSharedProps } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import { useSidebarRowActions } from '../../../src/renderer/components/features/sidebar/useSidebarRowActions';
import { NewSessionWelcome } from '../../../src/renderer/components/features/chat/NewSessionWelcome';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { languages } from '../../../src/renderer/i18n';
import { getDisplaySessionTitle, splitCronSessionTitleParts } from '../../../src/renderer/utils/sessionPresentation';
import { FileArtifactCard } from '../../../src/renderer/components/features/chat/MessageBubble/FileArtifactCard';
import { SessionDiffSummary } from '../../../src/renderer/components/features/chat/SessionDiffSummary';
import { ArtifactThumbStrip } from '../../../src/renderer/components/TaskPanel/OutputArtifactRows';
import { TaskDashboardSummary } from '../../../src/renderer/components/TaskPanel/RunWorkbenchCards';
import { MessageContent } from '../../../src/renderer/components/features/chat/MessageBubble/MessageContent';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useCronStore } from '../../../src/renderer/stores/cronStore';
import { formatLocalDateTime } from '../../../src/renderer/utils/i18nTime';
import type { CronJobExecution } from '../../../src/shared/contract/cron';

import ipcService, { DomainInvokeError } from '../../../src/renderer/services/ipcService';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { CronRunSessionStatusBar } from '../../../src/renderer/components/features/chat/CronRunSessionStatusBar';

const openDirectory = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: openDirectory }));

afterEach(() => {
  useAppStore.setState({ language: 'zh' });
  cleanup();
  useSessionStore.setState({ runningSessionIds: new Set(), sessionRuntimes: new Map() });
});

function session(id: string, title: string, updatedAt: number) {
  return {
    id,
    title,
    type: 'chat',
    status: 'idle',
    createdAt: updatedAt,
    updatedAt,
    messageCount: 2,
    turnCount: 1,
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    origin: { kind: 'cron', id: 'job-1' },
  } as any;
}

function sharedSessionProps(overrides: Partial<SidebarSessionItemSharedProps> = {}): SidebarSessionItemSharedProps {
  return {
    unreadSessionIds: new Set(),
    automationSummariesBySessionId: {},
    cronRunAggregatesByTaskId: { 'job-1': { runCount: 3, latestSessionId: 'run-new' } },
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
    ...overrides,
  };
}

function heartbeat(id: string, title: string, updatedAt: number) {
  return { ...session(id, title, updatedAt), origin: { kind: 'heartbeat', id: 'job-1' } };
}

function projectGroup() {
  return {
    key: 'project:p1',
    name: 'code-agent',
    path: '/repo/code-agent',
    paths: ['/repo/code-agent'],
    projectId: 'p1',
    isUncategorized: false,
  };
}

function renderGroup(overrides: Partial<Parameters<typeof SidebarProjectGroup>[0]> = {}, run = session) {
  return render(groupElement(overrides, run));
}

function groupElement(overrides: Partial<Parameters<typeof SidebarProjectGroup>[0]>, run = session) {
  return (
    <SidebarProjectGroup
      group={{
        ...projectGroup(),
        sessions: [
          run('run-new', '最新运行', 3),
          run('run-old-1', '较早运行一', 2),
          run('run-old-2', '较早运行二', 1),
        ],
        latestActivityAt: 3,
      }}
      projectMetaById={{ p1: { name: 'code-agent' } }}
      setProjectMetaById={vi.fn()}
      hasSearchFilters={false}
      expandedWorkspaces={{}}
      collapsingWorkspaces={{}}
      expandedProjectDetails={{}}
      projectDrawerKey={null}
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
      buildProjectDrawerSessions={() => []}
      sessionItemProps={sharedSessionProps()}
      {...overrides}
    />
  );
}

describe('missing project folder', () => {
  afterEach(() => {
    openDirectory.mockReset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const copy = languages.zh.sidebarProject;
  it('keeps removal in the missing folder menu and archives only that project', () => {
    const archive = vi.fn().mockResolvedValue(undefined);
    renderGroup({ projectMetaById: { p1: { name: 'Reports', folderMissing: true } }, handleSetSidebarProjectStatus: archive });
    expect(screen.queryByText(copy.removeFromSidebar)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: copy.moreActions.replace('{name}', 'Reports') }));
    fireEvent.click(screen.getByRole('menuitem', { name: copy.removeFromSidebar }));
    expect(archive).toHaveBeenCalledWith('p1', 'archived');
  });

  const show = () => {
    const setProjectMetaById = vi.fn();
    renderGroup({ projectMetaById: { p1: { name: 'Reports', folderMissing: true } }, setProjectMetaById });
    fireEvent.click(screen.getByRole('button', { name: copy.chooseFolderAgain }));
    return setProjectMetaById;
  };

  it('shows the web hint when the picker returns null', async () => {
    vi.stubGlobal('__CODE_AGENT_TOKEN__', null);
    show();
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message)
      .toBe(languages.zh.settings.workspace.actions.reselectWebHint));
    expect(openDirectory).not.toHaveBeenCalled();
    expect(screen.getByTestId('sidebar-folder-missing')).toBeTruthy();
  });

  it.each(['chain', 'atomic', 'missing', 'failed'] as const)('replaces the missing primary via %s', async (mode) => {
    const old = { id: 'old', role: 'primary', path: '/old', trustFailureKind: 'source_missing' };
    const next = { id: 'new', role: 'primary', path: '/reports' };
    const detail = (sourceRevision: number, sources: unknown[]) => ({ project: { name: 'Reports', sourceRevision }, sources });
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    openDirectory.mockResolvedValueOnce(next.path);
    const calls: unknown[][] = [];
    const invoke = vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async (domain, action, payload) => {
      if (domain === IPC_DOMAINS.WORKSPACE && action === 'setCurrent') return next.path;
      if (action === 'get') return { state: 'trusted' };
      if (action === 'detail') return detail(3, [old]);
      calls.push([action, payload]);
      if (action === 'addSource') {
        if (mode === 'missing') throw new DomainInvokeError('PROJECT_ERROR', 'ENOENT: no such file or directory, realpath');
        if (mode === 'atomic') throw new DomainInvokeError('PROJECT_UPDATE_FOLDER_TRUST', 'Missing');
        return detail(5, [old, { ...next, role: 'additional' }]);
      }
      if (action === 'setPrimarySource') return detail(8, [{ ...old, role: 'additional' }, next]);
      if (mode === 'failed') throw new Error('Conflict');
      return detail(9, [next]);
    });
    const update = show();
    if (mode === 'failed') {
      await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toBe(copy.folderActionFailed));
      expect(update).not.toHaveBeenCalled();
      expect(screen.getByTestId('sidebar-folder-missing')).toBeTruthy();
    } else {
      await waitFor(() => expect(update).toHaveBeenCalledOnce());
      expect(update.mock.calls[0][0]({ p1: { folderMissing: true } }).p1)
        .toEqual({ folderMissing: false, primaryPath: next.path });
    }
    expect(openDirectory).toHaveBeenCalledWith({ directory: true, multiple: false, title: copy.chooseFolderAgain });
    expect(invoke.mock.calls).toEqual([
      [IPC_DOMAINS.FOLDER_TRUST, 'get', { workingDirectory: next.path }],
      [IPC_DOMAINS.PROJECT, 'detail', { projectId: 'p1' }],
      ...calls.map(call => [IPC_DOMAINS.PROJECT, ...call]),
      ...(mode === 'failed' ? [] : [[IPC_DOMAINS.WORKSPACE, 'setCurrent', { dir: next.path }]]),
    ]);
    expect(calls[0]).toEqual(['addSource', { projectId: 'p1', revision: 3, path: next.path }]);
    expect(calls.slice(1)).toEqual(mode === 'atomic' || mode === 'missing' ? [
      ['updateProject', { projectId: 'p1', revision: 3, name: 'Reports', sources: [{ path: next.path, role: 'primary', access: 'read_write' }] }],
    ] : [
      ['setPrimarySource', { projectId: 'p1', revision: 5, sourceId: next.id }],
      ['removeSource', { projectId: 'p1', revision: 8, sourceId: old.id }],
    ]);
  });
});

describe('SidebarProjectGroup cron run folding', () => {
  it('shows only the latest of six cron runs and opens the selected job history', async () => {
    const runs = Array.from({ length: 6 }, (_, i) => ({
      ...session(`run-${i}`, '[Schedule] Notes', 10 - i), type: 'schedule', readOnly: true,
    }));
    useSessionStore.setState({ sessions: runs });
    vi.stubGlobal('domainAPI', { invoke: async (_domain: string, action: string) => ({
      success: true,
      data: action === 'getExecutions' ? [{
        id: 'exec', sessionId: 'run-0', jobId: 'job-1', status: 'completed', duration: 1000,
      }] : [],
    }) });
    try {
      renderGroup({
        group: { key: '__chats__', name: 'Notes', paths: [], isUncategorized: true, sessions: runs, latestActivityAt: 10 },
        sessionItemProps: sharedSessionProps({
          cronRunAggregatesByTaskId: { 'job-1': { runCount: 6, latestSessionId: 'run-0' } },
        }),
      });
      expect(screen.queryByTestId('sidebar-cron-run-toggle')).toBeNull();
      expect(screen.queryByTestId('sidebar-cron-run-count')).toBeNull();
      expect(document.querySelectorAll('[data-session-id]')).toHaveLength(1);
      expect(screen.getByTestId('sidebar-session-run-0')).toBeTruthy();
      render(<CronRunSessionStatusBar sessionId="run-0" />);
      fireEvent.click(await screen.findByRole('button', { name: languages.zh.cronRunRecord.history }));
      expect(useAppStore.getState().cronCenterJobDetailRequested).toEqual({ jobId: 'job-1', sessionId: 'run-0' });
      expect(useAppStore.getState().showCronCenter).toBe(true);
    } finally {
      useAppStore.getState().setShowCronCenter(false);
      useSessionStore.setState({ sessions: [] });
      vi.unstubAllGlobals();
    }
  });

  it.each(['cron', 'heartbeat'])('never folds or caps a running %s run, including expanded history', (kind) => {
    const run = kind === 'cron' ? session : heartbeat;
    const active = run('active', '晨会摘要', 1);
    const sessions = [
      ...Array.from({ length: 6 }, (_, i) => ({ ...session(`plain-${i}`, '工作摘要', 10 - i), origin: { kind: 'manual' } })),
      run('latest', '最近完成', 3), active, run('finished', '以前完成', 0),
    ];
    const plan = {
      sessions, aggregatesByTaskId: { 'job-1': { runCount: 3, latestSessionId: 'latest' } },
      expandedTaskIds: new Set<string>(), currentSessionId: null, hasSearchFilters: false,
      rowCap: 5, showAllRows: false, runningSessionIds: new Set(['active']),
    };
    expect(assembleSidebarCronRows(plan).find((row) => row.session.id === 'active')).toEqual({ session: active, indented: false });
    expect(assembleSidebarCronRows(plan).some((row) => row.session.id === 'finished')).toBe(false);
    const expanded = assembleSidebarCronRows({ ...plan, expandedTaskIds: new Set(['job-1']) });
    expect(expanded.filter((row) => row.session.id === 'active')).toEqual([{ session: active, indented: false }]);
    if (kind === 'heartbeat') {
      expect(expanded.find((row) => row.session.id === 'finished')?.indented).toBe(true);
    } else {
      expect(expanded.some((row) => row.session.id === 'finished')).toBe(false);
    }
    const open = assembleSidebarCronRows({ ...plan, currentSessionId: 'active' });
    expect(open.filter(row => row.session.id === 'active')).toEqual([{ session: active, indented: false }]);
  });

  it('never folds forwarded-mail tasks: each mail keeps its own row and title', () => {
    const mailTask = (id: string, title: string, updatedAt: number) => ({
      ...session(id, title, updatedAt), origin: { kind: 'cron', id: 'mail-job', metadata: { mailboxForward: true } },
    });
    const sessions = [mailTask('third', '会议纪要整理', 3), mailTask('second', '周报数据', 2), mailTask('first', 'Fwd: Q3 contract', 1)];
    const rows = assembleSidebarCronRows({
      sessions, aggregatesByTaskId: { 'mail-job': { runCount: 3, latestSessionId: 'third' } },
      expandedTaskIds: new Set<string>(), currentSessionId: null, hasSearchFilters: false, rowCap: 10, showAllRows: false,
    });
    expect(rows.map((row) => [row.session.id, row.indented])).toEqual([['third', false], ['second', false], ['first', false]]);
  });

  it.each([
    ['cron', 'persisted'], ['cron', 'runtime'], ['cron', 'task'],
    ['heartbeat', 'persisted'], ['heartbeat', 'runtime'], ['heartbeat', 'task'],
  ])('keeps an off-cap running %s row with %s activity and the existing indicator', (kind, source) => {
    const run = kind === 'cron' ? session : heartbeat;
    useSessionStore.getState().updateSessionRuntime({ sessionId: 'active', status: 'running', activeAgentCount: 0, contextHealth: null });
    const active = { ...run('active', '[Schedule] 晨会摘要', 1), status: source === 'persisted' ? 'running' : 'idle' };
    const sessions = [
      ...Array.from({ length: 6 }, (_, i) => ({ ...session(`plain-${i}`, '工作摘要', 10 - i), origin: { kind: 'manual' } })),
      run('latest', '最近完成', 3), active, run('finished', '以前完成', 0),
    ];
    const { unmount } = renderGroup({
      group: { key: '__chats__', name: '快速对话', paths: [], isUncategorized: true, sessions, latestActivityAt: 10 },
      sessionItemProps: sharedSessionProps({
        cronRunAggregatesByTaskId: { 'job-1': { runCount: 3, latestSessionId: 'latest' } },
        sessionRuntimes: source === 'runtime' ? useSessionStore.getState().sessionRuntimes : new Map(),
        sessionStates: source === 'task' ? { active: { status: 'running' } } as any : {},
      }),
    });
    const row = screen.getByTestId('sidebar-session-active');
    expect(row.closest('[data-sidebar-group-rows]')?.getAttribute('data-sidebar-group-rows')).toBe('__chats__');
    expect(row.querySelector('.animate-spin')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-latest')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-session-finished')).toBeNull();
    if (kind === 'heartbeat') {
      fireEvent.click(screen.getByTestId('sidebar-cron-run-toggle'));
    } else {
      expect(screen.queryByTestId('sidebar-cron-run-toggle')).toBeNull();
      expect(screen.queryByTestId('sidebar-cron-run-count')).toBeNull();
    }
    expect(screen.getAllByTestId('sidebar-session-active')).toHaveLength(1);
    expect(row.closest('[data-testid="sidebar-cron-older-run"]')).toBeNull();
    unmount();
  });

  it('heartbeat folds older runs, shows xN on the latest row, and expands them locally', () => {
    renderGroup({}, heartbeat);

    expect(screen.getByTestId('sidebar-session-run-new')).toBeTruthy();
    expect(screen.getByTestId('sidebar-cron-run-count').textContent).toBe('x3');
    expect(screen.queryByTestId('sidebar-session-run-old-1')).toBeNull();
    expect(screen.queryByTestId('sidebar-session-run-old-2')).toBeNull();

    const toggle = screen.getByTestId('sidebar-cron-run-toggle');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('title')).toBe(`展开其余运行 · 最近一次 ${formatLocalDateTime(3, 'zh')}`);
    fireEvent.click(toggle);
    expect(screen.getByTestId('sidebar-session-run-old-1')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-run-old-2')).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('title')).toBe(`收起其余运行 · 最近一次 ${formatLocalDateTime(3, 'zh')}`);

    fireEvent.click(toggle);
    expect(screen.queryByTestId('sidebar-session-run-old-1')).toBeNull();
  });

  it('localizes the latest-run time in the fold-toggle tooltip', () => {
    useAppStore.setState({ language: 'en' });
    renderGroup({}, heartbeat);

    const toggle = screen.getByTestId('sidebar-cron-run-toggle');
    expect(toggle.getAttribute('title')).toBe(`Show older runs · latest ${formatLocalDateTime(3, 'en')}`);
  });

  it('expands each task under its own latest row and leaves the group cap in place', () => {
    const selectSession = vi.fn();
    const job = (id: string, taskId: string, title: string, updatedAt: number) => ({
      ...session(id, title, updatedAt),
      origin: { kind: 'heartbeat', id: taskId },
    });
    const plain = (id: string, updatedAt: number) => ({
      ...session(id, id, updatedAt),
      origin: { kind: 'manual' },
    });
    renderGroup({
      group: {
        ...projectGroup(),
        sessions: [
          job('a-new', 'job-a', '周报最新', 10),
          job('b-new', 'job-b', '新闻最新', 9),
          job('a-old', 'job-a', '周报旧', 8),
          job('b-old', 'job-b', '新闻旧', 7),
          plain('plain-1', 6),
          plain('plain-2', 5),
          plain('plain-3', 4),
          plain('plain-4', 3),
        ],
        latestActivityAt: 10,
      },
      sessionItemProps: sharedSessionProps({
        handleSelectSession: selectSession,
        cronRunAggregatesByTaskId: {
          'job-a': { runCount: 2, latestSessionId: 'a-new' },
          'job-b': { runCount: 2, latestSessionId: 'b-new' },
        },
      }),
    });

    const order = () => Array.from(document.querySelectorAll('[data-testid^="sidebar-session-"]'))
      .map((node) => node.getAttribute('data-testid'));

    expect(order()).toEqual([
      'sidebar-session-a-new',
      'sidebar-session-b-new',
      'sidebar-session-plain-1',
      'sidebar-session-plain-2',
      'sidebar-session-plain-3',
    ]);
    expect(screen.queryByTestId('sidebar-session-plain-4')).toBeNull();

    const toggleA = screen.getByTestId('sidebar-session-a-new').querySelector('[data-testid="sidebar-cron-run-toggle"]');
    expect(toggleA).toBeTruthy();
    expect(toggleA?.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggleA as Element);
    expect(selectSession).not.toHaveBeenCalled();
    expect(order()).toEqual([
      'sidebar-session-a-new',
      'sidebar-session-a-old',
      'sidebar-session-b-new',
      'sidebar-session-plain-1',
      'sidebar-session-plain-2',
      'sidebar-session-plain-3',
    ]);
    expect(screen.getByTestId('sidebar-session-a-old').closest('[data-testid="sidebar-cron-older-run"]')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-session-b-old')).toBeNull();
    expect(screen.queryByTestId('sidebar-session-plain-4')).toBeNull();

    const toggleB = screen.getByTestId('sidebar-session-b-new').querySelector('[data-testid="sidebar-cron-run-toggle"]');
    fireEvent.click(toggleB as Element);
    expect(order()).toEqual([
      'sidebar-session-a-new',
      'sidebar-session-a-old',
      'sidebar-session-b-new',
      'sidebar-session-b-old',
      'sidebar-session-plain-1',
      'sidebar-session-plain-2',
      'sidebar-session-plain-3',
    ]);
    const toggles = document.querySelectorAll('[data-testid="sidebar-cron-run-toggle"]');
    expect(toggles).toHaveLength(2);
    for (const toggle of toggles) {
      expect(toggle.closest('[data-testid^="sidebar-session-"]')).toBeTruthy();
    }

    fireEvent.click(screen.getByTestId('sidebar-session-a-new').querySelector('[data-testid="sidebar-cron-run-toggle"]') as Element);
    expect(order()).toEqual([
      'sidebar-session-a-new',
      'sidebar-session-b-new',
      'sidebar-session-b-old',
      'sidebar-session-plain-1',
      'sidebar-session-plain-2',
      'sidebar-session-plain-3',
    ]);
    expect(screen.queryByTestId('sidebar-session-a-old')).toBeNull();
  });

  // ── 返工 2026-10-22：当前会话是展开任务的旧运行时，cap 回落 rowCap 会把
  // 任务最新行连同缩进旧行（含当前会话）一起截掉，xN 开关也跟着消失。
  it('keeps the expanded task latest row anchored when the open session is one of its older runs', () => {
    const job = (id: string, taskId: string, title: string, updatedAt: number) => ({
      ...session(id, title, updatedAt),
      origin: { kind: 'heartbeat', id: taskId },
    });
    const plain = (id: string, updatedAt: number) => ({
      ...session(id, id, updatedAt),
      origin: { kind: 'manual' },
    });
    renderGroup({
      group: {
        ...projectGroup(),
        sessions: [
          plain('plain-1', 15),
          plain('plain-2', 14),
          plain('plain-3', 13),
          plain('plain-4', 12),
          plain('plain-5', 11),
          job('a-new', 'job-a', '周报最新', 10),
          job('a-old', 'job-a', '周报旧', 9),
        ],
        latestActivityAt: 15,
      },
      sessionItemProps: sharedSessionProps({
        currentSessionId: 'a-old',
        cronRunAggregatesByTaskId: { 'job-a': { runCount: 2, latestSessionId: 'a-new' } },
      }),
    });

    // 折叠态：当前打开的旧运行排在 cap 外，靠 currentIndex 保护露出。
    expect(screen.getByTestId('sidebar-session-a-old')).toBeTruthy();

    const toggle = screen.getByTestId('sidebar-session-a-new').querySelector('[data-testid="sidebar-cron-run-toggle"]');
    expect(toggle).toBeTruthy();
    fireEvent.click(toggle as Element);

    // 展开后当前会话缩进挂到最新行下面：最新行、当前会话和 xN 开关都得还在，
    // 不能因为旧运行移出 flat 使 cap 回落 rowCap 而整段消失。
    expect(screen.getByTestId('sidebar-session-a-new')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-a-old').closest('[data-testid="sidebar-cron-older-run"]')).toBeTruthy();
    const toggleAfter = screen.getByTestId('sidebar-session-a-new').querySelector('[data-testid="sidebar-cron-run-toggle"]');
    expect(toggleAfter?.getAttribute('aria-expanded')).toBe('true');
  });

  it('does not fold while search filters are active; heartbeat keeps the open older run while cron stays single-row', () => {
    const { unmount } = renderGroup({ hasSearchFilters: true });
    expect(screen.getByTestId('sidebar-session-run-old-1')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-run-old-2')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-cron-run-toggle')).toBeNull();
    unmount();

    const hb = renderGroup({
      sessionItemProps: sharedSessionProps({ currentSessionId: 'run-old-2' }),
    }, heartbeat);
    expect(screen.getByTestId('sidebar-session-run-old-2')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-session-run-old-1')).toBeNull();
    hb.unmount();

    // 定时任务从「自动化」打开旧会话后，侧栏仍只占一行（最近一次运行），不弹出第二行；
    // 即使最新运行落在 rowCap 之后，也会锚定露出这唯一一行。
    const plain = Array.from({ length: 6 }, (_, i) => ({
      ...session(`plain-${i}`, `普通会话 ${i}`, 20 - i),
      origin: { kind: 'manual' },
    }));
    const cronView = renderGroup({
      group: {
        ...projectGroup(),
        sessions: [
          ...plain,
          session('run-new', '[Schedule] Notes digest', 3),
          session('run-old-1', '[Schedule] Notes digest', 2),
          session('run-old-2', '[Schedule] Notes digest', 1),
        ],
        latestActivityAt: 20,
      },
      sessionItemProps: sharedSessionProps({ currentSessionId: 'run-old-2' }),
    });
    expect(cronView.container.querySelectorAll('.sidebar-project-row')).toHaveLength(7);
    expect(screen.getByTestId('sidebar-session-run-new')).toBeTruthy();
    expect(screen.queryByTestId('sidebar-session-run-old-1')).toBeNull();
    expect(screen.queryByTestId('sidebar-session-run-old-2')).toBeNull();
    expect(screen.getAllByTestId('sidebar-cron-task-name')).toHaveLength(1);
    expect(screen.queryByTestId('sidebar-cron-run-toggle')).toBeNull();
    expect(screen.queryByTestId('sidebar-cron-run-count')).toBeNull();
  });

  // ── 返工 2026-10-15：57px 开关把标题挤成「[Schedule] …」，任务名整个被截掉 ──
  it('splits the cron title so only the name truncates and keeps the toggle compact', () => {
    const job = (id: string, taskId: string, title: string, updatedAt: number) => ({
      ...session(id, title, updatedAt),
      origin: { kind: 'heartbeat', id: taskId },
    });
    const plain = (id: string, updatedAt: number) => ({
      ...session(id, id, updatedAt),
      origin: { kind: 'manual' },
    });
    renderGroup({
      group: {
        ...projectGroup(),
        sessions: [
          job('a-new', 'job-a', '[Schedule] 周报', 10),
          job('a-old', 'job-a', '[Schedule] 周报', 9),
          plain('plain-1', 8),
        ],
        latestActivityAt: 10,
      },
      sessionItemProps: sharedSessionProps({
        cronRunAggregatesByTaskId: { 'job-a': { runCount: 2, latestSessionId: 'a-new' } },
      }),
    });

    // 前缀固定宽（shrink-0），截断只发生在名字段上：行宽吃紧时省略的是名字尾部，
    // 不再出现整段 truncate 把名字吞成「[Schedule] …」。
    const name = screen.getByTestId('sidebar-cron-task-name');
    expect(name.textContent).toBe('周报');
    expect(name.className).toContain('truncate');
    expect(name.className).toContain('min-w-0');
    const prefix = screen.getByTestId('sidebar-cron-task-prefix');
    expect(prefix.textContent).toBe('[定时]');
    expect(prefix.className).toContain('shrink-0');
    expect(prefix.contains(name)).toBe(false);

    // 开关必须带 v4 尾缀 ! 的紧凑覆盖：平写 px 会被 GhostButton 的 size 样式
    // 按样式表顺序压掉（57px 开关的来源）。
    const toggle = screen.getByTestId('sidebar-cron-run-toggle');
    expect(toggle.className).toContain('px-0.5!');
    expect(toggle.className).toContain('gap-0.5!');

    // 展开后的旧运行行同样拆段；非 cron 行不拆。
    fireEvent.click(toggle);
    const names = screen.getAllByTestId('sidebar-cron-task-name');
    expect(names.map((node) => node.textContent)).toEqual(['周报', '周报']);
    expect(screen.getAllByTestId('sidebar-cron-task-prefix')).toHaveLength(2);
    expect(screen.getByTestId('sidebar-session-plain-1').querySelector('[data-testid="sidebar-cron-task-name"]')).toBeNull();
  });
});

describe('splitCronSessionTitleParts', () => {
  it('splits schedule, heartbeat and legacy cron prefixes', () => {
    expect(splitCronSessionTitleParts('[Schedule] 周报')).toEqual({ prefix: '[Schedule]', name: '周报' });
    expect(splitCronSessionTitleParts('[Heartbeat] 巡检')).toEqual({ prefix: '[Heartbeat]', name: '巡检' });
    expect(splitCronSessionTitleParts('[Cron] 旧档')).toEqual({ prefix: '[Cron]', name: '旧档' });
  });

  it('returns null for plain titles or a bare prefix', () => {
    expect(splitCronSessionTitleParts('周报')).toBeNull();
    expect(splitCronSessionTitleParts('[Schedule]')).toBeNull();
    expect(splitCronSessionTitleParts('')).toBeNull();
  });
});

it.each([['zh', '[渠道]'], ['en', '[Channel]']] as const)('renders a fixed channel prefix and truncatable group name in %s', (language, prefix) => {
  useAppStore.setState({ language });
  const group = 'Design and Product Planning · Weekly project updates for Friday';
  const channel = {
    ...session('channel', `[Channel] Work bot · ${group}`, 3),
    origin: { kind: 'channel', id: 'channel-1' },
  };
  renderGroup({
    group: { key: '__chats__', name: 'Chats', paths: [], isUncategorized: true, sessions: [channel], latestActivityAt: 3 },
  });

  const badge = screen.getByTestId('sidebar-cron-task-prefix');
  const name = screen.getByTestId('sidebar-cron-task-name');
  expect(badge.textContent).toBe(prefix);
  expect(badge.classList.contains('shrink-0')).toBe(true);
  expect(name.textContent).toBe(group);
  expect(name.classList.contains('truncate')).toBe(true);
});

// ── 并入自 cronRunMessageView.test.tsx（gates-fast 12 文件上限，收编进同面文件）──
// 不 mock MessageContent / sessionStore / markdown 管线，走真实渲染路径。
const cronRunBody = [
  '可见正文',
  '<cron_snapshot>',
  'SECRET_SNAPSHOT',
  '</cron_snapshot>',
  '<cron_alert>',
  '新发现的冲突',
  '</cron_alert>',
  '',
  'cron_summary:',
  '',
  '<cron_summary>',
  'urgency: fyi',
  '本周汇总完成',
  'artifact: report.md',
  '</cron_summary>',
].join('\n');

function mountCronRunMessage(kind: 'cron' | 'heartbeat' | 'manual') {
  useSessionStore.setState({
    currentSessionId: 'run-1',
    sessions: [{
      id: 'run-1',
      origin: { kind, id: 'job-1' },
      workingDirectory: '/work/run',
    } as never],
  });
  return render(
    <MessageContent
      content={cronRunBody}
      isUser={false}
      messageId="assistant-1"
      mediaContext={{ sessionId: 'run-1' }}
    />,
  );
}

describe('cron run session machine headers', () => {
  afterEach(() => {
    useSessionStore.setState({ sessions: [], currentSessionId: null });
  });

  it('renders a summary card for cron and heartbeat sessions and hides raw tags', async () => {
    for (const kind of ['cron', 'heartbeat'] as const) {
      const view = mountCronRunMessage(kind);
      await waitFor(() => {
        expect(screen.getByTestId('cron-run-summary')).toBeTruthy();
      });
      expect(screen.getByTestId('cron-run-summary').textContent).toContain('本次运行摘要');
      expect(screen.getByTestId('cron-run-summary').textContent).toContain('本周汇总完成');
      expect(screen.getByTestId('cron-alert-body').textContent).toContain('新发现的冲突');
      expect(screen.getByText('可见正文')).toBeTruthy();
      const open = screen.getByTestId('cron-artifact-open');
      expect(open.textContent).toContain('report.md');
      expect(open.getAttribute('title')).toBe('…/run/report.md');
      expect(view.container.textContent).not.toContain('SECRET_SNAPSHOT');
      expect(view.container.textContent).not.toContain('urgency:');
      expect(view.container.textContent).not.toContain('<cron_');
      expect(view.container.textContent).not.toContain('cron_summary');
      view.unmount();
    }
  });

  it('leaves the tags in place for a session that is not a cron or heartbeat run', async () => {
    const view = mountCronRunMessage('manual');
    await waitFor(() => {
      expect(view.container.textContent).toContain('可见正文');
    });
    expect(screen.queryByTestId('cron-run-summary')).toBeNull();
    expect(view.container.textContent).toContain('SECRET_SNAPSHOT');
    expect(view.container.textContent).toContain('urgency: fyi');
  });
});

it.each(['zh', 'en'] as const)('rename dialog round trip retains a recognized cron title in %s', (language) => {
  useAppStore.setState({ language });
  const renameSession = vi.fn();
  const { result } = renderHook(() => {
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const actions = useSidebarRowActions({
      showToast: vi.fn(), canOpenSessionReplay: false,
      setReplayDialog: vi.fn(), setVoiceAuditDialog: vi.fn(), setContextMenu: vi.fn(),
      renamingId, renameValue, setRenamingId, setRenameValue,
      renameInputRef: useRef<HTMLInputElement>(null), renameSession, t: languages[language],
    });
    return { ...actions, renameValue };
  });
  const row = { id: 'cron', title: '[Schedule] 周报' } as any;
  act(() => result.current.handleDoubleClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() } as unknown as React.MouseEvent, row));
  expect(result.current.renameValue).toBe(language === 'zh' ? '[定时] 周报' : '[Schedule] 周报');
  act(() => result.current.handleRenameSubmit());
  const saved = renameSession.mock.calls[0][1] as string;
  expect(splitCronSessionTitleParts(saved)?.name).toBe('周报');
  expect(getDisplaySessionTitle(saved, 'zh')).toBe('[定时] 周报');
  expect(getDisplaySessionTitle(saved, 'en')).toBe('[Schedule] 周报');
  useAppStore.setState({ language: 'zh' });
});

it('empty cron heading follows UI language without changing the stored title', () => {
  const stored = { id: 'session-1', title: '[Schedule] 每晨整理周会纪要', modelConfig: { provider: 'openai', model: 'gpt-5.4' }, createdAt: 1, updatedAt: Date.now() - 9 * 60 * 60 * 1000, messageCount: 0, turnCount: 0 } as any;
  const view = render(<NewSessionWelcome onSend={vi.fn()} onFillDraft={vi.fn()} session={stored} />);
  expect(screen.getByTestId('chat-welcome-title').textContent).toBe('继续上次的会话：[定时] 每晨整理周会纪要');
  useAppStore.setState({ language: 'en' });
  view.rerender(<NewSessionWelcome onSend={vi.fn()} onFillDraft={vi.fn()} session={stored} />);
  expect(screen.getByTestId('chat-welcome-title').textContent).toBe('Picking up your last session: [Schedule] 每晨整理周会纪要');
  expect(screen.getByTestId('chat-welcome-title').textContent).not.toContain('[定时]');
  expect(stored.title).toBe('[Schedule] 每晨整理周会纪要');
});

describe('hover titles never expose absolute local paths', () => {
  it('shows only distinct workspace folder names in the real project group header title', () => {
    const view = renderGroup({
      group: {
        key: 'project:p1', name: 'code-agent', path: '/workspace/projects/project-one',
        paths: ['/workspace/projects/project-one', '/workspace/projects/project-two'],
        projectId: 'p1', isUncategorized: false, sessions: [], latestActivityAt: 3,
      },
    });
    const header = view.container.querySelector('[data-sidebar-group-phase]')?.firstElementChild;
    expect(header?.getAttribute('title')).toBe('code-agent · project-one · project-two');
    expect(header?.textContent).toContain('code-agent');
  });

  it('shortens file-card hover titles while retaining the visible filename', () => {
    const filePath = '/workspace/project/reports/summary.svg';
    const view = render(<FileArtifactCard items={[{ label: 'summary.svg', path: filePath, kind: 'file', ownerKind: 'tool', ownerLabel: 'Write', role: 'deliverable' }]} />);
    expect(view.getByTitle('…/reports/summary.svg').textContent).toContain('summary.svg');
    expect(view.container.querySelector(`[title="${filePath}"]`)).toBeNull();
  });

  it('shortens hover paths in the expanded session diff file list', () => {
    const filePath = '/workspace/project/reports/summary.md';
    const view = render(<SessionDiffSummary messages={[{
      id: 'm-w', role: 'assistant', content: '', timestamp: 0,
      toolCalls: [{ id: 'tc-w', name: 'Write', arguments: { file_path: filePath, content: 'Summary' },
        result: { toolCallId: 'tc-w', success: true, output: `Created file: ${filePath}` } }],
    }] as never} />);
    fireEvent.click(view.getByRole('button'));
    expect(view.getByTitle('…/reports/summary.md').textContent).toContain('summary.md');
    expect(view.container.querySelector(`[title="${filePath}"]`)).toBeNull();
  });

  it('shortens overview artifact thumb titles but still opens the full path', () => {
    const onOpenFile = vi.fn();
    render(<ArtifactThumbStrip
      items={[{ kind: 'file', label: 'allow-me.txt', ownerKind: 'tool', ownerLabel: 'Write', path: '/Users/example/notes/allow-me.txt' }] as never}
      previewItems={[]}
      unnamedLabel="未命名输出"
      onOpenFile={onOpenFile}
      onOpenPreview={vi.fn()}
    />);
    const card = screen.getByTestId('overview-artifact-thumb');
    expect(card.title).toBe('…/notes/allow-me.txt');
    expect(card.title).not.toMatch(/\/(Users|home)\//);
    fireEvent.click(card);
    expect(onOpenFile).toHaveBeenCalledWith('/Users/example/notes/allow-me.txt');
  });

  it('shortens task output-ref hover titles', () => {
    const view = render(<TaskDashboardSummary tasks={[{
      id: 'background:task-log', scope: 'global', title: 'Log task', status: 'completed',
      steps: [{ title: '已完成', status: 'completed' }],
      outputRefs: [{ id: 'task-log:ref', taskId: 'task-log', type: 'log', label: 'Task log', pathOrUrl: '/Users/example/registered/task.log' }],
    }]} />);
    const row = view.getByTestId('task-output-refs').querySelector('[title]');
    expect(row?.getAttribute('title')).toBe('…/registered/task.log');
    expect(row?.getAttribute('title')).not.toMatch(/\/(Users|home)\//);
  });
});

describe('SidebarSessionItem scheduled run terminal badge', () => {
  // 绿色完成只认这次运行自己的执行记录：夹具给该完成的运行配上它自己的成功执行。
  const ownSucceeded = (sessionId: string): CronJobExecution => ({
    id: `exec-${sessionId}`,
    jobId: 'job-1',
    sessionId,
    status: 'completed',
    scheduledAt: 1,
    startedAt: 1,
    completedAt: 2,
    retryAttempt: 0,
  });

  afterEach(() => {
    useCronStore.setState({ executionsBySessionId: {}, latestExecutions: {}, recentExecutions: [], executionsByJobId: {} });
  });

  it.each([false, true])('keeps one visual task row until completion (activity sorted first: %s)', (activeFirst) => {
    useAppStore.setState({ language: 'en' });
    useCronStore.setState({ executionsBySessionId: { latest: ownSucceeded('latest') } });
    const handleSelectSession = vi.fn();
    const activity = (status: string) => ({ ...session('active', '[Schedule] Brief', 1), type: 'schedule', status });
    const viewFor = (status: string, pending = false, currentSessionId: string | null = null) => groupElement({
      group: {
        key: '__chats__', name: 'Chats', paths: [], isUncategorized: true, latestActivityAt: 10,
        sessions: [
          ...(activeFirst && status !== 'completed' ? [activity(status)] : []),
          ...Array.from({ length: 6 }, (_, i) => ({ ...session(`plain-${i}`, 'Notes', 10 - i), origin: { kind: 'manual' } })),
          { ...session('latest', '[Schedule] Brief', 3), type: 'schedule', status: 'completed' },
          ...(!activeFirst || status === 'completed' ? [activity(status)] : []),
        ],
      },
      sessionItemProps: sharedSessionProps({
        currentSessionId,
        handleSelectSession, hasNeedsInputForSession: id => pending && id === 'active',
        cronRunAggregatesByTaskId: { 'job-1': { runCount: 2, latestSessionId: 'latest' } },
      }),
    });
    const view = render(viewFor('running'));
    const latest = screen.getByTestId('sidebar-session-latest');
    const active = screen.getByTestId('sidebar-session-active');
    expect(view.container.querySelectorAll('.sidebar-project-row')).toHaveLength(7);
    expect(active.closest('.sidebar-project-row')).toBe(latest.closest('.sidebar-project-row'));
    expect(latest.contains(active)).toBe(false);
    expect(latest.querySelector('[data-testid="sidebar-cron-run-completed"]')?.textContent).toBe('Done');
    expect(active.querySelector('.animate-spin')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Earlier run/ })).toBe(active);
    fireEvent.click(latest);
    fireEvent.click(active);
    expect(handleSelectSession.mock.calls).toEqual([['latest'], ['active']]);
    view.rerender(viewFor('idle', true));
    expect(screen.getByTestId('sidebar-session-active').getAttribute('aria-label')).toContain(languages.en.sidebarSession.waitingInput);
    expect(screen.getByTestId('sidebar-session-active').querySelector('.text-badge-warning')).toBeTruthy();
    view.rerender(viewFor('running', false, 'active'));
    expect(view.container.querySelectorAll('.sidebar-project-row')).toHaveLength(7);
    expect(screen.getByTestId('sidebar-session-active').closest('.sidebar-project-row')).toBe(
      screen.getByTestId('sidebar-session-latest').closest('.sidebar-project-row'),
    );
    expect(screen.getByTestId('sidebar-session-active').getAttribute('aria-current')).toBe('true');
    view.rerender(viewFor('completed', false, 'active'));
    expect(screen.queryByTestId('sidebar-session-active')).toBeNull();
    expect(screen.getByTestId('sidebar-session-latest')).toBeTruthy();
    expect(view.container.querySelectorAll('.sidebar-project-row')).toHaveLength(7);
    view.rerender(viewFor('completed'));
    expect(screen.queryByTestId('sidebar-session-active')).toBeNull();
    expect(view.container.querySelectorAll('.sidebar-project-row')).toHaveLength(5);
  });

  it.each([
    ['zh', '完成'],
    ['en', 'Done'],
  ] as const)('renders the inline completion badge in %s only for persisted completed scheduled runs', (language, expectedLabel) => {
    useAppStore.setState({ language });
    useCronStore.setState({ executionsBySessionId: { 'cron-done': ownSucceeded('cron-done') } });
    const completedCron = {
      ...session('cron-done', '[Schedule] 周会行动项', 10),
      type: 'schedule',
      status: 'completed',
    };
    const overwrittenIdleCron = {
      ...session('cron-idle', '[Schedule] 被覆盖运行', 9),
      type: 'schedule',
      status: 'idle',
      origin: { kind: 'cron', id: 'job-2' },
    };
    const failedCron = {
      ...session('cron-error', '[Schedule] 失败运行', 8),
      type: 'schedule',
      status: 'error',
      origin: { kind: 'cron', id: 'job-3' },
    };
    const interruptedCron = {
      ...session('cron-interrupted', '[Schedule] 取消运行', 7),
      type: 'schedule',
      status: 'interrupted',
      origin: { kind: 'cron', id: 'job-4' },
    };
    const manualCompleted = {
      ...session('manual-done', '普通对话', 6),
      type: 'chat',
      status: 'completed',
      origin: { kind: 'manual' },
    };

    renderGroup({
      group: {
        ...projectGroup(),
        sessions: [completedCron, overwrittenIdleCron, failedCron, interruptedCron, manualCompleted],
        latestActivityAt: 10,
      },
      sessionItemProps: sharedSessionProps({ cronRunAggregatesByTaskId: {} }),
    });

    const completedRow = screen.getByTestId('sidebar-session-cron-done');
    const badge = completedRow.querySelector('[data-testid="sidebar-cron-run-completed"]');
    expect(badge?.textContent).toBe(expectedLabel);
    expect(completedRow.querySelector('[data-testid="session-active-dot"]')).toBeNull();

    for (const otherId of ['cron-idle', 'cron-error', 'cron-interrupted', 'manual-done']) {
      const row = screen.getByTestId(`sidebar-session-${otherId}`);
      expect(row.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
    }
    expect(screen.getByTestId('sidebar-session-cron-error').querySelector('.bg-mark-danger')).toBeTruthy();
    expect(screen.getByTestId('sidebar-session-cron-interrupted').querySelector('.bg-mark-warning\\/60')).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)('keeps a completed scheduled run neutral in %s when its own execution record is not resolved', (language) => {
    useAppStore.setState({ language });
    // 只缓存了同一任务最近一次（别的会话）的执行；这次运行查过、没有自己的记录。
    useCronStore.setState({
      latestExecutions: { 'job-1': ownSucceeded('cron-latest-other') },
      executionsBySessionId: { 'cron-unresolved': null },
    });
    renderGroup({
      group: {
        ...projectGroup(),
        sessions: [{ ...session('cron-unresolved', '[Schedule] 周会行动项', 10), type: 'schedule', status: 'completed' }],
        latestActivityAt: 10,
      },
      sessionItemProps: sharedSessionProps({ cronRunAggregatesByTaskId: {} }),
    });

    const row = screen.getByTestId('sidebar-session-cron-unresolved');
    expect(row.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
    expect(row.querySelector('[data-testid="sidebar-cron-run-status-line"]')).toBeNull();
    expect(row.innerHTML).not.toContain('text-badge-success');
  });

  // ── 返修 2026-12-10：标签和 xN 开关留在行尾时，两次运行那一行的任务名被挤成首字片段 ──
  it('puts the completion badge and the history toggle on a status line under the title, not on the title row', () => {
    useCronStore.setState({ executionsBySessionId: { 'a-new': ownSucceeded('a-new'), 'a-old': ownSucceeded('a-old') } });
    const job = (id: string, updatedAt: number) => ({
      ...heartbeat(id, '[Schedule] 周会行动项', updatedAt),
      type: 'schedule',
      status: 'completed',
    });
    renderGroup({
      group: {
        ...projectGroup(),
        sessions: [job('a-new', 10), job('a-old', 9)],
        latestActivityAt: 10,
      },
      sessionItemProps: sharedSessionProps({
        cronRunAggregatesByTaskId: { 'job-1': { runCount: 2, latestSessionId: 'a-new' } },
      }),
    });

    const latestRow = screen.getByTestId('sidebar-session-a-new');
    const statusLine = latestRow.querySelector('[data-testid="sidebar-cron-run-status-line"]');
    expect(statusLine).not.toBeNull();
    expect(statusLine!.querySelector('[data-testid="sidebar-cron-run-completed"]')?.textContent).toBe('完成');
    expect(statusLine!.contains(screen.getByTestId('sidebar-cron-run-toggle'))).toBe(true);
    expect(screen.getByTestId('sidebar-cron-run-count').textContent).toBe('x2');
    // 标题行只剩前缀和任务名：任务名独占整行宽度。
    const name = screen.getByTestId('sidebar-cron-task-name');
    expect(name.textContent).toBe('周会行动项');
    expect(name.closest('[data-testid="sidebar-cron-run-status-line"]')).toBeNull();
    expect(statusLine!.contains(name)).toBe(false);

    // 开关换了位置但仍是开关：点开历史、再收起。
    fireEvent.click(screen.getByTestId('sidebar-cron-run-toggle'));
    const olderRow = screen.getByTestId('sidebar-session-a-old');
    expect(olderRow.closest('[data-testid="sidebar-cron-older-run"]')).toBeTruthy();
    expect(olderRow.querySelector('[data-testid="sidebar-cron-run-status-line"] [data-testid="sidebar-cron-run-completed"]')?.textContent).toBe('完成');
    expect(olderRow.querySelector('[data-testid="sidebar-cron-run-toggle"]')).toBeNull();
    fireEvent.click(screen.getByTestId('sidebar-cron-run-toggle'));
    expect(screen.queryByTestId('sidebar-session-a-old')).toBeNull();
  });

  it('keeps the history toggle on the title row when the latest run has no terminal label', () => {
    renderGroup({}, heartbeat);

    const latestRow = screen.getByTestId('sidebar-session-run-new');
    expect(latestRow.querySelector('[data-testid="sidebar-cron-run-status-line"]')).toBeNull();
    expect(latestRow.querySelector('[data-testid="sidebar-cron-run-completed"]')).toBeNull();
    const toggle = screen.getByTestId('sidebar-cron-run-toggle');
    expect(latestRow.contains(toggle)).toBe(true);
    expect(toggle.textContent).toBe('x3');
  });
});
