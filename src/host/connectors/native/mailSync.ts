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
// time. Require an account-specific fetch from the saved log or a live observation. Local inbox
// changes corroborate an arrival but never prove a fetch: a user may have moved a message.
// ============================================================================

import { MAIL_APP_SYNC } from '../../../shared/constants';
import { createLogger } from '../../services/infra/logger';
import { readInboxSyncLog } from './mailSyncLog';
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
 * 'stale': No fetch was confirmed and the account's inbox on this Mac has nothing received within STALE_AFTER_MS.
 * 'offline': Mail took the commands, but its sync log says it has the account offline.
 * 'not_fetched': Mail took the commands, but its sync log shows no fetch of the inbox from the server while
 * the read waited (or the log could not be read), so the refresh is not confirmed.
 */
type MailSyncFailureReason = 'disabled' | 'script_error' | 'timeout' | 'not_found' | 'stale' | 'offline' | 'not_fetched';

interface MailSyncFailure {
  account: string;
  reason: MailSyncFailureReason;
  /** For 'stale': when the newest message in the account's inbox on this Mac was received (ISO). */
  inboxNewestAt?: string;
}

export interface MailSyncResult {
  ok: boolean;
  /** IMAP/iCloud inbox fetches and completed checks for other account types, including reused results. */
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

// Only accounts that support synchronize produce IMAPSyncActivity. For the others Mail offers
// check for new mail only. Their log path requires a completed check with a server connection.
const IMAP_ACCOUNT = 'account type of acc is imap or account type of acc is iCloud';

// Take both samples inside the two existing Mail calls. Keep identifiers local to this refresh.
// A failed sample must neither prevent the command nor invalidate a readable, log-confirmed inbox.
function inboxSample(phase: 'before' | 'after'): string[] {
  const box = phase === 'before' ? 'initialInbox' : 'inboxRef';
  return [
    'set newestText to ""',
    'try',
    `set ${box} to mailbox "INBOX" of acc`,
    `set msgCount to count of messages of ${box}`,
    'set newestIndex to 1',
    'if msgCount > 0 then',
    // Mail orders messages by arrival. Check both ends for reversed order.
    `set newestDate to date received of message 1 of ${box}`,
    `set lastDate to date received of message msgCount of ${box}`,
    'if lastDate > newestDate then',
    'set newestDate to lastDate',
    'set newestIndex to msgCount',
    'end if',
    'set newestText to my isoDateText(newestDate)',
    'end if',
    'on error errorText number errorNumber',
    'set newestText to "error " & (errorNumber as text)',
    'end try',
    'try',
    'if newestText does not start with "error" then',
    'set envelopeId to 0',
    `if msgCount > 0 then set envelopeId to id of message newestIndex of ${box}`,
    `set end of outputLines to (my sanitizeText(name of acc)) & "|${phase}|" & (my sanitizeText(id of acc)) & "|" & (msgCount as text) & "|" & (envelopeId as text) & "|" & newestText`,
    'end if',
    'end try',
  ];
}

function syncScript(account: string | undefined): string[] {
  const lines = [...sharedAppleScriptHandlers(), 'tell application "Mail"', 'set outputLines to {}', ...targetAccountLines(account)];
  lines.push(
    'repeat with acc in targetAccounts',
    'set accName to my sanitizeText(name of acc)',
    'if enabled of acc then',
    ...inboxSample('before'),
    'try',
    `if ${IMAP_ACCOUNT} then`,
    'synchronize with acc',
    'end if',
    'check for new mail for acc',
    `if ${IMAP_ACCOUNT} then`,
    'set end of outputLines to accName & "|ok"',
    'else',
    'set end of outputLines to accName & "|checked"',
    'end if',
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

const ACCOUNT_LINE = '#account';

/**
 * After the wait: when each enabled target account's inbox on this Mac last received a message ("" = empty,
 * "error N" = not readable), then the name of every enabled account (ACCOUNT_LINE), to tell log labels apart.
 */
function inboxNewestScript(account: string | undefined): string[] {
  return [
    ...sharedAppleScriptHandlers(),
    'tell application "Mail"',
    'set outputLines to {}',
    ...targetAccountLines(account),
    'repeat with acc in targetAccounts',
    'if enabled of acc then',
    ...inboxSample('after'),
    'set end of outputLines to my sanitizeText(name of acc) & "|" & newestText',
    'end if',
    'end repeat',
    'repeat with acc in every account',
    `if enabled of acc then set end of outputLines to "${ACCOUNT_LINE}|" & my sanitizeText(name of acc)`,
    'end repeat',
    'return my joinLines(outputLines)',
    'end tell',
  ];
}

const SYNC_LOG_DETAILS = {
  quarantined: "Mail's sync log was quarantined by macOS",
  no_mail_lines: 'no Mail log lines during the wait',
  availability_check_failed: "Mail's sync log availability could not be checked",
  none: "no inbox fetch from the server in Mail's sync log during the wait",
  unreadable: "Mail's sync log could not be read",
};
type SyncLogDiagnostic = {
  account: string;
  state: 'none' | 'unavailable' | 'unreadable';
  cause: keyof typeof SYNC_LOG_DETAILS;
};

interface InboxSample {
  accountId: string;
  count: number;
  messageId: number;
  receivedAt: number;
}

function parseSample(fields: string[]): InboxSample | undefined {
  const [, , accountId, countText, idText, date] = fields;
  if (fields.length !== 6 || !accountId || !/^\d+$/.test(countText) || !/^\d+$/.test(idText)) return;
  const count = Number(countText);
  const messageId = Number(idText);
  if (!Number.isSafeInteger(count) || !Number.isSafeInteger(messageId)) return;
  if (count === 0 && messageId === 0 && !date) return { accountId, count, messageId, receivedAt: 0 };
  const receivedAt = parseAppleScriptDate(date);
  if (count && messageId && receivedAt !== null) return { accountId, count, messageId, receivedAt };
}

function inboxAdvanced(before: InboxSample, after: InboxSample, sinceMs: number): boolean {
  return after.count > before.count && after.messageId !== before.messageId
    && after.receivedAt > before.receivedAt && after.receivedAt >= sinceMs - MAIL_APP_SYNC.MIN_INTERVAL_MS
    && after.receivedAt <= Date.now();
}

interface ScriptOutcome {
  before?: Map<string, InboxSample | undefined>;
  inboxArrivals?: string[];
  liveInboxFetches?: string[];
  synced: string[];
  checkedOnly?: string[];
  failures: MailSyncResult['failures'];
  errors: string[];
  syncLog?: SyncLogDiagnostic[];
}

function parseScriptOutput(account: string | undefined, output: string): ScriptOutcome {
  const outcome: ScriptOutcome = { synced: [], failures: [], errors: [] };
  if (account && output.trim() === NOT_FOUND_LINE) {
    outcome.failures.push({ account, reason: 'not_found' });
    return outcome;
  }
  const disabled: string[] = [];
  for (const line of output.split('\n').map((item) => item.trim()).filter(Boolean)) {
    const fields = line.split('|');
    const [name, state, errorNumber, errorText] = fields;
    if (state === 'before') {
      (outcome.before ??= new Map()).set(name, parseSample(fields));
    } else if (state === 'ok' || state === 'checked') {
      outcome.synced.push(name);
      if (state === 'checked') (outcome.checkedOnly ??= []).push(name);
    } else if (state === 'disabled') disabled.push(name);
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

// Error messages and stderr can include command arguments or private log lines.
function logQueryFailure(source: string, error: unknown): void {
  const failure = error as { code?: unknown; killed?: boolean; signal?: unknown };
  const code = failure?.code;
  let safeCode: number | string = 'unknown';
  if (failure?.killed || code === 'ETIMEDOUT') safeCode = 'timeout';
  else if (typeof code === 'number' || (typeof code === 'string' && /^E[A-Z0-9_]+$/.test(code))) safeCode = code;
  else if (typeof failure?.signal === 'string' && /^SIG[A-Z]+$/.test(failure.signal)) safeCode = failure.signal;
  logger.warn('Mail sync log query failed', { source, code: safeCode });
}

function logSync(
  account: string | undefined,
  result: MailSyncResult,
  extra: Pick<ScriptOutcome, 'checkedOnly' | 'syncLog' | 'inboxArrivals' | 'liveInboxFetches'> & {
    settleMs: number; durationMs: number; inboxNewestAt?: InboxNewest; detail?: string;
  },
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
 * Check every readable inbox against its own sync log, including empty and low-volume inboxes.
 */
async function confirmFreshness(
  account: string | undefined,
  outcome: ScriptOutcome,
  runScript: MailScriptRunner,
  syncedAt: number,
  live: Promise<string>,
): Promise<{ outcome: ScriptOutcome; inboxNewestAt: InboxNewest }> {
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
  const enabled: string[] = [];
  const after = new Map<string, InboxSample | undefined>();
  for (const line of output.split('\n').map((item) => item.trim()).filter(Boolean)) {
    const fields = line.split('|');
    const [name, text = ''] = fields;
    if (name === ACCOUNT_LINE) enabled.push(text);
    else if (text === 'after') after.set(name, parseSample(fields));
    else readings.set(name, readInboxLine(text));
  }
  const result: ScriptOutcome = { synced: [], failures: [...outcome.failures], errors: [...outcome.errors] };
  const inboxNewestAt: InboxNewest = {};
  const readable: string[] = [];
  for (const name of outcome.synced) {
    const reading = readings.get(name) ?? 'unreadable';
    inboxNewestAt[name] = typeof reading === 'object' ? new Date(reading.at).toISOString() : null;
    if (reading === 'unreadable') {
      result.failures.push({ account: name, reason: 'script_error' });
      result.errors.push(`${name}: inbox not readable`);
    } else {
      readable.push(name);
    }
  }
  const syncLog = readable.length > 0
    ? await readInboxSyncLog(readable, enabled, syncedAt, outcome.checkedOnly, live, logQueryFailure) : undefined;
  for (const name of readable) {
    const reading = readings.get(name);
    const state = syncLog?.states.get(name) ?? 'unreadable';
    const initial = outcome.before?.get(name);
    const current = after.get(name);
    if (state === 'fetched') {
      result.synced.push(name);
    } else if (state === 'offline') {
      result.failures.push({ account: name, reason: 'offline' });
      result.errors.push(`${name}: Mail's sync log shows the account offline`);
    } else if (syncLog?.liveFetches.has(name) && initial && current?.accountId === initial.accountId
      && (reading === 'empty' ? current.count === 0 : typeof reading === 'object' && reading.at === current.receivedAt)) {
      result.synced.push(name);
      (result.liveInboxFetches ??= []).push(name);
      // Diagnostics only. A local move can look identical to an incoming message.
      if (inboxAdvanced(initial, current, syncedAt)) (result.inboxArrivals ??= []).push(name);
    } else {
      if (typeof reading === 'object' && Date.now() - reading.at > MAIL_APP_SYNC.STALE_AFTER_MS) {
        result.failures.push({ account: name, reason: 'stale', inboxNewestAt: inboxNewestAt[name] ?? undefined });
      } else {
        result.failures.push({ account: name, reason: 'not_fetched' });
      }
      const cause = syncLog?.availabilityIssue ?? (state === 'unreadable' ? 'unreadable' : 'none');
      (result.syncLog ??= []).push({ account: name, state, cause });
      result.errors.push(`${name}: ${SYNC_LOG_DETAILS[cause]}`);
    }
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
  const observer = await readInboxSyncLog.observe(logQueryFailure);
  const syncedAt = Date.now();
  let outcome: ScriptOutcome;
  let settleMs = 0;
  try {
    const output = await runScript(syncScript(account), { timeoutMs: MAIL_APP_SYNC.COMMAND_TIMEOUT_MS });
    outcome = parseScriptOutput(account, output);
    if (outcome.synced.length > 0) {
      settleMs = MAIL_APP_SYNC.SETTLE_MS;
      await new Promise(resolve => setTimeout(resolve, settleMs));
    }
  } catch (error) {
    outcome = scriptFailure(account, error);
  } finally {
    // Stop before reading the second sample or awaiting the live result. Never wait for the CLI deadline.
    observer.stop();
  }
  const checkedOnly = outcome.checkedOnly ?? [];
  let inboxNewestAt: InboxNewest | undefined;
  if (outcome.synced.length > 0) {
    ({ outcome, inboxNewestAt } = await confirmFreshness(account, outcome, runScript, syncedAt, observer.events));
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
    ...(checkedOnly.length ? { checkedOnly } : {}),
    ...(inboxNewestAt ? { inboxNewestAt } : {}),
    ...(outcome.errors.length > 0 ? { detail: outcome.errors.join('; ').slice(0, 300) } : {}),
    ...(outcome.liveInboxFetches ? { liveInboxFetches: outcome.liveInboxFetches } : {}),
    ...(outcome.inboxArrivals ? { inboxArrivals: outcome.inboxArrivals } : {}),
    ...(outcome.syncLog ? { syncLog: outcome.syncLog } : {}),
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
