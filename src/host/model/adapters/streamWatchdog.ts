import type { TextStreamPart, ToolSet } from 'ai';
import { RepeatedFirstOutputTimeout } from '../../../shared/modelErrorDiagnostics';
import { INFERENCE_TIMEOUTS, SSE_FIRST_BYTE_TIMEOUT, SSE_INACTIVITY_TIMEOUT } from '../../../shared/constants';
import type { InferenceOptions } from '../types';
import { logger } from './aiSdkFetch';
import { isStreamOutputActivityPart } from './aiSdkStreamAccumulator';

type Deadline = 'first-byte' | 'stream inactivity';

export function createStreamWatchdog(model: string, attempt: number, timeoutRetries: number, options?: InferenceOptions) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  let expired: Deadline | null = null;
  let start = Date.now();
  let requestBytes: number | null = null;
  let recorded = false;
  function arm(ms: number, kind: Deadline) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      expired = kind;
      controller.abort();
    }, ms);
  }
  function report(hasOutput: boolean) {
    if (recorded) return;
    recorded = true;
    const elapsedMs = Date.now() - start;
    const info = { model, attempt, requestBytes, hasOutput, firstOutputMs: hasOutput ? elapsedMs : null, elapsedMs };
    logger.info(`stream_first_output ${JSON.stringify(info)}`);
    try {
      options?.onStreamFirstOutput?.(info);
    } catch {
      logger.warn('Failed to record stream timing');
    }
  }
  // Keep a guard even if the SDK stalls before fetch. Only the computer-task
  // deadline restarts at actual dispatch, when the serialized byte count is known.
  const wait = options?.firstOutputWaitMs;
  const afterTimeout = timeoutRetries > 0;
  arm(wait?.(0, afterTimeout) ?? options?.firstByteTimeoutMs ?? SSE_FIRST_BYTE_TIMEOUT, 'first-byte');
  return {
    signal: controller.signal,
    // Some SDK streams close cleanly on abort instead of yielding an error.
    checkAbort(signal: AbortSignal) {
      if (wait) signal.throwIfAborted();
    },
    failure(err: unknown, maxRetries: number, signal?: AbortSignal) {
      const timedOutKind = signal?.aborted ? null : expired;
      const watchdogTimedOut = timedOutKind !== null;
      const computerSilence = !!wait && timedOutKind === 'first-byte';
      const msg = watchdogTimedOut ? `${timedOutKind} timeout` : err instanceof Error ? err.message : String(err);
      // Keep the transport classification, including when the SDK reports AbortError.
      const effectiveErr = computerSilence && afterTimeout
        ? new RepeatedFirstOutputTimeout(err)
        : watchdogTimedOut ? new Error(msg, { cause: err }) : err;
      // The extra computer-task attempt does not spend the 429/network budget.
      const timeoutMax = computerSilence ? 1 : INFERENCE_TIMEOUTS.TIMEOUT_RETRY_MAX;
      const retryIndex = computerSilence ? timeoutRetries : attempt - 1 - (wait ? timeoutRetries : 0);
      const retryMax = computerSilence ? Math.min(timeoutMax, maxRetries) : maxRetries;
      return { timedOutKind, watchdogTimedOut, computerSilence, msg, effectiveErr, timeoutMax, retryIndex, retryMax };
    },
    dispatch(bytes: number) {
      if (requestBytes !== null || recorded) return;
      requestBytes = bytes;
      start = Date.now();
      if (wait) arm(wait(bytes, afterTimeout), 'first-byte');
    },
    observe(part: TextStreamPart<ToolSet>) {
      const output = (part.type === 'text-delta' || part.type === 'reasoning-delta'
        || part.type === 'tool-input-start' || part.type === 'tool-input-delta' || part.type === 'tool-call')
        && isStreamOutputActivityPart(part);
      if (output) report(true);
      if (wait && !recorded) return;
      if (options?.requireStreamOutputActivity ? isStreamOutputActivityPart(part) : part.type !== 'start') {
        arm(options?.inactivityTimeoutMs ?? SSE_INACTIVITY_TIMEOUT, 'stream inactivity');
      }
    },
    stop() {
      clearTimeout(timer);
      report(false);
    },
  };
}
