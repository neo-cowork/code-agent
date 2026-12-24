// ============================================================================
// Quick Model Service - Provides fast, cheap AI for simple tasks
// ============================================================================
// Uses the quick model (cheapest, fastest) for simple operations:
// - Format conversion
// - Quick classification
// - Simple transformations
// - Yes/No decisions
// ============================================================================

import { createLogger } from '../services/infra/logger';
import {
  DEFAULT_MODELS,
  DEFAULT_PROVIDER,
  INFERENCE_TIMEOUTS,
  MODEL_API_ENDPOINTS,
  MODEL_FEATURES,
  QUICK_LANE_LOW_REASONING_EFFORT_MODELS,
  QUICK_LANE_NO_REASONING_EFFORT_MODELS,
  QUICK_LANE_THINKING_OFF_MODELS,
  QUICK_MODEL_AUTH_BLACKLIST_MS,
} from '../../shared/constants';
import { resolveModelRequestTemperature } from '../../shared/modelSampling';
import { getConfigService } from '../services/core/configService';
import { normalizeApiKey } from '../services/core/configHelpers';
import { getProviderLimiter, type ConcurrencyLane } from './concurrencyLimiter';
import { isZhipuFreeModel, resolveProviderApiKey, resolveProviderBaseUrl } from './providers/providerResolution';
import { resolveConfiguredDefaultProvider } from '../../shared/modelDefaults';
import { resolveProviderProtocol } from '../../shared/modelRuntime';
import { resolveModelCapabilities } from './modelCapabilityMatrix';
import { getMemoryModelOverride, getQuickModelSignal, type MemoryModelOverride } from './memoryModelOverrideScope';
import type { ModelConfig, ModelProvider } from '../../shared/contract';
import { applyOutboundSecretMask } from '../security/outboundSecretMask';
import { looksLikeSse, parseSseChatCompletion, readChatCompletionFinishReason } from './parseSseChatCompletion';

const logger = createLogger('QuickModel');

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

export interface QuickModelResult {
  success: boolean;
  content?: string;
  error?: string;
  authFailed?: boolean;
  failureReason?: QuickModelFailureReason;
  status?: number;
  provider?: string;
  model?: string;
  attempts?: number;
}

export type QuickModelFailureReason =
  | 'not_configured'
  | 'limiter_unavailable'
  | 'rate_limited'
  | 'server_error'
  | 'http_error'
  | 'auth_failed'
  | 'invalid_response'
  | 'empty_response'
  | 'truncated_response'
  | 'transport_error';

export interface QuickModelAuthFailure {
  provider: string;
  model: string;
  status: number;
  at: number;
}

export interface QuickModelFailure {
  provider?: string;
  model?: string;
  failureReason: QuickModelFailureReason;
  status?: number;
  at: number;
}

export interface ClassificationResult {
  category: string;
  confidence: number;
  reasoning?: string;
}

// ----------------------------------------------------------------------------
// Quick Model Service
// ----------------------------------------------------------------------------

interface QuickModelConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  provider: string;
  /** thinking 模型（如 mimo）当 quick model 时需关闭思考，否则短输出额度被 reasoning 吃光返回空 */
  disableThinking: boolean;
  /** 不能关思考的推理模型（如 glm-5.3，见 QUICK_LANE_LOW_REASONING_EFFORT_MODELS）改发低推理档 */
  reasoningEffort?: 'low' | 'none';
  temperature?: number;
  routeSource: 'memory' | 'fast' | 'code' | 'default' | 'env';
}

interface QuickTaskOptions {
  literalText?: boolean;
  lane?: ConcurrencyLane;
}

let quickModelAuthFailure: QuickModelAuthFailure | null = null;
let quickModelFailure: QuickModelFailure | null = null;

// 鉴权失败拉黑表：key = provider:model:key指纹（指纹=长度+末4位，不存整 key）。
// 「有一个失效的 key」不能比「没有 key」更糟：401/403 后该候选在窗口内不再入选，
// 解析降到下一级；换 key 指纹即变 → 立即恢复重试。
const quickAuthBlacklist = new Map<string, number>();
// 每次调用都重解析（getSettings 是内存读，成本远小于随后的 LLM 请求），
// 只在解析结果变化时打 info，恒定结果不刷屏。
const lastResolvedLogKeys: Partial<Record<'quick' | 'memory', string>> = {};
// 只配官方 key 而 quick 已是 0ki 档时的提示，进程内只打一次（每次调用都重解析，不去抖会刷屏）
let warnedOfficialKeyOnly = false;

function blacklistKey(provider: string, model: string, apiKey: string): string {
  return `${provider}:${model}:${apiKey.length}:${apiKey.slice(-4)}`;
}

function isAuthBlacklisted(provider: string, model: string, apiKey: string): boolean {
  const key = blacklistKey(provider, model, apiKey);
  const at = quickAuthBlacklist.get(key);
  if (at === undefined) return false;
  if (Date.now() - at >= QUICK_MODEL_AUTH_BLACKLIST_MS) {
    quickAuthBlacklist.delete(key);
    return false;
  }
  return true;
}

export function getQuickModelAuthFailure(): QuickModelAuthFailure | null {
  return quickModelAuthFailure ? { ...quickModelAuthFailure } : null;
}

export function getQuickModelFailure(): QuickModelFailure | null {
  return quickModelFailure ? { ...quickModelFailure } : null;
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function parseChatCompletionContent(payload: unknown): string | null {
  if (!isUnknownRecord(payload) || !isUnknownArray(payload.choices)) {
    return null;
  }

  const firstChoice = payload.choices[0];
  if (!isUnknownRecord(firstChoice) || !isUnknownRecord(firstChoice.message)) {
    return null;
  }

  const content = firstChoice.message.content;
  return typeof content === 'string' && content.length > 0 ? content : null;
}

type QuickModelResponseParseResult =
  | { kind: 'content'; content: string; finishReason?: string }
  | { kind: 'empty'; finishReason?: string }
  | { kind: 'invalid'; error: string };

async function parseQuickModelResponse(response: Response): Promise<QuickModelResponseParseResult> {
  const rawBody = await response.text();
  const trimmedBody = rawBody.trimStart();
  const contentType = response.headers.get('content-type') ?? '';
  if (looksLikeSse(contentType, trimmedBody)) {
    const parsed = parseSseChatCompletion(rawBody);
    if (parsed.kind === 'invalid') {
      return { kind: 'invalid', error: `Quick model returned ${parsed.error}` };
    }
    return parsed;
  }
  if (!trimmedBody) return { kind: 'empty' };

  let payload: unknown;
  try {
    payload = JSON.parse(trimmedBody);
  } catch {
    return { kind: 'invalid', error: 'Quick model returned invalid JSON' };
  }
  const content = parseChatCompletionContent(payload);
  const finishReason = readChatCompletionFinishReason(payload);
  return content ? { kind: 'content', content, finishReason } : { kind: 'empty', finishReason };
}

/**
 * Providers whose `/chat/completions` endpoints accept `thinking: { type: 'disabled' }`.
 * OpenAI, Grok, Qwen, OpenRouter, Gemini, etc. reject an unknown top-level `thinking` field
 * with HTTP 400 even for models tagged `'reasoning'` in MODEL_FEATURES.
 */
const THINKING_DISABLED_PARAM_PROVIDERS = new Set([
  'zhipu',
  'xiaomi',
  'moonshot',
  'deepseek',
  'volcengine',
  'longcat',
]);

function isThinkingModel(provider: string, model: string): boolean {
  if (!THINKING_DISABLED_PARAM_PROVIDERS.has(provider)) {
    return false;
  }
  return (MODEL_FEATURES[model] ?? []).includes('reasoning') || QUICK_LANE_THINKING_OFF_MODELS.includes(model);
}

/**
 * quick 车道低推理档：不能关思考的推理模型（如 glm-5.3）用 reasoning_effort:'low'
 * 保住短输出预算。置位时 disableThinking 必须为 false —— 官方端点对这些 id 拒绝
 * thinking.type=disabled，两把控制不能同时上请求体。
 */
function quickLaneReasoningEffort(model: string): 'low' | undefined {
  return QUICK_LANE_LOW_REASONING_EFFORT_MODELS.includes(model) ? 'low' : undefined;
}

function isProviderExplicitlyDisabled(provider: string): boolean {
  try {
    return getConfigService().getSettings().models.providers?.[provider]?.enabled === false;
  } catch {
    return false;
  }
}

function getConfiguredProviderBaseUrl(provider: string): string | undefined {
  try {
    return getConfigService().getSettings().models.providers?.[provider]?.baseUrl;
  } catch {
    return undefined;
  }
}

/**
 * 把一个路由角色（provider + model）解析成 quick model config。
 * 拿不到 API key 或 endpoint 时返回 null（交由上层回落）。
 * 智谱免费档走官方端点 bigmodel.cn（0ki 代理不稳定支持免费 ID）。
 */
function resolveRole(
  provider: string,
  model: string,
  routeSource: QuickModelConfig['routeSource'],
  misses?: string[],
): QuickModelConfig | null {
  const label = `${routeSource} ${provider}/${model}`;
  if (isProviderExplicitlyDisabled(provider)) {
    misses?.push(`${label}: provider disabled`);
    return null;
  }

  const identityConfig = { provider: provider as ModelProvider, model } as ModelConfig;
  const modelConfig = {
    provider: provider as ModelProvider,
    model,
    baseUrl: isZhipuFreeModel(identityConfig) ? undefined : getConfiguredProviderBaseUrl(provider),
  } as ModelConfig;
  const apiKey = resolveProviderApiKey(modelConfig, { trustConfigKey: false });
  if (!apiKey) {
    misses?.push(`${label}: no key`);
    return null;
  }
  if (isAuthBlacklisted(provider, model, apiKey)) {
    misses?.push(`${label}: key blacklisted after auth failure`);
    return null;
  }

  const baseUrl = resolveProviderBaseUrl({ ...modelConfig, apiKey });
  if (!baseUrl) {
    misses?.push(`${label}: no endpoint`);
    return null;
  }

  const reasoningEffort = quickLaneReasoningEffort(model);
  return {
    apiKey,
    baseUrl,
    model,
    provider,
    disableThinking: reasoningEffort === undefined && isThinkingModel(provider, model),
    reasoningEffort,
    routeSource,
  };
}

function resolveMemoryOverride(override: MemoryModelOverride): QuickModelConfig | null {
  if (isProviderExplicitlyDisabled(override.provider)) return null;
  const modelConfig = {
    provider: override.provider as ModelProvider,
    model: override.model,
    apiKey: override.apiKey,
    baseUrl: override.baseUrl,
  } as ModelConfig;
  const apiKey = override.apiKey ?? resolveProviderApiKey(modelConfig, { trustConfigKey: false });
  if (!apiKey || isAuthBlacklisted(override.provider, override.model, apiKey)) return null;
  const baseUrl = override.baseUrl ?? resolveProviderBaseUrl({ ...modelConfig, apiKey });
  if (!baseUrl) return null;
  const reasoningEffort = quickLaneReasoningEffort(override.model);
  return {
    apiKey,
    baseUrl,
    model: override.model,
    provider: override.provider,
    disableThinking: reasoningEffort === undefined && isThinkingModel(override.provider, override.model),
    reasoningEffort,
    routeSource: 'memory',
  };
}

const NON_OPENAI_CHAT_PROVIDERS = new Set(['claude', 'anthropic', 'gemini', 'dashscope']);

/**
 * 当 `routing.fast` 和 `routing.code` 都未解析出可用候选时，回落到用户已配置的默认
 * OpenAI 兼容 provider（包括自定义 `custom-*` 中转与显式配置的内置 provider，如仅配了
 * `models.default = "openai"` 而未单独配 `routing.fast` 的环境）。
 *
 * 协议门：quick 车道只会说 OpenAI /chat/completions + Bearer（executeQuickAttempt）。
 * 非 OpenAI Chat 协议（claude / gemini / dashscope / responses）不进本车道——否则错格式
 * 请求会把主聊天还在用的 key 拉黑（quickAuthBlacklist）并污染 quickModelAuthFailure 诊断。
 */
function resolveDefaultOpenAiCompatibleProvider(misses: string[]): QuickModelConfig | null {
  const settings = getConfigService().getSettings().models;
  const configuredExplicit = Boolean(settings.default?.trim() || settings.defaultProvider?.trim());
  const provider = resolveConfiguredDefaultProvider(settings, DEFAULT_PROVIDER) as string;
  const isBuiltin = Boolean((MODEL_API_ENDPOINTS as Record<string, string>)[provider]);
  const providerSettings = settings.providers?.[provider];
  if (isBuiltin && !configuredExplicit && !providerSettings?.enabled) return null;
  const model = providerSettings?.model;
  if (!model) {
    if (!isBuiltin) misses.push(`default ${provider}: no model configured`);
    return null;
  }
  if (NON_OPENAI_CHAT_PROVIDERS.has(provider)) {
    misses.push(`default ${provider}: protocol unsupported by quick lane (OpenAI-compatible only)`);
    return null;
  }
  const declaredProtocol = resolveProviderProtocol(provider, providerSettings);
  const matrixProtocol = resolveModelCapabilities(provider as ModelProvider, model).protocol;
  if (declaredProtocol !== 'openai' || matrixProtocol === 'responses') {
    const effectiveProtocol = matrixProtocol === 'responses' && declaredProtocol !== 'claude'
      ? 'responses'
      : declaredProtocol;
    misses.push(`default ${provider}: protocol '${effectiveProtocol}' unsupported by quick lane (OpenAI-compatible only)`);
    return null;
  }
  return resolveRole(provider, model, 'default', misses);
}

function pushUniqueCandidate(resolved: QuickModelConfig[], candidate: QuickModelConfig | null): void {
  if (!candidate) return;
  if (resolved.some((current) => (
    current.provider === candidate.provider
    && current.model === candidate.model
    && current.apiKey === candidate.apiKey
  ))) return;
  resolved.push(candidate);
}

/**
 * 解析 quick model（策略化）：
 *  1) 优先专用快模型 `routing.fast`（常态 = 0ki glm-5.3-flash，非 thinking 真快模型）
 *  2) 无专用快模型 key → 回落主模型 `routing.code`（如 mimo）；thinking 模型自动关思考
 *  3) config 路径完全失败 → 兜底直连 0ki 端点 + env key（历史行为同形，端点已随 quick 切 0ki）
 *  4) 都拿不到 → null（调用方：intent 走关键词兜底，其余 quick 任务 skip）
 */
function initializeQuickModelCandidates(route: 'quick' | 'memory' = 'quick'): QuickModelConfig[] {
  const resolved: QuickModelConfig[] = [];
  const misses: string[] = [];
  try {
    if (route === 'memory') {
      const override = getMemoryModelOverride();
      if (override) pushUniqueCandidate(resolved, resolveMemoryOverride(override));
    }
    const routing = getConfigService().getSettings().models.routing;
    if (route === 'memory' && routing.memory) {
      pushUniqueCandidate(
        resolved,
        resolveRole(routing.memory.provider, routing.memory.model, 'memory', misses),
      );
    }
    pushUniqueCandidate(resolved, resolveRole(routing.fast.provider, routing.fast.model, 'fast', misses));
    pushUniqueCandidate(resolved, resolveRole(routing.code.provider, routing.code.model, 'code', misses));
    if (resolved.length === 0) pushUniqueCandidate(resolved, resolveDefaultOpenAiCompatibleProvider(misses));
  } catch (error) {
    logger.warn(`${route === 'memory' ? 'Memory' : 'Quick'} model config resolution failed, falling back to env`, {
      error: String(error),
    });
  }

  if (resolved.length === 0) {
    // env 兜底按 DEFAULT_MODELS.quick 的档位走三态解析（R2）：quick 非 free（glm-5.3-flash，
    // 0ki）⇒ ZHIPU_API_KEY，端点由 resolveProviderBaseUrl 三态解析出 0ki；quick 是 free 档
    // 才用 bigmodel.cn + ZHIPU_OFFICIAL_API_KEY（resolveProviderApiKey 对 free 档同此优先级）。
    // 不写死任何端点字符串，也不拿官方 key 去请求 0ki 模型（反着同样 401/404）。
    const quickModelConfig = { provider: 'zhipu', model: DEFAULT_MODELS.quick } as ModelConfig;
    const isFreeQuick = isZhipuFreeModel(quickModelConfig);
    const envApiKey = isFreeQuick
      ? normalizeApiKey(process.env.ZHIPU_OFFICIAL_API_KEY) || normalizeApiKey(process.env.ZHIPU_API_KEY)
      : normalizeApiKey(process.env.ZHIPU_API_KEY);
    if (!envApiKey) misses.push(`env zhipu/${DEFAULT_MODELS.quick}: no ZHIPU_API_KEY in environment`);
    if (!envApiKey && normalizeApiKey(process.env.ZHIPU_OFFICIAL_API_KEY) && !warnedOfficialKeyOnly) {
      warnedOfficialKeyOnly = true;
      logger.warn(`Quick env fallback skipped: only ZHIPU_OFFICIAL_API_KEY set but ${DEFAULT_MODELS.quick} is not a free-tier model; set ZHIPU_API_KEY`);
    }
    if (envApiKey && isProviderExplicitlyDisabled('zhipu')) misses.push(`env zhipu/${DEFAULT_MODELS.quick}: provider disabled`);
    else if (envApiKey && isAuthBlacklisted('zhipu', DEFAULT_MODELS.quick, envApiKey)) misses.push(`env zhipu/${DEFAULT_MODELS.quick}: key blacklisted after auth failure`);
    if (!isProviderExplicitlyDisabled('zhipu') && envApiKey && !isAuthBlacklisted('zhipu', DEFAULT_MODELS.quick, envApiKey)) {
      const baseUrl = resolveProviderBaseUrl({ ...quickModelConfig, apiKey: envApiKey });
      if (baseUrl) {
        resolved.push({
          apiKey: envApiKey,
          baseUrl,
          model: DEFAULT_MODELS.quick,
          provider: 'zhipu',
          disableThinking: false,
          reasoningEffort: quickLaneReasoningEffort(DEFAULT_MODELS.quick),
          routeSource: 'env',
        });
      }
    }
  }

  const [primary] = resolved;
  if (!primary) {
    logger.warn(
      `${route === 'memory' ? 'Memory' : 'Quick'} model unavailable: ${misses.join('; ') || 'no route attempted'}`,
      { misses },
    );
    delete lastResolvedLogKeys[route];
    return [];
  }

  const logKey = `${primary.routeSource}:${primary.provider}:${primary.model}`;
  if (logKey !== lastResolvedLogKeys[route]) {
    lastResolvedLogKeys[route] = logKey;
    const details = {
      provider: primary.provider,
      model: primary.model,
      disableThinking: primary.disableThinking,
    };
    logger.info(
      route === 'memory' ? 'Memory model resolved' : 'Quick model resolved',
      route === 'memory' ? { ...details, routeSource: primary.routeSource } : details,
    );
  }
  return resolved;
}

function initializeQuickModel(): QuickModelConfig | null {
  return initializeQuickModelCandidates()[0] ?? null;
}

function quickFailure(
  config: QuickModelConfig,
  failureReason: QuickModelFailureReason,
  error: string,
  extra: Pick<QuickModelResult, 'authFailed' | 'status'> = {},
): QuickModelResult {
  return {
    success: false,
    error,
    failureReason,
    provider: config.provider,
    model: config.model,
    ...extra,
  };
}

function trackQuickModelResult(result: QuickModelResult): QuickModelResult {
  if (result.success) {
    quickModelFailure = null;
    return result;
  }
  if (result.failureReason) {
    quickModelFailure = {
      provider: result.provider,
      model: result.model,
      failureReason: result.failureReason,
      status: result.status,
      at: Date.now(),
    };
  }
  return result;
}

function isRateLimitFailure(status: number, body: string): boolean {
  return status === 429
    || /(?:code\D*)?(?:1302|1305)|速率限制|访问量过大/u.test(body);
}

function toAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string' && reason.length > 0) return new Error(reason);
  return new Error('Quick model request aborted');
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(toAbortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(toAbortError(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

async function executeQuickAttempt(
  config: QuickModelConfig,
  prompt: string,
  effectiveMaxTokens: number,
  signal?: AbortSignal,
  requireComplete = false,
  defaultTimeoutMs: number = INFERENCE_TIMEOUTS.QUICK_MODEL_REQUEST_MS,
  lane: ConcurrencyLane = 'primary',
): Promise<QuickModelResult> {
  const limiter = getProviderLimiter(config.provider);
  const timeoutController = new AbortController();
  const callerSignal = signal ?? getQuickModelSignal();
  const raceSignal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutController.signal])
    : timeoutController.signal;
  const timeoutId = setTimeout(() => {
    timeoutController.abort(new Error(`Quick model request timed out after ${defaultTimeoutMs}ms`));
  }, defaultTimeoutMs);
  timeoutId.unref?.();

  let acquired = false;
  try {
    if (limiter) {
      await limiter.acquire(raceSignal, lane);
      acquired = true;
    }
  } catch (error) {
    clearTimeout(timeoutId);
    const failureReason: QuickModelFailureReason = raceSignal.aborted
      ? 'transport_error'
      : 'limiter_unavailable';
    const abortReason: unknown = raceSignal.aborted ? raceSignal.reason : undefined;
    const message = abortReason instanceof Error
      ? abortReason.message
      : error instanceof Error ? error.message : String(error);
    return quickFailure(config, failureReason, message);
  }

  try {
    if (raceSignal.aborted) {
      throw toAbortError(raceSignal);
    }
    // 出云密钥掩码（N-PROMPT-SECRET-MASK）：快模型旁路（建议/归档判断等）也带会话原文，
    // 开关开时同样掩码、回包还原；掩码失败落入下方 catch → 失败结果，不发请求。
    const outboundMask = applyOutboundSecretMask(
      [{ role: 'user', content: prompt }],
      undefined,
      { provider: config.provider, model: config.model },
    );
    const temperature = resolveModelRequestTemperature(config.model, config.temperature ?? 0.1, config.provider);
    const body: Record<string, unknown> = {
      model: config.model,
      messages: outboundMask?.messages ?? [{ role: 'user', content: prompt }],
      max_tokens: effectiveMaxTokens,
      ...(temperature !== undefined ? { temperature } : {}),
      stream: false,
    };
    if (config.disableThinking) {
      body.thinking = { type: 'disabled' };
    }
    const effectiveReasoningEffort = config.reasoningEffort
      ?? (config.provider === 'xiaomi' && QUICK_LANE_NO_REASONING_EFFORT_MODELS.includes(config.model) ? 'none' : undefined);
    if (effectiveReasoningEffort) {
      body.reasoning_effort = effectiveReasoningEffort;
    }

    const response = await raceWithAbort(
      fetch(`${config.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: raceSignal,
      }),
      raceSignal,
    );

    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        quickAuthBlacklist.set(blacklistKey(config.provider, config.model, config.apiKey), Date.now());
        quickModelAuthFailure = {
          provider: config.provider,
          model: config.model,
          status: response.status,
          at: Date.now(),
        };
        logger.error('快模型鉴权失败，疑似 API Key 无效或已过期', {
          provider: config.provider,
          model: config.model,
          status: response.status,
        });
        return quickFailure(
          config,
          'auth_failed',
          `${response.status} 快模型鉴权失败：API Key 可能无效或已过期`,
          { authFailed: true, status: response.status },
        );
      }
      const responseBody = await raceWithAbort(response.text(), raceSignal);
      if (isRateLimitFailure(response.status, responseBody)) {
        limiter?.onRateLimit();
        return quickFailure(
          config,
          'rate_limited',
          `${response.status} ${responseBody.slice(0, 200)}`,
          { status: response.status },
        );
      }
      if (response.status >= 500 && response.status <= 599) {
        return quickFailure(
          config,
          'server_error',
          `${response.status} ${responseBody.slice(0, 200)}`,
          { status: response.status },
        );
      }
      return quickFailure(
        config,
        'http_error',
        `${response.status} ${responseBody.slice(0, 200)}`,
        { status: response.status },
      );
    }

    quickModelAuthFailure = null;
    limiter?.onSuccess();
    const parsed = await raceWithAbort(parseQuickModelResponse(response), raceSignal);
    if (requireComplete && parsed.kind !== 'invalid'
        && (parsed.finishReason === 'length' || parsed.finishReason === 'max_tokens')) {
      return quickFailure(config, 'truncated_response', 'Quick model reached its output token limit');
    }
    if (parsed.kind === 'content') {
      const content = outboundMask
        ? (outboundMask.restore({ type: 'text', content: parsed.content }).content ?? parsed.content)
        : parsed.content;
      return { success: true, content, provider: config.provider, model: config.model };
    }
    if (parsed.kind === 'invalid') {
      logger.error('Quick model returned an invalid response shape', {
        provider: config.provider,
        model: config.model,
        status: response.status,
        contentType: response.headers.get('content-type'),
      });
      return quickFailure(
        config,
        'invalid_response',
        parsed.error,
        { status: response.status },
      );
    }
    return quickFailure(config, 'empty_response', 'Empty response from quick model');
  } catch (error) {
    logger.error('Quick task failed', { error });
    return quickFailure(
      config,
      'transport_error',
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    clearTimeout(timeoutId);
    if (acquired) limiter?.release(lane);
  }
}

/**
 * Execute a quick task with the fast model
 *
 * @param prompt - The task prompt
 * @param options - Reject truncated literal text and use literal generation settings on verified routes
 * @returns The result
 */
export async function quickTask(
  prompt: string,
  maxTokens?: number,
  signal?: AbortSignal,
  options?: QuickTaskOptions,
): Promise<QuickModelResult> {
  const candidates = initializeQuickModelCandidates();
  const [primary] = candidates;
  if (!primary) {
    return trackQuickModelResult({
      success: false,
      error: 'Quick model not configured',
      failureReason: 'not_configured',
      attempts: 0,
    });
  }

  const effectiveMaxTokens = maxTokens ?? 512;
  // fast 过载/服务端异常时切 routing.code；只有一个候选时经同一 limiter/backoff 再试一次。
  const attempts = candidates.length > 1 ? candidates.slice(0, 2) : [primary, primary];
  for (const [index, config] of attempts.entries()) {
    // The Xiaomi route can exhaust short completions even with thinking disabled.
    // At the default temperature it also sometimes returned the old field value.
    const literalText = options?.literalText
      && config.provider === 'xiaomi'
      && QUICK_LANE_NO_REASONING_EFFORT_MODELS.includes(config.model);
    const result = await executeQuickAttempt(
      literalText ? { ...config, reasoningEffort: 'none', temperature: 0 } : config,
      prompt,
      effectiveMaxTokens,
      signal,
      options?.literalText,
      INFERENCE_TIMEOUTS.QUICK_MODEL_REQUEST_MS,
      options?.lane ?? 'primary',
    );
    const withAttempts = { ...result, attempts: index + 1 };
    if (withAttempts.success) return trackQuickModelResult(withAttempts);
    if (withAttempts.failureReason !== 'rate_limited' && withAttempts.failureReason !== 'server_error') {
      return trackQuickModelResult(withAttempts);
    }
    const next = attempts[index + 1];
    if (!next) return trackQuickModelResult(withAttempts);
    logger.info('Quick task retrying after transient failure', {
      failureReason: withAttempts.failureReason,
      fromProvider: config.provider,
      fromModel: config.model,
      toProvider: next.provider,
      toModel: next.model,
    });
  }
  return trackQuickModelResult(quickFailure(primary, 'transport_error', 'Quick task ended without an attempt'));
}

/**
 * Execute a memory organization task.
 *
 * Candidate order is routing.memory -> routing.fast -> routing.code ->
 * the historical Zhipu env fallback. When routing.memory is absent, the
 * prompt and model selection are identical to quickTask.
 */
export async function memoryTask(
  prompt: string,
  maxTokens?: number,
  signal?: AbortSignal,
): Promise<QuickModelResult> {
  const candidates = initializeQuickModelCandidates('memory');
  const [primary] = candidates;
  if (!primary) {
    return trackQuickModelResult({
      success: false,
      error: 'Memory model not configured',
      failureReason: 'not_configured',
      attempts: 0,
    });
  }

  const effectiveMaxTokens = maxTokens ?? 512;
  const attempts = candidates.length > 1 ? candidates.slice(0, 2) : [primary, primary];
  for (const [index, config] of attempts.entries()) {
    const result = await executeQuickAttempt(
      config,
      prompt,
      effectiveMaxTokens,
      signal,
      false,
      INFERENCE_TIMEOUTS.MEMORY_MODEL_REQUEST_MS,
      'background',
    );
    const withAttempts = { ...result, attempts: index + 1 };
    if (withAttempts.success) return trackQuickModelResult(withAttempts);
    if (withAttempts.failureReason !== 'rate_limited' && withAttempts.failureReason !== 'server_error') {
      return trackQuickModelResult(withAttempts);
    }
    const next = attempts[index + 1];
    if (!next) return trackQuickModelResult(withAttempts);
    logger.info('Memory task retrying after transient failure', {
      failureReason: withAttempts.failureReason,
      fromProvider: config.provider,
      fromModel: config.model,
      toProvider: next.provider,
      toModel: next.model,
    });
  }
  return trackQuickModelResult(quickFailure(primary, 'transport_error', 'Memory task ended without an attempt'));
}

/**
 * Quick yes/no decision
 *
 * @param question - The question to decide
 * @returns true for yes, false for no, null if unable to decide
 */
export async function quickDecision(question: string): Promise<boolean | null> {
  const prompt = `Answer the following question with only "yes" or "no", nothing else:
${question}`;

  const result = await quickTask(prompt);
  if (!result.success || !result.content) return null;

  const answer = result.content.toLowerCase().trim();
  if (answer.includes('yes')) return true;
  if (answer.includes('no')) return false;
  return null;
}

/**
 * Quick classification into predefined categories
 *
 * @param text - The text to classify
 * @param categories - The possible categories
 * @returns The classification result
 */
export async function quickClassify(
  text: string,
  categories: string[]
): Promise<ClassificationResult | null> {
  const prompt = `Classify the following text into exactly ONE of these categories: ${categories.join(', ')}

Text: "${text}"

Respond with only the category name, nothing else.`;

  const result = await quickTask(prompt);
  if (!result.success || !result.content) return null;

  const answer = result.content.trim().toLowerCase();

  // Find best matching category
  for (const category of categories) {
    if (answer.includes(category.toLowerCase())) {
      return { category, confidence: 0.9 };
    }
  }

  // If no exact match, use the first word of the response
  const firstWord = answer.split(/\s+/)[0];
  for (const category of categories) {
    if (category.toLowerCase().startsWith(firstWord)) {
      return { category, confidence: 0.6 };
    }
  }

  return null;
}

/**
 * Quick text extraction/transformation
 *
 * @param text - The source text
 * @param instruction - What to extract/transform
 * @returns The extracted/transformed text
 */
export async function quickExtract(
  text: string,
  instruction: string
): Promise<string | null> {
  const prompt = `${instruction}

Text: "${text}"

Provide only the extracted/transformed result, nothing else.`;

  const result = await quickTask(prompt);
  return result.success ? result.content || null : null;
}

/**
 * Reset the quick model configuration
 * Call this when user settings change
 */
export function resetQuickModel(): void {
  quickAuthBlacklist.clear();
  quickModelAuthFailure = null;
  quickModelFailure = null;
  delete lastResolvedLogKeys.quick;
  delete lastResolvedLogKeys.memory;
  logger.debug('Quick model configuration reset');
}

/**
 * Check if quick model is available
 */
export function isQuickModelAvailable(): boolean {
  const config = initializeQuickModel();
  return config !== null;
}

/**
 * Get quick model info for debugging
 */
export function getQuickModelInfo(): { provider: string; model: string } | null {
  const config = getQuickModelRuntimeInfo();
  return config ? { provider: config.provider, model: config.model } : null;
}

export function getQuickModelRuntimeInfo(): { provider: string; model: string; baseUrl: string } | null {
  const config = initializeQuickModel();
  return config ? { provider: config.provider, model: config.model, baseUrl: config.baseUrl } : null;
}
