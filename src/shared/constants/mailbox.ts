// Direct mailbox (IMAP in, SMTP out). Business code imports these instead of
// writing hosts, ports, timeouts, or the attachment cap inline.

import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS } from './envAssist';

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
  followUpExtractionMs: 45_000,
} as const;

/** Total bytes of attachments saved from one message. */
export const MAILBOX_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
/**
 * The most transfer-encoded bytes one decoded byte can take, by Content-Transfer-Encoding.
 * base64: 4 characters per 3 bytes, plus a CRLF after each line of at least one 4-character group: (4 + 2) / 3.
 * quoted-printable: "=XX" per byte, plus a "=" CRLF soft break after each line of at least one: 3 + 3.
 * Other encodings are saved as delivered, so their encoded size is their size.
 * A part's encoded size divided by this is a size the part cannot be under: only a part whose
 * bound is already over the limit is skipped unread; every other part is downloaded and measured.
 */
export const MAILBOX_TRANSFER_MAX_EXPANSION: Readonly<Partial<Record<string, number>>> = {
  base64: 2,
  'quoted-printable': 6,
};
/** Bytes read from one text part of a message; a longer body is cut there. */
export const MAILBOX_TEXT_MAX_BYTES = 1024 * 1024;
export const MAILBOX_SEND_UNCONFIRMED_CODE = 'MAILBOX_SEND_UNCONFIRMED';
export const MAILBOX_WAIT_ID_PREFIX = 'mail-wait-';
export const MAILBOX_REPLY_TEXT_MAX_CHARS = 12_000;
/** One shared header page per wake tick. Older, quiet inquiries poll less often. */
export const MAILBOX_REPLY_POLL = {
  batchSize: 32,
  lifetimeMs: 30 * 24 * 60 * 60_000,
  recentMs: 60 * 60_000,
  idleIntervalMs: 5 * 60_000,
  // IMAP SINCE compares calendar days in the server's timezone.
  dateOverlapMs: 24 * 60 * 60_000,
} as const;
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

/**
 * Mail forwarded to the mailbox becomes an expert task (N-CONNECTOR-AGENTMAIL-FORWARD-TASK).
 * The host-managed job polls at the poll floor and starts each mail's run soon after it is seen.
 */
export const MAILBOX_FORWARD = {
  /** Metadata key that marks the one host-managed mail-forward cron job. */
  JOB_METADATA_KEY: 'mailboxForward',
  /** Seconds between mail arriving in a poll and its run starting. */
  BATCH_WINDOW_SEC: 5,
  /** Message-IDs Neo sent from this mailbox, kept so its own replies never become tasks. */
  SENT_IDS_MAX: 200,
  SENT_IDS_FILE: 'mailbox-sent-message-ids.json',
  /** Allowed sender addresses kept per mailbox. */
  MAX_ALLOWED_SENDERS: 50,
} as const;

/**
 * Controlled mailbox subscription inside an existing scheduled report (N-CONNECTOR-AGENTMAIL-PHASE2-DIGEST).
 * Separate cursor, durable intake, and bounded text limits from the mail-forward job.
 */
export const MAILBOX_DIGEST = {
  /** Max length of the literal subject prefix. */
  MAX_SUBJECT_PREFIX_CHARS: 120,
  /** Max body characters persisted per matched mail before summarization. */
  MAX_BODY_CHARS: 4_000,
  /** Max characters kept for one anchored summary line in the report. */
  MAX_SUMMARY_CHARS: 320,
  /** Max queued items summarized in one scheduled report run. */
  MAX_ITEMS_PER_REPORT: 20,
  /** Messages listed per page during ascending catch-up polls. */
  POLL_LIST_LIMIT: 50,
  /** Cap on pages fetched in a single poll tick so large bursts catch up across ticks cleanly. */
  MAX_PAGES_PER_POLL: 5,
  /** Machine tag carrying anchored per-item summaries from the model turn; stripped from UI prose. */
  SUMMARY_TAG: 'mailbox_digest_summary',
} as const;

const MAIL_SETTLE_MS = 5_000;
const MAIL_LOG_TIMEOUT_MS = 10_000;
const MAIL_COMMAND_TIMEOUT_MS = 15_000;

/**
 * Mac Mail refresh before the mail tool lists messages. Mail's `synchronize` and
 * `check for new mail` return at once and give no "finished" signal, so the read waits.
 */
export const MAIL_APP_SYNC = {
  /** Wait after a sync command before reading the local copy. */
  SETTLE_MS: MAIL_SETTLE_MS,
  /** An account synced this recently is not synced again (one run lists several folders). */
  MIN_INTERVAL_MS: 120_000,
  /** Longest the sync script may run before it is stopped and counted as a timeout. */
  COMMAND_TIMEOUT_MS: MAIL_COMMAND_TIMEOUT_MS,
  /**
   * Only when a fetch is unconfirmed, use the newest message age to choose the notice. The stale
   * notice copy says "over a day" (CRON_MAIL_SYNC_STALE_NOTICE, renderer cronMailSync.staleNotice).
   */
  STALE_AFTER_MS: 24 * 60 * 60 * 1_000,
  /**
   * Maximum time to start the filtered stream or read the saved log with `log show`.
   * A failed read still permits independent evidence from the other source.
   */
  SYNC_LOG_TIMEOUT_MS: MAIL_LOG_TIMEOUT_MS,
  /** Safety limit only. Normally the observer is stopped as soon as the post-command wait ends. */
  STREAM_TIMEOUT_MS: MAIL_LOG_TIMEOUT_MS + Math.max(MAIL_COMMAND_TIMEOUT_MS, APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS) + MAIL_SETTLE_MS,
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
