import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ImapFlow, type MessageStructureObject } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  MAILBOX_ATTACHMENT_MAX_BYTES,
  MAILBOX_DEFAULT_LIST_LIMIT,
  MAILBOX_IMAP_CLIENT_INFO,
  MAILBOX_IMAP_TLS_PORT,
  MAILBOX_INBOX,
  MAILBOX_MAX_LIST_LIMIT,
  MAILBOX_QUERY_SCAN,
  MAILBOX_TEXT_MAX_BYTES,
  MAILBOX_TIMEOUTS,
} from '../../../shared/constants';
import { createLogger } from '../../services/infra/logger';
import { classifyMailboxError, MailboxOperationError } from './errors';
import { sanitizeAttachmentName, uniqueAttachmentPath } from './filenames';

const logger = createLogger('Mailbox');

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
  /** Messages in the inbox when it was opened. */
  total: number;
  /** Newest messages fetched and checked, before the query filter. */
  scanned: number;
  messages: MailboxListedMessage[];
}

interface MailboxSkippedPart {
  name: string;
  reason: 'attachment_too_large' | 'attachment_unavailable';
  /** Decoded size, estimated from BODYSTRUCTURE before anything is downloaded. */
  bytes?: number;
}

interface MailboxReadResult {
  uid: number;
  subject: string;
  from: string;
  dateMs: number | null;
  seen: boolean;
  /** RFC822.SIZE of the whole message; it is never downloaded whole. */
  messageBytes: number | null;
  text: string;
  textTruncated: boolean;
  attachments: Array<{ name: string; path: string; bytes: number }>;
  skipped: MailboxSkippedPart[];
}

interface MailboxProbeResult {
  messageCount: number;
  uidValidity: number;
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return MAILBOX_DEFAULT_LIST_LIMIT;
  return Math.min(MAILBOX_MAX_LIST_LIMIT, Math.max(1, Math.floor(limit)));
}

function clampScan(scanLimit: number | undefined, limit: number): number {
  const wanted = typeof scanLimit === 'number' && Number.isFinite(scanLimit)
    ? Math.floor(scanLimit)
    : Math.max(limit * MAILBOX_QUERY_SCAN.perResult, MAILBOX_QUERY_SCAN.minimum);
  return Math.min(MAILBOX_QUERY_SCAN.maximum, Math.max(1, wanted));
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

function newestUids(all: number[], sinceUid: number | undefined, count: number, validityChanged: boolean): number[] {
  const sorted = [...all].filter((uid) => Number.isFinite(uid)).sort((left, right) => left - right);
  const filtered = !validityChanged && sinceUid !== undefined
    ? sorted.filter((uid) => uid > sinceUid)
    : sorted;
  return filtered.slice(-count).reverse();
}

function matchesQuery(message: MailboxListedMessage, query: string): boolean {
  return message.subject.toLowerCase().includes(query) || message.from.toLowerCase().includes(query);
}

export async function listInbox(
  endpoint: MailboxEndpoint,
  options: { limit?: number; uidValidity?: number; sinceUid?: number; query?: string; scanLimit?: number },
): Promise<MailboxListResult> {
  const limit = clampLimit(options.limit);
  const query = options.query?.trim().toLowerCase() ?? '';
  const count = query ? clampScan(options.scanLimit, limit) : limit;
  return withInbox(endpoint, async (client, uidValidity, exists) => {
    const uidValidityChanged = options.uidValidity !== undefined && options.uidValidity !== uidValidity;
    const found = await client.search({ all: true }, { uid: true });
    const uids = newestUids(found || [], options.sinceUid, count, uidValidityChanged);
    if (uids.length === 0) {
      return { uidValidity, uidValidityChanged, total: exists, scanned: 0, messages: [] };
    }
    const scanned: MailboxListedMessage[] = [];
    // The chosen UIDs are the newest run of the existing ones, so min:max holds exactly them
    // and keeps the command short even for the largest scan.
    const range = `${uids[uids.length - 1]}:${uids[0]}`;
    for await (const msg of client.fetch(range, { uid: true, envelope: true, flags: true }, { uid: true })) {
      const envelope = msg.envelope;
      const date = envelope?.date ? new Date(envelope.date) : null;
      scanned.push({
        uid: Number(msg.uid),
        subject: envelope?.subject || '',
        from: addressText(envelope?.from),
        dateMs: date && !Number.isNaN(date.getTime()) ? date.getTime() : null,
        seen: Boolean(msg.flags?.has('\\Seen')),
      });
    }
    scanned.sort((left, right) => right.uid - left.uid);
    const matching = query ? scanned.filter((message) => matchesQuery(message, query)) : scanned;
    return { uidValidity, uidValidityChanged, total: exists, scanned: scanned.length, messages: matching.slice(0, limit) };
  });
}

interface PlannedFile {
  part: string;
  name: string;
  bytes: number;
}

interface PartPlan {
  plain: string[];
  html: string[];
  files: PlannedFile[];
}

function structureName(node: MessageStructureObject): string {
  return node.dispositionParameters?.filename || node.parameters?.name || '';
}

/** Decoded size from the transfer-encoded size in BODYSTRUCTURE; base64 is rounded up, never under. */
function decodedBytes(node: MessageStructureObject): number {
  const size = node.size ?? 0;
  return node.encoding === 'base64' ? Math.ceil((size * 3) / 4) : size;
}

function planParts(node: MessageStructureObject, plan: PartPlan): void {
  // A single-part message has no part number; IMAP addresses its body as part 1.
  const part = node.part ?? '1';
  if (node.type === 'message/rfc822') {
    plan.files.push({ part, name: structureName(node) || 'message.eml', bytes: decodedBytes(node) });
    return;
  }
  if (node.childNodes && node.childNodes.length > 0) {
    for (const child of node.childNodes) planParts(child, plan);
    return;
  }
  const name = structureName(node);
  const inline = !name && node.disposition !== 'attachment';
  if (inline && node.type === 'text/plain') plan.plain.push(part);
  else if (inline && node.type === 'text/html') plan.html.push(part);
  else plan.files.push({ part, name: name || 'attachment', bytes: decodedBytes(node) });
}

async function readTextPart(client: ImapFlow, uid: number, part: string): Promise<{ text: string; truncated: boolean }> {
  const download = await client.download(String(uid), part, { uid: true, maxBytes: MAILBOX_TEXT_MAX_BYTES + 1 });
  if (!download.content) return { text: '', truncated: false };
  const chunks: Buffer[] = [];
  for await (const chunk of download.content as AsyncIterable<Buffer | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const body = Buffer.concat(chunks);
  return {
    text: body.subarray(0, MAILBOX_TEXT_MAX_BYTES).toString('utf8'),
    truncated: body.length > MAILBOX_TEXT_MAX_BYTES,
  };
}

async function htmlToText(html: string): Promise<string> {
  // mailparser derives text from an HTML-only body; hand it just this part, already UTF-8.
  const parsed = await simpleParser(Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${html}`, 'utf8'));
  return parsed.text || '';
}

/** Streams one part to disk. Returns bytes written (maxBytes + 1 means it was larger), or null when the server has no such part. */
async function saveFilePart(
  client: ImapFlow,
  uid: number,
  part: string,
  target: string,
  maxBytes: number,
): Promise<number | null> {
  const download = await client.download(String(uid), part, { uid: true, maxBytes: maxBytes + 1 });
  if (!download.content) return null;
  let written = 0;
  const counter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      written += chunk.length;
      callback(null, chunk);
    },
  });
  try {
    await pipeline(download.content, counter, createWriteStream(target));
  } catch (error) {
    // Leave no half-written file behind when the connection drops mid-part.
    await fs.rm(target, { force: true });
    throw error;
  }
  return written;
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
    // Sizes and structure first: only text parts and attachments that fit are downloaded.
    const msg = await client.fetchOne(
      String(uid),
      { uid: true, envelope: true, flags: true, size: true, bodyStructure: true },
      { uid: true },
    );
    if (!msg) {
      throw new MailboxOperationError('network', 'message not found');
    }
    const plan: PartPlan = { plain: [], html: [], files: [] };
    if (!msg.bodyStructure) {
      // The server answered BODYSTRUCTURE NIL: read the body as one text part, still capped.
      logger.warn(`mailbox message has no BODYSTRUCTURE uid=${uid}; reading part 1 as text`);
    }
    planParts(msg.bodyStructure ?? { type: 'text/plain' }, plan);
    const textParts = plan.plain.length > 0 ? plan.plain : plan.html;
    const texts: string[] = [];
    let textTruncated = false;
    for (const part of textParts) {
      const read = await readTextPart(client, uid, part);
      texts.push(plan.plain.length > 0 ? read.text : await htmlToText(read.text));
      textTruncated = textTruncated || read.truncated;
    }

    if (saveAttachments && plan.files.length > 0) await fs.mkdir(attachmentDir, { recursive: true });
    const attachments: MailboxReadResult['attachments'] = [];
    const skipped: MailboxSkippedPart[] = [];
    const used = new Set<string>();
    let budget = MAILBOX_ATTACHMENT_MAX_BYTES;
    for (const file of plan.files) {
      const name = sanitizeAttachmentName(file.name);
      if (file.bytes > budget) {
        skipped.push({ name, reason: 'attachment_too_large', bytes: file.bytes });
        continue;
      }
      if (!saveAttachments) {
        attachments.push({ name, path: '', bytes: file.bytes });
        budget -= file.bytes;
        continue;
      }
      const target = uniqueAttachmentPath(attachmentDir, name, used);
      const written = await saveFilePart(client, uid, file.part, target, budget);
      if (written === null) {
        skipped.push({ name, reason: 'attachment_unavailable' });
        continue;
      }
      if (written > budget) {
        // The server sent more than BODYSTRUCTURE announced; the download stopped at the cap.
        await fs.rm(target, { force: true });
        skipped.push({ name, reason: 'attachment_too_large', bytes: written });
        continue;
      }
      budget -= Math.max(file.bytes, written);
      attachments.push({ name: path.basename(target), path: target, bytes: written });
    }

    const envelope = msg.envelope;
    const date = envelope?.date ? new Date(envelope.date) : null;
    return {
      uid,
      subject: envelope?.subject || '',
      from: addressText(envelope?.from),
      dateMs: date && !Number.isNaN(date.getTime()) ? date.getTime() : null,
      seen: Boolean(msg.flags?.has('\\Seen')),
      messageBytes: typeof msg.size === 'number' ? msg.size : null,
      text: texts.join('\n'),
      textTruncated,
      attachments,
      skipped,
    };
  });
}
