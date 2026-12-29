// ============================================================================
// 原生系统通知（渲染端出口）
//
// 主进程（webServer sidecar）经 SSE 推 NOTIFICATION_SHOW，由这里在渲染端真正发出：
//   - Tauri 模式：macOS app bundle 先走 UNUserNotificationCenter，非 bundle/非 macOS
//     才回落 @tauri-apps/plugin-notification；UNC 点击经 notification-clicked 按 id 路由。
//   - Web 模式：回落浏览器 Notification API（best-effort，无权限/headless 时静默）。
// ============================================================================

import { getCurrentKeybindingPlatform } from '@shared/keybindings/defaults';
import { isNativeWindowFocused } from '../services/tauriPluginFacade';
import { isTauriMode } from './platform';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../services/ipcService';
import { getNativeDesktopPermissionStatus, isNativeDesktopAvailable, openNativeDesktopSystemSettings } from '../services/nativeDesktop';
import { invokeNativeCommandAction, type NativeSystemNotificationResult } from '../services/nativeCommandFacade';
import { toast, useToastStore } from '../hooks/useToast';
import {
  DENIED_NOTICE_KEY,
  isDeniedNoticeExposed,
  subscribeDeniedNoticeExposure,
} from '../components/toastReserve';
import { notificationToastText } from './notificationToastText';
import { OS_NOTIFICATION_TIMEOUTS } from '@shared/constants';
import { languages } from '../i18n';
import { useAppStore } from '../stores/appStore';

const NOTIFICATION_TOAST_MS = 10_000;
let lastFallbackToastMeta: {
  toastId: string;
  notificationId?: string;
  sessionId?: string;
  urgent?: boolean;
  failure?: boolean;
} | null = null;
const MUTE_KEY = 'neo.notifications.deniedMuted';
let muted = false;
let deniedNoticeToastId: string | undefined;
let waitingForReturn = false;
let nativeWindowFocused: boolean | undefined;
let stopWatchingCard: (() => void) | undefined;
let permissionRevision = 0;
let detachDeniedNoticeRecoveryListeners: (() => void) | undefined;
let deniedNoticeRecheckInFlight: Promise<void> | null = null;
/** In-flight postOsNotification promises keyed by notification id so retract waits for send completion. */
const inflightPostsById = new Map<string, Promise<void>>();

/** UNC 授权被拒（macOS 侧关了通知，或包未被系统授权）。超时等其它失败不算：
 *  那不是用户能在系统设置里打开的，引导过去也白去。 */
function isUncAuthorizationDenied(reason: string): boolean {
  return (
    reason.startsWith('UNUserNotificationCenter authorization request failed')
    || reason === 'UNUserNotificationCenter authorization denied'
  );
}

type NotifModule = typeof import('@tauri-apps/plugin-notification');
type OsNotificationPermission = 'granted' | 'denied' | 'unknown';
type OsNotificationPermissionSnapshot = {
  permission: OsNotificationPermission;
  platform: string | null;
  permissionReadTimedOut?: true;
};

function setMuted(value: boolean): void {
  muted = value;
  try {
    if (value) window.localStorage.setItem(MUTE_KEY, '1');
    else window.localStorage.removeItem(MUTE_KEY);
  } catch {
    // Storage can be disabled. Keep the episode in memory.
  }
}

function isDarwinTauri(): boolean {
  return isTauriMode() && getCurrentKeybindingPlatform() === 'darwin';
}

function isAwayNow(knownNativeFocus?: boolean): boolean {
  if (typeof document === 'undefined') return false;
  const effectiveFocus = knownNativeFocus ?? nativeWindowFocused ?? document.hasFocus();
  return !shouldSuppressOsNotification(effectiveFocus, !document.hidden);
}

function recoverPermission(): void {
  detachDeniedNoticeRecoveryListeners?.();
  detachDeniedNoticeRecoveryListeners = undefined;
  stopWatchingCard?.();
  stopWatchingCard = undefined;
  waitingForReturn = false;
  nativeWindowFocused = undefined;
  if (muted) setMuted(false);
  const id = deniedNoticeToastId;
  deniedNoticeToastId = undefined;
  if (id) useToastStore.getState().removeToast(id);
}

function showDeniedNotice(initialNativeFocus?: boolean): void {
  const notice = languages[useAppStore.getState().language].settings.general.notifications;
  const duration = NOTIFICATION_TOAST_MS;
  const expiresAt = Date.now() + duration;
  let manualDismiss = false;
  waitingForReturn = isAwayNow(initialNativeFocus) || !isDeniedNoticeExposed();
  stopWatchingCard?.();
  const id = useToastStore.getState().addToast('error', notice.deniedNotice, duration, {
    label: notice.deniedNoticeAction,
    onClick: () => {
      if (deniedNoticeToastId !== id) return;
      manualDismiss = true;
      // Store subscribers run synchronously, before settings can take focus.
      useToastStore.getState().removeToast(id);
      openNativeDesktopSystemSettings('notifications').catch((err) => {
        console.warn('[osNotification] failed to open the system notification settings page', err);
      });
    },
  }, DENIED_NOTICE_KEY);
  deniedNoticeToastId = id;
  stopWatchingCard = useToastStore.subscribe(({ toasts }) => {
    if (toasts.some(card => card.id === id)) return;
    stopWatchingCard?.();
    stopWatchingCard = undefined;
    deniedNoticeToastId = undefined;
    const timedOut = Date.now() >= expiresAt;
    if (!timedOut || manualDismiss) {
      waitingForReturn = false;
      setMuted(true);
      return;
    }
    // An unattended or clipped timeout is not an acknowledgement. Re-arm on return/exposure.
    if (isAwayNow() || !isDeniedNoticeExposed()) {
      waitingForReturn = true;
      return;
    }
    if (isDarwinTauri()) {
      // WKWebView can keep DOM hasFocus()=true after another app becomes active;
      // verify native window focus before persisting timeout acknowledgement.
      void readWindowFocus().then((freshFocus) => {
        if (muted || deniedNoticeToastId) return;
        if (freshFocus === false || isAwayNow(freshFocus) || !isDeniedNoticeExposed()) {
          waitingForReturn = true;
        } else {
          waitingForReturn = false;
          setMuted(true);
        }
      });
      return;
    }
    waitingForReturn = false;
    setMuted(true);
  });
}

function recheckDeniedNotificationPermission(): void {
  if (!detachDeniedNoticeRecoveryListeners || deniedNoticeRecheckInFlight) return;
  const check = getOsNotificationPermissionSnapshot().then(
    () => {
      if (deniedNoticeRecheckInFlight === check) deniedNoticeRecheckInFlight = null;
    },
    () => {
      if (deniedNoticeRecheckInFlight === check) deniedNoticeRecheckInFlight = null;
    },
  );
  deniedNoticeRecheckInFlight = check;
}

function registerDeniedNotificationRecoveryListeners(): void {
  if (detachDeniedNoticeRecoveryListeners) return;
  const hasWindowListener = typeof window !== 'undefined' && typeof window?.addEventListener === 'function';
  const hasDocumentListener = typeof document !== 'undefined' && typeof document?.addEventListener === 'function';
  if (!hasWindowListener && !hasDocumentListener) return;

  const onAway = (): void => {
    if (isDarwinTauri()) nativeWindowFocused = false;
    if (deniedNoticeToastId) waitingForReturn = true;
  };
  const onFocus = (): void => {
    if (waitingForReturn && !document.hidden && isDeniedNoticeExposed()) {
      if (isDarwinTauri() && nativeWindowFocused === false) {
        void readWindowFocus().then((freshFocus) => {
          if (freshFocus !== false && waitingForReturn && !document.hidden && !muted && isDeniedNoticeExposed()) {
            showDeniedNotice(freshFocus ?? true);
          }
        });
      } else if (!isAwayNow()) {
        showDeniedNotice();
      }
    }
    recheckDeniedNotificationPermission();
  };
  const onVisibilityChange = (): void => {
    if (document.hidden) onAway();
    else onFocus();
  };
  const stopExposureSub = subscribeDeniedNoticeExposure((exposed) => {
    if (!exposed) {
      if (deniedNoticeToastId) waitingForReturn = true;
    } else if (waitingForReturn && !isAwayNow()) {
      showDeniedNotice();
    }
  });

  if (hasWindowListener) {
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onAway);
  }
  if (hasDocumentListener) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  detachDeniedNoticeRecoveryListeners = () => {
    stopExposureSub();
    if (typeof window !== 'undefined' && typeof window?.removeEventListener === 'function') {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onAway);
    }
    if (typeof document !== 'undefined' && typeof document?.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

try {
  muted = window.localStorage.getItem(MUTE_KEY) === '1';
} catch {
  // No accessible profile storage.
}
if (muted) {
  registerDeniedNotificationRecoveryListeners();
  recheckDeniedNotificationPermission();
}

export async function getOsNotificationPermissionSnapshot(): Promise<OsNotificationPermissionSnapshot> {
  const revision = ++permissionRevision;
  if (!isNativeDesktopAvailable()) return { permission: 'unknown', platform: null };
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), OS_NOTIFICATION_TIMEOUTS.PERMISSION_READ_MS);
    });
    const raced = await Promise.race([getNativeDesktopPermissionStatus(), timeout]).finally(() => clearTimeout(timer));
    if (raced === 'timeout') {
      console.warn('[osNotification] 读取系统通知权限超时，按 unknown 继续发送');
      return { permission: 'unknown', platform: null, permissionReadTimedOut: true };
    }
    const snapshot = raced;
    const status = snapshot.permissions.find((item) => item.kind === 'notifications')?.status;
    const permission: OsNotificationPermission = status === 'granted' || status === 'denied' ? status : 'unknown';
    if (permission === 'granted' && revision === permissionRevision && (muted || waitingForReturn || deniedNoticeToastId)) {
      recoverPermission();
    }
    return {
      permission,
      platform: snapshot.platform,
    };
  } catch {
    return { permission: 'unknown', platform: null };
  }
}

export async function getOsNotificationPermission(): Promise<OsNotificationPermission> {
  return (await getOsNotificationPermissionSnapshot()).permission;
}

/** 把原生通知投递结果回报主进程（落日志，便于诊断「没弹」）。fire-and-forget。 */
/** 供 hook 在未走 postOsNotification 的早退分支里留痕。 */
export function reportNotificationHandled(report: Record<string, unknown>): void {
  reportDelivery(report);
}

function reportDelivery(report: Record<string, unknown>): void {
  try {
    void ipcService.invokeDomain(IPC_DOMAINS.NOTIFICATION, 'reportClientDelivery', report);
  } catch {
    /* ignore */
  }
}

let modulePromise: Promise<NotifModule> | null = null;
function loadModule(): Promise<NotifModule> {
  if (!modulePromise) modulePromise = import('@tauri-apps/plugin-notification');
  return modulePromise;
}

/**
 * 焦点门控：窗口聚焦且页面可见时，用户正盯着 app，OS 弹窗与应用内反馈（侧栏
 * 未读红点/会话内提示）重复，只打扰不传信 —— 抑制。失焦或页面不可见才放行。
 */
export function shouldSuppressOsNotification(hasFocus: boolean, visible: boolean): boolean {
  return hasFocus && visible;
}

/** 用户此刻是否「不在看 Neo」：失焦或页面不可见（与 OS 通知焦点门同一定义）。 */
export function isWindowAway(): boolean {
  if (typeof document === 'undefined') return false;
  return !shouldSuppressOsNotification(document.hasFocus(), !document.hidden);
}

/** 发一条原生系统通知。Tauri 下自动带 Agent Neo 图标/身份；web 回落浏览器通知。 */
export async function postOsNotification(
  opts: { title: string; body: string },
  flags: PostFlags = {},
): Promise<void> {
  // 每次调用恰好一条回报：任何抛错都兜底成一条带 error 的回报。
  let reported = false;
  const report = (r: Record<string, unknown>): void => {
    reported = true;
    reportDelivery(r);
  };
  const task = (async () => {
    try {
      await postOsNotificationInner(opts, flags, report);
    } catch (err) {
      console.warn('[osNotification] postOsNotification 异常', err);
      if (!reported) {
        report({ mode: isTauriMode() ? 'tauri' : 'web', error: err instanceof Error ? err.message : String(err) });
      }
    }
  })();
  const postId = flags.id;
  if (postId) {
    inflightPostsById.set(postId, task);
  }
  try {
    await task;
  } finally {
    if (postId && inflightPostsById.get(postId) === task) {
      inflightPostsById.delete(postId);
    }
  }
}

/** 撤下归属指定通知 id 的应用内兜底 toast（NEO-033：审批已裁决/任务已结束时不能留残影）。 */
function dismissFallbackToastByNotificationId(id: string): void {
  if (!id || lastFallbackToastMeta?.notificationId !== id) return;
  useToastStore.getState().removeToast(lastFallbackToastMeta.toastId);
  lastFallbackToastMeta = null;
}

/** 会话结束或待审批已裁决时，撤下该会话残留的待审批/待输入应用内兜底 toast（NEO-033）。 */
export function retractNeedsInputFallbackToastsForSession(sessionId: string): void {
  if (!sessionId || !lastFallbackToastMeta) return;
  if (
    lastFallbackToastMeta.sessionId === sessionId
    && lastFallbackToastMeta.urgent === true
    && lastFallbackToastMeta.failure !== true
  ) {
    useToastStore.getState().removeToast(lastFallbackToastMeta.toastId);
    lastFallbackToastMeta = null;
  }
}

/** Retract a delivered native OS notification by its notification id (no-op in web mode). */
export async function retractOsNotification(id: string): Promise<void> {
  if (!id) return;
  dismissFallbackToastByNotificationId(id);
  if (!isTauriMode()) return;
  const inflight = inflightPostsById.get(id);
  if (inflight) {
    await inflight;
    dismissFallbackToastByNotificationId(id);
  }
  let result: NativeSystemNotificationResult;
  try {
    result = await invokeNativeCommandAction('retractSystemNotification', { id });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn('[osNotification] retract_system_notification invoke failed', reason);
    return;
  }
  if (result.backend === 'legacy-needed') {
    console.warn(
      '[osNotification] retract_system_notification unsupported on legacy backend (legacy-needed)',
      result.reason ?? 'legacy-needed',
    );
    return;
  }
  if (!result.ok) {
    console.warn(
      '[osNotification] retract_system_notification failed',
      result.reason ?? 'UNUserNotificationCenter retract failed',
    );
  }
}

type PostFlags = {
  /** Chat owns its in-app surface, including when native delivery fails. */
  chatNotice?: boolean;
  onForeground?: () => void;
  id?: string;
  sessionId?: string;
  jobId?: string;
  urgent?: boolean;
  failure?: boolean;
  viewingSession?: boolean;
  onOpen?: () => void;
  openLabel?: string;
};

// WKWebView can retain DOM focus after another app becomes active.
async function readWindowFocus(): Promise<boolean | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const focused = await Promise.race([
      isNativeWindowFocused(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), OS_NOTIFICATION_TIMEOUTS.FOCUS_READ_MS);
      }),
    ]);
    if (typeof focused === 'boolean') {
      nativeWindowFocused = focused;
      return focused;
    }
    console.warn('[osNotification] Window focus unavailable or timed out, using DOM focus');
  } catch (error) {
    console.warn('[osNotification] Window focus read failed, using DOM focus', error);
  } finally {
    clearTimeout(timer);
  }
  return undefined;
}

async function postOsNotificationInner(
  opts: { title: string; body: string },
  flags: PostFlags,
  reportDelivery: (r: Record<string, unknown>) => void,
): Promise<void> {
  const urgent = flags.urgent === true;
  const nativeFocus = (!urgent || (flags.chatNotice && flags.failure)) && isTauriMode() && getCurrentKeybindingPlatform() === 'darwin'
    ? await readWindowFocus()
    : undefined;
  const hasFocus = nativeFocus ?? (typeof document !== 'undefined' && document.hasFocus());
  const visible = typeof document !== 'undefined' && !document.hidden;
  if (flags.chatNotice && (!urgent || flags.failure) && shouldSuppressOsNotification(hasFocus, visible)) {
    flags.onForeground?.();
    reportDelivery({ mode: 'suppressed-focused', dispatched: false });
    return;
  }
  // urgent 跳过普通焦点门：失败、等输入都不能因为 app 聚焦而错过。
  if (!urgent && shouldSuppressOsNotification(hasFocus, visible)) {
    reportDelivery({ mode: 'suppressed-focused', dispatched: false });
    return;
  }
  // needs-input（urgent 且非失败）例外：用户正聚焦看着需要输入的那个会话时，
  // 审批/提问卡片就在屏幕上，横幅只是重复打扰；看别的会话、失焦、隐藏仍弹。
  if (urgent && flags.failure !== true && flags.viewingSession === true && shouldSuppressOsNotification(hasFocus, visible)) {
    reportDelivery({ mode: 'suppressed-viewing', dispatched: false });
    return;
  }
  // urgent 失败在前台补一条应用内 toast；UNC 委托同时允许横幅，因此会出现 toast + 横幅双提醒。
  // 仅失败：needs-input 同为 urgent，但不是失败，不能弹红色错误 toast。
  const toastShown = urgent && flags.failure === true && hasFocus && visible;
  if (toastShown) {
    const { onOpen, openLabel } = flags;
    toast.error(
      `${opts.title}: ${opts.body}`,
      onOpen && openLabel ? { label: openLabel, onClick: onOpen } : undefined,
      NOTIFICATION_TOAST_MS,
    );
  }
  const toastFlag = toastShown ? { toastShown: true } : {};
  if (isTauriMode()) {
    let result: NativeSystemNotificationResult;
    try {
      result = await invokeNativeCommandAction('postSystemNotification', {
        title: opts.title,
        body: opts.body,
        ...(flags.id !== undefined ? { id: flags.id } : {}),
        // 重启后内存里没有这条通知，点击只能靠系统通知里带上的会话、任务和失败标记。
        ...(flags.sessionId ? { sessionId: flags.sessionId } : {}),
        ...(flags.jobId ? { jobId: flags.jobId } : {}),
        ...(flags.failure === true ? { failure: true } : {}),
      });
    } catch (err) {
      // Older shells do not know the command (or the ACL rejects it). The command
      // was never entered, so the legacy plugin remains a safe fallback and is kept
      // behind the same legacy-needed branch as non-bundle/non-macOS runtimes.
      const reason = err instanceof Error ? err.message : String(err);
      console.warn('[osNotification] post_system_notification 调用失败，回落 legacy 通知', reason);
      result = { backend: 'legacy-needed', ok: false, reason };
    }

    if (result.backend === 'legacy-needed') {
      try {
        // Permission gate only here: the snapshot reads native desktop status, not UNC.
        const { permission, permissionReadTimedOut } = await getOsNotificationPermissionSnapshot();
        const timeoutFlag = permissionReadTimedOut ? { permissionReadTimedOut: true } : {};
        if (permission === 'denied') {
          reportDelivery({
            mode: 'tauri',
            backend: 'legacy',
            granted: false,
            dispatched: false,
            ...(urgent ? { urgent } : {}),
            ...toastFlag,
          });
          return;
        }
        const mod = await loadModule();
        mod.sendNotification({ title: opts.title, body: opts.body });
        reportDelivery({
          mode: 'tauri',
          backend: 'legacy',
          ...(permission === 'granted' ? { granted: true } : { permission: 'unknown' }),
          dispatched: true,
          ...timeoutFlag,
          ...(urgent ? { urgent } : {}),
          ...toastFlag,
        });
      } catch (err) {
        console.warn('[osNotification] legacy notification fallback 失败', err);
        reportDelivery({ mode: 'tauri', backend: 'legacy', error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (result.ok) {
      // A successful dispatch alone does not establish a permission transition.
      recheckDeniedNotificationPermission();
      reportDelivery({
        mode: 'tauri',
        backend: 'unc',
        dispatched: true,
        ...(urgent ? { urgent } : {}),
        ...toastFlag,
      });
    } else {
      const reason = result.reason ?? 'UNUserNotificationCenter notification failed';
      console.warn('[osNotification] UNUserNotificationCenter 发送失败', reason);
      // 系统通知发不出（如 Dev 包非 Apple 签名被拒授权）时不静默：补一条应用内 toast，用户回到窗口能看到。
      // 离开窗口时的 urgent 提醒由 useCronOsNotification 回到前台合成一条（flushMissed），这里不再补，免得一件事两条
      const fallbackToast = !flags.chatNotice && !toastShown && (!urgent || (hasFocus && visible));
      if (fallbackToast) {
        const { onOpen, openLabel } = flags;
        const action = onOpen && openLabel ? { label: openLabel, onClick: onOpen } : undefined;
        // 常驻到用户关掉（多半是离开窗口时触发，定时消失就白发了）；只留最新一条，循环任务不会堆满屏
        const store = useToastStore.getState();
        if (lastFallbackToastMeta) store.removeToast(lastFallbackToastMeta.toastId);
        const toastId = store.addToast(flags.failure === true ? 'error' : 'info', notificationToastText(opts.title, opts.body), 0, action);
        lastFallbackToastMeta = {
          toastId,
          notificationId: flags.id,
          sessionId: flags.sessionId,
          urgent: flags.urgent === true,
          failure: flags.failure === true,
        };
      }
      if (isUncAuthorizationDenied(reason)) {
        // A grant read started before this denial cannot re-arm this episode.
        ++permissionRevision;
        deniedNoticeRecheckInFlight = null;
        if (
          !flags.chatNotice
          && !muted
          && !deniedNoticeToastId
          && (!waitingForReturn || (!isAwayNow(nativeFocus) && isDeniedNoticeExposed()))
        ) {
          registerDeniedNotificationRecoveryListeners();
          showDeniedNotice(nativeFocus);
        }
      }
      reportDelivery({
        mode: 'tauri',
        backend: 'unc',
        error: reason,
        ...(isUncAuthorizationDenied(reason) ? { granted: false, dispatched: false } : {}),
        ...(fallbackToast ? { fallbackToast: true } : {}),
        ...toastFlag,
      });
    }
    return;
  }
  reportDelivery({
    mode: 'web',
    perm: typeof Notification !== 'undefined' ? Notification.permission : 'unavailable',
    ...(urgent ? { urgent } : {}),
    ...toastFlag,
  });
  // Web 回落：浏览器通知（best-effort）
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') {
      await Notification.requestPermission();
    }
    if (Notification.permission === 'granted') {
      const notification = new Notification(opts.title, { body: opts.body });
      if (flags.onOpen) notification.addEventListener('click', flags.onOpen);
    }
  } catch {
    /* ignore */
  }
}

/**
 * 注册一次通知点击回调（Tauri onAction）。桌面端点击支持有限，作 best-effort 跳转用；
 * 即便回调不触发，点击通知也会由系统把 app 带到前台。
 */
export async function registerNotificationClick(
  handler: () => void,
): Promise<(() => Promise<void>) | undefined> {
  if (!isTauriMode()) return undefined;
  try {
    const mod = await loadModule();
    const listener = await mod.onAction(() => handler());
    // Tauri returns a PluginListener so callers can release the native callback
    // when the owning React effect unmounts.
    return () => listener.unregister();
  } catch (err) {
    console.warn('[osNotification] onAction 不支持（桌面端常见），点击仅前置 app', err);
    return undefined;
  }
}
