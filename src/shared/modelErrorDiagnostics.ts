import { providerStatusLine } from './utils/providerError';
import { modelErrors } from './i18n/modelErrors';
export type ModelErrorDiagnosticCode =
  | 'unsupported_temperature'
  | 'fallback_not_configured'
  | 'upstream_unavailable'
  | 'auth_failed'
  | 'quota_exhausted'
  | 'first_output_timeout'
  | 'incomplete_response';

export interface ModelErrorDiagnostic {
  code: ModelErrorDiagnosticCode;
  message: string;
  suggestion: string;
  retryable: boolean;
  hasFallbackConfigurationIssue?: boolean;
}

type ModelErrorLocale = 'zh' | 'en';
type ModelErrorSurface = 'desktop' | 'cli';
type ActionDiagnosticCode = 'auth_failed' | 'quota_exhausted';

const CLI_COMMAND_PREFIX = '/';
const CLI_LOGIN_COMMAND = `${CLI_COMMAND_PREFIX}login`;
const CLI_MODEL_COMMAND = `${CLI_COMMAND_PREFIX}model`;

const DESKTOP_ACTION_SUGGESTIONS = {
  auth_failed: {
    zh: '请在设置 → 通用模型中重新填写 API Key，或用输入框右下角的模型按钮切换到其他可用模型。',
    en: 'Go to Settings → General model to re-enter the API Key, or use the model button at the bottom right of the input to switch models.',
  },
  quota_exhausted: {
    zh: '请充值或更换账户；也可以用输入框右下角的模型按钮切换到其他可用模型。',
    en: 'Top up or change the account, or use the model button at the bottom right of the input to switch models.',
  },
} as const;

const CLI_ACTION_SUGGESTIONS = {
  auth_failed: {
    zh: `用 ${CLI_LOGIN_COMMAND} 重新配置 API Key，或用 ${CLI_MODEL_COMMAND} 切换到其他可用模型。`,
    en: `Use ${CLI_LOGIN_COMMAND} to reconfigure the API Key, or use ${CLI_MODEL_COMMAND} to switch to another available model.`,
  },
  quota_exhausted: {
    zh: `请充值或更换账户；也可以用 ${CLI_MODEL_COMMAND} 切换到其他可用模型。`,
    en: `Top up or change the account, or use ${CLI_MODEL_COMMAND} to switch to another available model.`,
  },
} as const;

function getActionSuggestion(code: ActionDiagnosticCode, locale: ModelErrorLocale, surface: ModelErrorSurface): string {
  const suggestions = surface === 'cli' ? CLI_ACTION_SUGGESTIONS : DESKTOP_ACTION_SUGGESTIONS;
  return suggestions[code][locale];
}

/** 模型服务回了 HTTP 200 但内容不完整（截断/空/网页），已自动重试一次仍失败。 */
export function incompleteResponseDiagnostic(locale: ModelErrorLocale = 'zh'): ModelErrorDiagnostic {
  return {
    code: 'incomplete_response',
    message: modelErrors[locale].incomplete,
    suggestion: modelErrors[locale].retry,
    retryable: true,
  };
}

function normalizeMessage(message: string): string {
  return message.trim().replace(/\s+/g, ' ');
}

/** 从错误对象提取 HTTP status（AI SDK APICallError 用 statusCode，其余用 status） */
export function getModelErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const record = error as Record<string, unknown>;
  const status = record['statusCode'] ?? record['status'];
  return typeof status === 'number' ? status : undefined;
}

/** Keep the transport message intact for fallback and denial receipts. */
export class RepeatedFirstOutputTimeout extends Error {
  constructor(cause: unknown) {
    super('first-byte timeout', { cause });
  }
}

export function classifyModelErrorMessage(
  message: string,
  statusCode?: number,
  locale: ModelErrorLocale = 'zh',
  surface: ModelErrorSurface = 'desktop',
  repeatedSilence = false,
): ModelErrorDiagnostic | null {
  const normalized = normalizeMessage(message);
  const lower = normalized.toLowerCase();

  // 已包装的终态文案（含历史落库的中文句与英文句）要认回来，但按调用方 locale 重新出文案。
  if (
    normalized.includes(incompleteResponseDiagnostic('zh').message)
    || normalized.includes(incompleteResponseDiagnostic('en').message)
  ) {
    return incompleteResponseDiagnostic(locale);
  }

  if (statusCode === 502 || statusCode === 503 || statusCode === 504) {
    return {
      code: 'upstream_unavailable',
      message: modelErrors[locale].unavailable,
      suggestion: modelErrors[locale].retryGateway,
      retryable: true,
    };
  }

  // 鉴权失败：401/403 或 key/认证类文案（含中文）。不可重试，必须换 key 或换模型。
  const authFailed =
    statusCode === 401
    || statusCode === 403
    || lower.includes('invalid_api_key')
    || lower.includes('invalid api key')
    || lower.includes('authentication_error')
    || lower.includes('failed to authenticate')
    || lower.includes('unauthorized')
    || /鉴权失败|api key 无效/.test(lower);
  if (authFailed) {
    return {
      code: 'auth_failed',
      message: modelErrors[locale].auth,
      suggestion: getActionSuggestion('auth_failed', locale, surface),
      retryable: false,
    };
  }

  // 欠费/配额耗尽：402、或余额/配额文案（429 只认配额文案形态，裸 429 限流不收）。
  // 不可重试——这类错误白等退避也不会好（2026-08-30 实测 longcat 欠费卡死 ~25s）。
  const quotaExhausted =
    statusCode === 402
    || lower.includes('insufficient_quota')
    || lower.includes('quota_exceeded')
    || lower.includes('quota exceeded')
    || lower.includes('exceeded your current quota')
    || lower.includes('insufficient balance')
    || lower.includes('insufficient_balance')
    || lower.includes('payment required')
    || /欠费|余额不足|配额已用尽/.test(lower);
  if (quotaExhausted) {
    return {
      code: 'quota_exhausted',
      message: modelErrors[locale].quota,
      suggestion: getActionSuggestion('quota_exhausted', locale, surface),
      retryable: false,
    };
  }

  const copy = modelErrors[locale];
  const repeated = repeatedSilence || normalized.startsWith(modelErrors.zh.silentTwice)
    || normalized.startsWith(modelErrors.en.silentTwice);
  // Other timeout messages also feed network classification and denial receipts.
  if (repeated) {
    return {
      code: 'first_output_timeout',
      message: copy.silentTwice,
      suggestion: surface === 'cli' ? copy.resumeCli(CLI_MODEL_COMMAND) : copy.resume,
      retryable: true,
    };
  }

  const unsupportedTemperature =
    lower.includes("unsupported value: 'temperature'")
    || lower.includes('unsupported value: "temperature"')
    || (/temperature/.test(lower) && /only the default\s*\(?1\)?\s+value is supported/.test(lower));
  const fallbackNotConfigured =
    lower.includes('no fallback model group found')
    || lower.includes('model group fallbacks=none')
    || lower.includes('fallbacks=none');

  if (unsupportedTemperature) {
    return {
      code: 'unsupported_temperature',
      message: fallbackNotConfigured
        ? modelErrors[locale].temperatureWithoutFallback
        : modelErrors[locale].temperature,
      suggestion: fallbackNotConfigured
        ? modelErrors[locale].temperatureSuggestionWithoutFallback
        : modelErrors[locale].temperatureSuggestion,
      retryable: true,
      ...(fallbackNotConfigured ? { hasFallbackConfigurationIssue: true } : {}),
    };
  }

  // 网关/上游暂时不可用：只管 502/503/504 这一族。既匹配数字，也匹配 AI SDK 只给文案的形态
  // （实测 APICallError.message 就是 'Bad Gateway'，不含数字）。
  // ⚠️ 429 / too many requests **故意不收**：那一族有独立的配额语义（quota_exhausted），
  // 收进来会把「配额耗尽」误判成「网关抖动」，让用户以为重试就能好（2026-07-23 实测撞红）。
  const upstreamUnavailable =
    lower.includes('bad gateway')
    || lower.includes('service unavailable')
    || lower.includes('gateway timeout')
    || [502, 503, 504].includes(providerStatusLine(lower) ?? 0);

  if (upstreamUnavailable) {
    return {
      code: 'upstream_unavailable',
      message: modelErrors[locale].unavailable,
      suggestion: modelErrors[locale].retryGateway,
      retryable: true,
    };
  }

  if (fallbackNotConfigured) {
    return {
      code: 'fallback_not_configured',
      message: modelErrors[locale].noFallback,
      suggestion: modelErrors[locale].configureFallback,
      retryable: false,
      hasFallbackConfigurationIssue: true,
    };
  }

  return null;
}

export function summarizeModelErrorForUser(
  message: string,
  statusCode?: number,
  locale: ModelErrorLocale = 'zh',
  surface: ModelErrorSurface = 'desktop',
  repeatedSilence = false,
): string {
  const diagnostic = classifyModelErrorMessage(message, statusCode, locale, surface, repeatedSilence);
  if (diagnostic) {
    const prefix = modelErrors[locale].suggestion;
    return `${diagnostic.message}\n${prefix}${diagnostic.suggestion}`;
  }

  const normalized = normalizeMessage(message);
  if (normalized.length <= 500) {
    return normalized;
  }
  return `${normalized.slice(0, 500)}...`;
}
