import { CONTEXT_SHRINK_LEVELS } from '../../../shared/constants';
import type { CompressionState } from '../compressionState';
import type { ProjectableMessage } from '../projectionEngine';
import { shrinkContext, type ContextShrinkOptions } from './contextShrinkLadder';

/** Apply one level of CONTEXT_SHRINK_LEVELS to the projection and record it. */
export async function applyOverflowRecovery<T extends ProjectableMessage>(
  state: CompressionState,
  level: number,
  messages: T[],
  options: ContextShrinkOptions,
) {
  const view = await shrinkContext(state, level, messages, options);
  state.applyCommit({
    layer: 'overflow-recovery',
    operation: 'drain',
    targetMessageIds: [],
    timestamp: Date.now(),
    metadata: { level, ...CONTEXT_SHRINK_LEVELS[level] },
  });
  return view;
}
