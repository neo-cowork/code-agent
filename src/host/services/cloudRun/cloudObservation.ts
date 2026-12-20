import { resolveModelMaxOutputTokens } from '../../model/modelLimits';
import { CloudBudget, cloudMeters, boundCloudExecutions } from './cloudBudget';
import type { TokenUsage } from '../core/budgetService';
import type { ModelResponse, StreamCallback, StreamChunk } from '../../model/types';
import { getDatabase } from '../core/databaseService';
import { estimateModelMessageTokens } from '../../context/tokenOptimizer';
import { estimateImageTokens, estimateTokens } from '../../context/tokenEstimator';

export const cloudSingleRequestOptions = {
  cloudSingleRequest: true, disableProviderTransientRetry: true, disableRuntimeNetworkRetry: true,
} as const;

type Route = { model: string; provider: string; maxTokens?: number };
type Observed = Pick<ModelResponse, 'actualModel' | 'actualProvider' | 'fallback' | 'usage' | 'content' | 'toolCalls'>;
type Usage = NonNullable<ModelResponse['usage']>;
type RequestMessages = Parameters<typeof estimateModelMessageTokens>[0];
/** What a request sent, what has streamed back so far, and live update hooks. */
interface CloudRequest {
  messages: RequestMessages;
  onStream?: StreamCallback;
  streamed: () => string;
  liveOutputTokens?: () => number;
  streamUsage?: () => Partial<Usage> | undefined;
  subscribe?: (listener: () => void) => () => void;
}

function streamedText(chunk: string | StreamChunk): string {
  if (typeof chunk === 'string') return chunk;
  if (chunk.type === 'text' || chunk.type === 'reasoning') return chunk.content ?? '';
  if (chunk.type === 'tool_call_start') return chunk.toolCall?.name ?? '';
  if (chunk.type === 'tool_call_delta') return chunk.toolCall?.argumentsDelta ?? '';
  return '';
}

function completeUsage(usage?: Partial<Usage>): usage is Usage {
  return usage?.inputTokens !== undefined && usage.outputTokens !== undefined && !usage.usageIncomplete;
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
  let reportedUsage: Partial<Usage> | undefined;
  // A count received before further output cannot settle that output.
  let reportedOutput = 0;
  const outputAdvanced = () => {
    if (reportedUsage) reportedUsage.outputTokens = undefined;
    notify();
  };
  let listener: (() => void) | undefined;
  const notify = () => { listener?.(); };
  return {
    messages,
    streamed: () => streamed,
    liveOutputTokens: () => Math.max(reportedOutput, outputTokens || estimateTokens(streamed)),
    streamUsage: () => reportedUsage,
    subscribe: (fn: () => void) => {
      listener = fn;
      return () => { if (listener === fn) listener = undefined; };
    },
    // A non-streaming request stays non-streaming.
    onStream: onStream && ((chunk: string | StreamChunk) => {
      if (typeof chunk !== 'string' && chunk.type === 'usage') {
        // Normalizers may have filled either side with a display default.
        // A further partial chunk cannot prove which side was missing.
        const incomplete = chunk.usageIncomplete || (reportedUsage?.usageIncomplete
          && (chunk.inputTokens === undefined || chunk.outputTokens === undefined));
        reportedUsage = {
          ...(incomplete ? { usageIncomplete: true } : {}),
          inputTokens: chunk.inputTokens ?? reportedUsage?.inputTokens,
          outputTokens: chunk.outputTokens ?? reportedUsage?.outputTokens,
          cacheReadTokens: chunk.cacheReadTokens ?? reportedUsage?.cacheReadTokens,
          cacheCreationTokens: chunk.cacheCreationTokens ?? reportedUsage?.cacheCreationTokens,
        };
        reportedOutput = Math.max(reportedOutput, chunk.outputTokens ?? 0);
        notify();
      } else if (typeof chunk !== 'string' && chunk.type === 'token_estimate') {
        if (typeof chunk.outputTokens === 'number' && Number.isFinite(chunk.outputTokens) && chunk.outputTokens > outputTokens) {
          outputTokens = Math.ceil(chunk.outputTokens);
          outputAdvanced();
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
          outputAdvanced();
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
  const usage = completeUsage(response.usage) ? response.usage : request.streamUsage?.();
  if (completeUsage(usage)) {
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
  executionId: string | undefined, requested: Route, signal: AbortSignal | undefined, pending: Promise<T> | ((maxTokens?: number, dispatchSignal?: AbortSignal) => Promise<T>),
  request: CloudRequest, tools: readonly unknown[] = [],
): Promise<T> {
  // Already-issued observations must always settle, even over budget. All
  // production dispatchers pass a factory so no bytes leave before commit.
  const send = (maxTokens?: number) => typeof pending === 'function' ? pending(maxTokens) : pending;
  if (!executionId) return send();
  // Local-only hosts may expose the session port without a SQLite handle.
  let db;
  try {
    db = getDatabase().getDb?.();
  } catch (error) {
    if (boundCloudExecutions.has(executionId)) CloudBudget.deny('request', 'read_failed', null, null);
    throw error;
  }
  const meter = db && cloudMeters.get(db);
  if (!meter) {
    if (typeof pending === 'function' && boundCloudExecutions.has(executionId)) {
      CloudBudget.deny('request', 'missing', null, null);
    }
    return send();
  }

  const inputTokens = estimateModelMessageTokens(request.messages, requested.provider, requested.model);
  const liveUsage = (): TokenUsage => {
    const streamed = request.streamed();
    const outputTokens = request.liveOutputTokens ? request.liveOutputTokens() : estimateTokens(streamed);
    const streamUsage = request.streamUsage?.();
    if (streamUsage) {
      return providerTokenUsage(requested, {}, {
        ...streamUsage,
        inputTokens: streamUsage.usageIncomplete
          ? Math.max(inputTokens, streamUsage.inputTokens ?? 0)
          : streamUsage.inputTokens ?? inputTokens,
        outputTokens: Math.max(streamUsage.outputTokens ?? 0, outputTokens),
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

  const dispatch = typeof pending === 'function';
  if (dispatch) signal?.throwIfAborted();
  const hold = dispatch ? meter.reserve(executionId, liveUsage(), () => {
    // Byte fallback bounds text tokenization more conservatively than a
    // display estimate. Include serialized tool schemas and message framing.
    const bytes = (items: readonly unknown[]) => items.length ? Buffer.byteLength(JSON.stringify(items)) : 0;
    // Encoded image bytes aren't text tokens. Account for visual input
    // separately and retain all text, thinking and compaction fields.
    let images = 0;
    const framed = request.messages.map(message => {
      if (!Array.isArray(message.content)) return message;
      return { ...message, content: message.content.map(part => {
        if (part.type !== 'image') return part;
        images += Math.max(estimateImageTokens({}), estimateImageTokens(
          { data: part.source?.data }, requested.provider, requested.model));
        return { type: part.type };
      }) };
    });
    return {
      promptBound: Math.max(inputTokens, bytes(framed) + images) + bytes(tools),
      requested: requested.maxTokens ?? resolveModelMaxOutputTokens(requested.model, requested.provider),
    };
  }) : undefined;
  const live = dispatch ? hold?.live : meter.beginLive(executionId, liveUsage());
  if (!live) return send();

  // A legacy provider may invoke this callback from an EventEmitter.
  // Never throw through it. Abort its transport and reject the owning call.
  const stop = hold?.maxTokens !== undefined && request.onStream ? new AbortController() : undefined;
  const failure = stop && new Promise<never>((_, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true });
  });
  const unsubscribe = request.subscribe?.(() => {
    if (stop?.signal.aborted) return;
    try {
      live.update(liveUsage());
    } catch (error) {
      if (stop) stop.abort(error);
      else throw error;
    }
  });
  const interrupted = () => {
    unsubscribe?.();
    live.finish(finalTokenUsage(requested, {}, request, inputTokens));
  };
  if (signal?.aborted) interrupted();
  else signal?.addEventListener('abort', interrupted, { once: true });

  try {
    const response = stop && failure && typeof pending === 'function'
      ? await Promise.race([failure, pending(hold?.maxTokens,
        signal ? AbortSignal.any([signal, stop.signal]) : stop.signal)])
      : await send(hold?.maxTokens);
    unsubscribe?.();
    const finalUsage = finalTokenUsage(requested, response, request, inputTokens);
    if (signal?.aborted) live.reconcile(finalUsage);
    else live.finish(finalUsage);
    return response;
  } catch (err) {
    unsubscribe?.();
    live.finish(finalTokenUsage(requested, {}, request, inputTokens));
    throw stop?.signal.reason ?? err;
  } finally {
    unsubscribe?.();
    signal?.removeEventListener('abort', interrupted);
  }
}
