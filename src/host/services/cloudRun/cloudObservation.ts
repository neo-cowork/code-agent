import { cloudMeters } from './cloudBudget';
import type { ModelResponse } from '../../model/types';
import { getDatabase } from '../core/databaseService';

// Observe each provider result before winner selection, validation or retry.
// The process budget has a different lifecycle and may be disabled.
export function observeCloudResponse(
  executionId: string | undefined,
  requested: { model: string; provider: string },
  response: Pick<ModelResponse, 'actualModel' | 'actualProvider' | 'fallback' | 'usage'>,
): void {
  if (!executionId) return;
  // Local-only hosts may expose the session port without a SQLite handle.
  const db = getDatabase().getDb?.();
  const meter = db && cloudMeters.get(db);
  if (!meter) return;
  const usage = response.usage;
  meter.record(executionId, {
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
  });
}
