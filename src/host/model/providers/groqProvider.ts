// ============================================================================
// GroqProvider - Groq API Provider 实现
// ============================================================================

import type { ModelConfig, ToolDefinition } from '../../../shared/contract';
import type { ModelMessage } from '../types';
import { BaseOpenAIProvider } from './baseOpenAIProvider';
import { convertToolsToOpenAI, convertToOpenAIMessages, convertToTextOnlyMessages } from './shared';
import { getModelMaxOutputTokens, GROQ_DEFAULT_MODEL } from '../../../shared/constants';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import { resolveProviderBaseUrl, resolveProviderApiKey } from './providerResolution';

export class GroqProvider extends BaseOpenAIProvider {
  readonly name = 'Groq';

  protected getBaseUrl(config: ModelConfig): string {
    return resolveProviderBaseUrl(config);
  }

  protected getApiKey(config: ModelConfig): string {
    return resolveProviderApiKey(config);
  }

  protected buildRequestBody(
    messages: ModelMessage[],
    tools: ToolDefinition[],
    config: ModelConfig
  ): Record<string, unknown> {
    const modelInfo = this.getModelInfo(config);
    const useToolCalling = modelInfo?.supportsTool !== false;
    const groqTools = convertToolsToOpenAI(tools);

    const model = config.model || GROQ_DEFAULT_MODEL;
    const temperature = resolveModelRequestTemperature(model, config.temperature ?? 0.7);
    const body: Record<string, unknown> = {
      model,
      messages: useToolCalling
        ? convertToOpenAIMessages(messages)
        : convertToTextOnlyMessages(messages),
      ...(temperature !== undefined ? { temperature } : {}),
      max_tokens: config.maxTokens ?? getModelMaxOutputTokens(model),
      stream: true,
      stream_options: { include_usage: true },
    };

    if (useToolCalling && groqTools.length > 0) {
      body.tools = groqTools;
      body.tool_choice = 'auto';
    }

    return body;
  }
}
