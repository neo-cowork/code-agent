import type { MessageContent, ModelMessage } from '../../loopTypes';
import { createSubagentResultVisionProjection } from '../../subagentResultImages';
import type { HistoricalImageBudgetResult } from './imageBudget';
import type { ContextAssemblyCtx, ContextTranscriptEntry } from './shared';

export async function appendSubagentResultVision(
  { runtime }: ContextAssemblyCtx,
  entries: ContextTranscriptEntry[],
  messages: ModelMessage[],
  sourceIds: Array<string | undefined>,
  imageBudget: HistoricalImageBudgetResult,
): Promise<void> {
  const { provider, model } = runtime.modelConfig;
  if (!runtime.modelRouter.getModelInfo?.(provider, model)?.supportsVision) return;
  const refsByToolCall = new Map<string, unknown>();
  for (const entry of entries) {
    if (entry.role === 'tool' && !entry.toolError && entry.toolCallId && entry.toolResultMetadata?.images) {
      refsByToolCall.set(entry.toolCallId, entry.toolResultMetadata.images);
    }
  }
  if (!refsByToolCall.size) return;
  const project = createSubagentResultVisionProjection(runtime.workingDirectory, runtime.sessionId, {
    bytes: imageBudget.budget.maxRequestBytes - imageBudget.estimatedRequestBytes,
    images: imageBudget.budget.maxImages - imageBudget.keptImages,
  });

  // Process newest batches first and keep each group of provider tool results contiguous.
  let insertionIndex = messages.length;
  let parts: MessageContent[] = [];
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'tool') {
      insertionIndex = index;
      continue;
    }
    if (message.toolCallId && refsByToolCall.has(message.toolCallId)) {
      parts.unshift(...await project(refsByToolCall.get(message.toolCallId)));
    }
    if (messages[index - 1]?.role === 'tool' || !parts.length) continue;
    messages.splice(insertionIndex, 0, { role: 'user', content: parts, delegatedToolImages: true });
    sourceIds.splice(insertionIndex, 0, sourceIds[index]);
    parts = [];
  }
}
