// ============================================================================
// Provider usage 归一化（WP2-1 cache-aware 记账）
//
// 统一口径：inputTokens = 非缓存输入 tokens（不含 cacheRead / cacheCreation）。
// 各家 API 对缓存的报法不同，必须在 wrapper 层归一后再进预算/显示层：
//   - Anthropic：input_tokens 本身不含缓存，cache_read/cache_creation 独立字段
//   - OpenAI/Zhipu：prompt_tokens 含缓存，命中量在 prompt_tokens_details.cached_tokens
//   - DeepSeek：prompt_cache_hit_tokens / prompt_cache_miss_tokens 平级拆分
//   - Moonshot(Kimi)：顶层 cached_tokens
//   - Gemini：promptTokenCount 含缓存，命中量在 cachedContentTokenCount
// ============================================================================

interface NormalizedContextTokenUsage {
  /** 本轮最终采样步的非缓存输入 tokens（如服务端 compaction 后的末次 message 迭代） */
  inputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface NormalizedTokenUsage {
  usageIncomplete?: boolean;
  /** 非缓存输入 tokens（账单口径：多迭代时为各执行迭代之和） */
  inputTokens: number;
  outputTokens: number;
  /** 缓存命中读取 tokens（按 cacheRead 价计费） */
  cacheReadTokens?: number;
  /** 缓存写入 tokens（按 cacheWrite 价计费，目前仅 Anthropic 报告） */
  cacheCreationTokens?: number;
  /**
   * 当前上下文窗口实际占用（仅当多迭代导致账单和与末次采样步窗口占用不同时填充，
   * 如 Anthropic compact_20260112 同轮 compaction + message 双迭代）。
   */
  contextUsage?: NormalizedContextTokenUsage;
}

interface NormalizedIterationEntry {
  usageIncomplete?: boolean;
  type?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number | null;
  cacheCreationTokens?: number | null;
}

interface ClaudeUsageIterationShape {
  type?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

interface ClaudeUsageShape {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  iterations?: unknown;
}

function buildIterationsNormalizedUsage(
  iterations: NormalizedIterationEntry[] | undefined,
  fallbackCacheRead: number,
  fallbackCacheCreation: number,
): NormalizedTokenUsage | null {
  if (!iterations || iterations.length === 0) return null;
  const servedByFallback = iterations.some((iter) => iter?.type === 'fallback_message');
  if (servedByFallback) return null;
  const executorIterations = iterations.filter(
    (iter) => iter?.type === 'compaction' || iter?.type === 'message',
  );
  if (executorIterations.length === 0) return null;

  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let cacheCreation = 0;
  let hasIterCacheRead = false;
  let hasIterCacheCreation = false;
  for (const iter of executorIterations) {
    inputTokens += iter.inputTokens;
    outputTokens += iter.outputTokens;
    if (iter.cacheReadTokens != null && iter.cacheReadTokens > 0) {
      hasIterCacheRead = true;
      cacheRead += iter.cacheReadTokens;
    } else if (iter.cacheReadTokens === 0) {
      hasIterCacheRead = true;
    }
    if (iter.cacheCreationTokens != null && iter.cacheCreationTokens > 0) {
      hasIterCacheCreation = true;
      cacheCreation += iter.cacheCreationTokens;
    } else if (iter.cacheCreationTokens === 0) {
      hasIterCacheCreation = true;
    }
  }
  const totalCacheRead = cacheRead > 0 ? cacheRead : (hasIterCacheRead ? 0 : fallbackCacheRead);
  const totalCacheCreation =
    cacheCreation > 0 ? cacheCreation : (hasIterCacheCreation ? 0 : fallbackCacheCreation);

  const hasCompaction = executorIterations.some((iter) => iter.type === 'compaction');
  let contextUsage: NormalizedContextTokenUsage | undefined;
  if (hasCompaction || executorIterations.length > 1) {
    let lastMessageIter: NormalizedIterationEntry | undefined;
    for (let i = executorIterations.length - 1; i >= 0; i -= 1) {
      if (executorIterations[i]?.type === 'message') {
        lastMessageIter = executorIterations[i];
        break;
      }
    }
    if (lastMessageIter) {
      const msgCacheRead =
        lastMessageIter.cacheReadTokens != null
          ? lastMessageIter.cacheReadTokens
          : (hasIterCacheRead ? 0 : fallbackCacheRead);
      const msgCacheCreation =
        lastMessageIter.cacheCreationTokens != null
          ? lastMessageIter.cacheCreationTokens
          : (hasIterCacheCreation ? 0 : fallbackCacheCreation);
      contextUsage = {
        inputTokens: lastMessageIter.inputTokens,
        ...(msgCacheRead > 0 ? { cacheReadTokens: msgCacheRead } : {}),
        ...(msgCacheCreation > 0 ? { cacheCreationTokens: msgCacheCreation } : {}),
      };
    } else {
      contextUsage = { inputTokens: 0 };
    }
  }

  return {
    inputTokens,
    outputTokens,
    ...(executorIterations.some(iter => iter.usageIncomplete) ? { usageIncomplete: true } : {}),
    ...(totalCacheRead > 0 ? { cacheReadTokens: totalCacheRead } : {}),
    ...(totalCacheCreation > 0 ? { cacheCreationTokens: totalCacheCreation } : {}),
    ...(contextUsage ? { contextUsage } : {}),
  };
}

export function normalizeClaudeUsage(usage: ClaudeUsageShape): NormalizedTokenUsage {
  const rawIterations = Array.isArray(usage.iterations)
    ? (usage.iterations as ClaudeUsageIterationShape[]).map((iter) => ({
        type: iter?.type,
        usageIncomplete: iter?.input_tokens == null || iter?.output_tokens == null,
        inputTokens: iter?.input_tokens ?? 0,
        outputTokens: iter?.output_tokens ?? 0,
        cacheReadTokens: iter?.cache_read_input_tokens,
        cacheCreationTokens: iter?.cache_creation_input_tokens,
      }))
    : undefined;

  const fromIterations = buildIterationsNormalizedUsage(
    rawIterations,
    usage.cache_read_input_tokens ?? 0,
    usage.cache_creation_input_tokens ?? 0,
  );
  if (fromIterations) return fromIterations;

  const normalized: NormalizedTokenUsage = {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    ...(usage.input_tokens == null || usage.output_tokens == null ? { usageIncomplete: true } : {}),
  };
  if (usage.cache_read_input_tokens && usage.cache_read_input_tokens > 0) {
    normalized.cacheReadTokens = usage.cache_read_input_tokens;
  }
  if (usage.cache_creation_input_tokens && usage.cache_creation_input_tokens > 0) {
    normalized.cacheCreationTokens = usage.cache_creation_input_tokens;
  }
  return normalized;
}

interface OpenAIUsageShape {
  prompt_tokens?: number;
  completion_tokens?: number;
  /** DeepSeek */
  prompt_cache_hit_tokens?: number;
  /** Moonshot (Kimi) */
  cached_tokens?: number;
  /** OpenAI / Zhipu */
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
}

export function normalizeOpenAIUsage(usage: OpenAIUsageShape): NormalizedTokenUsage {
  const promptTokens = usage.prompt_tokens ?? 0;
  const cachedTokens =
    usage.prompt_cache_hit_tokens
    ?? usage.prompt_tokens_details?.cached_tokens
    ?? usage.cached_tokens
    ?? 0;
  // GPT-5.6 起写缓存单独计价（30 分钟档 1.25x 输入价），且已含在 prompt_tokens 里。
  // ponytail: 12 小时档（2.5x）按 30 分钟价计，Neo 没请求过；要用时读 cache_write_tokens_details 分档。
  const cacheWriteTokens = usage.prompt_tokens_details?.cache_write_tokens ?? 0;
  const normalized: NormalizedTokenUsage = {
    // OpenAI 系 prompt_tokens 含缓存命中和写入部分 → 扣除后才是普通输入
    inputTokens: Math.max(0, promptTokens - cachedTokens - cacheWriteTokens),
    outputTokens: usage.completion_tokens ?? 0,
    ...(usage.prompt_tokens == null || usage.completion_tokens == null ? { usageIncomplete: true } : {}),
  };
  if (cachedTokens > 0) {
    normalized.cacheReadTokens = cachedTokens;
  }
  if (cacheWriteTokens > 0) {
    normalized.cacheCreationTokens = cacheWriteTokens;
  }
  return normalized;
}

/**
 * Responses usage 用 input_tokens/output_tokens；归一化后仍沿用预算层的统一口径。
 * input_tokens 含缓存命中（真机实测一次带搜索的问答 input_tokens=87479，其中
 * input_tokens_details.cached_tokens=64256），必须按 cached 拆出来，否则缓存读会被
 * 按整价记进 inputTokens，成本口径虚高数倍。
 */
export function normalizeResponsesUsage(usage: {
  input_tokens?: number;
  output_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
}): NormalizedTokenUsage {
  return normalizeOpenAIUsage({
    prompt_tokens: usage.input_tokens,
    completion_tokens: usage.output_tokens,
    prompt_tokens_details: usage.input_tokens_details ?? null,
  });
}

interface AiSdkUsageShape {
  /** AI SDK v6：总输入（含缓存读/写） */
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: {
    noCacheTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  };
}

function extractAiSdkAnthropicIterations(
  providerMetadata: unknown,
): NormalizedIterationEntry[] | undefined {
  if (!providerMetadata || typeof providerMetadata !== 'object') return undefined;
  const anthropic = (providerMetadata as Record<string, unknown>).anthropic;
  if (!anthropic || typeof anthropic !== 'object') return undefined;
  const rawIterations = (anthropic as Record<string, unknown>).iterations;
  if (!Array.isArray(rawIterations)) return undefined;
  return rawIterations.map((item) => {
    const rec = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    return {
      usageIncomplete: typeof rec.inputTokens !== 'number' || typeof rec.outputTokens !== 'number',
      type: typeof rec.type === 'string' ? rec.type : undefined,
      inputTokens: typeof rec.inputTokens === 'number' ? rec.inputTokens : 0,
      outputTokens: typeof rec.outputTokens === 'number' ? rec.outputTokens : 0,
      cacheReadTokens:
        typeof rec.cacheReadInputTokens === 'number' ? rec.cacheReadInputTokens : undefined,
      cacheCreationTokens:
        typeof rec.cacheCreationInputTokens === 'number'
          ? rec.cacheCreationInputTokens
          : undefined,
    };
  });
}

export function normalizeAiSdkUsage(
  usage: AiSdkUsageShape,
  providerMetadata?: unknown,
): NormalizedTokenUsage {
  const details = usage.inputTokenDetails;
  const cacheRead = details?.cacheReadTokens ?? 0;
  const cacheWrite = details?.cacheWriteTokens ?? 0;
  const fromIterations = buildIterationsNormalizedUsage(
    extractAiSdkAnthropicIterations(providerMetadata),
    cacheRead,
    cacheWrite,
  );
  if (fromIterations) return fromIterations;

  const totalInput = usage.inputTokens ?? 0;
  const normalized: NormalizedTokenUsage = {
    inputTokens: details?.noCacheTokens ?? Math.max(0, totalInput - cacheRead - cacheWrite),
    outputTokens: usage.outputTokens ?? 0,
    ...((usage.inputTokens == null && details?.noCacheTokens == null) || usage.outputTokens == null ? { usageIncomplete: true } : {}),
  };
  if (cacheRead > 0) normalized.cacheReadTokens = cacheRead;
  if (cacheWrite > 0) normalized.cacheCreationTokens = cacheWrite;
  return normalized;
}

interface GeminiUsageShape {
  promptTokenCount?: number;
  candidatesTokenCount?: number;
  cachedContentTokenCount?: number;
}

export function normalizeGeminiUsage(usage: GeminiUsageShape): NormalizedTokenUsage {
  const promptTokens = usage.promptTokenCount ?? 0;
  const cachedTokens = usage.cachedContentTokenCount ?? 0;
  const normalized: NormalizedTokenUsage = {
    inputTokens: Math.max(0, promptTokens - cachedTokens),
    outputTokens: usage.candidatesTokenCount ?? 0,
    ...(usage.promptTokenCount == null || usage.candidatesTokenCount == null ? { usageIncomplete: true } : {}),
  };
  if (cachedTokens > 0) {
    normalized.cacheReadTokens = cachedTokens;
  }
  return normalized;
}
