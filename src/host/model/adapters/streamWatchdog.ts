import type { TextStreamPart, ToolSet } from 'ai';
import { SSE_FIRST_BYTE_TIMEOUT, SSE_INACTIVITY_TIMEOUT } from '../../../shared/constants';
import type { InferenceOptions } from '../types';
import { logger } from './aiSdkFetch';
import { isStreamOutputActivityPart } from './aiSdkStreamAccumulator';

type Deadline = 'first-byte' | 'stream inactivity';

export function createStreamWatchdog(model: string, attempt: number, options?: InferenceOptions) {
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
  arm(options?.firstByteTimeoutMs ?? SSE_FIRST_BYTE_TIMEOUT, 'first-byte');
  return {
    signal: controller.signal,
    get expired() { return expired; },
    dispatch(bytes: number) {
      if (requestBytes !== null || recorded) return;
      requestBytes = bytes;
      start = Date.now();
    },
    observe(part: TextStreamPart<ToolSet>) {
      if (!recorded && (part.type === 'text-delta' || part.type === 'reasoning-delta'
        || part.type === 'tool-input-start' || part.type === 'tool-input-delta' || part.type === 'tool-call')
        && isStreamOutputActivityPart(part)) report(true);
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
