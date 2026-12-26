import { providerDiagnosticLabels } from '../i18n/modelErrors';

type ProviderErrorLike = {
  message?: unknown;
  error?: unknown;
  httpStatus?: unknown;
  statusCode?: unknown;
  status?: unknown;
};

export function getProviderErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const value = error as ProviderErrorLike;
  const status = value.httpStatus ?? value.statusCode ?? value.status;
  return typeof status === 'number' ? status : undefined;
}

/** Read the two envelope layouts emitted by baseOpenAIProvider and
 * sseStream. The provider identifier is opaque, including localized names.
 * A diagnostic URL is attached outside the response body on 404.
 */
function apiEnvelope(source: string): { status: number; message: string } | undefined {
  const [provider, tag, ...fields] = source.split('\n', 1)[0].split(' ');
  if (!provider || tag?.toUpperCase() !== 'API') return;
  const payload = source.slice(provider.length + tag.length + 2);
  let rawStatus: string;
  let body: string;
  if (fields[0]?.toLowerCase() === 'error:' && fields[2] === '-') {
    rawStatus = fields[1];
    body = payload.slice(fields.slice(0, 3).join(' ').length);
  } else {
    const field = fields[0] === providerDiagnosticLabels.apiError ? fields[1] : fields[0];
    if (!field?.startsWith('(') || !(field.endsWith('):') || field.endsWith(')'))) return;
    rawStatus = field.slice(1, field.indexOf(')'));
    body = payload.slice(payload.indexOf(field) + field.length);
  }
  const status = Number(rawStatus);
  if (!Number.isInteger(status) || status < 400 || status > 599 || String(status) !== rawStatus) return;
  return { status, message: (status === 404 ? body.split(providerDiagnosticLabels.urlHint, 1)[0] : body).trim() };
}

function responseFields(source: string) {
  const api = apiEnvelope(source);
  if (api) return api;
  const header = /^(?:AI_APICallError:\s*)?(?:HTTP(?:\/[\d.]+)?\s+|status(?: code)?[:= ]+)?([45]\d\d)(?=\s|:|$)[:\s]*/i.exec(source);
  return { status: header ? Number(header[1]) : undefined, message: source.slice(header?.[0].length ?? 0) };
}

export function providerResponse(text: string): { status?: number; message: string; code?: unknown } {
  const { status, message } = responseFields(text.trim());
  if (message.startsWith('{')) {
    try {
      const json: Record<string, unknown> = JSON.parse(message) as Record<string, unknown>;
      const body = typeof json.error === 'object' && json.error ? json.error as Record<string, unknown> : json;
      return { status, message: typeof body.message === 'string' ? body.message : message, code: body.code };
    } catch { /* Incomplete JSON is opaque; do not guess a code. */ }
  }
  return { status, message };
}

export function providerStatusLine(text: string): number | undefined {
  return providerResponse(text).status;
}

// A thrown SDK object is not JSON. Accessors can throw or run arbitrary
// code while we are still handling the original error. Only read data fields.
function ownData(value: unknown, field: string): unknown {
  if (!value || typeof value !== 'object') return;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (descriptor && 'value' in descriptor) return descriptor.value;
  } catch { /* A proxy can also deny property inspection. */ }
}

export function providerErrorCode(value: unknown): unknown {
  return ownData(ownData(value, 'error'), 'code') ?? ownData(value, 'code');
}

const quotaCodes = new Set(['1308', '1310', '1316', '1317', '1318', '1319', '1320', '1321']);

/** Only decode provider envelopes and labelled SDK fields. Never traverse arbitrary metadata. */
export function providerQuotaCode(value: unknown): boolean {
  if (value && typeof value === 'object') {
    const code = providerErrorCode(value);
    return (typeof code === 'string' || typeof code === 'number') && quotaCodes.has(String(code));
  }
  if (typeof value !== 'string') return false;
  return value.split('\n').some((source) => {
    const response = providerResponse(source);
    if (response.code !== undefined || response.message.startsWith('{')) return providerQuotaCode(response);
    const line = response.message;
    const code = /(?:^|[，,:\s])(?:code\s*[:=]|错误码)\s*(\d+)\b/i.exec(line)?.[1];
    return code !== undefined && quotaCodes.has(code);
  });
}

export function getProviderErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (!error || typeof error !== 'object') return '';
  const value = error as ProviderErrorLike;
  if (typeof value.message === 'string') return value.message;
  return typeof value.error === 'string' ? value.error : '';
}

/** JSON fallback preview. Callers that persist the text may truncate again. */
const THROWN_ERROR_JSON_LIMIT = 2000;

function boundedThrownJson(value: object, redactKey?: (key: string) => boolean): string | undefined {
  const seen = new WeakSet<object>();
  try {
    const json = JSON.stringify(value, (key, nested: unknown) => {
      if (redactKey?.(key)) return '***REDACTED***';
      if (typeof nested === 'bigint') return nested.toString();
      if (typeof nested === 'object' && nested !== null) {
        if (seen.has(nested)) return '[Circular]';
        seen.add(nested);
      }
      return nested;
    });
    if (typeof json !== 'string' || json.length === 0) return undefined;
    if (json.length <= THROWN_ERROR_JSON_LIMIT) return json;
    return `${json.slice(0, THROWN_ERROR_JSON_LIMIT)}...`;
  } catch {
    return undefined;
  }
}

function stringWithoutObjectTag(error: unknown): string {
  try {
    const text = String(error);
    return text === '[object Object]' ? '{}' : text;
  } catch {
    return '{}';
  }
}

/**
 * Readable text for any thrown value.
 * Error → message (including empty); string → itself; object → non-empty
 * .message / .error string, else bounded JSON. A plain object never becomes
 * "[object Object]". Does not throw.
 */
export function formatThrownError(error: unknown, redactKey?: (key: string) => boolean): string {
  try {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    if (error !== null && typeof error === 'object') {
      const structured = getProviderErrorMessage(error);
      if (structured.length > 0) return structured;
      const json = boundedThrownJson(error, redactKey);
      if (json) return json;
    }
    return stringWithoutObjectTag(error);
  } catch {
    return stringWithoutObjectTag(error);
  }
}

/**
 * 供应商明确表达「需要充值」的统一判据。401 仍由调用方优先归入 auth：
 * mimo 曾用 401 Invalid API Key 表达额度耗尽，单凭这种响应无法精确区分 key 与余额。
 */
export function hasInsufficientBalanceSignal(error: unknown): boolean {
  if (getProviderErrorStatus(error) === 402) return true;
  const message = getProviderErrorMessage(error);
  return /payment required|insufficient[_\s-]*(?:balance|quota|credit)|(?:account\s+)?balance\s+(?:is\s+)?(?:too\s+)?(?:insufficient|low|exhausted)|run\s+out\s+of\s+credits?|exceed(?:ed|s|ing)?\s+(?:your\s+)?credit\s+limit|余额不足|余额已?用尽|欠费|请充值/i.test(message);
}
