// ============================================================================
// OpenAIProvider - OpenAI API Provider 实现
// ============================================================================

import type { ModelConfig, ToolDefinition } from '../../../shared/contract';
import type { ModelMessage } from '../types';
import { BaseOpenAIProvider } from './baseOpenAIProvider';
import { convertToolsToOpenAI, convertToOpenAIMessages } from './shared';
import { resolveModelMaxOutputTokens } from '../modelLimits';
import { resolveProviderBaseUrl, resolveProviderApiKey } from './providerResolution';
import { createLogger } from '../../services/infra/logger';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import { resolveModelCapabilities } from '../modelCapabilityMatrix';

const logger = createLogger('OpenAIProvider');

export class OpenAIProvider extends BaseOpenAIProvider {
  readonly name = 'OpenAI';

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
    const openaiTools = convertToolsToOpenAI(tools);

    const model = config.model || 'gpt-4o';
    const requestCompat = resolveModelCapabilities(config.provider, model).requestCompat;
    const temperature = resolveModelRequestTemperature(model, config.temperature ?? 0.7, config.provider ?? 'openai');
    const body: Record<string, unknown> = {
      model,
      // custom-* 在 legacy 回退路径也必须按 (provider, model) 矩阵判定，不能因同名
      // DeepSeek 模型被 OpenAIProvider 类吞掉而漏 reasoning_content 兼容字段。
      messages: convertToOpenAIMessages(messages, {
        thinkingMode: requestCompat?.deepseekReasoningContent === true,
        singleSystemMessage: requestCompat?.singleSystemMessage === true,
      }),
      ...(temperature !== undefined ? { temperature } : {}),
      max_tokens: config.maxTokens ?? resolveModelMaxOutputTokens(model, config.provider),
      stream: true,
      stream_options: { include_usage: true },
    };

    if (config.responseFormat) {
      body.response_format = config.responseFormat;
      logger.debug('OpenAI: Using response_format:', config.responseFormat.type);
    }

    if (openaiTools.length > 0) {
      body.tools = openaiTools;
      body.tool_choice = 'auto';
    }

    return body;
  }
}
