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
import { countContextTokens } from '../../../context/layers/contextShrinkLadder';
import { noteExhaustedLadder, pauseAutoCompaction, stepShrinkLevels } from './compression';
import { emitOverflowRecoverySignal } from './compressionSignal';
import { logger, type ContextAssemblyCtx, type ContextRequestBudget, type ContextTranscriptEntry } from './shared';
import { getRuntimeAssemblyCache } from './runtimeAssemblyCache';
import { persistRuntimeState } from '../runtimeStatePersistence';

export async function projectContextRecovery(
  ctx: ContextAssemblyCtx,
  apiView: ContextTranscriptEntry[],
  interventions: ContextInterventionSnapshot,
  budgets: ContextRequestBudget & { projectionCacheKey?: string },
): Promise<ContextTranscriptEntry[]> {
  const overflow = ctx.inferenceRecovery.contextOverflow;
  ctx.compressionRecovery.requestBudget = budgets;
  ctx.compressionRecovery.contextShrink = undefined;
  const targetTokens = overflow ? overflowTarget(ctx, overflow.windowTokens) : ctx.compressionRecovery.contextShrinkTarget;
  if (targetTokens === undefined) return apiView;
  const { provider, model } = ctx.runtime.modelConfig;
  // A provider rejection outranks the estimate, so its level always applies. Otherwise shrink only what is over.
  if (!overflow && countContextTokens(apiView, { targetTokens, provider, model }) <= targetTokens) return apiView;

  const state = ctx.runtime.contextHealth.compressionState;
  const result = await stepShrinkLevels(ctx.runtime.compressionPipeline, state, overflow?.level ?? 0, {
    targetTokens,
    providerRejected: overflow !== undefined,
    provider,
    model,
    protectedMessageIds: getProtectedMessageIds(interventions),
    spillSessionId: ctx.runtime.sessionId,
    spillScope: {
      principalId: resolveArchivePrincipal(ctx.runtime),
      workspace: ctx.runtime.workspaceScope?.primaryRoot ?? ctx.runtime.workingDirectory,
      permissionScope: resolveArchivePermissionScope(ctx.runtime),
    },
  }, () => apiView);
  if (!result) return apiView;
  const { levels, postTokens, retainedRounds } = result;
  const level = levels[levels.length - 1];
  // The next rejection moves on from the level this request really used.
  if (overflow) overflow.level = level;
  ctx.compressionRecovery.contextShrink = { level, retainedRounds };
  const cached = getRuntimeAssemblyCache(ctx).compression;
  if (cached && cached.key === budgets.projectionCacheKey) cached.state = state.serialize();
  persistRuntimeState(ctx.runtime, { compressionState: true, persistentSystemContext: false });
  const exhausted = !overflow && result.overTarget;
  ctx.runtime.turnTrace.record('compaction', {
    layersTriggered: levels.map((applied) => `overflow-recovery:${applied}`),
    totalTokens: postTokens,
    commitCount: state.getCommitLog().length,
    autocompactNeeded: exhausted,
  });
  // The target sits well below the model's real limit, so the model may still accept this request.
  // Send it, and end the turn only if the provider rejects it.
  return exhausted ? [...result.apiView, ...noteExhaustedLadder(ctx, postTokens, retainedRounds)] : result.apiView;
}

/** History size that fits after a rejection: the window the provider named, less the reply and the prompt. */
function overflowTarget(ctx: ContextAssemblyCtx, windowTokens: number | undefined): number | undefined {
  const budget = ctx.compressionRecovery.requestBudget;
  if (!budget) return undefined;
  const window = windowTokens !== undefined && windowTokens > 0 ? windowTokens : budget.contextWindowSize;
  const inputBudget = window - (ctx.runtime.modelConfig.maxTokens ?? 0);
  return Math.min(budget.autocompactTriggerTokens, inputBudget) - budget.combinedPromptTokens;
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

/** A rejection starts one level above the last request. Undefined means the last level was already sent. */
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
    // Compact the stored history too, or every later turn overflows again. It steps up on its own while the
    // recount stays over the target, so no request that cannot fit is sent. A rejected or failed summary
    // leaves the history alone and the retry still gets the shrunk projection.
    await ctx.checkAndAutoCompress({
      providerConfirmedOverflow: true,
      shrink: { level, targetTokens: overflowTarget(ctx, error.maxTokens) },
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
