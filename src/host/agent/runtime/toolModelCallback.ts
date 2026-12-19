import type { RuntimeContext } from './runtimeContext';
import { observeCloudRequest, trackCloudRequest } from '../../services/cloudRun/cloudObservation';

/** Non-streaming, tool-free inference for nested tool generation. */
export function toolModelCallback(ctx: RuntimeContext): (prompt: string) => Promise<string> {
  return async (prompt: string): Promise<string> => {
    const messages = [{ role: 'user' as const, content: prompt }];
    const response = await observeCloudRequest(
      ctx.runId,
      ctx.modelConfig,
      undefined,
      ctx.modelRouter.inference(messages, [], ctx.modelConfig),
      trackCloudRequest(messages, undefined),
    );
    return typeof response.content === 'string' ? response.content : '';
  };
}
