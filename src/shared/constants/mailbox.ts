// Direct mailbox (IMAP in, SMTP out). Business code imports these instead of
// writing hosts, ports, timeouts, or the attachment cap inline.

export const MAILBOX_CONNECTOR_ID = 'mailbox';
export const MAILBOX_INTEGRATION_ID = 'mailbox';
export const MAILBOX_AUTH_CODE_FIELD = 'authCode';
export const MAILBOX_INBOX = 'INBOX';

export const MAILBOX_IMAP_TLS_PORT = 993;
export const MAILBOX_SMTP_TLS_PORT = 465;

export const MAILBOX_TIMEOUTS = {
  connectionMs: 20_000,
  greetingMs: 15_000,
  socketMs: 30_000,
} as const;

/** Total bytes of attachments saved from one message. */
export const MAILBOX_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/** Bytes read from one text part of a message; a longer body is cut there. */
export const MAILBOX_TEXT_MAX_BYTES = 1024 * 1024;
export const MAILBOX_DEFAULT_LIST_LIMIT = 10;
export const MAILBOX_MAX_LIST_LIMIT = 50;

/**
 * list_messages with a query checks the newest messages, the same rule as the Mac Mail
 * path: scan_limit when given, otherwise max(limit * perResult, minimum), never above maximum.
 */
export const MAILBOX_QUERY_SCAN = {
  perResult: 10,
  minimum: 25,
  maximum: 500,
} as const;

/** Sent with the IMAP ID command. NetEase 163 rejects SELECT INBOX without it. */
export const MAILBOX_IMAP_CLIENT_INFO = {
  name: 'Agent Neo',
  version: '1.0.0',
} as const;

export interface MailboxServerEndpoints {
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
}

const MAILBOX_SERVER_PRESETS = [
  {
    domain: '163.com',
    imapHost: 'imap.163.com',
    imapPort: MAILBOX_IMAP_TLS_PORT,
    smtpHost: 'smtp.163.com',
    smtpPort: MAILBOX_SMTP_TLS_PORT,
  },
  {
    domain: '126.com',
    imapHost: 'imap.126.com',
    imapPort: MAILBOX_IMAP_TLS_PORT,
    smtpHost: 'smtp.126.com',
    smtpPort: MAILBOX_SMTP_TLS_PORT,
  },
  {
    domain: 'qq.com',
    imapHost: 'imap.qq.com',
    imapPort: MAILBOX_IMAP_TLS_PORT,
    smtpHost: 'smtp.qq.com',
    smtpPort: MAILBOX_SMTP_TLS_PORT,
  },
] as const;

export function mailboxDomain(address: string): string | null {
  const trimmed = address.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  const domain = trimmed.slice(at + 1);
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
  return domain;
}

export function presetMailboxServers(domain: string): MailboxServerEndpoints | null {
  const match = MAILBOX_SERVER_PRESETS.find(
    (preset) => domain === preset.domain || domain.endsWith(`.${preset.domain}`),
  );
  if (!match) return null;
  return {
    imapHost: match.imapHost,
    imapPort: match.imapPort,
    smtpHost: match.smtpHost,
    smtpPort: match.smtpPort,
  };
}

export function resolveMailboxServers(
  address: string,
  override?: Partial<MailboxServerEndpoints>,
): MailboxServerEndpoints | null {
  const domain = mailboxDomain(address);
  if (!domain) return null;
  const base = presetMailboxServers(domain) ?? {
    imapHost: `imap.${domain}`,
    imapPort: MAILBOX_IMAP_TLS_PORT,
    smtpHost: `smtp.${domain}`,
    smtpPort: MAILBOX_SMTP_TLS_PORT,
  };
  const imapPort = override?.imapPort || base.imapPort;
  const smtpPort = override?.smtpPort || base.smtpPort;
  return {
    imapHost: override?.imapHost?.trim() || base.imapHost,
    imapPort,
    smtpHost: override?.smtpHost?.trim() || base.smtpHost,
    smtpPort,
  };
}
