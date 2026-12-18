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
  MAILBOX_REPLY_POLL,
  MAILBOX_TEXT_MAX_BYTES,
  MAILBOX_TIMEOUTS,
  MAILBOX_TRANSFER_MAX_EXPANSION,
} from '../../../shared/constants';
import { createLogger } from '../../services/infra/logger';
import { classifyMailboxError, MailboxOperationError } from './errors';
import { threadHeaders } from './messageHeaders';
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
  /** Message-ID header from the envelope ('' when the server gives none). */
  messageId: string;
  to: string[];
  cc: string[];
  inReplyTo: string;
  references: string[];
}

interface MailboxListResult {
  uidValidity: number;
  uidValidityChanged: boolean;
  /** Messages in the inbox when it was opened. */
  total: number;
  /** Newest messages fetched and checked, before the query filter. */
  scanned: number;
  messages: MailboxListedMessage[];
  /** True when more matching UIDs exist beyond the requested limit. */
  hasMore?: boolean;
}

interface MailboxSkippedPart {
  name: string;
  /**
   * attachment_too_large: over MAILBOX_ATTACHMENT_MAX_BYTES on its own.
   * attachments_total_too_large: fits on its own, but not in what the attachments before it left.
   */
  reason: 'attachment_too_large' | 'attachments_total_too_large' | 'attachment_unavailable';
  /**
   * A size the part is known to reach, never a guess: the bytes counted before its download passed
   * the limit, or, when it was not downloaded, its encoded size over the most its encoding expands.
   */
  atLeastBytes?: number;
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
  /** Saved files and their decoded size. In a preview nothing is saved: path is '' and bytes null. */
  attachments: Array<{ name: string; path: string; bytes: number | null }>;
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

function addresses(list: Array<{ address?: string }> = []): string[] {
  return list.flatMap(({ address }) => address ? [address] : []);
}

function selectUids(
  all: number[],
  sinceUid: number | undefined,
  count: number,
  validityChanged: boolean,
  oldestFirst: boolean,
): { uids: number[]; hasMore: boolean } {
  const sorted = [...all].filter((uid) => Number.isFinite(uid)).sort((left, right) => left - right);
  const filtered = !validityChanged && sinceUid !== undefined
    ? sorted.filter((uid) => uid > sinceUid)
    : sorted;
  const hasMore = filtered.length > count;
  const uids = oldestFirst
    ? filtered.slice(0, count)
    : filtered.slice(-count).reverse();
  return { uids, hasMore };
}

function matchesQuery(message: MailboxListedMessage, query: string): boolean {
  return message.subject.toLowerCase().includes(query) || message.from.toLowerCase().includes(query);
}

export async function listInbox(
  endpoint: MailboxEndpoint,
  options: { limit?: number; uidValidity?: number; sinceUid?: number; query?: string; scanLimit?: number; oldestFirst?: boolean },
): Promise<MailboxListResult> {
  const limit = clampLimit(options.limit);
  const query = options.query?.trim().toLowerCase() ?? '';
  const oldestFirst = options.oldestFirst === true && !query;
  const count = query ? clampScan(options.scanLimit, limit) : limit;
  return withInbox(endpoint, async (client, uidValidity, exists) => {
    const uidValidityChanged = options.uidValidity !== undefined && options.uidValidity !== uidValidity;
    const found = await client.search({ all: true }, { uid: true });
    if (!Array.isArray(found)) {
      // imapflow answers a refused SEARCH with false; read as an empty list it would tell the
      // user the inbox has no mail.
      throw new MailboxOperationError('server_error', 'the server refused to search the inbox');
    }
    const { uids, hasMore } = selectUids(found, options.sinceUid, count, uidValidityChanged, oldestFirst);
    if (uids.length === 0) {
      return { uidValidity, uidValidityChanged, total: exists, scanned: 0, messages: [] };
    }
    const scanned: MailboxListedMessage[] = [];
    // The chosen UIDs are a contiguous run of the existing ones, so min:max holds exactly them
    // and keeps the command short even for the largest scan.
    const minUid = Math.min(...uids);
    const maxUid = Math.max(...uids);
    const range = `${minUid}:${maxUid}`;
    for await (const msg of client.fetch(range, {
      uid: true, envelope: true, flags: true, headers: ['In-Reply-To', 'References'],
    }, { uid: true })) {
      const envelope = msg.envelope;
      const thread = threadHeaders(msg.headers);
      const date = envelope?.date ? new Date(envelope.date) : null;
      scanned.push({
        uid: Number(msg.uid),
        subject: envelope?.subject || '',
        from: addressText(envelope?.from),
        dateMs: date && !Number.isNaN(date.getTime()) ? date.getTime() : null,
        seen: Boolean(msg.flags?.has('\\Seen')),
        messageId: envelope?.messageId ?? '',
        to: addresses(envelope?.to),
        cc: addresses(envelope?.cc),
        // 163 can RFC 2047-encode an ID in ENVELOPE even when the original header contains the bare ID.
        inReplyTo: thread.inReplyTo ?? envelope?.inReplyTo ?? '',
        references: thread.references,
      });
    }
    scanned.sort((left, right) => (oldestFirst ? left.uid - right.uid : right.uid - left.uid));
    const matching = query ? scanned.filter((message) => matchesQuery(message, query)) : scanned;
    return {
      uidValidity,
      uidValidityChanged,
      total: exists,
      scanned: scanned.length,
      messages: matching.slice(0, limit),
      ...(hasMore ? { hasMore: true } : {}),
    };
  });
}

interface PlannedFile {
  part: string;
  name: string;
  /** The fewest bytes this part can decode to; see decodedAtLeast. */
  atLeastBytes: number;
}

interface PartPlan {
  plain: string[];
  html: string[];
  files: PlannedFile[];
}

function structureName(node: MessageStructureObject): string {
  return node.dispositionParameters?.filename || node.parameters?.name || '';
}

/**
 * BODYSTRUCTURE gives a part's size in its transfer encoding, line breaks included, so it cannot
 * say how big the saved file will be. Divided by the most the encoding can expand one byte, it
 * gives a size the file cannot be under: enough to skip, unread, a part that can never fit.
 */
function decodedAtLeast(node: MessageStructureObject): number {
  const expansion = MAILBOX_TRANSFER_MAX_EXPANSION[(node.encoding ?? '').toLowerCase()] ?? 1;
  return Math.floor((node.size ?? 0) / expansion);
}

function planParts(node: MessageStructureObject, plan: PartPlan): void {
  // A single-part message has no part number; IMAP addresses its body as part 1.
  const part = node.part ?? '1';
  if (node.type === 'message/rfc822') {
    plan.files.push({ part, name: structureName(node) || 'message.eml', atLeastBytes: decodedAtLeast(node) });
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
  else plan.files.push({ part, name: name || 'attachment', atLeastBytes: decodedAtLeast(node) });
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

/**
 * Streams one part to disk, decoded from its transfer encoding but otherwise as sent (no charset
 * conversion). The download stops one byte past maxBytes, so a return above maxBytes means the
 * part does not fit. null when the server has no such part.
 */
async function saveFilePart(
  client: ImapFlow,
  uid: number,
  part: string,
  target: string,
  maxBytes: number,
): Promise<number | null> {
  const download = await client.download(String(uid), part, { uid: true, maxBytes: maxBytes + 1, decodeText: false });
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

function overLimit(name: string, atLeastBytes: number): MailboxSkippedPart {
  return {
    name,
    reason: atLeastBytes > MAILBOX_ATTACHMENT_MAX_BYTES ? 'attachment_too_large' : 'attachments_total_too_large',
    atLeastBytes,
  };
}

export interface InboxMessageIdentity {
  account: string;
  uidValidity: number;
  senderAddress: string;
}

export async function readInboxMessage(
  endpoint: MailboxEndpoint,
  uid: number,
  attachmentDir: string,
  saveAttachments = true,
  identity?: InboxMessageIdentity,
): Promise<MailboxReadResult> {
  if (!Number.isInteger(uid) || uid <= 0) {
    throw new MailboxOperationError('invalid_request', 'message uid is invalid');
  }
  if (identity && endpoint.address.toLowerCase() !== identity.account.toLowerCase()) {
    throw new MailboxOperationError('not_found', 'mailbox account changed');
  }
  return withInbox(endpoint, async (client, uidValidity) => {
    if (identity && uidValidity !== identity.uidValidity) {
      throw new MailboxOperationError('not_found', 'mailbox UID validity changed');
    }
    // Sizes and structure first: text parts are read capped, attachments that may fit are
    // downloaded and measured, and one that cannot fit is never fetched.
    const msg = await client.fetchOne(
      String(uid),
      { uid: true, envelope: true, flags: true, size: true, bodyStructure: true },
      { uid: true },
    );
    if (!msg) {
      throw new MailboxOperationError('not_found', `no message with uid ${uid} in INBOX`);
    }
    if (identity && msg.envelope?.from?.[0]?.address?.toLowerCase() !== identity.senderAddress) {
      throw new MailboxOperationError('not_found', 'mailbox message sender changed');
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

    const attachments: MailboxReadResult['attachments'] = [];
    const skipped: MailboxSkippedPart[] = [];
    const used = new Set<string>();
    // What is left of the per-message limit. Only bytes really written are taken from it (in a
    // preview, only each part's lower bound), so a part that fits is never turned away by a guess.
    let left = MAILBOX_ATTACHMENT_MAX_BYTES;
    let dirReady = false;
    try {
      for (const file of plan.files) {
        const name = sanitizeAttachmentName(file.name);
        if (file.atLeastBytes > left) {
          // Cannot fit even at the smallest size its encoded length allows: not fetched at all.
          skipped.push(overLimit(name, file.atLeastBytes));
          continue;
        }
        if (!saveAttachments) {
          attachments.push({ name, path: '', bytes: null });
          left -= file.atLeastBytes;
          continue;
        }
        if (!dirReady) {
          await fs.mkdir(attachmentDir, { recursive: true });
          dirReady = true;
        }
        const target = uniqueAttachmentPath(attachmentDir, name, used);
        // Measured up to the whole limit, not only what is left, so a part over the limit on its
        // own is reported as that, not as not fitting beside the files before it.
        const written = await saveFilePart(client, uid, file.part, target, MAILBOX_ATTACHMENT_MAX_BYTES);
        if (written === null) {
          used.delete(target);
          skipped.push({ name, reason: 'attachment_unavailable' });
          continue;
        }
        if (written > left) {
          await fs.rm(target, { force: true });
          used.delete(target);
          skipped.push(overLimit(name, written));
          continue;
        }
        left -= written;
        attachments.push({ name: path.basename(target), path: target, bytes: written });
      }
    } catch (error) {
      // One save is all or nothing: files already written by this call go too, so the result can
      // say plainly that nothing was saved.
      await Promise.all(attachments.filter((item) => item.path).map((item) => fs.rm(item.path, { force: true })));
      throw error;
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

/** Reply polling can page oldest-first without changing the interactive inbox listing. */
export async function listReplyCandidates(
  endpoint: MailboxEndpoint,
  options: { account: string; since: number; afterUid: number; uidValidity?: number },
) {
  if (endpoint.address.toLowerCase() !== options.account) {
    throw new MailboxOperationError('not_found', 'mailbox account changed');
  }
  return withInbox(endpoint, async (client, uidValidity) => {
    const afterUid = options.uidValidity === uidValidity ? options.afterUid : 0;
    // Capture the SELECT watermark before SEARCH so arrivals during the scan
    // remain eligible on the next tick, even when SEARCH returns no candidates.
    const uidNext = client.mailbox && client.mailbox.uidNext;
    const watermark = uidNext ? uidNext - 1 : 0;
    if (uidNext && watermark <= afterUid) {
      return { uidValidity, messages: [], scannedThrough: afterUid, hasMore: false };
    }
    const found = await client.search({
      uid: `${afterUid + 1}:*`,
      ...(afterUid ? {} : { since: new Date(options.since - MAILBOX_REPLY_POLL.dateOverlapMs) }),
      or: [{ header: { 'In-Reply-To': true } }, { header: { References: true } }],
    }, { uid: true });
    if (!Array.isArray(found)) {
      throw new MailboxOperationError('server_error', 'the server refused to search the inbox');
    }
    const candidates = found.filter((uid) => uid > afterUid).sort((a, b) => a - b);
    const uids = candidates.slice(0, MAILBOX_MAX_LIST_LIMIT);
    const messages = [];
    if (uids.length) {
      for await (const msg of client.fetch(uids, {
        uid: true, envelope: true, headers: ['In-Reply-To', 'References'],
      }, { uid: true })) {
        const from = msg.envelope?.from;
        const thread = threadHeaders(msg.headers);
        messages.push({
          uid: Number(msg.uid),
          sender: from?.length === 1 ? from[0]?.address?.trim().toLowerCase() ?? '' : '',
          messageId: msg.envelope?.messageId ?? '',
          inReplyTo: thread.inReplyTo ?? msg.envelope?.inReplyTo ?? '',
          references: thread.references,
        });
      }
    }
    if (messages.length !== uids.length) {
      throw new MailboxOperationError('server_error', 'incomplete reply header page');
    }
    return {
      uidValidity,
      messages: messages.sort((a, b) => a.uid - b.uid),
      scannedThrough: candidates.length > uids.length
        ? uids[uids.length - 1]
        : Math.max(watermark, uids.at(-1) ?? afterUid),
      hasMore: candidates.length > uids.length,
    };
  });
}
