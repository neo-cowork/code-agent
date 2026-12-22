import React, { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  Archive,
  ChevronRight,
  Folder,
  FolderOpen,
  ListChecks,
  Loader2,
  MessageSquareText,
  MoreHorizontal,
  PanelRightOpen,
  ScrollText,
  Settings2,
  SquarePen,
} from 'lucide-react';
import { toast } from '../../../hooks/useToast';
import { isWebMode } from '../../../utils/platform';
import { pickWorkingDirectory, showWebDirectoryPickerHint } from '../../../services/workingDirectoryPicker';
import { useCronStore } from '../../../stores/cronStore';
import type { SessionWithMeta } from '../../../stores/sessionStore';
import {
  buildSidebarProjectSummary,
  formatSidebarProjectSummaryLine,
} from '../../../utils/sidebarProjectSummary';
import { isWorkspaceExpanded } from '../../../utils/workspaceGrouping';
import { resolveSidebarGroupExpansionView } from '../../../utils/sidebarGroupExpansion';
import { SidebarMissingFolder } from './SidebarMissingFolder';
import { SidebarProjectDetail } from './SidebarProjectDetail';
import { SidebarProjectDrawer, type SidebarProjectDrawerSession } from './SidebarProjectDrawer';
import { SidebarSessionItem, type SidebarSessionItemSharedProps } from './SidebarSessionItem';
import {
  assembleSidebarCronRows,
  getSidebarCronTaskId,
  usesCronCenterHistory,
} from './sidebarCronRunFolding';
import type { SidebarDerivedSessions } from './useSidebarDerivedSessions';
import type { SidebarSessionActions } from './useSidebarSessionActions';
import { useI18n } from '../../../hooks/useI18n';
import { ProjectSettingsDialog } from '../../ProjectSettingsDialog';

/** 单个分组默认最多平铺多少条会话，超出折叠成「展开全部」。同工作空间历史过多时避免长列表淹没侧栏。 */
const SESSION_ROW_CAP = 5;

function formatGroupHoverTitle(displayName: string, paths: readonly string[]): string {
  const seen = new Set<string>();
  const extraFolders: string[] = [];
  for (const rawPath of paths) {
    const folderName = rawPath
      .trim()
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop();
    if (
      !folderName ||
      folderName === '~' ||
      /^[A-Za-z]:$/.test(folderName) ||
      folderName === displayName ||
      seen.has(folderName)
    ) {
      continue;
    }
    seen.add(folderName);
    extraFolders.push(folderName);
  }
  return [displayName, ...extraFolders].join(' · ');
}

export interface SidebarProjectGroupProps {
  group: SidebarDerivedSessions['workspaceGroupedSessions'][number];
  projectMetaById: SidebarDerivedSessions['projectMetaById'];
  setProjectMetaById: SidebarDerivedSessions['setProjectMetaById'];
  hasSearchFilters: boolean;
  expandedWorkspaces: Parameters<typeof isWorkspaceExpanded>[0];
  collapsingWorkspaces: Record<string, boolean>;
  expandedProjectDetails: Record<string, boolean>;
  projectDrawerKey: string | null;
  isCreatingSession: boolean;
  creatingWorkspaceKey: string | null;
  setProjectDrawerKey: Dispatch<SetStateAction<string | null>>;
  setExpandedProjectDetails: Dispatch<SetStateAction<Record<string, boolean>>>;
  handleToggleWorkspaceGroup: SidebarSessionActions['handleToggleWorkspaceGroup'];
  handleOpenWorkspaceAssets: SidebarSessionActions['handleOpenWorkspaceAssets'];
  handleNewWorkspaceChat: SidebarSessionActions['handleNewWorkspaceChat'];
  handleOpenProjectArtifactSession: SidebarSessionActions['handleOpenProjectArtifactSession'];
  handleStartProjectGoal: SidebarSessionActions['handleStartProjectGoal'];
  handleSelectSession: SidebarSessionActions['handleSelectSession'];
  handleRenameSidebarProject: SidebarSessionActions['handleRenameSidebarProject'];
  handleSetSidebarProjectStatus: SidebarSessionActions['handleSetSidebarProjectStatus'];
  handleSetSidebarProjectDescription: SidebarSessionActions['handleSetSidebarProjectDescription'];
  createWorkspaceChat: SidebarSessionActions['createWorkspaceChat'];
  buildProjectDrawerSessions: (groupSessions: SessionWithMeta[]) => SidebarProjectDrawerSession[];
  sessionItemProps: SidebarSessionItemSharedProps;
}

/**
 * 单个工作区/项目分组：分组头（折叠/控制台/详情/产物/新建按钮）+ 项目详情 + 项目抽屉 +
 * 展开后的会话行列表。从 `Sidebar` 巨型组件的 workspaceGroupedSessions.map body 抽出。
 * 会话行共享 props 经 sessionItemProps 单对象透传，零行为改动。
 */
export const SidebarProjectGroup: React.FC<SidebarProjectGroupProps> = ({
  group,
  projectMetaById,
  setProjectMetaById,
  hasSearchFilters,
  expandedWorkspaces,
  collapsingWorkspaces,
  expandedProjectDetails,
  projectDrawerKey,
  isCreatingSession,
  creatingWorkspaceKey,
  setProjectDrawerKey,
  setExpandedProjectDetails,
  handleToggleWorkspaceGroup,
  handleOpenWorkspaceAssets,
  handleNewWorkspaceChat,
  handleOpenProjectArtifactSession,
  handleStartProjectGoal,
  handleSelectSession,
  handleRenameSidebarProject,
  handleSetSidebarProjectStatus,
  handleSetSidebarProjectDescription,
  createWorkspaceChat,
  buildProjectDrawerSessions,
  sessionItemProps,
}) => {
  const { t, language } = useI18n();
  const p = t.sidebarProject;
  const {
    backgroundSessionMap,
    sessionRuntimes,
    sessionStates,
    hasNeedsInputForSession,
    reviewItemsBySessionId,
    currentSessionId,
    cronRunAggregatesByTaskId,
  } = sessionItemProps;

  const [showAllRows, setShowAllRows] = useState(false);
  const [expandedCronRunTasks, setExpandedCronRunTasks] = useState<Record<string, boolean>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  // 项目行「⋯」菜单开合态（2026-07-28 侧栏工作区入口重构：hover 图标簇收敛为 ⋯+新建）。
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);
  const cronExecutionsBySessionId = useCronStore((state) => state.executionsBySessionId);
  const latestCronExecutions = useCronStore((state) => state.latestExecutions);
  const recentCronExecutions = useCronStore((state) => state.recentExecutions);
  const cronExecutionsByJobId = useCronStore((state) => state.executionsByJobId);
  const IconComponent = group.isUncategorized ? MessageSquareText : Folder;
  const groupProjectId = group.projectId;
  const projectMeta = groupProjectId ? projectMetaById[groupProjectId] : undefined;
  const newSessionDirectory = group.projectId ? projectMeta?.primaryPath : group.path;
  const summary = buildSidebarProjectSummary({
    group,
    backgroundSessionMap,
    sessionRuntimes,
    sessionStates,
    hasNeedsInputForSession,
    reviewItemsBySessionId,
    cronExecutionLookup: {
      executionsBySessionId: cronExecutionsBySessionId,
      latestExecutions: latestCronExecutions,
      recentExecutions: recentCronExecutions,
      executionsByJobId: cronExecutionsByJobId,
    },
    projectMeta: hasSearchFilters && projectMeta
      ? { ...projectMeta, sessionCount: group.sessions.length }
      : projectMeta,
  });
  const groupHasCurrentSession = group.sessions.some((session) => session.id === currentSessionId);
  const groupExpansionSignals = {
    hasCurrentSession: groupHasCurrentSession,
    hasSearchFilters,
    unfinishedCount: summary.unfinishedCount,
  };
  const expansionView = resolveSidebarGroupExpansionView({
    // 未分类组无组头：旧版本可能持久化过「已收起」，此处恒视为展开，否则行容器带 collapsed 态且无入口恢复。
    persistedExpanded: group.isUncategorized || isWorkspaceExpanded(expandedWorkspaces, group.key),
    signals: groupExpansionSignals,
    isCollapsing: Boolean(collapsingWorkspaces[group.key]),
    displayName: summary.displayName,
    disableForceExpand: group.isUncategorized,
    labels: {
      forceExpandReason: p.forceExpandedReason,
      collapseTitle: p.collapseGroupTitle,
      expandTitle: p.expandGroupTitle,
      collapseAriaLabel: p.collapseGroupAria,
      expandAriaLabel: p.expandGroupAria,
      forceExpandAriaLabel: p.forceExpandedAria,
      protectionLabel: p.keepExpanded,
    },
  });
  // 快速对话层的合成未分类组：层头已是同名标题与唯一折叠控件，组头整行不渲染、会话行直挂层头下。
  const hideHeader = group.isUncategorized;
  const expanded = hideHeader || expansionView.isVisibleExpanded;
  const summaryLine = formatSidebarProjectSummaryLine({
    summary,
    isUncategorized: group.isUncategorized,
    isFiltered: hasSearchFilters,
    workspacePaths: group.paths,
    language,
  });
  const missingProjectId = summary.folderMissing ? groupProjectId : undefined;
  const title = group.isUncategorized
    ? p.plainChatTitle
    : formatGroupHoverTitle(summary.displayName, group.paths);
  const detailsExpanded = Boolean(expandedProjectDetails[group.key]);
  const drawerOpen = projectDrawerKey === group.key;
  const drawerSessions = drawerOpen ? buildProjectDrawerSessions(group.sessions as SessionWithMeta[]) : [];
  // 「选择工作目录」（2026-07-28 侧栏工作区入口重构）：复用 WORKSPACE.selectDirectory
  // （main 侧会写 app 工作目录 + 记 recentDirectories，用法同 WorkspaceSettings）。
  // 选中后在该目录下新建任务——新会话按 workingDirectory 归组，所选目录随即
  // 以工作区分组出现在侧栏，取代已退役的侧栏左上角「选择目录」行（批C2）。
  const handlePickWorkspaceDirectory = async () => {
    setMenuOpen(false);
    if (isWebMode()) {
      showWebDirectoryPickerHint(t.settings.workspace.actions.reselectWebHint);
      return;
    }
    try {
      const next = await pickWorkingDirectory(t.sidebar.selectDirectoryTitle);
      if (next) {
        await createWorkspaceChat(next, next);
      }
    } catch (error) {
      console.error('Failed to pick working directory:', error);
    }
  };
  return (
    <div
      data-sidebar-group-phase={expansionView.phase}
    >
      {!hideHeader && (
      <div
        className={`group sticky top-0 ${menuOpen ? 'z-30' : 'z-20'} flex items-center gap-2.5 w-full px-1.5 py-1.5 bg-[var(--sidebar-bg)] text-left hover:bg-zinc-800/40 transition-colors`}
        title={title}
      >
        {/* 组头底色制度（批P 第五波③）：非选中组头不给常驻底色——--sidebar-bg 是栏面本色
            （App 侧栏列同一块面；浅色下 zinc-950 是纯白，会读成选中条），只为 sticky 覆盖滚过的会话行，肉眼读作无底色；
            抬色（zinc-800/900）只属 hover 与选中行。修前 bg-zinc-900 是 6 月侧栏还是
            zinc-900 底时的遗留，07-27 侧栏换 zinc-950 后它就成了可见的常驻色块。 */}
        {/* 分组头对齐约定(2026-07-02 拍板,2026-07-26 强化)：图标+名称左对齐、整行垂直居中；
            展开收起 chevron 不常驻，hover/聚焦时才出现在名称右侧(参考 Codex)；
            未完成数右对齐，用"色球+数字"与会话行的状态圆点同一视觉语言，不用文字胶囊。
            07-26 Codex 式分组：分组头升格作一等工作区，会话行整体缩进，组间距 10px。
            07-28 对齐规范（数值实测，不是推算；单一真源见 Sidebar 根的横向节奏注释）：
            外框 = 根左右各让一条 --scrollbar-size(6)，右边那条给滚动条；各区块 px-1(4)；各行内 px-1.5(6)。
            ⇒ 左轨：图标左缘 16、文字左缘 42（16 + 图标 16 + gap 10）。分组头 px-1.5 同轨；
            会话行区 ml-2(8) 使行容器落在 18，行内 pl-0 + 16px 前导槽 + gap-2 = 18+24 = 42；
            展开行没有前导槽，用 pl-6(24) 补齐到同一条 42。
            ⇒ 右轨：内容右缘 224（240-6-4-6），角标 / 状态点 / 账号箭头 / 顶行最右图标同轴。
            四边 padding 全等 16 —— 改任一处要把**所有区块**一起对：工作目录行 / 新任务行 /
            能力区 / 会话列表 / 更新横幅 / 会话类型筛选条 / doctor 提示 / 账号区，一个都不能漏
            （2026-07-28 就漏了工作目录行与新任务行，产品负责人一眼看出「新任务样式不对」）。 */}
        {missingProjectId && (
          <SidebarMissingFolder
            projectId={missingProjectId}
            onRestore={(primaryPath) => {
              const id = missingProjectId;
              setProjectMetaById(current => ({
                ...current, [id]: { ...current[id], primaryPath, folderMissing: false },
              }));
            }}
          />
        )}
        <button
          type="button"
          title={expansionView.toggleTitle}
          aria-label={expansionView.toggleAriaLabel}
          aria-disabled={expansionView.forceExpanded ? 'true' : undefined}
          onClick={() => handleToggleWorkspaceGroup(group.key, expansionView)}
          className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
        >
          {!missingProjectId && <IconComponent className="w-4 h-4 shrink-0 text-zinc-400" />}
          <span className="min-w-0 truncate text-[13px] font-medium leading-5 text-zinc-200">
            {summary.displayName}
          </span>
          <ChevronRight
            className={`w-3 h-3 shrink-0 text-zinc-500 transition-all opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 ${
              expanded ? 'rotate-90' : ''
            }`}
          />
        </button>
        {summary.unfinishedCount > 0 && (
          <span
            data-testid="sidebar-group-unfinished"
            className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-400/90 px-1 text-[10px] font-medium tabular-nums text-zinc-900"
            title={p.unfinishedCount.replace('{count}', String(summary.unfinishedCount))}
            aria-label={p.unfinishedCount.replace('{count}', String(summary.unfinishedCount))}
          >
            {summary.unfinishedCount}
          </span>
        )}
        {/* Neo 协作徽标已按拍板移除(2026-07-02)：入口走账号菜单"Neo 协同" */}
        {/* 项目操作收敛为两个按钮（2026-07-28 产品负责人拍板）：「⋯」菜单 + 「新建」。
            原 hover 图标簇（设置/控制台/详情/产物）全部收进 ⋯ 菜单，另加「选择工作目录」；
            新建沿用侧栏左上角新任务的 SquarePen 图标。仍是默认隐藏、hover/聚焦浮现 +
            绝对定位覆盖右侧（不占流内宽度，避免窄侧栏挤叠流内徽标），未分类组不渲染。
            底色跟分组头同步（2026-07-29：默认 zinc-950 与侧栏底色齐平，hover 才提亮到
            zinc-900）——盖住行内内容靠的是不透明底色，底色错一拍就会露出一条异色补丁。
            右侧 2px inset 让最右新建图标中心与会话行 trailing 状态轴（rowRight - 14px）重合。 */}
        <div className="absolute right-0.5 top-1/2 z-10 hidden -translate-y-1/2 items-center rounded-md bg-[var(--sidebar-bg)] pl-1 transition-colors group-hover:bg-zinc-900 group-hover:flex group-focus-within:flex">
        {!group.isUncategorized && (
          <>
          <div className="relative" ref={menuRef}>
            <button /* ds-allow:button: 侧栏分组头 24px 图标触发钮，Button primitive 无对应微尺寸方形变体（同原 hover 图标钮形态） */
              type="button"
              aria-label={p.moreActions.replace('{name}', summary.displayName)}
              title={p.moreActions.replace('{name}', summary.displayName)}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((value) => !value)}
              className="ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-700/70 hover:text-zinc-200 focus:outline-hidden"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
            {menuOpen && (
              <div
                role="menu"
                aria-label={p.moreActions.replace('{name}', summary.displayName)}
                className="absolute right-0 top-full z-30 mt-1 min-w-[180px] rounded-lg border border-zinc-700 bg-zinc-800 py-1 shadow-xl"
              >
                <button /* ds-allow:button: 下拉菜单行（图标+文字左对齐列表项），Button primitive 居中动作钮形状不适配菜单项 */
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setSettingsOpen(true);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <Settings2 className="h-3.5 w-3.5 shrink-0" />
                  <span>{p.settings.title}</span>
                </button>
                <button /* ds-allow:button: 下拉菜单行（图标+文字左对齐列表项），Button primitive 居中动作钮形状不适配菜单项 */
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setProjectDrawerKey(group.key);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <PanelRightOpen className="h-3.5 w-3.5 shrink-0" />
                  <span>{p.openConsole}</span>
                </button>
                <button /* ds-allow:button: 下拉菜单行（图标+文字左对齐列表项），Button primitive 居中动作钮形状不适配菜单项 */
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false);
                    setExpandedProjectDetails((previous) => ({
                      ...previous,
                      [group.key]: !previous[group.key],
                    }));
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <ListChecks className="h-3.5 w-3.5 shrink-0" />
                  <span>{detailsExpanded ? p.collapseDetails : p.expandDetails}</span>
                </button>
                <button /* ds-allow:button: 下拉菜单行（图标+文字左对齐列表项），Button primitive 居中动作钮形状不适配菜单项 */
                  type="button"
                  role="menuitem"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setMenuOpen(false);
                    handleOpenWorkspaceAssets(groupProjectId);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <ScrollText className="h-3.5 w-3.5 shrink-0" />
                  <span>{p.openAssets}</span>
                </button>
                <button /* ds-allow:button: 下拉菜单行（图标+文字左对齐列表项），Button primitive 居中动作钮形状不适配菜单项 */
                  type="button"
                  role="menuitem"
                  title={isWebMode() ? t.settings.workspace.actions.reselectWebHint : undefined}
                  onClick={() => { void handlePickWorkspaceDirectory(); }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                >
                  <FolderOpen className="h-3.5 w-3.5 shrink-0" />
                  <span>{t.sidebar.selectDirectoryTitle}</span>
                </button>
                {missingProjectId && (
                  <button /* ds-allow:button: 下拉菜单行 */
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      void handleSetSidebarProjectStatus(missingProjectId, 'archived')
                        .catch(() => toast.error(p.folderActionFailed));
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-zinc-400 transition-colors hover:bg-zinc-700 hover:text-zinc-200"
                  >
                    <Archive className="h-3.5 w-3.5 shrink-0" />
                    <span>{p.removeFromSidebar}</span>
                  </button>
                )}
              </div>
            )}
          </div>
          <button /* ds-allow:button: 侧栏分组头 24px 图标钮，Button primitive 无对应微尺寸方形变体（同原 + 钮形态） */
            type="button"
            aria-label={p.newSessionIn.replace('{name}', summary.displayName)}
            title={p.newSessionIn.replace('{name}', summary.displayName)}
            onClick={(e) => handleNewWorkspaceChat(e, group.key, newSessionDirectory, group.projectId)}
            disabled={isCreatingSession || (creatingWorkspaceKey !== null && creatingWorkspaceKey !== group.key)}
            className="ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-700/70 hover:text-zinc-200 focus:outline-hidden disabled:opacity-50"
          >
            {creatingWorkspaceKey === group.key ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <SquarePen className="h-3.5 w-3.5" />
            )}
          </button>
          </>
        )}
    </div>
        {/* 设置对话框挪出 hover 浮现容器：容器离开 hover 会 display:none，
            把开着的对话框一起隐藏（原实现的缺陷）。 */}
        {group.projectId && (
          <ProjectSettingsDialog
            projectId={group.projectId}
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
          />
        )}
      </div>
      )}
      {detailsExpanded && !group.isUncategorized && (
        <SidebarProjectDetail
          projectId={group.projectId}
          meta={projectMeta}
          fallbackSessionCount={group.sessions.length}
          onOpenArtifactSession={handleOpenProjectArtifactSession}
          onStartGoal={(goal) => { void handleStartProjectGoal(goal, group.key, newSessionDirectory, group.projectId); }}
          onMetaChange={(update) => {
            const projectId = group.projectId;
            if (!projectId) return;
            setProjectMetaById((current) => {
              const next = update(current[projectId]);
              return next
                ? { ...current, [projectId]: next }
                : current;
            });
          }}
        />
      )}
      {drawerOpen && !group.isUncategorized && (
        <SidebarProjectDrawer
          title={summary.displayName}
          summaryLine={summaryLine}
          paths={group.paths}
          meta={projectMeta}
          summary={summary}
          sessions={drawerSessions}
          filtered={hasSearchFilters}
          onClose={() => setProjectDrawerKey(null)}
          onOpenSession={async (sessionId) => {
            await handleSelectSession(sessionId);
            setProjectDrawerKey(null);
          }}
          onOpenArtifactSession={async (artifact) => {
            await handleOpenProjectArtifactSession(artifact);
            setProjectDrawerKey(null);
          }}
          onStartGoal={async (goal) => {
            await handleStartProjectGoal(goal, group.key, newSessionDirectory, group.projectId);
            setProjectDrawerKey(null);
          }}
          onOpenGoalSession={async (sessionId) => {
            await handleSelectSession(sessionId);
            setProjectDrawerKey(null);
          }}
          onOpenWorkspaceAssets={() => {
            handleOpenWorkspaceAssets(groupProjectId);
            setProjectDrawerKey(null);
          }}
          onNewSession={async () => {
            await createWorkspaceChat(group.key, newSessionDirectory, group.projectId);
            setProjectDrawerKey(null);
          }}
          onRenameProject={groupProjectId
            ? async (name) => { await handleRenameSidebarProject(groupProjectId, name); }
            : undefined}
          onSetProjectDescription={groupProjectId
            ? async (description) => { await handleSetSidebarProjectDescription(groupProjectId, description); }
            : undefined}
          onSetProjectStatus={groupProjectId
            ? async (status) => { await handleSetSidebarProjectStatus(groupProjectId, status); }
            : undefined}
        />
      )}
      {expanded && (() => {
        // 折叠长列表：默认只平铺前 SESSION_ROW_CAP 条。搜索态或手动展开时全显；
        // 当前会话若排在 cap 之后，只把窗口扩到「刚好露出它」，其余仍折叠。
        // cron/heartbeat 的旧运行不占这个 cap：展开后缩进挂在该任务最新一行下面。
        const expandedCronTaskIds = new Set(
          Object.entries(expandedCronRunTasks)
            .filter(([, on]) => on)
            .map(([taskId]) => taskId),
        );
        const rowPlan = {
          sessions: group.sessions,
          runningSessionIds: new Set(group.sessions.filter((session) => (
            sessionRuntimes.get(session.id)?.status === 'running'
            || sessionStates[session.id]?.status === 'running'
            || sessionStates[session.id]?.status === 'queued'
            || session.status === 'running'
            || session.status === 'queued'
            || (usesCronCenterHistory(session) && hasNeedsInputForSession(session.id))
          )).map((session) => session.id)),
          aggregatesByTaskId: cronRunAggregatesByTaskId,
          expandedTaskIds: expandedCronTaskIds,
          currentSessionId,
          hasSearchFilters,
          rowCap: SESSION_ROW_CAP,
        };
        const visibleRows = assembleSidebarCronRows({ ...rowPlan, showAllRows });
        // 先让活动会话撑开 cap，再合并同组内仍在运行的旧定时运行（含已打开态），确保侧栏每个定时任务始终只占一行；搜索命中保留独立行。
        const visibleById = new Map(visibleRows.map(row => [row.session.id, row]));
        const visualRows = new Map<string, { row: typeof visibleRows[number]; activity: SessionWithMeta[] }>();
        for (const row of visibleRows) {
          const { session } = row;
          const taskId = getSidebarCronTaskId(session);
          const latestId = taskId && cronRunAggregatesByTaskId?.[taskId]?.latestSessionId;
          const combine = !hasSearchFilters && usesCronCenterHistory(session)
            && rowPlan.runningSessionIds.has(session.id) && latestId && latestId !== session.id;
          // Keep the first visible position even when recovery sorting puts the active run first.
          const main = (combine && visibleById.get(latestId)) || row;
          const entry = visualRows.get(main.session.id) ?? { row: main, activity: [] };
          if (main !== row) entry.activity.push(session as SessionWithMeta);
          visualRows.set(main.session.id, entry);
        }
        // 「展开全部」只对 cap 截掉的行计数。
        const uncappedFlat = assembleSidebarCronRows({ ...rowPlan, showAllRows: true })
          .filter((row) => !row.indented).length;
        const hiddenCount = uncappedFlat - visibleRows.filter((row) => !row.indented).length;
        const canToggle = !hasSearchFilters && (hiddenCount > 0 || showAllRows);
        return (
          <div
            className={`${expansionView.rowsClassName} ml-2`}
            data-sidebar-group-rows={group.key}
          >
            {group.sessions.length === 0 ? (
              <div className="px-3 py-1 text-xs text-zinc-600">{p.noSessions}</div>
            ) : (
              <>
                {Array.from(visualRows.values(), ({ row, activity }, index) => {
                  const taskId = getSidebarCronTaskId(row.session);
                  return (
                  <div
                    key={row.session.id}
                    className={`sidebar-project-row ${activity.length ? 'flex items-center gap-0.5' : ''} ${row.indented ? 'pl-4' : ''}`}
                    data-testid={row.indented ? 'sidebar-cron-older-run' : undefined}
                    style={{
                      '--sidebar-row-delay': `${Math.min(index * 24, 160)}ms`,
                    } as React.CSSProperties}
                  >
                    {activity.map((run) => (
                      <SidebarSessionItem key={run.id} session={run} {...sessionItemProps} overlapTarget="activity" />
                    ))}
                    <SidebarSessionItem
                      overlapTarget={activity.length ? 'latest' : undefined}
                      session={row.session as SessionWithMeta}
                      {...sessionItemProps}
                      cronRunsExpanded={Boolean(taskId && expandedCronTaskIds.has(taskId))}
                      onToggleCronRuns={hasSearchFilters ? undefined : (id) => {
                        setExpandedCronRunTasks((current) => ({ ...current, [id]: !current[id] }));
                      }}
                    />
                  </div>
                  );
                })}
                {canToggle && (
                  <button
                    type="button"
                    onClick={() => setShowAllRows((value) => !value)}
                    className="w-full pl-6 pr-3 py-1 text-left text-[11px] text-zinc-500 transition-colors hover:text-zinc-300 focus:outline-hidden"
                  >
                    {showAllRows ? p.collapse : p.expandAll.replace('{count}', String(group.sessions.length))}
                  </button>
                )}
              </>
            )}
          </div>
        );
      })()}
    </div>
  );
};
