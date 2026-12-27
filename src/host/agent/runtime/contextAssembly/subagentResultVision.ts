import { backgroundWakeForSession } from '../../../task/backgroundCompletionWakeScope';
import { readSubagentResultImages } from '../../../../shared/contract/subagentResultImage';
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
  const refsByToolCall = new Map<string, unknown>();
  for (const entry of entries) {
    if (entry.role === 'tool' && !entry.toolError && entry.toolCallId && entry.toolResultMetadata?.images) {
      const refs = readSubagentResultImages(entry.toolResultMetadata.images);
      if (refs.length) refsByToolCall.set(entry.toolCallId, refs);
    }
  }
  const wakeImages = readSubagentResultImages(backgroundWakeForSession(runtime.sessionId)?.images);
  if (!refsByToolCall.size && !wakeImages.length) return;
  const { provider, model } = runtime.modelConfig;
  if (!runtime.modelRouter?.getModelInfo?.(provider, model)?.supportsVision) return;
  const project = createSubagentResultVisionProjection(runtime.workingDirectory, runtime.sessionId, {
    bytes: imageBudget.budget.maxRequestBytes - imageBudget.estimatedRequestBytes,
    images: imageBudget.budget.maxImages - imageBudget.keptImages,
  });

  const wakeParts = await project(wakeImages);
  if (wakeParts.length) {
    messages.push({ role: 'user', content: wakeParts, delegatedToolImages: true });
    sourceIds.push(sourceIds.at(-1));
  }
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
