import fs from 'node:fs/promises';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  MAILBOX_ATTACHMENT_MAX_BYTES,
  MAILBOX_DEFAULT_LIST_LIMIT,
  MAILBOX_IMAP_CLIENT_INFO,
  MAILBOX_IMAP_TLS_PORT,
  MAILBOX_INBOX,
  MAILBOX_MAX_LIST_LIMIT,
  MAILBOX_TIMEOUTS,
} from '../../../shared/constants';
import { classifyMailboxError, MailboxOperationError } from './errors';
import { sanitizeAttachmentName, uniqueAttachmentPath } from './filenames';

export interface MailboxEndpoint {
  address: string;
  imapHost: string;
  imapPort: number;
  authCode: string;
}

interface MailboxListedMessage {
  uid: number;
  subject: string;
  from: string;
  dateMs: number | null;
  seen: boolean;
}

interface MailboxListResult {
  uidValidity: number;
  uidValidityChanged: boolean;
  messages: MailboxListedMessage[];
}

interface MailboxReadResult {
  uid: number;
  subject: string;
  from: string;
  dateMs: number | null;
  seen: boolean;
  text: string;
  attachments: Array<{ name: string; path: string; bytes: number }>;
  skipped: Array<{ name: string; code: 'attachment_too_large' }>;
}

interface MailboxProbeResult {
  messageCount: number;
  uidValidity: number;
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return MAILBOX_DEFAULT_LIST_LIMIT;
  return Math.min(MAILBOX_MAX_LIST_LIMIT, Math.max(1, Math.floor(limit)));
}

async function withInbox<T>(
  endpoint: MailboxEndpoint,
  fn: (client: ImapFlow, uidValidity: number, exists: number) => Promise<T>,
): Promise<T> {
  const client = new ImapFlow({
    host: endpoint.imapHost,
    port: endpoint.imapPort,
    secure: endpoint.imapPort === MAILBOX_IMAP_TLS_PORT,
    auth: { user: endpoint.address, pass: endpoint.authCode, loginMethod: 'LOGIN' },
    clientInfo: {
      name: MAILBOX_IMAP_CLIENT_INFO.name,
      version: MAILBOX_IMAP_CLIENT_INFO.version,
    },
    logger: false,
    disableAutoIdle: true,
    disableCompression: true,
    disableAutoEnable: true,
    connectionTimeout: MAILBOX_TIMEOUTS.connectionMs,
    greetingTimeout: MAILBOX_TIMEOUTS.greetingMs,
    socketTimeout: MAILBOX_TIMEOUTS.socketMs,
  });
  try {
    await client.connect();
    const mailbox = await client.mailboxOpen(MAILBOX_INBOX);
    return await fn(client, Number(mailbox.uidValidity), mailbox.exists);
  } catch (error) {
    throw classifyMailboxError(error, endpoint.authCode);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

export async function probeInbox(endpoint: MailboxEndpoint): Promise<MailboxProbeResult> {
  return withInbox(endpoint, async (_client, uidValidity, exists) => ({
    messageCount: exists,
    uidValidity,
  }));
}

function addressText(list: Array<{ name?: string; address?: string }> | undefined): string {
  if (!list || list.length === 0) return '';
  const first = list[0];
  if (first?.name && first.address) return `${first.name} <${first.address}>`;
  return first?.address || first?.name || '';
}

function newestUids(all: number[], sinceUid: number | undefined, limit: number, validityChanged: boolean): number[] {
  const sorted = [...all].filter((uid) => Number.isFinite(uid)).sort((left, right) => left - right);
  const filtered = !validityChanged && sinceUid !== undefined
    ? sorted.filter((uid) => uid > sinceUid)
    : sorted;
  return filtered.slice(-limit).reverse();
}

export async function listInbox(
  endpoint: MailboxEndpoint,
  options: { limit?: number; uidValidity?: number; sinceUid?: number },
): Promise<MailboxListResult> {
  const limit = clampLimit(options.limit);
  return withInbox(endpoint, async (client, uidValidity) => {
    const uidValidityChanged = options.uidValidity !== undefined && options.uidValidity !== uidValidity;
    const found = await client.search({ all: true }, { uid: true });
    const uids = newestUids(found || [], options.sinceUid, limit, uidValidityChanged);
    if (uids.length === 0) {
      return { uidValidity, uidValidityChanged, messages: [] };
    }
    const messages: MailboxListedMessage[] = [];
    for await (const msg of client.fetch(uids.join(','), { uid: true, envelope: true, flags: true }, { uid: true })) {
      const envelope = msg.envelope;
      const date = envelope?.date ? new Date(envelope.date) : null;
      messages.push({
        uid: Number(msg.uid),
        subject: envelope?.subject || '',
        from: addressText(envelope?.from),
        dateMs: date && !Number.isNaN(date.getTime()) ? date.getTime() : null,
        seen: Boolean(msg.flags?.has('\\Seen')),
      });
    }
    messages.sort((left, right) => right.uid - left.uid);
    return { uidValidity, uidValidityChanged, messages };
  });
}

export async function readInboxMessage(
  endpoint: MailboxEndpoint,
  uid: number,
  attachmentDir: string,
  saveAttachments = true,
): Promise<MailboxReadResult> {
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new MailboxOperationError('network', 'message uid is invalid');
  }
  return withInbox(endpoint, async (client) => {
    const msg = await client.fetchOne(String(uid), { uid: true, source: true, envelope: true, flags: true }, { uid: true });
    if (!msg || !msg.source) {
      throw new MailboxOperationError('network', 'message not found');
    }
    const parsed = await simpleParser(msg.source);
    const envelope = msg.envelope;
    const date = envelope?.date ? new Date(envelope.date) : (parsed.date ?? null);
    if (saveAttachments) await fs.mkdir(attachmentDir, { recursive: true });
    const attachments: MailboxReadResult['attachments'] = [];
    const skipped: MailboxReadResult['skipped'] = [];
    const used = new Set<string>();
    let written = 0;
    for (const attachment of parsed.attachments ?? []) {
      const name = sanitizeAttachmentName(attachment.filename || 'attachment');
      const bytes = attachment.content?.length ?? 0;
      if (written + bytes > MAILBOX_ATTACHMENT_MAX_BYTES) {
        skipped.push({ name, code: 'attachment_too_large' });
        continue;
      }
      written += bytes;
      if (!saveAttachments) {
        attachments.push({ name, path: '', bytes });
        continue;
      }
      const target = uniqueAttachmentPath(attachmentDir, name, used);
      await fs.writeFile(target, attachment.content);
      attachments.push({ name: target.split(/[/\\]/).pop() || name, path: target, bytes });
    }
    return {
      uid,
      subject: envelope?.subject || parsed.subject || '',
      from: addressText(envelope?.from) || parsed.from?.text || '',
      dateMs: date && !Number.isNaN(date.getTime()) ? date.getTime() : null,
      seen: Boolean(msg.flags?.has('\\Seen')),
      text: parsed.text || '',
      attachments,
      skipped,
    };
  });
}

