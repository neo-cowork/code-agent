import type { InputRedirectReceiptMetadata, Message, MessageMetadata } from '../../../shared/contract';
import { generateMessageId } from '../../../shared/utils/id';
import type { RunCancelReason } from '../../runtime/runContext';
import { createLogger } from '../../services/infra/logger';
import type { RuntimeContext } from './runtimeContext';

const logger = createLogger('AgentLoop');

export interface InterruptedAssistantMessageOptions {
  persistMarkerWithoutText?: boolean;
  metadata?: MessageMetadata;
  broadcast?: boolean;
}

/** Persist partial output before aborting inference. An owned Stop can publish before turn_start. */
export async function persistInterruptedAssistantMessage(
  ctx: RuntimeContext,
  suffix: string,
  options: InterruptedAssistantMessageOptions = {},
): Promise<InputRedirectReceiptMetadata['partial']> {
  const streamedContent = ctx.turn.lastStreamedContent;
  if (!streamedContent && !options.persistMarkerWithoutText) return { charCount: 0 };
  const partialMessage: Message = {
    id: generateMessageId(),
    role: 'assistant',
    content: streamedContent ? streamedContent + suffix : suffix.trim(),
    ...(options.metadata ? { metadata: options.metadata } : {}),
    timestamp: Date.now(),
  };
  ctx.messages.push(partialMessage);
  try {
    await ctx.persistMessage?.(partialMessage);
  } catch (err) {
    logger.warn('[ConversationRuntime] persist partial before abort failed:', err);
  }
  if (options.broadcast && (ctx.turn.currentTurnId || options.metadata?.workbench?.runCancellation?.userMessageId)) {
    ctx.onEvent({ type: 'message', data: partialMessage });
  }
  ctx.turn.resetStreamedContent();
  const trailingText = streamedContent.slice(-80).trim();
  return {
    charCount: streamedContent.length,
    ...(trailingText ? { trailingText } : {}),
  };
}

export function stopMarkerMetadata(ctx: RuntimeContext, reason?: RunCancelReason): MessageMetadata | undefined {
  if (reason === 'client-disconnect') {
    return {
      streamInterruptionReason: 'stream-break',
      workbench: { runCancellation: { status: 'cancelled', cancelledAt: Date.now(), reason: 'client_disconnect' } },
    };
  }

  if (reason !== 'user' || ctx.historyVisibility === 'meta' || ctx.turn.lastStreamedContent) return undefined;
  const topology = ctx.toolExecutor.getExecutionTopology?.();
  if (topology && topology !== 'main') return undefined;
  const userIndex = ctx.messages.findLastIndex((message) => message.role === 'user');
  const user = ctx.messages[userIndex];
  if (!user || user.isMeta || ctx.messages.slice(userIndex + 1).some(
    (message) => message.role === 'assistant' || message.role === 'tool',
  )) return undefined;

  const turnId = ctx.turn.currentTurnId;
  return {
    ...(turnId ? { correlation: { turnId } } : {}),
    workbench: {
      runCancellation: { status: 'cancelled', cancelledAt: Date.now(), reason: 'user_cancelled', userMessageId: user.id },
    },
  };
}
