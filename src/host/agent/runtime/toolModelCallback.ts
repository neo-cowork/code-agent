import type { RuntimeContext } from './runtimeContext';
import { cloudSingleRequestOptions, observeCloudRequest, trackCloudRequest } from '../../services/cloudRun/cloudObservation';

/** Non-streaming, tool-free inference for nested tool generation. */
export function toolModelCallback(ctx: RuntimeContext): (prompt: string) => Promise<string> {
  return async (prompt: string): Promise<string> => {
    const messages = [{ role: 'user' as const, content: prompt }];
    const response = await observeCloudRequest(
      ctx.runId,
      ctx.modelConfig,
      undefined,
      maxTokens => maxTokens === undefined
        ? ctx.modelRouter.inference(messages, [], ctx.modelConfig)
        : ctx.modelRouter.inference(messages, [], { ...ctx.modelConfig, maxTokens }, undefined, undefined,
          cloudSingleRequestOptions),
      trackCloudRequest(messages, undefined),
    );
    return typeof response.content === 'string' ? response.content : '';
  };
}
