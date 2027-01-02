// ============================================================================
// Native Mail Connector - macOS Mail via AppleScript
// ============================================================================

import { AUTOMATION_BUNDLE_IDS, MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS } from '../../../shared/constants/envAssist';
import { getHostConnectorCopy } from '../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { basename, isAbsolute } from 'node:path';
import { mailHandoff } from '../../../shared/i18n/mailHandoff';
import fs from 'fs';
import type { Connector, ConnectorExecutionResult, ConnectorStatus } from '../base';
import { appleScriptFailureLogDetail, AwaitingAutomationPermission, probeFailureDetailCode } from './appleScriptFailure';
import { createLogger } from '../../services/infra/logger';
import { readAutomationAnswer, readPassiveAutomationStatus, resetPassiveAutomationBridge } from './passiveAutomation';
import { MailQueueTimeout, mailWriteBudget } from './mailWriteBudget';
import { syncMailAccountsBeforeRead } from './mailSync';
import {
  describeAppleScriptFailure,
  escapeAppleScriptString,
  isAppleScriptFailure,
  isAutomationPromptBlockingQueue,
  parseAppleScriptDate,
  runAppleScript,
  sharedAppleScriptHandlers,
} from './osascript';

const logger = createLogger('NativeMail', { lane: 'mcp' });

let mailScriptChain: Promise<unknown> = Promise.resolve();

function runMailScript(
  lines: string[],
  options?: { write?: boolean; timeoutMs?: number },
): Promise<string> {
  const budget = options?.write ? mailWriteBudget() : undefined;
  const next = mailScriptChain.then(() => {
    budget?.remaining();
    return runAppleScript(lines, {
      permissionTarget: AUTOMATION_BUNDLE_IDS.mail,
      timeoutMs: options?.timeoutMs,
      beforeLaunch: budget?.beforeLaunch,
    });
  });
  mailScriptChain = next.then(() => undefined, () => undefined);
  const result = budget ? budget.wait(next) : next;
  return result.catch(async (error: unknown) => {
    if (error instanceof MailQueueTimeout && await isAutomationPromptBlockingQueue(AUTOMATION_BUNDLE_IDS.mail)) {
      error = new AwaitingAutomationPermission();
    }
    if (error instanceof AwaitingAutomationPermission) {
      mailReadiness = 'failed';
      mailProbeCheckedAt = Date.now();
      mailProbeDetailCode = error.code;
      mailProbeErrorCode = undefined;
      mailGrantUnconfirmed = false;
      mailProbeListEmpty = false;
      mailTimeoutWhileGranted = false;
    }
    throw error;
  });
}

interface MailAccountItem {
  name: string;
}

interface MailboxItem {
  account: string;
  name: string;
}

interface MailMessageSummary {
  id: number;
  account?: string;
  mailbox?: string;
  subject: string;
  sender: string;
  receivedAtMs: number | null;
  read: boolean;
}

interface MailMessageDetail extends MailMessageSummary {
  content: string;
  attachments?: string[];
  attachmentCount?: number;
}

interface MailDraftItem {
  subject: string;
  to: string[];
  cc: string[];
  bcc: string[];
  attachments: string[];
  saved: boolean;
}

interface MailSentItem extends MailDraftItem {
  sent: false;
  deliveryState: 'handed_off';
}

type NativeReadiness = 'unchecked' | 'ready' | 'failed' | 'unavailable';

function initialMailReadiness(): NativeReadiness {
  return process.platform === 'darwin' ? 'unchecked' : 'unavailable';
}

let mailReadiness: NativeReadiness = initialMailReadiness();
let mailProbeDetailCode: ConnectorStatus['detailCode'];
let mailProbeErrorCode: ConnectorStatus['errorCode'];
let mailProbeCheckedAt: number | undefined;
// 最近一次探测拿到的账户列表是否为空（授权通过但 Mail 无账号）——getStatus 的
// ready 分支作为 noAccessibleItems 结构化信号下发，渲染层不做文案匹配
let mailProbeListEmpty = false;
// A real check passed, but the latest passive reading could not confirm the grant: -600 means Mail is not running,
// so a revoke or reset while it was closed looks exactly like a grant that still stands. The ready record is kept
// but withheld until the system confirms the grant again or a Check answers for real.
let mailGrantUnconfirmed = false;
// Distinguish a timeout while Automation was already granted (Mail hung / modal dialog) from a pre-grant
// timeout (unanswered Automation prompt) so passive `granted` only promotes the latter.
let mailTimeoutWhileGranted = false;

function clearMailReadinessState(): void {
  mailReadiness = initialMailReadiness();
  mailProbeDetailCode = undefined;
  mailProbeErrorCode = undefined;
  mailProbeCheckedAt = undefined;
  mailProbeListEmpty = false;
  mailGrantUnconfirmed = false;
  mailTimeoutWhileGranted = false;
}

function markMailReadReady(noAccessibleAccounts?: boolean): void {
  mailReadiness = 'ready';
  mailGrantUnconfirmed = false;
  mailTimeoutWhileGranted = false;
  mailProbeCheckedAt = Date.now();
  mailProbeDetailCode = undefined;
  mailProbeErrorCode = undefined;
  if (noAccessibleAccounts !== undefined) {
    mailProbeListEmpty = noAccessibleAccounts;
  }
}

/** A passed check whose latest passive reading could not confirm the grant. Status looks unchecked. */
export function isMailGrantWithheld(): boolean {
  return mailReadiness === 'ready' && mailGrantUnconfirmed;
}

export function resetMailConnectorReadiness(): void {
  clearMailReadinessState();
  resetPassiveAutomationBridge();
}

async function syncMailPassiveAuthorization(): Promise<void> {
  const status = await readPassiveAutomationStatus(AUTOMATION_BUNDLE_IDS.mail);
  if (status === 'denied') {
    if (mailReadiness !== 'failed' || mailProbeDetailCode !== 'automation_not_authorized') {
      mailProbeCheckedAt = Date.now();
    }
    mailReadiness = 'failed';
    mailProbeDetailCode = 'automation_not_authorized';
    mailProbeErrorCode = 'not_authorized';
    mailProbeListEmpty = false;
    mailGrantUnconfirmed = false;
    mailTimeoutWhileGranted = false;
    return;
  }
  if (status === 'undecided') {
    mailTimeoutWhileGranted = false;
    if (mailReadiness === 'ready' || mailProbeDetailCode === 'automation_not_authorized') {
      clearMailReadinessState();
    }
    return;
  }
  if (status === 'not_running') {
    // No evidence either way: only a cached grant is withheld. Explicit denial and genuine failures keep their own.
    mailGrantUnconfirmed = mailReadiness === 'ready';
    return;
  }
  if (status === 'granted') {
    mailGrantUnconfirmed = false;
    if (
      mailReadiness === 'unchecked'
      || (
        mailReadiness === 'failed'
        && (mailProbeDetailCode === 'automation_not_authorized' || mailProbeDetailCode === 'awaiting_permission'
          || (mailProbeDetailCode === 'timeout' && !mailTimeoutWhileGranted))
      )
    ) {
      mailReadiness = 'ready';
      mailProbeCheckedAt = Date.now();
      mailProbeDetailCode = undefined;
      mailProbeErrorCode = undefined;
      mailProbeListEmpty = false;
      mailTimeoutWhileGranted = false;
    }
  }
}

function parseLine(line: string): string[] {
  return line.split('|').map((part) => part.trim());
}

function buildMailStatus(capabilities: string[]): ConnectorStatus {
  if (process.platform !== 'darwin') {
    return {
      connected: false,
      readiness: 'unavailable',
      detailCode: 'platform_unsupported',
      actions: [],
      capabilities,
    };
  }

  if (mailReadiness === 'ready' && !mailGrantUnconfirmed) {
    return {
      connected: true,
      readiness: 'ready',
      checkedAt: mailProbeCheckedAt,
      detailCode: 'ready',
      noAccessibleItems: mailProbeListEmpty,
      actions: ['disconnect', 'remove'],
      capabilities,
    };
  }

  if (mailReadiness === 'failed') {
    return {
      connected: false,
      readiness: 'failed',
      errorCode: mailProbeErrorCode,
      checkedAt: mailProbeCheckedAt,
      detailCode: mailProbeDetailCode ?? 'probe_failed',
      actions: ['repair_permissions', 'disconnect', 'remove'],
      capabilities,
    };
  }

  return {
    connected: false,
    readiness: 'unchecked',
    detailCode: 'unchecked',
    actions: ['repair_permissions', 'disconnect', 'remove'],
    capabilities,
  };
}

function normalizeAddressList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter(Boolean);
  }

  if (typeof value === 'string') {
    return value
      .split(/[,\n;]/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return [];
}

function appleScriptAddressList(addresses: string[]): string {
  return `{${addresses.map((item) => `"${escapeAppleScriptString(item)}"`).join(', ')}}`;
}

function normalizeAttachmentList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim());
}

function parseAttachmentNames(value: string): string[] {
  return value
    .split(/\s*;\s*/)
    .map((item) => item.trim())
    .filter(Boolean);
}

const MAIL_BODY_PLACEHOLDER_PATTERN = /(?:\uFFFC|\u200B|\u200C|\u200D|\u2060|\uFEFF)/g;
const MAX_EXTRACTED_MAIL_BODY_LENGTH = 50_000;

function stripMailBodyPlaceholders(value: string): string {
  return value.replace(MAIL_BODY_PLACEHOLDER_PATTERN, '');
}

function hasVisibleMailBodyText(value: string): boolean {
  return stripMailBodyPlaceholders(value).trim().length > 0;
}

interface MimePart {
  headers: Record<string, string>;
  body: string;
}

function parseMimePart(raw: string): MimePart {
  const separator = raw.match(/\r?\n\r?\n/);
  if (separator?.index === undefined) return { headers: {}, body: raw };

  const headerText = raw.slice(0, separator.index);
  const headers: Record<string, string> = {};
  let currentHeader = '';
  for (const line of headerText.split(/\r?\n/)) {
    if (/^\s/.test(line) && currentHeader) {
      headers[currentHeader] = `${headers[currentHeader]} ${line.trim()}`;
      continue;
    }
    const match = line.match(/^([^:\s]+):\s*(.*)$/);
    if (!match) continue;
    currentHeader = match[1].toLowerCase();
    headers[currentHeader] = match[2];
  }

  return Object.keys(headers).length > 0
    ? { headers, body: raw.slice(separator.index + separator[0].length) }
    : { headers: {}, body: raw };
}

function mimeBoundary(contentType: string): string | undefined {
  const match = contentType.match(/boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  return match?.[1] || match?.[2];
}

function collectMimeTextParts(raw: string, parts: MimePart[]): void {
  const part = parseMimePart(raw);
  const contentType = part.headers['content-type'] || '';
  if (/^multipart\//i.test(contentType)) {
    const boundary = mimeBoundary(contentType);
    if (!boundary) return;
    for (const segment of part.body.split(`--${boundary}`)) {
      const child = segment.replace(/^\r?\n/, '');
      if (!child || child.startsWith('--')) continue;
      collectMimeTextParts(child, parts);
    }
    return;
  }
  if (/^text\/(?:plain|html)\b/i.test(contentType)) parts.push(part);
}

function mimeCharset(contentType: string): string {
  const match = contentType.match(/charset\s*=\s*(?:"([^"]+)"|([^;\s]+))/i);
  const charset = (match?.[1] || match?.[2] || 'utf-8').trim().toLowerCase();
  return /^(?:gbk|gb2312|gb18030|cp936)$/.test(charset) ? 'gb18030' : charset;
}

function decodeMimeBytes(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(charset, { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return '';
  }
}

function decodeQuotedPrintable(value: string, charset: string): string {
  const withoutSoftBreaks = value.replace(/=[\r\n]+/g, '');
  const bytes: number[] = [];
  for (let index = 0; index < withoutSoftBreaks.length;) {
    const encoded = withoutSoftBreaks.slice(index).match(/^=([0-9a-f]{2})/i);
    if (encoded) {
      bytes.push(Number.parseInt(encoded[1], 16));
      index += 3;
    } else {
      const character = withoutSoftBreaks[index];
      bytes.push(...Buffer.from(character));
      index += 1;
    }
  }
  return decodeMimeBytes(Buffer.from(bytes), charset);
}

function decodeMimeBody(value: string, transferEncoding: string, charset: string): string {
  if (/quoted-printable/i.test(transferEncoding)) return decodeQuotedPrintable(value, charset);
  if (!/base64/i.test(transferEncoding)) return value;

  const compact = value.replace(/\s+/g, '');
  if (!compact || compact.length % 4 === 1 || !/^[a-z0-9+/]*={0,2}$/i.test(compact)) return '';
  return decodeMimeBytes(Buffer.from(compact, 'base64'), charset);
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"',
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    const codePoint = name.toLowerCase().startsWith('#x')
      ? Number.parseInt(name.slice(2), 16)
      : name.startsWith('#') ? Number.parseInt(name.slice(1), 10) : undefined;
    if (codePoint !== undefined && Number.isSafeInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10FFFF) {
      return String.fromCodePoint(codePoint);
    }
    return named[name.toLowerCase()] ?? entity;
  });
}

function visibleMimeText(value: string, contentType: string): string {
  const withoutMarkup = /^text\/html\b/i.test(contentType)
    ? value
      .replace(/<\s*(?:script|style)[^>]*>[\s\S]*?<\s*\/\s*(?:script|style)\s*>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
    : value;
  return stripMailBodyPlaceholders(decodeHtmlEntities(withoutMarkup)).replace(/\s+/g, ' ').trim();
}

function looksLikeMimeNoise(value: string): boolean {
  if (/^(?:content-(?:type|transfer-encoding|disposition)|mime-version|boundary):/im.test(value)) return true;
  const compact = value.replace(/\s+/g, '');
  if (compact.length < 8 || !/^[a-z0-9+/]+={0,2}$/i.test(compact)) return false;
  return compact.includes('=') || (compact.length >= 32 && /[0-9+/]/.test(compact));
}

function extractMailSourceText(source: string): string {
  const textParts: MimePart[] = [];
  collectMimeTextParts(source, textParts);
  const orderedParts = [
    ...textParts.filter((part) => /^text\/plain\b/i.test(part.headers['content-type'] || '')),
    ...textParts.filter((part) => /^text\/html\b/i.test(part.headers['content-type'] || '')),
  ];

  for (const part of orderedParts) {
    const decoded = decodeMimeBody(
      part.body,
      part.headers['content-transfer-encoding'] || '',
      mimeCharset(part.headers['content-type'] || ''),
    );
    const visible = visibleMimeText(decoded, part.headers['content-type'] || '');
    if (visible && !looksLikeMimeNoise(visible)) return visible.slice(0, MAX_EXTRACTED_MAIL_BODY_LENGTH);
  }

  const root = parseMimePart(source);
  if (Object.keys(root.headers).length > 0) return '';
  const visible = visibleMimeText(source, 'text/plain');
  return visible && !looksLikeMimeNoise(visible)
    ? visible.slice(0, MAX_EXTRACTED_MAIL_BODY_LENGTH)
    : '';
}

function emptyMailBodyNotice(attachmentCount: number, attachments: string[]): string {
  const copy = getHostConnectorCopy(getHostUiLocale()).mail.read;
  if (attachmentCount <= 0 && attachments.length === 0) return copy.emptyBody;
  const count = attachmentCount > 0 ? attachmentCount : attachments.length;
  const names = attachments.length > 0 ? ` (${attachments.join(', ')})` : '';
  return `${copy.emptyBody} ${copy.attachments(count)}${names}`;
}

async function readMessageSource(
  mailboxName: string,
  accountName: string,
  messageId: number,
): Promise<string> {
  const lines = [
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
  ];
  if (accountName) {
    lines.push(`set targetMailbox to mailbox "${escapeAppleScriptString(mailboxName)}" of account "${escapeAppleScriptString(accountName)}"`);
  } else {
    lines.push(`set targetMailbox to mailbox "${escapeAppleScriptString(mailboxName)}"`);
  }
  lines.push(
    `set msgRef to first message of targetMailbox whose id is ${Math.floor(messageId)}`,
    'return source of msgRef',
    'end tell',
  );
  try {
    return await runMailScript(lines);
  } catch (error) {
    if (error instanceof AwaitingAutomationPermission) throw error;
    logger.warn('Mail source fallback failed', {
      mailbox: mailboxName,
      account: accountName,
      messageId,
      reason: isAppleScriptFailure(error)
        ? describeAppleScriptFailure('Mail', error).code
        : 'unexpected_error',
      detail: appleScriptFailureLogDetail(error),
    });
    return '';
  }
}

async function listAccounts(): Promise<MailAccountItem[]> {
  const output = await runMailScript([
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
    'set outputLines to {}',
    'repeat with acc in every account',
    'set end of outputLines to my sanitizeText(name of acc)',
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell',
  ]);

  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
}

async function probeMailAccess(): Promise<MailAccountItem[]> {
  if (process.platform !== 'darwin') {
    mailReadiness = 'unavailable';
    mailProbeCheckedAt = Date.now();
    mailProbeDetailCode = 'platform_unsupported';
    throw new Error('Mail connector is only available on macOS.');
  }

  const passiveBeforeProbe = await readAutomationAnswer(AUTOMATION_BUNDLE_IDS.mail);
  try {
    const accounts = await listAccounts();
    markMailReadReady(accounts.length === 0);
    return accounts;
  } catch (error) {
    mailReadiness = 'failed';
    mailProbeCheckedAt = Date.now();
    mailProbeDetailCode = probeFailureDetailCode(error, 'Mail');
    mailTimeoutWhileGranted = mailProbeDetailCode === 'timeout' && passiveBeforeProbe === 'granted';
    logger.warn('Mail access probe failed', { detail: appleScriptFailureLogDetail(error) });
    mailProbeErrorCode = mailProbeDetailCode === 'automation_not_authorized' ? 'not_authorized' : undefined;
    throw error;
  }
}

async function listMailboxes(payload: Record<string, unknown>): Promise<MailboxItem[]> {
  const accountName = typeof payload.account === 'string' ? payload.account.trim() : '';
  const lines = [
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
    'set outputLines to {}',
  ];

  if (accountName) {
    lines.push(`set targetAccounts to {account "${escapeAppleScriptString(accountName)}"}`);
  } else {
    lines.push('set targetAccounts to every account');
  }

  lines.push(
    'repeat with acc in targetAccounts',
    'repeat with box in every mailbox of acc',
    'set end of outputLines to (my sanitizeText(name of acc)) & "|" & (my sanitizeText(name of box))',
    'end repeat',
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell'
  );

  const output = await runMailScript(lines);
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [account, name] = parseLine(line);
      return { account, name };
    });
}

// The one script site for reading a mailbox's message list. list_messages reads rows; the
// wake snapshot reads only the count and stable IDs of the same mailbox, never a sync.
async function readMailboxList(mailboxName: string, accountName: string, body: string[]): Promise<string> {
  const lines = [
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
  ];

  if (accountName) {
    lines.push(`set targetMailbox to mailbox "${escapeAppleScriptString(mailboxName)}" of account "${escapeAppleScriptString(accountName)}"`);
  } else {
    lines.push(`set targetMailbox to mailbox "${escapeAppleScriptString(mailboxName)}"`);
  }

  lines.push(...body, 'end tell');
  const output = await runMailScript(lines);
  return output;
}

async function listMessages(payload: Record<string, unknown>): Promise<MailMessageSummary[]> {
  const mailboxName = typeof payload.mailbox === 'string' ? payload.mailbox.trim() : '';
  const accountName = typeof payload.account === 'string' ? payload.account.trim() : '';
  const query = typeof payload.query === 'string' ? payload.query.trim().toLowerCase() : '';
  const limit = typeof payload.limit === 'number' ? payload.limit : 10;
  const scanLimit = typeof payload.scan_limit === 'number'
    ? payload.scan_limit
    : Math.max(limit * (query ? 10 : 2), 25);

  if (!mailboxName) {
    throw new Error('mailbox is required for list_messages');
  }

  const output = await readMailboxList(mailboxName, accountName, [
    'set msgRefs to messages of targetMailbox',
    'set msgCount to count of msgRefs',
    'set outputLines to {}',
    `set scanLimit to ${Math.max(1, Math.floor(scanLimit))}`,
    'repeat with idx from 1 to msgCount',
    'if idx > scanLimit then exit repeat',
    'set msgRef to item idx of msgRefs',
    'set msgLine to (id of msgRef as text) & "|" & (my sanitizeText(subject of msgRef)) & "|" & (my sanitizeText(sender of msgRef)) & "|" & (my isoDateText(date received of msgRef)) & "|" & (read status of msgRef as text)',
    'set end of outputLines to msgLine',
    'end repeat',
    'return my joinLines(outputLines)',
  ]);
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [idRaw, subject, sender, receivedRaw, readRaw] = parseLine(line);
      return {
        id: Number(idRaw),
        account: accountName || undefined,
        mailbox: mailboxName,
        subject,
        sender,
        receivedAtMs: parseAppleScriptDate(receivedRaw),
        read: readRaw === 'true',
      } satisfies MailMessageSummary;
    })
    .filter((item) => !query || item.subject.toLowerCase().includes(query) || item.sender.toLowerCase().includes(query))
    .slice(0, limit);
}

async function readMessage(payload: Record<string, unknown>): Promise<MailMessageDetail> {
  const mailboxName = typeof payload.mailbox === 'string' ? payload.mailbox.trim() : '';
  const accountName = typeof payload.account === 'string' ? payload.account.trim() : '';
  const messageId = typeof payload.message_id === 'number' ? payload.message_id : NaN;

  if (!mailboxName) {
    throw new Error('mailbox is required for read_message');
  }
  if (!Number.isFinite(messageId)) {
    throw new Error('message_id is required for read_message');
  }

  const lines = [
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
  ];

  if (accountName) {
    lines.push(`set targetMailbox to mailbox "${escapeAppleScriptString(mailboxName)}" of account "${escapeAppleScriptString(accountName)}"`);
  } else {
    lines.push(`set targetMailbox to mailbox "${escapeAppleScriptString(mailboxName)}"`);
  }

  lines.push(
    `set msgRef to first message of targetMailbox whose id is ${Math.floor(messageId)}`,
    'set attachmentNames to {}',
    'try',
    'repeat with attachmentItem in mail attachments of msgRef',
    'set end of attachmentNames to my sanitizeText(name of attachmentItem)',
    'end repeat',
    'end try',
    'set {oldTID, AppleScript\'s text item delimiters} to {AppleScript\'s text item delimiters, "; "}',
    'set attachmentText to attachmentNames as text',
    'set AppleScript\'s text item delimiters to oldTID',
    'return (id of msgRef as text) & "|" & (my sanitizeText(subject of msgRef)) & "|" & (my sanitizeText(sender of msgRef)) & "|" & (my isoDateText(date received of msgRef)) & "|" & (read status of msgRef as text) & "|" & (my sanitizeText(content of msgRef)) & "|" & (count of attachmentNames as text) & "|" & (my sanitizeText(attachmentText))',
    'end tell'
  );

  const output = await runMailScript(lines);
  const [idRaw, subject, sender, receivedRaw, readRaw, content, attachmentCountRaw, attachmentNamesRaw] = parseLine(output);
  const attachmentCount = Number(attachmentCountRaw);
  const attachments = parseAttachmentNames(attachmentNamesRaw || '');
  const parsedAttachmentCount = Number.isFinite(attachmentCount) ? attachmentCount : attachments.length;
  let body = stripMailBodyPlaceholders(content);
  if (!hasVisibleMailBodyText(body)) {
    const source = await readMessageSource(mailboxName, accountName, messageId);
    body = extractMailSourceText(source) || emptyMailBodyNotice(parsedAttachmentCount, attachments);
  }
  return {
    id: Number(idRaw),
    account: accountName || undefined,
    mailbox: mailboxName,
    subject,
    sender,
    receivedAtMs: parseAppleScriptDate(receivedRaw),
    read: readRaw === 'true',
    content: body,
    attachmentCount: parsedAttachmentCount,
    attachments,
  };
}

async function draftMessage(payload: Record<string, unknown>): Promise<MailDraftItem> {
  const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  const content = typeof payload.content === 'string' ? payload.content : '';
  const to = normalizeAddressList(payload.to);
  const cc = normalizeAddressList(payload.cc);
  const bcc = normalizeAddressList(payload.bcc);
  const attachments = normalizeAttachmentList(payload.attachments)
    .filter((item) => fs.existsSync(item));

  if (!subject) {
    throw new Error('subject is required for draft_message');
  }
  if (to.length === 0) {
    throw new Error('to is required for draft_message');
  }

  const lines = [
    ...sharedAppleScriptHandlers(),
    `set toAddresses to ${appleScriptAddressList(to)}`,
    `set ccAddresses to ${appleScriptAddressList(cc)}`,
    `set bccAddresses to ${appleScriptAddressList(bcc)}`,
    `set attachmentPaths to ${appleScriptAddressList(attachments)}`,
    'tell application "Mail"',
    `set newMessage to make new outgoing message with properties {visible:false, subject:"${escapeAppleScriptString(subject)}", content:"${escapeAppleScriptString(content)}"}`,
    'tell newMessage',
    'repeat with addr in toAddresses',
    'make new to recipient at end of to recipients with properties {address:addr}',
    'end repeat',
    'repeat with addr in ccAddresses',
    'make new cc recipient at end of cc recipients with properties {address:addr}',
    'end repeat',
    'repeat with addr in bccAddresses',
    'make new bcc recipient at end of bcc recipients with properties {address:addr}',
    'end repeat',
    'repeat with attachmentPath in attachmentPaths',
    'make new attachment with properties {file name:(POSIX file attachmentPath as alias)} at after the last paragraph',
    'end repeat',
    'save',
    'end tell',
    'return my sanitizeText(subject of newMessage)',
    'end tell',
  ];

  const output = await runMailScript(lines, {
    write: true,
    timeoutMs: MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS,
  });
  return {
    subject: output || subject,
    to,
    cc,
    bcc,
    attachments,
    saved: true,
  };
}

export function isReadableMailAttachment(file: string): boolean {
  if (!isAbsolute(file)) return false;
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export class MailSendFailure extends Error {
  static unavailable(prefix: string, names: string[]) {
    const displayNames = names.map(name => basename(name.trim()));
    return new MailSendFailure('MAIL_ATTACHMENT_UNAVAILABLE', prefix + names.join(', '), prefix + displayNames.join(', '));
  }

  constructor(
    readonly code: 'MAIL_ATTACHMENT_UNAVAILABLE' | 'MAIL_SEND_REFUSED' | 'MAIL_SEND_UNKNOWN',
    message: string,
    readonly userMessage = message,
  ) {
    super(message);
  }
}

async function sendMessage(payload: Record<string, unknown>): Promise<MailSentItem> {
  const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  const content = typeof payload.content === 'string' ? payload.content : '';
  const to = normalizeAddressList(payload.to);
  const cc = normalizeAddressList(payload.cc);
  const bcc = normalizeAddressList(payload.bcc);
  const attachments = normalizeAttachmentList(payload.attachments);
  const copy = mailHandoff[getHostUiLocale()];
  const missing = attachments.filter(file => !isReadableMailAttachment(file));
  if (missing.length) throw MailSendFailure.unavailable(copy.missing, missing);

  if (!subject) {
    throw new Error('subject is required for send_message');
  }
  if (to.length === 0) {
    throw new Error('to is required for send_message');
  }

  await runMailScript([
    ...sharedAppleScriptHandlers(),
    `set toAddresses to ${appleScriptAddressList(to)}`,
    `set ccAddresses to ${appleScriptAddressList(cc)}`,
    `set bccAddresses to ${appleScriptAddressList(bcc)}`,
    `set attachmentPaths to ${appleScriptAddressList(attachments)}`,
    'tell application "Mail"',
    `set newMessage to make new outgoing message with properties {visible:false, subject:"${escapeAppleScriptString(subject)}", content:"${escapeAppleScriptString(content)}"}`,
    'tell newMessage',
    'repeat with addr in toAddresses',
    'make new to recipient at end of to recipients with properties {address:addr}',
    'end repeat',
    'repeat with addr in ccAddresses',
    'make new cc recipient at end of cc recipients with properties {address:addr}',
    'end repeat',
    'repeat with addr in bccAddresses',
    'make new bcc recipient at end of bcc recipients with properties {address:addr}',
    'end repeat',
    'repeat with attachmentPath in attachmentPaths',
    'make new attachment with properties {file name:(POSIX file attachmentPath as alias)} at after the last paragraph',
    'end repeat',
    'return (send newMessage)',
    'end tell',
    'end tell',
  ], {
    write: true,
    timeoutMs: MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS,
  }).then(outcome => {
    if (outcome === 'false') throw new MailSendFailure('MAIL_SEND_REFUSED', copy.refused);
    if (outcome !== 'true') throw new MailSendFailure('MAIL_SEND_UNKNOWN', copy.unknown);
  });

  return {
    subject,
    to,
    cc,
    bcc,
    attachments,
    saved: false,
    sent: false,
    deliveryState: 'handed_off',
  };
}

export const mailConnector: Connector = {
  id: 'mail',
  label: 'Mail',
  capabilities: ['get_status', 'list_accounts', 'list_mailboxes', 'list_messages', 'read_message', 'draft_message', 'send_message'],
  async readWakeSnapshot(account) {
    if (!account?.trim()) throw new Error('mail_account_required');
    // Read only stable IDs. A concurrent arrival/removal or short output must
    // not let a prefix become the next checkpoint. Never request a sync here.
    const output = await readMailboxList('INBOX', account, [
      'set msgCount to count of messages of targetMailbox',
      'set msgIds to id of every message of targetMailbox',
      'return (msgCount as text) & linefeed & (my joinLines(msgIds))',
    ]);
    const [count, ...rows] = output.split(/\r?\n/);
    if (!/^\d+$/.test(count)) throw new Error('mail_count_missing');
    return { total: Number(count), ids: rows.map(Number) };
  },
  getCachedStatus(): ConnectorStatus {
    return buildMailStatus(this.capabilities);
  },
  async getStatus(): Promise<ConnectorStatus> {
    if (process.platform === 'darwin') await syncMailPassiveAuthorization();
    return buildMailStatus(this.capabilities);
  },
  async execute(action: string, payload: Record<string, unknown>): Promise<ConnectorExecutionResult> {
    const summary = getHostConnectorCopy(getHostUiLocale()).mail.summary;
    switch (action) {
      case 'get_status':
        return { data: await this.getStatus() };
      case 'probe_access': {
        const accounts = await probeMailAccess();
        return {
          data: await this.getStatus(),
          summary: summary.access(accounts.length, false),
        };
      }
      case 'repair_permissions': {
        resetMailConnectorReadiness();
        const accounts = await probeMailAccess();
        return {
          data: await this.getStatus(),
          summary: summary.access(accounts.length, true),
        };
      }
      case 'disconnect':
      case 'remove':
        resetMailConnectorReadiness();
        return {
          data: await this.getStatus(),
          summary: summary[action],
        };
      case 'list_accounts': {
        const accounts = await listAccounts();
        markMailReadReady(accounts.length === 0);
        return {
          data: accounts,
          summary: summary.accounts(accounts.length),
        };
      }
      case 'list_mailboxes': {
        const mailboxes = await listMailboxes(payload);
        markMailReadReady();
        return {
          data: mailboxes,
          summary: summary.collections(mailboxes.length),
        };
      }
      // Host-only refresh used by the mail tool before list_messages (not a capability the model sees).
      case 'sync_before_read': {
        const account = typeof payload.account === 'string' ? payload.account : undefined;
        // Refresh normally degrades to a stale read. An unanswered dialog must stop this action.
        let awaiting: AwaitingAutomationPermission | undefined;
        const data = await syncMailAccountsBeforeRead(account, (lines, options) =>
          runMailScript(lines, options).catch((error: unknown) => {
            if (error instanceof AwaitingAutomationPermission) awaiting = error;
            throw error;
          }));
        if (awaiting) throw awaiting;
        return { data };
      }
      case 'list_messages': {
        const messages = await listMessages(payload);
        markMailReadReady();
        return {
          data: messages,
          summary: summary.items(messages.length),
        };
      }
      case 'read_message': {
        const message = await readMessage(payload);
        markMailReadReady();
        return {
          data: message,
          summary: summary.detail(message.subject),
        };
      }
      case 'draft_message': {
        const draft = await draftMessage(payload);
        const { separator, mail: copy } = getHostConnectorCopy(getHostUiLocale());
        return {
          data: draft,
          summary: `${copy.drafted}${separator}${draft.subject}`,
        };
      }
      case 'send_message': {
        const message = await sendMessage(payload);
        const locale = getHostUiLocale();
        return {
          data: message,
          summary: `${mailHandoff[locale].summary}${getHostConnectorCopy(locale).separator}${message.subject}`,
        };
      }
      default:
        throw new Error(`Unsupported mail action: ${action}`);
    }
  },
};
