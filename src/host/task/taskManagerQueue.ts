// ============================================================================
// taskManagerQueue - 任务等待队列（自 TaskManager.ts 拆出）
// ============================================================================

import type { MessageMetadata } from '../../shared/contract';
import type { AgentRunOptions } from '../research/types';
import { createLogger } from '../services/infra/logger';
import type { Semaphore } from './Semaphore';
import type { SessionState, TaskManagerEventType } from './taskManagerTypes';

const logger = createLogger('TaskManager');

export interface TaskManagerQueueDeps {
  waitingQueue: string[];
  queueTimeouts: Map<string, ReturnType<typeof setTimeout>>;
  sessionStates: Map<string, SessionState>;
  getSemaphore: () => Semaphore;
  getQueueTimeout: () => number;
  updateSessionState: (sessionId: string, state: Partial<SessionState>) => void;
  emitEvent: (type: TaskManagerEventType, sessionId: string, data?: unknown) => void;
  executeTask: (
    sessionId: string,
    message: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    messageMetadata?: MessageMetadata,
    clientMessageId?: string,
  ) => Promise<void>;
}

/**
 * 将任务加入队列
 */
export async function enqueueTaskManagerTask(
  deps: TaskManagerQueueDeps,
  sessionId: string,
  message: string,
  attachments?: unknown[],
  options?: AgentRunOptions,
  messageMetadata?: MessageMetadata,
  clientMessageId?: string,
): Promise<void> {
  logger.info(`Enqueueing task for session ${sessionId}`);

  deps.waitingQueue.push(sessionId);
  deps.updateSessionState(sessionId, {
    status: 'queued',
    queuePosition: deps.waitingQueue.length,
  });
  updateTaskManagerQueuePositions(deps);
  deps.emitEvent('queue_update', sessionId);

  // 设置队列超时
  const timeoutId = setTimeout(() => {
    logger.warn(`Queue timeout for session ${sessionId}`);
    removeTaskManagerFromQueue(deps, sessionId);
    deps.updateSessionState(sessionId, {
      status: 'error',
      error: 'Queue timeout',
    });
    deps.emitEvent('task_error', sessionId, { error: 'Queue timeout' });
  }, deps.getQueueTimeout());

  deps.queueTimeouts.set(sessionId, timeoutId);

  // 等待信号量
  try {
    await deps.getSemaphore().acquire();

    // 检查是否还在队列中（可能被取消了）
    if (!deps.waitingQueue.includes(sessionId)) {
      deps.getSemaphore().release();
      return;
    }

    // 从队列移除
    removeTaskManagerFromQueue(deps, sessionId);

    // 执行任务
    await deps.executeTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
  } catch (error) {
    logger.error(`Failed to acquire semaphore for session ${sessionId}:`, error);
    removeTaskManagerFromQueue(deps, sessionId);
    deps.updateSessionState(sessionId, {
      status: 'error',
      error: error instanceof Error ? error.message : 'Unknown error',
    });
  }
}

/**
 * 从队列中移除
 */
export function removeTaskManagerFromQueue(
  deps: Pick<TaskManagerQueueDeps, 'waitingQueue' | 'queueTimeouts' | 'sessionStates'>,
  sessionId: string,
): void {
  const index = deps.waitingQueue.indexOf(sessionId);
  if (index !== -1) {
    deps.waitingQueue.splice(index, 1);
  }

  // 清除超时
  const timeoutId = deps.queueTimeouts.get(sessionId);
  if (timeoutId) {
    clearTimeout(timeoutId);
    deps.queueTimeouts.delete(sessionId);
  }

  updateTaskManagerQueuePositions(deps);
}

/**
 * 更新队列位置
 */
export function updateTaskManagerQueuePositions(
  deps: Pick<TaskManagerQueueDeps, 'waitingQueue' | 'sessionStates'>,
): void {
  for (let i = 0; i < deps.waitingQueue.length; i++) {
    const sessionId = deps.waitingQueue[i];
    const state = deps.sessionStates.get(sessionId);
    if (state?.status === 'queued') {
      state.queuePosition = i + 1;
    }
  }
}
