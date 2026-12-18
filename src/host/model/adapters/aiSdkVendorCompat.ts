import type { ModelConfig } from '../../../shared/contract';
import {
  API_VERSIONS,
  CUSTOM_NO_REASONING_EFFORT_MODELS,
  DEFAULT_ENGINE_LOW_REASONING_EFFORT_MODELS,
} from '../../../shared/constants';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import {
  buildClaudeApi20261021ContextManagement,
  extractAssistantCompactionBlocks,
  isClaudeApi20261021Enabled,
} from '../claudeApi20261021';
import { resolveModelInfo } from '../modelInfo';
import { resolveModelCapabilities } from '../modelCapabilityMatrix';
import { resolveAdapterProtocol } from './aiSdkProtocol';

export function resolveAiSdkReasoning(config: ModelConfig) {
  if (!config.reasoningEffort || config.reasoningEffort === 'max'
    || (config.provider === 'custom' && CUSTOM_NO_REASONING_EFFORT_MODELS.includes(config.model))
    || resolveModelInfo(config.provider, config.model)?.thinking?.kind === 'none') return undefined;
  return config.reasoningEffort;
}

// ── 国内 thinking 模型（zhipu/moonshot/xiaomi）的 openai-compatible vendor quirks，迁自各 legacy
//    provider class 的 buildRequestBody。全部走 openai-compatible 官方支持的 settings：
//    includeUsage（stream_options.include_usage）/ headers / transformRequestBody（注入 vendor body 字段）。
//    reasoning_content 由 openai-compatible 原生映射成 reasoning-delta；zhipu 三态端点已由
//    resolveProviderBaseUrl 处理、并发 limiter 在 inferenceViaAiSdk 层套，故此处不重复。──
interface OpenAICompatVendorSettings {
  includeUsage?: boolean;
  headers?: Record<string, string>;
  transformRequestBody?: (body: Record<string, unknown>) => Record<string, unknown>;
}

function withDeepSeekReasoningContentCompat(
  config: ModelConfig,
  vendorTransform?: (body: Record<string, unknown>) => Record<string, unknown>,
): ((body: Record<string, unknown>) => Record<string, unknown>) | undefined {
  if (resolveModelCapabilities(config.provider, config.model).requestCompat?.deepseekReasoningContent !== true) {
    return vendorTransform;
  }
  return (body) => {
    const transformed = vendorTransform ? vendorTransform(body) : body;
    if (!Array.isArray(transformed.messages)) return transformed;
    return {
      ...transformed,
      // Array.isArray 把 unknown 窄化成 any[]，逐元素按 unknown 处理避开 unsafe-return
      messages: (transformed.messages as unknown[]).map((message) => {
        if (
          !message
          || typeof message !== 'object'
          || (message as Record<string, unknown>).role !== 'assistant'
          || Object.prototype.hasOwnProperty.call(message, 'reasoning_content')
        ) return message;
        // DeepSeek 要求所有历史 assistant 消息回传该字段；AI SDK 已把历史
        // thinking 归一为 content parts 时，空字符串仍是服务端认可的占位形状。
        return { ...(message as Record<string, unknown>), reasoning_content: '' };
      }),
    };
  };
}

function extractSystemMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as unknown[])
    .map((part) => {
      if (!part || typeof part !== 'object') return '';
      const text = (part as Record<string, unknown>).text;
      return typeof text === 'string' ? text : '';
    })
    .filter((text) => text.length > 0)
    .join('\n\n');
}

function collapseChatCompletionSystemMessages(messages: unknown[]): unknown[] {
  const systemRecords: Array<Record<string, unknown>> = [];
  for (const item of messages) {
    if (item && typeof item === 'object' && (item as Record<string, unknown>).role === 'system') {
      systemRecords.push(item as Record<string, unknown>);
    }
  }
  if (systemRecords.length <= 1) return messages;

  const mergedContent = systemRecords
    .map((record) => extractSystemMessageText(record.content))
    .filter((text) => text.length > 0)
    .join('\n\n');
  const headSystem: Record<string, unknown> = {
    ...systemRecords[0],
    role: 'system',
    content: mergedContent,
  };
  const nonSystem = messages.filter(
    (item) => !item || typeof item !== 'object' || (item as Record<string, unknown>).role !== 'system',
  );
  return [headSystem, ...nonSystem];
}

function withSingleSystemMessageCompat(
  config: ModelConfig,
  vendorTransform?: (body: Record<string, unknown>) => Record<string, unknown>,
): ((body: Record<string, unknown>) => Record<string, unknown>) | undefined {
  if (resolveModelCapabilities(config.provider, config.model).requestCompat?.singleSystemMessage !== true) {
    return vendorTransform;
  }
  return (body) => {
    const transformed = vendorTransform ? vendorTransform(body) : body;
    if (!Array.isArray(transformed.messages)) return transformed;
    const collapsed = collapseChatCompletionSystemMessages(transformed.messages as unknown[]);
    if (collapsed === transformed.messages) return transformed;
    return { ...transformed, messages: collapsed };
  };
}

// ── ADR-068 刀 2：B1 续接请求（末条 assistant prefix）的 vendor body 注入 ──
// prefix-param 档有两种参数形状，按能力表 streamResume.param 分发（缺省 'prefix'）：
// - 'prefix'（deepseek）：顶层 body 键 prefix:true + /beta 端点
//   （api-docs.deepseek.com/zh-cn/guides/chat_prefix_completion）。@ai-sdk/deepseek 不暴露
//   该形状，transformRequestBody 手搓顶层 body 参数（reasoning_effort 同先例）；
// - 'partial'（moonshot）：官方 Partial Mode——partial:true 打在末条 assistant 消息对象上
//   （不是顶层 body 键），主端点不变（platform.kimi.com/docs/guide/use-partial-mode-feature-of-kimi-api）。
// 注入条件双重收紧：档位 prefix-param + body.messages 末条 assistant——后者是 B1 续接请求的
// 独有形状（正常请求末条恒为 user/tool），防参数泄漏进正常请求。端点切换不在 body 层，
// 由 adapter 重建 model 时按能力表 endpointPath 处理（缺省不切）。
function withStreamResumePrefixCompat(
  config: ModelConfig,
  vendorTransform?: (body: Record<string, unknown>) => Record<string, unknown>,
): ((body: Record<string, unknown>) => Record<string, unknown>) | undefined {
  const streamResume = resolveModelCapabilities(config.provider, config.model).streamResume;
  if (streamResume?.mode !== 'prefix-param') {
    return vendorTransform;
  }
  const param = streamResume.param ?? 'prefix';
  return (body) => {
    const transformed = vendorTransform ? vendorTransform(body) : body;
    const messages = Array.isArray(transformed.messages) ? (transformed.messages as unknown[]) : [];
    const last = messages[messages.length - 1];
    if (!last || typeof last !== 'object' || (last as Record<string, unknown>).role !== 'assistant') {
      return transformed;
    }
    if (param === 'partial') {
      // Moonshot：partial:true 是消息级标记，只打在末条 assistant 上，其余消息原样保留。
      return {
        ...transformed,
        messages: [...messages.slice(0, -1), { ...(last as Record<string, unknown>), partial: true }],
      };
    }
    return { ...transformed, prefix: true };
  };
}

// 白名单模型固定 reasoning_effort:'low'。名单外原样交还内层 transform（可能为 undefined），
// 请求体与改动前逐字段相同。名单内：滑块 / SDK 已经写上的其它档位不转发，一律改成 low；
// 已经是 low 则不动对象。deepseek 自己的 effort 映射与 prefix 兼容先跑，本层只补这一个字段。
function withDefaultEngineLowReasoningEffort(
  config: ModelConfig,
  vendorTransform?: (body: Record<string, unknown>) => Record<string, unknown>,
): ((body: Record<string, unknown>) => Record<string, unknown>) | undefined {
  if (!DEFAULT_ENGINE_LOW_REASONING_EFFORT_MODELS.includes(config.model)) {
    return vendorTransform;
  }
  return (body) => {
    const transformed = vendorTransform ? vendorTransform(body) : body;
    if (transformed.reasoning_effort === 'low') return transformed;
    return { ...transformed, reasoning_effort: 'low' };
  };
}

export function buildVendorCompatSettings(config: ModelConfig, options?: { searchEnabled?: boolean }): OpenAICompatVendorSettings {
  let settings: OpenAICompatVendorSettings;
  switch (config.provider) {
    case 'zhipu':
      // GLM：仅 stream_options include_usage（并发 limiter 在 inferenceViaAiSdk 层，不在 body）。
      settings = { includeUsage: true };
      break;
    case 'deepseek':
      // DeepSeek thinking-mode：reasoning_effort 随 config 走（legacy DeepSeekProvider 有此映射，
      // 默认引擎此前没有——thinking/effort 逐轮设置在默认引擎上从未到过请求体，QE-01 真机抓获）。
      settings = {
        includeUsage: true,
        ...(config.reasoningEffort
          ? { transformRequestBody: (b: Record<string, unknown>) => ({ ...b, reasoning_effort: config.reasoningEffort }) }
          : {}),
      };
      break;
    case 'moonshot':
      // Kimi K2.5 thinking-mode 官方采样 temp=1.0/top_p=0.95 + 自报 UA（沿用 legacy MoonshotProvider）；
      // Kimi K3.1 Pro 等目录标记不支持 temperature 的模型省略 temperature，不写死 1.0。
      settings = {
        includeUsage: true,
        headers: { 'User-Agent': 'claude-code/1.0' },
        transformRequestBody: (b) => {
          const out: Record<string, unknown> = { ...b };
          const resolvedTemp = resolveModelRequestTemperature(
            config.model,
            typeof b.temperature === 'number' ? b.temperature : 1.0,
            config.provider,
          );
          if (resolvedTemp === undefined) {
            delete out.temperature;
          } else {
            out.temperature = resolvedTemp;
            out.top_p = b.top_p ?? 0.95;
          }
          return out;
        },
      };
      break;
    case 'qwen':
      // 百炼搜索的开关归能力矩阵所有；未声明的模型不可被默认开启。
      // 逐轮「联网搜索」开关是第二道闸：用户这一轮关了联网，矩阵裁决让位（默认 undefined = 开）。
      // 🔴 这里是 qwen 在【默认引擎】上的唯一注入点——legacy 的 qwenProvider.buildRequestBody
      // 只在 CODE_AGENT_MODEL_ENGINE=legacy 时才跑到，两处都要挂闸才算真接线。
      settings = options?.searchEnabled !== false
        && resolveModelCapabilities(config.provider, config.model).search?.mode === 'bailian-enable-search'
        ? {
          includeUsage: true,
          transformRequestBody: (b) => ({ ...b, enable_search: true }),
        }
        : { includeUsage: true };
      break;
    case 'xiaomi': {
      // MiMo：thinking 字段（enabled/disabled 由 reasoningEffort/thinkingBudget 决定）+ 官方采样
      // temp=1.0/top_p=0.95 + 用 max_completion_tokens 而非 max_tokens（沿用 legacy XiaomiProvider）。
      const explicitOff = config.thinkingEnabled === false
        && resolveModelCapabilities(config.provider, config.model).requestCompat?.thinkingOffViaReasoningEffort;
      const thinkingEnabled = !explicitOff && (config.reasoningEffort === 'high'
        || (config.reasoningEffort as string | undefined) === 'xhigh'
        || (config.thinkingBudget ?? 0) > 0);
      settings = {
        includeUsage: true,
        transformRequestBody: (b) => {
          const out: Record<string, unknown> = {
            ...b,
            top_p: b.top_p ?? 0.95,
            ...(explicitOff ? { reasoning_effort: 'none' } : {}),
            thinking: { type: thinkingEnabled ? 'enabled' : 'disabled' },
          };
          const resolvedTemp = resolveModelRequestTemperature(
            config.model,
            typeof b.temperature === 'number' ? b.temperature : 1.0,
            config.provider,
          );
          if (resolvedTemp === undefined) {
            delete out.temperature;
          } else {
            out.temperature = resolvedTemp;
          }
          if (out.max_tokens != null && out.max_completion_tokens == null) {
            out.max_completion_tokens = out.max_tokens;
            delete out.max_tokens;
          }
          return out;
        },
      };
      break;
    }
    default:
      settings = { includeUsage: true };
  }
  const finalSettings = { ...settings };
  if (resolveModelCapabilities(config.provider, config.model).requestCompat?.noStreamOptions === true) {
    delete finalSettings.includeUsage;
  }
  return {
    ...finalSettings,
    // 组合顺序：低推理白名单最后跑（只改名单内模型的 reasoning_effort，其余字段不动）。
    // prefix 在它之前（deepseek 顶层 prefix:true 不碰 messages；moonshot 只给末条
    // assistant 消息打 partial:true，其余消息不动），reasoning_content 兼容更早（遍历所有
    // assistant 消息补字段，B1 续接的 prefix 消息同受覆盖——DeepSeek 要求所有 assistant
    // 消息回传该字段，prefix 消息不例外）。
    transformRequestBody: withDefaultEngineLowReasoningEffort(
      config,
      withStreamResumePrefixCompat(
        config,
        withSingleSystemMessageCompat(
          config,
          withDeepSeekReasoningContentCompat(config, settings.transformRequestBody),
        ),
      ),
    ),
  };
}

function isAnthropicAdapterConfig(config: ModelConfig): boolean {
  return (
    config.provider === 'claude'
    || config.provider === 'anthropic'
    || resolveAdapterProtocol(config) === 'claude'
  );
}

export function resolveAiSdkAnthropicHeaderOption(
  config: ModelConfig,
): { headers?: Record<string, string> } {
  if (!isClaudeApi20261021Enabled() || !isAnthropicAdapterConfig(config)) {
    return {};
  }
  return {
    headers: {
      'anthropic-version': API_VERSIONS.ANTHROPIC_2026_10_21,
    },
  };
}

export function resolveAiSdkRequestTemperature(
  config: ModelConfig,
): number | undefined {
  if (isClaudeApi20261021Enabled() && isAnthropicAdapterConfig(config)) {
    return undefined;
  }
  return resolveModelRequestTemperature(config.model, config.temperature, config.provider);
}

export function isAnthropicCompactionMetadata(providerMetadata: unknown): boolean {
  if (!providerMetadata || typeof providerMetadata !== 'object') return false;
  const anthropic = (providerMetadata as Record<string, unknown>).anthropic;
  if (!anthropic || typeof anthropic !== 'object') return false;
  return (anthropic as Record<string, unknown>).type === 'compaction';
}

export function splitAiSdkGenerateCompaction(
  resultContent: unknown,
  fallbackText: string,
): { responseText: string; compactionOutput?: Array<{ type: 'compaction'; content: string }> } {
  if (!Array.isArray(resultContent)) return { responseText: fallbackText };
  const compactionBlocks: Array<{ type: 'compaction'; content: string }> = [];
  const visibleTexts: string[] = [];
  for (const rawPart of resultContent) {
    if (!rawPart || typeof rawPart !== 'object') continue;
    const part = rawPart as Record<string, unknown>;
    if (part.type !== 'text' || typeof part.text !== 'string') continue;
    if (isAnthropicCompactionMetadata(part.providerMetadata)) {
      compactionBlocks.push({ type: 'compaction', content: part.text });
    } else {
      visibleTexts.push(part.text);
    }
  }
  if (compactionBlocks.length === 0) return { responseText: fallbackText };
  return {
    responseText: visibleTexts.join(''),
    compactionOutput: compactionBlocks,
  };
}

export function buildAiSdkAssistantCompactionParts(
  message: { content?: unknown; responsesOutput?: unknown[] },
  config: ModelConfig,
): unknown[] {
  if (!isAnthropicAdapterConfig(config)) return [];
  return extractAssistantCompactionBlocks(message).map((text) => ({
    type: 'text',
    text,
    providerOptions: { anthropic: { type: 'compaction' } },
  }));
}

// 返回类型交给推断：唯一的备选标注 SharedV4ProviderOptions 只存在于传递依赖
// @ai-sdk/provider 里，为一个类型标注去 package.json 直接依赖上游内部包不划算
// （knip-dependency-gate 也会红）。
export function resolveAiSdkProviderOptions(config: ModelConfig) {
  // 交给 @ai-sdk/anthropic 合并 beta header，避免手写 header 覆盖 SDK 的内置 beta。
  const interleavedThinking = Boolean(
    config.thinkingBudget
    && resolveModelCapabilities(config.provider, config.model).thinking?.interleaved,
  );
  const claude20261021 = isClaudeApi20261021Enabled() && isAnthropicAdapterConfig(config);
  if (!interleavedThinking && !claude20261021) {
    return undefined;
  }
  return {
    anthropic: {
      ...(interleavedThinking ? { anthropicBeta: ['interleaved-thinking-2025-05-14'] } : {}),
      ...(claude20261021 ? { contextManagement: buildClaudeApi20261021ContextManagement() } : {}),
    },
  };
}
