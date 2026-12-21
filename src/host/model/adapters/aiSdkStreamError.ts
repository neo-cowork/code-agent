import { formatThrownError } from '../../../shared/utils/providerError';
import { isSensitiveLogKey, redactSecrets } from '../../security/secretRedaction';

function read(value: unknown, key: PropertyKey): unknown {
  try {
    return (value as Record<PropertyKey, unknown> | null)?.[key];
  } catch {
    // A provider getter must not mask the other diagnostic fields.
    return undefined;
  }
}

function fields(payload: unknown) {
  const nested = read(payload, 'error');
  function numberField(key: string) {
    const outer = read(payload, key);
    if (typeof outer === 'number') return outer;
    const inner = read(nested, key);
    return typeof inner === 'number' ? inner : undefined;
  }
  function codeField(value: unknown) {
    const code = read(value, 'code');
    if (typeof code === 'string') return redactSecrets(code);
    return typeof code === 'number' ? code : undefined;
  }
  return {
    code: codeField(payload) ?? codeField(nested),
    status: numberField('status'),
    statusCode: numberField('statusCode'),
  };
}

function diagnosticText(payload: unknown): string {
  // Select the reason before unrelated metadata can exhaust the JSON preview.
  const outer = read(payload, 'message');
  if (typeof outer === 'string' && outer.trim()) return outer;
  const nested = read(read(payload, 'error'), 'message');
  if (typeof nested === 'string' && nested.trim()) return nested;
  return formatThrownError(payload, isSensitiveLogKey);
}

// Numeric provider codes are diagnostic only. The retry layer expects a string code.
const numericCode = Symbol('numericCode');

function toError(payload: unknown): Error {
  try {
    if (payload instanceof Error) return payload;
  } catch {
    // A revoked proxy can throw even during instanceof.
  }
  const { code, status, statusCode } = fields(payload);
  const text = redactSecrets(diagnosticText(payload));
  const suffix = code !== undefined && !text.includes(String(code)) ? ` (code=${code})` : '';
  return Object.assign(new Error(text + suffix, { cause: payload }), {
    ...(typeof code === 'number' && { [numericCode]: code }),
    ...(typeof code === 'string' && { code }),
    ...(status !== undefined && { status }),
    ...(statusCode !== undefined && { statusCode }),
  });
}

function logFields(payload: unknown) {
  const normalized = toError(payload);
  const metadata = fields(normalized);
  const code = metadata.code ?? read(normalized, numericCode);
  const status = metadata.status ?? metadata.statusCode;
  const error = redactSecrets(formatThrownError(normalized));
  return {
    error,
    ...(code !== undefined && { code }),
    ...(status !== undefined && { status }),
  };
}

export const aiSdkStreamError = { toError, logFields };
