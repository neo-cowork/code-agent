// ============================================================================
// AI SDK Adapter — 用 Vercel AI SDK 归一 provider 工具调用，替代手写解析。
//
// 实现与 ModelRouter.inference 相同的契约：
//   (messages, tools, config, onStream?, signal?, options?) => Promise<ModelResponse>
// 单步推理（不设 stopWhen）——Neo 自己驱动 agent loop + 执行工具，所以这里只要把
// 模型这一轮的 text/tool-call 归一返回。
//
// 两条路径：
//   - 非流式（onStream 缺省 或 options.forceNonStreaming）：用 generateText。
//     服务子代理（onStream no-op）和主 loop 的 artifact 非流式重试。
//   - 流式（onStream 存在）：用 streamText 消费 stream，把事件映射成项目的
//     StreamCallback 契约（StreamChunk，见 model/types.ts）后实时回调，最终从流里
//     累积出与非流式同形状的 ModelResponse。服务主 agent loop 的逐字输出。
//     映射目标对齐旧 SSE 路径 providers/sseStream.ts（openAISSEStream），不自创语义。
//
// 收益：DeepSeek 非流式不再漏 <｜｜DSML｜｜>（SDK 层归一）；工具名经 tool() 单一
// 定义，无 snake_case/PascalCase 漂移（对照 Bug B / Bug C）。
// ============================================================================

import { MODEL_API_KEY_MISSING_CODE } from '../errorClassifier';
import { generateText, streamText, jsonSchema, tool as aiTool } from 'ai';
import { normalizeAiSdkUsage } from '../providers/wrappers/usageNormalization';
import { extractToolCallMeta } from '../providers/toolCallMeta';
import type {
  LanguageModel,
  ToolSet,
  TextStreamPart,
  ToolChoice,
} from 'ai';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type {
  ModelMessage,
  StreamCallback,
  InferenceOptions,
} from '../types';
import type { StreamSnapshot } from '../providers/sseStream';
import type { ModelResponse } from '../../agent/loopTypes';
import type { ToolCall, ToolDefinition, ModelConfig } from '../../../shared/contract';
import {
  MODEL_API_ENDPOINTS,
  PROVIDER_TIMEOUT,
  SSE_FIRST_BYTE_TIMEOUT,
  SSE_INACTIVITY_TIMEOUT,
  STREAM_RECONNECT_MAX,
  STREAM_RECONNECT_BACKOFF_CAP_MS,
  INFERENCE_TIMEOUTS,
} from '../../../shared/constants';
import { resolveModelCapabilities } from '../modelCapabilityMatrix';
import { resolveProviderBaseUrl, resolveProviderApiKey } from '../providers/providerResolution';
import { describeBadSuccessBody, isRetryableBadSuccessBody, toBadSuccessBodyUserError, BAD_SUCCESS_BODY_MAX_RETRIES } from '../providers/badSuccessBody';
import {
  withTransientRetry,
  isRetryableModelCallError,
  isCancellationError,
  abortableSleep,
  computeRetryBackoffMs,
  extractRetryAfterMs,
  quotaSuspendErrorFor,
  retryEvents,
} from '../providers/retryStrategy';
import { isQuotaWaitSuspendEligible } from '../providers/quotaWaitSuspend';
import { getProviderHealthMonitor } from '../providerHealthMonitor';
import { getProviderLimiter } from '../concurrencyLimiter';
import { convertToolsToOpenAI } from '../providers/shared';
import { resolveModelRequestTemperature } from '../../../shared/modelSampling';
import { summarizeModelErrorForUser } from '../../../shared/modelErrorDiagnostics';
import { getHostUiLocale, getHostUiSurface } from '../../config/hostUiLocale';
import { logger, makeAiSdkFetch } from './aiSdkFetch';
import { splitThinkTags } from '../../../shared/modelMarkupStrip';
import {
  isInferenceClientTimeoutError,
  makeInferenceClientTimeoutError,
  notifyGenerateRetry,
  notifyStreamRetry,
  withRequestTimeout,
} from './inferenceRetryNotify';
import { buildVendorCompatSettings, resolveAiSdkProviderOptions, resolveAiSdkReasoning } from './aiSdkVendorCompat';
import { applyAnthropicCacheBreakpoints, buildAiSdkPrompt, toAiMessages, type AiSdkPromptShape } from './aiSdkPromptBuilder';
import { createB2DedupGate, withB2ContinuationHint, type B2DedupGate } from './aiSdkStreamResumeDedup';
import { normalizeAnthropicBaseUrl, resolveAdapterProtocol } from './aiSdkProtocol';
import {
  buildStreamResponse,
  createAccumulator,
  finalToolInput,
  mergeAttemptUsage,
  registerToolCall,
  seedAccumulatorFromBreakpoint,
  STREAM_RESUME_B1_PREFIX_SHAPE_LANDED,
  stringifyArgs,
  withEndpointPath,
  withResumePrefixAssistant,
} from './aiSdkStreamAccumulator';
import type { StreamAccumulator, StreamUsageTotal } from './aiSdkStreamAccumulator';
export { applyAnthropicCacheBreakpoints } from './aiSdkPromptBuilder';
export { buildVendorCompatSettings } from './aiSdkVendorCompat';
import {
  assertNativeRequestCapabilities,
  collectNativeRequestCapabilities,
  ProviderRuntimeCapabilityError,
  resolveNativeProtocolFamily,
} from '../providerRuntimeCapabilities';
import { sanitizeModelReplayForModelInfo } from '../modelReplaySanitizer';
import { resolveModelInfo } from '../modelInfo';
import { applyOutboundSecretMask } from '../../security/outboundSecretMask';

// resolveModel 现覆盖全部 provider：deepseek/claude·anthropic（专用包）/ gemini（@ai-sdk/google）/
// openrouter（@openrouter/ai-sdk-provider）/ 其余走 openai-compatible。自定义 id 的 protocol=claude
// 同样走 createAnthropic（aiSdkProtocol）。zhipu/moonshot/xiaomi 的 vendor
// quirk 经 buildVendorCompatSettings 叠加在 openai-compatible 上（thinking 字段 / 采样 / max_completion_tokens
// / stream_options），reasoning_content 由 openai-compatible 原生映射成 reasoning-delta，zhipu 三态端点由
// resolveProviderBaseUrl 处理、并发 limiter 在 inferenceViaAiSdk 层套。
// 集合已清空——所有 provider 都经 AI SDK；保留此闸门仅为 CODE_AGENT_MODEL_ENGINE=legacy 一键回退，
// WS1 Phase 3 删双路时连同闸门一并移除。
const AISDK_UNSUPPORTED_PROVIDERS = new Set<string>([]);

/** 适配器是否能跑该 provider/model（false → 调用方应走旧 modelRouter 路径）。 */
export function aiSdkSupportsProvider(provider: string, model?: string): boolean {
  if (AISDK_UNSUPPORTED_PROVIDERS.has(provider)) return false;
  // 非 chat-completions 协议 AI SDK 接不了（@ai-sdk/deepseek 无 responses 形态），
  // 回落 legacy 的 protocol 分派。
  return !model || resolveModelCapabilities(provider, model).protocol === 'chat-completions';
}

interface ProviderRequest {
  baseURL: string | undefined;
  apiKey: string | undefined;
  supportsTool: boolean;
  supportsVision: boolean;
}

// baseURL / apiKey 走与 provider 类同一份解析（providerResolution）——不再在适配器里复制
// zhipu 三态等逻辑（消除「每加一个 provider 就要在 adapter 再打一次补丁」）。
// trustConfigKey:false：子代理 modelConfig 的 apiKey 是从父代理继承来的，provider 可能已被
// 角色策略改成别家（deepseek→zhipu/xiaomi），故按 provider 重新解析（configService→env），
// config.apiKey 仅作最后兜底，避免拿父的 key 去打子代理的 provider → "Invalid token"。
// supportsTool（能力即数据，对照 Models.dev）仍取自 providerRegistry。
function resolveProviderRequest(config: ModelConfig): ProviderRequest {
  const modelEntry = resolveModelInfo(config.provider, config.model);
  return {
    baseURL: resolveProviderBaseUrl(config) || undefined,
    apiKey: resolveProviderApiKey(config, { trustConfigKey: false }) || undefined,
    supportsTool: modelEntry?.supportsTool ?? true,
    supportsVision: modelEntry?.supportsVision ?? false,
  };
}

// ── provider 解析：优先专用包（专用包能处理 thinking 回传等坑，通用 openai-compatible 不行）──
function resolveModel(
  config: ModelConfig,
  req: ProviderRequest,
  options?: { searchEnabled?: boolean; streamResumeEndpointPath?: string },
): LanguageModel {
  switch (config.provider) {
    case 'deepseek':
      // deepseek 不走 default case 的 createOpenAICompatible，vendorCompat 的
      // reasoning_effort 注入必须在这里挂进 fetch（QE-01 真机探针抓获的死代码分叉）。
      // ADR-068 刀 2：B1 续接重建时按能力表 endpointPath 切端点（prefix 合同要求 /beta，
      // host 不变只换 path 段）；prefix:true 由 vendorCompat 的 transformRequestBody 按
      // 末条 assistant 形状注入，与端点切换解耦。
      return createDeepSeek({
        apiKey: req.apiKey,
        baseURL: options?.streamResumeEndpointPath
          ? withEndpointPath(req.baseURL ?? MODEL_API_ENDPOINTS.deepseek, options.streamResumeEndpointPath)
          : req.baseURL,
        fetch: makeAiSdkFetch(config.provider, buildVendorCompatSettings(config, options).transformRequestBody),
      })(config.model);
    case 'anthropic':
    case 'claude':
      return createAnthropic({ apiKey: req.apiKey, baseURL: req.baseURL ? normalizeAnthropicBaseUrl(req.baseURL) : MODEL_API_ENDPOINTS.claude, fetch: makeAiSdkFetch(config.provider) })(config.model);
    case 'gemini':
      // 原生 Generative Language API（generateContent/streamGenerateContent + x-goog-api-key）由
      // @ai-sdk/google 接管，替掉手搓 convertToGeminiMessages/handleGeminiStream。默认端点已含
      // /v1beta，与 provider 期望一致；国际端点经 aiSdkFetch 的 getHttpsAgent 走代理。
      return createGoogleGenerativeAI({ apiKey: req.apiKey, baseURL: req.baseURL ?? MODEL_API_ENDPOINTS.gemini, fetch: makeAiSdkFetch(config.provider) })(config.model);
    case 'openrouter':
      // 官方 provider 自带 OpenRouter 推荐 headers + tool schema normalize（替掉 legacy 的
      // normalizeJsonSchema 手搓）。HTTP-Referer/X-Title 是 OpenRouter 应用署名约定，沿用 legacy 值。
      return createOpenRouter({
        apiKey: req.apiKey,
        baseURL: req.baseURL ?? MODEL_API_ENDPOINTS.openrouter,
        headers: { 'HTTP-Referer': 'https://code-agent.app', 'X-Title': 'Agent Neo' },
        fetch: makeAiSdkFetch(config.provider),
      })(config.model);
    default: {
      if (!req.baseURL) {
        // 电脑上已经没有这个 provider 的配置 = 用户能换模型绕过去，与缺 key 同一档结构化码；
        // 裸 Error 会让手机落回「电脑执行时出了问题」（build 46 远端验收：会话 override 指向已删除的 provider）。
        throw Object.assign(new Error(`[AiSdkAdapter] 无法解析 provider "${config.provider}" 的 baseURL`),
          { code: MODEL_API_KEY_MISSING_CODE, provider: config.provider, model: config.model });
      }
      // 自定义 provider 的 claude 协议走 Anthropic Messages。缺省 / responses / openai 仍走下面的兼容路径。
      if (resolveAdapterProtocol(config) === 'claude') {
        return createAnthropic({ apiKey: req.apiKey, baseURL: normalizeAnthropicBaseUrl(req.baseURL), fetch: makeAiSdkFetch(config.provider) })(config.model);
      }
      // openai-compatible provider 默认请求流式 usage；zhipu/moonshot/xiaomi 再叠加 vendor
      // quirks。明确拒绝 stream_options 的端点由能力矩阵 requestCompat.noStreamOptions 关闭。
      const vendor = buildVendorCompatSettings(config, options);
      return createOpenAICompatible({
        name: config.provider,
        baseURL: req.baseURL,
        apiKey: req.apiKey,
        // transformRequestBody is applied inside the fetch wrapper (it is not a
        // native createOpenAICompatible option); includeUsage/headers are native.
        fetch: makeAiSdkFetch(config.provider, vendor.transformRequestBody, { dropRejectedReasoningEffort: true }),
        ...vendor,
      })(config.model);
    }
  }
}

const DSML_PREFIX = '｜｜DSML｜｜';

interface RecoveredDsmlToolCall {
  name: string;
  input: Record<string, unknown>;
}

/**
 * DeepSeek 偶发把完整 DSML 工具块放进 generateText.text，同时 toolCalls 为空。
 * 这时若把文本当完成结果，后台任务会谎报 completed，但 Write/Bash 等工具从未执行。
 * 仅在完整闭合、工具名已注册、参数可完整解析时恢复；有 DSML 起始标记却不满足契约则
 * fail-loud，禁止把半截工具调用伪装成普通文本成功。
 */
function recoverDeepSeekDsmlToolCalls(
  text: string,
  registeredToolNames: ReadonlySet<string>,
): { content: string; calls: RecoveredDsmlToolCall[] } | null {
  const blockOpen = `<${DSML_PREFIX}tool_calls>`;
  const blockClose = `</${DSML_PREFIX}tool_calls>`;
  const start = text.indexOf(blockOpen);
  if (start < 0) return null;
  const end = text.indexOf(blockClose, start + blockOpen.length);
  if (end < 0) throw new Error('[AiSdkAdapter] DeepSeek returned an incomplete DSML tool_calls block');

  const blockEnd = end + blockClose.length;
  const body = text.slice(start + blockOpen.length, end);
  const invokePattern = new RegExp(
    `<${DSML_PREFIX}invoke name="([^"]+)">([\\s\\S]*?)<\\/${DSML_PREFIX}invoke>`,
    'g',
  );
  const parameterPattern = new RegExp(
    `<${DSML_PREFIX}parameter name="([^"]+)"(?: string="(true|false)")?>([\\s\\S]*?)<\\/${DSML_PREFIX}parameter>`,
    'g',
  );
  const calls: RecoveredDsmlToolCall[] = [];
  let invokeMatch: RegExpExecArray | null;
  while ((invokeMatch = invokePattern.exec(body)) !== null) {
    const [, name, parameterBody] = invokeMatch;
    if (!registeredToolNames.has(name)) {
      throw new Error(`[AiSdkAdapter] DeepSeek DSML referenced an unregistered tool: ${name}`);
    }
    const input: Record<string, unknown> = {};
    let parameterMatch: RegExpExecArray | null;
    while ((parameterMatch = parameterPattern.exec(parameterBody)) !== null) {
      const [, parameterName, isString, rawValue] = parameterMatch;
      if (Object.prototype.hasOwnProperty.call(input, parameterName)) {
        throw new Error(`[AiSdkAdapter] DeepSeek DSML repeated parameter: ${parameterName}`);
      }
      if (isString === 'true') {
        input[parameterName] = rawValue;
      } else {
        try {
          input[parameterName] = JSON.parse(rawValue);
        } catch {
          throw new Error(`[AiSdkAdapter] DeepSeek DSML parameter is not valid JSON: ${parameterName}`);
        }
      }
    }
    if (parameterBody.replace(parameterPattern, '').trim()) {
      throw new Error(`[AiSdkAdapter] DeepSeek DSML contained unparsed parameter content for tool: ${name}`);
    }
    calls.push({ name, input });
  }
  if (calls.length === 0 || body.replace(invokePattern, '').trim()) {
    throw new Error('[AiSdkAdapter] DeepSeek DSML tool_calls block could not be parsed completely');
  }
  return {
    content: `${text.slice(0, start)}${text.slice(blockEnd)}`.trim(),
    calls,
  };
}

// ── 工具映射：tool() 只取 schema，不传 execute（执行仍由 Neo toolExecutor 负责）──
function buildTools(toolDefs: ToolDefinition[]): ToolSet {
  const tools: Record<string, ReturnType<typeof aiTool>> = {};
  const openAiTools = convertToolsToOpenAI(toolDefs);
  for (let i = 0; i < toolDefs.length; i++) {
    const d = toolDefs[i];
    const parameters = openAiTools[i]?.function.parameters ?? d.inputSchema;
    tools[d.name] = aiTool({
      description: d.description,
      inputSchema: jsonSchema(parameters as unknown as Parameters<typeof jsonSchema>[0]),
    });
  }
  return tools as ToolSet;
}

// 流式重试/节流常量（模型调用层统一 5 次尝试 = 1 + 4 retries，指数退避 1s→2s→4s→8s
// + ±25% jitter、封顶 16s，见 retryStrategy.computeRetryBackoffMs；
// sseStream token 估算每 500ms、snapshot 默认 3000ms）。
const STREAM_MAX_RETRIES = 4;
const STREAM_RETRY_BASE_DELAY_MS = 1000;
// 非流式（generateText）同策略：5 次尝试，退避参数与流式一致（withTransientRetry 内部
// 走同一套 computeRetryBackoffMs / isRetryableModelCallError）。
const GENERATE_MAX_RETRIES = 4;
const GENERATE_RETRY_BASE_DELAY_MS = 1000;
const TOKEN_ESTIMATE_INTERVAL_MS = 500;
const DEFAULT_SNAPSHOT_INTERVAL_MS = 3000;

// 失败诊断：定位崩在哪个阶段 + 原始消息形状（messageProcessor 下游依赖这些日志定位坑）。
function logInferenceFailure(err: unknown, stage: string, config: ModelConfig, messages: ModelMessage[]): void {
  logger.error('[AiSdkAdapter] inference failed', {
    error: err instanceof Error ? err.message : String(err),
    stage,
    provider: config.provider,
    model: config.model,
    rawMsgShapes: messages.map((m) => ({
      role: (m as { role?: string }).role,
      contentType: Array.isArray(m.content) ? 'array' : typeof m.content,
      hasToolCalls: !!m.toolCalls?.length,
      hasToolResults: !!(m as { toolResults?: unknown[] }).toolResults?.length,
    })),
  });
}

/**
 * 与 ModelRouter.inference 同契约的 AI SDK 实现。
 * onStream 存在且未强制非流式 → 流式（streamText，逐字回调 + 累积）；
 * 否则非流式（generateText）。两条路径都【单步】（不设 stopWhen），由 Neo loop 驱动多轮。
 *
 * 外层套并发 limiter：getProviderLimiter 仅对声明了并发上限的 provider（当前只有 zhipu，与 quick model
 * 路径共用同一实例）返回非 null。迁自 legacy ZhipuProvider.inference：acquire→调用→onSuccess/onRateLimit→release，
 * 命中 1302/速率限制时自适应降并发。其余 provider limiter 为 null，直接透传。
 */
export async function inferenceViaAiSdk(
  messages: ModelMessage[],
  tools: ToolDefinition[],
  config: ModelConfig,
  onStream?: StreamCallback,
  signal?: AbortSignal,
  options?: InferenceOptions,
): Promise<ModelResponse> {
  // 可逆出云密钥掩码（N-PROMPT-SECRET-MASK）：与 ModelRouter._callProvider 同一模块同一
  // 语义——开关开时出云掩码、流式/回包还原；掩码失败 fail-closed 上抛（SDK 不被调用，
  // 绝不明文外发）。主 loop / provider fallback / 子代理的公共模型入口都是本函数，
  // 只在此接一次；占位符文本二次掩码是 no-op，与 _callProvider 叠加也不会双重替换。
  const outboundMask = applyOutboundSecretMask(messages, onStream, {
    provider: config.provider,
    model: config.model,
  });
  const requestMessages = outboundMask?.messages ?? messages;
  const requestOnStream = outboundMask?.onStream ?? onStream;
  const limiter = getProviderLimiter(config.provider);
  let result: ModelResponse;
  if (!limiter) {
    result = await runInferenceViaAiSdk(requestMessages, tools, config, requestOnStream, signal, options);
  } else {
    await limiter.acquire(signal);
    try {
      result = await runInferenceViaAiSdk(requestMessages, tools, config, requestOnStream, signal, options);
      limiter.onSuccess();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('1302') || msg.includes('速率限制') || msg.includes('rate limit')) {
        limiter.onRateLimit();
      }
      throw err;
    } finally {
      limiter.release();
    }
  }
  return outboundMask ? outboundMask.restore(result) : result;
}

// 测试专用导出（挂在既有函数对象上，不新增顶层 export）：断点态筛选与端点路径覆盖的
// 单元直测入口，B1 端到端形状（prefix 拼装 / 逐字一致）由 aiSdkAdapterStreamResume 测试
// 经 streamText mock 抓请求参数覆盖。
Object.assign(inferenceViaAiSdk, {
  __seedAccumulatorFromBreakpoint: seedAccumulatorFromBreakpoint,
  __withEndpointPath: withEndpointPath,
});

async function runInferenceViaAiSdk(
  messages: ModelMessage[],
  tools: ToolDefinition[],
  config: ModelConfig,
  onStream?: StreamCallback,
  signal?: AbortSignal,
  options?: InferenceOptions,
): Promise<ModelResponse> {
  const requestConfig: ModelConfig = options?.reasoningEffort
    ? { ...config, reasoningEffort: options.reasoningEffort } as ModelConfig
    : config;
  const req = resolveProviderRequest(requestConfig);
  const replayMessages = sanitizeModelReplayForModelInfo(
    messages,
    resolveModelInfo(config.provider, config.model),
  );
  const streaming = typeof onStream === 'function' && options?.forceNonStreaming !== true;
  const effectiveToolsPresent = tools.length > 0 && req.supportsTool;
  assertNativeRequestCapabilities(
    replayMessages,
    effectiveToolsPresent,
    requestConfig,
    streaming,
    signal,
    options,
  );
  // Keep the adapter capability assertion as a postcondition of replay projection.
  if (
    !req.supportsVision
    && collectNativeRequestCapabilities(
      replayMessages,
      effectiveToolsPresent,
      requestConfig,
      streaming,
      signal,
      options,
    ).includes('image_input')
  ) {
    throw new ProviderRuntimeCapabilityError(
      'native',
      resolveNativeProtocolFamily(requestConfig),
      'image_input',
      'unsupported',
    );
  }
  const model = resolveModel(requestConfig, req, options);
  let aiTools: ToolSet | undefined;
  let aiPrompt: AiSdkPromptShape;
  try {
    // P1b：模型不支持 tool_call 时不传 tools（能力即数据，来自 providerRegistry）
    aiTools = tools.length > 0 && req.supportsTool ? buildTools(tools) : undefined;
    const aiMessages = toAiMessages(replayMessages);
    aiPrompt = buildAiSdkPrompt(
      options?.cacheRetention === 'none'
        ? aiMessages
        : applyAnthropicCacheBreakpoints(aiMessages, requestConfig.provider),
      resolveModelCapabilities(requestConfig.provider, requestConfig.model).requestCompat?.describeThinkTags,
    );
  } catch (err) {
    const stage = !aiTools && tools.length > 0 && req.supportsTool ? 'buildTools' : 'toAiMessages';
    logInferenceFailure(err, stage, requestConfig, replayMessages);
    throw err;
  }

  if (streaming) {
    return streamViaAiSdk({ model, aiPrompt, aiTools, config: requestConfig, req, onStream, signal, options, messages: replayMessages });
  }
  return generateViaAiSdk({ model, aiPrompt, aiTools, config: requestConfig, signal, options, messages: replayMessages });
}

// ── 非流式：generateText（服务子代理 + 主 loop 的 artifact 非流式重试）。行为与迁移 P0 一致 ──
async function generateViaAiSdk(params: {
  model: LanguageModel;
  aiPrompt: AiSdkPromptShape;
  aiTools: ToolSet | undefined;
  config: ModelConfig;
  signal: AbortSignal | undefined;
  options: InferenceOptions | undefined;
  messages: ModelMessage[];
}): Promise<ModelResponse> {
  const { model, aiPrompt, aiTools, config, signal, options, messages } = params;
  const requestTimeoutMs = options?.requestTimeoutMs ?? PROVIDER_TIMEOUT;
  const requestTemperature = resolveModelRequestTemperature(config.model, config.temperature);
  const providerOptions = resolveAiSdkProviderOptions(config);
  let result;
  try {
    // maxRetries:0 关掉 SDK 自带重试，统一走项目的 withTransientRetry——后者除 HTTP 瞬态
    // (429/502/503/504) 外还覆盖纯网络错(ECONNRESET/socket hang up/ETIMEDOUT，SDK 的
    // APICallError.isRetryable 不认这些)，且带 NON_RETRYABLE_PATTERNS 护栏。避免双层重试。
    result = await withTransientRetry(
      async () => {
        // per-request 超时：超时→抛 transient（'timeout of …' 命中 retryStrategy 模式）让 withTransientRetry
        // 重试（重发一次通常就过）；外部 signal abort 则原样抛出（withTransientRetry 见 signal.aborted 不重试）。
        const guard = withRequestTimeout(signal, requestTimeoutMs);
        try {
          return await generateText({
            model,
            ...aiPrompt,
            tools: aiTools,
            abortSignal: guard.signal,
            temperature: requestTemperature,
            ...(resolveAiSdkReasoning(config) ? { reasoning: resolveAiSdkReasoning(config) } : {}),
            ...(providerOptions ? { providerOptions } : {}),
            ...(options?.toolChoice ? { toolChoice: options.toolChoice as ToolChoice<ToolSet> } : {}),
            ...(typeof config.maxTokens === 'number' && Number.isFinite(config.maxTokens)
              ? { maxOutputTokens: config.maxTokens } : {}),
            maxRetries: 0,
          });
        } catch (err) {
          const badBody = describeBadSuccessBody(err);
          if (badBody) logger.warn(badBody);
          if (guard.timedOut() && !signal?.aborted) {
            throw makeInferenceClientTimeoutError(requestTimeoutMs, err);
          }
          throw err;
        } finally {
          guard.cleanup();
        }
      },
      {
        providerName: config.provider,
        model: config.model,
        signal,
        fingerprintScope: options?.retryFingerprint,
        // 与流式路径同一契约：调用方自带重试循环（modelRouter fallback/artifact 修复）
        // 时本层必须单次尝试，否则候选数 × 5 放大成长时间卡死。
        maxRetries: options?.disableProviderTransientRetry ? 0 : GENERATE_MAX_RETRIES,
        baseDelay: GENERATE_RETRY_BASE_DELAY_MS,
        // 超时重试单独封顶（issue #1989）：每次超时重试最坏烧满一个 300s 窗口，
        // 旧 4 次预算会把单轮推理拖到 1500s，远超外层 600s 看门狗，整轮任务全灭。
        isTimeoutError: isInferenceClientTimeoutError,
        maxTimeoutRetries: INFERENCE_TIMEOUTS.TIMEOUT_RETRY_MAX,
        onRetry: (info) => notifyGenerateRetry(options, config, info),
      },
    );
  } catch (err) {
    logInferenceFailure(err, 'generateText', config, messages);
    throw toBadSuccessBodyUserError(err);
  }

  let responseText = result.text;
  let normalizedToolCalls = (result.toolCalls ?? []).map((tc) => ({
    id: tc.toolCallId,
    name: tc.toolName,
    input: (tc.input ?? {}) as Record<string, unknown>,
  }));
  if (
    normalizedToolCalls.length === 0
    && config.provider === 'deepseek'
    && aiTools
    && responseText.includes(`<${DSML_PREFIX}tool_calls>`)
  ) {
    const recovered = recoverDeepSeekDsmlToolCalls(responseText, new Set(Object.keys(aiTools)));
    if (recovered) {
      responseText = recovered.content;
      normalizedToolCalls = recovered.calls.map((call, index) => ({
        id: `dsml_${Date.now()}_${index}`,
        name: call.name,
        input: call.input,
      }));
      logger.warn('[AiSdkAdapter] recovered DeepSeek DSML text as native tool calls', {
        provider: config.provider,
        model: config.model,
        toolNames: recovered.calls.map((call) => call.name),
      });
    }
  }

  const toolCalls: ToolCall[] = normalizedToolCalls.map((tc) => ({
    id: tc.id,
    name: tc.name,
    // AI SDK 是 custom provider（含 Token Rhythm / DeepSeek）的真实入口；这里必须与
    // 手写 provider wrapper 共用同一个 envelope 解析器，避免 `_meta` 落入业务参数。
    ...extractToolCallMeta(tc.input, tc.name),
  }));

  logger.debug('inferenceViaAiSdk done', {
    provider: config.provider, model: config.model,
    type: toolCalls.length ? 'tool_use' : 'text',
    toolCallCount: toolCalls.length,
    streaming: false,
    // GAP-003: 缓存命中验证（Anthropic caching 生效时 > 0）
    cachedInputTokens: result.usage?.inputTokenDetails?.cacheReadTokens ?? 0,
  });

  // contentParts：text 与 tool_call 的交错顺序。老路径(openaiWrapper)对 tool_use 会带它，
  // 下游据此把 assistant.content 建成数组；缺了会建成字符串，Neo 转换器下一轮
  // 对其 .content.filter 崩（"r.content.filter is not a function"）。对齐契约。
  const { content, reasoning } = splitThinkTags(responseText, result.reasoningText ?? '');
  if (content !== responseText) {
    logger.debug('[AiSdkAdapter] think markup split', {
      exit: 'generateViaAiSdk', contentCharsBefore: responseText.length, contentCharsAfter: content.length,
    });
  }
  const contentParts: NonNullable<ModelResponse['contentParts']> = [];
  if (content) contentParts.push({ type: 'text', text: content });
  for (const tc of toolCalls) contentParts.push({ type: 'tool_call', toolCallId: tc.id });

  return {
    type: toolCalls.length > 0 ? 'tool_use' : 'text',
    content,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    contentParts: contentParts.length > 0 ? contentParts : undefined,
    thinking: reasoning || undefined,
    usage: normalizeAiSdkUsage(result.usage ?? {}),
    finishReason: result.finishReason,
  };
}

// ── 流式：streamText 消费 stream，事件→StreamChunk（对齐 sseStream openAISSEStream），
//    最终累积出与非流式同形状的 ModelResponse。服务主 agent loop 的逐字输出 ──
async function streamViaAiSdk(params: {
  model: LanguageModel;
  aiPrompt: AiSdkPromptShape;
  aiTools: ToolSet | undefined;
  config: ModelConfig;
  req: ProviderRequest;
  onStream: StreamCallback;
  signal: AbortSignal | undefined;
  options: InferenceOptions | undefined;
  messages: ModelMessage[];
}): Promise<ModelResponse> {
  const { model, aiPrompt, aiTools, config, req, onStream, signal, options, messages } = params;
  const healthMonitor = getProviderHealthMonitor();
  const maxRetries = options?.disableProviderTransientRetry ? 0 : STREAM_MAX_RETRIES;
  // ADR-068 刀 1：首字节后断流续接预算，与首字节前的 maxRetries 双轨独立计数——
  // disableProviderTransientRetry（调用方自带重试循环）对本层两类重试一体生效。
  // 无人值守分档/熔断由调用方经 streamReconnectMax 传入（adapter 不识别轮次来源）。
  const reconnectMax = options?.disableProviderTransientRetry ? 0 : (options?.streamReconnectMax ?? STREAM_RECONNECT_MAX);
  let reconnectsUsed = 0;
  // 首字节看门狗超时驱动的重试单独计数（issue #1989，对齐非流式 maxTimeoutRetries）：
  // 每次首字节超时最坏烧满 firstByteMs 窗口，与普通瞬态错误分开封顶。
  let timeoutRetriesUsed = 0;
  let badBodyRetriesUsed = 0;
  // 续接 attempt 的 accumulator 断点态 seed（见 seedAccumulatorFromBreakpoint）；null = 全新累积器。
  let resumeSeed: StreamAccumulator | null = null;
  // B2 已保留（已落库展示）的文本，跨多次断流累计；非空时续答请求带续写提示并做开头去重。
  let b2KeptText = '';
  // 断流 attempt 已上报 usage 的累积（刀 3 合并记账）：成功时并入最终 usage = Σ attempts。
  let usageFromBrokenAttempts: StreamUsageTotal | undefined;
  const snapshotInterval = options?.snapshotIntervalMs ?? DEFAULT_SNAPSHOT_INTERVAL_MS;
  const onSnapshot = options?.onSnapshot;

  for (let attempt = 0; ; attempt++) {
    const startTime = Date.now();
    // 首字节前重试（!emittedOutput）仍用全新累积器——闸门保证重置不丢用户已见内容；
    // 断流续接（emittedOutput=true，ADR-068 刀 1）改用断点态 seed，续写 delta 追加其上。
    const acc: StreamAccumulator = resumeSeed ?? createAccumulator();
    const accResumedFromBreakpoint = resumeSeed !== null;
    resumeSeed = null;
    // ADR-068 刀 2：B1 attempt 的 prefix 请求形状——末条 assistant（断点文本前缀；含完整
    // tool_call 的断点已在 catch 分流处回落 B2）append 到原 prompt 之后。prefix-param 档
    // （deepseek）重建 model 切 /beta 端点（prefix:true 由 vendorCompat transform 按 body
    // 末条 assistant 形状注入）；trailing-assistant 档（openrouter / gemini / claude≤4.5）
    // 复用原 model，仅拼消息。
    let attemptPrompt = aiPrompt;
    let attemptModel = model;
    if (accResumedFromBreakpoint) {
      attemptPrompt = withResumePrefixAssistant(aiPrompt, acc);
      const streamResume = resolveModelCapabilities(config.provider, config.model).streamResume;
      if (streamResume?.mode === 'prefix-param') {
        attemptModel = resolveModel(config, req, {
          searchEnabled: options?.searchEnabled,
          streamResumeEndpointPath: streamResume.endpointPath,
        });
      }
    }
    let b2Dedup: B2DedupGate | null = null;
    if (b2KeptText && !accResumedFromBreakpoint) {
      attemptPrompt = withB2ContinuationHint(attemptPrompt, b2KeptText);
      b2Dedup = createB2DedupGate(b2KeptText, ({ reason, commonChars, keptChars }) => {
        const log = reason === 'restated-trimmed' ? logger.info : logger.warn;
        log.call(logger, `[AiSdkAdapter] B2 续答开头去重 reason=${reason} commonChars=${commonChars} keptChars=${keptChars}${reason === 'restated-trimmed' ? ` trimmedChars=${commonChars}` : ''}`);
      });
    }
    let emittedOutput = false;
    let lastEstimateAt = 0;
    let lastSnapshotAt = 0;

    const emitSnapshot = (isFinal: boolean): void => {
      if (!onSnapshot) return;
      const snapshot: StreamSnapshot = {
        ...splitThinkTags(acc.content, acc.reasoning),
        toolCalls: [...acc.toolCalls.values()].map((t) => ({
          id: t.id, name: t.name, arguments: stringifyArgs(t.input, t.argsText),
        })),
        estimatedTokens: Math.ceil(acc.charCount / 4),
        timestamp: Date.now(),
        isFinal,
      };
      onSnapshot(snapshot);
    };

    const emitText = (delta: string): void => {
      if (acc.lastPartType !== 'text') {
        acc.contentParts.push({ type: 'text', text: '' });
        acc.lastPartType = 'text';
      }
      const lastPart = acc.contentParts[acc.contentParts.length - 1];
      if (lastPart?.type === 'text') lastPart.text += delta;
      acc.content += delta;
      acc.charCount += delta.length;
      emittedOutput = true;
      onStream({ type: 'text', content: delta });
      const now = Date.now();
      if (now - lastEstimateAt > TOKEN_ESTIMATE_INTERVAL_MS) {
        lastEstimateAt = now;
        onStream({ type: 'token_estimate', inputTokens: 0, outputTokens: Math.ceil(acc.charCount / 4) });
      }
    };
    // B2 去重暂扣的开头文本在流结束 / 工具调用前定案放行，保证 text 先于 tool_call 入 contentParts。
    const flushDedup = (): void => {
      const tail = b2Dedup?.finish();
      if (tail) emitText(tail);
    };

    // 首字节 / inactivity 看门狗：AI SDK 流式默认无超时，旧 sseStream 路径有
    // SSE_FIRST_BYTE_TIMEOUT/SSE_INACTIVITY_TIMEOUT，迁移时丢了——provider 流卡住会一直挂。
    // 自管 timer（fake-timer 可控）超时即 abort watchdog，与外部 signal 组合喂 streamText；
    // 命中后 catch 据 timedOutKind 改成 retryStrategy 认得的瞬态文案（首字节前才重试，emittedOutput 兜底）。
    const firstByteMs = options?.firstByteTimeoutMs ?? SSE_FIRST_BYTE_TIMEOUT;
    const inactivityMs = options?.inactivityTimeoutMs ?? SSE_INACTIVITY_TIMEOUT;
    const requestTemperature = resolveModelRequestTemperature(config.model, config.temperature);
    const providerOptions = resolveAiSdkProviderOptions(config);
    const watchdog = new AbortController();
    let timedOutKind: 'first-byte' | 'stream inactivity' | null = null;
    let activityTimer: ReturnType<typeof setTimeout> | undefined;
    const armWatchdog = (ms: number, kind: 'first-byte' | 'stream inactivity'): void => {
      if (activityTimer) clearTimeout(activityTimer);
      activityTimer = setTimeout(() => { timedOutKind = kind; watchdog.abort(); }, ms);
    };
    const stopWatchdog = (): void => {
      if (activityTimer) { clearTimeout(activityTimer); activityTimer = undefined; }
    };
    armWatchdog(firstByteMs, 'first-byte');
    const streamSignal = signal ? AbortSignal.any([signal, watchdog.signal]) : watchdog.signal;

    try {
      const result = streamText({
        model: attemptModel,
        ...attemptPrompt,
        tools: aiTools,
        abortSignal: streamSignal,
        temperature: requestTemperature,
        ...(resolveAiSdkReasoning(config) ? { reasoning: resolveAiSdkReasoning(config) } : {}),
        ...(providerOptions ? { providerOptions } : {}),
        ...(options?.toolChoice ? { toolChoice: options.toolChoice as ToolChoice<ToolSet> } : {}),
        // 主 loop 的 artifact 生成/修复按阶段 cap maxTokens，必须透传给 SDK 保住上限；
        // 未设时交给 provider 默认（与旧 SSE 路径 buildRequestBody 的 max_tokens 行为对齐）。
        ...(typeof config.maxTokens === 'number' && Number.isFinite(config.maxTokens)
          ? { maxOutputTokens: config.maxTokens } : {}),
        maxRetries: 0,
        // SDK 默认 onError 会把整个错误对象（含 requestBody/responseBody/上游回显的
        // API key）console.error 到终端——TUI 刷屏且明文 key 上屏。真正的错误经
        // stream 抛给外层 catch，由 logger 脱敏后记录，这里只需压住 SDK 的默认打印。
        onError: () => {},
      });

      for await (const part of result.stream as AsyncIterable<TextStreamPart<ToolSet>>) {
        // The SDK emits 'start' locally before the provider responds.
        if (part.type !== 'start') armWatchdog(inactivityMs, 'stream inactivity');
        if (part.type === 'tool-input-start' || part.type === 'tool-call') flushDedup();
        switch (part.type) {
          case 'text-delta': {
            if (part.text) emittedOutput = true; // 暂扣中的文本也算已出字：断流仍走续接预算而非首字节前重试
            const delta = b2Dedup ? b2Dedup.push(part.text) : part.text;
            if (!delta) break;
            emitText(delta);
            break;
          }
          case 'reasoning-delta': {
            const delta = part.text;
            if (!delta) break;
            acc.reasoning += delta;
            emittedOutput = true;
            onStream({ type: 'reasoning', content: delta });
            break;
          }
          case 'tool-input-start': {
            const entry = registerToolCall(acc, part.id, part.toolName);
            emittedOutput = true;
            onStream({ type: 'tool_call_start', toolCall: { index: entry.index, id: part.id, name: part.toolName } });
            break;
          }
          case 'tool-input-delta': {
            const entry = acc.toolCalls.get(part.id);
            if (!entry) break;
            entry.argsText += part.delta;
            onStream({ type: 'tool_call_delta', toolCall: { index: entry.index, argumentsDelta: part.delta } });
            break;
          }
          case 'tool-call': {
            // 权威终值：input 是已解析对象。provider 不流式工具参数时不会有 input-start，
            // 这里补注册 + 补发 tool_call_start，保证下游拿得到 id/name/index。
            let entry = acc.toolCalls.get(part.toolCallId);
            if (!entry) {
              entry = registerToolCall(acc, part.toolCallId, part.toolName);
              emittedOutput = true;
              onStream({ type: 'tool_call_start', toolCall: { index: entry.index, id: part.toolCallId, name: part.toolName } });
            }
            entry.name = part.toolName || entry.name;
            const input = finalToolInput(part.input, entry.argsText);
            if (input) entry.input = input;
            break;
          }
          case 'finish': {
            acc.finishReason = part.finishReason;
            acc.usage = normalizeAiSdkUsage(part.totalUsage ?? {});
            break;
          }
          case 'error': {
            // streamText 默认把错误作为流事件而非抛出；抛出交给下面 catch 统一处理（重试/上报）。
            throw part.error instanceof Error ? part.error : new Error(String(part.error));
          }
          case 'abort': {
            throw new Error('Request was cancelled');
          }
          default:
            break;
        }
        if (onSnapshot && Date.now() - lastSnapshotAt > snapshotInterval) {
          lastSnapshotAt = Date.now();
          emitSnapshot(false);
        }
      }

      flushDedup();
      stopWatchdog();
      // 正常完成：发 usage + complete（对齐 sseStream），落最终 snapshot，累积成 ModelResponse。
      healthMonitor.recordSuccess(config.provider, Date.now() - startTime, { model: config.model });
      // usage 跨 attempt 合并记账（ADR-068 刀 3）：断流续接时各次尝试都真实计费，
      // 单轮展示 usage = Σ attempts（断流 attempt 上报过 usage 的并入，未上报的无从记起）。
      acc.usage = mergeAttemptUsage(acc.usage, usageFromBrokenAttempts);
      if (acc.usage) {
        onStream({
          type: 'usage',
          inputTokens: acc.usage.inputTokens,
          outputTokens: acc.usage.outputTokens,
          cacheReadTokens: acc.usage.cacheReadTokens,
          cacheCreationTokens: acc.usage.cacheCreationTokens,
        });
      }
      onStream({ type: 'complete', finishReason: acc.finishReason || 'stop' });
      emitSnapshot(true);
      const streamResponse = buildStreamResponse(acc, config);
      return options?.retryFingerprint?.observeSuccess(streamResponse) ?? streamResponse;
    } catch (err) {
      stopWatchdog();
      // 周期快照默认 3 秒一次。工具名/参数已经流进 accumulator、用户随即停止时，
      // 若不在 abort/error 出口再刷一次，磁盘只剩首帧空快照，reload 便拿不到 action/file。
      if (emittedOutput) emitSnapshot(false);
      const code = (err as NodeJS.ErrnoException).code;
      // 看门狗超时（且非外部 abort）→ 改成 retryStrategy 认得的瞬态文案；外部 signal abort 保持原始错误。
      const watchdogTimedOut = timedOutKind !== null && !signal?.aborted;
      const msg = watchdogTimedOut
        ? `${timedOutKind} timeout`
        : (err instanceof Error ? err.message : String(err));
      // 可重试判定要作用在「改写后的有效错误」上：看门狗超时的原始 err 是 'aborted'
      // （不是瞬态文案），改写后的 'first-byte/stream inactivity timeout' 才是。
      const effectiveErr = watchdogTimedOut ? new Error(msg, { cause: err }) : err;
      const badBody = describeBadSuccessBody(err);
      if (badBody) logger.warn(badBody);
      const badBodyCapHit = isRetryableBadSuccessBody(err) && badBodyRetriesUsed >= BAD_SUCCESS_BODY_MAX_RETRIES;
      // emittedOutput 闸门：已向用户吐过 delta → 绝不重试（避免重复 emit）；只在首个可见
      // delta 之前的瞬态失败才重试，复用模型调用层统一可重试判定（status 429/5xx +
      // 网络瞬态文案/code，401/403/400 等确定性错误不重试）。
      // 看门狗超时（首字节）重试另受 INFERENCE_TIMEOUTS.TIMEOUT_RETRY_MAX 封顶：
      // 每次最坏烧满 firstByteMs 窗口，预算耗尽即落终错（provider fallback 还有机会）。
      const timeoutCapHit = watchdogTimedOut && timeoutRetriesUsed >= INFERENCE_TIMEOUTS.TIMEOUT_RETRY_MAX;
      if (timeoutCapHit) logger.warn(`[AiSdkAdapter] 首字节超时重试已达上限 (${INFERENCE_TIMEOUTS.TIMEOUT_RETRY_MAX})，放弃重试: "${msg}"`);
      if (!emittedOutput && attempt < maxRetries && !signal?.aborted && !timeoutCapHit && !badBodyCapHit && isRetryableModelCallError(effectiveErr)) {
        // 挂起只认可停靠 run 的调用链（runWithQuotaWaitSuspendEligibility）；其余调用方
        // 保持首字节前封顶重试，耗尽后照常走 provider 降级，绝不静默转取消。
        const quotaSuspend = watchdogTimedOut || !isQuotaWaitSuspendEligible() ? null : quotaSuspendErrorFor(err);
        if (quotaSuspend) throw quotaSuspend;
        if (watchdogTimedOut) timeoutRetriesUsed += 1;
        if (isRetryableBadSuccessBody(err)) badBodyRetriesUsed += 1;
        // B1 续接 attempt 的首字节前瞬态失败：断点态不能随「全新累积器」重置丢掉
        // （resumeSeed 已在循环顶消费）——挂回后再 continue，重试仍是 prefix 形状。
        if (accResumedFromBreakpoint) resumeSeed = acc;
        const retryAfterMs = extractRetryAfterMs(err);
        const delay = computeRetryBackoffMs(attempt, STREAM_RETRY_BASE_DELAY_MS, retryAfterMs);
        logger.warn(`[AiSdkAdapter] 流式瞬态错误 "${msg}" (code=${code})，${delay}ms 后首字节前重试 (${attempt + 1}/${maxRetries})${retryAfterMs != null ? ' [retry-after]' : ''}${watchdogTimedOut ? ` [timeout-retry ${timeoutRetriesUsed}/${INFERENCE_TIMEOUTS.TIMEOUT_RETRY_MAX}]` : ''}`);
        // CLI 可见性：与非流式 withTransientRetry 同一事件通道（adapter 订阅后打一行重试提示）
        retryEvents.emit('retry', { provider: config.provider, attempt: attempt + 1, maxRetries, delay, error: msg });
        // 会话级 trace（issue #1989）：挂死不再静默——重试进 turn trace（inference_retry）。
        notifyStreamRetry(options, config, { attempt: attempt + 1, maxRetries, delayMs: delay, kind: watchdogTimedOut ? 'timeout' : 'transient', error: msg });
        // 可中断退避（codex audit R2 对称应用）：abort 立即醒来，醒后已 abort 则不再重试
        await abortableSleep(delay, signal);
        if (!signal?.aborted) continue;
      }
      // ADR-068 刀 1：首字节后断流续接——emittedOutput=true 且属可续接断流（D3 表：网络瞬态 /
      // 429/5xx 由 isRetryableModelCallError 覆盖；stream inactivity 看门狗超时为主场景）且预算
      // 未耗尽时，accumulator 以断点态 seed 后重发（prefix 请求形状是刀 2）。abort 永远优先于
      // 续接；first-byte 超时 emittedOutput 必为 false，恒走上面的首字节前重试，不进此分支。
      // 预算耗尽 / 确定性错误（401/400 等）同样不进此分支，回落下方现有 error+throw 路径。
      const resumableStreamBreak = emittedOutput
        && !signal?.aborted
        && reconnectsUsed < reconnectMax
        && (timedOutKind === 'stream inactivity' || isRetryableModelCallError(effectiveErr));
      if (resumableStreamBreak) {
        reconnectsUsed += 1;
        usageFromBrokenAttempts = mergeAttemptUsage(usageFromBrokenAttempts, acc.usage);
        // B1/B2 分流（ADR-068 D2 + 刀 3）：B1 需要能力表合同档位与刀 2 的 prefix 请求形状
        // 同时就位（STREAM_RESUME_B1_PREFIX_SHAPE_LANDED），续写 delta 才允许 append 进
        // 断点同一条消息；否则走 B2 诚实分段——发 stream_break 信号让调用方把断点 partial
        // 以带中断标记的 assistant 消息落库，续答用全新累积器另起一段，绝不把重发内容
        // append 进旧消息冒充单次生成（D2 边界两级都禁止）。
        const streamResumeMode = resolveModelCapabilities(config.provider, config.model).streamResume?.mode;
        const b1PrefixContractActive = STREAM_RESUME_B1_PREFIX_SHAPE_LANDED
          && (streamResumeMode === 'prefix-param' || streamResumeMode === 'trailing-assistant');
        // 断点含完整 tool_call 时 prefix assistant 会带 tool-call 而无配对 tool-result——
        // AI SDK 的配对校验（MissingToolResultsError，toAiMessages 同约束）在请求发出前就
        // 拒掉，B1 发不出去：此形状回落 B2 诚实分段（partial 落库、模型在续答里重发完整
        // 调用，对齐 D2「半截丢弃重生成」的安全幂等精神）。半截 tool_call 已被 seed 剔除，
        // 不会误触发本判据。
        const seed = seedAccumulatorFromBreakpoint(acc);
        const isB1Segment = b1PrefixContractActive && seed.toolCalls.size === 0;
        // ADR-068 刀 4（D5）：断流续接对用户可见——B1/B2 都发 reconnecting 信号（n/N 与
        // 分档随行，renderer 据此在同一 streaming 消息内嵌状态行；B2 另用于分段定格）。
        // 纯呈现信号，不参与上面的续接决策。
        onStream({ type: 'reconnecting', attempt: reconnectsUsed, maxReconnects: reconnectMax, segment: isB1Segment ? 'b1' : 'b2' });
        if (isB1Segment) {
          resumeSeed = seed;
        } else {
          // await：调用方在 stream_break 分支里先落库断点 partial——落库完成前不进退避
          // 与重发，续答终稿不可能抢在 partial 前面写入（PR #1833 复审 Important）。
          await onStream({ type: 'stream_break', error: msg });
          b2KeptText += acc.content;
          logger.info(`[AiSdkAdapter] B2 诚实分段：断点 partial（${acc.charCount} 字符）交调用方落库，续答另起新消息 (${reconnectsUsed}/${reconnectMax})`);
        }
        // 退避复用 computeRetryBackoffMs（base 1s + ±25% jitter），续接场景封顶 4s（ADR D4：
        // 打字中断要快恢复）；429 的 retry-after 优先且不受此封顶（限流等少了没用）。
        const retryAfterMs = extractRetryAfterMs(err);
        const backoffMs = computeRetryBackoffMs(reconnectsUsed - 1, STREAM_RETRY_BASE_DELAY_MS, retryAfterMs);
        const delay = retryAfterMs != null ? backoffMs : Math.min(backoffMs, STREAM_RECONNECT_BACKOFF_CAP_MS);
        logger.warn(`[AiSdkAdapter] 首字节后断流 "${msg}" (code=${code})，${delay}ms 后断点续接 (${reconnectsUsed}/${reconnectMax})${retryAfterMs != null ? ' [retry-after]' : ''}`);
        // CLI 可见性（D5）：与非流式/首字节前重试同一事件通道扩展 reconnect 语义，订阅方打一行提示。
        retryEvents.emit('reconnect', {
          provider: config.provider,
          attempt: reconnectsUsed,
          maxReconnects: reconnectMax,
          delay,
          error: msg,
          segment: isB1Segment ? 'b1' : 'b2',
        });
        // 会话级 trace：断流续接同样进 inference_retry（kind='reconnect'）。
        notifyStreamRetry(options, config, { attempt: reconnectsUsed, maxRetries: reconnectMax, delayMs: delay, kind: 'reconnect', error: msg });
        // abort 短路：续接退避与重发全程可中断（复用首字节前重试的 abortableSleep 先例），
        // 醒后已 abort 则不再重发，回落下方 throw 路径（与现状 abort 语义一致）。
        await abortableSleep(delay, signal);
        if (!signal?.aborted) continue;
      }
      healthMonitor.recordFailure(config.provider, { cancelled: isCancellationError(err, signal), model: config.model, error: err });
      const finalErr = toBadSuccessBodyUserError(effectiveErr);
      if (!signal?.aborted) {
        onStream({ type: 'error', error: summarizeModelErrorForUser(finalErr instanceof Error ? finalErr.message : msg, undefined, getHostUiLocale(), getHostUiSurface()), ...(code ? { errorCode: code } : {}) });
      }
      logInferenceFailure(effectiveErr, 'streamText', config, messages);
      throw finalErr;
    }
  }
}
