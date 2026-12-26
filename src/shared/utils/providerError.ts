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

/** Only the status position of a wire header or SDK error can supply HTTP status. */
export function providerStatusLine(text: string): number | undefined {
  const first = text.trimStart().split('\n', 1)[0];
  const match = /^(?:AI_APICallError:\s*)?(?:HTTP(?:\/[\d.]+)?\s+|status(?: code)?[:= ]+)?([45]\d\d)(?=\s|:|$)/i.exec(first);
  return match ? Number(match[1]) : undefined;
}

const quotaCodes = new Set(['1308', '1310', '1316', '1317', '1318', '1319', '1320', '1321']);

/** Only decode provider envelopes and labelled SDK fields. Never traverse arbitrary metadata. */
export function providerQuotaCode(value: unknown): boolean {
  if (value && typeof value === 'object') {
    const record = value as { code?: unknown; error?: { code?: unknown } };
    const code = record.error?.code ?? record.code;
    return (typeof code === 'string' || typeof code === 'number') && quotaCodes.has(String(code));
  }
  if (typeof value !== 'string') return false;
  return value.split('\n').some((source) => {
    const line = source.trim();
    if (line.startsWith('{')) {
      try {
        const body: unknown = JSON.parse(line);
        return typeof body === 'object' && providerQuotaCode(body);
      } catch { return false; }
    }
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
