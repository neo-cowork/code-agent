// ============================================================================
// Mac Mail refresh before the mail tool reads
// ----------------------------------------------------------------------------
// Mail's AppleScript list reads only the copy on this Mac. Before the model-facing mail tool lists
// messages it asks Mail to synchronize the account(s) (IMAP and iCloud only: Mail has no synchronize for
// POP or Exchange) and check for new mail, then waits SETTLE_MS: both commands return at once and Mail
// gives no "sync finished" signal. Only the mail tool calls
// this (connector action `sync_before_read`); the mail trigger poller and the workspace index read
// the local copy without it.
// The commands also answer "ok" when Mail cannot reach the server, and Mail's scripting has no last-sync
// time. So after the wait each account must show two things before it counts as synced (and before its
// success is reused): its inbox on this Mac received something within STALE_AFTER_MS ('stale' otherwise,
// 'script_error' when the inbox cannot be read), and Mail heard from that account's mail server while the
// read waited ('no_server_contact' otherwise; mailServerContact.ts). A recent message alone is not enough:
// mail that arrived last night can still sit in the copy on this Mac after it was moved on the server.
// Each account is judged on its own.
// ============================================================================

import { MAIL_APP_SYNC } from '../../../shared/constants';
import { createLogger } from '../../services/infra/logger';
import { accountsHeardFromServer, sampleMailConnections, type MailAccountServer } from './mailServerContact';
import {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  escapeAppleScriptString,
  parseAppleScriptDate,
  sharedAppleScriptHandlers,
} from './osascript';

const logger = createLogger('NativeMailSync', { lane: 'mcp' });

/** Runs one Mail script. The Mail connector passes its queue, so a sync never overlaps another Mail script. */
type MailScriptRunner = (lines: string[], options: { timeoutMs: number }) => Promise<string>;

/**
 * 'stale': Mail took the commands, but the account's inbox on this Mac has nothing received within STALE_AFTER_MS.
 * 'no_server_contact': Mail took the commands, but none of its connections to the account's mail server
 * received anything while the read waited, so the refresh is not confirmed.
 */
type MailSyncFailureReason = 'disabled' | 'script_error' | 'timeout' | 'not_found' | 'stale' | 'no_server_contact';

interface MailSyncFailure {
  account: string;
  reason: MailSyncFailureReason;
  /** For 'stale': when the newest message in the account's inbox on this Mac was received (ISO). */
  inboxNewestAt?: string;
}

export interface MailSyncResult {
  ok: boolean;
  /** Accounts whose refresh this call confirmed, or within MIN_INTERVAL_MS when reused. */
  accounts: string[];
  /** account is '' when the whole every-account call failed before naming one. */
  failures: MailSyncFailure[];
  /** This call ran no sync command: a refresh within MIN_INTERVAL_MS, or one already running, answered it. */
  reused: boolean;
}

/** Per account: when its inbox on this Mac last received a message (ISO), null when empty or unreadable. */
type InboxNewest = Record<string, string | null>;

// Only successful refreshes are reused, and a later failed check of an account drops its earlier success:
// after a failure the next read tries again ("Sync again" must sync).
const lastAccountSync = new Map<string, number>();
let lastEveryAccountSync: { at: number; accounts: string[] } | undefined;
const running = new Map<string, Promise<MailSyncResult>>();

const NOT_FOUND_LINE = '|not_found';
const APPLE_SCRIPT_NOT_FOUND_ERROR = '-1728';

function targetAccountLines(account: string | undefined): string[] {
  if (!account) return ['set targetAccounts to every account'];
  const name = escapeAppleScriptString(account);
  return [`if not (exists account "${name}") then return "${NOT_FOUND_LINE}"`, `set targetAccounts to {account "${name}"}`];
}

function syncScript(account: string | undefined): string[] {
  const lines = [...sharedAppleScriptHandlers(), 'tell application "Mail"', 'set outputLines to {}', ...targetAccountLines(account)];
  lines.push(
    'repeat with acc in targetAccounts',
    'set accName to my sanitizeText(name of acc)',
    'if enabled of acc then',
    'try',
    'if account type of acc is imap or account type of acc is iCloud then',
    'synchronize with acc',
    'end if',
    'check for new mail for acc',
    'set end of outputLines to accName & "|ok"',
    'on error errorText number errorNumber',
    'set end of outputLines to accName & "|error|" & (errorNumber as text) & "|" & (my sanitizeText(errorText))',
    'end try',
    'else',
    'set end of outputLines to accName & "|disabled"',
    'end if',
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell',
  );
  return lines;
}

const SERVER_LINE = '#server';

/**
 * After the wait: when each enabled target account's inbox on this Mac last received a message ("" = empty,
 * "error N" = not readable), then the incoming server and port of every enabled account (SERVER_LINE).
 */
function inboxNewestScript(account: string | undefined): string[] {
  return [
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
    'set outputLines to {}',
    ...targetAccountLines(account),
    'repeat with acc in targetAccounts',
    'if enabled of acc then',
    'set newestText to ""',
    'try',
    'set inboxRef to mailbox "INBOX" of acc',
    'set msgCount to count of messages of inboxRef',
    'if msgCount > 0 then',
    // Mail keeps a mailbox's messages newest first; the far end is read too in case the order is reversed.
    'set newestDate to date received of message 1 of inboxRef',
    'set lastDate to date received of message msgCount of inboxRef',
    'if lastDate > newestDate then set newestDate to lastDate',
    'set newestText to my isoDateText(newestDate)',
    'end if',
    'on error errorText number errorNumber',
    'set newestText to "error " & (errorNumber as text)',
    'end try',
    'set end of outputLines to my sanitizeText(name of acc) & "|" & newestText',
    'end if',
    'end repeat',
    'repeat with acc in every account',
    'if enabled of acc then',
    'set serverText to ""',
    'set portText to ""',
    'try',
    'set serverText to my sanitizeText(server name of acc)',
    'set portText to (port of acc) as text',
    'end try',
    `set end of outputLines to "${SERVER_LINE}|" & my sanitizeText(name of acc) & "|" & serverText & "|" & portText`,
    'end if',
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell',
  ];
}

interface ScriptOutcome {
  synced: string[];
  failures: MailSyncResult['failures'];
  errors: string[];
}

function parseScriptOutput(account: string | undefined, output: string): ScriptOutcome {
  const outcome: ScriptOutcome = { synced: [], failures: [], errors: [] };
  if (account && output.trim() === NOT_FOUND_LINE) {
    outcome.failures.push({ account, reason: 'not_found' });
    return outcome;
  }
  const disabled: string[] = [];
  for (const line of output.split('\n').map((item) => item.trim()).filter(Boolean)) {
    const [name, state, errorNumber, errorText] = line.split('|');
    if (state === 'ok') outcome.synced.push(name);
    else if (state === 'disabled') disabled.push(name);
    else {
      outcome.failures.push({ account: name, reason: errorNumber === APPLE_SCRIPT_NOT_FOUND_ERROR ? 'not_found' : 'script_error' });
      outcome.errors.push(`${name}: ${errorNumber ?? ''} ${errorText ?? ''}`.trim());
    }
  }
  // A named account that is turned off, or no account turned on at all, leaves only the old copy to read.
  if (account || (outcome.synced.length === 0 && outcome.failures.length === 0)) {
    outcome.failures.push(...disabled.map((name) => ({ account: name, reason: 'disabled' as const })));
  }
  // Nothing came back: Mail has no account at all, or the script for a named account answered nothing.
  if (outcome.synced.length === 0 && outcome.failures.length === 0) {
    outcome.failures.push(account ? { account, reason: 'script_error' } : { account: '', reason: 'not_found' });
  }
  return outcome;
}

function scriptFailure(account: string | undefined, error: unknown): ScriptOutcome {
  const { code } = describeAppleScriptFailure('Mail', error);
  const reason: MailSyncFailureReason = code === 'timeout' ? 'timeout' : code === 'not_found' ? 'not_found' : 'script_error';
  return { synced: [], failures: [{ account: account ?? '', reason }], errors: [appleScriptFailureLogDetail(error)] };
}

function reusedResult(account: string | undefined, now: number): MailSyncResult | undefined {
  if (account) {
    const at = lastAccountSync.get(account);
    return at !== undefined && now - at < MAIL_APP_SYNC.MIN_INTERVAL_MS
      ? { ok: true, accounts: [account], failures: [], reused: true }
      : undefined;
  }
  return lastEveryAccountSync && now - lastEveryAccountSync.at < MAIL_APP_SYNC.MIN_INTERVAL_MS
    ? { ok: true, accounts: [...lastEveryAccountSync.accounts], failures: [], reused: true }
    : undefined;
}

function logSync(
  account: string | undefined,
  result: MailSyncResult,
  extra: { settleMs: number; durationMs: number; inboxNewestAt?: InboxNewest; detail?: string },
): void {
  const fields = { account: account ?? null, ...result, ...extra };
  if (result.ok) logger.info('Mail sync before read', fields);
  else logger.warn('Mail sync before read', fields);
}

/** One account's inbox on this Mac: when it last received a message, empty, or not readable. */
type InboxReading = { at: number } | 'empty' | 'unreadable';

function readInboxLine(text: string): InboxReading {
  if (text === '') return 'empty';
  const at = text.startsWith('error') ? null : parseAppleScriptDate(text);
  return at === null ? 'unreadable' : { at };
}

/**
 * Each account Mail took the commands for counts as synced only if its own inbox received something
 * within STALE_AFTER_MS (or is confirmed empty) and Mail heard from its own server during the wait.
 * An inbox that could not be read (or a failed read altogether) leaves that account unconfirmed; one
 * fresh account never vouches for another.
 */
async function confirmFreshness(
  account: string | undefined,
  outcome: ScriptOutcome,
  runScript: MailScriptRunner,
  connectionsBefore: Awaited<ReturnType<typeof sampleMailConnections>>,
): Promise<{ outcome: ScriptOutcome; inboxNewestAt: InboxNewest }> {
  const connectionsAfter = await sampleMailConnections();
  let output: string;
  try {
    output = await runScript(inboxNewestScript(account), { timeoutMs: MAIL_APP_SYNC.COMMAND_TIMEOUT_MS });
  } catch (error) {
    const failed = scriptFailure(account, error);
    const reason = failed.failures[0]?.reason ?? 'script_error';
    return {
      outcome: { synced: [], failures: [...outcome.failures, ...outcome.synced.map((name) => ({ account: name, reason }))], errors: [...outcome.errors, ...failed.errors] },
      inboxNewestAt: {},
    };
  }
  const readings = new Map<string, InboxReading>();
  const servers: MailAccountServer[] = [];
  for (const line of output.split('\n').map((item) => item.trim()).filter(Boolean)) {
    const [name, text = '', server = '', port = ''] = line.split('|');
    if (name === SERVER_LINE) servers.push({ name: text, server, port: Number(port) || 0 });
    else readings.set(name, readInboxLine(text));
  }
  const result: ScriptOutcome = { synced: [], failures: [...outcome.failures], errors: [...outcome.errors] };
  const inboxNewestAt: InboxNewest = {};
  const current: string[] = [];
  for (const name of outcome.synced) {
    const reading = readings.get(name) ?? 'unreadable';
    inboxNewestAt[name] = typeof reading === 'object' ? new Date(reading.at).toISOString() : null;
    if (reading === 'unreadable') {
      result.failures.push({ account: name, reason: 'script_error' });
      result.errors.push(`${name}: inbox not readable`);
    } else if (reading !== 'empty' && Date.now() - reading.at > MAIL_APP_SYNC.STALE_AFTER_MS) {
      result.failures.push({ account: name, reason: 'stale', inboxNewestAt: inboxNewestAt[name] ?? undefined });
    } else {
      current.push(name);
    }
  }
  const heard = await accountsHeardFromServer(connectionsBefore, connectionsAfter, current, servers);
  for (const name of current) {
    if (heard.has(name)) {
      result.synced.push(name);
      continue;
    }
    result.failures.push({ account: name, reason: 'no_server_contact' });
    const sampled = connectionsBefore && connectionsAfter ? `${connectionsAfter.size} connection(s) after the wait` : 'connections could not be sampled';
    result.errors.push(`${name}: no reply from its mail server during the wait (${sampled})`);
  }
  return { outcome: result, inboxNewestAt };
}

/** A newer failed check of an account drops its earlier success, so a read within MIN_INTERVAL_MS asks Mail again. */
function forgetSuperseded(failures: MailSyncResult['failures']): void {
  for (const { account } of failures) {
    if (account) lastAccountSync.delete(account);
    else lastAccountSync.clear();
    lastEveryAccountSync = undefined;
  }
}

async function runSync(account: string | undefined, startedAt: number, runScript: MailScriptRunner): Promise<MailSyncResult> {
  const connectionsBefore = await sampleMailConnections();
  let outcome: ScriptOutcome;
  try {
    const output = await runScript(syncScript(account), { timeoutMs: MAIL_APP_SYNC.COMMAND_TIMEOUT_MS });
    outcome = parseScriptOutput(account, output);
  } catch (error) {
    outcome = scriptFailure(account, error);
  }
  // Nothing was asked to sync after a total failure, so there is nothing to wait for or confirm.
  const settleMs = outcome.synced.length > 0 ? MAIL_APP_SYNC.SETTLE_MS : 0;
  let inboxNewestAt: InboxNewest | undefined;
  if (settleMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    ({ outcome, inboxNewestAt } = await confirmFreshness(account, outcome, runScript, connectionsBefore));
  }
  const confirmedAt = Date.now();
  forgetSuperseded(outcome.failures);
  for (const name of outcome.synced) lastAccountSync.set(name, confirmedAt);
  const ok = outcome.failures.length === 0 && outcome.synced.length > 0;
  if (!account && ok) lastEveryAccountSync = { at: confirmedAt, accounts: [...outcome.synced] };
  const result: MailSyncResult = { ok, accounts: outcome.synced, failures: outcome.failures, reused: false };
  logSync(account, result, {
    settleMs,
    durationMs: Date.now() - startedAt,
    ...(inboxNewestAt ? { inboxNewestAt } : {}),
    ...(outcome.errors.length > 0 ? { detail: outcome.errors.join('; ').slice(0, 300) } : {}),
  });
  return result;
}

/**
 * Refresh the named Mail account (or every enabled account) before a read. Never throws: a failure
 * comes back as ok:false with a reason per account, so the caller can say the list may be old.
 */
export async function syncMailAccountsBeforeRead(account: string | undefined, runScript: MailScriptRunner): Promise<MailSyncResult> {
  const name = account?.trim() || undefined;
  const startedAt = Date.now();
  const recent = reusedResult(name, startedAt);
  if (recent) {
    logSync(name, recent, { settleMs: 0, durationMs: 0 });
    return recent;
  }
  const key = name ?? '';
  const inFlight = running.get(key);
  if (inFlight) {
    const result = { ...await inFlight, reused: true };
    logSync(name, result, { settleMs: 0, durationMs: Date.now() - startedAt });
    return result;
  }
  const pending = runSync(name, startedAt, runScript).finally(() => running.delete(key));
  running.set(key, pending);
  return pending;
}
