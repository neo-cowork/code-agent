import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserSessionMode } from '@shared/contract/conversationEnvelope';
import type {
  ManagedBrowserAccountStateSummary,
  ManagedBrowserLeaseState,
  ManagedBrowserProfileMode,
  ManagedBrowserProxyConfig,
  ManagedBrowserProvider,
  ManagedBrowserProviderPreference,
  ManagedBrowserExternalBridgeState,
  ManagedBrowserSessionState,
  ManagedBrowserTabSnapshot,
} from '@shared/contract/desktop';
import { IPC_CHANNELS, IPC_DOMAINS, type ManagedBrowserSessionChangedEvent } from '@shared/ipc';
import { defaultLanguage, type Language } from '../i18n';
import {
  browserSessionCopy,
  formatBrowserWorkbenchBlockedState,
  type BrowserWorkbenchBlockedFact,
  type BrowserWorkbenchDesktopIssueCode,
} from '../i18n/browserWorkbenchCopy';
import { useAppStore } from '../stores/appStore';
import { useComposerStore } from '../stores/composerStore';
import { useSessionStore } from '../stores/sessionStore';
import { useManagedBrowserOwnerStore } from '../stores/managedBrowserOwnerStore';
import {
  selectActiveBrowserSurfaceSessionV1,
  useSurfaceExecutionStore,
} from '../stores/surfaceExecutionStore';
import ipcService from '../services/ipcService';
import { SURFACE_USER_BROWSER_AGENT_ID } from '@shared/contract/surfaceExecution';
import { openSurfaceForArtifact } from '../services/surfaceIntentDispatcher';
import {
  getFrontmostDesktopContext,
  getComputerSurfaceState,
  getNativeDesktopCapabilities,
  getNativeDesktopCollectorStatus,
  getNativeDesktopPermissionStatus,
  isNativeDesktopAvailable,
  listRecentNativeDesktopEvents,
  openNativeDesktopSystemSettings,
  startNativeDesktopCollector,
  type FrontmostContextSnapshot,
  type ComputerSurfaceState,
  type NativeDesktopCapabilities,
  type NativeDesktopCollectorStatus,
  type NativePermissionSnapshot,
  type NativePermissionStatus,
} from '../services/nativeDesktop';

const EMPTY_MANAGED_BROWSER_SESSION: ManagedBrowserSessionState = {
  running: false,
  tabCount: 0,
  activeTab: null,
  tabs: [],
};

/** One host answer, and which conversation's browser it was asked about (null = whichever one is running). */
interface ManagedBrowserRead {
  scope: string | null;
  session: ManagedBrowserSessionState;
}

interface ManagedBrowserSessionPreviewMetadata {
  sessionId?: string | null;
  profileMode?: ManagedBrowserProfileMode | null;
  profileId?: string | null;
  profileDirSummary?: string | null;
  artifactDirSummary?: string | null;
  workspaceScopeSummary?: string | null;
  accountState?: ManagedBrowserAccountStateSummary | null;
  lease?: ManagedBrowserLeaseState | null;
  proxy?: ManagedBrowserProxyConfig | null;
  provider?: ManagedBrowserProvider | null;
  requestedProvider?: ManagedBrowserProviderPreference | null;
  externalBridge?: ManagedBrowserExternalBridgeState | null;
  recoverySnapshotSummary?: string | null;
}

type BrowserWorkbenchRepairActionKind =
  | 'launch_managed_browser'
  | 'launch_managed_browser_visible'
  | 'open_screen_capture_settings'
  | 'open_accessibility_settings'
  | 'start_desktop_collector'
  | 'open_desktop_panel';

export interface BrowserWorkbenchRepairAction {
  kind: BrowserWorkbenchRepairActionKind;
  label: string;
}

export interface BrowserWorkbenchReadinessItem {
  key: 'screenCapture' | 'accessibility' | 'browserContext' | 'collector' | 'computerSurface';
  label: string;
  ready: boolean;
  value: string;
  tone?: 'ready' | 'blocked' | 'neutral';
  detail?: string | null;
}

export interface BrowserWorkbenchPreview {
  mode: Exclude<BrowserSessionMode, 'none'>;
  url?: string | null;
  title?: string | null;
  frontmostApp?: string | null;
  lastScreenshotAtMs?: number | null;
  surfaceMode?: string | null;
  traceId?: string | null;
  sessionId?: string | null;
  profileMode?: ManagedBrowserProfileMode | null;
  profileId?: string | null;
  profileDirSummary?: string | null;
  artifactDirSummary?: string | null;
  workspaceScopeSummary?: string | null;
  accountState?: ManagedBrowserAccountStateSummary | null;
  lease?: ManagedBrowserLeaseState | null;
  proxy?: ManagedBrowserProxyConfig | null;
  provider?: ManagedBrowserProvider | null;
  requestedProvider?: ManagedBrowserProviderPreference | null;
  externalBridge?: ManagedBrowserExternalBridgeState | null;
  recoverySnapshotSummary?: string | null;
}

export interface BrowserWorkbenchState {
  mode: BrowserSessionMode;
  managedSession: ManagedBrowserSessionState;
  computerSurface: ComputerSurfaceState | null;
  preview: BrowserWorkbenchPreview | null;
  readinessItems: BrowserWorkbenchReadinessItem[];
  blocked: boolean;
  blockedFact?: BrowserWorkbenchBlockedFact | null;
  blockedDetail?: string;
  blockedHint?: string;
  repairActions: BrowserWorkbenchRepairAction[];
  busyActionKind: BrowserWorkbenchRepairActionKind | null;
  actionError: string | null;
  /**
   * 当前托管浏览器是不是本会话的（B1·S4，B1-R·R2 升级）。有 browser surface 会话时
   * 用它的 conversationId（host 给的真归属）；没有时退回 renderer 记账的猜测值。
   * 没在跑时视为归属本会话（没有别人的现场可串）。
   */
  ownedByCurrentSession: boolean;
  /** The host has not answered yet, so "nobody else is using the browser" is still an assumption. */
  ownershipPending: boolean;
  /** 本会话当前活跃的 browser surface 会话 id；没有为 null（R1 帧流的开流对象） */
  browserSurfaceSessionId: string | null;
  /**
   * 帧流那扇窗自己报的标题 / origin。
   *
   * ⚠️ 必须与 managedSession 分开：agent 走 native 路径时驱动的是
   * `getBrowserService('surface-<hash>')` 这个按 conversation 隔离、同会话合法 run 共享的实例，
   * 而 `managedSession` 来自 IPC 的**全局默认单例**——两者是不同的浏览器。两边状态
   * 靠广播事件混在一起，5 秒一次的轮询还会把单例状态盖回来，所以 chrome 条不能直接
   * 用 managedSession，否则标题/状态点会周期性跳回「未启动」，跟画面对不上。
   */
  browserSurfaceTitle: string | null;
  browserSurfaceOrigin: string | null;
  /** True when managedSession is about another window of this conversation, so its tab must not label this one. */
  managedTabIsOther: boolean;
  /** Full list of open managed browser tabs for the multi-tab workbench strip. */
  tabs?: ManagedBrowserTabSnapshot[];
}

function getPermissionStatus(
  snapshot: NativePermissionSnapshot | null,
  kind: string,
): NativePermissionStatus | null {
  return snapshot?.permissions.find((permission) => permission.kind === kind) || null;
}

function getPermissionLabel(status: NativePermissionStatus | null, language: Language): string {
  const copy = browserSessionCopy[language].permissions;
  if (!status) {
    return copy.notProbed;
  }

  switch (status?.status) {
    case 'granted':
      return copy.granted;
    case 'denied':
      return copy.denied;
    case 'needs_restart':
      return copy.needsRestart;
    case 'wrong_bundle_id':
      return copy.wrongBundle;
    case 'unsupported':
      return copy.unsupported;
    case 'unknown':
      return copy.unconfirmed;
    default:
      return copy.unconfirmed;
  }
}

export function getPermissionReadinessTone(
  status: Pick<NativePermissionStatus, 'status'> | null,
): BrowserWorkbenchReadinessItem['tone'] {
  if (!status || status.status === 'unknown') {
    return 'neutral';
  }
  return status.status === 'granted' ? 'ready' : 'blocked';
}

function getPermissionDetail(
  status: NativePermissionStatus | null,
  label: string,
  language: Language,
): string | null {
  if (status?.detail) {
    return status.detail;
  }

  const copy = browserSessionCopy[language].permissions;

  if (!status) {
    return copy.detailNotProbed(label);
  }

  if (status.status === 'unknown') {
    return copy.detailUnknown(label);
  }

  if (status.status === 'denied') {
    return copy.detailDenied(label);
  }

  if (status.status === 'needs_restart') {
    return copy.detailNeedsRestart(label);
  }

  if (status.status === 'wrong_bundle_id') {
    return copy.detailWrongBundle(label);
  }

  if (status.status === 'unsupported') {
    return copy.detailUnsupported(label);
  }

  return null;
}

function getPermissionIssueCode(
  status: NativePermissionStatus | null,
  kind: 'screen_capture' | 'accessibility',
): BrowserWorkbenchDesktopIssueCode | null {
  if (status?.status === 'granted') {
    return null;
  }
  if (status?.status === 'unsupported') {
    return `${kind}_unsupported`;
  }
  if (status?.status === 'denied') {
    return `${kind}_denied`;
  }
  if (status?.status === 'needs_restart') {
    return `${kind}_needs_restart`;
  }
  if (status?.status === 'wrong_bundle_id') {
    return `${kind}_wrong_bundle_id`;
  }
  return `${kind}_unconfirmed`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function firstStringField(value: unknown, keys: string[]): string | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  for (const key of keys) {
    const field = record[key];
    if (typeof field === 'string' && field.trim()) {
      return field.trim();
    }
  }
  return null;
}

function getPathBasename(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) {
    return null;
  }
  const normalized = trimmed.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || normalized || null;
}

function summarizePathTail(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  const basename = getPathBasename(trimmed);
  if (!trimmed || !basename) {
    return null;
  }
  return basename === trimmed ? basename : `.../${basename}`;
}

function getProfileMode(value: unknown): ManagedBrowserProfileMode | null {
  return value === 'persistent' || value === 'isolated' ? value : null;
}

function summarizeWorkspaceScope(value: unknown): string | null {
  if (typeof value === 'string') {
    return summarizePathTail(value) || value.trim() || null;
  }
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  const label = firstStringField(record, ['label', 'name', 'id']);
  if (label) {
    return label;
  }
  return summarizePathTail(firstStringField(record, ['path', 'root', 'cwd', 'workingDirectory']));
}

function getManagedSessionPreviewMetadata(
  session: ManagedBrowserSessionState,
): ManagedBrowserSessionPreviewMetadata {
  const profileDir = firstStringField(session, ['profileDir']);
  const artifactDir = firstStringField(session, ['artifactDir', 'artifactsDir', 'artifactDirectory', 'artifactRoot']);
  const profileMode = getProfileMode(asRecord(session)?.profileMode)
    || (profileDir ? 'persistent' : null);

  return {
    sessionId: firstStringField(session, ['sessionId', 'id']),
    profileMode,
    profileId: firstStringField(session, ['profileId']) || getPathBasename(profileDir),
    profileDirSummary: summarizePathTail(profileDir),
    artifactDirSummary: summarizePathTail(artifactDir),
    workspaceScopeSummary: summarizeWorkspaceScope(asRecord(session)?.workspaceScope),
    accountState: asRecord(session)?.accountState as ManagedBrowserAccountStateSummary | null | undefined,
    lease: asRecord(session)?.lease as ManagedBrowserLeaseState | null | undefined,
    proxy: asRecord(session)?.proxy as ManagedBrowserProxyConfig | null | undefined,
    provider: session.provider || null,
    requestedProvider: session.requestedProvider || null,
    externalBridge: asRecord(session)?.externalBridge as ManagedBrowserExternalBridgeState | null | undefined,
    recoverySnapshotSummary: getManagedBrowserRecoverySnapshotSummary(session),
  };
}

function getManagedBrowserRecoverySnapshotSummary(
  session: ManagedBrowserSessionState,
): string | null {
  const evidenceSummary = session.lastTrace?.evidenceSummary;
  if (Array.isArray(evidenceSummary) && evidenceSummary.length > 0) {
    return evidenceSummary.slice(0, 2).join(' · ');
  }

  const snapshot = session.lastTrace?.after || session.lastTrace?.before;
  if (!snapshot) {
    return null;
  }

  if (typeof snapshot.capturedAtMs === 'number') {
    const ageSeconds = Math.max(0, Math.floor((Date.now() - snapshot.capturedAtMs) / 1000));
    return `snapshot captured ${ageSeconds}s ago`;
  }

  return 'snapshot captured';
}

async function loadManagedBrowserSession(conversationId: string | null): Promise<ManagedBrowserSessionState> {
  try {
    return await ipcService.invokeDomain<ManagedBrowserSessionState>(
      IPC_DOMAINS.DESKTOP,
      'getManagedBrowserSession',
      conversationId ? { conversationId } : undefined,
    );
  } catch {
    return EMPTY_MANAGED_BROWSER_SESSION;
  }
}

export function getManagedSessionFromChangeEvent(
  event: ManagedBrowserSessionChangedEvent | null | undefined,
): ManagedBrowserSessionState | null {
  return event?.session || null;
}

export function useWorkbenchBrowserSession(includeParked = false): BrowserWorkbenchState & {
  refresh: () => Promise<void>;
  probePermissions: () => Promise<void>;
  runRepairAction: (action: BrowserWorkbenchRepairAction) => Promise<void>;
} {
  const mode = useComposerStore((state) => state.browserSessionMode);
  const language = useAppStore((state) => state.language) ?? defaultLanguage;
  const setShowDesktopPanel = useAppStore((state) => state.setShowDesktopPanel);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);

  const noteManagedBrowserSession = useManagedBrowserOwnerStore((state) => state.noteManagedBrowserSession);
  const noteBrowserSurfaceSession = useManagedBrowserOwnerStore((state) => state.noteBrowserSurfaceSession);
  const managedOwnerSessionId = useManagedBrowserOwnerStore((state) => state.ownerSessionId);
  const recordedBrowserRunning = useManagedBrowserOwnerStore((state) => state.browserSessionKey !== null);
  const browserSurfaceSession = useSurfaceExecutionStore(
    (state) => selectActiveBrowserSurfaceSessionV1(state.sessionsByScope, currentSessionId, {
      selectedScope: state.selectedBrowserScope, managedOnly: true,
    }),
  );
  const browserSurfaceSessionId = browserSurfaceSession?.session.sessionId ?? null;
  const managedConversationId = includeParked || browserSurfaceSessionId ? currentSessionId : null;
  const browserSurfaceTarget = browserSurfaceSession?.session.activeTarget;
  const browserSurfaceBrowserTarget = browserSurfaceTarget?.kind === 'browser'
    ? browserSurfaceTarget
    : null;
  const [managedRead, setManagedRead] = useState<ManagedBrowserRead | null>(null);
  const managedReadSettled = managedRead?.scope === managedConversationId;
  // A read about one conversation must not describe another. The unscoped read may keep the last
  // answer while it refreshes, because the owner record says whose window that is.
  const managedSession = managedRead && (managedReadSettled || managedConversationId === null)
    ? managedRead.session
    : EMPTY_MANAGED_BROWSER_SESSION;
  const managedScopeRef = useRef(managedConversationId);
  managedScopeRef.current = managedConversationId;
  const [computerSurface, setComputerSurface] = useState<ComputerSurfaceState | null>(null);
  const [capabilities, setCapabilities] = useState<NativeDesktopCapabilities | null>(null);
  const [permissionSnapshot, setPermissionSnapshot] = useState<NativePermissionSnapshot | null>(null);
  const [collectorStatus, setCollectorStatus] = useState<NativeDesktopCollectorStatus | null>(null);
  const [frontmostContext, setFrontmostContext] = useState<FrontmostContextSnapshot | null>(null);
  const [lastScreenshotAtMs, setLastScreenshotAtMs] = useState<number | null>(null);
  const [busyActionKind, setBusyActionKind] = useState<BrowserWorkbenchRepairActionKind | null>(null);
  const [actionErrorState, setActionErrorState] = useState<{ kind: 'fallback' } | { kind: 'raw'; message: string } | null>(null);

  // refresh 不再触达 OS 权限 API —— CGPreflightScreenCaptureAccess 和
  // AXIsProcessTrusted 是同步阻塞 FFI，会记入 macOS 访问日志并可能卡死主线程。
  // 权限探测改为 probePermissions()，只在用户显式点击"授权"类按钮时才调。
  const readManagedSession = useCallback(async () => {
    const session = await loadManagedBrowserSession(managedConversationId);
    // The user may have switched conversations while the host was answering.
    if (managedScopeRef.current === managedConversationId) setManagedRead({ scope: managedConversationId, session });
  }, [managedConversationId]);

  const refresh = useCallback(async () => {
    await readManagedSession();

    if (!isNativeDesktopAvailable()) {
      setCapabilities(null);
      setCollectorStatus(null);
      setFrontmostContext(null);
      setLastScreenshotAtMs(null);
      setComputerSurface(null);
      return;
    }

    const [capabilitiesResult, collectorResult, frontmostResult, recentEventsResult, computerSurfaceResult] =
      await Promise.allSettled([
        getNativeDesktopCapabilities(),
        getNativeDesktopCollectorStatus(),
        getFrontmostDesktopContext(),
        listRecentNativeDesktopEvents(12),
        getComputerSurfaceState(),
      ]);

    setCapabilities(capabilitiesResult.status === 'fulfilled' ? capabilitiesResult.value : null);
    setCollectorStatus(collectorResult.status === 'fulfilled' ? collectorResult.value : null);
    setFrontmostContext(frontmostResult.status === 'fulfilled' ? frontmostResult.value : null);
    setLastScreenshotAtMs(
      recentEventsResult.status === 'fulfilled'
        ? recentEventsResult.value.find((event) => Boolean(event.screenshotPath))?.capturedAtMs || null
        : null,
    );
    setComputerSurface(computerSurfaceResult.status === 'fulfilled' ? computerSurfaceResult.value : null);
  }, [readManagedSession]);

  // Lazy 权限探测 —— 仅在修复动作（open_screen_capture_settings /
  // open_accessibility_settings）前调，或在用户显式请求时调。
  const probePermissions = useCallback(async () => {
    if (!isNativeDesktopAvailable()) {
      setPermissionSnapshot(null);
      return;
    }
    try {
      setPermissionSnapshot(await getNativeDesktopPermissionStatus());
    } catch {
      setPermissionSnapshot(null);
    }
  }, []);

  // Mount / conversation change：只 probe 托管浏览器状态（无 OS 权限调用）
  useEffect(() => {
    void readManagedSession();
  }, [readManagedSession]);

  // 用户显式进入 browser workbench 后做一次 refresh（仍不触达 OS 权限 API）
  useEffect(() => {
    if (mode !== 'none') {
      void refresh();
    }
  }, [mode, refresh]);

  useEffect(() => {
    const unsubscribe = ipcService.on(
      IPC_CHANNELS.MANAGED_BROWSER_SESSION_CHANGED,
      (event: ManagedBrowserSessionChangedEvent) => {
        const nextSession = getManagedSessionFromChangeEvent(event);
        if (nextSession && !managedConversationId) {
          setManagedRead({ scope: null, session: nextSession });
          return;
        }
        void refresh();
      },
    );

    return () => {
      unsubscribe?.();
    };
  }, [managedConversationId, refresh]);

  // 托管浏览器 IPC 状态观察 —— 只更新归属标注的退化猜测值，不触发 auto-open。
  useEffect(() => {
    // Several readers share the owner record, and one mounts on every conversation switch. Its
    // initial or failed read says nothing about the window, so it must not reset who started it.
    if (!managedReadSettled || managedSession === EMPTY_MANAGED_BROWSER_SESSION) return;
    noteManagedBrowserSession({
      running: managedSession.running,
      browserSessionId: managedSession.sessionId ?? null,
      currentSessionId,
    });
  }, [
    currentSessionId,
    managedReadSettled,
    managedSession,
    noteManagedBrowserSession,
  ]);

  // Deduplicate the start signal here. The dispatcher checks the user's turn before consuming focus.
  useEffect(() => {
    if (noteBrowserSurfaceSession(browserSurfaceSessionId) && currentSessionId
      && browserSurfaceSession?.scope.agentId !== SURFACE_USER_BROWSER_AGENT_ID) {
      openSurfaceForArtifact({
        artifact: { kind: 'managed-browser' },
        artifactSessionId: currentSessionId,
      });
    }
  }, [browserSurfaceSession, browserSurfaceSessionId, currentSessionId, noteBrowserSurfaceSession]);

  useEffect(() => {
    if (mode === 'none' && !managedSession.running && !collectorStatus?.running) {
      return;
    }

    const timer = window.setInterval(() => {
      void refresh();
    }, 5_000);

    return () => window.clearInterval(timer);
  }, [collectorStatus?.running, managedSession.running, mode, refresh]);

  const screenCapturePermission = useMemo(
    () => getPermissionStatus(permissionSnapshot, 'screenCapture'),
    [permissionSnapshot],
  );
  const accessibilityPermission = useMemo(
    () => getPermissionStatus(permissionSnapshot, 'accessibility'),
    [permissionSnapshot],
  );

  const sessionCopy = browserSessionCopy[language];

  const readinessItems = useMemo<BrowserWorkbenchReadinessItem[]>(() => {
    if (mode !== 'desktop') {
      return [];
    }

    const browserContextSupported = Boolean(capabilities?.supportsBrowserContext);
    const browserContextKnown = Boolean(capabilities);
    const collectorKnown = Boolean(collectorStatus);
    const readinessCopy = sessionCopy.readiness;
    const permissionCopy = sessionCopy.permissions;
    return [
      {
        key: 'screenCapture',
        label: readinessCopy.screenCaptureLabel,
        ready: screenCapturePermission?.status === 'granted',
        value: getPermissionLabel(screenCapturePermission, language),
        tone: getPermissionReadinessTone(screenCapturePermission),
        detail: getPermissionDetail(screenCapturePermission, permissionCopy.screenCaptureName, language),
      },
      {
        key: 'accessibility',
        label: readinessCopy.accessibilityLabel,
        ready: accessibilityPermission?.status === 'granted',
        value: getPermissionLabel(accessibilityPermission, language),
        tone: getPermissionReadinessTone(accessibilityPermission),
        detail: getPermissionDetail(accessibilityPermission, permissionCopy.accessibilityName, language),
      },
      {
        key: 'browserContext',
        label: readinessCopy.browserContextLabel,
        ready: browserContextSupported,
        value: browserContextKnown
          ? (browserContextSupported ? readinessCopy.supported : readinessCopy.unsupported)
          : readinessCopy.unknown,
        tone: browserContextKnown ? (browserContextSupported ? 'ready' : 'blocked') : 'neutral',
        detail: browserContextSupported
          ? readinessCopy.browserContextSupportedDetail
          : browserContextKnown
            ? readinessCopy.browserContextUnsupportedDetail
            : readinessCopy.browserContextUnknownDetail,
      },
      {
        key: 'collector',
        label: readinessCopy.collectorLabel,
        ready: Boolean(collectorStatus?.running),
        value: collectorKnown
          ? (collectorStatus?.running ? readinessCopy.collecting : readinessCopy.stopped)
          : readinessCopy.unknown,
        tone: collectorKnown ? (collectorStatus?.running ? 'ready' : 'blocked') : 'neutral',
        detail: collectorStatus?.lastError || (collectorKnown ? null : readinessCopy.collectorUnknownDetail),
      },
      {
        key: 'computerSurface',
        label: readinessCopy.computerSurfaceLabel,
        ready: Boolean(computerSurface?.ready),
        value: computerSurface
          ? computerSurface.background
            ? readinessCopy.backgroundAccessibility
            : computerSurface.mode === 'foreground_fallback'
              ? readinessCopy.foregroundFallback
              : readinessCopy.unavailable
          : readinessCopy.unknown,
        tone: computerSurface
          ? computerSurface.background
            ? 'ready'
            : computerSurface.mode === 'foreground_fallback'
              ? 'neutral'
              : 'blocked'
          : 'neutral',
        detail: computerSurface?.background
          ? (computerSurface.safetyNote || readinessCopy.computerSurfaceBackgroundDetail)
          : computerSurface?.mode === 'foreground_fallback'
            ? (computerSurface.safetyNote || readinessCopy.computerSurfaceForegroundDetail)
            : readinessCopy.computerSurfaceUnknownDetail,
      },
    ];
  }, [accessibilityPermission, capabilities, collectorStatus, computerSurface, language, mode, screenCapturePermission, sessionCopy]);

  const blockedFact = useMemo<BrowserWorkbenchBlockedFact | null>(() => {
    if (mode === 'managed') {
      return managedSession.running ? null : { kind: 'managed_not_running' };
    }

    if (mode !== 'desktop') {
      return null;
    }

    const issues: BrowserWorkbenchDesktopIssueCode[] = [];
    if (!isNativeDesktopAvailable()) {
      issues.push('not_desktop_runtime');
    } else {
      if (!capabilities) {
        issues.push('capabilities_missing');
      } else if (!capabilities.supportsBrowserContext) {
        issues.push('browser_context_unsupported');
      }
      const screenCaptureIssue = getPermissionIssueCode(screenCapturePermission, 'screen_capture');
      if (screenCaptureIssue) {
        issues.push(screenCaptureIssue);
      }
      const accessibilityIssue = getPermissionIssueCode(accessibilityPermission, 'accessibility');
      if (accessibilityIssue) {
        issues.push(accessibilityIssue);
      }
      if (!collectorStatus) {
        issues.push('collector_status_missing');
      } else if (!collectorStatus.running) {
        issues.push('collector_not_running');
      }
    }

    if (issues.length === 0) {
      return null;
    }

    return { kind: 'desktop_issues', issues };
  }, [
    accessibilityPermission,
    capabilities,
    collectorStatus,
    managedSession.running,
    mode,
    screenCapturePermission,
  ]);

  const blockedState = useMemo(
    () => formatBrowserWorkbenchBlockedState(blockedFact, language),
    [blockedFact, language],
  );

  const repairActions = useMemo<BrowserWorkbenchRepairAction[]>(() => {
    const repairCopy = sessionCopy.repair;
    if (mode === 'managed') {
      return managedSession.running
        ? []
        : [
            { kind: 'launch_managed_browser', label: repairCopy.launchManagedBrowser },
            { kind: 'launch_managed_browser_visible', label: repairCopy.launchManagedBrowserVisible },
          ];
    }

    if (mode !== 'desktop') {
      return [];
    }

    const actions: BrowserWorkbenchRepairAction[] = [];

    // 当 permission snapshot 未 probe 过（null）或显示 denied/unknown 时都给出授权入口。
    // 仅 'granted' 和 'unsupported' 时不显示 —— 避免在 granted 后仍出按钮，也避免
    // 在非 macOS 平台误展示。
    const screenCaptureStatus = screenCapturePermission?.status;
    if (screenCaptureStatus !== 'granted' && screenCaptureStatus !== 'unsupported') {
      actions.push({
        kind: 'open_screen_capture_settings',
        label: repairCopy.openScreenCaptureSettings,
      });
    }

    const accessibilityStatus = accessibilityPermission?.status;
    if (accessibilityStatus !== 'granted' && accessibilityStatus !== 'unsupported') {
      actions.push({
        kind: 'open_accessibility_settings',
        label: repairCopy.openAccessibilitySettings,
      });
    }

    if (isNativeDesktopAvailable() && !collectorStatus?.running) {
      actions.push({
        kind: 'start_desktop_collector',
        label: repairCopy.startDesktopCollector,
      });
    }

    actions.push({
      kind: 'open_desktop_panel',
      label: repairCopy.openDesktopPanel,
    });

    return actions;
  }, [accessibilityPermission?.status, collectorStatus?.running, managedSession.running, mode, screenCapturePermission?.status, sessionCopy.repair]);

  const preview = useMemo<BrowserWorkbenchPreview | null>(() => {
    if (mode === 'managed') {
      return {
        mode,
        url: managedSession.activeTab?.url || null,
        title: managedSession.activeTab?.title || null,
        surfaceMode: managedSession.mode || 'headless',
        traceId: managedSession.lastTrace?.id || null,
        ...getManagedSessionPreviewMetadata(managedSession),
      };
    }

    if (mode === 'desktop') {
      return {
        mode,
        url: frontmostContext?.browserUrl || null,
        title: frontmostContext?.browserTitle || frontmostContext?.windowTitle || null,
        frontmostApp: frontmostContext?.appName || null,
        lastScreenshotAtMs,
        surfaceMode: computerSurface?.mode || 'foreground_fallback',
        traceId: computerSurface?.lastAction?.id || null,
      };
    }

    return null;
  }, [
    computerSurface?.lastAction?.id,
    computerSurface?.mode,
    frontmostContext?.appName,
    frontmostContext?.browserTitle,
    frontmostContext?.browserUrl,
    frontmostContext?.windowTitle,
    lastScreenshotAtMs,
    managedSession,
    mode,
  ]);

  const runRepairAction = useCallback(async (action: BrowserWorkbenchRepairAction) => {
    setBusyActionKind(action.kind);
    setActionErrorState(null);

    try {
      switch (action.kind) {
        case 'launch_managed_browser':
          await ipcService.invokeDomain<ManagedBrowserSessionState>(
            IPC_DOMAINS.DESKTOP,
            'ensureManagedBrowserSession',
            {
              mode: 'headless',
              profileMode: 'persistent',
              ...(currentSessionId ? { conversationId: currentSessionId } : {}),
            },
          );
          break;
        case 'launch_managed_browser_visible':
          await ipcService.invokeDomain<ManagedBrowserSessionState>(
            IPC_DOMAINS.DESKTOP,
            'ensureManagedBrowserSession',
            {
              mode: 'visible',
              profileMode: 'persistent',
              ...(currentSessionId ? { conversationId: currentSessionId } : {}),
            },
          );
          break;
        case 'open_screen_capture_settings':
          await openNativeDesktopSystemSettings('screenCapture');
          await probePermissions();
          break;
        case 'open_accessibility_settings':
          await openNativeDesktopSystemSettings('accessibility');
          await probePermissions();
          break;
        case 'start_desktop_collector':
          await startNativeDesktopCollector({
            intervalSecs: 30,
            captureScreenshots: true,
            redactSensitiveContexts: true,
            retentionDays: 7,
            dedupeWindowSecs: 60,
            maxRecentEvents: 50,
          });
          break;
        case 'open_desktop_panel':
          setShowDesktopPanel(true);
          break;
        default:
          break;
      }

      await refresh();
    } catch (error) {
      setActionErrorState(
        error instanceof Error && error.message
          ? { kind: 'raw', message: error.message }
          : { kind: 'fallback' },
      );
    } finally {
      setBusyActionKind(null);
    }
  }, [currentSessionId, probePermissions, refresh, setShowDesktopPanel]);

  const actionError = actionErrorState
    ? (actionErrorState.kind === 'raw' ? actionErrorState.message : sessionCopy.actionFailed)
    : null;

  // Until the host answers, or when it cannot, the shared record is the last thing known about the window.
  const managedReadAnswered = managedReadSettled && managedSession !== EMPTY_MANAGED_BROWSER_SESSION;
  const browserRunning = managedReadAnswered ? managedSession.running : recordedBrowserRunning;

  const tabs = useMemo<ManagedBrowserTabSnapshot[]>(() => {
    if (Array.isArray(managedSession.tabs) && managedSession.tabs.length > 0) {
      return managedSession.tabs.map((tab) => ({
        ...tab,
        active: tab.active ?? (managedSession.activeTab?.id === tab.id),
        agentControlled: Boolean(tab.agentControlled),
      }));
    }
    if (managedSession.activeTab) {
      return [{
        ...managedSession.activeTab,
        active: true,
        agentControlled: Boolean(managedSession.activeTab.agentControlled),
      }];
    }
    return [];
  }, [managedSession.activeTab, managedSession.tabs]);

  return {
    mode,
    computerSurface,
    managedSession,
    tabs,
    preview,
    readinessItems,
    blocked: Boolean(blockedState),
    blockedFact,
    blockedDetail: blockedState?.detail,
    blockedHint: blockedState?.hint,
    repairActions,
    busyActionKind,
    actionError,
    // 有 surface 会话就是本会话的（选择器已按 conversationId 收窄），这是 host 侧真归属；
    // 没有时才退回 renderer 记账的猜测值。
    ownedByCurrentSession: Boolean(browserSurfaceSessionId)
      || !browserRunning
      || managedOwnerSessionId === currentSessionId,
    ownershipPending: !browserSurfaceSessionId && !managedReadSettled,
    browserSurfaceSessionId,
    browserSurfaceTitle: browserSurfaceBrowserTarget?.title || null,
    browserSurfaceOrigin: browserSurfaceBrowserTarget?.origin || null,
    managedTabIsOther: Boolean(browserSurfaceBrowserTarget && browserSurfaceBrowserTarget.tabRef !== managedSession.activeTab?.id),
    refresh,
    probePermissions,
    runRepairAction,
  };
}
