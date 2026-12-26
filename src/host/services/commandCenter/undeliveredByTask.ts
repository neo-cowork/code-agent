import type { Message } from '../../../shared/contract';
import { undeliveredOutputs } from '../../agent/runtime/requestedOutputs';
import { otherTasksOfRequest } from '../../task/otherTasksOfRequest';
import { undeliveredDeck } from './pptSample';
import type { SessionCommandTask } from './sessionCommandCenter';

/**
 * The files of the request that are still missing when the task's automatic report starts.
 * Not the same as "may the report turn continue the work": at the wake limit it may not, yet files can still be missing.
 */
export function undeliveredByTask(
  task: Pick<SessionCommandTask, 'id' | 'sessionId' | 'options'>,
  session: { workingDirectory?: string; messages: readonly Message[] },
  input: { request: string; turnStartedAt: number; producedPaths: readonly string[]; hasProducingAction: boolean },
): string[] {
  const { request, turnStartedAt, producedPaths, hasProducingAction } = input;
  if (task.options?.pptSample) return undeliveredDeck(task.options.pptSample);
  return undeliveredOutputs(request, session.workingDirectory, producedPaths, {
    turnStartedAt, contract: task.options?.requestedOutputs, hasProducingAction,
    ...otherTasksOfRequest(task.sessionId, task.id, turnStartedAt, session.messages),
  });
}
