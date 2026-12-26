// ============================================================================
// Compact Model Service - Provides AI summarization for context compression
// ============================================================================
// Uses the compact model (cheap, fast) for context compression tasks:
// - Conversation summarization
// - Token reduction
// - Information extraction
// ============================================================================

import { ContextLengthExceededError, ModelRouter } from '../model/modelRouter';
import { resolveContextWindow, resolveModelMaxOutputTokens } from '../model/modelLimits';
import { ARTIFACT_UNUSABLE_RESPONSE_PATTERN } from '../model/modelRouterPolicy';
import { EmptySummaryError } from './emptySummaryError';
import { estimateTokens } from './tokenEstimator';
import { PROVIDER_REGISTRY } from '../model/providerRegistry';
import { getConfigService } from '../services';
import type { ModelConfig, ModelProvider } from '../../shared/contract';
import type { AppSettings } from '../../shared/contract/settings';
import { createLogger } from '../services/infra/logger';
import { COMPACTION_SUMMARY, DEFAULT_MODELS, DEFAULT_PROVIDER } from '../../shared/constants';
import { resolveConfiguredDefaultProvider } from '../../shared/modelDefaults';
import { fallbackModelForProvider } from '../../shared/modelRuntime';

const logger = createLogger('CompactModel');

// ----------------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------------

type CompactModelFallbackReason =
  | 'compact_model_unavailable'
  | 'compact_model_missing_api_key'
  | 'compact_context_length_exceeded';

/** 供应商本次调用上报的计数。缺的字段保持缺省，不补 0。 */
interface SummaryCallUsage {
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface CompactModelSummaryMetadata {
  provider: ModelProvider;
  model: string;
  useMainModel: boolean;
  fallbackReason?: CompactModelFallbackReason;
  truncated?: boolean;
  usage?: SummaryCallUsage;
}

export interface CompactModelSummaryResult {
  summary: string;
  metadata: CompactModelSummaryMetadata;
}

interface ResolvedSummaryModel {
  config: ModelConfig;
  useMainModel: boolean;
  fallbackReason?: CompactModelFallbackReason;
}

// ----------------------------------------------------------------------------
// Compact Model Service
// ----------------------------------------------------------------------------

let modelRouter: ModelRouter | null = null;
let configuredResolution: ResolvedSummaryModel | null = null;

const LEGACY_DEFAULT_COMPACT_PROVIDER: ModelProvider = 'moonshot';
const LEGACY_DEFAULT_COMPACT_MODEL = 'kimi-k2.5';

function getProviderBaseUrl(settings: AppSettings, provider: ModelProvider): string | undefined {
  return settings.models?.providers?.[provider]?.baseUrl;
}

function resolveUserMainModel(settings: AppSettings): { provider: ModelProvider; model: string } {
  const provider = (settings.model?.provider || resolveConfiguredDefaultProvider(settings.models, DEFAULT_PROVIDER)) as ModelProvider;
  const model = settings.model?.model || settings.models?.providers?.[provider]?.model || fallbackModelForProvider(provider, settings);
  return { provider, model };
}

function canProviderRunWithoutKey(provider: ModelProvider): boolean {
  return PROVIDER_REGISTRY[provider]?.requiresApiKey === false;
}

function getConfiguredCompactModel(settings: AppSettings): Pick<ModelConfig, 'provider' | 'model'> | null {
  const provider = settings.contextCompression?.compactProvider?.trim() as ModelProvider | undefined;
  const model = settings.contextCompression?.compactModel?.trim();
  if (!provider || !model) return null;
  // This exact pair was persisted even when the user never chose a model.
  if (provider === LEGACY_DEFAULT_COMPACT_PROVIDER && model === LEGACY_DEFAULT_COMPACT_MODEL) return null;
  return { provider, model };
}

function getModelApiKey(
  configService: ReturnType<typeof getConfigService>,
  provider: ModelProvider,
  model: string
): string | undefined {
  if (provider === 'moonshot' && model === DEFAULT_MODELS.compact) {
    return process.env.KIMI_K25_API_KEY || configService.getApiKey(provider);
  }
  return configService.getApiKey(provider);
}

function isContextLengthError(error: unknown): boolean {
  if (error instanceof ContextLengthExceededError) return true;
  const maybeError = error as { code?: string; message?: string; name?: string } | undefined;
  if (maybeError?.code === 'CONTEXT_LENGTH_EXCEEDED' || maybeError?.name === 'ContextLengthExceededError') {
    return true;
  }
  return /context length|上下文长度超出|maximum context length/i.test(maybeError?.message ?? '');
}

function reportedSummaryUsage(usage: {
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
} | undefined): SummaryCallUsage | undefined {
  if (!usage) return undefined;
  const reported: SummaryCallUsage = {};
  if (typeof usage.inputTokens === 'number' && Number.isFinite(usage.inputTokens)) {
    reported.inputTokens = usage.inputTokens;
  }
  if (typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens)) {
    reported.cacheReadTokens = usage.cacheReadTokens;
  }
  if (typeof usage.cacheCreationTokens === 'number' && Number.isFinite(usage.cacheCreationTokens)) {
    reported.cacheCreationTokens = usage.cacheCreationTokens;
  }
  if (
    reported.inputTokens === undefined
    && reported.cacheReadTokens === undefined
    && reported.cacheCreationTokens === undefined
  ) {
    return undefined;
  }
  return reported;
}

async function requestSummary(
  router: ModelRouter,
  config: ModelConfig,
  finalPrompt: string,
  maxTokens: number,
  useMainModel: boolean,
  cacheScopeId: string,
  searchEnabled?: boolean,
  signal?: AbortSignal,
): Promise<{ content: string; truncated?: boolean; usage?: SummaryCallUsage }> {
  if (signal?.aborted) {
    const abortError = new Error('Compaction aborted');
    abortError.name = 'AbortError';
    throw abortError;
  }

  const modelLimit = resolveModelMaxOutputTokens(config.model, config.provider);
  const limit = maxTokens > COMPACTION_SUMMARY.MAX_TOKENS
    ? Math.min(maxTokens, COMPACTION_SUMMARY.RETRY_MAX_TOKENS, Math.max(COMPACTION_SUMMARY.MAX_TOKENS,
      resolveContextWindow(config.model, config.provider) - estimateTokens(finalPrompt)))
    : Math.min(maxTokens, config.maxTokens || COMPACTION_SUMMARY.MAX_TOKENS);
  const outputLimit = Math.min(limit, modelLimit);
  logger.debug('Generating summary', {
    provider: config.provider,
    model: config.model,
    promptLength: finalPrompt.length,
    outputLimit,
    useMainModel,
  });

  const response = await router.inference(
    [{ role: 'user', content: finalPrompt }],
    [],
    {
      ...config,
      maxTokens: outputLimit,
    },
    undefined,
    signal,
    {
      // 摘要是旁路：不给主会话前缀打 cache_control。cacheScopeId 只记录。
      cacheRetention: 'none',
      cacheScopeId,
      ...(config.provider === 'xiaomi' && maxTokens >= COMPACTION_SUMMARY.MAX_TOKENS
        ? { disableSummaryReasoning: true } : {}),
      ...(searchEnabled !== undefined ? { searchEnabled } : {}),
    },
  ).catch((error: unknown) => {
    if (error instanceof Error && ARTIFACT_UNUSABLE_RESPONSE_PATTERN.test(error.message)) {
      throw new EmptySummaryError('empty', error);
    }
    throw error;
  });

  const usage = reportedSummaryUsage(response.usage);
  logger.info('Summary usage', {
    provider: config.provider,
    model: config.model,
    cacheScopeId,
    useMainModel,
    inputTokens: usage?.inputTokens,
    cacheReadTokens: usage?.cacheReadTokens,
    cacheCreationTokens: usage?.cacheCreationTokens,
  });

  const truncated = response.finishReason === 'length' || response.truncated;
  if (response.content?.trim()) {
    logger.debug('Summary generated', {
      responseLength: response.content.length,
    });
    return {
      content: response.content,
      ...(truncated !== undefined ? { truncated } : {}),
      ...(usage !== undefined ? { usage } : {}),
    };
  }

  throw new EmptySummaryError(
    response.thinking && truncated ? 'reasoning-exhausted' : 'empty',
  );
}

/**
 * Initialize the compact model configuration
 */
function initializeCompactModel(): ModelConfig | null {
  const resolution = initializeCompactSummaryModel();
  return resolution?.config ?? null;
}

function initializeCompactSummaryModel(): ResolvedSummaryModel | null {
  try {
    const configService = getConfigService();
    const settings = configService.getSettings();

    // Get base config from user settings (兼容存量 settings.model，缺省读 models.default，未配置回落 DEFAULT_PROVIDER)
    const { provider, model } = resolveUserMainModel(settings);
    const baseConfig: ModelConfig = {
      provider,
      model,
      apiKey: '', // Will be retrieved from secure storage
      baseUrl: getProviderBaseUrl(settings, provider),
      temperature: 0.3, // Lower temperature for consistent summaries
      maxTokens: COMPACTION_SUMMARY.MAX_TOKENS,
    };

    const configured = getConfiguredCompactModel(settings);
    if (!configured) {
      const fast = settings.models?.routing?.fast;
      const fastModel = fast?.model?.trim();
      if (fast?.provider === provider && fastModel && fastModel !== model) {
        const apiKey = getModelApiKey(configService, provider, fastModel);
        if (apiKey || canProviderRunWithoutKey(provider)) {
          logger.info('Compact model initialized', { provider, model: fastModel, source: 'same-provider fast' });
          return { config: { ...baseConfig, model: fastModel, apiKey: apiKey ?? '' }, useMainModel: false };
        }
      }
      const apiKey = getModelApiKey(configService, provider, model);
      if (!apiKey && !canProviderRunWithoutKey(provider)) return null;
      logger.info('Compact model initialized', { provider, model, source: 'main' });
      return { config: { ...baseConfig, apiKey: apiKey ?? '' }, useMainModel: true };
    }

    const key = getModelApiKey(configService, configured.provider, configured.model);
    const baseUrl = getProviderBaseUrl(settings, configured.provider);
    if (key || canProviderRunWithoutKey(configured.provider)) {
      const resolvedApiKey = key ?? '';
      if (
        configuredResolution?.config.provider === configured.provider
        && configuredResolution.config.model === configured.model
        && configuredResolution.config.apiKey === resolvedApiKey
        && configuredResolution.config.baseUrl === baseUrl
      ) {
        return configuredResolution;
      }
      configuredResolution = {
        config: { ...baseConfig, ...configured, apiKey: resolvedApiKey, baseUrl },
        useMainModel: false,
      };
      logger.info('Configured compact model initialized', { ...configured, source: 'configured' });
      return configuredResolution;
    }

    // Preserve the existing fallback chain only for an explicit choice with no key.
    logger.warn('Configured compact model has no API key, using fallback model', configured);
    modelRouter ??= new ModelRouter();
    const fallback = modelRouter.getFallbackConfig('compact', baseConfig);
    if (fallback) {
      const fallbackProvider = fallback.provider as ModelProvider;
      const apiKey = fallback.apiKey || getModelApiKey(configService, fallbackProvider, fallback.model);
      if (apiKey) {
        logger.info('Compact model initialized', { provider: fallbackProvider, model: fallback.model, source: 'fallback' });
        return {
          config: {
            ...fallback,
            apiKey,
            baseUrl: getProviderBaseUrl(settings, fallbackProvider),
            temperature: 0.3,
            maxTokens: COMPACTION_SUMMARY.MAX_TOKENS,
          },
          useMainModel: false,
        };
      }
    }
    const mainKey = getModelApiKey(configService, provider, model);
    if (mainKey || canProviderRunWithoutKey(provider)) {
      logger.info('Compact model initialized', { provider, model, source: 'main' });
      return {
        config: { ...baseConfig, apiKey: mainKey ?? '' },
        useMainModel: true,
        fallbackReason: fallback ? 'compact_model_missing_api_key' : 'compact_model_unavailable',
      };
    }

    logger.error('No API key available for summarization');
    return null;
  } catch (error) {
    logger.error('Failed to initialize compact model', { error });
    return null;
  }
}

function resolveMainSummaryModel(): ResolvedSummaryModel | null {
  const config = initializeMainModel();
  if (!config) return null;
  return {
    config,
    useMainModel: true,
  };
}

function toSummaryResult(
  response: { content: string; truncated?: boolean; usage?: SummaryCallUsage },
  resolution: ResolvedSummaryModel,
): CompactModelSummaryResult {
  return {
    summary: response.content,
    metadata: {
      provider: resolution.config.provider,
      model: resolution.config.model,
      useMainModel: resolution.useMainModel,
      fallbackReason: resolution.fallbackReason,
      ...(response.truncated !== undefined ? { truncated: response.truncated } : {}),
      ...(response.usage !== undefined ? { usage: response.usage } : {}),
    },
  };
}

function applySummaryInstructions(prompt: string, instructions?: string): string {
  return instructions
    ? prompt.replace(/^.*?(?=\n\n对话历史：)/s, instructions)
    : prompt;
}

/**
 * Generate AI summary and return the actual model used.
 */
interface CompactSummaryCallOptions {
  /** 使用主模型做摘要（而非 cheap model），理解上下文更好 */
  useMainModel?: boolean;
  /** 自定义摘要指令，覆盖默认 prompt */
  instructions?: string;
  /** 只记录的范围标签。缺省 compact-summary。 */
  cacheScopeId?: string;
  /** 传给推理层。缺省保持 provider 的搜索默认。 */
  searchEnabled?: boolean;
  /** 上下文超长切换到主模型时，按主模型实际窗口重建摘要 prompt */
  buildFallbackPrompt?: (fallbackModel: Pick<ModelConfig, 'provider' | 'model'>) => string;
  /** Caller cancellation signal; aborts never trigger main-model fallback. */
  signal?: AbortSignal;
}

export async function compactModelSummarizeWithMetadata(
  prompt: string,
  maxTokens: number,
  options?: CompactSummaryCallOptions,
): Promise<CompactModelSummaryResult> {
  // 如果提供了自定义指令，替换 prompt 中的默认指令部分
  const finalPrompt = applySummaryInstructions(prompt, options?.instructions);

  if (process.env.CODE_AGENT_E2E === '1' && process.env.CODE_AGENT_E2E_LOCAL_COMPACT_MODEL === '1') {
    const e2e = await import('../testing/e2e/e2eLocalCompactModel');
    if (e2e.shouldUseE2ELocalCompactModel()) {
      return {
        summary: e2e.buildE2ELocalCompactSummary(finalPrompt),
        metadata: {
          provider: 'acceptance',
          model: 'e2e-local-compact-model',
          useMainModel: false,
        },
      };
    }
  }

  const resolution = options?.useMainModel
    ? resolveMainSummaryModel()
    : initializeCompactSummaryModel();

  if (!resolution) {
    throw new Error('Compact model not configured');
  }

  if (!modelRouter) {
    modelRouter = new ModelRouter();
  }

  try {
    const cacheScopeId = options?.cacheScopeId ?? 'compact-summary';
    const summary = await requestSummary(
      modelRouter,
      resolution.config,
      finalPrompt,
      maxTokens,
      resolution.useMainModel,
      cacheScopeId,
      options?.searchEnabled,
      options?.signal,
    );
    return toSummaryResult(summary, resolution);
  } catch (error) {
    if (options?.signal?.aborted) {
      throw error;
    }
    if (!options?.useMainModel && !resolution.useMainModel && isContextLengthError(error)) {
      const mainResolution = resolveMainSummaryModel();
      if (
        mainResolution
        && (mainResolution.config.provider !== resolution.config.provider || mainResolution.config.model !== resolution.config.model)
      ) {
        const rawFallbackPrompt = options?.buildFallbackPrompt
          ? options.buildFallbackPrompt({
            provider: mainResolution.config.provider,
            model: mainResolution.config.model,
          })
          : prompt;
        const fallbackPrompt = applySummaryInstructions(rawFallbackPrompt, options?.instructions);
        logger.warn('Compact model context window exceeded, retrying with main model', {
          compactProvider: resolution.config.provider,
          compactModel: resolution.config.model,
          mainProvider: mainResolution.config.provider,
          mainModel: mainResolution.config.model,
          promptLength: fallbackPrompt.length,
        });
        try {
          const summary = await requestSummary(
            modelRouter,
            mainResolution.config,
            fallbackPrompt,
            maxTokens,
            true,
            options?.cacheScopeId ?? 'compact-summary',
            options?.searchEnabled,
            options?.signal,
          );
          return toSummaryResult(summary, {
            ...mainResolution,
            fallbackReason: 'compact_context_length_exceeded',
          });
        } catch (fallbackError) {
          logger.error('Failed to generate summary with main model fallback', { error: fallbackError });
          throw fallbackError;
        }
      }
    }

    logger.error('Failed to generate summary', { error });
    throw error;
  }
}

/**
 * Generate AI summary using compact model
 * This function is designed to be passed to the summarizer
 *
 * @param prompt - The summarization prompt
 * @param maxTokens - Maximum tokens for the response
 * @param options - Optional: useMainModel forces main model, instructions overrides default prompt
 * @returns The generated summary text
 */
export async function compactModelSummarize(
  prompt: string,
  maxTokens: number,
  options?: CompactSummaryCallOptions,
): Promise<string> {
  const result = await compactModelSummarizeWithMetadata(prompt, maxTokens, options);
  return result.summary;
}

/**
 * Initialize main model for high-quality summarization
 */
function initializeMainModel(): ModelConfig | null {
  try {
    const configService = getConfigService();
    const settings = configService.getSettings();

    const { provider, model } = resolveUserMainModel(settings);
    const apiKey = getModelApiKey(configService, provider, model);

    if (!apiKey && !canProviderRunWithoutKey(provider)) {
      logger.warn('No API key available for main model summarization');
      return null;
    }

    return {
      provider,
      model,
      apiKey: apiKey ?? '',
      baseUrl: getProviderBaseUrl(settings, provider),
      temperature: 0.3,
      maxTokens: COMPACTION_SUMMARY.MAX_TOKENS,
    };
  } catch (error) {
    logger.error('Failed to initialize main model for summarization', { error });
    return null;
  }
}

/**
 * Reset the compact model configuration
 * Call this when user settings change
 */
export function resetCompactModel(): void {
  configuredResolution = null;
  logger.debug('Compact model configuration reset');
}

/**
 * Get compact model info for debugging
 */
export function getCompactModelInfo(): { provider: string; model: string } | null {
  const config = initializeCompactModel();
  if (!config) return null;
  return {
    provider: config.provider,
    model: config.model,
  };
}
