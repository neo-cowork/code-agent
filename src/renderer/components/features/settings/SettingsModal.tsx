// ============================================================================
// SettingsModal - Main Settings Modal Entry Point
// Layout + Tab Switching
//
// 未保存拦截契约（2026-07 设置页 P0）：
// - staged-dirty 的唯一来源是 ModelSettings 的 Provider 表单（契约见 ModelSettings
//   文件头注释），通过 onDirtyChange 上报到本组件的 modelFormDirty。
// - 拦截层在本组件（tab 条件渲染会 unmount 内容组件，子组件自己拦不住）：
//   侧栏 tab 点击 / 设置搜索跳转 / 关闭设置页（返回键 + X）统一走
//   guardWhileModelDirty，dirty 时弹 ConfirmDialog（丢弃修改 / 继续编辑）。
// - dirty 期间侧栏「通用模型」tab 显示「未保存」徽标；其他即存页不参与。
// - 已知边界：全局 Escape 快捷键（useKeyboardShortcuts）直接走 store 的 closeSettings()，
//   不经过本组件，暂不拦截（拦截需把 dirty 提升到全局 store，留给后续批次）。
// ============================================================================

import React, { useState, useEffect, useLayoutEffect, useCallback, useMemo, useRef } from 'react';
import {
  ChevronLeft,
  ChevronDown,
  ChevronRight,
  X,
  AudioLines,
  Image as ImageIcon,
  Palette,
  Fingerprint,
  Info,
  Database,
  Download,
  Brain,
  BrainCircuit,
  Eye,
  FoldVertical,
  Shield,
  MessageSquare,
  Webhook,
  FolderInput,
  FolderOpen,
  Camera,
  Keyboard,
  ShieldCheck,
  Stethoscope,
  Terminal,
  Mic,
  Phone,
  Search,
  Users,
  KeyRound,
  Network,
  List,
  CircleAlert,
  ChartNoAxesColumnIncreasing,
  MessagesSquare,
} from 'lucide-react';
import { useAppStore } from '../../../stores/appStore';
import { useAuthStore } from '../../../stores/authStore';
import { useExternalImportStore } from '../../../stores/externalImportStore';
import { useI18n } from '../../../hooks/useI18n';
import { IconButton } from '../../primitives';
import { ErrorBoundary } from '../../ErrorBoundary';
import { SettingsLoadFallback } from './SettingsLoadFallback';
import { ConfirmDialog } from '../../composites/ConfirmDialog';
import { UpdateNotification } from '../../UpdateNotification';
import { IPC_DOMAINS } from '@shared/ipc';
import type { UpdateInfo } from '@shared/contract';
import { usePageReturnPosition } from '../../../hooks/usePageReturn';
import { createLogger } from '../../../utils/logger';
import { isDesktopShellMode, isTauriMode } from '../../../utils/platform';
import { SettingsSearch } from './SettingsSearch';
import { FullScreenPage } from '../shared/FullScreenPage';
import {
  DEFAULT_SETTINGS_TAB,
  SETTINGS_TAB_GROUP_BY_TAB,
  SETTINGS_TAB_GROUP_ORDER,
  COLLAPSED_SETTINGS_TAB_GROUPS,
  resolveSettingsDeepLink,
  canAccessSettingsTab,
  isSettingsTabCapabilityAvailable,
  isAdminSettingsTab,
  type SettingsAccessSubject,
  type SettingsTab,
  type SettingsTabGroupId,
} from '../../../utils/settingsTabs';
import { tauriCheckForUpdate } from '../../../utils/tauriUpdater';
import { SettingsSectionSlotHost } from '../../../slots/productSlotHosts';

const logger = createLogger('SettingsModal');

// 宽版内容区（max-w-6xl）tab：内容本身有宽表格 / 多栏布局，窄版会恒横向滚动
export const WIDE_SETTINGS_TABS = new Set<SettingsTab>([
  'cache',
  'general',
  'keybindings',
  'model',
  'visualModels',
  'channels',
  'hooks',
  'memory',
  'openchronicle',
  'workspace',
  'adminUsers',
  'adminEntitlements',
  'adminSessions',
  'adminQuality',
  'adminErrors',
  'adminFeedback',
]);

// Tab Components: the settings shell loads only the active tab. Keep the shell
// itself eager so opening settings does not add another lazy boundary.
const AdminSettings = React.lazy(() => import('./admin/AdminSettings').then(({ AdminSettings: component }) => ({
  default: component,
})));
const GeneralSettings = React.lazy(() => import('./tabs/GeneralSettings').then(({ GeneralSettings: component }) => ({
  default: component,
})));
const ConversationSettings = React.lazy(() => import('./tabs/ConversationSettings').then(({ ConversationSettings: component }) => ({
  default: component,
})));
const VoiceInputSettings = React.lazy(() => import('./tabs/VoiceInputSettings'));
const VoiceLiveSettings = React.lazy(() => import('./tabs/VoiceLiveSettings'));
const VoiceModelSettings = React.lazy(() => import('./tabs/VoiceModelSettingsContainer'));
const KeybindingsSettings = React.lazy(() => import('./tabs/KeybindingsSettings').then(({ KeybindingsSettings: component }) => ({
  default: component,
})));
const WorkspaceSettings = React.lazy(() => import('./tabs/WorkspaceSettings').then(({ WorkspaceSettings: component }) => ({
  default: component,
})));
const AppshotsSettings = React.lazy(() => import('./tabs/AppshotsSettings'));
const ModelSettings = React.lazy(() => import('./tabs/ModelSettings').then(({ ModelSettings: component }) => ({
  default: component,
})));
const VisualModelsSettings = React.lazy(() => import('./tabs/VisualModelsSettings'));
const SearchSettings = React.lazy(() => import('./tabs/SearchSettings').then(({ SearchSettings: component }) => ({
  default: component,
})));
const AgentEngineSettings = React.lazy(() => import('./tabs/AgentEngineSettings').then(({ AgentEngineSettings: component }) => ({
  default: component,
})));
const AppearanceSettings = React.lazy(() => import('./tabs/AppearanceSettings').then(({ AppearanceSettings: component }) => ({
  default: component,
})));
const SoulSettings = React.lazy(() => import('./tabs/SoulSettings').then(({ SoulSettings: component }) => ({
  default: component,
})));
const DataSettings = React.lazy(() => import('./tabs/DataSettings').then(({ DataSettings: component }) => ({
  default: component,
})));
const UpdateSettings = React.lazy(() => import('./tabs/UpdateSettings').then(({ UpdateSettings: component }) => ({
  default: component,
})));
const MemoryTab = React.lazy(() => import('./tabs/MemoryTab').then(({ MemoryTab: component }) => ({
  default: component,
})));
const ExternalImportSettings = React.lazy(() => import('./tabs/ExternalImportSettings').then(({ ExternalImportSettings: component }) => ({
  default: component,
})));
const ChannelsSettings = React.lazy(() => import('./tabs/ChannelsSettings').then(({ ChannelsSettings: component }) => ({
  default: component,
})));
const HooksSettings = React.lazy(() => import('./tabs/HooksSettings').then(({ HooksSettings: component }) => ({
  default: component,
})));
const AboutSettings = React.lazy(() => import('./tabs/AboutSettings').then(({ AboutSettings: component }) => ({
  default: component,
})));
const ScreenMemorySettings = React.lazy(() => import('./tabs/ScreenMemorySettings').then(({ ScreenMemorySettings: component }) => ({
  default: component,
})));
const PrivacySettings = React.lazy(() => import('./tabs/PrivacySettings'));
const DoctorSettings = React.lazy(() => import('./tabs/DoctorSettings').then(({ DoctorSettings: component }) => ({
  default: component,
})));

// 沿用仓库既有的固定尺寸 pulse/shimmer 占位范式；固定最小高度避免切 tab 时内容区塌陷。
function SettingsTabSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-testid="settings-tab-skeleton"
      className="min-h-[540px] space-y-5"
    >
      <div className="h-7 w-1/3 animate-pulse rounded-lg bg-zinc-800/40" />
      <div className="h-24 animate-pulse rounded-lg border border-zinc-800 bg-zinc-950/60" />
      <div className="h-36 animate-pulse rounded-lg border border-zinc-800 bg-zinc-950/60" />
      <div className="h-20 w-4/5 animate-pulse rounded-lg border border-zinc-800 bg-zinc-950/60" />
    </div>
  );
}
// 用户管理 / 邀请码 / 控制平面 / 能力治理四个旧 tab 已随管理面重构下线（2026-07 方案 9C）；
// 组件文件保留在 ./tabs 下待清死代码，但设置页不再 import、不提供任何入口。
import ipcService from '../../../services/ipcService';
import { useBundledCapabilityStore } from '../../../stores/bundledCapabilityStore';
import type { BundledHostCapabilityId } from '@shared/contract/bundledHostCapability';

interface SettingsTabConfig {
  id: SettingsTab;
  label: string;
  icon: React.ReactNode;
  badge?: boolean;
  requiresAnyCapability?: readonly BundledHostCapabilityId[];
}

interface SettingsTabGroupConfig {
  id: SettingsTabGroupId;
  label: string;
  tabs: SettingsTabConfig[];
}

interface BuildSettingsTabsOptions {
  t: ReturnType<typeof useI18n>['t'];
  showScreenMemoryTab: boolean;
  showUpdateTab: boolean;
  hasOptionalUpdate: boolean;
  /** 检测到其他 AI 应用来源才出现「从其他 AI 应用导入」入口（N-EXTHISTORY-IMPORT-K1A）；缺省不出现 */
  showExternalImportTab?: boolean;
  access?: SettingsAccessSubject | null;
  installedCapabilities?: ReadonlySet<BundledHostCapabilityId>;
}

export function buildSettingsTabGroups({
  t,
  showScreenMemoryTab,
  showUpdateTab,
  hasOptionalUpdate,
  showExternalImportTab = false,
  access,
  installedCapabilities,
}: BuildSettingsTabsOptions): SettingsTabGroupConfig[] {
  // Order within each group follows the order below.
  const tabs: SettingsTabConfig[] = [
    { id: 'adminUsers', label: t.settings.tabs.adminUsers, icon: <Users className="w-4 h-4" /> },
    { id: 'adminEntitlements', label: t.settings.tabs.adminEntitlements, icon: <KeyRound className="w-4 h-4" /> },
    { id: 'adminRelays', label: t.settings.tabs.adminRelays, icon: <Network className="w-4 h-4" /> },
    { id: 'adminSessions', label: t.settings.tabs.adminSessions, icon: <List className="w-4 h-4" /> },
    { id: 'adminQuality', label: t.settings.tabs.adminQuality, icon: <ChartNoAxesColumnIncreasing className="w-4 h-4" /> },
    { id: 'adminErrors', label: t.settings.tabs.adminErrors, icon: <CircleAlert className="w-4 h-4" /> },
    { id: 'adminFeedback', label: t.settings.tabs.adminFeedback, icon: <MessagesSquare className="w-4 h-4" /> },
    // 模型与能力
    { id: 'model', label: t.settings.tabs.model, icon: <Brain className="w-4 h-4" /> },
    { id: 'visualModels', label: t.settings.tabs.visualModels, icon: <ImageIcon className="w-4 h-4" /> },
    // T1（2026-07-28 拍板）：通话模型/音色/转写模型从 voiceLive/voiceInput 收拢到这里，
    // 两个旧 tab 只留使用偏好（一个能力只有一个家、消费路径只选不配）。
    {
      id: 'voiceModel',
      label: t.settings.tabs.voiceModel,
      icon: <AudioLines className="w-4 h-4" />,
      requiresAnyCapability: ['builtin.voice-live', 'builtin.voice-input'],
    },
    { id: 'search', label: t.settings.tabs.search, icon: <Search className="w-4 h-4" /> },
    { id: 'soul', label: t.settings.tabs.soul, icon: <Fingerprint className="w-4 h-4" /> },
    // 基础偏好
    { id: 'appearance', label: t.settings.tabs.appearance, icon: <Palette className="w-4 h-4" /> },
    { id: 'general', label: t.settings.tabs.general, icon: <Shield className="w-4 h-4" /> },
    { id: 'doctor', label: t.settings.tabs.doctor, icon: <Stethoscope className="w-4 h-4" /> },
    { id: 'conversation', label: t.settings.tabs.conversation, icon: <FoldVertical className="w-4 h-4" /> },
    { id: 'keybindings', label: t.settings.tabs.keybindings, icon: <Keyboard className="w-4 h-4" /> },
    {
      id: 'voiceLive',
      label: t.settings.tabs.voiceLive,
      icon: <Phone className="w-4 h-4" />,
      requiresAnyCapability: ['builtin.voice-live'],
    },
    {
      id: 'voiceInput',
      label: t.settings.tabs.voiceInput,
      icon: <Mic className="w-4 h-4" />,
      requiresAnyCapability: ['builtin.voice-input'],
    },
    // 工作与协作
    { id: 'workspace', label: t.settings.tabs.workspace, icon: <FolderOpen className="w-4 h-4" /> },
    { id: 'channels', label: t.settings.tabs.channels, icon: <MessageSquare className="w-4 h-4" /> },
    // 记忆与隐私
    { id: 'memory', label: t.settings.tabs.memory, icon: <BrainCircuit className="w-4 h-4" /> },
    ...(showScreenMemoryTab ? [{ id: 'openchronicle' as const, label: t.settings.tabs.openchronicle, icon: <Eye className="w-4 h-4" /> }] : []),
    ...(showExternalImportTab ? [{ id: 'external-import' as const, label: t.settings.tabs['external-import'], icon: <FolderInput className="w-4 h-4" /> }] : []),
    { id: 'privacy', label: t.settings.tabs.privacy, icon: <ShieldCheck className="w-4 h-4" /> },
    // 系统
    ...(showUpdateTab ? [{ id: 'update' as const, label: t.settings.tabs.update, icon: <Download className="w-4 h-4" />, badge: hasOptionalUpdate }] : []),
    { id: 'about', label: t.settings.tabs.about, icon: <Info className="w-4 h-4" /> },
    // 高级（默认折叠，普通用户可自行配置）
    { id: 'agentEngine', label: t.engineCompat.engineSection.title, icon: <Terminal className="w-4 h-4" /> },
    { id: 'hooks', label: t.settings.tabs.hooks, icon: <Webhook className="w-4 h-4" /> },
    { id: 'appshots', label: t.settings.tabs.appshots, icon: <Camera className="w-4 h-4" /> },
    { id: 'cache', label: t.settings.tabs.cache, icon: <Database className="w-4 h-4" /> },
  ];

  const groups = new Map<SettingsTabGroupId, SettingsTabConfig[]>();
  for (const groupId of SETTINGS_TAB_GROUP_ORDER) {
    groups.set(groupId, []);
  }
  for (const tab of tabs.filter((tab) => (
    canAccessSettingsTab(tab.id, access)
    && isSettingsTabCapabilityAvailable(tab.id, installedCapabilities)
  ))) {
    groups.get(SETTINGS_TAB_GROUP_BY_TAB[tab.id])?.push(tab);
  }

  return SETTINGS_TAB_GROUP_ORDER
    .map((groupId) => ({
      id: groupId,
      label: t.settings.tabGroups[groupId],
      tabs: groups.get(groupId) || [],
    }))
    .filter((group) => group.tabs.length > 0);
}

export function buildSettingsTabs(options: BuildSettingsTabsOptions): SettingsTabConfig[] {
  return buildSettingsTabGroups(options).flatMap((group) => group.tabs);
}

export async function resolveOptionalUpdateInfo(
  checkForUpdate: () => Promise<UpdateInfo>,
  onCheckFailed?: (error: unknown) => void,
): Promise<UpdateInfo | null> {
  try {
    const info = await checkForUpdate();
    if (info?.hasUpdate && !info?.forceUpdate) {
      return info;
    }
  } catch (error) {
    onCheckFailed?.(error);
  }
  return null;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const TABBABLE_SELECTOR =
  'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),iframe,audio[controls],video[controls],details > summary:first-of-type,[contenteditable]:not([contenteditable="false"]),[tabindex]';
const SKIP_INERT_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'TEMPLATE', 'NOSCRIPT']);
const OWNED_POPUP_SELECTOR =
  '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-radix-popper-content-wrapper],[data-floating-ui-portal]';
const FLOATING_CANDIDATE_SELECTOR = '[role="dialog"][aria-modal="true"],[role="alertdialog"],.fixed,[style*="z-index"]';

type InertElement = HTMLElement & { inert?: boolean };
type TouchedInert = { el: InertElement; prevAriaHidden: string | null };

function getOverlayZIndex(el: HTMLElement): number {
  const parsed = Number.parseInt(window.getComputedStyle(el).zIndex || el.style.zIndex, 10);
  return Number.isNaN(parsed) ? 50 : parsed;
}

function isFixedOverlayAtOrAbove(el: HTMLElement, panelZIndex: number): boolean {
  const style = window.getComputedStyle(el);
  if (style.position !== 'fixed' && !el.classList.contains('fixed')) return false;
  const parsed = Number.parseInt(style.zIndex || el.style.zIndex, 10);
  return Number.isNaN(parsed) ? /\bz-(50|\[)/.test(el.className) : parsed >= panelZIndex;
}

function isElementDisabled(el: HTMLElement): boolean {
  if (el.hasAttribute('disabled') || ('disabled' in el && Boolean((el as HTMLButtonElement).disabled))) return true;
  try { return el.matches(':disabled'); } catch { return false; }
}

function isInertOrHidden(el: HTMLElement, stopAt?: HTMLElement): boolean {
  const closedDetails = el.closest('details:not([open])');
  if (closedDetails && !el.closest('summary')) return true;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    if (node.hidden || node.hasAttribute('hidden') || node.hasAttribute('inert') || Boolean((node as InertElement).inert)) return true;
    const style = window.getComputedStyle(node);
    if (style.display === 'none') return true;
    if (node === el && (style.visibility === 'hidden' || style.visibility === 'collapse')) return true;
    if (node === stopAt || node === document.body) break;
  }
  return false;
}

function isTabbableElement(el: HTMLElement, container: HTMLElement, hasLayout: boolean): boolean {
  if (el.tabIndex < 0 || isElementDisabled(el) || isInertOrHidden(el, container)) return false;
  if (hasLayout && el.getClientRects().length === 0) return false;
  if (el instanceof HTMLInputElement && el.type === 'radio' && el.name) {
    const checked = Array.from((el.form ?? container).querySelectorAll<HTMLInputElement>('input[type="radio"]'))
      .find((radio) => radio.name === el.name && radio.checked && !isElementDisabled(radio));
    if (checked && checked !== el) return false;
  }
  return true;
}

function getLiveTabbableElements(container: HTMLElement): HTMLElement[] {
  const hasLayout = container.getClientRects().length > 0;
  const tabbables = Array.from(container.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR))
    .filter((el) => isTabbableElement(el, container, hasLayout));
  const positive: Array<{ el: HTMLElement; order: number; index: number }> = [];
  const natural: HTMLElement[] = [];
  tabbables.forEach((el, index) => (el.tabIndex > 0 ? positive.push({ el, order: el.tabIndex, index }) : natural.push(el)));
  if (positive.length === 0) return natural;
  positive.sort((a, b) => a.order - b.order || a.index - b.index);
  return [...positive.map((item) => item.el), ...natural];
}

function hasNestedDialogOpen(panelEl: HTMLElement): boolean {
  if (panelEl.querySelector('[role="dialog"],[role="alertdialog"]')) return true;
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"],[role="alertdialog"]'))
    .some((dlg) => dlg !== panelEl && !dlg.contains(panelEl) && !isInertOrHidden(dlg));
}

function isInsideExternalOverlay(target: HTMLElement, panelEl: HTMLElement, panelZIndex: number): boolean {
  if (panelEl.contains(target)) return false;
  for (let node: HTMLElement | null = target; node && node !== document.body; node = node.parentElement) {
    if (node.contains(panelEl)) break;
    if ((node.matches(OWNED_POPUP_SELECTOR) || isFixedOverlayAtOrAbove(node, panelZIndex)) && !isInertOrHidden(node)) return true;
  }
  return false;
}

function markCoveredSubtreeInert(node: HTMLElement, panelZIndex: number, touched: TouchedInert[]): void {
  if (SKIP_INERT_TAGS.has(node.tagName) || node.matches(OWNED_POPUP_SELECTOR) || isFixedOverlayAtOrAbove(node, panelZIndex)) return;
  const inertEl = node as InertElement;
  if (inertEl.hasAttribute('inert') || Boolean(inertEl.inert)) return;
  const hasNestedOverlay = Array.from(node.querySelectorAll<HTMLElement>(FLOATING_CANDIDATE_SELECTOR))
    .some((el) => el.matches(OWNED_POPUP_SELECTOR) || isFixedOverlayAtOrAbove(el, panelZIndex));
  if (hasNestedOverlay) {
    for (const child of Array.from(node.children)) if (child instanceof HTMLElement) markCoveredSubtreeInert(child, panelZIndex, touched);
    return;
  }
  touched.push({ el: inertEl, prevAriaHidden: inertEl.getAttribute('aria-hidden') });
  inertEl.inert = true;
  inertEl.setAttribute('inert', '');
  inertEl.setAttribute('aria-hidden', 'true');
}

function applyReversibleSiblingInert(panelEl: HTMLElement, panelZIndex: number): () => void {
  const touched: TouchedInert[] = [];
  for (let current: HTMLElement | null = panelEl; current && current !== document.body; current = current.parentElement) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) break;
    for (const child of Array.from(parent.children)) {
      if (child !== current && child instanceof HTMLElement) markCoveredSubtreeInert(child, panelZIndex, touched);
    }
  }
  return () => {
    for (const { el, prevAriaHidden } of touched) {
      el.inert = false;
      el.removeAttribute('inert');
      if (prevAriaHidden === null) el.removeAttribute('aria-hidden');
      else el.setAttribute('aria-hidden', prevAriaHidden);
    }
  };
}

function isUsableRestoreTarget(el: HTMLElement | null, panelEl: HTMLElement): el is HTMLElement {
  const hasLayout = document.body.getClientRects().length > 0;
  return Boolean(
    el && el.isConnected && !panelEl.contains(el) && el.tabIndex >= 0
    && !isElementDisabled(el) && !isInertOrHidden(el) && (!hasLayout || el.getClientRects().length > 0),
  );
}

function findRestoreFocusTarget(invokingControl: HTMLElement | null, panelEl: HTMLElement): HTMLElement | null {
  if (isUsableRestoreTarget(invokingControl, panelEl)) return invokingControl;
  for (const selector of ['button[aria-haspopup="menu"]', '[data-testid="sidebar-signed-out-footer"] button', '[data-chat-input]']) {
    const candidate = document.querySelector<HTMLElement>(selector);
    if (isUsableRestoreTarget(candidate, panelEl)) return candidate;
  }
  return getLiveTabbableElements(document.body).find((el) => !panelEl.contains(el)) ?? null;
}

// ============================================================================
// Component
// ============================================================================

export const SettingsModal: React.FC = () => {
  const {
    closeSettings,
    openSettingsTab,
    modelConfig,
    setModelConfig,
    settingsInitialTab,
    clearSettingsInitialTab,
    optionalUpdateInfo,
    setOptionalUpdateInfo,
  } = useAppStore();
  const currentUser = useAuthStore((state) => state.user);
  const sessionTrustState = useAuthStore((state) => state.sessionTrustState);
  const accessSubject = useMemo(() => ({
    isAdmin: currentUser?.isAdmin,
    sessionTrustState,
  }), [currentUser, sessionTrustState]);
  const { t } = useI18n();
  const installedCapabilityState = useBundledCapabilityStore((state) => state.installed);
  const installedCapabilities = useMemo<ReadonlySet<BundledHostCapabilityId>>(
    () => new Set(
      (Object.keys(installedCapabilityState) as BundledHostCapabilityId[])
        .filter((id) => installedCapabilityState[id]),
    ),
    [installedCapabilityState],
  );
  const [requestedTab, setActiveTab] = useState<SettingsTab>(settingsInitialTab ?? DEFAULT_SETTINGS_TAB);
  const activeTab = isAdminSettingsTab(requestedTab) && !canAccessSettingsTab(requestedTab, accessSubject)
    ? DEFAULT_SETTINGS_TAB
    : requestedTab;
  const [adminUser, setAdminUser] = useState<{ adminId: string; userId: string } | null>(null);
  const layoutBodyRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const previousEffectiveTabRef = useRef<SettingsTab>(activeTab);
  usePageReturnPosition({ page: 'settings', tab: activeTab });
  // 「高级」等默认折叠组的展开状态（无权限语义，纯侧栏收纳）
  const [expandedCollapsedGroups, setExpandedCollapsedGroups] = useState<Set<SettingsTabGroupId>>(
    () => new Set()
  );

  // ModelSettings Provider 表单的 staged-dirty 上报（契约见文件头注释）
  const [modelFormDirty, setModelFormDirty] = useState(false);
  // dirty 时被拦下的导航动作（切 tab / 关闭），确认「丢弃修改」后执行
  const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);

  // active tab 落在折叠组内（如搜索直达 MCP）时自动展开该组
  useEffect(() => {
    const group = SETTINGS_TAB_GROUP_BY_TAB[activeTab];
    if (!COLLAPSED_SETTINGS_TAB_GROUPS.has(group)) return;
    setExpandedCollapsedGroups((prev) => {
      if (prev.has(group)) return prev;
      const next = new Set(prev);
      next.add(group);
      return next;
    });
  }, [activeTab]);

  const toggleCollapsedGroup = useCallback((groupId: SettingsTabGroupId) => {
    setExpandedCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  }, []);

  // dirty 拦截统一入口：ModelSettings dirty 时先弹确认，否则直接执行。
  // 注意要包一层惰性函数，setPendingNavigation(() => action) 才能存函数而非调用结果。
  const guardWhileModelDirty = useCallback((action: () => void) => {
    if (modelFormDirty) {
      setPendingNavigation(() => action);
      return;
    }
    action();
  }, [modelFormDirty]);

  const handleDiscardChanges = useCallback(() => {
    const pending = pendingNavigation;
    setPendingNavigation(null);
    // ModelSettings 随 tab 切换 unmount，其 cleanup 会把 dirty 复位
    pending?.();
  }, [pendingNavigation]);

  // 折叠组头点击（FB-572）：组头本身也是导航入口（Docusaurus link-less category 语义）——
  // 折叠时点它 = 展开 + 落到组内第一个可见 tab（首项取自 buildSettingsTabGroups 的实际
  // 可见列表，plugins 这类 admin-only 项天然排除）；已展开时点它 = 只收起，activeTab 不动。
  // 切 tab 的那半步统一走 guardWhileModelDirty，别丢「通用模型」表单的未保存修改。
  const handleCollapsedGroupHeaderClick = useCallback((group: SettingsTabGroupConfig) => {
    if (expandedCollapsedGroups.has(group.id)) {
      toggleCollapsedGroup(group.id);
      return;
    }
    const firstTabId = group.tabs[0]?.id;
    guardWhileModelDirty(() => {
      toggleCollapsedGroup(group.id);
      if (firstTabId !== undefined) setActiveTab(firstTabId);
    });
  }, [expandedCollapsedGroups, guardWhileModelDirty, toggleCollapsedGroup]);

  // 搜到的条目落点未必还在设置页（自动化 / 能力中心那几项已搬走），交给同一个判定函数分流
  const handleSearchNavigate = useCallback((tab: SettingsTab) => {
    if (isAdminSettingsTab(tab) && !canAccessSettingsTab(tab, accessSubject)) return;
    guardWhileModelDirty(() => {
      if (resolveSettingsDeepLink(tab, installedCapabilities).kind !== 'settings') {
        openSettingsTab(tab);
        return;
      }
      setActiveTab(tab);
    });
  }, [accessSubject, guardWhileModelDirty, installedCapabilities, openSettingsTab]);

  const handleClose = useCallback(() => {
    // closeSettings：带返回落点（自动化门「去设置」）时回自动化页，否则等同关掉设置回聊天。
    guardWhileModelDirty(() => closeSettings());
  }, [guardWhileModelDirty, closeSettings]);

  const [showUpdateModal, setShowUpdateModal] = useState(false);

  // Check for updates on mount (for badge display)
  useEffect(() => {
    if (!isDesktopShellMode()) return;
    let cancelled = false;

    const checkUpdate = async () => {
      const info = await resolveOptionalUpdateInfo(
        () => (
          isTauriMode()
            ? tauriCheckForUpdate()
            : ipcService.invokeDomain<UpdateInfo>(IPC_DOMAINS.UPDATE, 'check')
        ),
        (error) => {
          logger.debug('Optional update badge check skipped', {
            errorMessage: getErrorMessage(error),
          });
        },
      );
      if (!cancelled && info) {
        setOptionalUpdateInfo(info);
      }
    };
    void checkUpdate();
    return () => {
      cancelled = true;
    };
  }, []);

  const showUpdateTab = isDesktopShellMode();
  // 「从其他 AI 应用导入」入口：检测到来源才进导航；打开设置即触发一次幂等检测
  const externalImportStatus = useExternalImportStore((state) => state.status);
  const ensureExternalImportChecked = useExternalImportStore((state) => state.ensureChecked);
  useEffect(() => {
    void ensureExternalImportChecked();
  }, [ensureExternalImportChecked]);
  const tabGroups = useMemo(
    () => buildSettingsTabGroups({
      t,
      showScreenMemoryTab: isDesktopShellMode(),
      showUpdateTab,
      hasOptionalUpdate: !!optionalUpdateInfo?.hasUpdate,
      showExternalImportTab: externalImportStatus === 'available',
      access: accessSubject,
      installedCapabilities,
    }),
    [t, showUpdateTab, optionalUpdateInfo?.hasUpdate, externalImportStatus, accessSubject, installedCapabilities]
  );
  const tabs = useMemo(
    () => tabGroups.flatMap((group) => group.tabs),
    [tabGroups]
  );
  // 搜索可见性与侧栏同一条规则：直接用这份 tab 列表的 id，不另抄平台判定
  const visibleTabIds = useMemo(
    () => new Set<SettingsTab>(tabs.map((tab) => tab.id)),
    [tabs]
  );
  const activeTabConfig = useMemo(
    () => tabs.find((tab) => tab.id === activeTab),
    [activeTab, tabs]
  );
  const activeGroupConfig = useMemo(
    () => tabGroups.find((group) => group.tabs.some((tab) => tab.id === activeTab)),
    [activeTab, tabGroups]
  );
  const contentWidthClass = WIDE_SETTINGS_TABS.has(activeTab) ? 'max-w-6xl' : 'max-w-4xl';

  useEffect(() => {
    if (!settingsInitialTab) return;
    setActiveTab(
      isAdminSettingsTab(settingsInitialTab) && !canAccessSettingsTab(settingsInitialTab, accessSubject)
        ? DEFAULT_SETTINGS_TAB
        : settingsInitialTab,
    );
    clearSettingsInitialTab();
  }, [accessSubject, settingsInitialTab, clearSettingsInitialTab]);

  useEffect(() => {
    if (activeTab !== requestedTab) {
      setActiveTab(activeTab);
      setAdminUser(null);
    }
  }, [activeTab, requestedTab]);

  useEffect(() => {
    if (tabs.some((tab) => tab.id === activeTab)) return;
    // 深链 external-import 可能先于检测落位：检测未定论时先不回退默认 tab
    if (activeTab === 'external-import' && externalImportStatus === 'checking') return;
    setActiveTab(DEFAULT_SETTINGS_TAB);
  }, [activeTab, tabs, externalImportStatus]);

  useLayoutEffect(() => {
    const panelEl = layoutBodyRef.current?.closest<HTMLElement>('[data-testid="settings-panel"]')
      ?? layoutBodyRef.current?.parentElement ?? null;
    if (!panelEl) return;

    const panelZIndex = getOverlayZIndex(panelEl);
    const invokingControl = document.activeElement instanceof HTMLElement
      && document.activeElement !== document.body && !panelEl.contains(document.activeElement)
      ? document.activeElement : null;
    const restoreSiblings = applyReversibleSiblingInert(panelEl, panelZIndex);
    let lastFocusedInside: HTMLElement | null = null;

    if (!hasNestedDialogOpen(panelEl) && !(
      document.activeElement instanceof HTMLElement
      && ((panelEl.contains(document.activeElement) && document.activeElement !== panelEl)
        || isInsideExternalOverlay(document.activeElement, panelEl, panelZIndex))
    )) {
      const initialTarget = getLiveTabbableElements(panelEl)[0] ?? panelEl;
      initialTarget.focus({ preventScroll: true });
      if (initialTarget !== panelEl) lastFocusedInside = initialTarget;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (hasNestedDialogOpen(panelEl)) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (active && isInsideExternalOverlay(active, panelEl, panelZIndex)) return;
      const tabbables = getLiveTabbableElements(panelEl);
      if (tabbables.length === 0) {
        event.preventDefault();
        panelEl.focus({ preventScroll: true });
        return;
      }
      const first = tabbables[0];
      const last = tabbables[tabbables.length - 1];
      if (!active || !panelEl.contains(active) || active === panelEl) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      const idx = tabbables.indexOf(active);
      if (idx !== -1) {
        if (event.shiftKey && idx === 0) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && idx === tabbables.length - 1) { event.preventDefault(); first.focus(); }
        return;
      }
      if (event.shiftKey && (first.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_PRECEDING) !== 0) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && (last.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) {
        event.preventDefault(); first.focus();
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target) return;
      if (panelEl.contains(target)) {
        const nearestDialog = target.closest('[role="dialog"],[role="alertdialog"]');
        if (!nearestDialog || nearestDialog === panelEl) lastFocusedInside = target;
        return;
      }
      if (hasNestedDialogOpen(panelEl) || isInsideExternalOverlay(target, panelEl, panelZIndex)) return;
      const fallback = lastFocusedInside && lastFocusedInside.isConnected && panelEl.contains(lastFocusedInside)
        && !isElementDisabled(lastFocusedInside) && !isInertOrHidden(lastFocusedInside, panelEl)
        ? lastFocusedInside : (getLiveTabbableElements(panelEl)[0] ?? panelEl);
      fallback.focus({ preventScroll: true });
    };

    const observer = typeof MutationObserver === 'function' ? new MutationObserver(() => {
      if (hasNestedDialogOpen(panelEl)) return;
      const active = document.activeElement;
      if ((active === document.body || active === null) && lastFocusedInside
        && (!lastFocusedInside.isConnected || isElementDisabled(lastFocusedInside) || isInertOrHidden(lastFocusedInside, panelEl))) {
        panelEl.focus({ preventScroll: true });
      }
    }) : null;

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('focusin', handleFocusIn);
    observer?.observe(panelEl, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'inert'] });

    return () => {
      observer?.disconnect();
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('focusin', handleFocusIn);
      const shouldRestore = !document.activeElement || document.activeElement === document.body || panelEl.contains(document.activeElement);
      restoreSiblings();
      if (shouldRestore) {
        const immediate = findRestoreFocusTarget(invokingControl, panelEl);
        immediate?.focus({ preventScroll: true });
        if (invokingControl && immediate !== invokingControl && invokingControl.isConnected && !panelEl.contains(invokingControl)) {
          requestAnimationFrame(() => {
            if (document.querySelector('[data-testid="settings-panel"]')) return;
            const current = document.activeElement;
            if (current && current !== document.body && current !== immediate) return;
            if (isUsableRestoreTarget(invokingControl, panelEl)) invokingControl.focus({ preventScroll: true });
          });
        }
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (previousEffectiveTabRef.current === activeTab) return;
    previousEffectiveTabRef.current = activeTab;
    const main = mainRef.current;
    if (!main) return;
    if (typeof main.scrollTo === 'function') main.scrollTo({ top: 0, left: 0 });
    main.scrollTop = 0;
  }, [activeTab]);

  return (
    <FullScreenPage
      role="dialog"
      aria-modal="true"
      aria-label={t.settings.title}
      tabIndex={-1}
      testId="settings-panel"
      variant="overlay"
      className="overflow-hidden animate-fadeIn focus:outline-hidden"
    >
      <div ref={layoutBodyRef} className="flex min-h-0 flex-1">
        <aside className="flex w-[280px] shrink-0 flex-col border-r border-zinc-800 bg-zinc-900/95">
          {/* 整窗覆盖后侧栏/顶栏都被盖住，本行顶起拖拽区（控件逐个 no-drag，
              同 TitleBar 套路），不然设置打开期间窗口拖不动 */}
          <div
            data-tauri-drag-region
            className="px-4 pb-3 pt-5"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          >
            <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
              <button
                type="button"
                onClick={handleClose}
                className="mb-5 inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-300 focus:outline-hidden"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>{t.settings.backToApp}</span>
              </button>
              <SettingsSearch
                onNavigate={handleSearchNavigate}
                access={accessSubject}
                installedCapabilities={installedCapabilities}
                externalImportAvailable={externalImportStatus === 'available'}
                visibleTabs={visibleTabIds}
              />
            </div>
          </div>

          <nav className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-5">
            {tabGroups.map((group) => {
              const isCollapsible = COLLAPSED_SETTINGS_TAB_GROUPS.has(group.id);
              const isCollapsed = isCollapsible && !expandedCollapsedGroups.has(group.id);
              // 折叠但 activeTab 在组内（如在组内 tab 上收起了组）：组头要顶替子项标出「你在这里」
              const highlightCollapsedHeader = isCollapsed && group.tabs.some((tab) => tab.id === activeTab);
              return (
                <div key={group.id} className="space-y-1">
                  {isCollapsible ? (
                    <button /* ds-allow:button: 设置分组折叠头，11px 微字号纯文本行头样式，primitive 无对应变体（同款豁免见 SidebarProjectDrawer） */
                      type="button"
                      onClick={() => handleCollapsedGroupHeaderClick(group)}
                      aria-expanded={!isCollapsed}
                      aria-current={highlightCollapsedHeader ? 'true' : undefined}
                      className={`flex w-full items-center gap-1 rounded-lg px-3 pb-1 pt-2 text-left text-[11px] font-medium tracking-wide transition-colors ${
                        highlightCollapsedHeader
                          ? 'bg-zinc-800/60 text-zinc-200'
                          : 'text-zinc-500 hover:text-zinc-300'
                      }`}
                    >
                      {isCollapsed
                        ? <ChevronRight className="h-3 w-3 shrink-0" />
                        : <ChevronDown className="h-3 w-3 shrink-0" />}
                      <span>{group.label}</span>
                    </button>
                  ) : (
                    <div className="px-3 pb-1 pt-2 text-[11px] font-medium tracking-wide text-zinc-500">
                      {group.label}
                    </div>
                  )}
                  {!isCollapsed && group.tabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        if (tab.id === activeTab) return;
                        if (tab.id === 'adminEntitlements') setAdminUser(null);
                        guardWhileModelDirty(() => setActiveTab(tab.id));
                      }}
                      className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                        activeTab === tab.id
                          ? 'bg-zinc-800 text-zinc-100'
                          : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
                      }`}
                    >
                      <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                        {tab.icon}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {tab.label}
                      </span>
                      {tab.id === 'model' && modelFormDirty && (
                        <span className="shrink-0 rounded border border-badge-warning/30 bg-amber-500/10 px-1 text-[10px] text-badge-warning">
                          {t.settings.unsavedChanges.badge}
                        </span>
                      )}
                      {tab.badge && (
                        <span className="h-2 w-2 shrink-0 rounded-full bg-indigo-500 animate-pulse" />
                      )}
                    </button>
                  ))}
                </div>
              );
            })}
          </nav>
        </aside>

        <main ref={mainRef} className="min-w-0 flex-1 overflow-y-auto bg-zinc-950">
          <div data-testid="settings-content-column" className={`mr-auto min-h-full px-8 pb-16 pt-8 ${contentWidthClass}`}>
            {/* 页顶标题行即窗口拖拽区（二级页在位时右侧 TitleBar 不渲染）：
                ="deep" 让整行可拖、双击缩放；X 关闭钮是 button，Tauri 自动豁免 */}
            <div data-tauri-drag-region="deep" className="mb-6 flex items-start justify-between gap-6">
              <div>
                <h2 id="settings-page-title" className="text-2xl font-semibold text-zinc-100">
                  {activeTabConfig?.label || t.settings.title}
                </h2>
                {activeGroupConfig && (
                  <p className="mt-2 text-sm text-zinc-500">
                    {activeGroupConfig.label}
                  </p>
                )}
              </div>
              <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
                <IconButton
                  icon={<X className="h-5 w-5" />}
                  aria-label={t.common.close}
                  onClick={handleClose}
                  variant="ghost"
                  size="lg"
                />
              </div>
            </div>

            <ErrorBoundary
              key={activeTab}
              fallback={<SettingsLoadFallback />}
            >
              <React.Suspense fallback={<SettingsTabSkeleton />}>
                {isAdminSettingsTab(activeTab) && currentUser && (
                  <AdminSettings
                    key={currentUser.id}
                    tab={activeTab}
                    selectedUserId={adminUser?.adminId === currentUser.id ? adminUser?.userId : undefined}
                    onManageAccess={(userId) => {
                      setAdminUser({ adminId: currentUser.id, userId });
                      setActiveTab('adminEntitlements');
                    }}
                  />
                )}
                {activeTab === 'general' && <GeneralSettings />}
                {activeTab === 'doctor' && <DoctorSettings />}
                {activeTab === 'conversation' && <ConversationSettings />}
                {activeTab === 'search' && <SearchSettings />}
                {activeTab === 'voiceLive' && isSettingsTabCapabilityAvailable(activeTab, installedCapabilities) && <VoiceLiveSettings />}
                {activeTab === 'voiceInput' && isSettingsTabCapabilityAvailable(activeTab, installedCapabilities) && <VoiceInputSettings />}
                {activeTab === 'voiceModel' && isSettingsTabCapabilityAvailable(activeTab, installedCapabilities) && <VoiceModelSettings />}
                {activeTab === 'keybindings' && <KeybindingsSettings />}
                {activeTab === 'workspace' && <WorkspaceSettings />}
                {activeTab === 'appshots' && <AppshotsSettings />}
                {activeTab === 'model' && (
                  <ModelSettings config={modelConfig} onChange={setModelConfig} onDirtyChange={setModelFormDirty} />
                )}
                {activeTab === 'visualModels' && <VisualModelsSettings />}
                {activeTab === 'agentEngine' && <AgentEngineSettings />}
                {activeTab === 'appearance' && <AppearanceSettings />}
                {activeTab === 'soul' && <SoulSettings />}
                {activeTab === 'cache' && <DataSettings />}
                {activeTab === 'channels' && <ChannelsSettings />}
                {activeTab === 'hooks' && <HooksSettings />}
                {activeTab === 'memory' && <MemoryTab />}
                {activeTab === 'external-import' && <ExternalImportSettings />}
                {activeTab === 'openchronicle' && <ScreenMemorySettings />}
                {activeTab === 'privacy' && <PrivacySettings onNavigateSettings={handleSearchNavigate} />}
                {showUpdateTab && activeTab === 'update' && (
                  <UpdateSettings
                    updateInfo={optionalUpdateInfo}
                    onUpdateInfoChange={setOptionalUpdateInfo}
                    onShowUpdateModal={() => setShowUpdateModal(true)}
                  />
                )}
                {activeTab === 'about' && <AboutSettings />}
              </React.Suspense>
            </ErrorBoundary>
            <SettingsSectionSlotHost />
          </div>
        </main>
      </div>

      {/* 未保存修改拦截：丢弃 = 执行被拦下的导航，继续编辑 = 留在当前 tab */}
      <ConfirmDialog
        isOpen={pendingNavigation !== null}
        variant="warning"
        title={t.settings.unsavedChanges.title}
        message={t.settings.unsavedChanges.message}
        confirmText={t.settings.unsavedChanges.discard}
        cancelText={t.settings.unsavedChanges.stay}
        onConfirm={handleDiscardChanges}
        onCancel={() => setPendingNavigation(null)}
      />

      {/* Optional Update Modal */}
      {isDesktopShellMode() && !isTauriMode() && showUpdateModal && optionalUpdateInfo && (
        <UpdateNotification
          updateInfo={optionalUpdateInfo}
          onClose={() => setShowUpdateModal(false)}
        />
      )}
    </FullScreenPage>
  );
};
