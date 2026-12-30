// ============================================================================
// 原生系统通知（渲染端出口）
//
// 主进程（webServer sidecar）经 SSE 推 NOTIFICATION_SHOW，由这里在渲染端真正发出：
//   - Tauri 模式：macOS app bundle 先走 UNUserNotificationCenter，非 bundle/非 macOS
//     才回落 @tauri-apps/plugin-notification；UNC 点击经 notification-clicked 按 id 路由。
//   - Web 模式：回落浏览器 Notification API（best-effort，无权限/headless 时静默）。
//
// 语义分流（Wave 1 #9）：
//   - 「系统通知已被关闭」环境故障不再进 Toast 堆栈，改为写入 notificationEnvFaultStore
//     （驱动顶部可关闭一次状态条 + 侧栏设置入口红点）。
//   - 会前提醒（meetingReminder）在 UNC 失败回退时写入独立 meetingReminderNoticeStore，
//     绝不与右上角 3 秒短反馈 Toast 堆叠。
//   - 同 id 的持续待办重推（Policy A：4→3→2→1→0）按 id 串行排入 inflightPostsById，
//     保证旧计数不会乱序覆盖新计数，且归 0 撤回会等待前序投递落盘后再执行。
// ============================================================================

import { getCurrentKeybindingPlatform } from '@shared/keybindings/defaults';
import { isNativeWindowFocused } from '../services/tauriPluginFacade';
import { isTauriMode } from './platform';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../services/ipcService';
import { getNativeDesktopPermissionStatus, isNativeDesktopAvailable, openNativeDesktopSystemSettings } from '../services/nativeDesktop';
import { invokeNativeCommandAction, type NativeSystemNotificationResult } from '../services/nativeCommandFacade';
import { SHORT_FEEDBACK_TOAST_MS } from '../components/toastReserve';
import { toast, useToastStore } from '../hooks/useToast';
import { notificationToastText } from './notificationToastText';
import { OS_NOTIFICATION_TIMEOUTS } from '@shared/constants';
import { isMeetingReminderNotificationTitle } from '@shared/i18n/meetingReminderNotification';
import { useNotificationEnvFaultStore } from '../stores/notificationEnvFaultStore';
import { useMeetingReminderNoticeStore } from '../stores/meetingReminderNoticeStore';

const FOREGROUND_FAILURE_TOAST_MS = SHORT_FEEDBACK_TOAST_MS;
let lastFallbackToastMeta: {
  toastId: string;
  notificationId?: string;
  sessionId?: string;
  urgent?: boolean;
  failure?: boolean;
} | null = null;
let detachDeniedNoticeRecoveryListeners: (() => void) | undefined;
let permissionRevision = 0;
let deniedNoticeRecheckInFlight: Promise<void> | null = null;
/** In-flight postOsNotification promises keyed by notification id so same-ID upserts & retracts run in strict order. */
const inflightPostsById = new Map<string, Promise<void>>();
const browserNotifications = new Map<string, Notification>();
// 仅成功发到旧插件的待审批横幅无法按 ID 原地替换：按 bannerId 记录当前已送达的未决请求键集合，
// 在同 ID 串行队列真正执行时动态判定是否存在新请求键，并及时释放已结算的可复用 dedupeKey。
const legacyDeliveredKeysById = new Map<string, Set<string>>();

/** UNC 授权被拒（macOS 侧关了通知，或包未被系统授权）。超时等其它失败不算：
 *  那不是用户能在系统设置里打开的，引导过去也白去。 */
function isUncAuthorizationDenied(reason: string): boolean {
  return (
    reason.startsWith('UNUserNotificationCenter authorization request failed')
    || reason === 'UNUserNotificationCenter authorization denied'
  );
}

/**
 * 识别会前提醒（会议即将开始），确保它永不混入右上角短反馈 Toast 槽位。
 */
function isMeetingReminderNotification(
  opts: { title: string; body: string },
  flags: Pick<PostFlags, 'meetingReminder' | 'sessionId' | 'jobId' | 'failure' | 'urgent'> = {},
): boolean {
  if (flags.meetingReminder === true) return true;
  if (flags.failure === true || flags.sessionId || flags.jobId || flags.urgent !== true) return false;
  return isMeetingReminderNotificationTitle(opts.title);
}

type NotifModule = typeof import('@tauri-apps/plugin-notification');
type OsNotificationPermission = 'granted' | 'denied' | 'unknown';
type OsNotificationPermissionSnapshot = {
  permission: OsNotificationPermission;
  platform: string | null;
  permissionReadTimedOut?: true;
};

function clearDeniedNotificationFault(): void {
  ++permissionRevision;
  deniedNoticeRecheckInFlight = null;
  detachDeniedNoticeRecoveryListeners?.();
  detachDeniedNoticeRecoveryListeners = undefined;
  useNotificationEnvFaultStore.getState().markRecovered();
}

function markDeniedNotificationFault(): void {
  ++permissionRevision;
  deniedNoticeRecheckInFlight = null;
  useNotificationEnvFaultStore.getState().markDenied();
  registerDeniedNotificationRecoveryListeners();
}

export function openNotificationSettings(): void {
  useNotificationEnvFaultStore.getState().dismissBanner();
  openNativeDesktopSystemSettings('notifications').catch((err) => {
    console.warn('[osNotification] failed to open system notification settings', err);
  });
}

function recheckDeniedNotificationPermission(): void {
  if (!useNotificationEnvFaultStore.getState().denied || deniedNoticeRecheckInFlight !== null) return;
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

  const onFocus = (): void => {
    recheckDeniedNotificationPermission();
  };
  const onVisibilityChange = (): void => {
    if (typeof document !== 'undefined' && !document.hidden) {
      recheckDeniedNotificationPermission();
    }
  };

  if (hasWindowListener) {
    window.addEventListener('focus', onFocus);
  }
  if (hasDocumentListener) {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  detachDeniedNoticeRecoveryListeners = () => {
    if (typeof window !== 'undefined' && typeof window?.removeEventListener === 'function') {
      window.removeEventListener('focus', onFocus);
    }
    if (typeof document !== 'undefined' && typeof document?.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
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
    // A newer native event or permission read supersedes this snapshot.
    if (revision !== permissionRevision) return { permission, platform: snapshot.platform };
    if (permission === 'granted') {
      // 即使重启后内存 denied 为 false，只要系统权限已恢复 granted，也要清掉 localStorage 残留的
      // bannerDismissed，避免下次再关闭系统通知时永久不弹状态条。
      clearDeniedNotificationFault();
    } else if (permission === 'denied') {
      markDeniedNotificationFault();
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

export function shouldSuppressOsNotification(hasFocus: boolean, visible: boolean): boolean {
  return hasFocus && visible;
}

export function isWindowAway(): boolean {
  if (typeof document === 'undefined') return false;
  return !shouldSuppressOsNotification(document.hasFocus(), !document.hidden);
}

/** 发一条原生系统通知。Tauri 下自动带 Agent Neo 图标/身份；web 回落浏览器通知。 */
export async function postOsNotification(
  opts: { title: string; body: string },
  flags: PostFlags = {},
): Promise<void> {
  let reported = false;
  let outcomeReported = false;
  const report = (r: Record<string, unknown>): void => {
    if (reported) return;
    reported = true;
    reportDelivery(r);
  };
  const trackedFlags: PostFlags = flags.onDeliveryOutcome
    ? {
        ...flags,
        onDeliveryOutcome: (outcome) => {
          outcomeReported = true;
          flags.onDeliveryOutcome?.(outcome);
        },
      }
    : flags;
  const postId = flags.id;
  const previousForId = postId ? inflightPostsById.get(postId) : undefined;
  const task = (async () => {
    if (previousForId) {
      await previousForId.catch(() => {});
    }
    try {
      await postOsNotificationInner(opts, trackedFlags, report);
    } catch (err) {
      console.warn('[osNotification] postOsNotification 异常', err);
      if (!outcomeReported) {
        trackedFlags.onDeliveryOutcome?.('failed');
      }
      if (!reported) {
        report({ mode: isTauriMode() ? 'tauri' : 'web', error: err instanceof Error ? err.message : String(err) });
      }
    }
  })();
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

function dismissFallbackToastByNotificationId(id: string): void {
  if (!id) return;
  useMeetingReminderNoticeStore.getState().dismiss(id);
  if (lastFallbackToastMeta?.notificationId !== id) return;
  useToastStore.getState().removeToast(lastFallbackToastMeta.toastId);
  lastFallbackToastMeta = null;
}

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

/**
 * 从旧插件已送达请求键集合中剔除不在当前 pendingKeys 内的已结算键，
 * 避免后续切后台复用同键（如 browser takeover）时被误判为已送达。
 */
function pruneLegacyDeliveredKeys(id: string, pendingKeys: readonly string[]): void {
  if (!id) return;
  const delivered = legacyDeliveredKeysById.get(id);
  if (!delivered) return;
  const keep = new Set(pendingKeys);
  for (const oldKey of [...delivered]) {
    if (!keep.has(oldKey)) delivered.delete(oldKey);
  }
  if (delivered.size === 0) legacyDeliveredKeysById.delete(id);
}

/** Wait for same-ID posts before retracting the latest Web or native banner. */
export async function retractOsNotification(id: string): Promise<void> {
  if (!id) return;
  dismissFallbackToastByNotificationId(id);
  const inflight = inflightPostsById.get(id);
  if (inflight) {
    await inflight;
    dismissFallbackToastByNotificationId(id);
  }
  const browserNotification = browserNotifications.get(id);
  if (browserNotification) {
    browserNotifications.delete(id);
    browserNotification.close();
  }
  legacyDeliveredKeysById.delete(id);
  if (!isTauriMode()) return;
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

export type PostDeliveryOutcome = 'dispatched' | 'suppressed' | 'unsupported-update' | 'stale' | 'failed';

export type PostFlags = {
  chatNotice?: boolean;
  onForeground?: () => void;
  id?: string;
  sessionId?: string;
  jobId?: string;
  urgent?: boolean;
  failure?: boolean;
  viewingSession?: boolean;
  /** True for repush-on-background commands: must confirm window is actually in background before repushing. */
  requireBackground?: boolean;
  meetingReminder?: boolean;
  meetingId?: string;
  meetingStartAtMs?: number;
  pendingApproval?: boolean;
  pendingKeys?: readonly string[];
  hasNewPendingItems?: boolean;
  /** 异步等待（如 readWindowFocus / 权限读取）完成后、执行投递副作用前复检：返回 true 时放弃发送以防幽灵横幅。 */
  isStale?: () => boolean;
  onDeliveryOutcome?: (outcome: PostDeliveryOutcome) => void;
  onOpen?: () => void;
  openLabel?: string;
};

async function readWindowFocus(): Promise<boolean | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const focused = await Promise.race([
      isNativeWindowFocused(),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), OS_NOTIFICATION_TIMEOUTS.FOCUS_READ_MS);
      }),
    ]);
    if (typeof focused === 'boolean') return focused;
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
  const effectivePendingKeys = flags.pendingApproval && flags.id
    ? (flags.pendingKeys && flags.pendingKeys.length > 0
      ? flags.pendingKeys
      : flags.hasNewPendingItems === true
        ? [`${flags.id}:add:${Date.now()}:${Math.random()}`]
        : [flags.id])
    : undefined;
  const abortIfStale = (): boolean => {
    if (!flags.isStale?.()) return false;
    // 在当前串行槽位同步修剪旧插件已结算键，防止后续同键复用被旧集合误判为 unsupported-update。
    if (effectivePendingKeys && flags.id) {
      pruneLegacyDeliveredKeys(flags.id, effectivePendingKeys);
    }
    flags.onDeliveryOutcome?.('stale');
    reportDelivery({ mode: 'suppressed-stale', dispatched: false });
    return true;
  };
  if (abortIfStale()) return;

  const urgent = flags.urgent === true;
  // 凡是会依据窗口焦点触发抑制的分支（普通非 urgent、失败聊天通知、以及正看同一会话的 needs-input），
  // 在 macOS Tauri 下统一走原生 readWindowFocus()，避免 WKWebView 切去 Finder 后残留 document.hasFocus()=true 误压制。
  const needsFocusCheck = !urgent
    || flags.requireBackground === true
    || (flags.chatNotice === true && flags.failure === true)
    || (flags.failure !== true && flags.viewingSession === true);
  const nativeFocus = needsFocusCheck && isTauriMode() && getCurrentKeybindingPlatform() === 'darwin'
    ? await readWindowFocus()
    : undefined;
  if (abortIfStale()) return;

  const hasFocus = nativeFocus ?? (typeof document !== 'undefined' && document.hasFocus());
  const visible = typeof document !== 'undefined' && !document.hidden;
  if (flags.chatNotice && (!urgent || flags.failure) && shouldSuppressOsNotification(hasFocus, visible)) {
    flags.onForeground?.();
    flags.onDeliveryOutcome?.('suppressed');
    reportDelivery({ mode: 'suppressed-focused', dispatched: false });
    return;
  }
  if (!urgent && shouldSuppressOsNotification(hasFocus, visible)) {
    flags.onDeliveryOutcome?.('suppressed');
    reportDelivery({ mode: 'suppressed-focused', dispatched: false });
    return;
  }
  if (flags.requireBackground === true && shouldSuppressOsNotification(hasFocus, visible)) {
    // 后台重推（repush-on-background）在窗口仍真聚焦时命中假 blur：抑制重推且保留未送达状态，待真正切后台时再重推。
    if (effectivePendingKeys && flags.id) {
      pruneLegacyDeliveredKeys(flags.id, effectivePendingKeys);
    }
    flags.onDeliveryOutcome?.('suppressed');
    reportDelivery({ mode: 'suppressed-focused', dispatched: false });
    return;
  }
  if (urgent && flags.failure !== true && flags.viewingSession === true && shouldSuppressOsNotification(hasFocus, visible)) {
    // 命中前台聚焦抑制时立即在当前串行槽位同步修剪 legacyDeliveredKeysById，确保紧随其后的可复用键不被误吞。
    if (effectivePendingKeys && flags.id) {
      pruneLegacyDeliveredKeys(flags.id, effectivePendingKeys);
    }
    flags.onDeliveryOutcome?.('suppressed');
    reportDelivery({ mode: 'suppressed-viewing', dispatched: false });
    return;
  }
  // 同 ID 串行队列内实时判定：根据前序实际成功发到旧插件的请求键集合区分「新增/复用新请求」与「纯减项/重推」，并保留首条失败时的重试能力。
  if (effectivePendingKeys && flags.id) {
    const deliveredKeys = legacyDeliveredKeysById.get(flags.id);
    if (deliveredKeys) {
      const currentKeySet = new Set(effectivePendingKeys);
      const hasUndeliveredKey = effectivePendingKeys.some((key) => !deliveredKeys.has(key));
      for (const oldKey of [...deliveredKeys]) {
        if (!currentKeySet.has(oldKey)) deliveredKeys.delete(oldKey);
      }
      if (!hasUndeliveredKey) {
        flags.onDeliveryOutcome?.('unsupported-update');
        reportDelivery({ mode: 'tauri', backend: 'legacy', dispatched: false, reason: 'unsupported-update' });
        return;
      }
    }
  }
  const meetingReminder = isMeetingReminderNotification(opts, flags);
  const showMeetingFallback = meetingReminder
    ? useMeetingReminderNoticeStore.getState().prepare({
      id: flags.id ?? `meeting-${Date.now()}`,
      title: opts.title,
      body: opts.body,
      ...(flags.meetingId ? { meetingId: flags.meetingId } : {}),
      ...(flags.meetingStartAtMs !== undefined ? { startAtMs: flags.meetingStartAtMs } : {}),
      ...(flags.onOpen && flags.openLabel ? { action: { label: flags.openLabel, onClick: flags.onOpen } } : {}),
    }, !hasFocus || !visible)
    : undefined;
  const toastShown = urgent && flags.failure === true && hasFocus && visible;
  if (toastShown) {
    const { onOpen, openLabel } = flags;
    toast.error(
      `${opts.title}: ${opts.body}`,
      onOpen && openLabel ? { label: openLabel, onClick: onOpen } : undefined,
      FOREGROUND_FAILURE_TOAST_MS,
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
        ...(flags.sessionId ? { sessionId: flags.sessionId } : {}),
        ...(flags.jobId ? { jobId: flags.jobId } : {}),
        ...(flags.failure === true ? { failure: true } : {}),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      console.warn('[osNotification] post_system_notification 调用失败，回落 legacy 通知', reason);
      result = { backend: 'legacy-needed', ok: false, reason };
    }

    if (result.backend === 'legacy-needed') {
      try {
        const { permission, permissionReadTimedOut } = await getOsNotificationPermissionSnapshot();
        const timeoutFlag = permissionReadTimedOut ? { permissionReadTimedOut: true } : {};
        if (permission === 'denied') {
          flags.onDeliveryOutcome?.('failed');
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
        if (abortIfStale()) return;
        mod.sendNotification({ title: opts.title, body: opts.body });
        if (effectivePendingKeys && flags.id) {
          const prev = legacyDeliveredKeysById.get(flags.id);
          const next = new Set(effectivePendingKeys);
          if (prev && flags.hasNewPendingItems === true && (!flags.pendingKeys || flags.pendingKeys.length === 0)) {
            for (const k of prev) next.add(k);
          }
          legacyDeliveredKeysById.set(flags.id, next);
        }
        flags.onDeliveryOutcome?.('dispatched');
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
        flags.onDeliveryOutcome?.('failed');
        console.warn('[osNotification] legacy notification fallback 失败', err);
        reportDelivery({ mode: 'tauri', backend: 'legacy', error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (result.ok) {
      clearDeniedNotificationFault();
      flags.onDeliveryOutcome?.('dispatched');
      reportDelivery({
        mode: 'tauri',
        backend: 'unc',
        dispatched: true,
        ...(urgent ? { urgent } : {}),
        ...toastFlag,
      });
    } else {
      flags.onDeliveryOutcome?.('failed');
      const reason = result.reason ?? 'UNUserNotificationCenter notification failed';
      console.warn('[osNotification] UNUserNotificationCenter 发送失败', reason);
      const needsFallback = !flags.isStale?.() && !flags.chatNotice && !toastShown && (!urgent || (hasFocus && visible));
      let fallbackToast = false;
      if (needsFallback && showMeetingFallback) {
        fallbackToast = showMeetingFallback();
      } else if (needsFallback) {
        const { onOpen, openLabel } = flags;
        const action = onOpen && openLabel ? { label: openLabel, onClick: onOpen } : undefined;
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
        fallbackToast = true;
      }
      if (!flags.chatNotice && isUncAuthorizationDenied(reason)) {
        markDeniedNotificationFault();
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
  try {
    if (typeof Notification === 'undefined') {
      reportDelivery({
        mode: 'web',
        perm: 'unavailable',
        ...(urgent ? { urgent } : {}),
        ...toastFlag,
      });
      flags.onDeliveryOutcome?.('failed');
      return;
    }
    if (Notification.permission === 'default') {
      await Notification.requestPermission();
      if (abortIfStale()) return;
    }
    if (Notification.permission === 'granted') {
      const id = flags.id;
      const notification = new Notification(opts.title, { body: opts.body, ...(id ? { tag: id } : {}) });
      if (id) {
        browserNotifications.set(id, notification);
        notification.addEventListener('close', () => {
          // 被 tag 替换的旧实例可能晚于新实例触发 close。
          if (browserNotifications.get(id) === notification) browserNotifications.delete(id);
        });
      }
      if (flags.onOpen) notification.addEventListener('click', flags.onOpen);
      reportDelivery({
        mode: 'web',
        perm: Notification.permission,
        ...(urgent ? { urgent } : {}),
        ...toastFlag,
      });
      flags.onDeliveryOutcome?.('dispatched');
    } else {
      reportDelivery({
        mode: 'web',
        perm: Notification.permission,
        ...(urgent ? { urgent } : {}),
        ...toastFlag,
      });
      flags.onDeliveryOutcome?.('failed');
    }
  } catch (err) {
    reportDelivery({
      mode: 'web',
      error: err instanceof Error ? err.message : String(err),
      ...(urgent ? { urgent } : {}),
      ...toastFlag,
    });
    flags.onDeliveryOutcome?.('failed');
  }
}

export async function registerNotificationClick(
  handler: () => void,
): Promise<(() => Promise<void>) | undefined> {
  if (!isTauriMode()) return undefined;
  try {
    const mod = await loadModule();
    const listener = await mod.onAction(() => handler());
    return () => listener.unregister();
  } catch (err) {
    console.warn('[osNotification] onAction 不支持（桌面端常见），点击仅前置 app', err);
    return undefined;
  }
}
