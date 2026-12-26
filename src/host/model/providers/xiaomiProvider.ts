// ============================================================================
// XiaomiProvider - 小米 MiMo (Token Plan 包月) Provider 实现
// ============================================================================

import type { ModelConfig, ToolDefinition } from '../../../shared/contract';
import type { InferenceOptions, ModelMessage } from '../types';
import { BaseOpenAIProvider } from './baseOpenAIProvider';
import { convertToolsToOpenAI, convertToOpenAIMessages, convertToTextOnlyMessages } from './shared';
import { getDefaultModelForProvider, getModelMaxOutputTokens, QUICK_LANE_NO_REASONING_EFFORT_MODELS } from '../../../shared/constants';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import { resolveModelCapabilities } from '../modelCapabilityMatrix';
import { resolveProviderBaseUrl, resolveProviderApiKey } from './providerResolution';

const XIAOMI_DEFAULT_MODEL = getDefaultModelForProvider('xiaomi');

export class XiaomiProvider extends BaseOpenAIProvider {
  readonly name = 'Xiaomi';

  protected getBaseUrl(config: ModelConfig): string {
    return resolveProviderBaseUrl(config);
  }

  protected getApiKey(config: ModelConfig): string {
    return resolveProviderApiKey(config);
  }

  // MiMo 的 thinking 由官方 `thinking` 字段控制。即使默认关闭 thinking，
  // 多轮 history 仍按 thinking-mode 保留 reasoning_content 字段，兼容之前开启
  // thinking 的 assistant 消息。
  protected isThinkingMode(_config: ModelConfig): boolean {
    return true;
  }

  protected shouldUseReasoningEffort(_config: ModelConfig): boolean {
    return false;
  }

  protected buildRequestBody(
    messages: ModelMessage[],
    tools: ToolDefinition[],
    config: ModelConfig,
    options?: InferenceOptions,
  ): Record<string, unknown> {
    const modelInfo = this.getModelInfo(config);
    const useToolCalling = modelInfo?.supportsTool !== false;
    const openaiTools = convertToolsToOpenAI(tools);

    // Sampling: align with mimo official guidance for thinking-mode models
    // (temperature=1.0, top_p=0.95). Caller-supplied config.temperature
    // wins. top_p is only set when not provided by the caller.
    const model = config.model || XIAOMI_DEFAULT_MODEL;
    const singleSystemMessage = resolveModelCapabilities(config.provider, model).requestCompat?.singleSystemMessage === true;
    const temperature = resolveModelRequestTemperature(model, config.temperature ?? 1.0);
    const body: Record<string, unknown> = {
      model,
      messages: useToolCalling
        ? convertToOpenAIMessages(messages, { thinkingMode: this.isThinkingMode(config), singleSystemMessage })
        : convertToTextOnlyMessages(messages, { singleSystemMessage }),
      ...(temperature !== undefined ? { temperature } : {}),
      top_p: 0.95,
      max_completion_tokens: config.maxTokens ?? getModelMaxOutputTokens(model),
      stream: true,
      stream_options: { include_usage: true },
      thinking: {
        type: config.reasoningEffort === 'high' || (config.thinkingBudget ?? 0) > 0
          ? 'enabled'
          : 'disabled',
      },
    };

    // This endpoint can emit reasoning even with thinking.type=disabled.
    if (options?.disableSummaryReasoning && QUICK_LANE_NO_REASONING_EFFORT_MODELS.includes(model)) {
      body.reasoning_effort = 'none';
    }

    if (useToolCalling && openaiTools.length > 0) {
      body.tools = openaiTools;
      body.tool_choice = 'auto';
    }

    return body;
  }
}
