// ============================================================================
// Mac Mail refresh before the mail tool reads
// ----------------------------------------------------------------------------
// Mail's AppleScript list reads only the copy on this Mac. Before the model-facing mail tool lists
// messages it asks Mail to synchronize the account(s) (IMAP and iCloud only: Mail has no synchronize for
// POP or Exchange) and check for new mail, then waits SETTLE_MS: both commands return at once and Mail
// gives no "sync finished" signal. Only the mail tool calls
// this (connector action `sync_before_read`); the mail trigger poller and the workspace index read
// the local copy without it. Known limit: in Mail's offline mode `synchronize` returns without
// syncing, so a read can still be old with no failure reported.
// ============================================================================

import { MAIL_APP_SYNC } from '../../../shared/constants';
import { createLogger } from '../../services/infra/logger';
import {
  appleScriptFailureLogDetail,
  describeAppleScriptFailure,
  escapeAppleScriptString,
  sharedAppleScriptHandlers,
} from './osascript';

const logger = createLogger('NativeMailSync', { lane: 'mcp' });

/** Runs one Mail script. The Mail connector passes its queue, so a sync never overlaps another Mail script. */
type MailScriptRunner = (lines: string[], options: { timeoutMs: number }) => Promise<string>;

type MailSyncFailureReason = 'disabled' | 'script_error' | 'timeout' | 'not_found';

export interface MailSyncResult {
  ok: boolean;
  /** Accounts refreshed by this call, or within MIN_INTERVAL_MS when reused. */
  accounts: string[];
  /** account is '' when the whole every-account call failed before naming one. */
  failures: Array<{ account: string; reason: MailSyncFailureReason }>;
  /** This call ran no sync command: a refresh within MIN_INTERVAL_MS, or one already running, answered it. */
  reused: boolean;
}

// Only successful refreshes are reused: after a failure the next read tries again ("Sync again" must sync).
const lastAccountSync = new Map<string, number>();
let lastEveryAccountSync: { at: number; accounts: string[] } | undefined;
const running = new Map<string, Promise<MailSyncResult>>();

const NOT_FOUND_LINE = '|not_found';
const APPLE_SCRIPT_NOT_FOUND_ERROR = '-1728';

function syncScript(account: string | undefined): string[] {
  const lines = [...sharedAppleScriptHandlers(), 'tell application "Mail"', 'set outputLines to {}'];
  if (account) {
    const name = escapeAppleScriptString(account);
    lines.push(`if not (exists account "${name}") then return "${NOT_FOUND_LINE}"`, `set targetAccounts to {account "${name}"}`);
  } else {
    lines.push('set targetAccounts to every account');
  }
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

function logSync(account: string | undefined, result: MailSyncResult, extra: { settleMs: number; durationMs: number; detail?: string }): void {
  const fields = { account: account ?? null, ...result, ...extra };
  if (result.ok) logger.info('Mail sync before read', fields);
  else logger.warn('Mail sync before read', fields);
}

async function runSync(account: string | undefined, startedAt: number, runScript: MailScriptRunner): Promise<MailSyncResult> {
  let outcome: ScriptOutcome;
  try {
    const output = await runScript(syncScript(account), { timeoutMs: MAIL_APP_SYNC.COMMAND_TIMEOUT_MS });
    outcome = parseScriptOutput(account, output);
  } catch (error) {
    outcome = scriptFailure(account, error);
  }
  const syncedAt = Date.now();
  for (const name of outcome.synced) lastAccountSync.set(name, syncedAt);
  const ok = outcome.failures.length === 0 && outcome.synced.length > 0;
  if (!account && ok) lastEveryAccountSync = { at: syncedAt, accounts: [...outcome.synced] };
  // Nothing was asked to sync after a total failure, so there is nothing to wait for.
  const settleMs = outcome.synced.length > 0 ? MAIL_APP_SYNC.SETTLE_MS : 0;
  if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
  const result: MailSyncResult = { ok, accounts: outcome.synced, failures: outcome.failures, reused: false };
  logSync(account, result, {
    settleMs,
    durationMs: Date.now() - startedAt,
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
