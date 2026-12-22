import type { InputRedirectReceiptMetadata, Message, MessageMetadata } from '../../../shared/contract';
import { generateMessageId } from '../../../shared/utils/id';
import type { RunCancelReason } from '../../runtime/runContext';
import { createLogger } from '../../services/infra/logger';
import { clearStreamSnapshot, loadStreamSnapshot, markStreamSnapshotInterruptionReason } from '../../session/streamSnapshot';
import type { RuntimeContext } from './runtimeContext';

const logger = createLogger('AgentLoop');

export interface InterruptedAssistantMessageOptions {
  persistMarkerWithoutText?: boolean;
  metadata?: MessageMetadata;
  broadcast?: boolean;
}

export function markInterruptedAssistantSnapshot(ctx: RuntimeContext, reason?: RunCancelReason): void {
  if (reason === 'time-limit') {
    if (ctx.runId) {
      clearStreamSnapshot({ workingDir: ctx.workingDirectory, sessionId: ctx.sessionId, runId: ctx.runId });
      return;
    }
    const snapshot = loadStreamSnapshot({ workingDir: ctx.workingDirectory, sessionId: ctx.sessionId });
    if (snapshot) clearStreamSnapshot({ workingDir: ctx.workingDirectory, sessionId: ctx.sessionId, runId: snapshot.runId });
    return;
  }
  const snapshotReason = reason === 'client-disconnect' ? 'stream-break'
    : reason === 'session-switch' || reason === 'idle-reaped' || reason === 'approval-withdrawn' ? reason : 'user';
  markStreamSnapshotInterruptionReason(
    { workingDir: ctx.workingDirectory, sessionId: ctx.sessionId, runId: ctx.runId },
    snapshotReason,
    reason === 'user' && ctx.turn.currentTurnId
      ? { turnId: ctx.turn.currentTurnId, content: ctx.turn.lastStreamedContent }
      : undefined,
  );
}

export function interruptedAssistantPersistence(reason?: RunCancelReason): { suffix: string; persistMarkerWithoutText: boolean } {
  return {
    suffix: reason === 'client-disconnect' ? '\n\n[连接中断 — 部分回答已保留]'
      : reason === 'session-switch' ? '\n\n[未完成 — 切换会话中断]'
      : reason === 'approval-withdrawn' ? '\n\n[approval-withdrawn]'
      : reason === 'time-limit' ? ''
      : '\n\n[cancelled]',
    persistMarkerWithoutText: reason !== 'time-limit',
  };
}

/** Persist partial output before aborting inference. An owned Stop can publish before turn_start. */
export async function persistInterruptedAssistantMessage(
  ctx: RuntimeContext,
  suffix: string,
  options: InterruptedAssistantMessageOptions = {},
): Promise<InputRedirectReceiptMetadata['partial']> {
  const streamedContent = ctx.turn.lastStreamedContent;
  if (!streamedContent && !options.persistMarkerWithoutText) return { charCount: 0 };
  const content = streamedContent.trim() ? streamedContent.replace(/^(?:[ \t]*\r?\n)+/, '') : streamedContent;
  const partialMessage: Message = {
    id: generateMessageId(),
    role: 'assistant',
    content: content ? content + suffix : suffix.trim(),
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
    // Keep the live event aligned with the original deltas, including leading blank lines.
    const liveMessage = content === streamedContent
      ? partialMessage
      : { ...partialMessage, content: streamedContent + suffix };
    ctx.onEvent({ type: 'message', data: liveMessage });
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
