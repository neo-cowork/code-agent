// ============================================================================
// The mail tool refreshes Mac Mail before list_messages (N-FIX-CRON-MORNING-TRIAGE-MAIL-STALE-CACHE-NOTICE).
// Real mail tool module (executeMail) + real Mail connector + real runAppleScript; only the osascript and
// nettop processes (and the server-name lookup) are stubbed, so the timeout each script gets is the one
// production passes to execFile.
// ============================================================================
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../../src/host/protocol/tools';

const { runProcess, runNettop, lookup, processes, log } = vi.hoisted(() => ({
  runProcess: vi.fn(),
  runNettop: vi.fn(),
  lookup: vi.fn(),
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
        if (file === 'nettop') {
          processes.push('nettop');
          return runNettop(file, args, options);
        }
        if (file === 'osascript') return runProcess(file, args, options);
        return promisify(original.execFile)(file, args, options as import('child_process').ExecFileOptions);
      },
    }),
  };
});
vi.mock('dns/promises', async (importOriginal) => ({ ...(await importOriginal<typeof import('dns/promises')>()), lookup }));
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
/** nettop answers, in order; by default every account's server connection received more bytes than at the last look. */
let nettopReplies: Array<string | Error> = [];
let bytesSoFar = 0;
/** Each account's incoming server in the inbox-check answer, and the address that server name resolves to. */
const serverOf = (name: string) => `imap.${encodeURIComponent(name).toLowerCase()}.example`;
const ADDRESSES: Record<string, string> = { 163: '203.0.113.7', Work: '203.0.113.8', Archive: '203.0.113.9' };
const addressOf = (name: string) => ADDRESSES[name] ?? '203.0.113.99';
const NETTOP_HEADER = ',bytes_in,';
const nettopLine = (address: string, bytes: number, localPort = 50000, port = 993) => `tcp4 10.0.0.2:${localPort}<->${address}:${port},${bytes},`;
/** Mail's answer to the inbox check also lists every enabled account's server (here: the accounts it names). */
function withServers(reply: string): string {
  if (reply.includes('#server|')) return reply;
  const names = reply.split('\n').map((line) => line.split('|')[0]).filter(Boolean);
  return [reply, ...names.map((name) => `#server|${name}|${serverOf(name)}|993`)].join('\n');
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
  nettopReplies = [];
  processes.length = 0;
  log.info.mockClear();
  log.warn.mockClear();
  runNettop.mockReset();
  runNettop.mockImplementation(async () => {
    const reply = nettopReplies.shift();
    if (reply instanceof Error) throw reply;
    if (reply !== undefined) return { stdout: reply, stderr: '' };
    bytesSoFar += 1000;
    const lines = Object.values(ADDRESSES).concat('203.0.113.99').map((address, index) => nettopLine(address, bytesSoFar, 50000 + index));
    return { stdout: [NETTOP_HEADER, 'Mail.4242,,0,', ...lines].join('\n'), stderr: '' };
  });
  lookup.mockReset();
  lookup.mockImplementation(async (host: string) => {
    const name = Object.keys(ADDRESSES).find((item) => serverOf(item) === host);
    return [{ address: name ? ADDRESSES[name] : '203.0.113.99', family: 4 }];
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
      return { stdout: withServers(reply), stderr: '' };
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
    // Mail's connections are looked at before the sync commands and again after the wait.
    expect(processes).toEqual(['nettop', 'sync', 'nettop', 'inbox']);
    expect(runNettop.mock.calls[0][1]).toEqual(['-L', '1', '-n', '-m', 'tcp', '-p', 'Mail', '-J', 'bytes_in', '-x']);
    expect(runNettop.mock.calls[0][2]).toMatchObject({ timeout: MAIL_APP_SYNC.CONNECTION_SAMPLE_TIMEOUT_MS });
    const [inbox] = inboxCalls();
    expect(inbox.script).toEqual(expect.arrayContaining([
      'set targetAccounts to {account "163"}',
      'set inboxRef to mailbox "INBOX" of acc',
      'set newestDate to date received of message 1 of inboxRef',
      'set end of outputLines to my sanitizeText(name of acc) & "|" & newestText',
      'repeat with acc in every account',
      'set serverText to my sanitizeText(server name of acc)',
      'set portText to (port of acc) as text',
      'set end of outputLines to "#server|" & my sanitizeText(name of acc) & "|" & serverText & "|" & portText',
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
      expect(runNettop).not.toHaveBeenCalled();
    } finally {
      getConnectorRegistry().unregister(MAILBOX_CONNECTOR_ID);
    }
  });
});

describe('Mail took the refresh, but is the inbox on this Mac current?', () => {
  const STALE_AT = () => clock - MAIL_APP_SYNC.STALE_AFTER_MS - HOUR_MS;

  it('an inbox with nothing received for over STALE_AFTER_MS is not counted as synced: stale, the list still runs, the first line says why', async () => {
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

const NO_REPLY_163 = `Mail took the refresh request for the account "163", but nothing came back from the mail server while this read waited, so it is not confirmed that the list below matches the server: mail already moved or deleted elsewhere can still appear here. ${ADVICE}`;

describe('Mail took the refresh and the inbox has recent mail: did Mail hear from the mail server?', () => {
  // realrun149 run 3: the contract arrived last night, then Mail lost the server; the server moved it, the
  // copy on this Mac still has it, and Mail answers the sync commands with "ok".
  const LAST_NIGHT = () => clock - 10 * HOUR_MS;

  it('nothing came back on the server connection during the wait: not confirmed, the list is marked, the next read syncs again', async () => {
    inboxReplies = [`163|${localIso(LAST_NIGHT())}`];
    // Before the sync Mail holds a connection to 163's server; after the wait it is gone (cut) and nothing replaced it.
    nettopReplies = [[NETTOP_HEADER, 'Mail.4242,,5000,', nettopLine(addressOf('163'), 5000)].join('\n'), [NETTOP_HEADER, 'Mail.4242,,5000,'].join('\n')];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX', limit: 25 });

    expect(processes).toEqual(['nettop', 'sync', 'nettop', 'inbox']);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [first, ...rest] = result.output.split('\n');
    expect(first).toBe(NO_REPLY_163);
    expect(rest.join('\n')).toMatch(/^邮件列表 \(1\)：\n- #642 今天11:00前必须本人到场签合同/);
    expect(result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'no_server_contact' }], reused: false });
    expect(syncLogs('info')).toEqual([]);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({
      account: '163', ok: false, failures: [{ account: '163', reason: 'no_server_contact' }], settleMs: MAIL_APP_SYNC.SETTLE_MS,
      inboxNewestAt: { 163: isoOf(LAST_NIGHT()) }, detail: '163: no reply from its mail server during the wait (0 connection(s) after the wait)',
    })]]);

    // Not cached as a success: inside MIN_INTERVAL_MS the next read asks Mail again, and this time the server answers.
    inboxReplies = [`163|${localIso(LAST_NIGHT())}`];
    const retried = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(kinds()).toEqual(['sync', 'inbox', 'list', 'sync', 'inbox', 'list']);
    expect(retried.ok && retried.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
    expect(retried.ok && retried.output).not.toContain('nothing came back');
  });

  it.each([
    ['the connection stayed open but received nothing', () => [nettopLine(addressOf('163'), 5000)], () => [nettopLine(addressOf('163'), 5000)], '1 connection(s) after the wait'],
    ['a connection to another server received bytes', () => [], () => [nettopLine('198.51.100.1', 9000, 50001, 443)], '1 connection(s) after the wait'],
  ])('%s: not confirmed', async (_label, before, after, sampled) => {
    nettopReplies = [[NETTOP_HEADER, ...before()].join('\n'), [NETTOP_HEADER, ...after()].join('\n')];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'no_server_contact' }], reused: false });
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({ detail: `163: no reply from its mail server during the wait (${sampled})` })]]);
  });

  it('Mail\'s connections cannot be looked at (nettop missing or failing): not confirmed, and the log says so', async () => {
    nettopReplies = [Object.assign(new Error('spawn nettop ENOENT'), { code: 'ENOENT' })];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'no_server_contact' }], reused: false });
    expect(result.ok && result.output.split('\n')[0]).toBe(NO_REPLY_163);
    expect(syncLogs('warn')).toEqual([['Mail sync before read', expect.objectContaining({ detail: '163: no reply from its mail server during the wait (connections could not be sampled)' })]]);
  });

  it('a connection Mail opened to the server during the wait and received bytes on counts (Mail reconnected)', async () => {
    nettopReplies = [NETTOP_HEADER, [NETTOP_HEADER, nettopLine(addressOf('163'), 4600, 50777)].join('\n')];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('two accounts on the same port: only a connection to this account\'s own server address vouches for it', async () => {
    const servers = [`#server|163|${serverOf('163')}|993`, `#server|Work|${serverOf('Work')}|993`];
    inboxReplies = [[`163|${localIso(LAST_NIGHT())}`, ...servers].join('\n')];
    nettopReplies = [
      [NETTOP_HEADER, nettopLine(addressOf('163'), 5000, 50001), nettopLine(addressOf('Work'), 7000, 50002)].join('\n'),
      [NETTOP_HEADER, nettopLine(addressOf('163'), 5000, 50001), nettopLine(addressOf('Work'), 9000, 50002)].join('\n'),
    ];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(lookup).toHaveBeenCalledWith(serverOf('163'), { all: true });
    expect(result.ok && result.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'no_server_contact' }], reused: false });

    // The same accounts, and this time 163's own server answered.
    inboxReplies = [[`163|${localIso(LAST_NIGHT())}`, ...servers].join('\n')];
    nettopReplies = [
      [NETTOP_HEADER, nettopLine(addressOf('163'), 5000, 50001), nettopLine(addressOf('Work'), 9000, 50002)].join('\n'),
      [NETTOP_HEADER, nettopLine(addressOf('163'), 6400, 50001), nettopLine(addressOf('Work'), 9000, 50002)].join('\n'),
    ];
    const confirmed = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(confirmed.ok && confirmed.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });
  });

  it('Mail behind a local proxy (connection to this Mac): counts only while one account is enabled', async () => {
    const proxied = (bytes: number) => [NETTOP_HEADER, nettopLine('127.0.0.1', bytes, 50003, 7890)].join('\n');
    nettopReplies = [proxied(1000), proxied(3000)];
    const single = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(single.ok && single.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });

    // Past the reuse window, and short of where the next test starts (beforeEach moves 10 windows on).
    vi.setSystemTime(clock + 5 * MAIL_APP_SYNC.MIN_INTERVAL_MS);
    inboxReplies = [[`163|${localIso(LAST_NIGHT())}`, `#server|163|${serverOf('163')}|993`, `#server|Work|${serverOf('Work')}|993`].join('\n')];
    nettopReplies = [proxied(3000), proxied(5000)];
    const shared = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(shared.ok && shared.meta?.mailSync).toEqual({ ok: false, accounts: [], failures: [{ account: '163', reason: 'no_server_contact' }], reused: false });
  });

  it('an inbox older than STALE_AFTER_MS still reads as stale, even when the server answered', async () => {
    const staleAt = clock - MAIL_APP_SYNC.STALE_AFTER_MS - HOUR_MS;
    inboxReplies = [`163|${localIso(staleAt)}`];
    const result = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(result.ok && result.meta?.mailSync).toEqual({
      ok: false, accounts: [], failures: [{ account: '163', reason: 'stale', inboxNewestAt: isoOf(staleAt) }], reused: false,
    });
  });
});

describe('a newer failed check of an account cancels its earlier success', () => {
  it('named success, then an every-account check finds it stale: a named read inside MIN_INTERVAL_MS syncs again; a fresh account is still reused', async () => {
    syncReplies = ['163|ok'];
    const named = await runMail({ action: 'list_messages', account: '163', mailbox: 'INBOX' });
    expect(named.ok && named.meta?.mailSync).toEqual({ ok: true, accounts: ['163'], failures: [], reused: false });

    const staleAt = clock - MAIL_APP_SYNC.STALE_AFTER_MS - HOUR_MS;
    syncReplies = ['163|ok\nWork|ok'];
    inboxReplies = [`163|${localIso(staleAt)}\nWork|${localIso(clock - HOUR_MS)}`];
    const every = await runMail({ action: 'list_messages', mailbox: 'INBOX' });
    expect(every.ok && every.meta?.mailSync).toMatchObject({ ok: false, accounts: ['Work'] });

    syncReplies = ['163|ok'];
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
    expect(runNettop).not.toHaveBeenCalled();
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
      expect(runNettop).not.toHaveBeenCalled();
      expect(syncLogs('info')).toEqual([]);
    } finally {
      if (platform) Object.defineProperty(process, 'platform', platform);
    }
  });
});
