import { cloudMeters } from './cloudBudget';
import type { TokenUsage } from '../core/budgetService';
import type { ModelResponse, StreamCallback, StreamChunk } from '../../model/types';
import { getDatabase } from '../core/databaseService';
import { estimateModelMessageTokens } from '../../context/tokenOptimizer';
import { estimateTokens } from '../../context/tokenEstimator';

type Route = { model: string; provider: string };
type Observed = Pick<ModelResponse, 'actualModel' | 'actualProvider' | 'fallback' | 'usage' | 'content' | 'toolCalls'>;
type RequestMessages = Parameters<typeof estimateModelMessageTokens>[0];
/** What a request sent, what has streamed back so far, and live update hooks. */
interface CloudRequest {
  messages: RequestMessages;
  streamed: () => string;
  liveOutputTokens?: () => number;
  streamUsage?: () => ModelResponse['usage'] | undefined;
  subscribe?: (listener: () => void) => () => void;
}

function streamedText(chunk: string | StreamChunk): string {
  if (typeof chunk === 'string') return chunk;
  if (chunk.type === 'text' || chunk.type === 'reasoning') return chunk.content ?? '';
  if (chunk.type === 'tool_call_start') return chunk.toolCall?.name ?? '';
  if (chunk.type === 'tool_call_delta') return chunk.toolCall?.argumentsDelta ?? '';
  return '';
}

function hasProviderUsage(usage: ModelResponse['usage'] | undefined): usage is NonNullable<ModelResponse['usage']> {
  return Boolean(
    usage
    && (usage.inputTokens || usage.outputTokens || usage.cacheReadTokens || usage.cacheCreationTokens),
  );
}

function resolvedRoute(requested: Route, response: Observed): Route {
  return {
    provider: response.actualProvider ?? response.fallback?.to.provider ?? requested.provider,
    model: response.actualModel ?? response.fallback?.to.model ?? requested.model,
  };
}

function providerTokenUsage(
  requested: Route,
  response: Observed,
  usage: NonNullable<ModelResponse['usage']>,
): TokenUsage {
  const { provider, model } = resolvedRoute(requested, response);
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    serviceTier: usage.serviceTier,
    provider, model, source: 'provider', timestamp: Date.now(),
  };
}

/** Tracks streamed output and provider usage chunks so in-flight cloud spend updates the ledger live. */
export function trackCloudRequest(messages: RequestMessages, onStream: StreamCallback | undefined) {
  let streamed = '';
  let outputTokens = 0;
  let charsSinceExact = 0;
  let reportedUsage: ModelResponse['usage'] | undefined;
  let listener: (() => void) | undefined;
  const notify = () => { listener?.(); };
  return {
    messages,
    streamed: () => streamed,
    liveOutputTokens: () => outputTokens || estimateTokens(streamed),
    streamUsage: () => reportedUsage,
    subscribe: (fn: () => void) => {
      listener = fn;
      return () => { if (listener === fn) listener = undefined; };
    },
    // A non-streaming request stays non-streaming.
    onStream: onStream && ((chunk: string | StreamChunk) => {
      if (typeof chunk !== 'string' && chunk.type === 'usage') {
        if (chunk.inputTokens || chunk.outputTokens || chunk.cacheReadTokens || chunk.cacheCreationTokens) {
          reportedUsage = {
            inputTokens: chunk.inputTokens ?? reportedUsage?.inputTokens ?? 0,
            outputTokens: chunk.outputTokens ?? reportedUsage?.outputTokens ?? 0,
            cacheReadTokens: chunk.cacheReadTokens ?? reportedUsage?.cacheReadTokens,
            cacheCreationTokens: chunk.cacheCreationTokens ?? reportedUsage?.cacheCreationTokens,
          };
          notify();
        }
      } else if (typeof chunk !== 'string' && chunk.type === 'token_estimate') {
        if (typeof chunk.outputTokens === 'number' && Number.isFinite(chunk.outputTokens) && chunk.outputTokens > outputTokens) {
          outputTokens = Math.ceil(chunk.outputTokens);
          notify();
        }
      } else {
        const delta = streamedText(chunk);
        if (delta) {
          streamed += delta;
          charsSinceExact += delta.length;
          if (streamed.length <= 2048 || charsSinceExact >= 4096) {
            outputTokens = Math.max(outputTokens, estimateTokens(streamed));
            charsSinceExact = 0;
          } else {
            outputTokens += estimateTokens(delta);
          }
          notify();
        }
      }
      return onStream(chunk);
    }),
  };
}

function finalTokenUsage(
  requested: Route,
  response: Observed,
  request: CloudRequest,
  inputTokens: number,
): TokenUsage {
  const usage = hasProviderUsage(response.usage) ? response.usage : request.streamUsage?.();
  if (hasProviderUsage(usage)) {
    return providerTokenUsage(requested, response, usage);
  }
  const { provider, model } = resolvedRoute(requested, response);
  const returned = (response.content ?? '') + (response.toolCalls ?? []).map(call => JSON.stringify(call.arguments)).join('');
  const streamed = request.streamed();
  return {
    inputTokens,
    outputTokens: estimateTokens(streamed.length > returned.length ? streamed : returned),
    provider, model, source: 'estimated', timestamp: Date.now(),
  };
}

// Persists live in-flight cloud spend as the request starts and streams, then finalizes with
// authoritative provider usage (or marks incomplete on paid routes when provider usage is absent).
// If cancelled mid-flight, only that same invocation's late provider usage may reconcile the row.
export async function observeCloudRequest<T extends Observed>(
  executionId: string | undefined, requested: Route, signal: AbortSignal | undefined, pending: Promise<T>,
  request: CloudRequest,
): Promise<T> {
  if (!executionId) return pending;
  // Local-only hosts may expose the session port without a SQLite handle.
  const db = getDatabase().getDb?.();
  const meter = db && cloudMeters.get(db);
  if (!meter) return pending;

  const inputTokens = estimateModelMessageTokens(request.messages, requested.provider, requested.model);
  const liveUsage = (): TokenUsage => {
    const streamed = request.streamed();
    const outputTokens = request.liveOutputTokens ? request.liveOutputTokens() : estimateTokens(streamed);
    const streamUsage = request.streamUsage?.();
    if (hasProviderUsage(streamUsage)) {
      return providerTokenUsage(requested, {}, {
        ...streamUsage,
        outputTokens: Math.max(streamUsage.outputTokens, outputTokens),
      });
    }
    return {
      inputTokens,
      outputTokens,
      provider: requested.provider,
      model: requested.model,
      source: 'estimated',
      timestamp: Date.now(),
    };
  };

  const live = meter.beginLive(executionId, liveUsage());
  if (!live) return pending;

  const unsubscribe = request.subscribe?.(() => live.update(liveUsage()));
  const interrupted = () => {
    unsubscribe?.();
    live.finish(finalTokenUsage(requested, {}, request, inputTokens));
  };
  if (signal?.aborted) interrupted();
  else signal?.addEventListener('abort', interrupted, { once: true });

  try {
    const response = await pending;
    unsubscribe?.();
    const finalUsage = finalTokenUsage(requested, response, request, inputTokens);
    if (signal?.aborted) live.reconcile(finalUsage);
    else live.finish(finalUsage);
    return response;
  } catch (err) {
    unsubscribe?.();
    live.finish(finalTokenUsage(requested, {}, request, inputTokens));
    throw err;
  } finally {
    unsubscribe?.();
    signal?.removeEventListener('abort', interrupted);
  }
}
