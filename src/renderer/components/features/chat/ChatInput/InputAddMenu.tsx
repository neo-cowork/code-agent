// Codex 风格 "+" 二级菜单：收纳 ChatInput 工具栏低频入口。
// B+ 设计：上传 / 能力（专家/团队/技能/连接器）都进这里，
// ChatInput 工具栏只露真正高频的（权限模式 / 上下文 / 模型 / 语音 / 发送）。

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { divisionCopy } from '@shared/i18n/taskDivision';
import { selectComposerExpert } from './selectComposerExpert';
import { Plus, Image as ImageIcon, MonitorUp, Bot, ChevronRight, Plug, Sparkles, UsersRound, BookX, Mic } from 'lucide-react';
import type { AppSettings } from '@shared/contract';
import { findRecommendedMcpServer } from '@shared/constants/mcpCatalog';
import { translateCatalogText } from '../../../../utils/catalogText';
import { getMcpServiceName } from '../../../../utils/getRegisteredServiceName';
import { IPC_DOMAINS } from '@shared/ipc';
import { useAppStore } from '../../../../stores/appStore';
import { useAgentRegistryStore } from '../../../../stores/agentRegistryStore';
import { isPanelVisibleAgent } from '../../../../../shared/contract/agentRegistry';
import { useComposerStore } from '../../../../stores/composerStore';
import { isSessionScopeKey } from '../../../../stores/composerScopeModel';
import { useSessionStore } from '../../../../stores/sessionStore';
import { useTeamRecipeStore } from '../../../../stores/teamRecipeStore';
import { useWorkbenchCapabilityRegistry } from '../../../../hooks/useWorkbenchCapabilityRegistry';
import type { WorkbenchCapabilityRegistryItem } from '../../../../utils/workbenchCapabilityRegistry';
import { useI18n } from '../../../../hooks/useI18n';
import { useLocalizeRole } from '../../../../hooks/useLocalizeRole';
import { localizeBuiltinRoleCopy } from '@shared/localizeBuiltinRoleCopy';
import { getNativeDesktopPermissionStatus, isNativeDesktopAvailable } from '../../../../services/nativeDesktop';
import { Button } from '../../../primitives/Button';
import { desktopCopy } from '../../../../i18n/desktopDemo';
import type { DemoSkill } from '@shared/contract/demoRun';
import { DesktopRunDialog } from '../../../workbench/DesktopRunDialog';
import { desktopRequest, useDesktopDemoStore } from '../../../../stores/desktopDemoStore';
import { useMeetingSessionStore } from '../../../../stores/meetingSessionStore';
import {
  invokeNativeCommandAction,
  isNativeCommandRuntimeAvailable,
  type AppshotsLastFrontApp,
} from '../../../../services/nativeCommandFacade';
import ipcService from '../../../../services/ipcService';
import { Toggle } from '../../../primitives/Toggle';
import { InputAddSubmenu, type InputAddSubmenuItem } from './InputAddSubmenu';
import { getConnectorDeniedRecovery } from '../../../../utils/connectorDeniedRecovery';
import { interpolatePlural } from '../../../../i18n/interpolate';

interface Props {
  draft?: string;
  onFileSelect: (files: FileList) => void;
  /** 当轮能力选择动作（由 ChatInput 从 useChatInputSlashCommands 透传） */
  onSelectCapability: (capability: WorkbenchCapabilityRegistryItem) => void;
}

type SubmenuKind = 'experts' | 'teams' | 'skills' | 'connectors';

/** hover 离开能力行到进入 flyout 之间有个间隙，留一点宽限避免 flyout 被误关 */
const SUBMENU_CLOSE_GRACE_MS = 150;
const SUBMENU_DWELL_MS = 200;
/** 二级面板宽度（px），与 InputAddSubmenu 的 panelWidth 默认一致 */
const SUBMENU_PANEL_WIDTH_PX = 300;

export const InputAddMenu: React.FC<Props> = ({
  draft = '',
  onFileSelect,
  onSelectCapability,
}) => {
  const { t, language } = useI18n();
  const localizeRole = useLocalizeRole();
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<SubmenuKind | null>(null);
  // 视口装不下右探 flyout 时停靠在整个菜单上方；每次开 flyout 时按行 rect 现算
  const [submenuOverlay, setSubmenuOverlay] = useState(false);
  const [dockHeight, setDockHeight] = useState<number>();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submenuPanelRef = useRef<HTMLDivElement | null>(null);
  // 短视口只压缩可滚动列表。菜单高度随平台、语言和前台应用提示变化。
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!open || !submenu || !submenuOverlay || !menu) return;
    // 聊天区上方还有标题和提示条，overflow 祖先会裁掉视口内的搜索框。
    const clips: HTMLElement[] = [];
    for (let el = menu.parentElement; el; el = el.parentElement) {
      if (/^(hidden|clip|auto|scroll)$/.test(getComputedStyle(el).overflowY)) clips.push(el);
    }
    const measure = () => {
      const top = Math.max(0, ...clips.map((el) => el.getBoundingClientRect().top + el.clientTop));
      setDockHeight(Math.max(0, Math.floor(menu.getBoundingClientRect().top - top) - 8));
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(menu);
    clips.forEach((el) => observer?.observe(el));
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [open, submenu, submenuOverlay]);

  // 其他入口（如「引用的资料读不到 → 改用上传」）通过 composerStore 请求打开同一个文件选择器
  const filePickerRequestId = useComposerStore((s) => s.filePickerRequestId);
  const seenFilePickerRequestRef = useRef(filePickerRequestId);
  useEffect(() => {
    if (filePickerRequestId === seenFilePickerRequestRef.current) return;
    seenFilePickerRequestRef.current = filePickerRequestId;
    fileInputRef.current?.click();
  }, [filePickerRequestId]);
  const submenuCloseTimerRef = useRef<number | null>(null);
  const dwellRef = useRef<{ kind: SubmenuKind; timer: number } | null>(null);
  // 四个能力行的 DOM 引用：flyout 错位修复靠指针坐标对行 rect 做几何判定（见 handleMenuMouseMove）
  const submenuRowRefs = useRef<Partial<Record<SubmenuKind, HTMLDivElement | null>>>({});

  // 连接器 flyout 合并 MCP servers（用户真实已连接/已添加的，如飞书）与 host 原生
  // 连接器（Mail/Calendar 等，桌面端才有）：两者共用同一条 selectedXxxIds 挂载链路。
  const { skills, connectors, mcpServers } = useWorkbenchCapabilityRegistry();
  const connectorEntries: WorkbenchCapabilityRegistryItem[] = [...mcpServers, ...connectors];
  // 用户只与专家交互：传统内置 agent（coder/reviewer/…）与系统型 agent 不进选择列表
  const allExpertEntries = useAgentRegistryStore((s) => s.entries);
  const expertEntries = allExpertEntries.filter(isPanelVisibleAgent);
  const activeAgentId = useAppStore((s) => s.activeAgentId);
  const setActiveAgentId = useAppStore((s) => s.setActiveAgentId);
  const openCapabilityHub = useAppStore((s) => s.openCapabilityHub);
  const recipes = useTeamRecipeStore((s) => s.recipes);
  const recipesLoaded = useTeamRecipeStore((s) => s.isLoaded);
  const refreshRecipes = useTeamRecipeStore((s) => s.refresh);
  const selectedTeamRecipeId = useComposerStore((s) => s.selectedTeamRecipeId);
  const setSelectedTeamRecipeId = useComposerStore((s) => s.setSelectedTeamRecipeId);
  const openSettingsTab = useAppStore((s) => s.openSettingsTab);
  // 本任务「不用记忆」：草稿/空间槽读 composer 意图；会话槽读 host 真源
  // （session.memoryMode）。会话一旦有消息即锁定档位——这是任务级承诺，不是偏好。
  const composerActiveScopeKey = useComposerStore((s) => s.activeScopeKey);
  const draftMemoryOff = useComposerStore((s) => s.draftMemoryOff);
  const setDraftMemoryOff = useComposerStore((s) => s.setDraftMemoryOff);
  const currentSessionId = useSessionStore((s) => s.currentSessionId);
  const currentSessionList = useSessionStore((s) => s.sessions);
  const currentMessages = useSessionStore((s) => s.messages);
  const updateSessionMemoryMode = useSessionStore((s) => s.updateSessionMemoryMode);
  const memoryInSessionScope = isSessionScopeKey(composerActiveScopeKey);
  const memoryCurrentSession = memoryInSessionScope
    ? currentSessionList.find((s) => s.id === currentSessionId)
    : undefined;
  // messages 是当前会话内存态；messageCount 兜底（会话列表行带的是持久化计数）
  const memoryLocked = memoryInSessionScope
    && (currentMessages.length > 0 || (memoryCurrentSession?.messageCount ?? 0) > 0);
  const memoryOff = memoryInSessionScope
    ? memoryCurrentSession?.memoryMode === 'off'
    : draftMemoryOff;
  const toggleMemoryOff = (next: boolean) => {
    if (memoryInSessionScope) {
      // 空白会话（0 消息）尚可改档：直接落 host；有消息则开关已禁用，不应到达
      if (memoryLocked || !currentSessionId) return;
      void updateSessionMemoryMode(currentSessionId, next ? 'off' : 'auto');
      return;
    }
    setDraftMemoryOff(next);
  };
  const [desktopAvailable, setDesktopAvailable] = useState(false);
  useEffect(() => {
    if (!open) { setDesktopAvailable(false); return; }
    let live = true;
    void desktopRequest<boolean>('desktopAvailable').then(ok => {
      if (live) setDesktopAvailable(ok === true);
    }).catch(() => { if (live) setDesktopAvailable(false); });
    return () => { live = false; };
  }, [open]);
  // 照学过的步骤做：只在本机装有 Excel 壳、且这个对话启用过 Excel 技能时出现
  const [replayable, setReplayable] = useState(false);
  const [excelRun, setExcelRun] = useState<string>();
  useEffect(() => {
    if (!open || !currentSessionId) { setReplayable(false); return; }
    let live = true;
    void desktopRequest<DemoSkill[]>('desktopReplaySkills', currentSessionId).then(list => {
      if (live) setReplayable((list ?? []).some(skill => skill.draft));
    }, () => { if (live) setReplayable(false); });
    return () => { live = false; };
  }, [open, currentSessionId]);
  // 「记这场会」：只在桌面端出现（录音靠本机采集）；已在记录时禁用，录制条上操作
  const meetingRecording = useMeetingSessionStore((s) => Boolean(s.status?.current));
  const startMeeting = useMeetingSessionStore((s) => s.start);
  const [lastFrontApp, setLastFrontApp] = useState<AppshotsLastFrontApp | null>(null);
  const [appshotsEnabled, setAppshotsEnabled] = useState(true);
  const [lastFrontAppLoading, setLastFrontAppLoading] = useState(false);

  const loadLastFrontApp = async () => {
    if (!isNativeCommandRuntimeAvailable()) {
      setLastFrontApp(null);
      setLastFrontAppLoading(false);
      return;
    }
    setLastFrontAppLoading(true);
    const [lastAppResult, settingsResult] = await Promise.allSettled([
      invokeNativeCommandAction('getLastFrontApp'),
      ipcService.invokeDomain<AppSettings>(IPC_DOMAINS.SETTINGS, 'get'),
    ]);
    if (lastAppResult.status === 'fulfilled') setLastFrontApp(lastAppResult.value);
    if (settingsResult.status === 'fulfilled') {
      setAppshotsEnabled(settingsResult.value?.appshots?.enabled !== false);
    }
    setLastFrontAppLoading(false);
  };

  const clearSubmenuCloseTimer = () => {
    if (submenuCloseTimerRef.current !== null) {
      window.clearTimeout(submenuCloseTimerRef.current);
      submenuCloseTimerRef.current = null;
    }
  };
  const clearDwell = () => {
    if (dwellRef.current) {
      window.clearTimeout(dwellRef.current.timer);
      dwellRef.current = null;
    }
  };
  const needsOverlay = (kind: SubmenuKind) => {
    const row = submenuRowRefs.current[kind];
    return !!row && row.getBoundingClientRect().right + 4 + SUBMENU_PANEL_WIDTH_PX > window.innerWidth - 8;
  };
  const clearSubmenuTimers = () => {
    clearDwell();
    clearSubmenuCloseTimer();
  };
  const openSubmenu = (kind: SubmenuKind, overlay = needsOverlay(kind)) => {
    clearSubmenuTimers();
    setSubmenuOverlay(overlay);
    setSubmenu(kind);
  };
  const hoverRow = (kind: SubmenuKind) => {
    if (!needsOverlay(kind)) {
      openSubmenu(kind, false);
      return;
    }
    clearSubmenuCloseTimer();
    // 穿过其他分类去面板时保留当前列表。同一行内移动不重置计时。
    if (dwellRef.current?.kind === kind) return;
    clearDwell();
    if (submenu !== kind) {
      dwellRef.current = { kind, timer: window.setTimeout(() => openSubmenu(kind), SUBMENU_DWELL_MS) };
    }
  };
  const closeSubmenuNow = () => {
    clearSubmenuTimers();
    setSubmenu(null);
  };
  const dismissSubmenu = (kind: SubmenuKind) => {
    closeSubmenuNow();
    submenuRowRefs.current[kind]?.querySelector('button')?.focus({ preventScroll: true });
  };
  const scheduleSubmenuClose = () => {
    clearSubmenuTimers();
    submenuCloseTimerRef.current = window.setTimeout(() => {
      submenuCloseTimerRef.current = null;
      setSubmenu(null);
    }, SUBMENU_CLOSE_GRACE_MS);
  };

  // macOS 式二级菜单：flyout 是行的 DOM 子节点且向上展开时会盖住上面的行，
  // 被盖住行的 onMouseEnter 永远不触发（指针物理上在 flyout 上）。所以不看
  // 事件目标，看指针纵坐标落在哪个行的纵向区间（行横跨整列、flyout 向右伸出，
  // 故只要求 clientX 不越出菜单左缘）——落到哪行就开哪行的 flyout；
  // 宽屏落在菜单容器内的非行区域（上传按钮/边缘）走 150ms grace 关闭；
  // 落在菜单容器外（flyout 探出菜单顶/底的部分）维持现状，不打断正在浏览的 flyout。
  const handleMenuMouseMove = (e: React.MouseEvent) => {
    if (submenuOverlay && submenuPanelRef.current?.contains(e.target as Node)) {
      clearSubmenuTimers();
      return;
    }
    const { clientX, clientY } = e;
    const inRect = (rect: DOMRect) => (
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
    );
    const inRowBand = (rect: DOMRect) => (
      clientX >= rect.left && clientY >= rect.top && clientY <= rect.bottom
    );
    for (const [kind, el] of Object.entries(submenuRowRefs.current)) {
      if (el && inRowBand(el.getBoundingClientRect())) {
        hoverRow(kind as SubmenuKind);
        return;
      }
    }
    clearDwell();
    const menuEl = menuRef.current;
    if (menuEl && inRect(menuEl.getBoundingClientRect())) {
      // 窄屏去面板必须穿过上传等操作行，在整个菜单内保持可达。
      if (submenuOverlay) clearSubmenuCloseTimer();
      else scheduleSubmenuClose();
    }
  };

  const closeMenu = () => {
    closeSubmenuNow();
    setOpen(false);
  };
  const attachLastFrontApp = async () => {
    if (!lastFrontApp?.alive || lastFrontApp.attachable === false) return;
    if (!appshotsEnabled) {
      openSettingsTab('appshots');
      closeMenu();
      return;
    }
    try {
      const permissions = await getNativeDesktopPermissionStatus();
      const required = permissions.permissions.filter((permission) => (
        permission.kind === 'screenCapture' || permission.kind === 'accessibility'
      ));
      if (required.length < 2 || required.some((permission) => permission.status !== 'granted')) {
        openSettingsTab('appshots');
        closeMenu();
        return;
      }
    } catch {
      openSettingsTab('appshots');
      closeMenu();
      return;
    }
    await invokeNativeCommandAction('triggerAppshotForPid', { pid: lastFrontApp.pid });
    closeMenu();
  };
  const lastFrontAppLabel = lastFrontApp
    ? t.inputAddMenu.attachLastAppLabel.replace('{appName}', lastFrontApp.appName)
    : t.inputAddMenu.attachLastApp;
  const lastFrontAppAttachable = lastFrontApp
    ? (lastFrontApp.attachable ?? lastFrontApp.alive) && lastFrontApp.alive
    : false;
  const lastFrontAppReason = lastFrontAppLoading
    ? t.inputAddMenu.attachLastAppLoading
    : !lastFrontApp
      ? t.inputAddMenu.attachLastAppNoTarget
      : lastFrontApp.reasonCode === 'finder_desktop'
        ? t.inputAddMenu.attachLastAppFinderDesktop
        : lastFrontApp.reasonCode === 'app_closed' || !lastFrontApp.alive
          ? t.inputAddMenu.attachLastAppClosed.replace('{appName}', lastFrontApp.appName)
          : undefined;
  const focusComposer = () => {
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[data-testid="chat-composer-textarea"]')?.focus());
  };
  // 专家声明的 optional 连接器默认关着、不进底栏；用户主动打开这个菜单时才标明「谁推荐的」。
  // 查找要用未过滤的 entries：面板隐藏不等于没激活，底栏徽标（MountedConnectorIcons）也认未过滤的
  const activeExpert = allExpertEntries.find((entry) => entry.id === activeAgentId);
  const expertOptionalIds = new Set(
    (activeExpert?.connectors || []).filter((connector) => connector.level === 'optional').map((connector) => connector.id),
  );
  const capabilityItems = (items: WorkbenchCapabilityRegistryItem[]): InputAddSubmenuItem[] => items.map((item) => {
    const catalogEntry = item.kind === 'mcp' && item.label === item.id
      ? findRecommendedMcpServer(item.id)
      : undefined;
    const catalogName = item.kind === 'mcp' && item.label === item.id
      ? getMcpServiceName(
          item.id,
          catalogEntry ? [{ ...catalogEntry, name: translateCatalogText(catalogEntry.name, language) ?? catalogEntry.name }] : [],
          t.settings.mcp.grid,
        )
      : undefined;
    const unavailable = item.kind === 'mcp' && item.enabled === false;
    const recovery = item.kind === 'connector' && !item.connected ? getConnectorDeniedRecovery(item, t) : undefined;
    return {
      id: item.id,
      label: recovery?.name ?? catalogName ?? item.label,
      sublabel: item.kind !== 'skill' && expertOptionalIds.has(item.id)
        ? t.chatInput.connectorSource.menuRecommended.replace('{expert}', activeExpert ? localizeRole(activeExpert.id, { name: activeExpert.displayName || activeExpert.name || activeExpert.id }).name : '')
        : undefined,
      description: item.kind === 'skill'
        ? item.description
        : item.kind === 'connector'
          ? (recovery ? t.connectorRecovery.denied : item.detail || item.capabilities.join(' · '))
          // MCP server：优先展示与能力中心「连接器」页同源的目录描述，没有才回退工具数
          : unavailable
            ? t.chatInput.connectorSource.hubOff
            : translateCatalogText(item.description, language) || item.error || (item.toolCount > 0 ? interpolatePlural(t.inputAddMenu.submenuMcpTools, item.toolCount) : undefined),
      unavailable,
      selected: item.selected,
    };
  });
  const teamItems: InputAddSubmenuItem[] = recipes.map((recipe) => ({
    id: recipe.id,
    label: translateCatalogText(recipe.name, language),
    sublabel: recipe.lead ? t.inputAddMenu.teamLeadPrefix.replace('{lead}', localizeRole(recipe.lead.roleId, { name: recipe.lead.roleId }).name) : undefined,
    description: translateCatalogText(recipe.description, language),
    selected: recipe.id === selectedTeamRecipeId,
  }));
  const expertItems: InputAddSubmenuItem[] = expertEntries.map((entry) => {
    const localized = localizeRole(entry.id, { name: entry.displayName || entry.name || entry.id, profession: entry.profession });
    return {
      id: entry.id,
      label: localized.name,
      sublabel: localized.profession,
      description: localizeBuiltinRoleCopy(entry.id, { description: entry.description }, language).description,
      selected: entry.id === activeAgentId,
    };
  });
  useEffect(() => {
    if (open && !recipesLoaded) void refreshRecipes();
  }, [open, recipesLoaded, refreshRecipes]);

  useEffect(() => {
    if (open) void loadLastFrontApp();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      closeMenu();
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!open || event.key !== 'Escape') return;
    // Keep menu Escape local before the document shortcut can stop the session.
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.defaultPrevented) return;
    event.preventDefault();
    if (submenu !== null) {
      dismissSubmenu(submenu);
      return;
    }
    closeMenu();
    const target = document.querySelector<HTMLElement>('[data-testid="chat-composer-textarea"]') ?? triggerRef.current;
    target?.focus({ preventScroll: true });
  };

  useEffect(() => () => clearSubmenuTimers(), []);

  return (
    <div className="relative flex items-center gap-1" onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        onClick={(event) => {
          if (open) {
            closeMenu();
            return;
          }
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
        aria-label={t.inputAddMenu.moreOptionsAria}
        aria-expanded={open}
        title={t.inputAddMenu.moreOptionsTitle}
        className="relative flex-shrink-0 w-8 h-8 -ml-2 rounded-lg flex items-center justify-center text-zinc-500 hover:text-zinc-300 hover:bg-zinc-700/50 transition-colors before:absolute before:content-[''] before:top-0 before:-bottom-3 before:-left-2.5 before:-right-0.5"
      >
        <Plus className="w-4 h-4" />
      </button>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onFileSelect(e.target.files);
          }
          e.target.value = '';
          closeMenu();
        }}
      />

      {open && (
        <div
          ref={menuRef}
          onMouseMove={handleMenuMouseMove}
          onMouseLeave={scheduleSubmenuClose}
          className="absolute bottom-full left-0 mb-2 min-w-[220px] py-1 bg-zinc-800 border border-zinc-700 rounded-lg shadow-xl z-30"
        >
          {/* 本任务不用记忆：任务级承诺，放在菜单首行；开始后锁定，只读展示原因 */}
          <div
            data-testid="input-add-memory-row"
            className="flex w-full items-center gap-2 px-3 py-2 text-left"
          >
            <BookX className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs text-zinc-200">{t.inputAddMenu.memoryOffLabel}</span>
              <span className="block truncate text-[10px] text-zinc-500">
                {memoryLocked ? t.inputAddMenu.memoryOffLockedHint : t.inputAddMenu.memoryOffHint}
              </span>
            </span>
            <Toggle
              checked={memoryOff}
              onChange={toggleMemoryOff}
              disabled={memoryLocked}
              aria-label={t.inputAddMenu.memoryOffLabel}
              title={memoryLocked ? t.inputAddMenu.memoryOffLockedHint : undefined}
            />
          </div>

          <div className="border-t border-zinc-700/60 mb-1" />

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            onMouseEnter={submenuOverlay ? clearSubmenuTimers : closeSubmenuNow}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-700 transition-colors text-left"
          >
            <ImageIcon className="w-3.5 h-3.5 text-zinc-400" />
            <span>{t.inputAddMenu.uploadLabel}</span>
          </button>

          <button /* ds-allow:button: 添加菜单整行热区（图标+标签+原因），与上方上传项同形，Button primitive 不适配 */
            type="button"
            disabled={!lastFrontAppAttachable || lastFrontAppLoading}
            onClick={() => { void attachLastFrontApp(); }}
            aria-label={lastFrontAppLabel}
            title={lastFrontAppReason}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-700 transition-colors text-left disabled:cursor-not-allowed disabled:opacity-50"
          >
            <MonitorUp className="w-3.5 h-3.5 text-zinc-400" />
            <span className="min-w-0 flex-1 truncate">{lastFrontAppLabel}</span>
            {lastFrontAppReason && (
              <span className="max-w-[9rem] truncate text-[10px] text-zinc-500">{lastFrontAppReason}</span>
            )}
          </button>

          {desktopAvailable && <Button type="button" size="sm" variant="ghost" fullWidth
            className="justify-start" data-testid="input-add-desktop-demo"
            leftIcon={<MonitorUp className="size-3.5" />}
            onClick={async () => {
              closeMenu();
              const session = currentSessionId ?? (await useSessionStore.getState().createSession(
                desktopCopy(language).entry, { workingDirectory: useComposerStore.getState().workingDirectory },
              ))?.id;
              if (session) useDesktopDemoStore.setState({ session });
            }}>{desktopCopy(language).entry}</Button>}

          {desktopAvailable && replayable && <Button type="button" size="sm" variant="ghost" fullWidth
            className="justify-start" data-testid="input-add-desktop-run"
            leftIcon={<MonitorUp className="size-3.5" />}
            onClick={() => {
              closeMenu();
              if (currentSessionId) setExcelRun(currentSessionId);
            }}>{desktopCopy(language).runEntry}</Button>}

          {isNativeDesktopAvailable() && (
            <button /* ds-allow:button: 添加菜单整行热区（图标+标签+提示），与上方上传项同形，Button primitive 不适配 */
              type="button"
              data-testid="input-add-meeting"
              disabled={meetingRecording}
              onClick={() => { void startMeeting(); closeMenu(); }}
              onMouseEnter={submenuOverlay ? clearSubmenuTimers : closeSubmenuNow}
              className="w-full flex items-center gap-2 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-700 transition-colors text-left disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Mic className="w-3.5 h-3.5 shrink-0 text-zinc-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{t.inputAddMenu.meetingLabel}</span>
                <span className="block truncate text-[10px] text-zinc-500">
                  {meetingRecording ? t.inputAddMenu.meetingRecordingHint : t.inputAddMenu.meetingHint}
                </span>
              </span>
            </button>
          )}

          <div className="border-t border-zinc-700/60 mt-1 pt-1">
            {([
              ['experts', Bot, t.inputAddMenu.expertsLabel],
              ['teams', UsersRound, t.inputAddMenu.teamsLabel],
              ['skills', Sparkles, t.inputAddMenu.skillsLabel],
              ['connectors', Plug, t.inputAddMenu.connectorsLabel],
            ] as const).map(([kind, Icon, label]) => (
              <div
                key={kind}
                ref={(el) => { submenuRowRefs.current[kind] = el; }}
                data-submenu-row={kind}
                className={submenuOverlay ? undefined : 'relative'}
                onMouseEnter={() => hoverRow(kind)}
                onMouseLeave={scheduleSubmenuClose}
              >
                <button /* ds-allow:button: "+"菜单的二级入口是图标、文案和 chevron 对齐的完整菜单行，Button primitive 不适配 */
                  type="button"
                  onClick={(event) => (event.detail === 0 && submenu === kind ? closeSubmenuNow() : openSubmenu(kind))}
                  aria-expanded={submenu === kind}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-zinc-200 hover:bg-zinc-700"
                >
                  <Icon className="h-3.5 w-3.5 text-zinc-400" />
                  <span>{label}</span>
                  <ChevronRight className="ml-auto h-3.5 w-3.5 text-zinc-500" />
                </button>
                {submenu === kind && (
                  <div
                    ref={submenuPanelRef}
                    onMouseEnter={submenuOverlay ? clearSubmenuTimers : undefined}
                    // 窄屏行和分类组均为 static，bottom-full 相对整个主菜单。
                    className={submenuOverlay ? 'absolute bottom-full left-0 z-40' : 'absolute bottom-0 left-full ml-1 z-40'}
                  >
                    <InputAddSubmenu
                      maxHeight={submenuOverlay ? dockHeight : undefined}
                      panelWidth={submenuOverlay ? 'min(300px, calc(100vw - 32px))' : '300px'}
                      scope={kind}
                      items={kind === 'experts'
                        ? expertItems
                          : kind === 'teams'
                            ? teamItems
                            : capabilityItems(kind === 'skills' ? skills : connectorEntries)}
                      onDismiss={() => dismissSubmenu(kind)}
                      onSelect={(item) => {
                        if (kind === 'experts') {
                          selectComposerExpert(item.id, setActiveAgentId);
                          focusComposer();
                        } else if (kind === 'teams') {
                          // 选中只是预选：成员条先把名单铺出来，真启动等发第一句话
                          setSelectedTeamRecipeId(item.id === selectedTeamRecipeId ? null : item.id);
                          focusComposer();
                        } else {
                          const capability = (kind === 'skills' ? skills : connectorEntries).find((entry) => entry.id === item.id);
                          if (capability) onSelectCapability(capability);
                        }
                        closeMenu();
                      }}
                      footerActions={[...(kind === 'teams' ? [{
                        label: divisionCopy[language].title,
                        onClick: () => {
                          useComposerStore.getState().previewDivision(draft);
                          closeMenu();
                        },
                      }] : []), {
                        label: kind === 'experts' ? t.inputAddMenu.manageExperts : kind === 'teams' ? t.inputAddMenu.manageTeams : kind === 'skills' ? t.inputAddMenu.manageSkills : t.inputAddMenu.manageConnectors,
                        onClick: () => {
                          // 团队和专家同属能力中心的「专家」tab
                          openCapabilityHub(kind === 'teams' ? 'experts' : kind);
                          closeMenu();
                        },
                      }]}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {excelRun && <DesktopRunDialog conversationId={excelRun} onClose={() => setExcelRun(undefined)} />}
    </div>
  );
};
