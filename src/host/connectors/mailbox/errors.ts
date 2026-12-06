/**
 * auth_failed, imap_disabled and network are what a connection test can end in; the card
 * translates those three. The rest come from reading or sending once connected.
 */
export type MailboxFailureCode =
  | 'auth_failed'
  | 'imap_disabled'
  | 'network'
  | 'not_found'
  | 'invalid_request'
  | 'local_file_failed'
  | 'server_error';

export class MailboxOperationError extends Error {
  readonly code: MailboxFailureCode;

  constructor(code: MailboxFailureCode, message: string) {
    super(message);
    this.name = 'MailboxOperationError';
    this.code = code;
  }
}

const AUTH_RE = /authentication|invalid credentials|login fail|password error|auth failed|authenticationfailed/i;
const IMAP_OFF_RE = /unsafe login|imap.{0,40}disabled|service is disabled|not enabled|please enable|login is disabled/i;
// Socket and DNS codes from Node, plus the connection codes imapflow and nodemailer use.
const NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'ESOCKET',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEOUT',
  'NoConnection',
  'EConnectionClosed',
  'ClosedAfterConnectText',
  'ClosedAfterConnectTLS',
  'CONNECT_TIMEOUT',
  'GREETING_TIMEOUT',
  'UPGRADE_TIMEOUT',
  'ECONNECTION',
  'EDNS',
  'ETLS',
]);

// File-system codes: saving or reading a file on this computer failed, the mail server is not involved.
const LOCAL_FILE_CODES = new Set([
  'ENOSPC',
  'EDQUOT',
  'EACCES',
  'EPERM',
  'EROFS',
  'EISDIR',
  'ENOTDIR',
  'EEXIST',
  'EMFILE',
  'ENFILE',
  'ENAMETOOLONG',
]);

function redactSecret(text: string, secret: string | null | undefined): string {
  if (!secret || secret.length < 4 || !text.includes(secret)) return text;
  return text.split(secret).join('[redacted]');
}

function errorText(error: unknown): { raw: string; code?: string; authenticationFailed: boolean } {
  if (!error || typeof error !== 'object') {
    return { raw: String(error ?? ''), authenticationFailed: false };
  }
  const record = error as {
    code?: unknown;
    message?: unknown;
    response?: unknown;
    responseText?: unknown;
    authenticationFailed?: unknown;
  };
  const parts = [record.message, record.response, record.responseText]
    .filter((part): part is string => typeof part === 'string' && part.length > 0);
  return {
    raw: parts.join(' ') || 'mailbox request failed',
    code: typeof record.code === 'string' ? record.code : undefined,
    authenticationFailed: record.authenticationFailed === true,
  };
}

export function classifyMailboxError(error: unknown, secret: string | null): MailboxOperationError {
  if (error instanceof MailboxOperationError) {
    return new MailboxOperationError(error.code, redactSecret(error.message, secret));
  }
  const { raw, code, authenticationFailed } = errorText(error);
  const message = redactSecret(raw, secret);
  if (authenticationFailed || AUTH_RE.test(raw)) {
    return new MailboxOperationError('auth_failed', message);
  }
  if (IMAP_OFF_RE.test(raw)) {
    return new MailboxOperationError('imap_disabled', message);
  }
  if ((code && NETWORK_CODES.has(code)) || /timeout|getaddrinfo|econnrefused|socket|network/i.test(raw)) {
    return new MailboxOperationError('network', message);
  }
  if (code && LOCAL_FILE_CODES.has(code)) {
    return new MailboxOperationError('local_file_failed', message);
  }
  // The server answered, but refused or failed the request: not a connection problem.
  return new MailboxOperationError('server_error', message);
}
