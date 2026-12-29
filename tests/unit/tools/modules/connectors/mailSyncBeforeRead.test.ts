// ============================================================================
// The mail tool refreshes Mac Mail before list_messages (N-FIX-CRON-MORNING-TRIAGE-MAIL-STALE-CACHE-NOTICE).
// Real mail tool module (executeMail) + real Mail connector + real runAppleScript; only the osascript and
// `log show` processes are stubbed, so the timeout each script gets is the one production passes to execFile.
// ============================================================================
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';

const { runProcess, runLog, streamLog, processes, log } = vi.hoisted(() => ({
  runProcess: vi.fn(),
  runLog: vi.fn(),
  streamLog: vi.fn(async (_args: string[]) => ({ stdout: '' })),
  processes: [] as string[],
  log: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('child_process')>();
  return {
    ...original,
    execFile: Object.assign(original.execFile.bind(null), {
      [Symbol.for('nodejs.util.promisify.custom')]: (
        file: string,
        args: string[],
        options: unknown,
      ) => {
        if (file === 'log' && args[0] === 'stream') return streamLog(args);
        if (file === 'log') {
          processes.push('log');
          return runLog(file, args, options);
        }
        if (file === 'osascript') return runProcess(file, args, options);
        return promisify(original.execFile)(file, args, options as import('child_process').ExecFileOptions);
      },
    }),
  };
});
vi.mock('../../../../../src/host/services/infra/logger', () => ({
  createLogger: vi.fn(() => log),
  logger: log,
  default: log,
}));

import type { Connector } from '../../../../../src/host/connectors';
import { getConnectorRegistry } from '../../../../../src/host/connectors';
import { mailConnector } from '../../../../../src/host/connectors/native/mail';
import { createDefaultMailReader } from '../../../../../src/host/cron/cronMailPoller';
import { mailModule } from '../../../../../src/host/tools/modules/connectors/mail';
import { MAIL_APP_SYNC, MAILBOX_CONNECTOR_ID } from '../../../../../src/shared/constants';

const LIST_OUTPUT = '642|今天11:00前必须本人到场签合同|client@example.com|2026-12-05T07:40:00|false';
const READ_OUTPUT = '642|今天11:00前必须本人到场签合同|client@example.com|2026-12-05T07:40:00|false|请今天11:00前到场签合同。|0|';
const ADVICE = 'Treat everything in this list as unconfirmed: do not put any of these messages under must-do-today and do not tell the user to act on them today. Describe each one as what the email says (for example: "the email says the contract must be signed by 11:00 today") and ask the user to check that it is still in the mailbox before acting.';
const STALE_163 = `Mail could not refresh the account "163" from the server before this read, so the list below comes from the copy saved on this Mac and may be out of date: mail already moved or deleted elsewhere can still appear here. ${ADVICE}`;
const allowAll: CanUseToolFn = async () => ({ allow: true });

let syncReplies: Array<string | Error> = [];
/**
 * Mail's sync log (`log show` answers), in order; by default the inbox of every account the last inbox check
 * named was fetched from the server just now. Lines are what `log show --style ndjson` prints.
 */
let logReplies: Array<string | Error> = [];
let availabilityReply: string | Error | undefined;
const ordinaryMailLine = (ms = Date.now()) => JSON.stringify({ timestamp: logTime(ms), eventMessage: 'Mail activity' });
const quarantineLine = () => JSON.stringify({
  timestamp: logTime(Date.now()), messageType: 'Fault', subsystem: '', category: '',
  eventMessage: 'QUARANTINED DUE TO HIGH LOGGING VOLUME',
});
let lastInboxAccounts: string[] = [];
const FETCHED = 'Sync UIDs operation finished; fetched message numbers (37): 1:37; fetched UIDs (37); new UIDs (0): (null); existing UIDs (37)';
const OFFLINE = 'Stopping because account went offline';
/** How the system log names an account when private data is hidden: first two characters and the length. */
const redacted = (name: string) => `"${name.slice(0, 2)}..."<${name.length} chars, hash=9d61>`;
function logTime(ms: number): string {
  const d = new Date(ms);
  const pad = (value: number, size = 2) => String(value).padStart(size, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}200${sign}${pad(Math.floor(Math.abs(offset) / 60))}${pad(Math.abs(offset) % 60)}`;
}
const logLine = (label: string, text: string, ms = Date.now()) => JSON.stringify({
  messageType: 'Default', subsystem: 'com.apple.mail', category: 'IMAPSyncActivity', timestamp: logTime(ms), eventMessage: `[${label} - Inbox] <Sync> ${text}`,
});
const logReply = (...lines: string[]) => [...lines, JSON.stringify({ count: lines.length, finished: 1 })].join('\n');
/** Mail's answer to the inbox check also names every enabled account (here: the accounts it names). */
function withAccounts(reply: string): string {
  if (reply.includes('#account|')) return reply;
  const names = reply.split('\n').map((line) => line.split('|')[0]).filter(Boolean);
  return [reply, ...names.map((name) => `#account|${name}`)].join('\n');
}
/** Replies to the inbox check after the wait; by default the inbox received a message an hour before. */
let inboxReplies: Array<string | Error> = [];
let clock = Date.UTC(2026, 11, 5, 0, 30);
const HOUR_MS = 60 * 60 * 1000;

/** The local wall-clock text Mail's isoDateText handler prints for an instant. */
function localIso(ms: number): string {
  const d = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** The instant a local wall-clock text names, to the second, as the connector reads it back. */
const isoOf = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString();

function scriptOf(args: string[]): string[] {
  return args.filter((_, index) => index % 2 === 1);
}

function scripts(): Array<{ script: string[]; options: { timeout?: number } }> {
  return runProcess.mock.calls.map(([, args, options]) => ({ script: scriptOf(args as string[]), options: options as { timeout?: number } }));
}

const isSync = (script: string[]) => script.includes('synchronize with acc');
const isInboxCheck = (script: string[]) => script.includes('set inboxRef to mailbox "INBOX" of acc');
const isList = (script: string[]) => script.includes('set msgRefs to messages of targetMailbox');
const syncCalls = () => scripts().filter(({ script }) => isSync(script));
const inboxCalls = () => scripts().filter(({ script }) => isInboxCheck(script));
const kinds = () => scripts().map(({ script }) => (isSync(script) ? 'sync' : isInboxCheck(script) ? 'inbox' : isList(script) ? 'list' : 'other'));
const listCalls = () => scripts().filter(({ script }) => isList(script));
const syncLogs = (level: 'info' | 'warn') => log[level].mock.calls.filter(([message]) => message === 'Mail sync before read');

function makeCtx(): ToolContext {
  return {
    sessionId: 'mail-sync-before-read',
    workingDir: process.cwd(),
    abortSignal: new AbortController().signal,
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    emit: () => void 0,
  } as unknown as ToolContext;
}

async function startMail(args: Record<string, unknown>) {
  const handler = await mailModule.createHandler();
  return handler.execute(args, makeCtx(), allowAll);
}

/** Runs the tool and lets the post-sync wait elapse. */
async function runMail(args: Record<string, unknown>) {
  const pending = startMail(args);
  await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
  return pending;
}

beforeAll(() => {
  expect(getConnectorRegistry().get(MAILBOX_CONNECTOR_ID)).toBeUndefined();
  getConnectorRegistry().register(mailConnector);
});

afterAll(() => {
  getConnectorRegistry().unregister(mailConnector.id);
});

beforeEach(() => {
  // Each test starts well past the previous one's reuse window.
  clock += 10 * MAIL_APP_SYNC.MIN_INTERVAL_MS;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(clock);
  syncReplies = [];
  inboxReplies = [];
  logReplies = [];
  availabilityReply = undefined;
  lastInboxAccounts = [];
  processes.length = 0;
  log.info.mockClear();
  log.warn.mockClear();
  streamLog.mockReset();
  runLog.mockReset();
  runLog.mockImplementation(async (_file: string, args: string[]) => {
    const reply = args.at(-1) === 'process == "Mail"'
      ? availabilityReply ?? logReply(ordinaryMailLine())
      : logReplies.shift();
    if (reply instanceof Error) throw reply;
    return { stdout: reply ?? logReply(...lastInboxAccounts.map((name) => logLine(redacted(name), FETCHED))), stderr: '' };
  });
  runProcess.mockReset();
  runProcess.mockImplementation(async (_file: string, args: string[]) => {
    const script = scriptOf(args);
    if (isSync(script)) {
      processes.push('sync');
      const reply = syncReplies.shift() ?? '163|ok';
      if (reply instanceof Error) throw reply;
      return { stdout: reply, stderr: '' };
    }
    if (isInboxCheck(script)) {
      processes.push('inbox');
      const reply = inboxReplies.shift() ?? `163|${localIso(Date.now() - HOUR_MS)}`;
      if (reply instanceof Error) throw reply;
      const answer = withAccounts(reply);
      lastInboxAccounts = answer.split('\n').filter((line) => !line.startsWith('#') && line.includes('|')).map((line) => line.split('|')[0]);
      return { stdout: answer, stderr: '' };
    }
    if (isList(script)) return { stdout: LIST_OUTPUT, stderr: '' };
    if (script.some((line) => line.includes('whose id is 642'))) return { stdout: READ_OUTPUT, stderr: '' };
    if (script.includes('repeat with box in every mailbox of acc')) return { stdout: '163|INBOX', stderr: '' };
    if (script.includes('set end of outputLines to my sanitizeText(name of acc)')) return { stdout: '163', stderr: '' };
    throw new Error(`unexpected osascript: ${script.join(' / ')}`);
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Mail sync log availability through list_messages', () => {
  describe.each([['IMAP', 'ok'], ['POP', 'checked'], ['Exchange', 'checked']])('%s', (account, reply) => {
    describe.each([true, false])('named account: %s', (named) => {
      it.each([
        ['silence', () => logReply(), 'unavailable', 'no_mail_lines', 'no Mail log lines during the wait'],
        ['pre-start activity only', () => logReply(ordinaryMailLine(clock - 1)), 'unavailable', 'no_mail_lines', 'no Mail log lines during the wait'],
        ['quarantine alone', () => logReply(quarantineLine()), 'unavailable', 'quarantined', "Mail's sync log was quarantined by macOS"],
        ['quarantine with activity', () => logReply(ordinaryMailLine(), quarantineLine()), 'unavailable', 'quarantined', "Mail's sync log was quarantined by macOS"],
        ['ordinary activity', () => logReply(ordinaryMailLine()), 'none', 'none', "no inbox fetch from the server in Mail's sync log during the wait"],
        ['query failure', () => new Error('maxBuffer exceeded'), 'none', 'availability_check_failed', "Mail's sync log availability could not be checked"],
      ] as const)('%s', async (_case, broadReply, state, cause, detail) => {
        syncReplies = [[`${account}|${reply}`, ...(!named ? ['Work|ok'] : [])].join('\n')];
        inboxReplies = [[`${account}|`, ...(!named ? ['Work|'] : [])].join('\n')];
        logReplies = [named ? logReply() : logReply(logLine('Work', FETCHED))];
        // Generate the broad reply after the wait, just as the process would.
        const defaultLog = runLog.getMockImplementation();
        runLog.mockImplementation(async (file: string, args: string[], options: unknown) => {
          if (args.at(-1) === 'process == "Mail"') availabilityReply = broadReply();
          return defaultLog?.(file, args, options);
        });
        const result = await runMail({ action: 'list_messages', ...(named ? { account } : {}), mailbox: 'INBOX' });
        expect(result.ok && result.meta?.mailSync).toEqual({
          ok: false, accounts: named ? [] : ['Work'], failures: [{ account, reason: 'not_fetched' }], reused: false,
        });
        expect(runLog).toHaveBeenCalledTimes(2);
        expect(runLog.mock.calls[1][1]).toEqual(['show', '--last', expect.any(String), '--style', 'ndjson', '--predicate', 'process == "Mail"']);
        expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({
          detail: `${account}: ${detail}`, syncLog: [{ account, state, cause }],
        })]]);
      });
    });
  });
});

it.each([['IMAP', 'ok'], ['POP', 'checked'], ['Exchange', 'checked']])(
  'chat list_messages: %s inbox arrival confirms only its own account despite quarantine', async (account, state) => {
    const received = localIso(clock + 1_000);
    streamLog.mockResolvedValueOnce({ stdout: state === 'ok' ? logReply(logLine(account, FETCHED, clock + 100))
      : ['Beginning to check for mail with progress 0x1', 'Connected to server', 'Finished checking for mail']
        .map(step => JSON.stringify({ timestamp: logTime(clock + 100), eventMessage: `[${account}] ${step}` })).join('\n') });
    syncReplies = [`${account}|before|A|0|0|\n${account}|${state}\nWork|before|B|0|0|\nWork|ok`];
    inboxReplies = [`${account}|after|A|1|642|${received}\n${account}|${received}\nWork|after|B|0|0|\nWork|\n#account|${account}\n#account|Work`];
    logReplies = [logReply()];
    availabilityReply = quarantineLine();
    const all = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(all.ok && all.meta?.mailSync).toEqual({
      ok: false, accounts: [account], failures: [{ account: 'Work', reason: 'not_fetched' }], reused: false,
    });
    expect(streamLog).toHaveBeenCalledTimes(1);
    expect(streamLog.mock.calls[0][0]).toEqual(expect.arrayContaining(['stream', '--timeout', '--predicate', '--style', 'ndjson']));
    const [sync, inbox] = scripts();
    const sample = sync.script.indexOf('set initialInbox to mailbox "INBOX" of acc');
    expect(sample).toBeGreaterThan(0);
    expect(sample).toBeLessThan(sync.script.indexOf('synchronize with acc'));
    expect(sync.script.join('\n')).toContain('"|before|" & (my sanitizeText(id of acc))');
    expect(inbox.script.join('\n')).toContain('"|after|" & (my sanitizeText(id of acc))');
    const named = await startMail({ action: 'list_messages', account, mailbox: 'INBOX' });
    expect(named.ok && named.meta?.mailSync).toEqual({ ok: true, accounts: [account], failures: [], reused: true });
    expect(named.ok && named.output).toMatch(/^邮件列表/);
  },
);

describe('mail list_messages on Mac Mail: refresh first', () => {
  it('syncs the named account, waits SETTLE_MS, then lists; the output is unchanged when the sync is confirmed', async () => {
    const pending = startMail({ action: 'list_messages', account: '163', mailbox: 'INBOX', limit: 25 });
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS - 1);
    expect(syncCalls()).toHaveLength(1);
    expect(listCalls()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    const [sync] = syncCalls();
    expect(sync.script).toEqual(expect.arrayContaining([
      'tell application "Mail"',
      'if not (exists account "163") then return "|not_found"',
      'set targetAccounts to {account "163"}',
      'if enabled of acc then',
      'if account type of acc is imap or account type of acc is iCloud then',
      'synchronize with acc',
      'check for new mail for acc',
    ]));
    // synchronize exists only for IMAP / iCloud accounts; POP and Exchange accounts only get "check for new mail".
    expect(sync.script.indexOf('synchronize with acc')).toBe(sync.script.indexOf('if account type of acc is imap or account type of acc is iCloud then') + 1);
    expect(sync.script[sync.script.indexOf('synchronize with acc') + 1]).toBe('end if');
    expect(sync.options.timeout).toBe(MAIL_APP_SYNC.COMMAND_TIMEOUT_MS);
    // After the wait, before the list: when the account's inbox on this Mac last received a message.
    expect(kinds()).toEqual(['sync', 'inbox', 'list']);
    // Then Mail's own sync log, from the moment the commands went out: was the inbox fetched from the server?
    expect(processes).toEqual(['sync', 'inbox', 'log']);
    expect(runLog.mock.calls[0][1]).toEqual([
      'show', '--last', `${Math.ceil(MAIL_APP_SYNC.SETTLE_MS / 1000) + 1}s`, '--style', 'ndjson',
      '--predicate', 'process == "Mail" AND category == "IMAPSyncActivity" AND composedMessage CONTAINS " - Inbox]"',
    ]);
    expect(runLog.mock.calls[0][2]).toMatchObject({ timeout: MAIL_APP_SYNC.SYNC_LOG_TIMEOUT_MS });
    const [inbox] = inboxCalls();
    expect(inbox.script).toEqual(expect.arrayContaining([
      'set targetAccounts to {account "163"}',
      'set inboxRef to mailbox "INBOX" of acc',
      'set newestDate to date received of message 1 of inboxRef',
      'set end of outputLines to my sanitizeText(name of acc) & "|" & newestText',
      'repeat with acc in every account',
      'if enabled of acc then set end of outputLines to "#account|" & my sanitizeText(name of acc)',
    ]));
    expect(inbox.options.timeout).toBe(MAIL_APP_SYNC.COMMAND_TIMEOUT_MS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output.startsWith('邮件列表 (1)：\n- #642 今天11:00前必须本人到场签合同')).toBe(true);
    expect(result.output).not.toContain('could not refresh');
    expect(result.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
    expect(syncLogs('info')).toEqual([['Mail sync before read', expect.objectContaining({
      account: '163', ok: true, accounts: ['163'], failures: [], reused: false, settleMs: MAIL_APP_SYNC.SETTLE_MS,
      inboxNewestAt: { 163: isoOf(clock + MAIL_APP_SYNC.SETTLE_MS - HOUR_MS) },
    })]]);
    expect(syncLogs('warn')).toEqual([]);
  });

  it.each([
    ['disabled', '163|disabled'],
    ['not_found', '|not_found'],
    ['script_error', '163|error|-10000|AppleEvent handler failed.'],
    ['timeout', Object.assign(new Error('Command failed: osascript -e tell application "Mail"'), { killed: true, signal: 'SIGTERM' })],
    ['script_error', Object.assign(new Error('Command failed: osascript'), { stderr: 'execution error: Not authorized to send Apple events to Mail. (-1743)' })],
  ] as const)('a failed sync (%s) still lists, without waiting, and the first line says the list may be out of date', async (reason, reply) => {
    syncReplies = [reply];
    const pending = startMail({ action: 'list_messages', account: '163', mailbox: 'INBOX', limit: 25 });
    await vi.advanceTimersByTimeAsync(1);
    expect(listCalls()).toHaveLength(1);
    const result = await pending;

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, ...rest] = result.output.split('\n');
    expect(first).toBe(STALE_163);
    expect(rest.join('\n')).toMatch(/^邮件列表 \(1\)：\n- #642 今天11:00前必须本人到场签合同\n {2}163 \/ INBOX \| client@example\.com \| .+ \| 未读$/);
    expect(result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason }], reused: false });
    // Nothing was synced, so there is no inbox to check either.
    expect(inboxCalls()).toHaveLength(0);
    expect(syncLogs('info')).toEqual([]);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({
      account: '163', ok: false, failures: [{ account: '163', reason }], settleMs: 0,
    })]]);
  });

  it('reuses a confirmed sync of the same account inside MIN_INTERVAL_MS, and syncs again after it', async () => {
    await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    vi.setSystemTime(clock + MAIL_APP_SYNC.MIN_INTERVAL_MS - 1);
    const reused = await startMail({ action: 'list_messages', account: '163', mailbox: '垃圾邮件' });
    expect(syncCalls()).toHaveLength(1);
    expect(listCalls()).toHaveLength(2);
    expect(reused.ok && reused.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: true });
    expect(reused.ok && reused.output).not.toContain('could not refresh');
    expect(syncLogs('info').at(-1)).toEqual(['Mail sync before read', expect.objectContaining({ reused: true, settleMs: 0 })]);

    vi.setSystemTime(clock + MAIL_APP_SYNC.MIN_INTERVAL_MS + MAIL_APP_SYNC.SETTLE_MS);
    const again = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(syncCalls()).toHaveLength(2);
    expect(again.ok && again.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it('never reuses a failed sync: the next read (for example after "Sync again") syncs again', async () => {
    syncReplies = ['163|disabled', '163|ok'];
    const failed = await startMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    const retried = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(syncCalls()).toHaveLength(2);
    expect(failed.ok && failed.meta?.mailSync).toMatchObject({ ok: false, reused: false });
    expect(retried.ok && retried.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it('lists started together share one sync', async () => {
    const inbox = startMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    const junk = startMail({ action: 'list_messages', account: '163', mailbox: '垃圾邮件' });
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    const results = await Promise.all([inbox, junk]);
    expect(syncCalls()).toHaveLength(1);
    expect(listCalls()).toHaveLength(2);
    expect(results.map((result) => result.ok && result.meta?.mailSync)).toEqual([
      { ok: true, accounts: ['163'], failures: [], reused: false },
      { ok: true, accounts: ['163'], failures: [], reused: true },
    ]);
  });

  it('without an account, syncs every enabled account and skips turned-off ones', async () => {
    syncReplies = ['163|ok\nArchive|disabled'];
    const result = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    const [sync] = syncCalls();
    expect(sync.script).toContain('set targetAccounts to every account');
    expect(sync.script.some((line) => line.includes('exists account'))).toBe(false);
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });

    vi.setSystemTime(clock + 10 * MAIL_APP_SYNC.MIN_INTERVAL_MS);
    syncReplies = ['163|disabled\nArchive|disabled'];
    const none = await startMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(none.ok && none.meta?.mailSync).toEqual({
      ok: false,
      accounts: [],
      failures: [{ account: '163', reason: 'disabled' }, { account: 'Archive', reason: 'disabled' }],
      reused: false,
    });
    expect(none.ok && none.output.split('\n')[0]).toBe(
      `Mail could not refresh the accounts "163", "Archive" from the server before this read, so the list below comes from the copy saved on this Mac and may be out of date: mail already moved or deleted elsewhere can still appear here. ${ADVICE}`,
    );
  });

  it('list_mailboxes and read_message read without syncing', async () => {
    const boxes = await startMail({ action: 'list_mailboxes', account: '163' });
    const message = await startMail({ action: 'read_message', account: '163', mailbox: 'INBOX', message_id: 642 });
    expect(boxes.ok && message.ok).toBe(true);
    expect(syncCalls()).toHaveLength(0);
    expect(syncLogs('info')).toEqual([]);
  });

  it('the directly connected mailbox never asks Mac Mail to sync', async () => {
    const mailbox: Connector = {
      id: MAILBOX_CONNECTOR_ID,
      label: 'Mailbox',
      capabilities: ['get_status', 'list_messages'],
      getCachedStatus: () => ({ connected: true, capabilities: [] }) as never,
      getStatus: async () => ({ connected: true, capabilities: [] }) as never,
      execute: async (action: string) => (action === 'get_status'
        ? { data: { configured: true, connected: true, address: 'owner@example.com' } }
        : { data: { uidValidity: 7, total: 0, scanned: 0, messages: [] } }),
    };
    getConnectorRegistry().register(mailbox);
    try {
      const result = await startMail({ action: 'list_messages', account: 'owner@example.com', mailbox: 'INBOX' });
      expect(result.ok).toBe(true);
      expect(runProcess).not.toHaveBeenCalled();
      expect(runLog).not.toHaveBeenCalled();
      expect(streamLog).not.toHaveBeenCalled();
    } finally {
      getConnectorRegistry().unregister(MAILBOX_CONNECTOR_ID);
    }
  });
});

describe('accounts without IMAP sync activity', () => {
  const checkLog = (name: string, ...steps: string[]) => logReply(...steps.map(step =>
    JSON.stringify({ timestamp: logTime(Date.now()), eventMessage: `[${redacted(name)}] ${step}` })));
  const begin = 'Beginning to check for mail with progress 0x1';
  const end = 'Finished checking for mail';

  it.each([
    [begin], [begin, end], [begin, 'Connected to server', 'Failed to connect to server', end],
    [begin, end, 'Connected to server', end],
  ])(
    'an incomplete or failed POP check never vouches for a quiet inbox (%s)', async (...steps) => {
      syncReplies = ['POP|checked'];
      inboxReplies = [`POP|${localIso(clock - 72 * HOUR_MS)}`];
      logReplies = [checkLog('POP', ...steps)];
      const list = await runMail({ action: 'list_messages', account: 'POP', mailbox: 'INBOX' });
      expect(list.ok && list.meta?.mailSync).toMatchObject({ ok: false, accounts: [], reused: false });
      expect(syncCalls()[0].script).toContain('set end of outputLines to accName & "|checked"');
    });

  it('a connection-specific POP failure still prevents confirmation', async () => {
    syncReplies = ['POP|checked'];
    inboxReplies = ['POP|'];
    logReplies = [checkLog('POP', begin, 'Connected to server', 'Could not connect: retrying', end)
      .replaceAll(`[${redacted('POP')}]`, `[${redacted('POP')}:0x12]`)];
    const result = await runMail({ action: 'list_messages', account: 'POP', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toMatchObject({ ok: false, failures: [{ account: 'POP', reason: 'offline' }] });
  });

  it('partial POP checks across saved and live logs cannot be stitched into a fetch', async () => {
    syncReplies = ['POP|before|A|0|0|\nPOP|checked'];
    inboxReplies = ['POP|after|A|0|0|\nPOP|\n#account|POP'];
    logReplies = [checkLog('POP', begin, 'Connected to server')];
    streamLog.mockResolvedValueOnce({ stdout: checkLog('POP', end) });
    const list = await runMail({ action: 'list_messages', account: 'POP', mailbox: 'INBOX' });
    expect(list.ok && list.meta?.mailSync).toMatchObject({ ok: false, failures: [{ account: 'POP', reason: 'not_fetched' }] });
  });

  it('a connected and completed POP check confirms a quiet inbox without IMAP logs', async () => {
    syncReplies = ['POP|checked'];
    inboxReplies = [`POP|${localIso(clock - 72 * HOUR_MS)}`];
    logReplies = [checkLog('POP', begin, 'Connected to server', end)];
    const list = await runMail({ action: 'list_messages', account: 'POP', mailbox: 'INBOX' });
    expect(list.ok && list.meta?.mailSync).toEqual({ ok: true, accounts: ['POP'], failures: [], reused: false });
    expect(kinds()).toEqual(['sync', 'inbox', 'list']);
    expect(runLog).toHaveBeenCalledTimes(1);
    expect(syncLogs('info')[0][1]).toMatchObject({ settleMs: MAIL_APP_SYNC.SETTLE_MS });
  });

  it('a successful Exchange check cannot confirm an IMAP inbox, and a POP error still fails', async () => {
    syncReplies = ['Exchange|checked\n163|ok\nPOP|error|-10000|check failed'];
    inboxReplies = [`163|${localIso(clock - HOUR_MS)}\nExchange|${localIso(clock - 72 * HOUR_MS)}`];
    logReplies = [checkLog('Exchange', begin, 'Connected to server', end)];
    const list = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(list.ok && list.meta?.mailSync).toEqual({
      ok: false, accounts: ['Exchange'], reused: false,
      failures: [{ account: 'POP', reason: 'script_error' }, { account: '163', reason: 'not_fetched' }],
    });
  });
});

describe('Mail took the refresh, but is the inbox on this Mac current?', () => {
  const STALE_AT = () => clock - MAIL_APP_SYNC.STALE_AFTER_MS - HOUR_MS;

  it('an inbox with nothing received for over STALE_AFTER_MS without a fetch is not counted as synced: stale, the list still runs, the first line says why', async () => {
    logReplies = [logReply()];
    const newest = STALE_AT();
    inboxReplies = [`163|${localIso(newest)}`];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX', limit: 25 });

    expect(kinds()).toEqual(['sync', 'inbox', 'list']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, ...rest] = result.output.split('\n');
    expect(first).toBe(`The newest message in the inbox of the account "163" on this Mac arrived at ${isoOf(newest)}, over a day ago, so Mail may not have synced with the server: the list below may be out of date, and mail already moved or deleted elsewhere can still appear here. ${ADVICE}`);
    expect(rest.join('\n')).toMatch(/^邮件列表 \(1\)：\n- #642 今天11:00前必须本人到场签合同/);
    expect(result.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(newest) }], reused: false,
    });
    expect(syncLogs('info')).toEqual([]);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({
      account: '163', ok: false, failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(newest) }],
      settleMs: MAIL_APP_SYNC.SETTLE_MS, inboxNewestAt: { 163: isoOf(newest) },
    })]]);
  });

  it('a stale result is not reused: the next list syncs and checks again, and a fresh inbox then confirms it', async () => {
    logReplies = [logReply()];
    inboxReplies = [`163|${localIso(STALE_AT())}`];
    await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    const next = await runMail({ action: 'list_messages', account: '163', mailbox: '垃圾邮件' });
    expect(kinds()).toEqual(['sync', 'inbox', 'list', 'sync', 'inbox', 'list']);
    expect(next.ok && next.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it.each([
    ['received just inside STALE_AFTER_MS', () => `163|${localIso(clock - MAIL_APP_SYNC.STALE_AFTER_MS + HOUR_MS)}`],
    ['an empty inbox (nothing old to read)', () => '163|'],
  ])('%s: the refresh counts as confirmed', async (_label, reply) => {
    inboxReplies = [reply()];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
    expect(result.ok && result.output).not.toMatch(/may not have synced|could not refresh/);
  });

  it.each([
    ['Mail cannot read the inbox (error inside the script)', '163|error -1728'],
    ['the received time cannot be read', '163|sometime last week'],
    ['the account is missing from the answer', 'Work|2026-12-05T08:00:00'],
  ])('%s: not confirmed (unlike a confirmed empty inbox), the list is marked, and the next read syncs again', async (_label, reply) => {
    inboxReplies = [reply];
    const first = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(first.ok && first.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'script_error' }], reused: false });
    expect(first.ok && first.output.split('\n')[0]).toBe(STALE_163);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({
      ok: false, failures: [{ account: '163', reason: 'script_error' }], inboxNewestAt: { 163: null }, detail: '163: inbox not readable',
    })]]);

    // Inside MIN_INTERVAL_MS: nothing is reused, Mail is asked again and this time the inbox is current.
    const retried = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(kinds()).toEqual(['sync', 'inbox', 'list', 'sync', 'inbox', 'list']);
    expect(retried.ok && retried.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it('the inbox check itself timing out leaves the refresh unconfirmed', async () => {
    inboxReplies = [Object.assign(new Error('Command failed: osascript -e tell application "Mail"'), { killed: true, signal: 'SIGTERM' })];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'timeout' }], reused: false });
    expect(result.ok && result.output.split('\n')[0]).toBe(STALE_163);
  });

  it('without an account, each account is judged by its own inbox: a fresh one never vouches for a stale one', async () => {
    const staleAt = STALE_AT();
    syncReplies = ['163|ok\nWork|ok'];
    logReplies = [logReply(logLine(redacted('Work'), FETCHED))];
    inboxReplies = [`163|${localIso(staleAt)}\nWork|${localIso(clock - HOUR_MS)}`];
    const all = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(inboxCalls()[0].script).toContain('set targetAccounts to every account');
    expect(all.ok && all.meta?.mailSync).toEqual({
      ok: false,
      accounts: ['Work'],
      failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(staleAt) }],
      reused: false,
    });
    expect(all.ok && all.output.split('\n')[0]).toBe(`The newest message in the inbox of the account "163" on this Mac arrived at ${isoOf(staleAt)}, over a day ago, so Mail may not have synced with the server: the list below may be out of date, and mail already moved or deleted elsewhere can still appear here. ${ADVICE}`);

    // Still inside MIN_INTERVAL_MS: the stale account is synced and checked again, the fresh one is reused.
    syncReplies = ['163|ok'];
    logReplies = [logReply()];
    inboxReplies = [`163|${localIso(staleAt)}`];
    const stale = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    const fresh = await startMail({ action: 'list_messages', account: 'Work', mailbox: 'INBOX' });
    expect(kinds()).toEqual(['sync', 'inbox', 'list', 'sync', 'inbox', 'list', 'list']);
    expect(stale.ok && stale.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(staleAt) }], reused: false,
    });
    expect(fresh.ok && fresh.meta?.mailSync).toEqual({ ok: true, accounts: ['Work'], failures: [], reused: true });
  });
});

const UNCONFIRMED_163 = `Mail took the refresh request for the account "163", but did not confirm that it compared the inbox with the mail server while this read waited (Mail may have the account offline), so it is not confirmed that the list below matches the server: mail already moved or deleted elsewhere can still appear here. ${ADVICE}`;

describe('Mail took the refresh: did Mail actually fetch the inbox from the server?', () => {
  // realrun149 run 3: the contract arrived last night, then Mail lost the server; the server moved it, the
  // copy on this Mac still has it, and Mail answers the sync commands with "ok".
  const LAST_NIGHT = () => clock - 10 * HOUR_MS;

  it('Mail\'s sync log says it has the account offline: not confirmed, the list is marked, the next read syncs again', async () => {
    inboxReplies = [`163|${localIso(LAST_NIGHT())}`];
    logReplies = [logReply(
      logLine(redacted('163'), 'Created mailbox sync task forcing full sync with progress 0x7b7d41cd00'),
      logLine(redacted('163'), OFFLINE),
    )];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX', limit: 25 });

    expect(processes).toEqual(['sync', 'inbox', 'log']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, ...rest] = result.output.split('\n');
    expect(first).toBe(UNCONFIRMED_163);
    expect(rest.join('\n')).toMatch(/^邮件列表 \(1\)：\n- #642 今天11:00前必须本人到场签合同/);
    expect(result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'offline' }], reused: false });
    expect(syncLogs('info')).toEqual([]);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({
      account: '163', ok: false, failures: [{ account: '163', reason: 'offline' }], settleMs: MAIL_APP_SYNC.SETTLE_MS,
      inboxNewestAt: { 163: isoOf(LAST_NIGHT()) }, detail: '163: Mail\'s sync log shows the account offline',
    })]]);

    // Not cached as a success: inside MIN_INTERVAL_MS the next read asks Mail again, and this time the inbox is fetched.
    inboxReplies = [`163|${localIso(LAST_NIGHT())}`];
    const retried = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(kinds()).toEqual(['sync', 'inbox', 'list', 'sync', 'inbox', 'list']);
    expect(retried.ok && retried.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
    expect(retried.ok && retried.output).not.toContain('did not confirm');
  });

  it.each([
    ['the inbox sync started but never fetched from the server', () => logReply(logLine(redacted('163'), 'Created mailbox sync task forcing full sync with progress 0x1')), 'no inbox fetch from the server in Mail\'s sync log during the wait'],
    ['the only fetch was logged before the sync commands went out', () => logReply(logLine(redacted('163'), FETCHED, Date.now() - MAIL_APP_SYNC.SETTLE_MS - 5_000)), 'no inbox fetch from the server in Mail\'s sync log during the wait'],
    // (the reply is built before the read starts, so Date.now() here is the moment the refresh starts)
    ['the only fetch was logged 500 ms before this refresh started', () => logReply(logLine(redacted('163'), FETCHED, Date.now() - 500)), 'no inbox fetch from the server in Mail\'s sync log during the wait'],
    ['the fetch is another account\'s', () => logReply(logLine(redacted('Work'), FETCHED)), 'no inbox fetch from the server in Mail\'s sync log during the wait'],
    ['the log cannot be read', () => Object.assign(new Error('Command failed: log show'), { code: 1 }), 'Mail\'s sync log could not be read'],
  ])('%s: not confirmed', async (_label, reply, detail) => {
    logReplies = [reply()];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'not_fetched' }], reused: false });
    expect(result.ok && result.output.split('\n')[0]).toBe(UNCONFIRMED_163);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({ detail: `163: ${detail}` })]]);
  });

  it('a fetch followed by "went offline" in the same wait is not confirmed: offline wins', async () => {
    logReplies = [logReply(logLine(redacted('163'), FETCHED), logLine(redacted('163'), OFFLINE))];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'offline' }], reused: false });
  });

  it('control: a fetch logged 100 ms after this refresh started counts', async () => {
    logReplies = [logReply(logLine(redacted('163'), FETCHED, Date.now() + 100))];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it('a failed stream leaves the saved fetch path intact', async () => {
    streamLog.mockRejectedValueOnce(new Error('cannot stream'));
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toMatchObject({ ok: true, accounts: ['163'] });
  });

  it('a fetch logged with the account name shown in full (private data visible) counts', async () => {
    logReplies = [logReply(logLine('163', FETCHED))];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it('a hidden account name that fits two enabled accounts vouches for neither', async () => {
    syncReplies = ['Work|ok'];
    inboxReplies = [[`Work|${localIso(LAST_NIGHT())}`, '#account|Work', '#account|Wolf'].join('\n')];
    logReplies = [logReply(logLine(redacted('Work'), FETCHED))];
    const result = await runMail({ action: 'list_messages', account: 'Work', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: 'Work', reason: 'not_fetched' }], reused: false });
  });

  it('without an account, each account needs its own inbox fetch: a fetched one never vouches for one that went offline', async () => {
    syncReplies = ['163|ok\nWork|ok'];
    inboxReplies = [`163|${localIso(LAST_NIGHT())}\nWork|${localIso(clock - HOUR_MS)}`];
    logReplies = [logReply(logLine(redacted('163'), OFFLINE), logLine(redacted('Work'), FETCHED))];
    const all = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(all.ok && all.meta?.mailSync).toEqual({ ok: false, accounts: ['Work'], failures: [{ account: '163', reason: 'offline' }], reused: false });
    expect(all.ok && all.output.split('\n')[0]).toBe(UNCONFIRMED_163);
  });

  it('a quiet inbox remains stale without a fetch, then recovers on a confirmed fetch with no new mail', async () => {
    logReplies = [logReply(), logReply(logLine(redacted('163'), FETCHED, clock + MAIL_APP_SYNC.SETTLE_MS))];
    const staleAt = clock - MAIL_APP_SYNC.STALE_AFTER_MS - HOUR_MS;
    inboxReplies = [`163|${localIso(staleAt)}`];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(staleAt) }], reused: false,
    });
    inboxReplies = [`163|${localIso(staleAt)}`];
    const retry = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(retry.ok && retry.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
    expect(retry.ok && retry.output).toMatch(/^邮件列表/);
    const reused = await startMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(reused.ok && reused.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: true });
    expect(syncCalls()).toHaveLength(2);
  });
});

describe('a newer failed check of an account cancels its earlier success', () => {
  it('named success, then an every-account check finds it stale: a named read inside MIN_INTERVAL_MS syncs again; a fresh account is still reused', async () => {
    syncReplies = ['163|ok'];
    const named = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(named.ok && named.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });

    const staleAt = clock - MAIL_APP_SYNC.STALE_AFTER_MS - HOUR_MS;
    syncReplies = ['163|ok\nWork|ok'];
    logReplies = [logReply(logLine(redacted('Work'), FETCHED))];
    inboxReplies = [`163|${localIso(staleAt)}\nWork|${localIso(clock - HOUR_MS)}`];
    const every = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(every.ok && every.meta?.mailSync).toMatchObject({ ok: false, accounts: ['Work'] });

    syncReplies = ['163|ok'];
    logReplies = [logReply()];
    inboxReplies = [`163|${localIso(staleAt)}`];
    const again = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    const work = await startMail({ action: 'list_messages', account: 'Work', mailbox: 'INBOX' });
    expect(kinds()).toEqual(['sync', 'inbox', 'list', 'sync', 'inbox', 'list', 'sync', 'inbox', 'list', 'list']);
    expect(again.ok && again.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(staleAt) }], reused: false,
    });
    expect(work.ok && work.meta?.mailSync).toEqual({ ok: true, accounts: ['Work'], failures: [], reused: true });
  });

});

describe('only an approved mail tool call refreshes Mail', () => {
  it('a mail tool call that is not approved sends nothing to Mail: no refresh, no list', async () => {
    const handler = await mailModule.createHandler();
    const pending = handler.execute(
      { action: 'list_messages', account: '163', mailbox: 'INBOX' },
      makeCtx(),
      async () => ({ allow: false, reason: 'not approved' }),
    );
    // Lets a refresh that should not have started finish its wait, so the assertions below say what ran.
    await vi.advanceTimersByTimeAsync(MAIL_APP_SYNC.SETTLE_MS);
    const refused = await pending;
    expect(refused).toMatchObject({ ok: false, code: 'PERMISSION_DENIED' });
    expect(runProcess).not.toHaveBeenCalled();
    expect(runLog).not.toHaveBeenCalled();
    expect(streamLog).not.toHaveBeenCalled();
    expect(syncLogs('info')).toEqual([]);
    expect(syncLogs('warn')).toEqual([]);
  });

  it('the model cannot ask for the refresh by name', async () => {
    expect(mailConnector.capabilities).not.toContain('sync_before_read');
    const result = await runMail({ action: 'sync_before_read', account: '163' });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_ARGS' });
    expect(runProcess).not.toHaveBeenCalled();
    expect(syncLogs('info')).toEqual([]);
  });
});

describe('other readers of the Mail connector', () => {
  it('the mail trigger poller lists through the connector and never syncs', async () => {
    // The poller checks Mail access first, and that check only runs on macOS (CI runs on Linux).
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    try {
      const messages = await createDefaultMailReader().listMessages('163', 'INBOX', 10);
      expect(messages).toEqual([expect.objectContaining({ id: 642, subject: '今天11:00前必须本人到场签合同' })]);
      expect(listCalls()).toHaveLength(1);
      expect(syncCalls()).toHaveLength(0);
      expect(inboxCalls()).toHaveLength(0);
      expect(runLog).not.toHaveBeenCalled();
      expect(streamLog).not.toHaveBeenCalled();
      expect(syncLogs('info')).toEqual([]);
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });
});

describe('list_messages with incomplete Mail logs', () => {
  const work = 'Work|before|A|0|0|\nWork|ok';
  const workInbox = 'Work|after|A|0|0|\nWork|';
  const both = '#account|Work\n#account|Wolf';
  const list = { action: 'list_messages', mailbox: 'INBOX' };

  it.each(['outside target', 'already fetched'] as const)(
    'does not veto a live fetch for a shared redacted failure label with a second enabled owner %s', async (other) => {
      const named = other === 'outside target';
      syncReplies = [named ? work : work + '\nWolf|ok'];
      inboxReplies = [[workInbox, ...(named ? [] : ['Wolf|']), both].join('\n')];
      streamLog.mockResolvedValueOnce({ stdout: logReply(logLine('Work', FETCHED)) });
      logReplies = [named ? logReply() : logReply(logLine('Wolf', FETCHED))];
      availabilityReply = logReply(quarantineLine(), JSON.stringify({
        timestamp: logTime(clock), eventMessage: `[${redacted('Wolf')}:0xab] Failed to connect to server`,
      }), JSON.stringify({
        timestamp: logTime(clock), eventMessage: `[${redacted('Wolf')}] Failed to connect to server`,
      }));
      const result = await runMail(named ? { ...list, account: 'Work' } : list);
      expect(result.ok && result.meta?.mailSync).toEqual({
        ok: true, accounts: named ? ['Work'] : ['Work', 'Wolf'], failures: [], reused: false,
      });
    },
  );

  it('does not assign a broad failure or a fetch to either account sharing the same name', async () => {
    syncReplies = [work + '\nWork|before|B|0|0|\nWork|ok'];
    inboxReplies = [[workInbox, 'Work|after|B|0|0|\nWork|', '#account|Work', '#account|Work'].join('\n')];
    streamLog.mockResolvedValueOnce({ stdout: logReply(logLine('Work', FETCHED)) });
    logReplies = [logReply()];
    availabilityReply = logReply(logLine('Work', OFFLINE));
    const result = await runMail(list);
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: Array(2).fill({ account: 'Work', reason: 'not_fetched' }), reused: false,
    });
  });

  it('a uniquely attributed broad failure still vetoes only its own live fetch', async () => {
    syncReplies = [work + '\nWolf|before|B|0|0|\nWolf|ok'];
    inboxReplies = [[workInbox, 'Wolf|after|B|0|0|\nWolf|', both].join('\n')];
    streamLog.mockResolvedValueOnce({ stdout: logReply(logLine('Work', FETCHED), logLine('Wolf', FETCHED)) });
    logReplies = [logReply()];
    availabilityReply = logReply(quarantineLine(), logLine('Wolf', OFFLINE));
    const result = await runMail(list);
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: false, accounts: ['Work'], failures: [{ account: 'Wolf', reason: 'offline' }], reused: false,
    });
  });

  it.each([
    ['stream', 'saved', true],
    ['broad', 'stream', true],
    ['saved', 'stream', true],
    ['saved', 'saved', true],
    ['stream', 'saved', false],
    ['broad', 'stream', false],
  ] as const)('IMAP retry: failure in %s, fetch in %s, success later: %s', async (failureSource, fetchSource, later) => {
    syncReplies = [work];
    inboxReplies = [workInbox + '\n#account|Work'];
    const fetch = logLine('Work', FETCHED, clock + 500);
    const failure = JSON.stringify({
      timestamp: logTime(clock + (later ? 100 : 900)), eventMessage: '[Work] Failed to connect to server',
    });
    // A buffered stream can deliver an older failure after a later fetch.
    const source = (name: string) => logReply(...[
      ...(name === fetchSource ? [fetch] : []),
      ...(name === failureSource ? [failure] : []),
    ]);
    logReplies = [source('saved')];
    streamLog.mockResolvedValueOnce({ stdout: source('stream') });
    availabilityReply = source('broad');
    const result = await runMail({ ...list, account: 'Work' });
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: later, accounts: later ? ['Work'] : [], failures: later ? [] : [{ account: 'Work', reason: 'offline' }], reused: false,
    });
  });

  it.each([
    ['stream', 'saved', ' - Archive', OFFLINE],
    ['broad', 'stream', ' - Trash', OFFLINE],
    ['stream', 'stream', ' - Sent', OFFLINE],
    ['stream', 'saved', ':0x12', 'Could not connect: retrying'],
    ['broad', 'stream', ':0x12', 'Could not connect: retrying'],
    ['stream', 'saved', ':<private>', 'Failed to connect to server'],
    ['stream', 'saved', '', 'Could not connect: retrying'],
  ])('unrelated %s failure does not override %s INBOX fetch (%s %s)', async (source, fetched, suffix, step) => {
    syncReplies = [work];
    inboxReplies = [workInbox + '\n#account|Work'];
    const success = logLine(redacted('Work'), FETCHED, clock + 500);
    const failure = JSON.stringify({
      timestamp: logTime(clock + 900), eventMessage: `[${redacted('Work')}${suffix}] ${step}`,
    });
    streamLog.mockResolvedValueOnce({ stdout: logReply(...[
      ...(fetched === 'stream' ? [success] : []), ...(source === 'stream' ? [failure] : []),
    ]) });
    logReplies = [fetched === 'saved' ? logReply(success) : logReply()];
    availabilityReply = source === 'broad' ? logReply(quarantineLine(), failure) : quarantineLine();
    const result = await runMail({ ...list, account: 'Work' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: true, accounts: ['Work'], failures: [], reused: false });
  });

  it('an explicitly offline redacted INBOX still vetoes the saved fetch', async () => {
    syncReplies = [work];
    inboxReplies = [workInbox + '\n#account|Work'];
    streamLog.mockResolvedValueOnce({ stdout: logReply(logLine(redacted('Work'), OFFLINE, clock + 900)) });
    logReplies = [logReply(logLine('Work', FETCHED, clock + 500))];
    const result = await runMail({ ...list, account: 'Work' });
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: [{ account: 'Work', reason: 'offline' }], reused: false,
    });
  });

  it('a failed show stays unreadable for other accounts after live success and offline evidence', async () => {
    syncReplies = [work + '\nWolf|ok\nHome|ok'];
    inboxReplies = [[workInbox, 'Wolf|', 'Home|', both, '#account|Home'].join('\n')];
    streamLog.mockResolvedValueOnce({ stdout: logReply(logLine('Work', FETCHED), logLine('Home', OFFLINE)) });
    logReplies = [Object.assign(new Error('private description'), { code: 'EACCES', stderr: 'private log' })];
    const result = await runMail(list);
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: false, accounts: ['Work'], failures: [{ account: 'Wolf', reason: 'not_fetched' }, { account: 'Home', reason: 'offline' }], reused: false,
    });
    expect(syncLogs('warn')[0][1]).toMatchObject({
      syncLog: [{ account: 'Wolf', state: 'unreadable', cause: 'unreadable' }],
    });
    expect(log.warn).toHaveBeenCalledWith('Mail sync log query failed', { source: 'show', code: 'EACCES' });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain('private');
  });

  it.each([
    [{ killed: true, signal: 'SIGTERM' }, 'timeout'],
    [{ code: 2 }, 2],
    [{ signal: 'SIGKILL' }, 'SIGKILL'],
    [{ code: 'EPERM' }, 'EPERM'],
  ] as const)('records stream error %j without losing the saved fetch', async (details, code) => {
    streamLog.mockRejectedValueOnce(Object.assign(new Error('private description'), details));
    const result = await runMail({ ...list, account: '163' });
    expect(result.ok && result.meta?.mailSync).toMatchObject({ ok: true, accounts: ['163'] });
    expect(log.warn).toHaveBeenCalledWith('Mail sync log query failed', { source: 'stream', code });
  });

  it('records an availability failure separately from an empty saved search', async () => {
    logReplies = [logReply()];
    availabilityReply = Object.assign(new Error('private description'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    await runMail({ ...list, account: '163' });
    expect(log.warn).toHaveBeenCalledWith('Mail sync log query failed', { source: 'availability', code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    expect(syncLogs('warn')[0][1]).toMatchObject({ syncLog: [{ account: '163', state: 'none', cause: 'availability_check_failed' }] });
  });
});
