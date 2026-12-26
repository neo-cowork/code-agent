import { SUBAGENT_COMPLETION_NOTIFICATIONS } from '../../shared/constants';
import { truncateAtWordBoundary } from '../utils/truncate';
import type { MessageMetadata } from '../../shared/contract';
import { getAgentErrorMessage } from '../../shared/utils/agentErrorClassification';
import { RunSessionConflictError } from '../runtime/runRegistry';
import { classifyError } from '../model/errorClassifier';
import { createLogger } from '../services/infra/logger';
import { formatSystemReminderForCompletions, type SubagentCompletionRecord } from './subagentCompletionNotification';
import { isSessionNotAccessibleError } from '../services/commandCenter/sessionAccessRetry';
import { withBackgroundCompletionWake } from '../task/backgroundCompletionWakeScope';
import { settleWakeCompletionNotice } from '../task/backgroundWakeCompletionNotice';
import { taskNoticeMark } from '../services/infra/taskNoticeMarks';

const logger = createLogger('BackgroundSubagentIdleWake');

interface PendingWakeBatch {
  timer: ReturnType<typeof setTimeout>;
}

const pendingWakeBySession = new Map<string, PendingWakeBatch>();
const idleTransitionCleanupBySession = new Map<string, () => void>();

function wakeKey(record: SubagentCompletionRecord): string | undefined {
  return record.sessionId;
}

async function flushWake(sessionId: string): Promise<void> {
  const batch = pendingWakeBySession.get(sessionId);
  if (!batch) return;
  pendingWakeBySession.delete(sessionId);
  let recordFailure: ((error: unknown) => Promise<void>) | undefined;
  // Notice marks of the helpers this wake took over; empty while nothing is owned.
  let ownedNoticeMarks: number[] = [];
  let noticeReason = 'wake_start_failed';
  let whenAgentEventsSettled: (() => Promise<void>) | undefined;

  try {
    const { getTaskManager } = await import('../task/TaskManager');
    const { getApplicationRunRegistry } = await import('../app/applicationRunRegistry');
    const taskManager = getTaskManager();
    whenAgentEventsSettled = () => taskManager.whenAgentEventsSettled(sessionId);
    const runRegistry = getApplicationRunRegistry();
    const state = taskManager.getSessionState(sessionId);
    const parentRunRegistered = runRegistry.hasSession(sessionId);
    if (state.status !== 'idle' || parentRunRegistered) {
      if (parentRunRegistered) {
        logger.info('skipped: parent run still registered', { sessionId });
        watchForIdleTransition(sessionId, runRegistry);
      }
      // 父会话在跑：不消费队列，交给工具结果提醒路径投递（单一消费点防双投递）。
      return;
    }

    const idleTransitionCleanup = idleTransitionCleanupBySession.get(sessionId);
    idleTransitionCleanup?.();
    idleTransitionCleanupBySession.delete(sessionId);

    const { getBackgroundSubagentRegistry } = await import('./backgroundSubagentRegistry');
    const registry = getBackgroundSubagentRegistry();
    const records = registry.drainCompletionNotifications({ sessionId });
    const content = formatSystemReminderForCompletions(records, { delivery: 'wake' });
    if (!content) {
      // 空 drain = 完成通知已被父轮工具结果等其它消费点拿走（format 只在零记录时为空），
      // 汇报归那个消费点所有，它的前台完成横幅照发；这里再补只会弹出没有摘要的空「任务完成」。
      logger.info('Background subagent completion wake skipped: no unconsumed completion records', { sessionId });
      return;
    }
    // Helpers without a hand-off mark (recovered after a restart) are owed from this point.
    ownedNoticeMarks = records.map((record) => registry.parentWakeNoticeMark(sessionId, record.agentId) ?? taskNoticeMark(sessionId));

    const messageMetadata: MessageMetadata = {
      automation: {
        automationId: `background-subagent:${sessionId}`,
        automationType: 'role_wake',
        event: 'stage_ready',
        sourceSessionId: sessionId,
        status: 'running',
        title: 'Background subagent completed',
      },
    };

    recordFailure = async (error: unknown): Promise<void> => {
      const task = records[0];
      if (!task) return;
      const firstLine = task.title.trim().split(/\r?\n/, 1)[0].trim();
      // 整词截断；预算内没有边界（一个长 token）时退回旧的硬切——这里没有固定文案可回落。
      const shortName = truncateAtWordBoundary(firstLine, 24)
        ?? `${Array.from(firstLine).slice(0, 24).join('').trimEnd()}…`;
      const message = getAgentErrorMessage(error) ?? (error instanceof Error ? error.message : String(error));
      try {
        // 写不进（登录恢复窗口里会话对当前 owner 不可读）时，这个包装会等登录态
        // 恢复再补写一次——失败句不能跟着唤醒轮一起消失。
        const { recordBackgroundWakeFailureNoteWithOwnerRetry } = await import('../services/commandCenter/backgroundWakeNoteRetry');
        await recordBackgroundWakeFailureNoteWithOwnerRetry({
          sessionId,
          taskId: task.agentId,
          shortName,
          reason: message.includes('no live owner lease') || isSessionNotAccessibleError(error) ? 'owner_missing'
            : classifyError(error) === 'rate_limit' ? 'rate_limited'
              : message === 'Max iterations reached' ? 'max_iterations' : 'wake_failed',
        });
      } catch (noteError) {
        logger.warn('Background subagent wake failure note not recorded', {
          sessionId,
          taskId: task.agentId,
          error: String(noteError),
        });
      }
    };
    let failureMessage: string | undefined;
    let failureError: unknown;
    let reportedToUser = false;
    const stopObserving = taskManager.observeAgentEvents((eventSessionId, event, taskId) => {
      if (eventSessionId !== sessionId || taskId) return;
      if (event.type === 'message') {
        const message = event.data as { role?: unknown; content?: unknown; toolCalls?: unknown };
        if (message.role === 'assistant' && typeof message.content === 'string' && message.content.trim()
          && !(Array.isArray(message.toolCalls) && message.toolCalls.length > 0)) {
          reportedToUser = true;
        }
        return;
      }
      if (event.type !== 'error' || failureMessage) return;
      const data = event.data as { message?: unknown };
      const text = typeof data.message === 'string' ? data.message : String(data.message);
      // 通知轮只有 1 步预算，写完汇报恰好用满；此时的 "Max iterations reached" 不是失败。
      if (reportedToUser && text === 'Max iterations reached') {
        logger.info('Background wake turn used its single step to report; ignoring max-iterations marker', { sessionId });
        return;
      }
      failureMessage = text;
      failureError = event.data;
    });
    logger.info('Background subagent completion wake starting', { sessionId, agentIds: records.map((record) => record.agentId) });
    try {
      const helpers = records.every(record => record.status === 'completed')
        ? records.map(record => {
          const agent = registry.getStatus(record.agentId);
          return { id: record.agentId, name: agent?.displayName ?? agent?.title ?? record.title };
        })
        : undefined;
      await withBackgroundCompletionWake(sessionId, () => taskManager.startTask(
        sessionId,
        content,
        undefined,
        {
          mode: 'normal',
          inputHistoryVisibility: 'meta',
          maxIterations: 1,
          completionReportOnly: true,
          disableAutoAgent: true,
          terminalErrorSink: (data: unknown) => {
            const payload = data as { message?: unknown };
            if (!failureMessage) {
              failureMessage = String(payload?.message ?? 'wake turn failed');
              failureError = data;
            }
          },
        },
        messageMetadata,
        `background-subagent:${sessionId}:${Date.now()}`,
      ), false, undefined, helpers, undefined, records.flatMap(record => record.images ?? []));
    } catch (error) {
      if (!(error instanceof RunSessionConflictError)) throw error;
      // The parent run that won admission reads these records and owns their report.
      ownedNoticeMarks = [];
      registry.restoreCompletionNotifications(records);
      logger.info('Background subagent completion wake deferred: parent run won admission', { sessionId });
      watchForIdleTransition(sessionId, runRegistry);
      return;
    } finally {
      stopObserving();
    }
    noticeReason = failureMessage ? 'wake_failed' : reportedToUser ? 'wake_reported' : 'wake_no_report';
    if (failureMessage) await recordFailure(failureError ?? failureMessage);
    else if (!reportedToUser) await recordFailure('Wake turn returned without an assistant report');
  } catch (error) {
    logger.warn('Failed to wake idle parent session for background subagent completion', {
      sessionId,
      reason: isSessionNotAccessibleError(error) ? 'session_not_accessible_for_current_owner' : 'wake_start_failed',
      error: String(error),
    });
    await recordFailure?.(error);
  } finally {
    // The reason only labels the log line; whether a banner goes out depends on the notice marks.
    await settleWakeCompletionNotice({ sessionId, marks: ownedNoticeMarks, reason: noticeReason, logger, whenAgentEventsSettled });
  }
}

function scheduleWakeForSession(sessionId: string): void {
  if (pendingWakeBySession.has(sessionId)) return;

  const timer = setTimeout(() => {
    void flushWake(sessionId);
  }, SUBAGENT_COMPLETION_NOTIFICATIONS.IDLE_WAKE_DEBOUNCE);
  pendingWakeBySession.set(sessionId, { timer });
}

function watchForIdleTransition(sessionId: string, runRegistry: { hasSession(id: string): boolean; onIdleTransition(listener: () => void): () => void }): void {
  if (idleTransitionCleanupBySession.has(sessionId)) return;

  const subscription: { cleanup?: () => void } = {};
  const onIdle = (): void => {
    if (runRegistry.hasSession(sessionId)) return;
    subscription.cleanup?.();
    idleTransitionCleanupBySession.delete(sessionId);
    scheduleWakeForSession(sessionId);
  };
  subscription.cleanup = runRegistry.onIdleTransition(onIdle);
  idleTransitionCleanupBySession.set(sessionId, subscription.cleanup);
  // The parent can exit before a rejected startTask reaches its catch handler.
  onIdle();
}

export function scheduleBackgroundSubagentIdleWake(record: SubagentCompletionRecord): void {
  const sessionId = wakeKey(record);
  if (!sessionId) return;

  scheduleWakeForSession(sessionId);
}

