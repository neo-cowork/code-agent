import type { CompressionState } from '../compressionState';
import type { ProjectableMessage } from '../projectionEngine';
import { shrinkContext, type ContextShrinkOptions } from './contextShrinkLadder';

export function applyOverflowRecovery<T extends ProjectableMessage>(
  state: CompressionState,
  messages: T[],
  options: ContextShrinkOptions,
) {
  const result = shrinkContext(messages, options);
  for (const tier of result.tiers) {
    // Record only the newly attempted tier for provider retries. Each retry
    // projects all earlier tiers again from the original history.
    if (options.depth !== undefined && tier !== result.tiers.at(-1)) continue;
    state.applyCommit({
      layer: 'overflow-recovery',
      operation: 'drain',
      targetMessageIds: [],
      timestamp: Date.now(),
      metadata: { tier },
    });
  }
  return result;
}
