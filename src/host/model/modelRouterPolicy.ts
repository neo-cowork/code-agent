import { isUserRequest } from './userRequest';
import { stripAppshotBlocks } from '../../shared/contract/appshot';
import { extractUserRequest } from '../../shared/utils/turnScaffold';
import { PROVIDER_FALLBACK_CHAIN } from '../../shared/constants';
import type { ModelProvider } from '../../shared/contract';
import type { ModelProviderSettings } from '../../shared/contract/settings';
import { isDynamicCustomProviderId } from '../../shared/modelRuntime';
import { needsArtifactTaskBrief } from '../prompts/artifactGeneration';
import { getConfigService } from '../services/core/configService';
import type { InferenceOptions, ModelMessage, StreamCallback } from './types';

export type ProviderFallbackCategory =
  | 'timeout'
  | 'rate_limit'
  | 'quota'
  | 'auth'
  | 'provider_unavailable'
  | 'network'
  | 'artifact_response'
  | 'model'
  | 'unknown';

export interface ProviderFallbackTarget {
  provider: string;
  model: string;
}

// ============================================================================
// 云端可调降级链（控制面 override）
// ============================================================================
// CloudConfig 加载后可注入 fallbackChain override，让运营改 Vercel env 即可换
// 模型/调降级链，无需发版。兜底铁律：override 缺失 / 字段畸形 / 该 provider 无
// 合法链时，一律降级到硬编码 PROVIDER_FALLBACK_CHAIN —— 坏配置绝不能让请求全挂。
export interface ModelRoutingOverride {
  fallbackChain?: Record<string, ProviderFallbackTarget[]>;
}

let modelRoutingOverrideChains: Record<string, ProviderFallbackTarget[]> = {};

function normalizeOverrideChain(value: unknown): ProviderFallbackTarget[] | null {
  if (!Array.isArray(value)) return null;
  const cleaned = value
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const obj = entry as Record<string, unknown>;
      if (typeof obj.provider !== 'string' || obj.provider.length === 0) return null;
      if (typeof obj.model !== 'string' || obj.model.length === 0) return null;
      return { provider: obj.provider, model: obj.model } satisfies ProviderFallbackTarget;
    })
    .filter((entry): entry is ProviderFallbackTarget => entry !== null);
  return cleaned.length > 0 ? cleaned : null;
}

export function setModelRoutingOverride(override: ModelRoutingOverride | null | undefined): void {
  const next: Record<string, ProviderFallbackTarget[]> = {};
  if (override && typeof override === 'object'
    && override.fallbackChain && typeof override.fallbackChain === 'object') {
    for (const [provider, chain] of Object.entries(override.fallbackChain)) {
      const normalized = normalizeOverrideChain(chain);
      if (normalized) next[provider] = normalized;
    }
  }
  modelRoutingOverrideChains = next;
}

export function resetModelRoutingOverride(): void {
  modelRoutingOverrideChains = {};
}

// 单一真相源：override 优先、缺失/畸形降级硬编码。路由各处统一走这里。
export function resolveBaseFallbackChain(provider: string): ProviderFallbackTarget[] {
  const override = modelRoutingOverrideChains[provider];
  if (override && override.length > 0) return override;
  return PROVIDER_FALLBACK_CHAIN[provider] ?? [];
}

/**
 * 动态 custom provider 没有内置端点，必须先在 models.providers 登记 baseUrl。
 * 内置 provider 仍只靠 key 检查；未登记的 custom-* 在降级链里直接跳过。
 */
export function isFallbackTargetConfigured(
  provider: string,
  providers?: Record<string, Partial<ModelProviderSettings> | undefined>,
): boolean {
  if (!isDynamicCustomProviderId(provider)) return true;
  try {
    const baseUrl = (providers ?? getConfigService().getSettings().models?.providers)?.[provider]?.baseUrl;
    return typeof baseUrl === 'string' && baseUrl.trim().length > 0;
  } catch {
    return false;
  }
}

export function getFallbackProviderConnection(provider: string): {
  baseUrl?: string;
  protocol?: 'openai' | 'claude' | 'responses';
} | undefined {
  try {
    const settings = getConfigService().getSettings().models?.providers?.[provider];
    if (!settings) return undefined;
    return { baseUrl: settings.baseUrl, protocol: settings.protocol };
  } catch {
    return undefined;
  }
}

export const PERSISTENT_PROVIDER_ERROR_PATTERN =
  /401|403|unauthorized|forbidden|incorrect api key|invalid[_ ]api[_ ]key|model_not_allowed|subscription plan does not include access|insufficient balance|余额不足/i;

export const ARTIFACT_UNUSABLE_RESPONSE_PATTERN = /empty artifact response/i;

const ARTIFACT_FALLBACK_PRIORITY = new Map([
  ['zhipu', 0],
  ['deepseek', 1],
  ['openai', 2],
  ['moonshot', 3],
]);

export function classifyProviderFallbackReason(
  message: string,
  code?: string,
): ProviderFallbackCategory {
  const normalized = `${message} ${code || ''}`.toLowerCase();
  if (/timeout|timed out|etimedout|first-byte timeout|inactivity timeout/.test(normalized)) return 'timeout';
  if (/429|rate.?limit|too many requests|requests per minute/.test(normalized)) return 'rate_limit';
  if (/402|insufficient[_ ]quota|insufficient balance|payment required|quota exceeded|billing|credit|余额不足/.test(normalized)) return 'quota';
  if (/401|403|unauthorized|forbidden|invalid[_ ]api[_ ]key|invalid token|authentication/.test(normalized)) return 'auth';
  if (/no available accounts|503|502|504|service unavailable|bad gateway|gateway timeout|overloaded|capacity/.test(normalized)) return 'provider_unavailable';
  if (/econnreset|econnrefused|enotfound|eai_again|socket hang up|socket disconnected|secure tls connection|network request failed|network error|fetch failed/.test(normalized)) return 'network';
  if (ARTIFACT_UNUSABLE_RESPONSE_PATTERN.test(message)) return 'artifact_response';
  if (/reasoning loop detected|repetitive reasoning|model degeneration/.test(normalized)) return 'model';
  if (/model_not_allowed|model.*(?:deprecated|decommissioned|retired|not found|does not exist)/.test(normalized)) return 'model';
  return 'unknown';
}

export function formatFallbackReason(message: string): string {
  return message.split('\n')[0]?.slice(0, 240) || 'unknown';
}

export function getFallbackChainForRequest(
  messages: ModelMessage[],
  provider: ModelProvider,
): ProviderFallbackTarget[] {
  const chain = resolveBaseFallbackChain(provider);
  if (!chain || chain.length === 0) return [];
  if (!isArtifactLikeRequest(messages)) return chain;

  return [...chain].sort((a, b) => {
    const aRank = ARTIFACT_FALLBACK_PRIORITY.get(a.provider) ?? 99;
    const bRank = ARTIFACT_FALLBACK_PRIORITY.get(b.provider) ?? 99;
    return aRank - bRank;
  });
}

export function shouldRetryArtifactNonStreaming(
  messages: ModelMessage[],
  err: unknown,
  onStream?: StreamCallback,
  signal?: AbortSignal,
  options?: InferenceOptions,
): boolean {
  if (!onStream) return false;
  if (signal?.aborted) return false;
  if (options?.forceNonStreaming === true) return false;
  if (!isArtifactLikeRequest(messages)) return false;
  if (hasArtifactRepairToolBlockedMarker(messages)) return false;

  const errMsg = err instanceof Error ? err.message : String(err);
  return /stream inactivity timeout|first-byte timeout|流式响应无内容|stream ended before \[DONE\]|refusing to execute incomplete tool arguments|invalid streamed tool arguments/i.test(errMsg);
}

export function shouldKeepArtifactRequestOnSelectedProvider(
  messages: ModelMessage[],
  fallbackCategory: ProviderFallbackCategory,
): boolean {
  if (!isArtifactLikeRequest(messages)) return false;
  return fallbackCategory !== 'quota'
    && fallbackCategory !== 'auth'
    && fallbackCategory !== 'model'
    && fallbackCategory !== 'artifact_response';
}

export function shouldRetrySelectedArtifactProvider(
  fallbackCategory: ProviderFallbackCategory,
  options?: InferenceOptions,
): boolean {
  return fallbackCategory === 'provider_unavailable'
    || fallbackCategory === 'network'
    || fallbackCategory === 'rate_limit'
    || (fallbackCategory === 'timeout' && options?.artifactRepairActive === true);
}

export function shouldAllowArtifactFallbackAfterSelectedRetry(
  fallbackCategory: ProviderFallbackCategory,
  options?: InferenceOptions,
): boolean {
  return options?.artifactRepairActive === true
    && shouldRetrySelectedArtifactProvider(fallbackCategory, options);
}

export function isArtifactLikeRequest(messages: ModelMessage[]): boolean {
  if (hasArtifactRepairContextMarker(messages)) return true;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!isUserRequest(message)) continue;

    const text = extractMessageText(message);
    if (needsArtifactTaskBrief(text)) return true;
  }
  return false;
}

export function hasArtifactRepairContextMarker(messages: ModelMessage[]): boolean {
  return messages.some((message) => {
    const text = extractMessageText(message);
    return text.includes('<artifact-validation-failed')
      || text.includes('<artifact-repair-')
      || text.includes('<tool-admission-repair>')
      || text.includes('Artifact validation failed for ');
  });
}

export function shouldPreferNonStreamingArtifactFileTurn(
  messages: ModelMessage[],
  onStream?: StreamCallback,
  options?: InferenceOptions,
): boolean {
  if (!onStream) return false;
  if (options?.forceNonStreaming === true) return false;
  if (!isArtifactLikeRequest(messages)) return false;
  return hasExplicitFileArtifactIntent(messages);
}

export function hasArtifactRepairToolBlockedMarker(messages: ModelMessage[]): boolean {
  return messages.some((message) => {
    if (message.role !== 'system' && message.role !== 'tool') return false;
    const text = extractMessageText(message);
    return text.includes('<artifact-repair-recovery>')
      || text.includes('<artifact-repair-admission-blocked>')
      || text.includes('<artifact-repair-tool-blocked>');
  });
}

export function hasArtifactValidationFailureMarker(messages: ModelMessage[]): boolean {
  return messages.some((message) => {
    if (message.role !== 'system' && message.role !== 'tool') return false;
    const text = extractMessageText(message);
    return text.includes('<artifact-validation-failed');
  });
}

export function hasExplicitFileArtifactIntent(messages: ModelMessage[]): boolean {
  const explicitFileIntentPattern = /保存到|写到|写入|输出到|生成到|单文件|single[-\s]?file|\.html\b|\.tsx?\b|\.jsx?\b|\.css\b|\.md\b|\/[\w.-]+|\\[\w .-]+|file path|save (it )?to|write (it )?to/i;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (!isUserRequest(message) && message.role !== 'system') continue;
    const text = extractMessageText(message);
    if (!text) continue;
    if (text.includes('<artifact-file-write-required>')) return true;
    if (message.role === 'user' && explicitFileIntentPattern.test(text)) return true;
  }

  return false;
}

// A target in a screen description or another sentence cannot supply the
// missing object of a repair instruction.
const repairTarget = /[\p{L}\p{N}_-]\.(?:html|tsx?|jsx?|css|md|json|csv|xlsx?|pptx?|docx?)\b/iu;
const englishRepair = /^(?:(?:and|then) )?(?:(?:can|could|would|will) you |i (?:want|need) you to )?(?:please )?(?:help me )?(?:directly )?(?:fix|repair|patch|correct|restore)\b/i;
const chineseRepair = /^(?:请|麻烦|能不能|可以)?你?(?:帮我|给我)?(?:(?:根据|按|参照|参考)(?:这张)?截图)?\s*(?:直接|立即|现在)?(?:修复|修正|修好|改好|(?:把|将).+?(?:修复|修正|修好|改好))/;
const noEdit = /\b(?:do not|don['’]t|never|without) (?:actually )?(?:edit|modif|writ|chang|fix|repair|patch)\w*\b(?! (?:(?:any )?other\b|anything else\b))/i;
const explainOnly = /\b(?:just|only) (?:explain|diagnose|describe)|(?:不要|别|禁止|无需|不许)(?:直接)?(?!修改其他|改动?其他)(?:改|修|编|写)|只(?:需|要)?(?:解释|分析|诊断|说明)/i;
const diagnostic = /\b(?:how|why|whether|should i)\b|怎么|如何|为什么|是否|吗\??$|什么|^(?:修复|修正|修好|改好)了|^(?:修复|修正)(?:意见|日志|记录|方案|报告|说明|清单|历史|状态|进展|结果)(?!\.)|(?:失败|不通过)(?:了)?$|报错了$|^(?:(?:fix|repair|patch|correct|restore)\s*[:：]|(?:fix|repair)\s+(?:button|message|failed)\b|patch\s+notes?\b|restore\s+points?\b)/i;

function requestsFileRepair(text: string): boolean {
  const request = extractUserRequest(stripAppshotBlocks(text))
    .replace(/^\/\s+/, '')
    // A line break after an attribution can introduce screen text, not a new command.
    .replace(/(?:(?:\b(?:says?|reads?|shows?|displays?)|写着|显示|提示|报错)[：:]?|(?:\b(?:screen(?:shot)?|error|message)|截图|屏幕文字)[：:])[ \t]*\r?\n[^\n]*/gi, ' ')
    // Treat a quoted filename as one object, including spaces. Never split
    // the contents of a quotation into independent instructions.
    .replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`|(?<!\w)'[^'\n]*'/g, quote => {
      const body = quote.slice(1, -1).trim();
      if (englishRepair.test(body) || chineseRepair.test(body) || body.includes('\n')) return ' ';
      const target = repairTarget.exec(body);
      return target && body.endsWith(target[0]) ? target[0] : ' ';
    });
  if (noEdit.test(request) || explainOnly.test(request)) return false;

  return request.split(/[。！？；，,;!?\n]|\.\s+/).some(part => {
    const clause = part.trim();
    return (englishRepair.test(clause) || chineseRepair.test(clause))
      && repairTarget.test(clause)
      && !diagnostic.test(clause);
  });
}

export function hasExplicitArtifactRepairIntent(messages: ModelMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (isUserRequest(message) && !message.transient) {
      // buildMultimodalContent puts the prompt before attachment descriptions.
      const prompt = typeof message.content === 'string' ? message.content
        : message.content.find(part => part.type === 'text')?.text;
      return requestsFileRepair(prompt ?? '');
    }
  }
  return false;
}

export function hasArtifactFileWriteRequiredMarker(messages: ModelMessage[]): boolean {
  return messages.some((message) =>
    message.role === 'system' &&
    extractMessageText(message).includes('<artifact-file-write-required>')
  );
}

export function shouldPreferNonStreamingArtifactTurn(
  messages: ModelMessage[],
  onStream?: StreamCallback,
  options?: InferenceOptions,
): boolean {
  if (!onStream) return false;
  if (options?.forceNonStreaming === true) return false;
  if (!isArtifactLikeRequest(messages)) return false;
  if (!hasToolResultContext(messages)) return false;
  return hasIncompleteArtifactToolStream(messages);
}

export function hasToolResultContext(messages: ModelMessage[]): boolean {
  return messages.some((message) => message.role === 'tool');
}

export function hasIncompleteArtifactToolStream(messages: ModelMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role !== 'tool') continue;

    const content = extractMessageText(message).toLowerCase();
    return (
      content.includes('stream ended before [done]') ||
      content.includes('invalid streamed tool arguments') ||
      content.includes('refusing to execute incomplete tool arguments') ||
      content.includes('工具参数不完整') ||
      content.includes('代码完整性警告')
    );
  }
  return false;
}

export function extractMessageText(message: ModelMessage): string {
  if (typeof message.content === 'string') return message.content;
  if (!Array.isArray(message.content)) return '';
  return message.content
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n');
}
