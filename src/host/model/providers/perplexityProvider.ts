// ============================================================================
// PerplexityProvider - Perplexity API Provider 实现（联网搜索）
// ============================================================================

import type { ModelConfig, ToolDefinition } from '../../../shared/contract';
import type { ModelMessage } from '../types';
import { BaseOpenAIProvider } from './baseOpenAIProvider';
import { convertToOpenAIMessages } from './shared';
import { getModelMaxOutputTokens } from '../../../shared/constants';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import { resolveProviderBaseUrl, resolveProviderApiKey } from './providerResolution';

export class PerplexityProvider extends BaseOpenAIProvider {
  readonly name = 'Perplexity';

  protected getBaseUrl(config: ModelConfig): string {
    return resolveProviderBaseUrl(config);
  }

  protected getApiKey(config: ModelConfig): string {
    return resolveProviderApiKey(config);
  }

  protected buildRequestBody(
    messages: ModelMessage[],
    _tools: ToolDefinition[],
    config: ModelConfig
  ): Record<string, unknown> {
    // Perplexity 不支持 tool calling，忽略 tools
    const model = config.model || 'sonar-pro';
    const temperature = resolveModelRequestTemperature(model, config.temperature ?? 0.7);
    return {
      model,
      messages: convertToOpenAIMessages(messages),
      ...(temperature !== undefined ? { temperature } : {}),
      max_tokens: config.maxTokens ?? getModelMaxOutputTokens(model),
      stream: true,
      stream_options: { include_usage: true },
    };
  }
}
