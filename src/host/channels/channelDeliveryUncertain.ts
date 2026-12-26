const UNCERTAIN_TEXT = /\b(?:timeout|timed out|socket hang up|ETIMEDOUT|ECONNABORTED|ECONNRESET|EPIPE)\b/i;
const UNCERTAIN_CODES = new Set<unknown>(['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE']);
const UNCERTAIN_HTTP_STATUSES = new Set<unknown>([408, 502, 504]);

/**
 * True when a send failed after the platform may already have accepted it: the response was lost to
 * a timeout, a dropped connection or a gateway error. ECONNREFUSED, ENOTFOUND and business
 * rejections prove nothing was delivered, so they stay definite failures.
 */
export function isChannelDeliveryUncertain(error: unknown): boolean {
  if (typeof error === 'string') return UNCERTAIN_TEXT.test(error);
  if (typeof error !== 'object' || error === null) return false;

  const { code, name, message, response } = error as {
    code?: unknown;
    name?: unknown;
    message?: unknown;
    response?: { status?: unknown };
  };
  return UNCERTAIN_CODES.has(code) || name === 'TimeoutError' || UNCERTAIN_HTTP_STATUSES.has(response?.status)
    || (typeof message === 'string' && UNCERTAIN_TEXT.test(message));
}
