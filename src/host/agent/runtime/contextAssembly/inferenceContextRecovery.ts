import type { ContextInterventionSnapshot } from '../../../../shared/contract/contextView';
import { CONTEXT_SHRINK_LEVELS } from '../../../../shared/constants';
import { getHostTurnProgress } from '../../../../shared/i18n/hostTurnProgress';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getProtectedMessageIds } from '../../../context/contextInterventionHelpers';
import type { ModelResponse } from '../../../agent/loopTypes';
import { classifyError } from '../../../model/errorClassifier';
import { getModelErrorStatus } from '../../../../shared/modelErrorDiagnostics';
import { parseContextLengthError } from '../../../model/providers/shared';
import { ContextLengthExceededError } from '../../../model/types';
import { resolveArchivePermissionScope, resolveArchivePrincipal } from '../../../utils/toolResultSpill';
import { noteExhaustedLadder, pauseAutoCompaction } from './compression';
import { emitOverflowRecoverySignal } from './compressionSignal';
import { logger, type ContextAssemblyCtx, type ContextTranscriptEntry } from './shared';
import { getRuntimeAssemblyCache } from './runtimeAssemblyCache';
import { persistRuntimeState } from '../runtimeStatePersistence';

export async function projectContextRecovery(
  ctx: ContextAssemblyCtx,
  apiView: ContextTranscriptEntry[],
  interventions: ContextInterventionSnapshot,
  budgets: {
    contextWindowSize: number;
    autocompactTriggerTokens: number;
    combinedPromptTokens: number;
    projectionCacheKey?: string;
  },
): Promise<ContextTranscriptEntry[]> {
  const overflow = ctx.inferenceRecovery.contextOverflow;
  const proactiveTarget = ctx.compressionRecovery.contextShrinkTarget;
  ctx.compressionRecovery.contextShrink = undefined;
  if (!overflow && proactiveTarget === undefined) return apiView;

  const providerWindow = overflow?.windowTokens;
  const window = providerWindow !== undefined && providerWindow > 0 ? providerWindow : budgets.contextWindowSize;
  const inputBudget = window - (ctx.runtime.modelConfig.maxTokens ?? 0);
  const targetTokens = overflow
    ? Math.min(budgets.autocompactTriggerTokens, inputBudget) - budgets.combinedPromptTokens
    : proactiveTarget ?? budgets.autocompactTriggerTokens;
  const state = ctx.runtime.contextHealth.compressionState;
  const result = await ctx.runtime.compressionPipeline.handleOverflow(state, apiView, {
    confirmedLevel: overflow?.level,
    targetTokens,
    provider: ctx.runtime.modelConfig.provider,
    model: ctx.runtime.modelConfig.model,
    protectedMessageIds: getProtectedMessageIds(interventions),
    spillSessionId: ctx.runtime.sessionId,
    spillScope: {
      principalId: resolveArchivePrincipal(ctx.runtime),
      workspace: ctx.runtime.workspaceScope?.primaryRoot ?? ctx.runtime.workingDirectory,
      permissionScope: resolveArchivePermissionScope(ctx.runtime),
    },
  });
  const level = result.levels.at(-1);
  if (level !== undefined) {
    ctx.compressionRecovery.contextShrink = { level, retainedRounds: result.retainedRounds };
    const cached = getRuntimeAssemblyCache(ctx).compression;
    if (cached && cached.key === budgets.projectionCacheKey) cached.state = state.serialize();
    persistRuntimeState(ctx.runtime, { compressionState: true, persistentSystemContext: false });
    ctx.runtime.turnTrace.record('compaction', {
      layersTriggered: result.levels.map((applied) => `overflow-recovery:${applied}`),
      totalTokens: result.totalTokens,
      commitCount: state.getCommitLog().length,
      autocompactNeeded: result.shouldPause,
    });
  }
  // The target sits well below the model's real limit, so the model may still accept this request.
  // Send it, and end the turn only if the provider rejects it.
  return result.shouldPause
    ? [...result.apiView, ...noteExhaustedLadder(ctx, result.totalTokens, result.retainedRounds)]
    : result.apiView;
}

function pauseContextRecovery(ctx: ContextAssemblyCtx, error: ContextLengthExceededError): never {
  // The active request always survives the ladder, so one round is the floor.
  const retainedRounds = ctx.compressionRecovery.contextShrink?.retainedRounds ?? 1;
  resetInferenceContextRecovery(ctx);
  pauseAutoCompaction(ctx, error.requestedTokens, 'health');
  const copy = getHostTurnProgress(getHostUiLocale());
  ctx.taskProgress.emitTaskProgress('failed', copy.contextLimit);
  // End the turn through normal error finalization, including in goal mode.
  error.message = copy.contextRecoveryPaused(retainedRounds);
  error.retainedRounds = retainedRounds;
  throw error;
}

/** Wording that only an overflow produces, so it counts even when the provider gives no sizes. */
const OVERFLOW_WORDING = /\b(?:prompt is too long|input is too long|maximum context length|context_length_exceeded)\b/i;
/** No model window is this small. Smaller numbers come from a request ID or a status, not from the sizes. */
const SMALLEST_WINDOW_TOKENS = 1_000;

/**
 * The AI SDK engine reports an overflow as a plain API error with the provider's own wording,
 * so read the sizes out of it. A rate limit that mentions tokens is not an overflow.
 */
export function readContextLengthError(error: unknown, provider: string): ContextLengthExceededError | null {
  if (error instanceof ContextLengthExceededError) return error;
  if (!(error instanceof Error)) return null;
  const sized = classifyError(error) === 'overflow' ? parseContextLengthError(error.message, provider) : null;
  if (sized && (sized.maxTokens ?? 0) >= SMALLEST_WINDOW_TOKENS) return sized;
  // Some providers put the code only in the response body.
  const body = (error as { responseBody?: unknown }).responseBody;
  const text = typeof body === 'string' ? `${error.message}\n${body}` : error.message;
  return getModelErrorStatus(error) === 400 && OVERFLOW_WORDING.test(text)
    ? new ContextLengthExceededError(undefined, undefined, provider)
    : null;
}

/** Each provider rejection moves one level up. Undefined means every level was tried. */
function nextShrinkLevel(ctx: ContextAssemblyCtx): number | undefined {
  const lastLevel = CONTEXT_SHRINK_LEVELS.length - 1;
  const retried = ctx.inferenceRecovery.contextOverflow?.level;
  if (retried !== undefined) return retried < lastLevel ? retried + 1 : undefined;
  // The rejected request may already have been shrunk before dispatch. Continue from there,
  // and keep at least one retry because the provider may report a smaller window.
  const applied = ctx.compressionRecovery.contextShrink?.level ?? -1;
  return Math.min(applied + 1, lastLevel);
}

export async function recoverInferenceContext(
  ctx: ContextAssemblyCtx,
  error: ContextLengthExceededError,
): Promise<ModelResponse> {
  const level = nextShrinkLevel(ctx);
  if (level === undefined) return pauseContextRecovery(ctx, error);

  logger.warn('[AgentLoop] Retrying inference with context shrink level', {
    level,
    requested: error.requestedTokens,
    max: error.maxTokens,
  });
  if (!ctx.inferenceRecovery.contextOverflow) emitOverflowRecoverySignal(ctx, error.requestedTokens);
  ctx.inferenceRecovery.contextOverflow = { level, windowTokens: error.maxTokens };
  try {
    // Compact the stored history too, or every later turn overflows again. A rejected or
    // failed summary leaves the history alone and the retry still gets the shrunk projection.
    await ctx.checkAndAutoCompress({
      providerConfirmedOverflow: true,
      preserveRecentCount: CONTEXT_SHRINK_LEVELS[level].preserveRecentCount,
    });
    return await ctx.inference();
  } finally {
    ctx.inferenceRecovery.contextOverflow = undefined;
  }
}

/** The pause is not cleared here. It lasts for the run, or every later step could pay for a summary again. */
export function resetInferenceContextRecovery(ctx: ContextAssemblyCtx): void {
  ctx.inferenceRecovery.contextOverflow = undefined;
  ctx.compressionRecovery.contextShrinkTarget = undefined;
  ctx.compressionRecovery.contextShrink = undefined;
}
