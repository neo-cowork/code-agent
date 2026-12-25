import { useEffect, useRef } from 'react';
import { IPC_CHANNELS, IPC_DOMAINS, type NotificationShowEvent } from '@shared/ipc';
import { CRON_CONNECTOR_LOST } from '@shared/constants/cronErrors';
import type { ParkedApprovalInboxItem } from '@shared/contract/pendingApproval';
import { resolveUnattendedRunIdentity } from '@shared/unattendedRunIdentity';
import { useAppStore } from '../stores/appStore';
import { useSessionStore } from '../stores/sessionStore';
import { isSecondaryPageActive } from '../utils/secondaryPageActive';
import { useWorkbenchFocusStore } from '../stores/workbenchFocusStore';
import { useCronStore } from '../stores/cronStore';
import { useTaskNoticeStore } from '../stores/taskNoticeStore';
import { useBackgroundTaskStore } from '../stores/backgroundTaskStore';
import { isTaskTerminalStatus } from '../utils/agentActivity';
import { toast } from './useToast';
import { createMissedAlertQueue } from './missedAlertsOnReturn';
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

const MISSED_ALERT_TOAST_MS = 10_000;
const RECENT_EVENT_LIMIT = 50;

type ColdClickRoute = { sessionId?: string; jobId?: string; failure?: boolean };

function presentId(value: string | undefined): string | undefined {
  return value ? value : undefined;
}

// 重启后内存里没有这条通知。壳只能带回写进系统通知的会话、任务和失败标记。
// 失败不能标成 urgent：那条路是待审批，会把失败会话送去「运行记录」。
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
    // 原生点击读「最近一条」事件；toast 动作必须绑定自己那条，否则连续两条失败时点 A 会开 B。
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
      // The native notification is a consent boundary only for login-wall stops;
      // other cron notifications must never grant browser pass-through.
      const siteOrigin = event && cronLoginWallSiteOriginFromNotification(event);
      if (siteOrigin) openCronLoginWallSite(siteOrigin, event?.jobId);
      const sessionId = event?.sessionId;
      if (sessionId) onOpenSessionRef.current(sessionId);
      // 无会话失败没有本地会话可跳：点击落 Cron Center 并选中该任务，详情里就是
      // 这句人话和「立即重跑/重新启用」——不然这次点击只是把 app 带到前台。
      // 两类：云端调度器不可用（报文分类 cloud_unavailable）与最终停用（jobId、无 code，
      // 停用执行可能根本没有 session，如云端 run）；登录墙走上面的同意路径，不落这里。
      const cronCenterJobId = sessionId || siteOrigin
        ? undefined
        : cronFailureCloudDownJobId(event) ?? event?.jobId;
      if (cronCenterJobId) {
        useCronStore.getState().selectJob(cronCenterJobId);
        useAppStore.getState().setShowCronCenter(true);
      }
    };
    // 点击路由：接收端契约是壳发 `notification-clicked {id}`（id = NotificationShowEvent.id）。
    // macOS app bundle 的 UNC 委托发该事件；旧 onAction 仍供 legacy 路径使用。
    // 按通知类型落点，且每个 id 只处理一次。会话/jobId/登录墙落点全在 openForEvent
    // （含「无会话仅 jobId → Center」）；这里只补本单独有的一步：needs-input 且有待审批
    // 卡时落「自动化」→「运行记录」。
    const routeClick = async (event: NotificationShowEvent) => {
      const needsInput = event.urgent === true && event.failure !== true;
      if (needsInput && event.sessionId) {
        // 用户发起的会话、专家首次见面、以及专家主动巡检唤醒的审批都可在原对话处理，点击直接回该对话。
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
        // 定时/后台运行的待审批卡在「自动化」→「运行记录」；有 pending 项就打开该页。
        let parked: ParkedApprovalInboxItem | undefined;
        try {
          const items = await sessionAutomationClient.listParkedApprovals();
          parked = items?.find((i) => i.sessionId === event.sessionId && i.status === 'pending');
        } catch (err) {
          console.warn('[useCronOsNotification] listParkedApprovals failed, falling back to session', err);
        }
        // A cold notification click can arrive before the session list has loaded.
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
    // 旧 onAction 路径：优先用最近事件的 id 过同一道去重，没有就退回最近事件。
    const openFromNotification = () => {
      const last = lastEventRef.current;
      if (last && !claimClick(last.id)) return;
      void (last ? routeClick(last) : Promise.resolve(openForEvent(null)));
    };
    const isViewingSession = (event: NotificationShowEvent): boolean => event.urgent === true
      && event.failure !== true
      && !!event.sessionId
      && !isSecondaryPageActive(useAppStore.getState())
      // 专注模式收起聊天列，审批卡不在屏幕上（App.tsx 只在 !workbenchFocusActive
      // 时渲染聊天列，且右栏不可见时 store 会被复位）——不能算「正看着该会话」。
      && !useWorkbenchFocusStore.getState().workbenchFocused
      && useSessionStore.getState().currentSessionId === event.sessionId;
    const hasLiveBackgroundTasks = (sessionId: string | undefined): boolean => Boolean(
      sessionId
      && useBackgroundTaskStore.getState().tasks.some(
        (task) => task.sessionId === sessionId && !isTaskTerminalStatus(task.status),
      ),
    );
    const postBanner = (event: NotificationShowEvent, notice: { title: string; body: string }) => {
      void postOsNotification(notice, {
        id: event.id,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        ...(event.jobId ? { jobId: event.jobId } : {}),
        urgent: event.urgent === true,
        failure: event.failure === true,
        viewingSession: isViewingSession(event),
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
              id: event.id, sessionId: event.sessionId, title: task.title, duration: task.duration,
              open: () => onOpenSessionRef.current(event.sessionId),
            });
          },
        } : {}),
        onOpen: () => { void routeClick(event); },
        openLabel: copyRef.current.failureToastView,
      });
    };
    const translate = (event: NotificationShowEvent) => translateCronOsNotification(
      event,
      copyRef.current,
      useAppStore.getState().language,
    );
    // 同会话一阵审批折成一条：标题显示总数，正文「等你确认：A、B、C，还有 N 项」；
    // id 与点击落点沿用第一条，撤回等所有折进来的键都撤完才撤这条横幅。
    const needsInputFold = createNeedsInputBannerFold((events) => {
      const [first] = events;
      if (events.length === 1) {
        postBanner(first, translate(first));
        return;
      }
      const language = useAppStore.getState().language;
      const actions = new Set<string>();
      for (const item of events) {
        const label = resolveToolUserLabel(item.tool, language);
        if (label) actions.add(label);
        if (actions.size === 3) break;
      }
      const text = getNeedsInputNativeFallbackText(language);
      postBanner(first, {
        title: text.groupedTitle(events.length),
        body: text.multiple(events.length, [...actions]),
      });
    });
    const clickById = async (id: string, route?: ColdClickRoute) => {
      const remembered = needsInputFold.eventForClick(id) ?? recentEventsRef.current.get(id);
      const event = remembered ?? coldClickEvent(id, route);
      if (!event) {
        console.warn('[useCronOsNotification] notification-clicked: unknown notification id', id);
        return;
      }
      if (!claimClick(id)) return;
      if (!remembered && event.failure) {
        // A deleted session would otherwise open an empty chat.
        if (event.sessionId) {
          try {
            const session = await ipcService.invokeDomain(IPC_DOMAINS.SESSION, 'load', { sessionId: event.sessionId });
            if (session === null) event.sessionId = '';
          } catch (err) {
            // Desktop loadSession throws for a missing session where web returns null.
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
    // NEO-033：任务结束/取消/失败或审批已裁决时，撤下该会话残留的待审批兜底通知与离线提醒队列，
    // 防止切到其他会话后仍显示已结束任务的「需要授权」浮层。
    const unsubscribeAgentTerminal = ipcService.on('agent:event', (event: { type?: string; sessionId?: string; data?: unknown }) => {
      const eventSessionId = event?.sessionId;
      if (!eventSessionId) return;
      if (event.type === 'agent_complete' || event.type === 'agent_cancelled' || event.type === 'error') {
        missedRef.current.removeNeedsInputForSession(eventSessionId);
        retractNeedsInputFallbackToastsForSession?.(eventSessionId);
        return;
      }
      if (event.type === 'permission_request' && event.data && typeof event.data === 'object' && (event.data as { resolved?: boolean }).resolved === true) {
        missedRef.current.removeNeedsInputForSession(eventSessionId);
        retractNeedsInputFallbackToastsForSession?.(eventSessionId);
      }
    });
    const unsubscribePermissionSync = ipcService.on(
      IPC_CHANNELS.PERMISSION_SYNC,
      (payload: { sessionId?: string; request?: { resolved?: boolean } }) => {
        if (payload?.sessionId && payload.request?.resolved === true) {
          missedRef.current.removeNeedsInputForSession(payload.sessionId);
          retractNeedsInputFallbackToastsForSession?.(payload.sessionId);
        }
      },
    );
    const unsubscribe = ipcService.on(
      IPC_CHANNELS.NOTIFICATION_SHOW,
      (event: NotificationShowEvent) => {
        // 审批已裁决的撤回：从「离开期间的提醒」队列移掉对应条目，并通知桌面壳撤下已送达横幅；
        // 不弹 OS 通知、不作点击目标（retract 本身没有任何用户可见动作）。
        if (event.retract) {
          missedRef.current.remove(event.dedupeKey);
          const recentMatches: NotificationShowEvent[] = [];
          if (event.dedupeKey) {
            for (const recentEvent of recentEventsRef.current.values()) {
              if (recentEvent.dedupeKey === event.dedupeKey) {
                recentMatches.push(recentEvent);
              }
            }
          }
          const { ids: retractIds, folded } = needsInputFold.retract(event.dedupeKey, recentMatches);
          for (const id of retractIds) {
            void retractOsNotification(id);
          }
          reportNotificationHandled({
            mode: 'renderer-early-return',
            reason: 'retract',
            dispatched: false,
            dedupeKey: event.dedupeKey,
            ...(retractIds.length > 0 ? { retractedIds: retractIds } : folded ? { retractFolded: true } : { retractIdNotFound: true }),
          });
          return;
        }
        // 预算窗口折起弹窗时单独送达的未读标记：只供侧栏圆点，不弹 OS 通知、不作点击目标。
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
        // A pending decision in a different session still needs attention on return.
        // The queue removes retracted requests and filters the visible session on flush.
        if (event.chatNotice?.kind !== 'failed') missedRef.current.record(event, windowAttended());
        // 带 dedupeKey 的审批且此刻横幅不会被「正看着该会话」压掉：按会话攒一个折叠窗再发。
        // 无键的 urgent（设计/画布确认、提问等）不是审批、也撤不回，照旧立刻单发。
        const needsInput = event.urgent === true && event.failure !== true && !!event.dedupeKey;
        if (needsInput && event.sessionId && !(isViewingSession(event) && windowAttended())) {
          needsInputFold.add(event);
          return;
        }
        postBanner(event, translate(event));
      },
    );
    // 回到前台：把离开期间攒下的 urgent 提醒合成一条可点的 toast（侧栏红点由 Sidebar 另管）。
    const flushMissed = () => {
      if (!windowAttended()) return;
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
    window.addEventListener('focus', flushMissed);
    document.addEventListener('visibilitychange', flushMissed);
    let disposed = false;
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
      document.removeEventListener('visibilitychange', flushMissed);
      unsubscribe?.();
      unsubscribeAgentTerminal?.();
      unsubscribePermissionSync?.();
      needsInputFold.dispose();
      void unregister?.();
    };
  }, []);
}
