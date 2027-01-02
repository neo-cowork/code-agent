import catalogTables from '../model-catalog-tables.json';

/** Provider HTTP request timeout (ms) — socket 级 inactivity，整体请求上限 */
export const PROVIDER_TIMEOUT = 300000;

/** SSE 首字节超时（ms）：HTTP 200 后等第一个 SSE chunk 的窗口 */
export const SSE_FIRST_BYTE_TIMEOUT = 60_000;

/** SSE chunk-gap 静默超时（ms）：收到首字节后，两个真正 SSE data 行之间的最大间隔。
 *  默认 120s 覆盖 thinking 模型 reasoning 阶段的正常静默；可通过 env 覆盖按 provider 调优。
 *  Watchdog 触发会主动 abort 并抛 'stream inactivity timeout'，由 retryStrategy 接住自动重试。
 *
 *  注意：本文件被 renderer 打包，必须用 typeof 守卫 process 否则浏览器侧 ReferenceError 整个崩溃。 */
export const SSE_INACTIVITY_TIMEOUT =
  (typeof process !== 'undefined' && Number(process.env?.SSE_INACTIVITY_TIMEOUT_MS)) || 120_000;

/** 首字节后断流续接预算（ADR-068 D4）：已向用户吐过 delta 的可续接断流，最多续接次数。
 *  独立于首字节前的 STREAM_MAX_RETRIES=4（那边没有 output 沉没成本且用户无感，维持不变）。
 *  env 可覆盖；本文件被 renderer 打包，env 读取沿用上面的 typeof 守卫形状。 */
export const STREAM_RECONNECT_MAX =
  (typeof process !== 'undefined' && Number(process.env?.STREAM_RECONNECT_MAX)) || 2;

/** B2 断流续答去重（ADR-068 as-built 9）：续答开头与已保留文本的公共前缀占已保留文本的比例
 *  不低于此值，且不少于 STREAM_B2_DEDUP_MIN_CHARS，才判定为"复述开头"并在宿主侧裁掉。 */
export const STREAM_B2_DEDUP_MIN_RATIO = 0.6;

/** B2 断流续答去重的最少公共前缀字符数：过短的巧合重合不裁，原样展示。 */
export const STREAM_B2_DEDUP_MIN_CHARS = 10;

/** 无人值守轮（cron/heartbeat/channel 会话、async_agent、goal、loop）的断流续接预算（ADR-068 D4）：
 *  没人盯着手动重试，续跑取高预算；前台轮仍用 STREAM_RECONNECT_MAX。env 可覆盖，形状同上。 */
export const UNATTENDED_STREAM_RECONNECT_MAX =
  (typeof process !== 'undefined' && Number(process.env?.UNATTENDED_STREAM_RECONNECT_MAX)) || 5;

/** 无人值守轮断流熔断阈值（ADR-068 D4）：同 run 连续这么多轮推理都遇到断流，本 run 余下
 *  推理不再续接（预算置 0），断流直接走 error 收尾成 resumable 中断态，防断流-续跑死循环烧钱。 */
export const UNATTENDED_STREAM_BREAK_CIRCUIT = 3;

/** 断流续接退避封顶（ms，ADR-068 D4）：续接是打字中的中断，要快恢复不是越等越稳——
 *  指数退避复用 computeRetryBackoffMs 但封顶压到 4s（首字节前重试封顶 16s 不变）；
 *  429 的 retry-after 优先且不受此封顶。 */
export const STREAM_RECONNECT_BACKOFF_CAP_MS = 4_000;

/** 默认 Provider — LongCat API 开放平台（2026-07-13 起替代小米 MiMo：Token Plan key 失效 401） */
export const DEFAULT_PROVIDER = 'longcat' as const;

/** 默认模型（主力对话）— 必须与 DEFAULT_PROVIDER 匹配，否则 UI ModelSwitcher 显示
 *  会与 webServer 实际生效模型脱钩（曾经的 bug：DEFAULT_PROVIDER='xiaomi' 但
 *  DEFAULT_MODEL='claude-opus-4-7'，UI 显示 "Claude Opus 4.7" 但实际跑 Xiaomi/mimo）。 */
export const DEFAULT_MODEL = 'LongCat-2.5' as const;

/** 模型 maxTokens 分层默认值（对标 Claude Code / Aider 行业标准） */
export const MODEL_MAX_TOKENS = {
  /** 主聊天模型默认值 — 对标 Claude Code Sonnet 16K */
  DEFAULT: 16384,
  /** 截断恢复上限 — 对标 Claude Code Opus 32K */
  EXTENDED: 32768,
  /** 辅助/免费模型（GLM-4.7-Flash 等快速任务） */
  COMPACT: 4096,
  /** 视觉模型（GLM-4V-Plus via OKI 代理，上限 2048） */
  VISION: 2048,
} as const;

/** 上下文压缩摘要输出 token 上限（高于实测自然摘要单次峰值 3387，远低于 16K 默认输出上限） */
export const COMPACTION_SUMMARY = {
  MAX_TOKENS: 4096,
  /** One retry may need room for hidden reasoning. Visible summary admission stays unchanged. */
  RETRY_MAX_TOKENS: MODEL_MAX_TOKENS.DEFAULT,
  /** 摘要必须逐字保留的路径上限（最近被 Read/Edit/Write 类工具碰过的文件，新→旧） */
  MAX_REQUIRED_PATHS: 20,
  /** 结构化失败行（工具 success=false / 非零退出码）的单行字符上限 */
  MAX_ERROR_LINE_CHARS: 120,
} as const;

/**
 * Provider-scoped retired model migration entries.
 * Only models with confirmed deprecation/retirement proof belong here; uncertain
 * legacy IDs remain in the catalog and are never rewritten.
 */
const RETIRED_MODEL_MIGRATIONS: Readonly<Record<string, { provider: string; target: string }>> = {
  // Anthropic
  'claude-opus-4-6': { provider: 'claude', target: 'claude-opus-4-7' },
  'claude-opus-4-5-20251101': { provider: 'claude', target: 'claude-opus-4-7' },
  'claude-opus-4-1-20250805': { provider: 'claude', target: 'claude-opus-4-7' },
  'claude-opus-4-20250514': { provider: 'claude', target: 'claude-opus-4-7' },
  'claude-sonnet-4-5-20250929': { provider: 'claude', target: 'claude-sonnet-4-6' },
  'claude-sonnet-4-20250514': { provider: 'claude', target: 'claude-sonnet-4-6' },
  'claude-3-5-sonnet-20241022': { provider: 'claude', target: 'claude-sonnet-4-6' },
  'claude-3-5-haiku-20241022': { provider: 'claude', target: 'claude-haiku-4-5-20251001' },
  // OpenAI — deprecated/retired models migrate to active same-tier successors
  'gpt-4o': { provider: 'openai', target: 'gpt-5.4-mini' },
  'gpt-4o-mini': { provider: 'openai', target: 'gpt-5.4-mini' },
  'gpt-4.1': { provider: 'openai', target: 'gpt-5.5' },
  'gpt-4.1-mini': { provider: 'openai', target: 'gpt-5.4-mini' },
  'o3': { provider: 'openai', target: 'gpt-5.5' },
  'o4-mini': { provider: 'openai', target: 'gpt-5.4-mini' },
  // Gemini — retired/deprecated 2.5 & 3-pro preview → active same-tier successors
  'gemini-3-pro-preview': { provider: 'gemini', target: 'gemini-4-hydrogen' },
  'gemini-2.5-pro': { provider: 'gemini', target: 'gemini-4-hydrogen' },
  'gemini-2.5-flash': { provider: 'gemini', target: 'gemini-3.8-flash' },
  // DeepSeek — V4.1 Flash（deepseek-flash）替代旧 Flash / Coder
  'deepseek-coder': { provider: 'deepseek', target: 'deepseek-flash' },
  'deepseek-v4-flash': { provider: 'deepseek', target: 'deepseek-flash' },
  'deepseek-v4-flash-vision-exp': { provider: 'deepseek', target: 'deepseek-flash' },
  // Moonshot Kimi — retired K2.5 → K3.1 Pro (K2.6 still listed in official chat docs; kept selectable)
  'kimi-k2.5': { provider: 'moonshot', target: 'kimi-k3.1-pro' },
  // MiniMax — deprecated M2.x → active M4 / M3
  'MiniMax-M2.7': { provider: 'minimax', target: 'MiniMax-M4' },
  'MiniMax-M2.5': { provider: 'minimax', target: 'MiniMax-M3' },
  // Xiaomi MiMo — retired v2 / v2.5 / omni (verified via live /models) → active v2.6
  'mimo-v2.5-pro': { provider: 'xiaomi', target: 'mimo-v2.6-pro' },
  'mimo-v2.5': { provider: 'xiaomi', target: 'mimo-v2.6-flash' },
  'mimo-v2-pro': { provider: 'xiaomi', target: 'mimo-v2.6-pro' },
  'mimo-v2-omni': { provider: 'xiaomi', target: 'mimo-v2.6-flash' },
  // OpenRouter — retired/non-canonical prefixed IDs (verified via live /v1/models) → active canonical IDs
  'anthropic/claude-opus-4-7': { provider: 'openrouter', target: 'anthropic/claude-opus-4.7' },
  'anthropic/claude-sonnet-4-6': { provider: 'openrouter', target: 'anthropic/claude-sonnet-4.6' },
  'deepseek/deepseek-flash': { provider: 'openrouter', target: 'deepseek/deepseek-v4.1-flash' },
  'deepseek/deepseek-v4-flash': { provider: 'openrouter', target: 'deepseek/deepseek-v4.1-flash' },
  // Perplexity — sonar-reasoning removed from API → sonar-reasoning-pro
  'sonar-reasoning': { provider: 'perplexity', target: 'sonar-reasoning-pro' },
  // 火山豆包 — 已退役 1.5 & 1.6-vision-250815 → Seed 2.1 Pro
  'doubao-1.5-pro-256k': { provider: 'volcengine', target: 'doubao-seed-2-1-pro-260915' },
  'doubao-1.5-thinking-pro': { provider: 'volcengine', target: 'doubao-seed-2-1-pro-260915' },
  'doubao-seed-1-6-vision-250815': { provider: 'volcengine', target: 'doubao-seed-2-1-pro-260915' },
  // xAI Grok — officially retired 4.1 fast (2026-05-15) → 4.20
  'grok-4-1-fast-reasoning': { provider: 'grok', target: 'grok-4.20-0309-reasoning' },
  'grok-4-1-fast-non-reasoning': { provider: 'grok', target: 'grok-4.20-0309-non-reasoning' },
  // LongCat — 2026-09-12 上游下线 Preview（/models 只剩 LongCat-2.0），存量配置迁到 GA 名
  'LongCat-2.0-Preview': { provider: 'longcat', target: 'LongCat-2.0' },
};

/**
 * 过时模型 → 当前生产级替换的映射。
 * 用于 settings 持久化里存的旧 model ID 平滑迁移（不报错、静默升级），
 * 以及 CONTEXT_WINDOWS / MODEL_MAX_OUTPUT_TOKENS 查表时 fallback。
 */
export const MODEL_MIGRATIONS: Record<string, string> = Object.fromEntries(
  Object.entries(RETIRED_MODEL_MIGRATIONS).map(([modelId, entry]) => [modelId, entry.target]),
);

/**
 * Resolve a retired model migration ONLY when `(canonicalProvider, modelId)` matches
 * the owning provider of that retired model. Prevents rewriting same-name models on
 * a different built-in provider (e.g. a bare ID hosted on another provider or relay).
 */
export function resolveRetiredModelMigration(
  canonicalProvider: string | undefined,
  modelId: string | undefined,
): string | undefined {
  if (!canonicalProvider || !modelId) return undefined;
  if (!Object.hasOwn(RETIRED_MODEL_MIGRATIONS, modelId)) return undefined;
  const entry = RETIRED_MODEL_MIGRATIONS[modelId];
  return entry.provider === canonicalProvider ? entry.target : undefined;
}

/**
 * 把模型 ID 规范化到 CONTEXT_WINDOWS / MODEL_MAX_OUTPUT_TOKENS 查表用的 key。
 * 1. 剥掉 provider 前缀（openrouter 的 `anthropic/claude-opus-4-7`）
 * 2. 把 dot-style version 转成 dash-style（Anthropic API 规范）
 * 3. 应用 MODEL_MIGRATIONS 表做旧→新替换（迭代一次，防止循环）
 */
export function normalizeModelId(modelId: string): string {
  if (!modelId) return modelId;
  let id = modelId.includes('/') ? modelId.split('/').slice(-1)[0] : modelId;
  // Anthropic 的 API ID 用 dash（claude-opus-4-7），少数入口会写 dot（claude-opus-4.7）
  if (/^claude-(opus|sonnet|haiku)-\d+\.\d+/.test(id)) {
    id = id.replace(/^(claude-(?:opus|sonnet|haiku))-(\d+)\.(\d+)/, '$1-$2-$3');
  }
  return MODEL_MIGRATIONS[id] ?? id;
}

/**
 * 每个模型的推荐 maxOutputTokens — 基于官方文档。
 * 参考来源:
 * - Anthropic: https://platform.claude.com/docs/en/docs/about-claude/models/overview
 * - OpenAI:    https://developers.openai.com/api/docs/models
 * - DeepSeek:  https://api-docs.deepseek.com/quick_start/pricing
 * - 智谱 GLM:  https://docs.bigmodel.cn/cn/guide/start/model-overview
 * - Moonshot:  https://platform.kimi.com/docs/api/models-overview
 */
export const MODEL_MAX_OUTPUT_TOKENS: Record<string, number> = {
  ...catalogTables.maxOutputTokens,
  // Runtime-only / legacy models kept for historical lookup & compact slot
  'deepseek-v4-flash': 64_000,
  'deepseek-chat': 8_192,
  'deepseek-coder': 8_192,
  'deepseek-reasoner': 64_000,
  'gpt-4o': 16_384,
  'gpt-4o-mini': 16_384,
  'claude-sonnet-4-20250514': 64_000,
  'claude-3-5-sonnet-20241022': 8_192,
  'claude-3-5-haiku-20241022': 8_192,
  'glm-5.3': 131_072,
  'kimi-k2.5': 32_768,
  'moonshot-v1-8k': 8_192,
  'moonshot-v1-32k': 32_768,
  'moonshot-v1-128k': 128_000,
  'neohorse-1.5-flash-preview': 131_072,
  'neohorse-1.6-flash': 131_072,
  'mimo-v2.5-pro': 131_072,
};

/**
 * 根据模型名查找推荐的 maxOutputTokens（先做规范化）。
 *
 * `provider` 让调用方能把同名 model 的来源带进来；共享层不读取 settings，
 * host 层将该 provider/model 对应的已发现上限作为 `configuredMaxTokens` 注入。
 */
export function getModelMaxOutputTokens(
  model: string,
  _provider?: string,
  configuredMaxTokens?: number,
): number {
  if (configuredMaxTokens != null) return configuredMaxTokens;
  if (model && Object.prototype.hasOwnProperty.call(MODEL_MAX_OUTPUT_TOKENS, model)) {
    return MODEL_MAX_OUTPUT_TOKENS[model];
  }
  const id = normalizeModelId(model);
  return MODEL_MAX_OUTPUT_TOKENS[id] || MODEL_MAX_TOKENS.DEFAULT;
}

/**
 * 模型上下文窗口大小（tokens） — 覆盖 model-catalog.json 所有在售模型。
 * 参考来源同 MODEL_MAX_OUTPUT_TOKENS。
 */
export const CONTEXT_WINDOWS: Record<string, number> = {
  ...catalogTables.contextWindows,
  // Runtime-only / legacy models kept aligned 1:1 with MODEL_PRICING_PER_1M
  'deepseek-v4-flash': 1_048_576,
  'deepseek-chat': 128_000,
  'deepseek-coder': 128_000,
  'deepseek-reasoner': 128_000,
  'gpt-4o': 128_000,
  'gpt-4o-mini': 128_000,
  'claude-sonnet-4-20250514': 200_000,
  'claude-3-5-sonnet-20241022': 200_000,
  'claude-3-5-haiku-20241022': 200_000,
  'glm-5.3': 1_000_000,
  'kimi-k2.5': 262_144,
  'moonshot-v1-8k': 8_192,
  'moonshot-v1-32k': 32_768,
  'moonshot-v1-128k': 128_000,
  'neohorse-1.5-flash-preview': 1_048_576,
  'neohorse-1.6-flash': 1_048_576,
  'mimo-v2.5-pro': 1_048_576,
};

/** 默认上下文窗口（未知模型 fallback） */
export const DEFAULT_CONTEXT_WINDOW = 128_000;

export interface ResolvedContextWindow {
  tokens: number;
  /** 表内命中或调用方显式传入。false = 静默 128k 兜底，不得拿去渲染「已用占比」。 */
  known: boolean;
}

/**
 * 查模型的上下文窗口（先规范化，再查表，查不到回落到 DEFAULT_CONTEXT_WINDOW）。
 * 所有需要根据 model ID 取 context size 的地方都应通过本函数，不要直接读 CONTEXT_WINDOWS。
 * 呈现层要区分「真窗口」和「兜底」时用 resolveContextWindow，不要拿 128k 这个数字猜。
 */
export function resolveContextWindow(
  model: string,
  _provider?: string,
  configuredContextWindow?: number,
): ResolvedContextWindow {
  if (configuredContextWindow != null) {
    return { tokens: configuredContextWindow, known: true };
  }
  if (model && Object.prototype.hasOwnProperty.call(CONTEXT_WINDOWS, model)) {
    return { tokens: CONTEXT_WINDOWS[model], known: true };
  }
  const id = normalizeModelId(model);
  if (Object.prototype.hasOwnProperty.call(CONTEXT_WINDOWS, id)) {
    return { tokens: CONTEXT_WINDOWS[id], known: true };
  }
  return { tokens: DEFAULT_CONTEXT_WINDOW, known: false };
}

export function getContextWindow(
  model: string,
  _provider?: string,
  configuredContextWindow?: number,
): number {
  return resolveContextWindow(model, _provider, configuredContextWindow).tokens;
}
