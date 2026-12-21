// @vitest-environment jsdom
// ============================================================================
// 2026-07-28 侧栏工作区入口重构（批2.2）：项目行操作收敛为「⋯」菜单 +「新建」按钮。
//   1. 原 hover 图标簇（设置/控制台/详情/产物）不再独立渲染，全部收进 ⋯ 菜单
//   2. ⋯ 菜单含新增项「选择工作目录」：Tauri 模式下走原生目录选择器 + WORKSPACE.setCurrent，选中后在该目录新建任务
//   3. 「新建」沿用 p.newSessionIn 语义（在该项目下新建会话）
//   4. 未分类组（快速对话）两个按钮都不渲染（保持原行为）
// ============================================================================
import React from 'react';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { zh } from '../../../src/renderer/i18n/zh';
import * as projectClient from '../../../src/renderer/services/projectClient';
import { ProjectSpacePage } from '../../../src/renderer/components/features/projectSpace/ProjectSpacePage';
import { useSidebarSessionActions } from '../../../src/renderer/components/features/sidebar/useSidebarSessionActions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { SidebarProjectGroup } from '../../../src/renderer/components/features/sidebar/SidebarProjectGroup';
import type { SidebarSessionItemSharedProps } from '../../../src/renderer/components/features/sidebar/SidebarSessionItem';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { groupByWorkspace } from '../../../src/renderer/utils/workspaceGrouping';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete (window as any).domainAPI;
  delete (window as any).codeAgentDomainAPI;
  delete (window as any).__TAURI_INTERNALS__;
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

function groupProps(overrides: Partial<Parameters<typeof SidebarProjectGroup>[0]> = {}) {
  const props: Parameters<typeof SidebarProjectGroup>[0] = {
    group: {
      key: 'project:p1',
      name: 'code-agent',
      path: '/Users/linchen/Downloads/ai/code-agent',
      paths: ['/Users/linchen/Downloads/ai/code-agent'],
      projectId: 'p1',
      isUncategorized: false,
      sessions: [],
      latestActivityAt: 1700000000000,
    },
    projectMetaById: { p1: { name: 'code-agent' } },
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
    buildProjectDrawerSessions: () => [],
    sessionItemProps: sharedSessionProps(),
    ...overrides,
  };
  return props;
}

function renderGroup(overrides: Partial<Parameters<typeof SidebarProjectGroup>[0]> = {}) {
  const props = groupProps(overrides);
  return { props, ...render(<SidebarProjectGroup {...props} />) };
}

describe('SidebarProjectGroup ⋯ 菜单 + 新建（2026-07-28 重构）', () => {
  it('项目行只渲染 ⋯ 与 新建两个操作按钮，旧图标簇收进菜单', () => {
    const { getByRole, queryByRole } = renderGroup();
    expect(getByRole('button', { name: 'code-agent 更多操作' })).toBeTruthy();
    expect(getByRole('button', { name: '在 code-agent 新建会话' })).toBeTruthy();
    // 菜单未开时，原独立按钮不存在
    expect(queryByRole('button', { name: '打开项目控制台' })).toBeNull();
    expect(queryByRole('menuitem')).toBeNull();
  });

  it('⋯ 菜单收齐原 hover 功能并新增「选择工作目录」', () => {
    const { getByRole, getAllByRole } = renderGroup();
    fireEvent.click(getByRole('button', { name: 'code-agent 更多操作' }));
    const items = getAllByRole('menuitem').map((el) => el.textContent);
    expect(items).toEqual([
      '编辑项目',
      // 菜单项不带项目名（2026-07-28 拍板）：窄侧栏里会折两行，且菜单容器 aria-label 已含项目名
      '打开项目控制台',
      '展开项目详情',
      '产物与资产',
      '选择工作目录',
    ]);
  });

  it('「选择工作目录」走原生目录选择器 + WORKSPACE.setCurrent 并在选中目录下新建任务', async () => {
    (window as any).__TAURI_INTERNALS__ = {};
    dialogMocks.open.mockResolvedValueOnce('/picked/dir');
    const invoke = vi.fn(async () => ({ success: true, data: '/picked/dir' }));
    (window as any).domainAPI = { invoke };
    const createWorkspaceChat = vi.fn();
    const { getByRole, queryByRole } = renderGroup({ createWorkspaceChat });

    fireEvent.click(getByRole('button', { name: 'code-agent 更多操作' }));
    fireEvent.click(getByRole('menuitem', { name: '选择工作目录' }));

    await waitFor(() => {
      expect(createWorkspaceChat).toHaveBeenCalledWith('/picked/dir', '/picked/dir');
    });
    expect(dialogMocks.open).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      title: '选择工作目录',
    });
    expect(invoke).toHaveBeenCalledWith('domain:workspace', 'setCurrent', { dir: '/picked/dir' });
    // 菜单选中后关闭
    expect(queryByRole('menuitem')).toBeNull();
  });

  it('菜单里的「打开控制台」保持原行为（打开项目抽屉并关菜单）', () => {
    const setProjectDrawerKey = vi.fn();
    const { getByRole, queryByRole } = renderGroup({ setProjectDrawerKey });
    fireEvent.click(getByRole('button', { name: 'code-agent 更多操作' }));
    fireEvent.click(getByRole('menuitem', { name: '打开项目控制台' }));
    expect(setProjectDrawerKey).toHaveBeenCalledWith('project:p1');
    expect(queryByRole('menuitem')).toBeNull();
  });

  it('未分类组（快速对话）不渲染 ⋯ 与 新建', () => {
    const { queryByRole } = renderGroup({
      group: {
        key: '__uncategorized__',
        name: '快速对话',
        path: '',
        paths: [],
        isUncategorized: true,
        sessions: [],
        latestActivityAt: 1700000000000,
      },
      projectMetaById: {},
    });
    expect(queryByRole('button', { name: /更多操作/ })).toBeNull();
    expect(queryByRole('button', { name: /新建会话/ })).toBeNull();
  });
});


describe('SidebarProjectGroup new session directory', () => {
  const projectRoot = '/workspace/proj';
  const taskDirectory = '/workspace/任务_1124_x';
  const userFolderDirectory = '/workspace/weekly-notes';
  const taskSession = {
    id: 'task',
    title: 'Summarize notes',
    createdAt: 100,
    updatedAt: 300,
    workingDirectory: taskDirectory,
    projectId: 'p1',
    metadata: { projectPinned: true },
    modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
    messageCount: 2,
    turnCount: 1,
  } as SessionWithMeta;
  const [projectGroup] = groupByWorkspace([taskSession], 'Quick chat', 'Project');
  const projectMeta = { name: 'code-agent', primaryPath: projectRoot };
  const newSessionButton = { name: '在 code-agent 新建会话' };

  it('opens the project root on each of three consecutive project row clicks after a task', () => {
    const createWorkspaceChat = vi.fn();
    const handleNewWorkspaceChat = vi.fn(async (
      _event: React.MouseEvent,
      workspaceKey: string,
      directory?: string,
      projectId?: string,
    ) => createWorkspaceChat(workspaceKey, directory, projectId));
    const { getByRole } = renderGroup({
      group: projectGroup,
      projectMetaById: { p1: projectMeta },
      createWorkspaceChat,
      handleNewWorkspaceChat,
    });
    const button = getByRole('button', newSessionButton);

    expect(projectGroup.path).toBe(taskDirectory);
    for (const click of [1, 2, 3]) {
      fireEvent.click(button);
      expect(createWorkspaceChat).toHaveBeenNthCalledWith(click, projectGroup.key, projectRoot, 'p1');
    }
    expect(createWorkspaceChat).toHaveBeenCalledTimes(3);
  });

  it('uses the project root for drawer new sessions and both goal start buttons', () => {
    const goal = { id: 'g1', title: 'Summarize notes', status: 'active' as const, updatedAt: 100 };
    const { getByRole, getAllByRole, props } = renderGroup({
      group: projectGroup,
      projectMetaById: { p1: { ...projectMeta, goals: [goal] } },
      projectDrawerKey: projectGroup.key,
      expandedProjectDetails: { [projectGroup.key]: true },
    });

    fireEvent.click(getByRole('button', { name: '新建项目会话' }));
    expect(props.createWorkspaceChat).toHaveBeenCalledWith(projectGroup.key, projectRoot, 'p1');

    const goalButtons = getAllByRole('button', { name: '从目标 Summarize notes 新建项目会话' });
    expect(goalButtons).toHaveLength(2);
    goalButtons.forEach((button) => fireEvent.click(button));
    expect(props.handleStartProjectGoal).toHaveBeenCalledTimes(2);
    expect(props.handleStartProjectGoal).toHaveBeenNthCalledWith(1, goal, projectGroup.key, projectRoot, 'p1');
    expect(props.handleStartProjectGoal).toHaveBeenNthCalledWith(2, goal, projectGroup.key, projectRoot, 'p1');
  });

  it('uses the group path for the new session button on a folder group without a project', () => {
    const [group] = groupByWorkspace([{ ...taskSession, projectId: undefined, workingDirectory: userFolderDirectory }], 'Quick chat', 'Project');
    const { getByRole, props } = renderGroup({ group, projectMetaById: {} });

    fireEvent.click(getByRole('button', { name: '在 weekly-notes 新建会话' }));
    expect(props.handleNewWorkspaceChat).toHaveBeenCalledWith(expect.anything(), group.key, userFolderDirectory, undefined);
  });

  it('keeps the project id and leaves the directory unset when the project has no folder', () => {
    const { getByRole, props } = renderGroup({
      group: projectGroup,
      projectMetaById: { p1: { name: 'code-agent' } },
    });

    fireEvent.click(getByRole('button', newSessionButton));
    expect(props.handleNewWorkspaceChat).toHaveBeenCalledWith(expect.anything(), projectGroup.key, undefined, 'p1');
  });
});

function AssetsHarness({ folderOnly }: { folderOnly: boolean }) {
  const [projectDrawerKey, setProjectDrawerKey] = React.useState<string | null>(null);
  const showPage = useAppStore((state) => state.showProjectSpacePage);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);
  const props = groupProps({ projectDrawerKey, setProjectDrawerKey });
  props.sessionItemProps.currentSessionId = currentSessionId;
  if (folderOnly) {
    props.group = { ...props.group, key: '/workspace/notes', path: '/workspace/notes', projectId: undefined };
  }
  const actions = useSidebarSessionActions({
    currentSessionId,
    openWorkspacePreview: useAppStore.getState().openWorkspacePreview,
    t: zh,
  } as Parameters<typeof useSidebarSessionActions>[0]);
  return (
    <>
      <SidebarProjectGroup {...props} handleOpenWorkspaceAssets={actions.handleOpenWorkspaceAssets} />
      {showPage && <ProjectSpacePage onClose={useAppStore.getState().closeProjectSpacePage} />}
    </>
  );
}

describe('project assets navigation', () => {
  const app = useAppStore.getState();
  const sessions = useSessionStore.getState();
  afterEach(() => {
    vi.restoreAllMocks();
    useAppStore.setState(app);
    useSessionStore.setState(sessions);
  });

  function open(entry: string, folderOnly = false) {
    useSessionStore.setState({
      currentSessionId: 'chat-x',
      sessions: [{ id: 'chat-x', projectId: 'x', title: 'X' } as SessionWithMeta],
    });
    app.setWorkbenchCollapsed(true);
    const view = render(<AssetsHarness folderOnly={folderOnly} />);
    fireEvent.click(view.getByRole('button', { name: /更多操作/ }));
    if (entry === 'console') {
      fireEvent.click(view.getByRole('menuitem', { name: '打开项目控制台' }));
      fireEvent.click(view.getByText('打开项目产物'));
      expect(view.queryByText('打开项目产物')).toBeNull();
    } else {
      fireEvent.click(view.getByRole('menuitem', { name: '产物与资产' }));
    }
    return view;
  }

  describe.each(['menu', 'console'])('%s', (entry) => {
    it.each([true, false])('opens only the selected project (empty=%s)', async (empty) => {
      const artifacts = vi.spyOn(projectClient, 'getProjectArtifacts').mockImplementation(async (id) =>
        id === 'p1' && empty ? [] : [{ id, kind: 'file', title: id + '.md', createdAt: 100, sessionId: id }]);
      const view = open(entry);
      expect(view.getByTestId('project-space-page')).toBeTruthy();
      expect(view.getByTestId('project-space-tab-assets').getAttribute('aria-selected')).toBe('true');
      if (empty) expect(await view.findByText(zh.projectSpace.assetsEmpty)).toBeTruthy();
      else expect((await view.findByTestId('project-space-asset-p1')).textContent).toContain('p1.md');
      expect(artifacts.mock.calls).toEqual([['p1']]);
      expect(view.queryByTestId('project-space-asset-x')).toBeNull();
      expect(useAppStore.getState().projectSpaceTarget).toBeNull();
      expect(useAppStore.getState().workbenchCollapsed).toBe(true);
    });

    it('expands overview for a folder without a project', () => {
      open(entry, true);
      expect(useAppStore.getState()).toMatchObject({
        showProjectSpacePage: false, activeWorkbenchTab: 'overview', workbenchCollapsed: false, workbenchCollapsedByUser: false,
      });
    });
  });

  it('reopens Assets after changing tabs on the mounted page', async () => {
    vi.spyOn(projectClient, 'getProjectArtifacts').mockResolvedValue([]);
    const view = open('menu');
    await view.findByText(zh.projectSpace.assetsEmpty);
    fireEvent.click(view.getByTestId('project-space-tab-activity'));
    expect(view.getByTestId('project-space-tab-assets').getAttribute('aria-selected')).toBe('false');
    fireEvent.click(view.getByRole('button', { name: /更多操作/ }));
    fireEvent.click(view.getByRole('menuitem', { name: '产物与资产' }));
    expect(await view.findByText(zh.projectSpace.assetsEmpty)).toBeTruthy();
    expect(view.getByTestId('project-space-tab-assets').getAttribute('aria-selected')).toBe('true');
    expect(useAppStore.getState().projectSpaceTarget).toBeNull();
  });

  it('preserves manual collapse on auto preview', () => {
    app.setWorkbenchCollapsed(true);
    app.openWorkspacePreview({ source: 'auto' });
    expect(useAppStore.getState()).toMatchObject({ workbenchCollapsed: true, workbenchCollapsedByUser: true });
  });
});
