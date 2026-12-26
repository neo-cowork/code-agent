export function isChannelSendTimeout(error: unknown): boolean {
  if (typeof error === 'string') {
    return /\b(?:timeout|timed out|ETIMEDOUT|ECONNABORTED)\b/i.test(error);
  }
  if (typeof error !== 'object' || error === null) return false;

  const { code, name, message, response } = error as {
    code?: string;
    name?: string;
    message?: string;
    response?: { status?: number };
  };
  return code === 'ETIMEDOUT' || code === 'ECONNABORTED' || name === 'TimeoutError'
    || response?.status === 408 || response?.status === 504 || isChannelSendTimeout(message);
}
