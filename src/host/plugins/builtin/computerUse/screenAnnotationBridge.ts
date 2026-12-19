import { randomUUID } from 'node:crypto';
import { SCREEN_ANNOTATION_ACK_MS } from '../../../../shared/constants';
import type { ToolContext } from '../../../protocol/tools';

export interface ScreenAnnotationRequest {
  x: number;
  y: number;
  width: number;
  height: number;
  caption: string;
  durationMs: number;
}

export interface ScreenAnnotationBridge {
  show(request: ScreenAnnotationRequest, ctx: ToolContext): Promise<{ shown: boolean }>;
}

const pending = new Map<string, (shown: boolean) => void>();

export function settleScreenAnnotation(id: string, shown: boolean): void {
  const resolve = pending.get(id);
  if (!resolve) return;
  pending.delete(id);
  resolve(shown);
}

export function createScreenAnnotationBridge(): ScreenAnnotationBridge {
  return {
    async show(request, ctx) {
      if (ctx.abortSignal?.aborted) return { shown: false };
      const id = randomUUID();
      return await new Promise((resolve) => {
        let settled = false;
        const finish = (shown: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          pending.delete(id);
          ctx.abortSignal?.removeEventListener('abort', onAbort);
          resolve({ shown });
        };
        const onAbort = () => finish(false);
        const timer = setTimeout(() => finish(false), SCREEN_ANNOTATION_ACK_MS);
        timer.unref?.();
        pending.set(id, finish);
        ctx.abortSignal?.addEventListener('abort', onAbort, { once: true });
        try {
          ctx.emit({
            type: 'screen_annotation',
            data: { phase: 'show', id, ...request },
          });
        } catch {
          finish(false);
        }
      });
    },
  };
}
