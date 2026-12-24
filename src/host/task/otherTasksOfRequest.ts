import { hasInFlightBackgroundChildren } from '../session/backgroundSettlementHold';
import type { Message } from '../../shared/contract';

/**
 * What the other background tasks of one user request are doing: whether one still runs, and the files saved by those
 * that completed. A task belongs to the request that was the newest when the task was handed out.
 */
export function otherTasksOfRequest(
  sessionId: string,
  taskId: string,
  requestedAt: number,
  messages: readonly Message[],
): { othersRunning: boolean; siblingPaths: string[] } {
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
  };
}
