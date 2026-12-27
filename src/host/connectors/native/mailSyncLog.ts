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
type InboxSyncLogState = 'fetched' | 'offline' | 'none' | 'unavailable';
type LogAvailabilityIssue = 'quarantined' | 'no_mail_lines' | 'availability_check_failed';
const MAIL_PREDICATE = 'process == "Mail"';

function queryMailLog(range: string[], predicate: string, signal?: AbortSignal) {
  return execFileAsync('log', [
    ...range, '--style', 'ndjson', '--predicate', predicate,
  ], { timeout: MAIL_APP_SYNC.SYNC_LOG_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, signal });
}

async function showMailLog(sinceMs: number, predicate: string): Promise<string> {
  const seconds = Math.max(1, Math.ceil((Date.now() - sinceMs) / 1000) + 1);
  const { stdout } = await queryMailLog(['show', '--last', `${seconds}s`], predicate);
  return String(stdout);
}

function* eventsSince(stdout: string, sinceMs: number): Generator<string> {
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{"')) continue;
    try {
      const event = JSON.parse(line) as { eventMessage?: unknown; timestamp?: unknown };
      if (eventTime(event.timestamp) >= sinceMs) {
        yield typeof event.eventMessage === 'string' ? event.eventMessage : '';
      }
    } catch {
      continue;
    }
  }
}

async function checkAvailability(
  sinceMs: number, unresolved: string[], states: Map<string, InboxSyncLogState>,
): Promise<LogAvailabilityIssue | undefined> {
  try {
    const stdout = await showMailLog(sinceMs, MAIL_PREDICATE);
    let sawEvent = false;
    let quarantined = false;
    for (const message of eventsSince(stdout, sinceMs)) {
      sawEvent = true;
      if (message.includes('QUARANTINED DUE TO HIGH LOGGING VOLUME')) quarantined = true;
      // A dropped completion can coincide with an account-level failure outside the IMAP filter.
      // A broad log may veto a live fetch but never confirm one from activity in another folder.
      const event = message.match(CHECK_LABEL);
      if (!event || !isFailure(event[2])) continue;
      const label = message.match(INBOX_LABEL)?.[1] ?? event[1];
      for (const name of unresolved) {
        if (labelFits(label, name)) states.set(name, 'offline');
      }
    }
    if (quarantined) return 'quarantined';
    return sawEvent ? undefined : 'no_mail_lines';
  } catch {
    return 'availability_check_failed';
  }
}

const INBOX_LABEL = /^\[(.+?) - Inbox\] /;
const CHECK_LABEL = /^\[(.+?)(?::(?:0x[\da-f]+|<private>))?\] (.+)$/i;
const REDACTED_LABEL = /^"(.*)\.\.\."<(\d+) chars\b/;
const FETCHED = 'Sync UIDs operation finished';
const WENT_OFFLINE = 'went offline';

function labelFits(label: string, name: string): boolean {
  if (label === name) return true;
  const redacted = label.match(REDACTED_LABEL);
  if (!redacted) return false;
  const length = Number(redacted[2]);
  return name.startsWith(redacted[1]) && (name.length === length || [...name].length === length);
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

function recordCheck(
  name: string, step: string, phases: Map<string, 'started' | 'connected'>,
  states: Map<string, InboxSyncLogState>,
): void {
  if (states.get(name) === 'offline') return;
  if (step.startsWith('Beginning to check for mail with progress')) {
    phases.set(name, 'started');
    states.set(name, 'none');
  } else if (phases.get(name) === 'started' && (step === 'Connected to server' || step.startsWith('Connected:'))) {
    phases.set(name, 'connected');
  } else if (step === 'Finished checking for mail') {
    if (phases.get(name) === 'connected') states.set(name, 'fetched');
    phases.delete(name);
  }
}

function parseFetches(
  stdout: string, targets: readonly string[], enabled: readonly string[], sinceMs: number, checkedOnly: readonly string[],
): Map<string, InboxSyncLogState> {
  const states = new Map<string, InboxSyncLogState>(targets.map((name) => [name, 'none']));
  const phases = new Map<string, 'started' | 'connected'>();
  for (const message of eventsSince(stdout, sinceMs)) {
    const inbox = message.match(INBOX_LABEL);
    const check = !inbox ? message.match(CHECK_LABEL) : null;
    const label = inbox?.[1] ?? check?.[1];
    if (!label) continue;
    const owners = enabled.filter((name) => labelFits(label, name));
    if (owners.length !== 1 || !states.has(owners[0])) continue;
    const step = inbox ? message.slice(inbox[0].length) : check?.[2] ?? '';
    if (isFailure(step)) {
      states.set(owners[0], 'offline');
      continue;
    }
    if (checkedOnly.includes(owners[0])) {
      if (check) recordCheck(owners[0], check[2], phases, states);
      continue;
    }
    if (inbox && step.includes(FETCHED) && states.get(owners[0]) === 'none') states.set(owners[0], 'fetched');
  }
  return states;
}

const ALL_FILTER = `((${IMAP_FILTER}) OR (${CHECK_FILTER}))`;

/** Compare complete checks separately. An explicit failure from either source overrides a fetch. */
export async function readInboxSyncLog(
  targets: readonly string[],
  enabled: readonly string[],
  sinceMs: number,
  checkedOnly: readonly string[] = [],
  live?: Promise<string>,
): Promise<{ states: Map<string, InboxSyncLogState>; availabilityIssue?: LogAvailabilityIssue; liveFetches: Set<string> } | undefined> {
  const filter = checkedOnly.length ? ALL_FILTER : IMAP_FILTER;
  const [saved, streamed] = await Promise.all([
    showMailLog(sinceMs, `${MAIL_PREDICATE} AND ${filter}`).catch(() => undefined), live,
  ]);
  const states = parseFetches(saved ?? '', targets, enabled, sinceMs, checkedOnly);
  const observed = parseFetches(streamed ?? '', targets, enabled, sinceMs, checkedOnly);
  const unresolved = targets.filter(name => states.get(name) === 'none');
  const availabilityIssue = saved !== undefined && unresolved.length
    ? await checkAvailability(sinceMs, unresolved, states) : undefined;
  const liveFetches = new Set<string>();
  for (const name of targets) {
    if (observed.get(name) === 'offline') states.set(name, 'offline');
    if (states.get(name) !== 'none') continue;
    if (observed.get(name) === 'fetched') liveFetches.add(name);
    if (availabilityIssue === 'quarantined' || availabilityIssue === 'no_mail_lines') states.set(name, 'unavailable');
  }
  if (saved === undefined && !liveFetches.size && ![...states.values()].includes('offline')) return;
  return { states, availabilityIssue, liveFetches };
}

// Start before asking Mail to sync. Filter at the source rather than buffering all Mail activity.
// --timeout is in seconds. execFile also enforces a wall-clock deadline and bounds memory.
readInboxSyncLog.observe = async (signal: AbortSignal) => {
  const stream = queryMailLog(
    ['stream', '--timeout', String(Math.ceil(MAIL_APP_SYNC.SETTLE_MS / 1000))],
    `${MAIL_PREDICATE} AND ((${IMAP_FILTER} AND composedMessage CONTAINS "${FETCHED}") OR (${CHECK_FILTER}))`, signal,
  );
  const events = stream.then(({ stdout }) => String(stdout), () => '');
  // Wait for log's filter header so a fast account cannot finish while the observer is spawning.
  // Failure or a silent exit still releases the caller to run the normal saved-log check.
  await new Promise<void>(resolve => {
    stream.child?.stdout?.once('data', () => resolve());
    void events.then(() => resolve());
  });
  return { events };
};
