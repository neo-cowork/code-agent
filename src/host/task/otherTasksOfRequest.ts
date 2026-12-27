import { hasInFlightBackgroundChildren } from '../session/backgroundSettlementHold';
import type { Message } from '../../shared/contract';

/**
 * What the other background tasks are doing: whether one of the same user request still runs, the files saved by those
 * of the same request that completed, and the files that tasks of other requests left behind. A task belongs to the
 * request that was the newest when the task was handed out.
 */
export function otherTasksOfRequest(
  sessionId: string,
  taskId: string,
  requestedAt: number,
  messages: readonly Message[],
): { othersRunning: boolean; siblingPaths: string[]; otherRequestFiles: Array<{ path: string; endedAt: number }> } {
  const nextRequestAt = messages.find((message) => (
    message.role === 'user' && !message.isMeta && message.visibility !== 'rewound' && message.timestamp > requestedAt
  ))?.timestamp ?? Number.POSITIVE_INFINITY;
  const isOfRequest = (createdAt: number | undefined) => createdAt !== undefined && createdAt >= requestedAt && createdAt < nextRequestAt;
  return {
    othersRunning: hasInFlightBackgroundChildren(sessionId, new Set([taskId]), (createdAt) => createdAt === undefined || isOfRequest(createdAt)),
    siblingPaths: messages.flatMap(({ metadata }) => {
      const result = metadata?.backgroundTaskResult;
      if (result?.status !== 'completed' || result.taskId === taskId || !isOfRequest(result.taskCreatedAt)) return [];
      return result.artifacts?.flatMap(({ path }) => path ?? []) ?? [];
    }),
    otherRequestFiles: messages.flatMap(({ metadata, timestamp }) => {
      const result = metadata?.backgroundTaskResult;
      if (result?.taskCreatedAt === undefined || isOfRequest(result.taskCreatedAt)) return [];
      return result.artifacts?.flatMap(({ path }) => path ? [{ path, endedAt: timestamp }] : []) ?? [];
    }),
  };
}
