// ============================================================================
// Did Mac Mail actually compare an account's inbox with the mail server after the sync commands?
// ----------------------------------------------------------------------------
// Mail answers `synchronize` / `check for new mail` with "ok" even when it cannot reach the server or
// has taken the account offline, and its scripting has no last-sync time, so neither the command's
// answer nor a recent message in the inbox shows that a refresh happened. Mail does record each mailbox
// sync in the system log (subsystem com.apple.mail, category IMAPSyncActivity): a refresh that reached
// the server logs "Sync UIDs operation finished" for the inbox (Mail fetched the server's message list
// and reconciled the copy on this Mac against it); an account Mail has taken offline logs "Stopping
// because account went offline". After the wait those lines are read back with `log show`, for the
// inbox of each account, from the moment the sync commands went out.
// The log names an account as "<first two characters>..."<length chars> unless private data is shown;
// a label that fits more than one enabled account is not attributed. Anything that cannot be read or
// attributed is no log evidence. Even an active log can drop individual lines before quarantine.
// Observe the filtered live feed during the refresh too. Streamed events need not be retained by
// log show. Either source may lose events. Never splice a partial check from one into the other.
// With no inbox result, check Mail's broader log: quarantine or silence means the log is unavailable.
// A failed availability check leaves the read unconfirmed without assuming the log was unavailable.
// ============================================================================

import { execFile } from 'child_process';
import { promisify } from 'util';
import { MAIL_APP_SYNC } from '../../../shared/constants';

const execFileAsync = promisify(execFile);

/** What Mail's sync log says about one account's inbox since the sync commands went out. */
type InboxSyncLogState = 'fetched' | 'offline' | 'none' | 'unavailable' | 'unreadable';
type ReportFailure = (source: 'show' | 'availability' | 'stream', error: unknown) => void;
type LogAvailabilityIssue = 'quarantined' | 'no_mail_lines' | 'availability_check_failed';
const MAIL_PREDICATE = 'process == "Mail"';

function queryMailLog(range: string[], predicate: string, stream?: { signal: AbortSignal; timeout: number }) {
  return execFileAsync('log', [
    ...range, '--style', 'ndjson', '--predicate', predicate,
  ], { timeout: MAIL_APP_SYNC.SYNC_LOG_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, ...stream });
}

async function showMailLog(sinceMs: number, predicate: string): Promise<string> {
  const seconds = Math.max(1, Math.ceil((Date.now() - sinceMs) / 1000) + 1);
  const { stdout } = await queryMailLog(['show', '--last', `${seconds}s`], predicate);
  return String(stdout);
}

function* eventsSince(stdout: string, sinceMs: number): Generator<{ at: number; message: string }> {
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{"')) continue;
    try {
      const event = JSON.parse(line) as { eventMessage?: unknown; timestamp?: unknown };
      const at = eventTime(event.timestamp);
      if (at >= sinceMs) yield { at, message: typeof event.eventMessage === 'string' ? event.eventMessage : '' };
    } catch {
      continue;
    }
  }
}

// Keep the two sources separate. A complete IMAP fetch can prove a reconnect, but a
// POP/Exchange finish alone cannot. An explicit "went offline" still vetoes the refresh.
interface AccountEvents {
  offline?: boolean;
  failedAt?: number;
  fetchedAt?: number;
  check?: 'started' | 'connected' | 'finished';
}

function recordFailure(events: AccountEvents, step: string, at: number): void {
  if (step.includes(WENT_OFFLINE)) events.offline = true;
  else events.failedAt = Math.max(events.failedAt ?? 0, at);
}

async function checkAvailability(
  sinceMs: number, enabled: readonly string[], checkedOnly: readonly string[],
  unresolved: Map<string, AccountEvents>, reportFailure: ReportFailure,
): Promise<LogAvailabilityIssue | undefined> {
  try {
    const stdout = await showMailLog(sinceMs, MAIL_PREDICATE);
    let sawEvent = false;
    let quarantined = false;
    for (const { at, message } of eventsSince(stdout, sinceMs)) {
      sawEvent = true;
      if (message.includes('QUARANTINED DUE TO HIGH LOGGING VOLUME')) quarantined = true;
      // A dropped completion can coincide with an account-level failure outside the IMAP filter.
      // A broad log may veto a live fetch but never confirm one from activity in another folder.
      const event = accountEvent(message, enabled, checkedOnly);
      if (!event || !isFailure(event.step)) continue;
      const events = unresolved.get(event.owner);
      if (events) recordFailure(events, event.step, at);
    }
    if (quarantined) return 'quarantined';
    return sawEvent ? undefined : 'no_mail_lines';
  } catch (error) {
    reportFailure('availability', error);
    return 'availability_check_failed';
  }
}

const INBOX_LABEL = /^\[(.+?) - Inbox\] /;
const CHECK_LABEL = /^\[(.+?)(?::(0x[\da-f]+|<private>))?\] (.+)$/i;
const REDACTED_LABEL = /^"(.*)\.\.\."<(\d+) chars\b[^>]*>$/;
const FETCHED = 'Sync UIDs operation finished';
const WENT_OFFLINE = 'went offline';

function labelFits(label: string, name: string): boolean {
  if (label === name) return true;
  const redacted = label.match(REDACTED_LABEL);
  if (!redacted) return false;
  const length = Number(redacted[2]);
  return name.startsWith(redacted[1]) && (name.length === length || [...name].length === length);
}

// Resolve against every enabled account before restricting to the query or its unanswered subset.
function uniqueOwner(label: string, enabled: readonly string[]): string | undefined {
  const owners = enabled.filter(name => labelFits(label, name));
  return owners.length === 1 ? owners[0] : undefined;
}

/** "2026-12-19 02:51:19.863200-0800" → epoch ms (to the millisecond). */
function eventTime(timestamp: unknown): number {
  const match = typeof timestamp === 'string'
    ? timestamp.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d{1,3})?\d*([+-]\d{2})(\d{2})$/)
    : null;
  return match ? Date.parse(`${match[1]}T${match[2]}${match[3] ?? ''}${match[4]}:${match[5]}`) : Number.NaN;
}

// POP and Exchange only accept "check for new mail". Mail.framework logs the check lifecycle
// separately from IMAPSyncActivity. A finish alone can also follow a failed connection.
const IMAP_FILTER = 'category == "IMAPSyncActivity" AND composedMessage CONTAINS " - Inbox]"';
const CHECK_EVENTS = [
  'Beginning to check for mail with progress', 'Finished checking for mail',
  'Connected to server', 'Connected:', 'Could not connect:', 'Failed to connect to server',
  'Error fetching', '<< Error:', 'went offline',
];
const CHECK_FILTER = CHECK_EVENTS.map(text => `composedMessage CONTAINS "${text}"`).join(' OR ');

function isFailure(step: string): boolean {
  return /^(Could not connect:|Failed to connect to server|Error fetching|<< Error:)/.test(step) || step.includes(WENT_OFFLINE);
}

// Both searches must resolve the entire label. A connection's own error (such as
// [account:0x…] Could not connect) cannot invalidate an IMAP fetch on another connection.
// POP and Exchange rely on those check events and still require their full lifecycle.
function accountEvent(message: string, enabled: readonly string[], checkedOnly: readonly string[]) {
  const inbox = message.match(INBOX_LABEL);
  const check = !inbox ? message.match(CHECK_LABEL) : null;
  const label = inbox?.[1] ?? check?.[1];
  if (!label) return;
  const owner = uniqueOwner(label, enabled);
  if (!owner) return;
  const step = inbox ? message.slice(inbox[0].length) : check?.[3] ?? '';
  const checked = checkedOnly.includes(owner);
  if (!inbox && !checked) {
    const accountFailure = !check?.[2] && step.startsWith('Failed to connect to server');
    if (!accountFailure && !step.includes(WENT_OFFLINE)) return;
  }
  return { owner, step, checked, inbox: Boolean(inbox) };
}

function recordCheck(events: AccountEvents, step: string): void {
  if (step.startsWith('Beginning to check for mail with progress')) {
    events.check = 'started';
  } else if (events.check === 'started' && (step === 'Connected to server' || step.startsWith('Connected:'))) {
    events.check = 'connected';
  } else if (step === 'Finished checking for mail') {
    if (events.check === 'connected') events.check = 'finished';
    else if (events.check === 'started') delete events.check;
  }
}

function parseFetches(
  stdout: string, targets: readonly string[], enabled: readonly string[], sinceMs: number, checkedOnly: readonly string[],
): Map<string, AccountEvents> {
  const accounts = new Map<string, AccountEvents>(targets.map(name => [name, {}]));
  for (const { at, message } of eventsSince(stdout, sinceMs)) {
    const event = accountEvent(message, enabled, checkedOnly);
    if (!event) continue;
    const events = accounts.get(event.owner);
    if (!events) continue;
    if (isFailure(event.step)) {
      recordFailure(events, event.step, at);
    } else if (event.checked) {
      if (!event.inbox) recordCheck(events, event.step);
    } else if (event.inbox && event.step.includes(FETCHED)) {
      events.fetchedAt = Math.max(events.fetchedAt ?? 0, at);
    }
  }
  return accounts;
}

// Compare event times across sources, never their arrival order. Ties cannot prove recovery.
function confirms(events: AccountEvents, failedAt: number): boolean {
  if (events.fetchedAt !== undefined) return events.fetchedAt > failedAt;
  return !failedAt && events.check === 'finished';
}

const ALL_FILTER = `((${IMAP_FILTER}) OR (${CHECK_FILTER}))`;

/** A live-only confirmation also requires the caller to validate the local account and inbox samples. */
export async function readInboxSyncLog(
  targets: readonly string[],
  enabled: readonly string[],
  sinceMs: number,
  checkedOnly: readonly string[] = [],
  live: Promise<string>,
  reportFailure: ReportFailure,
): Promise<{ states: Map<string, InboxSyncLogState>; availabilityIssue?: LogAvailabilityIssue; liveFetches: Set<string> }> {
  const filter = checkedOnly.length ? ALL_FILTER : IMAP_FILTER;
  const [saved, streamed] = await Promise.all([
    showMailLog(sinceMs, `${MAIL_PREDICATE} AND ${filter}`).catch((error: unknown) => {
      reportFailure('show', error);
      return undefined;
    }),
    live,
  ]);
  const persisted = parseFetches(saved ?? '', targets, enabled, sinceMs, checkedOnly);
  const observed = parseFetches(streamed, targets, enabled, sinceMs, checkedOnly);
  const unresolved = new Map([...persisted].filter(([, events]) =>
    !events.offline && !confirms(events, events.failedAt ?? 0)));
  const availabilityIssue = saved !== undefined && unresolved.size
    ? await checkAvailability(sinceMs, enabled, checkedOnly, unresolved, reportFailure) : undefined;
  const states = new Map<string, InboxSyncLogState>();
  const liveFetches = new Set<string>();
  for (const [name, stored] of persisted) {
    const current: AccountEvents = observed.get(name) ?? {};
    const failedAt = Math.max(stored.failedAt ?? 0, current.failedAt ?? 0);
    const liveConfirmed = confirms(current, failedAt);
    if (stored.offline || current.offline) {
      states.set(name, 'offline');
    } else if (confirms(stored, failedAt)) {
      states.set(name, 'fetched');
    } else if (failedAt && !liveConfirmed) {
      states.set(name, 'offline');
    } else {
      if (liveConfirmed) liveFetches.add(name);
      if (saved === undefined) states.set(name, 'unreadable');
      else if (availabilityIssue === 'quarantined' || availabilityIssue === 'no_mail_lines') states.set(name, 'unavailable');
      else states.set(name, 'none');
    }
  }
  return { states, availabilityIssue, liveFetches };
}

// Start before asking Mail to sync. Filter at the source rather than buffering all Mail activity.
// The CLI and execFile deadlines are backstops. Do not spend the settling window on the script.
readInboxSyncLog.observe = async (reportFailure: ReportFailure) => {
  const controller = new AbortController();
  const stream = queryMailLog(
    ['stream', '--timeout', String(Math.ceil(MAIL_APP_SYNC.STREAM_TIMEOUT_MS / 1000))],
    `${MAIL_PREDICATE} AND ((${IMAP_FILTER} AND composedMessage CONTAINS "${FETCHED}") OR (${CHECK_FILTER}))`,
    { signal: controller.signal, timeout: MAIL_APP_SYNC.STREAM_TIMEOUT_MS + MAIL_APP_SYNC.SYNC_LOG_TIMEOUT_MS },
  );
  const events = stream.then(({ stdout }) => String(stdout), (error: unknown) => {
    // promisified execFile attaches output already received to AbortError. Parse only valid events.
    const failure = error as { code?: string; killed?: boolean; stdout?: string };
    const stopped = controller.signal.aborted && failure?.code === 'ABORT_ERR';
    if (!stopped) reportFailure('stream', error);
    return stopped || failure?.killed ? String(failure.stdout ?? '') : '';
  });
  // Wait for the filter header before issuing commands, but never block a read on a silent startup.
  const stop = () => controller.abort();
  await new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      reportFailure('stream', { code: 'ETIMEDOUT' });
      stop();
      resolve();
    }, MAIL_APP_SYNC.SYNC_LOG_TIMEOUT_MS);
    const ready = () => {
      clearTimeout(timer);
      resolve();
    };
    stream.child?.stdout?.once('data', ready);
    void events.then(ready);
  });
  return { events, stop };
};
