import type { ContextInterventionSnapshot } from '../../../../shared/contract/contextView';
import { getHostTurnProgress } from '../../../../shared/i18n/hostTurnProgress';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getProtectedMessageIds } from '../../../context/contextInterventionHelpers';
import { nextShrinkDepth } from '../../../context/layers/contextShrinkLadder';
import type { ModelResponse } from '../../../agent/loopTypes';
import { ContextLengthExceededError } from '../../../model/types';
import { emitContextCompressionSignal, emitOverflowRecoverySignal } from './compressionSignal';
import { logger, type ContextAssemblyCtx, type ContextTranscriptEntry } from './shared';
import { getRuntimeAssemblyCache } from './runtimeAssemblyCache';
import { persistRuntimeState } from '../runtimeStatePersistence';

export function projectContextRecovery(
  ctx: ContextAssemblyCtx,
  apiView: ContextTranscriptEntry[],
  interventions: ContextInterventionSnapshot,
  budgets: {
    contextWindowSize: number;
    autocompactTriggerTokens: number;
    combinedPromptTokens: number;
    projectionCacheKey?: string;
  },
): ContextTranscriptEntry[] {
  const overflow = ctx.inferenceRecovery.contextOverflow;
  const proactiveTarget = ctx.compressionRecovery.contextShrinkTarget;
  ctx.compressionRecovery.contextShrinkError = undefined;
  if (!overflow && proactiveTarget === undefined) return apiView;

  const providerWindow = overflow?.windowTokens;
  const window = providerWindow !== undefined && providerWindow > 0 ? providerWindow : budgets.contextWindowSize;
  const inputBudget = window - (ctx.runtime.modelConfig.maxTokens ?? 0);
  const targetTokens = overflow
    ? Math.min(budgets.autocompactTriggerTokens, inputBudget) - budgets.combinedPromptTokens
    : proactiveTarget ?? budgets.autocompactTriggerTokens;
  const state = ctx.runtime.contextHealth.compressionState;
  const result = ctx.runtime.compressionPipeline.handleOverflow(state, apiView, {
    depth: overflow?.depth,
    targetTokens,
    provider: ctx.runtime.modelConfig.provider,
    model: ctx.runtime.modelConfig.model,
    protectedMessageIds: getProtectedMessageIds(interventions),
  });
  if (result.tiers.length > 0) {
    const cached = getRuntimeAssemblyCache(ctx).compression;
    if (cached && cached.key === budgets.projectionCacheKey) cached.state = state.serialize();
    persistRuntimeState(ctx.runtime, { compressionState: true, persistentSystemContext: false });
    ctx.runtime.turnTrace.record('compaction', {
      layersTriggered: result.tiers.map((tier) => `overflow-recovery:${tier}`),
      totalTokens: result.totalTokens,
      commitCount: state.getCommitLog().length,
      autocompactNeeded: result.shouldPause,
    });
  }
  if (result.shouldPause) {
    // Proactive checks compare projected history with its own budget before dispatch.
    ctx.compressionRecovery.contextShrinkError = new ContextLengthExceededError(
      result.totalTokens, targetTokens, ctx.runtime.modelConfig.provider,
    );
  }
  return result.apiView;
}

export function pauseContextRecovery(ctx: ContextAssemblyCtx, error: ContextLengthExceededError): never {
  ctx.inferenceRecovery.contextOverflow = undefined;
  ctx.compressionRecovery.contextShrinkTarget = undefined;
  ctx.compressionRecovery.contextShrinkError = undefined;
  ctx.compressionRecovery._autoCompactPaused = true;
  emitContextCompressionSignal(ctx, {
    kind: 'paused',
    code: 'auto-compaction-paused',
    surface: 'health',
    retryable: false,
    tokensBefore: error.requestedTokens,
    messagesCount: ctx.runtime.messages.length,
  });
  const copy = getHostTurnProgress(getHostUiLocale());
  ctx.taskProgress.emitTaskProgress('failed', copy.contextLimit);
  // End the turn through normal error finalization, including in goal mode.
  error.message = copy.contextRecoveryPaused;
  throw error;
}

export async function recoverInferenceContext(
  ctx: ContextAssemblyCtx,
  error: ContextLengthExceededError,
): Promise<ModelResponse> {
  const recovery = ctx.inferenceRecovery.contextOverflow;
  const depth = nextShrinkDepth(recovery?.depth);
  if (depth === undefined) return pauseContextRecovery(ctx, error);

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
  ctx.compressionRecovery.contextShrinkError = undefined;
  ctx.compressionRecovery._autoCompactPaused = false;
}
