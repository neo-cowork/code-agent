// ============================================================================
// Mail (P0-6.3 Batch 4 — connectors: native ToolModule rewrite)
//
// 旧版: src/host/tools/connectors/mail.ts (legacy Tool + wrapLegacyTool)
// 改造点：
// - 4 参数签名 (args, ctx, canUseTool, onProgress)
// - inline canUseTool 闸门 + onProgress 事件
// - 走 ctx.logger
// - connector 不可达 → NOT_INITIALIZED（legacy 原本 success:false + error string）
// - 行为保真：action 分发、输出格式化、中文文案完全保留
// ============================================================================

import { getHostConnectorCopy } from '../../../../shared/i18n/hostConnectorCopy';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { getConnectorRegistry } from '../../../connectors';
import type { Connector } from '../../../connectors/base';
import type { MailSyncResult } from '../../../connectors/native/mailSync';
import { isMailGrantWithheld } from '../../../connectors/native/mail';
import {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  isAppleScriptFailure,
} from '../../../connectors/native/osascript';
import { AwaitingAutomationPermission } from '../../../connectors/native/appleScriptFailure';
import { createVirtualArtifact } from '../../artifacts/artifactMeta';
import { mailSchema as schema } from './mail.schema';
import { formatConnectorStatus, formatConnectorUnavailableMessage } from './connectorStatusText';
import type { NativeConnectorDetailCode } from '../../../../shared/ipc/types';
import { formatConnectorTime } from './connectorTime';
import {
  MAILBOX_ATTACHMENT_MAX_BYTES,
  MAILBOX_INBOX,
  MAILBOX_QUERY_SCAN,
  MAILBOX_TEXT_MAX_BYTES,
} from '../../../../shared/constants';
import {
  accountNotConnected,
  chooseMailRoute,
  mailboxAttachmentDir,
  mailboxFailure,
  readDirectMailbox,
  sameMailbox,
} from './mailboxRoute';

type MailAction = 'get_status' | 'list_accounts' | 'list_mailboxes' | 'list_messages' | 'read_message';
const pendingAccessProbes = new WeakMap<Connector, Promise<unknown>>();

function mailCopy() {
  const { mail, separator } = getHostConnectorCopy(getHostUiLocale());
  return { ...mail.read, separator };
}

type MailCopy = ReturnType<typeof mailCopy>;

function formatDetail(copy: MailCopy, id: number, subject: string, sender: string, received: string,
  seen: boolean, count: number, names: string[], body: string, notices = ''): string {
  const sep = copy.separator;
  const attachments = count ? `\n${copy.attachments(count)}${names.length ? ` (${names.join(', ')})` : ''}` : '';
  return [
    `${copy.message} #${id}`,
    `${copy.subject}${sep}${subject}`,
    `${copy.sender}${sep}${sender}`,
    `${copy.time}${sep}${received}`,
    `${copy.state}${sep}${seen ? copy.seen : copy.unseen}${attachments}${notices}`,
    '',
    `${copy.body}${sep.trimEnd()}`,
    body,
  ].join('\n');
}

function formatMessage(copy: MailCopy, item: {
  id: number;
  account?: string;
  mailbox?: string;
  subject: string;
  sender: string;
  receivedAtMs: number | null;
  read: boolean;
}): string {
  const received = item.receivedAtMs ? formatConnectorTime(item.receivedAtMs) : copy.unknownTime;
  const scope = [item.account, item.mailbox].filter(Boolean).join(' / ');
  return `- #${item.id} ${item.subject}\n  ${scope || 'Mail'} | ${item.sender} | ${received} | ${item.read ? copy.seen : copy.unseen}`;
}

function buildMailMeta(
  ctx: ToolContext,
  action: string,
  output: string,
  metadata: Record<string, unknown>,
  modelGuidance?: string,
): Record<string, unknown> {
  const copy = mailCopy();
  const names: Record<MailAction, string> = {
    get_status: copy.status,
    list_accounts: copy.accounts,
    list_mailboxes: copy.collections,
    list_messages: copy.items,
    read_message: `${copy.message} #${metadata.id}`,
  };
  return {
    action,
    connector: 'mail',
    ...metadata,
    ...(modelGuidance ? { modelGuidance } : {}),
    artifact: createVirtualArtifact({
      sourceTool: schema.name,
      kind: 'text',
      sessionId: ctx.sessionId,
      name: names[action as MailAction],
      mimeType: 'text/markdown',
      contentLength: output.length,
      preview: output.slice(0, 500),
      metadata: {
        connector: 'mail',
        action,
        ...metadata,
      },
    }),
  };
}

function listAccountResult(
  ctx: ToolContext,
  action: string,
  accounts: Array<{ name: string }>,
): ToolResult<string> {
  const copy = mailCopy();
  const output = accounts.length > 0
    ? `${copy.accounts} (${accounts.length})${copy.separator.trimEnd()}\n- ${accounts.map((account) => account.name).join('\n- ')}`
    : copy.emptyAccounts;
  return {
    ok: true,
    output,
    meta: buildMailMeta(ctx, action, output, { count: accounts.length, accounts }),
  };
}

function mailboxListResult(
  ctx: ToolContext,
  action: string,
  mailboxes: Array<{ account: string; name: string }>,
): ToolResult<string> {
  const copy = mailCopy();
  const output = mailboxes.length > 0
    ? `${copy.collections} (${mailboxes.length})${copy.separator.trimEnd()}\n${mailboxes.map((box) => `- [${box.account}] ${box.name}`).join('\n')}`
    : copy.emptyCollections;
  return {
    ok: true,
    output,
    meta: buildMailMeta(ctx, action, output, { count: mailboxes.length, mailboxes }),
  };
}

const BYTES_PER_MB = 1024 * 1024;

/** Whole tenths of a megabyte, rounded down: an "at least" size must never be overstated. */
function megabytesAtLeast(bytes: number): number {
  return Math.floor((bytes / BYTES_PER_MB) * 10) / 10;
}

function megabyteText(megabytes: number): string {
  return megabytes.toFixed(1).replace(/\.0$/, '');
}

function skippedLine(item: { name: string; reason: string; atLeastBytes?: number }): string {
  const limit = megabyteText(megabytesAtLeast(MAILBOX_ATTACHMENT_MAX_BYTES));
  if (item.reason === 'attachments_total_too_large') {
    return `Attachment ${item.name} skipped: together with the attachments before it, this message's attachments would pass the ${limit} MB limit; it was not saved.`;
  }
  if (item.reason !== 'attachment_too_large') {
    return `Attachment ${item.name} skipped: the mail server did not return it.`;
  }
  // The size is shown only when it is known to be over the limit by at least a tenth of a megabyte.
  const known = item.atLeastBytes === undefined ? 0 : megabytesAtLeast(item.atLeastBytes);
  const size = known > megabytesAtLeast(MAILBOX_ATTACHMENT_MAX_BYTES) ? ` (at least ${megabyteText(known)} MB)` : '';
  return `Attachment ${item.name} skipped: larger than the ${limit} MB limit${size}; it was not saved.`;
}

/** Says how far back a query looked, so an empty page is not read as "the mailbox has none". */
function queryScanText(query: string, scanned: number, total: number, sinceUid: number | undefined, found: number): string {
  const range = sinceUid === undefined ? '' : ` above UID ${sinceUid}`;
  const head = found > 0
    ? `Matches for "${query}" in subject or sender, from the ${scanned} newest messages scanned${range} (inbox has ${total}).`
    : `No message matching "${query}" in subject or sender was found in the ${scanned} newest messages scanned${range} (inbox has ${total}).`;
  if (scanned >= total && sinceUid === undefined) return head;
  return `${head} Older messages were not scanned, so the mailbox may still have such mail; pass a larger scan_limit (up to ${MAILBOX_QUERY_SCAN.maximum})${sinceUid === undefined ? '' : ' without since_uid'} to look further back.`;
}

function isMailSyncResult(value: unknown): value is MailSyncResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return typeof result.ok === 'boolean' && Array.isArray(result.accounts)
    && Array.isArray(result.failures) && typeof result.reused === 'boolean';
}

/**
 * Mac Mail lists only the copy saved on this Mac: refresh the account(s) first. Only this tool syncs;
 * the mail trigger poller and the workspace index call list_messages on the connector without it.
 * Any failure comes back as ok:false so the list is marked as possibly out of date.
 */
async function syncBeforeList(connector: Connector, args: Record<string, unknown>, ctx: ToolContext): Promise<MailSyncResult> {
  const account = typeof args.account === 'string' ? args.account.trim() : '';
  try {
    const result = await connector.execute('sync_before_read', account ? { account } : {});
    if (isMailSyncResult(result.data)) return result.data;
    ctx.logger.warn('mail sync before read returned no result', { connector: 'mail' });
  } catch (error) {
    if (error instanceof AwaitingAutomationPermission) throw error;
    ctx.logger.warn('mail sync before read failed', { connector: 'mail', detail: appleScriptFailureLogDetail(error) });
  }
  return { ok: false, accounts: [], failures: [{ account, reason: 'script_error' }], reused: false };
}

const UNCONFIRMED_LIST_ADVICE = 'Treat everything in this list as unconfirmed: do not put any of these messages under must-do-today and do not tell the user to act on them today. Describe each one as what the email says (for example: "the email says the contract must be signed by 11:00 today") and ask the user to check that it is still in the mailbox before acting.';

function staleListNotice(account: unknown, sync: MailSyncResult): string {
  const named = typeof account === 'string' && account.trim()
    ? [account.trim()]
    : [...new Set(sync.failures.map((failure) => failure.account).filter(Boolean))];
  const target = named.length === 0
    ? 'the mail accounts'
    : `the account${named.length > 1 ? 's' : ''} ${named.map((name) => `"${name}"`).join(', ')}`;
  const newest = sync.failures.every((failure) => failure.reason === 'stale')
    ? sync.failures.map((failure) => failure.inboxNewestAt).filter(Boolean).sort().at(-1)
    : undefined;
  if (newest) {
    return `The newest message in the inbox of ${target} on this Mac arrived at ${newest}, over a day ago, so Mail may not have synced with the server: the list below may be out of date, and mail already moved or deleted elsewhere can still appear here. ${UNCONFIRMED_LIST_ADVICE}`;
  }
  if (sync.failures.every((failure) => ['stale', 'offline', 'not_fetched'].includes(failure.reason))) {
    return `Mail took the refresh request for ${target}, but did not confirm that it compared the inbox with the mail server while this read waited (Mail may have the account offline), so it is not confirmed that the list below matches the server: mail already moved or deleted elsewhere can still appear here. ${UNCONFIRMED_LIST_ADVICE}`;
  }
  return `Mail could not refresh ${target} from the server before this read, so the list below comes from the copy saved on this Mac and may be out of date: mail already moved or deleted elsewhere can still appear here. ${UNCONFIRMED_LIST_ADVICE}`;
}

async function executeDirectMailbox(
  action: 'list_messages' | 'read_message',
  args: Record<string, unknown>,
  ctx: ToolContext,
  address: string,
  canUseTool: CanUseToolFn,
): Promise<ToolResult<string>> {
  const copy = mailCopy();
  const connector = getConnectorRegistry().get('mailbox');
  if (connector?.id !== 'mailbox') {
    return { ok: false, error: formatConnectorUnavailableMessage('mail', 'read'), code: 'NOT_INITIALIZED' };
  }
  const folder = typeof args.mailbox === 'string' ? args.mailbox.trim() : '';
  if (folder && folder.toUpperCase() !== MAILBOX_INBOX) {
    return {
      ok: false,
      error: `The directly connected mailbox ${address} can only be read from INBOX. Folder "${folder}" is not supported; omit mailbox or pass INBOX.`,
      code: 'MAILBOX_FOLDER_UNSUPPORTED',
    };
  }
  try {
    if (action === 'list_messages') {
      const query = typeof args.query === 'string' ? args.query.trim() : '';
      const result = await connector.execute('list_messages', {
        limit: args.limit,
        uidValidity: args.uid_validity,
        sinceUid: args.since_uid,
        query,
        scanLimit: args.scan_limit,
      });
      const data = result.data as {
        uidValidity?: number;
        uidValidityChanged?: boolean;
        total: number;
        scanned: number;
        messages: Array<{
          uid: number;
          subject: string;
          from: string;
          dateMs: number | null;
          seen: boolean;
        }>;
      };
      const messages = data.messages.map((item) => ({
        id: item.uid,
        account: address,
        mailbox: MAILBOX_INBOX,
        subject: item.subject,
        sender: item.from,
        receivedAtMs: item.dateMs,
        read: item.seen,
      }));
      const validity = data.uidValidity;
      const highest = messages.reduce((max, item) => Math.max(max, item.id), 0);
      const guide = highest > 0
        ? `UIDVALIDITY ${validity}. To list only newer mail next time, pass uid_validity ${validity} and since_uid ${highest}.\n`
        : `UIDVALIDITY ${validity}.\n`;
      const notice = data.uidValidityChanged
        ? `${copy.refreshed(validity)}\n`
        : '';
      const scanned = data.scanned;
      const total = data.total;
      const sinceUid = typeof args.since_uid === 'number' && !data.uidValidityChanged ? args.since_uid : undefined;
      const scope = query ? queryScanText(query, scanned, total, sinceUid, messages.length) : '';
      const output = messages.length > 0
        ? `${notice}${guide}${scope ? `${scope}\n` : ''}${copy.items} (${messages.length})${copy.separator.trimEnd()}\n${messages.map(item => formatMessage(copy, item)).join('\n')}`
        : `${notice}${guide}${scope || copy.emptyItems}`;
      return {
        ok: true,
        output,
        meta: buildMailMeta(ctx, action, output, {
          connector: 'mailbox',
          account: address,
          count: messages.length,
          messages,
          uidValidity: data.uidValidity,
          uidValidityChanged: data.uidValidityChanged === true,
          ...(query ? { query, scanned, inboxCount: total } : {}),
        }),
      };
    }

    const uid = args.message_id;
    if (typeof uid !== 'number' || !Number.isInteger(uid) || uid <= 0) {
      return { ok: false, error: 'message_id must be a positive number', code: 'INVALID_ARGS' };
    }
    const attachmentDir = mailboxAttachmentDir(ctx.workingDir, uid);
    const preview = await connector.execute('read_message', { uid, attachmentDir, saveAttachments: false });
    let message = preview.data as {
      uid: number;
      subject: string;
      from: string;
      dateMs: number | null;
      seen: boolean;
      messageBytes: number | null;
      text: string;
      textTruncated: boolean;
      attachments: Array<{ name: string; path: string }>;
      skipped: Array<{ name: string; reason: string; atLeastBytes?: number }>;
    };
    let saved = false;
    let saveFailure: ReturnType<typeof mailboxFailure> | null = null;
    if (message.attachments.length > 0) {
      const permit = await canUseTool(
        schema.name,
        { action: 'read_message', account: address, message_id: uid },
        'Save mail attachments into the task folder',
        {
          sessionId: ctx.sessionId,
          forceConfirm: true,
          type: 'file_write',
          tool: schema.name,
          reason: 'Attachments from this message are written into the task folder.',
          details: { path: attachmentDir },
        },
      );
      if (permit.allow) {
        try {
          const savedResult = await connector.execute('read_message', { uid, attachmentDir });
          message = savedResult.data as typeof message;
          saved = true;
        } catch (error) {
          // The message was read; only saving failed (nothing is left half saved), so say that
          // instead of failing the whole read.
          saveFailure = mailboxFailure(error, 'read', uid);
          ctx.logger.warn('mailbox attachment save failed', { connector: 'mailbox', code: saveFailure.code });
        }
      }
    }
    const received = message.dateMs ? formatConnectorTime(message.dateMs) : copy.unknownTime;
    const names = message.attachments.map((item) => item.name);
    const skipped = message.skipped;
    const notSaved = names.length > 0 && !saved
      ? saveFailure
        ? `\nAttachments were not saved: ${saveFailure.text.charAt(0).toLowerCase()}${saveFailure.text.slice(1)}`
        : '\nAttachments were not saved into the task folder because writing was not approved.'
      : '';
    const skippedText = skipped.map((item) => `\n${skippedLine(item)}`).join('');
    const cut = message.textTruncated
      ? `\n[Only the first ${megabyteText(megabytesAtLeast(MAILBOX_TEXT_MAX_BYTES))} MB of the message text was read.]`
      : '';
    const output = formatDetail(copy, message.uid, message.subject, message.from, received,
      message.seen, names.length, names, message.text + cut, skippedText + notSaved);
    return {
      ok: true,
      output,
      meta: buildMailMeta(ctx, action, output, {
        connector: 'mailbox',
        id: message.uid,
        subject: message.subject,
        sender: message.from,
        account: address,
        mailbox: MAILBOX_INBOX,
        receivedAtMs: message.dateMs,
        read: message.seen,
        messageBytes: message.messageBytes,
        attachmentCount: names.length,
        attachments: names,
        skipped,
        ...(message.textTruncated ? { textTruncated: true } : {}),
        ...(saved && names.length > 0
          ? { attachmentDir }
          : names.length > 0 ? { attachmentsSaved: false, ...(saveFailure ? { saveFailure: saveFailure.code } : {}) } : {}),
      }),
    };
  } catch (error) {
    const failure = mailboxFailure(error, 'read', typeof args.message_id === 'number' ? args.message_id : undefined);
    ctx.logger.warn('mailbox read failed', { connector: 'mailbox', code: failure.code });
    return { ok: false, error: failure.text, code: failure.code };
  }
}

async function executeMail(
  args: Record<string, unknown>,
  ctx: ToolContext,
  canUseTool: CanUseToolFn,
  onProgress?: ToolProgressFn,
): Promise<ToolResult<string>> {
  const action = args.action;
  if (typeof action !== 'string') {
    return { ok: false, error: 'action must be a string', code: 'INVALID_ARGS' };
  }
  const allowed: MailAction[] = ['get_status', 'list_accounts', 'list_mailboxes', 'list_messages', 'read_message'];
  if (!allowed.includes(action as MailAction)) {
    return { ok: false, error: `Unsupported mail action: ${action}`, code: 'INVALID_ARGS' };
  }

  const permit = await canUseTool(schema.name, args);
  if (!permit.allow) {
    return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
  }
  if (ctx.abortSignal.aborted) {
    return { ok: false, error: 'aborted', code: 'ABORTED' };
  }

  onProgress?.({ stage: 'starting', detail: schema.name });

  const copy = mailCopy();
  const direct = await readDirectMailbox();
  if (action === 'list_messages' || action === 'read_message' || action === 'list_mailboxes') {
    const route = chooseMailRoute(direct, args.account);
    if (route.kind === 'not_connected') return accountNotConnected(route, 'account');
    if (route.kind === 'direct') {
      if (action === 'list_mailboxes') {
        return mailboxListResult(ctx, action, [{ account: route.address, name: MAILBOX_INBOX }]);
      }
      return executeDirectMailbox(action, args, ctx, route.address, canUseTool);
    }
  }

  const connector = getConnectorRegistry().get('mail');
  if (!connector) {
    if (action === 'list_accounts' && direct) {
      return listAccountResult(ctx, action, [{ name: direct.address }]);
    }
    if (action === 'get_status' && direct) {
      const output = direct.needsReconnect
        ? `Direct mailbox ${direct.address} needs a new authorization code.`
        : `Direct mailbox ${direct.address} is connected. Pass that address as account to list or read messages.`;
      return {
        ok: true,
        output,
        meta: buildMailMeta(ctx, action, output, { account: direct.address, connector: 'mailbox' }),
      };
    }
    if (action === 'get_status') {
      const status = {
        connected: false,
        detail: 'Mail connector is not configured in this runtime.',
        capabilities: [] as string[],
        unavailable: true,
      };
      const { output, guidance } = formatConnectorStatus('mail', status);
      return {
        ok: true,
        output,
        meta: buildMailMeta(ctx, action, output, { status }, guidance),
      };
    }
    return { ok: false, error: formatConnectorUnavailableMessage('mail', 'read'), code: 'NOT_INITIALIZED' };
  }

  try {
    const mailSync = action === 'list_messages' ? await syncBeforeList(connector, args, ctx) : undefined;
    const result = await connector.execute(action, args);
    ctx.logger.debug('mail', { action });

    if (action === 'get_status') {
      let status = result.data as {
        connected: boolean;
        readiness?: string;
        detail?: string;
        detailCode?: NativeConnectorDetailCode;
        capabilities: string[];
      };
      // Withheld grant uses the same unchecked shape as never-checked. Probing would launch Mail
      // and wait out the permission-dialog budget while the passive reading is still not running.
      if (status.connected === false && status.readiness === 'unchecked' && !isMailGrantWithheld()) {
        let probe = pendingAccessProbes.get(connector);
        if (!probe) {
          ctx.logger.debug('mail', { action: 'probe_access', requestedAction: action });
          probe = connector.execute('probe_access', {}).finally(() => {
            pendingAccessProbes.delete(connector);
          });
          pendingAccessProbes.set(connector, probe);
        }
        await probe;
        if (ctx.abortSignal.aborted) {
          return { ok: false, error: 'aborted', code: 'ABORTED' };
        }
        const refreshed = await connector.execute('get_status', args);
        status = refreshed.data as typeof status;
      }
      const { output, guidance } = formatConnectorStatus('mail', status);
      return {
        ok: true,
        output,
        meta: buildMailMeta(ctx, action, output, { status }, guidance),
      };
    }

    if (action === 'list_accounts') {
      const accounts = result.data as Array<{ name: string }>;
      if (direct && !accounts.some((account) => sameMailbox(direct.address, account.name))) {
        accounts.push({ name: direct.address });
      }
      return listAccountResult(ctx, action, accounts);
    }

    if (action === 'list_mailboxes') {
      const mailboxes = result.data as Array<{ account: string; name: string }>;
      const filtered = typeof args.account === 'string' && args.account.trim().length > 0;
      if (direct && !filtered && !mailboxes.some((box) => sameMailbox(direct.address, box.account))) {
        mailboxes.push({ account: direct.address, name: MAILBOX_INBOX });
      }
      return mailboxListResult(ctx, action, mailboxes);
    }

    if (action === 'list_messages') {
      const messages = result.data as Array<{
        id: number;
        account?: string;
        mailbox?: string;
        subject: string;
        sender: string;
        receivedAtMs: number | null;
        read: boolean;
      }>;
      const listed = messages.length > 0
        ? `${copy.items} (${messages.length})${copy.separator.trimEnd()}\n${messages.map(item => formatMessage(copy, item)).join('\n')}`
        : copy.emptyItems;
      const output = mailSync && !mailSync.ok ? `${staleListNotice(args.account, mailSync)}\n${listed}` : listed;
      return {
        ok: true,
        output,
        meta: buildMailMeta(ctx, action, output, {
          count: messages.length,
          messages,
          receivedTimeParsed: messages.every((m) => Boolean(m.receivedAtMs)),
          ...(mailSync ? { mailSync } : {}),
        }),
      };
    }

    // read_message
    const message = result.data as {
      id: number;
      account?: string;
      mailbox?: string;
      subject: string;
      sender: string;
      receivedAtMs: number | null;
      read: boolean;
      content: string;
      attachments?: string[];
      attachmentCount?: number;
    };
    const received = message.receivedAtMs ? formatConnectorTime(message.receivedAtMs) : copy.unknownTime;
    const attachmentCount = typeof message.attachmentCount === 'number'
      ? message.attachmentCount
      : (message.attachments?.length || 0);
    const output = formatDetail(copy, message.id, message.subject, message.sender, received,
      message.read, attachmentCount, message.attachments ?? [], message.content);
    return {
      ok: true,
      output,
      meta: buildMailMeta(ctx, action, output, {
        id: message.id,
        subject: message.subject,
        sender: message.sender,
        account: message.account,
        mailbox: message.mailbox,
        receivedAtMs: message.receivedAtMs,
        receivedTimeParsed: Boolean(message.receivedAtMs),
        read: message.read,
        attachmentCount,
        attachments: message.attachments,
      }),
    };
  } catch (error) {
    const osascriptFailure = isAppleScriptFailure(error);
    const failure = describeAppleScriptFailure('Mail', error);
    ctx.logger.warn('mail connector failed', {
      connector: 'mail',
      code: osascriptFailure ? failure.code : 'connector_error',
      detail: appleScriptFailureLogDetail(error),
    });
    return {
      ok: false,
      error: osascriptFailure
        ? failure.message
        : `Mail connector failed: ${error instanceof Error ? error.message : String(error)}`,
      // 与 calendar.ts 同形：AppleScript 失败码随结果下发（classify 的 perm_automation
      // 判据读 metadata.code，缺了它 mail 的授权被拒永远发不出环境卡片）。
      code: osascriptFailure ? failure.code : 'CONNECTOR_FAILED',
    };
  }
}

class MailHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;
  execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    return executeMail(args, ctx, canUseTool, onProgress);
  }
}

export const mailModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new MailHandler();
  },
};
