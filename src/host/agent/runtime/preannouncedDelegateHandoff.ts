import type { Message, ToolCall, ToolResult } from '../../../shared/contract';
import { createLogger } from '../../services/infra/logger';
import type { RuntimeContext } from './runtimeContext';

const logger = createLogger('PreannouncedDelegateHandoff');

type AcceptedDelegateOutcome = 'accepted' | 'queued';

function acceptedOrQueuedDelegateOutcome(result: ToolResult): AcceptedDelegateOutcome | undefined {
  if (!result.success) return undefined;
  const sessionTask = result.metadata?.sessionTask;
  if (!sessionTask || typeof sessionTask !== 'object') return undefined;
  const outcome = (sessionTask as { outcome?: unknown }).outcome;
  return outcome === 'accepted' || outcome === 'queued' ? outcome : undefined;
}

/**
 * Verifies the current user turn (after the latest user/steer message) published
 * a background-task preview covering this call: either on the latest assistant
 * message that issued the call, or on an earlier assistant message whose preview
 * was retargeted to this call after a schema-repair retry.
 */
function hasPublishedPreannounceForCall(messages: readonly Message[], toolCallId: string): boolean {
  let seenLatestAssistant = false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === 'user') return false;
    if (message.role !== 'assistant') continue;
    const preannounce = message.metadata?.backgroundTaskPreannounce;
    const hasText = typeof preannounce?.text === 'string' && preannounce.text.trim().length > 0;
    if (!seenLatestAssistant) {
      seenLatestAssistant = true;
      if (hasText) return true;
      continue;
    }
    if (hasText && preannounce?.toolCallId === toolCallId) return true;
  }
  return false;
}

/**
 * Ends the foreground turn right after an accepted/queued single `delegate_task`
 * call when this submission already published the hand-off preview, avoiding a
 * redundant second inference that repeats the same hand-off sentence.
 */
export function shouldEndTurnAfterPreannouncedDelegate(
  ctx: RuntimeContext,
  toolCalls: readonly ToolCall[],
  toolResults: readonly ToolResult[],
): boolean {
  if (!ctx.turn.submissionCommandCenterPreannouncePublished) return false;
  if (ctx.goalMode?.isPending()) return false;
  if (toolCalls.length !== 1 || toolCalls[0].name !== 'delegate_task') return false;
  if (toolResults.length !== 1) return false;
  const call = toolCalls[0];
  const result = toolResults[0];
  if (result.toolCallId !== call.id) return false;
  const outcome = acceptedOrQueuedDelegateOutcome(result);
  if (!outcome) return false;
  if (!hasPublishedPreannounceForCall(ctx.messages, call.id)) return false;

  logger.info('Ending foreground turn after preannounced delegate_task handoff', {
    sessionId: ctx.sessionId,
    turnId: ctx.turn.currentTurnId,
    toolCallId: call.id,
    outcome,
  });
  return true;
}
