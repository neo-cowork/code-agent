import { getHostTurnProgress } from '../../../../shared/i18n/hostTurnProgress';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { nextShrinkDepth } from '../../../context/layers/contextShrinkLadder';
import type { ModelResponse } from '../../../agent/loopTypes';
import type { ContextLengthExceededError } from '../../../model/types';
import { emitContextCompressionSignal, emitOverflowRecoverySignal } from './compressionSignal';
import { logger, type ContextAssemblyCtx } from './shared';

export function pauseContextRecovery(ctx: ContextAssemblyCtx, tokensBefore: number): never {
  ctx.inferenceRecovery.contextOverflow = undefined;
  ctx.compressionRecovery.contextShrinkTarget = undefined;
  ctx.compressionRecovery.contextShrinkPauseTokens = undefined;
  ctx.compressionRecovery._autoCompactPaused = true;
  emitContextCompressionSignal(ctx, {
    kind: 'paused',
    code: 'auto-compaction-paused',
    surface: 'health',
    retryable: false,
    tokensBefore,
    messagesCount: ctx.runtime.messages.length,
  });
  const copy = getHostTurnProgress(getHostUiLocale());
  ctx.taskProgress.emitTaskProgress('failed', copy.contextLimit);
  // End the turn through normal error finalization, including in goal mode.
  throw new Error(copy.contextRecoveryPaused);
}

export async function recoverInferenceContext(
  ctx: ContextAssemblyCtx,
  error: ContextLengthExceededError,
): Promise<ModelResponse> {
  const recovery = ctx.inferenceRecovery.contextOverflow;
  const depth = nextShrinkDepth(recovery?.depth);
  if (depth === undefined) return pauseContextRecovery(ctx, error.requestedTokens);

  logger.warn('[AgentLoop] Retrying inference with context shrink tier', {
    depth,
    requested: error.requestedTokens,
    max: error.maxTokens,
  });
  if (depth === 1) emitOverflowRecoverySignal(ctx, error.requestedTokens);
  ctx.inferenceRecovery.contextOverflow = { depth, windowTokens: error.maxTokens };
  try {
    return await ctx.inference();
  } finally {
    ctx.inferenceRecovery.contextOverflow = undefined;
  }
}

export function resetInferenceContextRecovery(ctx: ContextAssemblyCtx): void {
  ctx.inferenceRecovery.contextOverflow = undefined;
  ctx.compressionRecovery.contextShrinkTarget = undefined;
  ctx.compressionRecovery.contextShrinkPauseTokens = undefined;
  ctx.compressionRecovery._autoCompactPaused = false;
}
