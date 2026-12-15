// ============================================================================
// QwenProvider - 通义千问 API Provider 实现
// ============================================================================

import type { ModelConfig, ToolDefinition } from '../../../shared/contract';
import type { InferenceOptions, ModelMessage } from '../types';
import { BaseOpenAIProvider } from './baseOpenAIProvider';
import { convertToolsToOpenAI, convertToOpenAIMessages, convertToTextOnlyMessages } from './shared';
import { getModelMaxOutputTokens } from '../../../shared/constants';
import { resolveModelCapabilities } from '../modelCapabilityMatrix';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import { resolveProviderBaseUrl, resolveProviderApiKey } from './providerResolution';

export class QwenProvider extends BaseOpenAIProvider {
  readonly name = 'Qwen';

  protected getBaseUrl(config: ModelConfig): string {
    return resolveProviderBaseUrl(config);
  }

  protected getApiKey(config: ModelConfig): string {
    return resolveProviderApiKey(config);
  }

  protected buildRequestBody(
    messages: ModelMessage[],
    tools: ToolDefinition[],
    config: ModelConfig,
    options?: InferenceOptions
  ): Record<string, unknown> {
    const modelInfo = this.getModelInfo(config);
    const useToolCalling = modelInfo?.supportsTool !== false;
    const qwenTools = convertToolsToOpenAI(tools);

    const model = config.model || 'qwen-max';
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

    if (useToolCalling && qwenTools.length > 0) {
      body.tools = qwenTools;
      body.tool_choice = 'auto';
    }

    // 逐轮「联网搜索」开关（默认开）：用户关掉时这一轮不挂百炼搜索，矩阵裁决让位。
    if (
      options?.searchEnabled !== false
      && resolveModelCapabilities('qwen', config.model).search?.mode === 'bailian-enable-search'
    ) {
      body.enable_search = true;
    }

    return body;
  }
}
