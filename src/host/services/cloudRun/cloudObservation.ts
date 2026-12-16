import { cloudMeters } from './cloudBudget';
import type { TokenUsage } from '../core/budgetService';
import type { ModelResponse, StreamCallback, StreamChunk } from '../../model/types';
import { getDatabase } from '../core/databaseService';
import { estimateModelMessageTokens } from '../../context/tokenOptimizer';
import { estimateTokens } from '../../context/tokenEstimator';

type Route = { model: string; provider: string };
type Observed = Pick<ModelResponse, 'actualModel' | 'actualProvider' | 'fallback' | 'usage' | 'content' | 'toolCalls'>;
type RequestMessages = Parameters<typeof estimateModelMessageTokens>[0];
/** What a request sent and what has streamed back so far. */
interface CloudRequest { messages: RequestMessages; streamed: () => string }

function streamedText(chunk: string | StreamChunk): string {
  if (typeof chunk === 'string') return chunk;
  if (chunk.type === 'text' || chunk.type === 'reasoning') return chunk.content ?? '';
  if (chunk.type === 'tool_call_start') return chunk.toolCall?.name ?? '';
  if (chunk.type === 'tool_call_delta') return chunk.toolCall?.argumentsDelta ?? '';
  return '';
}

/** Keeps what a request streamed, so a stop or a response without usage can still be priced. */
export function trackCloudRequest(messages: RequestMessages, onStream: StreamCallback | undefined) {
  let streamed = '';
  return {
    messages,
    streamed: () => streamed,
    // A non-streaming request stays non-streaming.
    onStream: onStream && ((chunk: string | StreamChunk) => {
      streamed += streamedText(chunk);
      return onStream(chunk);
    }),
  };
}

function tokenUsage(requested: Route, response: Observed, request: CloudRequest): TokenUsage {
  const usage = response.usage;
  const provider = response.actualProvider ?? response.fallback?.to.provider ?? requested.provider;
  const model = response.actualModel ?? response.fallback?.to.model ?? requested.model;
  if (usage && (usage.inputTokens || usage.outputTokens || usage.cacheReadTokens || usage.cacheCreationTokens)) {
    return {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens,
      cacheCreationTokens: usage.cacheCreationTokens,
      serviceTier: usage.serviceTier,
      provider, model, source: 'provider', timestamp: Date.now(),
    };
  }
  // A stop or a response without a usage block still sent the request and received what streamed back.
  const returned = (response.content ?? '') + (response.toolCalls ?? []).map(call => JSON.stringify(call.arguments)).join('');
  const streamed = request.streamed();
  return {
    inputTokens: estimateModelMessageTokens(request.messages, provider, model),
    outputTokens: estimateTokens(streamed.length > returned.length ? streamed : returned),
    provider, model, source: 'estimated', timestamp: Date.now(),
  };
}

function recordResponse(executionId: string | undefined, requested: Route, response: Observed, request: CloudRequest) {
  if (!executionId) return;
  // Local-only hosts may expose the session port without a SQLite handle.
  const db = getDatabase().getDb?.();
  const meter = db && cloudMeters.get(db);
  return meter?.record(executionId, tokenUsage(requested, response, request));
}

export function observeCloudResponse(
  executionId: string | undefined, requested: Route, response: Observed, messages: RequestMessages,
): void {
  recordResponse(executionId, requested, response, { messages, streamed: () => '' });
}

// The outer turn can stop before dispatch or after the response. Fence only an outstanding
// engine request: its stop is priced from what was sent and streamed, and its own late
// response may replace that estimate.
export async function observeCloudRequest<T extends Observed>(
  executionId: string | undefined, requested: Route, signal: AbortSignal | undefined, pending: Promise<T>,
  request: CloudRequest,
): Promise<T> {
  if (!executionId) return pending;
  let complete: ReturnType<typeof recordResponse>;
  const interrupted = () => { complete = recordResponse(executionId, requested, {}, request); };
  if (signal?.aborted) interrupted();
  else signal?.addEventListener('abort', interrupted, { once: true });
  try {
    const response = await pending;
    if (complete) complete(tokenUsage(requested, response, request));
    else recordResponse(executionId, requested, response, request);
    return response;
  } finally {
    signal?.removeEventListener('abort', interrupted);
  }
}
