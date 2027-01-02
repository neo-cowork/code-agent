import { useEffect, useRef } from 'react';
import type { AgentEventEnvelope } from '@shared/contract';
import type { TaskNotification } from '@shared/contract/backgroundTask';
import { BASH, RENDERER_POLLING } from '@shared/constants';
import { withAutomationPromptTimeoutHint } from '@shared/i18n/sessionTaskSlot';
import { useBackgroundTaskStore } from '../stores/backgroundTaskStore';
import { terminalFactFromAgentEvent } from '../stores/backgroundTaskTerminalPatch';
import { useSessionStore } from '../stores/sessionStore';
import { useMessageActionStore } from '../stores/messageActionStore';
import ipcService from '../services/ipcService';
import { hasNativeBridge } from '../api/transport';
import { createBackoffPoller } from '../utils/backoffPoller';
import { backgroundTaskLabel, backgroundTaskLabels } from '../utils/agentRoleLabel';
import { createLogger } from '../utils/logger';
import { isChatSendAccepted } from '../utils/chatSendState';
import { toast, useToastStore } from './useToast';
import { useI18n } from './useI18n';
import type { Language, Translations } from '../i18n';

const logger = createLogger('useBackgroundTaskSync');

interface UseBackgroundTaskSyncOptions {
  enabled?: boolean;
  pollInterval?: number;
}

function readTimeoutMinutes(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const record = payload as Record<string, unknown>;
  if (record.reason !== 'timeout') return null;
  const ms = typeof record.maxRuntimeMs === 'number' && record.maxRuntimeMs > 0
    ? record.maxRuntimeMs
    : BASH.BACKGROUND_MAX_RUNTIME;
  return Math.round(ms / 60_000);
}

function showTimeoutNotification(notification: TaskNotification, minutes: number, t: Translations): void {
  const { sessionId, taskId } = notification;
  const dedupeKey = `timeout:${sessionId}:${taskId}`;
  const clientMessageId = crypto.randomUUID();
  const show = () => {
    let used = false;
    const id = toast.error(t.chat.taskTimeoutNotice.replace('{minutes}', String(minutes)), {
      label: t.chat.taskTimeoutRerun,
      keepOpen: true,
      onClick: async () => {
        if (used) {
          logger.warn('Re-run skipped', { reason: 'already_clicked' });
          return;
        }
        if (useSessionStore.getState().currentSessionId !== sessionId) {
          logger.warn('Re-run skipped', { reason: 'wrong_session' });
          toast.info(t.chat.taskTimeoutRerunWrongSession, undefined, 'timeout-wrong-session', 'chat');
          return;
        }
        used = true;
        useToastStore.getState().removeToast(id);
        try {
          const delivery = await useMessageActionStore.getState().sendPrompt(t.chat.taskTimeoutRerunPrompt, {
            clientMessageId, sessionId,
          });
          if (delivery && isChatSendAccepted(delivery)) return;
          logger.warn('Re-run skipped', { reason: delivery === null ? 'no_sender' : 'send_failed' });
        } catch {
          logger.warn('Re-run skipped', { reason: 'send_threw' });
        }
        show();
      },
    }, 0, dedupeKey, 'chat');
  };
  show();
}

function shellTerminalNotificationCopy(notification: TaskNotification, t: Translations, language: Language): string | undefined {
  const { payload } = notification;
  if (typeof payload !== 'object' || payload === null) return undefined;
  const { source, status, label, durationMs, automationPromptLikely } = payload as Record<string, unknown>;
  if (source !== 'shell' && source !== 'pty') return undefined;
  const copy = t.backgroundPanel;
  const template = status === 'completed' ? copy.shellTaskFinished
    : status === 'failed' ? copy.shellTaskFailed
      : status === 'cancelled' ? copy.shellTaskStopped : undefined;
  if (!template) return undefined;
  let duration = '';
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
    const seconds = Math.floor(durationMs / 1000);
    const minutes = Math.floor(seconds / 60);
    const time = seconds === 0 ? copy.durationUnderSecond
      : seconds < 60 ? copy.durationSeconds.replace('{n}', String(seconds))
        : minutes < 60 ? copy.durationMinutes.replace('{n}', String(minutes))
          : copy.durationHours.replace('{n}', String(Math.floor(minutes / 60))).replace('{m}', String(minutes % 60));
    duration = copy.shellTaskDuration.replace('{time}', time);
  }
  const sessionTasks = useBackgroundTaskStore.getState().tasks.filter((task) => task.sessionId === notification.sessionId);
  const name = backgroundTaskLabels(sessionTasks, t).get(notification.taskId)
    ?? backgroundTaskLabel({ source, title: typeof label === 'string' ? label : '' }, t);
  const fields = { name, duration, reason: copy.shellCommandFailed };
  const message = template.replace(/\{(name|duration|reason)\}/g, (_match, key: keyof typeof fields) => fields[key]);
  return withAutomationPromptTimeoutHint(message, language, automationPromptLikely === true);
}

function showTaskNotification(
  notification: TaskNotification, t: Translations, language: Language, seenTimeouts: Set<string>,
): void {
  const timeoutMinutes = notification.type === 'task_failed' ? readTimeoutMinutes(notification.payload) : null;
  if (timeoutMinutes !== null) {
    if (seenTimeouts.has(notification.taskId)) return;
    seenTimeouts.add(notification.taskId);
    showTimeoutNotification(notification, timeoutMinutes, t);
    return;
  }
  const message = shellTerminalNotificationCopy(notification, t, language)
    ?? t.chat.taskNotificationWithLog.replace('{message}', () => notification.message);
  if (notification.type === 'task_failed') {
    toast.error(message);
    return;
  }
  if (notification.type === 'task_completed') {
    toast.success(message);
    return;
  }
  if (notification.type === 'task_cancelled' || notification.type === 'task_updated') {
    toast.info(message);
    return;
  }
  toast.warning(message);
}

export function useBackgroundTaskSync(options: UseBackgroundTaskSyncOptions = {}): void {
  const { t, language } = useI18n();
  const seenTimeouts = useRef(new Set<string>());
  const {
    enabled = true,
  } = options;
  const pollInterval = options.pollInterval ?? (
    hasNativeBridge()
      ? RENDERER_POLLING.BACKGROUND_TASK_FALLBACK
      : RENDERER_POLLING.BACKGROUND_TASK_BASE
  );
  const refreshTasks = useBackgroundTaskStore((state) => state.refreshTasks);
  const drainNotifications = useBackgroundTaskStore((state) => state.drainNotifications);
  const readRetryNonce = useBackgroundTaskStore((state) => state.readRetryNonce);
  const currentSessionId = useSessionStore((state) => state.currentSessionId);

  useEffect(() => {
    if (!enabled) return;

    let statusReadBlocked = false;
    let stopPoller: (() => void) | undefined;

    const sync = async () => {
      if (statusReadBlocked) return;
      await refreshTasks();
      if (!currentSessionId) return;
      const notifications = await drainNotifications(currentSessionId);
      notifications.forEach((notification) => showTaskNotification(notification, t, language, seenTimeouts.current));
    };

    const syncUntilReadFailure = async () => {
      try {
        await sync();
      } catch (error) {
        // A failed ledger read cannot prove that a task is still running.
        // Freeze the last known projection and wait for an explicit user retry.
        // 0 rows ≠ failure（C.11）：store 未置位 readFailure 说明手头无任务，
        // 轮询继续追平，不把空台账的一次读失败冻结成永久停摆。
        if (useBackgroundTaskStore.getState().readFailure) {
          statusReadBlocked = true;
          stopPoller?.();
        }
        throw error;
      }
    };

    let invalidationTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = ipcService.on('agent:event', (event: AgentEventEnvelope) => {
      // 停止备注，或台账推送上的终态。不等 listTasks：
      // 台账读失败会冻住轮询，停止键就会一直留着，直到刷新页面。
      // 正常完成的结果行不在这条事件流里，完成事实在 background_task_ledger_changed 上。
      const fact = terminalFactFromAgentEvent(event);
      if (fact) useBackgroundTaskStore.getState().noteTaskSettled(fact);
      if (event.type !== 'background_task_ledger_changed') return;
      // 宿主推了「台账变了」。冻住的轮询不能把这次推送丢掉，否则终态永远到不了页面。
      if (statusReadBlocked) statusReadBlocked = false;
      if (invalidationTimer !== null) clearTimeout(invalidationTimer);
      invalidationTimer = setTimeout(() => {
        invalidationTimer = null;
        void syncUntilReadFailure().catch((error) => {
          logger.warn('Background task push sync failed', { error });
        });
      }, RENDERER_POLLING.BACKGROUND_TASK_INVALIDATION_DEBOUNCE);
    });

    if (pollInterval <= 0) {
      void syncUntilReadFailure().catch((error) => {
        logger.warn('Initial background task sync failed', { error });
      });
    } else {
      // 推送负责及时刷新；轮询仅用于丢失推送后的追平。
      const poller = createBackoffPoller(syncUntilReadFailure, {
        baseInterval: pollInterval,
        maxInterval: RENDERER_POLLING.MAX_BACKOFF,
        factor: RENDERER_POLLING.BACKOFF_FACTOR,
        onError: (error) => logger.warn('Background task sync failing, backing off', { error }),
        onRecover: () => logger.info('Background task sync recovered'),
      });
      poller.start();
      stopPoller = poller.stop;
    }

    return () => {
      unsubscribe?.();
      stopPoller?.();
      if (invalidationTimer !== null) clearTimeout(invalidationTimer);
    };
  }, [currentSessionId, drainNotifications, enabled, language, pollInterval, readRetryNonce, refreshTasks, t]);
}
