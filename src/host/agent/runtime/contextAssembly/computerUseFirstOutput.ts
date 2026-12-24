import { INFERENCE_TIMEOUTS } from '../../../../shared/constants';
import type { InferenceOptions } from '../../../model/types';
import type { ContextAssemblyCtx } from './shared';

function firstOutputWaitMs(bytes: number, afterTimeout: boolean): number {
  if (afterTimeout) return INFERENCE_TIMEOUTS.COMPUTER_USE_RETRY_MS;
  const allowance = INFERENCE_TIMEOUTS.COMPUTER_USE_SIZE_ALLOWANCE;
  const chunks = Math.floor(bytes / allowance.bytes);
  return INFERENCE_TIMEOUTS.COMPUTER_USE_FIRST_OUTPUT_MS + Math.min(chunks * allowance.ms, allowance.maxMs);
}

export function computerUseFirstOutputOptions(
  runtime: ContextAssemblyCtx['runtime'],
  unattended: boolean,
): InferenceOptions | undefined {
  const options = runtime.inferenceOptions;
  if (unattended || options?.forceNonStreaming || options?.firstByteTimeoutMs != null
    || options?.requestTimeoutMs != null || options?.firstOutputWaitMs) return;

  // TurnState's tool list resets on each iteration and includes calls still
  // awaiting approval. Match a result in this run to its originating call.
  const completed = new Set<string>();
  for (let i = runtime.messages.length - 1; i >= 0; i--) {
    const message = runtime.messages[i];
    if (message.timestamp < runtime.stats.runStartTime) break;
    if (message.role === 'tool') {
      for (const result of message.toolResults ?? []) completed.add(result.toolCallId);
    } else if (message.role === 'assistant'
      && message.toolCalls?.some(call => call.name === 'computer_use' && completed.has(call.id))) {
      return { requireStreamOutputActivity: true, firstOutputWaitMs };
    }
  }
}
