import { useEffect, useRef } from 'react';
import { IPC_CHANNELS, IPC_DOMAINS, type NotificationShowEvent } from '@shared/ipc';
import { CRON_CONNECTOR_LOST } from '@shared/constants/cronErrors';
import type { ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import { resolveUnattendedRunIdentity } from '@shared/unattendedRunIdentity';
import { isMeetingReminderNotificationTitle } from '@shared/i18n/meetingReminderNotification';
import { isTerminalAgentError } from '@shared/utils/agentErrorClassification';
import { selectPermissionsAfterForegroundEnd, useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { isSecondaryPageActive } from '../utils/secondaryPageActive';
import { useWorkbenchFocusStore } from '../stores/workbenchFocusStore';
import { useCronStore } from '../stores/cronStore';
import { useTaskNoticeStore } from '../stores/taskNoticeStore';
import { useBackgroundTaskStore } from '../stores/backgroundTaskStore';
import { useMeetingReminderNoticeStore } from '../stores/meetingReminderNoticeStore';
import { isTaskTerminalStatus } from '../utils/agentActivity';
import { SHORT_FEEDBACK_TOAST_MS } from '../components/toastReserve';
import { toast } from './useToast';
import {
  createMissedAlertQueue,
  createOsPendingNotificationTracker,
  type OsPendingBannerCommand,
} from './missedAlertsOnReturn';
import ipcService from '../services/ipcService';
import {
  cronFailureCloudDownJobId,
  translateCronOsNotification,
} from '../components/features/cron/cronFailureNotice';
import {
  cronLoginWallSiteOriginFromNotification,
  openCronLoginWallSite,
} from '../components/features/cron/cronLoginWallNotice';
import {
  postOsNotification,
  registerNotificationClick,
  reportNotificationHandled,
  retractNeedsInputFallbackToastsForSession,
  retractOsNotification,
  type PostDeliveryOutcome,
} from '../utils/osNotification';
import { notificationToastText } from '../utils/notificationToastText';
import { sessionAutomationClient } from '../services/sessionAutomationClient';
import { listenTauriEvent } from '../services/tauriPluginFacade';
import { isTauriMode } from '../utils/platform';
import { deferRendererReadyUntil } from '../utils/rendererReady';
import { interpolatePlural } from '../i18n/interpolate';
import { getNeedsInputNativeFallbackText } from '@shared/i18n/needsInputNativeFallback';
import { resolveToolUserLabel } from '@shared/utils/toolUserLabel';
import { createNeedsInputBannerFold } from './needsInputBannerFold';

const MISSED_ALERT_TOAST_MS = SHORT_FEEDBACK_TOAST_MS;
const RECENT_EVENT_LIMIT = 50;

type ColdClickRoute = { sessionId?: string; jobId?: string; failure?: boolean };

function presentId(value: string | undefined): string | undefined {
  return value ? value : undefined;
}

function extractResolvedRequestId(request: unknown): string | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const candidate = request as { id?: unknown; requestId?: unknown };
  if (typeof candidate.id === 'string' && candidate.id.trim()) return candidate.id;
  if (typeof candidate.requestId === 'string' && candidate.requestId.trim()) return candidate.requestId;
  return undefined;
}

function isMeetingReminderEvent(event: NotificationShowEvent): boolean {
  if (event.meetingReminder) return true;
  if (event.failure === true || event.sessionId || event.jobId || event.urgent !== true) return false;
  return isMeetingReminderNotificationTitle(event.title);
}

function coldClickEvent(id: string, route: ColdClickRoute | undefined): NotificationShowEvent | undefined {
  const sessionId = presentId(route?.sessionId);
  const jobId = presentId(route?.jobId);
  if (route?.failure === true) {
    return {
      id,
      title: '',
      body: '',
      sessionId: sessionId ?? '',
      ...(jobId ? { jobId } : {}),
      failure: true,
    };
  }
  if (!sessionId) return undefined;
  return { id, title: '', body: '', sessionId, urgent: true };
}

function windowAttended(): boolean {
  return document.hasFocus() && !document.hidden;
}

type CronNotificationCopy = Parameters<typeof translateCronOsNotification>[1];

export function useCronOsNotification(
  copy: CronNotificationCopy,
  onOpenSession: (sessionId: string) => void,
): void {
  const copyRef = useRef(copy);
  const onOpenSessionRef = useRef(onOpenSession);
  copyRef.current = copy;
  onOpenSessionRef.current = onOpenSession;
  const lastEventRef = useRef<NotificationShowEvent | null>(null);
  const recentEventsRef = useRef(new Map<string, NotificationShowEvent>());
  const handledClicksRef = useRef(new Set<string>());
  const missedRef = useRef(createMissedAlertQueue());

  useEffect(() => {
    const openForEvent = (event: NotificationShowEvent | null) => {
      if (event?.sessionIds) {
        const sessionIds = [...new Set(event.sessionIds.filter(Boolean))];
        if (sessionIds.length === 1) {
          onOpenSessionRef.current(sessionIds[0]);
        } else if (sessionIds.length > 1) {
          useAppStore.getState().setSidebarCollapsed(false);
          const newestSessionId = sessionIds.at(-1);
          const { markSessionUnread } = useSessionStore.getState();
          for (const sessionId of sessionIds.slice(0, -1)) markSessionUnread(sessionId, { includeCurrent: true });
          if (newestSessionId) onOpenSessionRef.current(newestSessionId);
        }
        return;
      }
      if (event?.code === CRON_CONNECTOR_LOST) {
        const app = useAppStore.getState();
        if (event.connectorId) {
          app.openCapabilitySettingsTarget({ kind: 'connector', id: event.connectorId, source: 'cron-connector-lost' });
        } else {
          console.warn('[useCronOsNotification] connector-lost notification without connectorId; opening Connectors page');
          app.openCapabilityHub('connectors');
        }
        return;
      }
      if (event?.failureKind === 'project_trust' && event.jobId) {
        const cron = useCronStore.getState();
        if (cron.isEditorOpen) cron.closeEditor();
        cron.selectJob(event.jobId);
        useAppStore.getState().openCronCenterJobDetail(event.jobId, event.sessionId);
        return;
      }
      const siteOrigin = event && cronLoginWallSiteOriginFromNotification(event);
      if (siteOrigin) openCronLoginWallSite(siteOrigin, event?.jobId);
      const sessionId = event?.sessionId;
      if (sessionId) onOpenSessionRef.current(sessionId);
      const cronCenterJobId = sessionId || siteOrigin
        ? undefined
        : cronFailureCloudDownJobId(event) ?? event?.jobId;
      if (cronCenterJobId) {
        useCronStore.getState().selectJob(cronCenterJobId);
        useAppStore.getState().setShowCronCenter(true);
      }
    };
    const routeClick = async (event: NotificationShowEvent) => {
      const needsInput = event.urgent === true && event.failure !== true;
      if (needsInput && event.sessionId) {
        const session = useSessionStore.getState().sessions?.find((s) => s.id === event.sessionId);
        const kind = session?.origin?.kind;
        if (session && (
          session.origin?.metadata?.trigger === 'first_wake'
          || resolveUnattendedRunIdentity(session)?.kind === 'role_wake'
          || (kind !== 'cron' && kind !== 'heartbeat')
        )) {
          onOpenSessionRef.current(event.sessionId);
          return;
        }
        let parked: ParkedApprovalInboxItem | undefined;
        try {
          const items = await sessionAutomationClient.listParkedApprovals();
          parked = items?.find((i) => i.sessionId === event.sessionId && i.status === 'pending');
        } catch (err) {
          console.warn('[useCronOsNotification] listParkedApprovals failed, falling back to session', err);
        }
        if (parked && !parked.startedByFirstWake && !parked.startedByRoleWake) useAppStore.getState().openCronCenterRuns();
        else onOpenSessionRef.current(event.sessionId);
        return;
      }
      openForEvent(event);
    };
    const claimClick = (id: string): boolean => {
      const handled = handledClicksRef.current;
      if (handled.has(id)) return false;
      handled.add(id);
      if (handled.size > RECENT_EVENT_LIMIT * 2) handled.delete(handled.values().next().value as string);
      return true;
    };
    const releaseClickForRepush = (id: string): void => {
      handledClicksRef.current.delete(id);
    };
    const isViewingSession = (event: NotificationShowEvent): boolean => event.urgent === true
      && event.failure !== true
      && !!event.sessionId
      && !isSecondaryPageActive(useAppStore.getState())
      && !useWorkbenchFocusStore.getState().workbenchFocused
      && useSessionStore.getState().currentSessionId === event.sessionId;
    const hasLiveBackgroundTasks = (sessionId: string | undefined): boolean => Boolean(
      sessionId
      && useBackgroundTaskStore.getState().tasks.some(
        (task) => task.sessionId === sessionId && !isTaskTerminalStatus(task.status),
      ),
    );
    const translate = (event: NotificationShowEvent) => translateCronOsNotification(
      event,
      copyRef.current,
      useAppStore.getState().language,
    );
    const postBanner = (
      event: NotificationShowEvent,
      notice: { title: string; body: string },
      overrideId?: string,
      onDeliveryOutcome?: (outcome: PostDeliveryOutcome) => void,
      pendingKeys?: readonly string[],
      isStale?: () => boolean,
      requireBackground?: boolean,
    ) => {
      const effectiveId = overrideId ?? event.id;
      void postOsNotification(notice, {
        id: effectiveId,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        ...(event.jobId ? { jobId: event.jobId } : {}),
        urgent: event.urgent === true,
        failure: event.failure === true,
        viewingSession: isViewingSession(event),
        ...(requireBackground ? { requireBackground: true } : {}),
        isStale: isStale ?? (() => disposed),
        ...(event.meetingReminder
          ? {
              meetingReminder: true,
              meetingId: event.meetingReminder.id,
              ...(event.meetingReminder.startAtMs !== undefined ? { meetingStartAtMs: event.meetingReminder.startAtMs } : {}),
            }
          : {}),
        ...(onDeliveryOutcome ? { onDeliveryOutcome, pendingApproval: true, ...(pendingKeys ? { pendingKeys } : {}) } : {}),
        ...(event.chatNotice ? {
          chatNotice: true,
          onForeground: () => {
            const task = event.chatNotice;
            if (task?.kind !== 'completed' || !event.sessionId
              || isSecondaryPageActive(useAppStore.getState())
              || useWorkbenchFocusStore.getState().workbenchFocused
              || useSessionStore.getState().currentSessionId === event.sessionId
              || hasLiveBackgroundTasks(event.sessionId)) return;
            useTaskNoticeStore.getState().complete({
              id: effectiveId, sessionId: event.sessionId, title: task.title, duration: task.duration,
              open: () => onOpenSessionRef.current(event.sessionId),
            });
          },
        } : {}),
        onOpen: () => { void routeClick(event); },
        openLabel: copyRef.current.failureToastView,
      });
    };

    const osPendingTracker = createOsPendingNotificationTracker();
    const inFlightBannerSeq = new Map<string, number>();
    const backgroundSyncWhileInFlight = new Set<string>();
    let syncPendingOnBackgroundRef: ((forceCheckFocus?: boolean, onlyBannerId?: string) => void) | null = null;
    let disposed = false;

    const formatPendingNotice = (events: readonly NotificationShowEvent[]): { title: string; body: string } => {
      const [first] = events;
      if (events.length === 1) {
        return translate(first);
      }
      const language = useAppStore.getState().language;
      const actions = new Set<string>();
      for (const item of events) {
        const label = resolveToolUserLabel(item.tool, language);
        if (label) actions.add(label);
        if (actions.size === 3) break;
      }
      const text = getNeedsInputNativeFallbackText(language);
      return {
        title: text.groupedTitle(events.length),
        body: text.multiple(events.length, [...actions]),
      };
    };

    const executePendingCommand = (cmd: OsPendingBannerCommand | null): void => {
      if (!cmd) return;
      if (cmd.kind === 'retract') {
        inFlightBannerSeq.delete(cmd.bannerId);
        backgroundSyncWhileInFlight.delete(cmd.bannerId);
        void retractOsNotification(cmd.bannerId);
        return;
      }
      const anchor = cmd.events[0];
      if (!anchor) return;
      const pendingKeys = cmd.events.map((item) => item.dedupeKey ?? item.id);
      // 交由 postOsNotification 作为焦点单一真源（macOS Tauri 经 readWindowFocus() 核验原生窗口焦点，
      // 避免 WKWebView document.hasFocus() 假聚焦残留导致切去 Finder 时误压制或跳过合并/重推）。
      // 仅在原生通知实际投递成功（outcome === 'dispatched'）时才更新 deliveredCount 并释放点击去重锁；
      // 若 suppressed / unsupported-update / failed，保持 deliveredCount=null（允许下次 blur 重试）并保留旧点击去重锁。
      const { bannerId, count, deliverySeq } = cmd;
      inFlightBannerSeq.set(bannerId, deliverySeq);
      backgroundSyncWhileInFlight.delete(bannerId);
      const isCommandStale = () => (
        disposed
        || inFlightBannerSeq.get(bannerId) !== deliverySeq
        || !osPendingTracker.hasActiveBannerId(bannerId)
      );
      postBanner(anchor, formatPendingNotice(cmd.events), bannerId, (outcome) => {
        if (disposed) return;
        const isLatestInFlight = inFlightBannerSeq.get(bannerId) === deliverySeq;
        if (isLatestInFlight) inFlightBannerSeq.delete(bannerId);
        const retryBackground = isLatestInFlight && backgroundSyncWhileInFlight.delete(bannerId);
        if (outcome === 'stale') return;
        if (outcome === 'dispatched') {
          if (osPendingTracker.markDelivered(bannerId, count, deliverySeq)) {
            releaseClickForRepush(bannerId);
          }
          return;
        }
        osPendingTracker.markDeliverySuppressed(bannerId, deliverySeq);
        // 等待原生焦点核验期间若收到 blur/hidden，立刻补发一次后台重推（交由原生 readWindowFocus 裁决，
        // 避免 WKWebView 残留 document.hasFocus()=true 拦死补推；retryBackground 为一次性标记不会循环）。
        if (outcome === 'suppressed' && retryBackground) {
          syncPendingOnBackgroundRef?.(true, bannerId);
        }
      }, pendingKeys, isCommandStale, cmd.reason === 'repush-on-background');
    };

    const openFromNotification = () => {
      const last = lastEventRef.current;
      if (last) {
        osPendingTracker.onBannerClicked(last.id);
        if (!claimClick(last.id)) return;
      }
      void (last ? routeClick(last) : Promise.resolve(openForEvent(null)));
    };

    const needsInputFold = createNeedsInputBannerFold((events) => {
      const cmd = osPendingTracker.registerBatch(events);
      executePendingCommand(cmd);
    });

    const clickById = async (id: string, route?: ColdClickRoute) => {
      osPendingTracker.onBannerClicked(id);
      const remembered = osPendingTracker.eventForClick(id)
        ?? needsInputFold.eventForClick(id)
        ?? recentEventsRef.current.get(id);
      const event = remembered ?? coldClickEvent(id, route);
      if (!event) {
        console.warn('[useCronOsNotification] notification-clicked: unknown notification id', id);
        return;
      }
      if (!claimClick(id)) return;
      if (!remembered && event.failure) {
        if (event.sessionId) {
          try {
            const session = await ipcService.invokeDomain(IPC_DOMAINS.SESSION, 'load', { sessionId: event.sessionId });
            if (session === null) event.sessionId = '';
          } catch (err) {
            if (err instanceof Error && err.message === `Session ${event.sessionId} not found`) {
              event.sessionId = '';
            } else {
              console.warn('[useCronOsNotification] failure click: session load failed', err);
            }
          }
          if (disposed) return;
        }
        if (!event.sessionId && !event.jobId) {
          console.warn('[useCronOsNotification] failure click: no session or job', id);
          return;
        }
      }
      await routeClick(event);
    };

    const clearSessionPendingNeedsInput = (eventSessionId: string) => {
      const remaining = selectPermissionsAfterForegroundEnd(useAppStore.getState(), eventSessionId);
      const keep = new Set((remaining.queuedPermissionRequests[eventSessionId] ?? []).map((request) => request.id));
      if (remaining.pendingPermissionRequest && (remaining.pendingPermissionSessionId ?? 'global') === eventSessionId) {
        keep.add(remaining.pendingPermissionRequest.id);
      }
      missedRef.current.removeNeedsInputForSession(eventSessionId, keep);
      needsInputFold.clearSession(eventSessionId, keep);
      if (!keep.size) retractNeedsInputFallbackToastsForSession?.(eventSessionId);
      const cmd = osPendingTracker.resolveSession(eventSessionId, keep);
      executePendingCommand(cmd);
    };

    /** 单条审批已裁决（带具体 requestId）：只扣减这一条，保留同会话其余未决项（4→3→2→1→0）。 */
    const resolveSinglePendingNeedsInput = (eventSessionId: string, requestId: string) => {
      missedRef.current.remove(requestId);
      needsInputFold.retract(requestId, []);
      const { command } = osPendingTracker.resolve(requestId);
      if (command) executePendingCommand(command);
      if (osPendingTracker.getPendingCount(eventSessionId) === 0) {
        retractNeedsInputFallbackToastsForSession?.(eventSessionId);
      }
    };

    const unsubscribeAgentTerminal = ipcService.on('agent:event', (event: { type?: string; sessionId?: string; data?: unknown }) => {
      const eventSessionId = event?.sessionId;
      if (!eventSessionId) return;
      if (event.type === 'error' && !isTerminalAgentError(event.data)) return;
      if (event.type === 'agent_complete' || event.type === 'agent_cancelled' || event.type === 'error') {
        clearSessionPendingNeedsInput(eventSessionId);
        return;
      }
      if (event.type === 'permission_request' && event.data && typeof event.data === 'object' && (event.data as { resolved?: boolean }).resolved === true) {
        const requestId = extractResolvedRequestId(event.data);
        if (requestId) resolveSinglePendingNeedsInput(eventSessionId, requestId);
        else clearSessionPendingNeedsInput(eventSessionId);
      }
    });
    const unsubscribePermissionSync = ipcService.on(
      IPC_CHANNELS.PERMISSION_SYNC,
      (payload: { sessionId?: string; request?: { id?: string; requestId?: string; resolved?: boolean } }) => {
        if (payload?.sessionId && payload.request?.resolved === true) {
          const requestId = extractResolvedRequestId(payload.request);
          if (requestId) resolveSinglePendingNeedsInput(payload.sessionId, requestId);
          else clearSessionPendingNeedsInput(payload.sessionId);
        }
      },
    );
    const unsubscribe = ipcService.on(
      IPC_CHANNELS.NOTIFICATION_SHOW,
      (event: NotificationShowEvent) => {
        if (event.retract) {
          missedRef.current.remove(event.dedupeKey);
          const pendingResult = osPendingTracker.resolve(event.dedupeKey);
          if (pendingResult.command) {
            // 同步清理折叠器中的旧键引用，防止残留。
            needsInputFold.retract(event.dedupeKey, []);
            executePendingCommand(pendingResult.command);
            if (pendingResult.command.kind === 'retract') {
              reportNotificationHandled({
                mode: 'renderer-early-return',
                reason: 'retract',
                dispatched: false,
                dedupeKey: event.dedupeKey,
                retractedIds: [pendingResult.command.bannerId],
              });
            } else {
              reportNotificationHandled({
                mode: 'renderer-early-return',
                reason: 'retract',
                dispatched: false,
                dedupeKey: event.dedupeKey,
                retractFolded: true,
              });
            }
            return;
          }
          if (pendingResult.tracked) {
            needsInputFold.retract(event.dedupeKey, []);
            reportNotificationHandled({
              mode: 'renderer-early-return',
              reason: 'retract',
              dispatched: false,
              dedupeKey: event.dedupeKey,
              retractFolded: true,
            });
            return;
          }

          const recentMatches: NotificationShowEvent[] = [];
          if (event.dedupeKey) {
            for (const recentEvent of recentEventsRef.current.values()) {
              if (recentEvent.dedupeKey === event.dedupeKey) {
                recentMatches.push(recentEvent);
              }
            }
          }
          const { ids: retractIds, folded } = needsInputFold.retract(event.dedupeKey, recentMatches);
          // 兜底拦截：绝不允许撤回任何仍对应 pendingCount > 0 的活跃合并横幅 bannerId。
          const safeRetractIds = retractIds.filter((id) => !osPendingTracker.hasActiveBannerId(id));
          const blockedActiveBanner = safeRetractIds.length < retractIds.length;
          for (const id of safeRetractIds) {
            void retractOsNotification(id);
          }
          reportNotificationHandled({
            mode: 'renderer-early-return',
            reason: 'retract',
            dispatched: false,
            dedupeKey: event.dedupeKey,
            ...(safeRetractIds.length > 0
              ? { retractedIds: safeRetractIds }
              : (folded || blockedActiveBanner)
                ? { retractFolded: true }
                : { retractIdNotFound: true }),
          });
          return;
        }
        if (event.dedupeKey) osPendingTracker.unmarkSettled(event.dedupeKey);
        if (event.attentionOnly) {
          reportNotificationHandled({ mode: 'renderer-early-return', reason: 'attention-only', dispatched: false });
          return;
        }
        if (event.chatNotice?.kind === 'completed' && hasLiveBackgroundTasks(event.sessionId)) {
          reportNotificationHandled({ mode: 'renderer-early-return', reason: 'background-tasks-active', dispatched: false });
          return;
        }
        lastEventRef.current = event;
        const recent = recentEventsRef.current;
        recent.delete(event.id);
        recent.set(event.id, event);
        if (recent.size > RECENT_EVENT_LIMIT) recent.delete(recent.keys().next().value as string);
        const attended = windowAttended();
        // 会议提醒无论前台回落还是后台回归均走独立 MeetingReminderSlot，绝不进普通短反馈 Toast 队列。
        if (isMeetingReminderEvent(event)) {
          postBanner(event, translate(event));
          return;
        }
        if (event.chatNotice?.kind !== 'failed') missedRef.current.record(event, attended);
        const needsInput = event.urgent === true && event.failure !== true && !!event.dedupeKey;
        if (needsInput && event.sessionId) {
          if (osPendingTracker.hasActiveBannerForSession(event.sessionId)) {
            executePendingCommand(osPendingTracker.registerBatch([event]));
            return;
          }
          needsInputFold.add(event);
          return;
        }
        postBanner(event, translate(event));
      },
    );
    const flushMissed = () => {
      if (!windowAttended()) return;
      useMeetingReminderNoticeStore.getState().onReturn();
      const spec = missedRef.current.flush(useSessionStore.getState().currentSessionId);
      if (!spec) return;
      const c = copyRef.current;
      const notice = translateCronOsNotification(spec.latest, c, useAppStore.getState().language);
      const message = spec.count > 1
        ? interpolatePlural(c.missedAlertsMerged, spec.count)
        : notificationToastText(notice.title, notice.body);
      const action = { label: c.failureToastView, onClick: () => { void routeClick(spec.latest); } };
      if (spec.type === 'error') toast.error(message, action, MISSED_ALERT_TOAST_MS);
      else toast.warning(message, action, MISSED_ALERT_TOAST_MS);
    };
    const syncPendingOnBackground = (forceCheckFocus = false, onlyBannerId?: string) => {
      if (!forceCheckFocus && windowAttended()) return;
      // 仅真实窗口 blur / visibilitychange 事件（onlyBannerId 未指定）才标记当前在途横幅待补查；
      // 单个横幅的内部补查（onlyBannerId 指定）绝不重标其他在途横幅，防止多会话并发假 blur 互相续命循环。
      if (onlyBannerId === undefined) {
        for (const bannerId of inFlightBannerSeq.keys()) {
          backgroundSyncWhileInFlight.add(bannerId);
        }
      }
      for (const cmd of osPendingTracker.onAppBackground(onlyBannerId)) {
        backgroundSyncWhileInFlight.delete(cmd.bannerId);
        executePendingCommand(cmd);
      }
    };
    syncPendingOnBackgroundRef = syncPendingOnBackground;
    const handleWindowBlur = () => {
      // macOS WKWebView 切去 Finder 触发 blur 时 document.hasFocus() 可能仍残留 true，
      // 必须交由 postOsNotification 内的原生 readWindowFocus() 裁决，不能同步短路。
      syncPendingOnBackground(true);
    };
    const handleVisibilityChange = () => {
      if (document.hidden) syncPendingOnBackground(true);
      else if (windowAttended()) flushMissed();
      else syncPendingOnBackground(true);
    };
    window.addEventListener('focus', flushMissed);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    let unregister: (() => Promise<void>) | undefined;
    void registerNotificationClick(openFromNotification).then((cleanup) => {
      if (disposed) {
        void cleanup?.();
      } else {
        unregister = cleanup;
      }
    });
    let unlistenClick: (() => void) | undefined;
    if (isTauriMode()) {
      const listenerReady = listenTauriEvent<{ id: string; sessionId?: string; jobId?: string; failure?: boolean }>('notification-clicked', (e) => {
        const id = e?.payload?.id;
        if (typeof id !== 'string') return;
        const payload = e.payload;
        void clickById(id, {
          sessionId: typeof payload.sessionId === 'string' ? payload.sessionId : undefined,
          jobId: typeof payload.jobId === 'string' ? payload.jobId : undefined,
          failure: payload.failure === true,
        });
      }).then((fn) => {
        if (disposed) fn();
        else unlistenClick = fn;
      }).catch((err) => {
        console.warn('[useCronOsNotification] notification-clicked listen failed', err);
      });
      deferRendererReadyUntil(listenerReady);
    }
    return () => {
      disposed = true;
      unlistenClick?.();
      window.removeEventListener('focus', flushMissed);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubscribe?.();
      unsubscribeAgentTerminal?.();
      unsubscribePermissionSync?.();
      needsInputFold.dispose();
      osPendingTracker.clear();
      useMeetingReminderNoticeStore.getState().clear();
      void unregister?.();
    };
  }, []);
}
