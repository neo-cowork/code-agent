import { MAILBOX_DIGEST, MAILBOX_INBOX } from './constants';
import type {
  MailboxDigestRunEntry,
  MailboxDigestRunResult,
  MailboxDigestSubscription,
} from './contract/cron';

const EMAIL_ADDRESS_PATTERN = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** Normalize a bare email address (lower-case, trimmed); returns '' if invalid. */
export function normalizeMailboxDigestEmail(value: string): string {
  const candidate = value.trim().toLowerCase();
  return EMAIL_ADDRESS_PATTERN.test(candidate) ? candidate : '';
}

/** Extract the normalized bare email address from a From header such as `Name <a@b.com>`. */
export function extractMailboxDigestSenderAddress(fromHeader: string): string {
  const angled = /<([^<>]+)>/.exec(fromHeader);
  return normalizeMailboxDigestEmail(angled ? angled[1] : fromHeader);
}

/** Normalize a literal subject prefix (trimmed, single-line, bounded); returns '' if invalid. */
export function normalizeMailboxDigestSubjectPrefix(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return '';
  return Array.from(trimmed).slice(0, MAILBOX_DIGEST.MAX_SUBJECT_PREFIX_CHARS).join('');
}

/**
 * Normalize an incoming or persisted mailboxDigest subscription.
 * Disabled, missing, or malformed entries normalize to undefined (default-off).
 */
export function normalizeMailboxDigestSubscription(
  raw: unknown,
): MailboxDigestSubscription | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  if (candidate.enabled !== true) return undefined;
  if (
    typeof candidate.accountId !== 'string'
    || typeof candidate.senderAddress !== 'string'
    || typeof candidate.subjectPrefix !== 'string'
  ) {
    return undefined;
  }
  const accountId = normalizeMailboxDigestEmail(candidate.accountId);
  const senderAddress = normalizeMailboxDigestEmail(candidate.senderAddress);
  const subjectPrefix = normalizeMailboxDigestSubjectPrefix(candidate.subjectPrefix);
  if (!accountId || !senderAddress || !subjectPrefix) return undefined;
  return {
    enabled: true,
    accountId,
    senderAddress,
    subjectPrefix,
  };
}

/** Stable binding key for a mailbox digest cursor; changes whenever account, sender, or prefix changes. */
export function mailboxDigestBindingKey(
  sub: Pick<MailboxDigestSubscription, 'accountId' | 'senderAddress' | 'subjectPrefix'>,
): string {
  return `${sub.accountId.toLowerCase()}|${MAILBOX_INBOX}|${sub.senderAddress.toLowerCase()}|${sub.subjectPrefix}`;
}

/** Durable item identity: account + INBOX + uidValidity + uid. */
export function mailboxDigestItemKey(accountId: string, uidValidity: number, uid: number): string {
  return `${accountId.toLowerCase()}|${MAILBOX_INBOX}|${uidValidity}:${uid}`;
}

export type MailboxDigestHeaderMatch =
  | { matched: true; senderAddress: string }
  | { matched: false; reason: 'sender-mismatch' | 'prefix-mismatch' };

/** Exact normalized sender match AND literal subject prefix match (header-only check). */
export function matchesMailboxDigestHeader(
  sub: Pick<MailboxDigestSubscription, 'senderAddress' | 'subjectPrefix'>,
  fromHeader: string,
  subject: string,
): MailboxDigestHeaderMatch {
  const senderAddress = extractMailboxDigestSenderAddress(fromHeader);
  if (!senderAddress || senderAddress !== sub.senderAddress.toLowerCase()) {
    return { matched: false, reason: 'sender-mismatch' };
  }
  if (!subject.trimStart().startsWith(sub.subjectPrefix)) {
    return { matched: false, reason: 'prefix-mismatch' };
  }
  return { matched: true, senderAddress };
}

/** Redact an email address for logs (`ab***@example.com`) so raw addresses stay out of logs. */
export function redactMailboxAddress(address: string): string {
  const normalized = address.trim().toLowerCase();
  const at = normalized.indexOf('@');
  if (at <= 0) return '***';
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

function isRunEntry(value: unknown): value is MailboxDigestRunEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return typeof item.itemKey === 'string'
    && typeof item.uidValidity === 'number'
    && typeof item.uid === 'number'
    && typeof item.senderAddress === 'string'
    && typeof item.source === 'string'
    && typeof item.subject === 'string'
    && typeof item.summary === 'string';
}

export function isMailboxDigestRunResult(value: unknown): value is MailboxDigestRunResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const status = candidate.status;
  if (
    status !== 'items'
    && status !== 'empty'
    && status !== 'read_failed'
    && status !== 'partial_read_failed'
  ) {
    return false;
  }
  return Array.isArray(candidate.entries) && candidate.entries.every(isRunEntry);
}

/** Stable host error codes thrown during mailbox-digest save validation / baseline capture. */
export const MAILBOX_DIGEST_ERRORS = {
  CLOUD_UNSUPPORTED: 'mailbox_digest_cloud_unsupported',
  NOT_CONNECTED: 'mailbox_digest_not_connected',
  ACCOUNT_MISMATCH: 'mailbox_digest_account_mismatch',
  INVALID_SENDER: 'mailbox_digest_invalid_sender',
  INVALID_PREFIX: 'mailbox_digest_invalid_prefix',
  BASELINE_FAILED: 'mailbox_digest_baseline_failed',
} as const;
