import { cloudMeters } from './cloudBudget';
import type { TokenUsage } from '../core/budgetService';
import type { ModelResponse } from '../../model/types';
import { getDatabase } from '../core/databaseService';

type Route = { model: string; provider: string };
type ResponseUsage = Pick<ModelResponse, 'actualModel' | 'actualProvider' | 'fallback' | 'usage'>;

function tokenUsage(requested: Route, response: ResponseUsage): TokenUsage {
  const usage = response.usage;
  return {
    inputTokens: usage?.inputTokens ?? 0,
    outputTokens: usage?.outputTokens ?? 0,
    cacheReadTokens: usage?.cacheReadTokens,
    cacheCreationTokens: usage?.cacheCreationTokens,
    serviceTier: usage?.serviceTier,
    provider: response.actualProvider ?? response.fallback?.to.provider ?? requested.provider,
    model: response.actualModel ?? response.fallback?.to.model ?? requested.model,
    source: usage && (usage.inputTokens || usage.outputTokens || usage.cacheReadTokens || usage.cacheCreationTokens)
      ? 'provider' : 'estimated',
    timestamp: Date.now(),
  };
}

function recordResponse(executionId: string | undefined, requested: Route, response: ResponseUsage) {
  if (!executionId) return;
  // Local-only hosts may expose the session port without a SQLite handle.
  const db = getDatabase().getDb?.();
  const meter = db && cloudMeters.get(db);
  return meter?.record(executionId, tokenUsage(requested, response));
}

export function observeCloudResponse(executionId: string | undefined, requested: Route, response: ResponseUsage): void {
  recordResponse(executionId, requested, response);
}

// The outer turn can stop before dispatch or after the response. Fence only
// an outstanding engine request, and accept late usage from its own promise.
export async function observeCloudRequest<T extends ResponseUsage>(
  executionId: string | undefined, requested: Route, signal: AbortSignal | undefined, pending: Promise<T>,
): Promise<T> {
  if (!executionId) return pending;
  let complete: ReturnType<typeof recordResponse>;
  const interrupted = () => { complete = recordResponse(executionId, requested, {}); };
  if (signal?.aborted) interrupted();
  else signal?.addEventListener('abort', interrupted, { once: true });
  try {
    const response = await pending;
    if (complete) complete(tokenUsage(requested, response));
    else observeCloudResponse(executionId, requested, response);
    return response;
  } finally {
    signal?.removeEventListener('abort', interrupted);
  }
}
