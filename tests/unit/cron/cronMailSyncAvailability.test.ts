import { EventEmitter } from 'node:events';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { state, logTime, LIST_OUTPUT, MUST_TODAY_ANSWER } from './cronMailSyncFixtures';
import type { Message, ToolCall } from '../../../src/shared/contract';
import { sanitizeToolResultsForHistoryWithCalls } from '../../../src/host/agent/messageHandling/converter';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { CRON_MAIL_SYNC_STALE_NOTICE, CRON_MAIL_SYNC_UNCONFIRMED_NOTICE } from '../../../src/host/cron/cronAgentPrompt';
import { loadRecentCronExecutions } from '../../../src/host/cron/cronPersistence';
import { getCronService } from '../../../src/host/cron/cronService';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { CRON_TEMPLATES } from '../../../src/renderer/components/features/cron/cronTemplates';
import { buildCronJobInput } from '../../../src/renderer/components/features/cron/types';
import { MAIL_APP_SYNC } from '../../../src/shared/constants';

const registry = getProtocolRegistry();
const registered = registry.has(mailSchema.name);
beforeAll(() => {
  getConnectorRegistry().register(mailConnector);
  if (!registered) registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
});
afterAll(() => {
  getConnectorRegistry().unregister(mailConnector.id);
  if (!registered) registry.unregister(mailSchema.name);
});

it.each([
  ['unavailable', '', 'no_mail_lines', 'no Mail log lines during the wait', false],
  ['none', 'Mail activity', 'none', "no inbox fetch from the server in Mail's sync log during the wait", false],
  ['unavailable', 'QUARANTINED DUE TO HIGH LOGGING VOLUME', 'quarantined', "Mail's sync log was quarantined by macOS", true],
] as const)('morning triage: %s (%s), without changing the notification gate', async (logState, eventMessage, cause, detail, stale) => {
  const account = 'Work';
  state.runProcess.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes('synchronize with acc')) return { stdout: `${account}|ok` };
    if (args.includes('set inboxRef to mailbox "INBOX" of acc')) {
      return { stdout: `${account}|${stale ? '2026-01-01T00:00:00' : ''}\n#account|${account}` };
    }
    if (args.includes('set msgRefs to messages of targetMailbox')) return { stdout: LIST_OUTPUT };
    throw new Error('unexpected Mail script');
  });
  state.runLog.mockImplementation(async (_file: string, args: string[]) => ({
    stdout: args.at(-1) === 'process == "Mail"' && eventMessage
      ? JSON.stringify({ eventMessage, timestamp: logTime(Date.now()) }) : '',
  }));
  const result = await runTriage(account);
  expect(result).toMatchObject(stale
    ? { urgency: 'can_wait', mailSyncStale: true }
    : { urgency: 'can_wait', mailSyncUnconfirmed: true });
  expect(result?.digest.summary.split('\n').slice(0, 2)).toEqual([
    'urgency: can_wait', stale ? CRON_MAIL_SYNC_STALE_NOTICE : CRON_MAIL_SYNC_UNCONFIRMED_NOTICE,
  ]);
  expect(state.notifyTaskComplete).not.toHaveBeenCalled();
  expect(state.log.warn.mock.calls.filter(([message]) => message === 'Mail sync before read')).toEqual([
    ['Mail sync before read', expect.objectContaining({
      failures: [expect.objectContaining({ account, reason: stale ? 'stale' : 'not_fetched' })],
      detail: `${account}: ${detail}`, syncLog: [{ account, state: logState, cause }],
    })],
  ]);
});

async function runTriage(account: string, script?: { started: Promise<void>; durationMs: number }) {
  let messages: Message[] = [];
  state.orchestrator = {
    setExecutionTopology: vi.fn(),
    getMessages: () => messages,
    sendMessage: async () => {
      const call: ToolCall = {
        id: 'call-mail', name: mailSchema.name, arguments: { action: 'list_messages', account, mailbox: 'INBOX' },
      };
      const result = await getToolResolver().execute(mailSchema.name, call.arguments, {
        workingDirectory: process.cwd(), currentToolCallId: call.id,
        abortSignal: new AbortController().signal, requestPermission: async () => true,
      } as never);
      expect(result.success).toBe(true);
      expect(result.output).toContain('今天11:00前必须本人到场签合同');
      messages = [
        { id: 'u1', role: 'user', content: 'morning triage', timestamp: 1 },
        { id: 'a1', role: 'assistant', content: '', toolCalls: [call], timestamp: 2 },
        { id: 't1', role: 'tool', content: result.output ?? '', timestamp: 3, toolResults: sanitizeToolResultsForHistoryWithCalls([{ toolCallId: call.id, ...result }], [call]) },
        { id: 'final', role: 'assistant', content: MUST_TODAY_ANSWER, timestamp: 4 },
      ];
    },
  };
  const template = CRON_TEMPLATES.find(item => item.id === 'morning-triage');
  if (!template) throw new Error('morning-triage template not found');
  const service = getCronService();
  const job = await service.createJob(buildCronJobInput(template.generate({}, 'zh')));
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const settled = service.triggerJob(job.id);
  try {
    // On a cold registry the first dynamic tool import may finish after an immediate clock advance.
    if (script) await Promise.race([script.started, settled]);
    await vi.advanceTimersByTimeAsync((script?.durationMs ?? 0) + MAIL_APP_SYNC.SETTLE_MS);
  } finally {
    vi.useRealTimers();
  }
  const execution = await settled;
  const result = loadRecentCronExecutions(5).find(item => item.id === execution?.id)?.result as
    { digest: { summary: string } } | undefined;
  expect(execution?.status).toBe('completed');
  return result;
}

const quarantine = 'QUARANTINED DUE TO HIGH LOGGING VOLUME';

it.each([
  ['quarantine', true],
  ['silent', true],
  ['already local, identical inbox', true],
  ['live only with failed show', true],
  ['live retry after connection failure', true],
  ['later live failure', false],
  ['simultaneous live failure', false],
  ['local move within 30 seconds', false],
  ['both dropped', false],
  ['live offline', false],
  ['live timestamp before refresh', false],
  ['live other account', false],
  ['contract already local and another arrival', true],
  ['dropped', true],
  ['offline', false],
  ['account failure after quarantine', false],
  ['unchanged', false],
  ['unreadable', false],
  ['other folders', false],
  ['different account ID', false],
  ['duplicate display name', false],
  ['old envelope', false],
  ['future date', false],
  ['count alone', false],
] as const)('CronService.triggerJob with missing inbox completion: %s', async (scenario, confirmed) => {
  const account = `Work-${scenario}`;
  state.runProcess.mockClear();
  const now = new Date(2026, 11, 5, 8, 30);
  const local = (offset: number) => new Date(now.getTime() + offset - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
  const received = local(scenario === 'old envelope' ? -3_600_000 : scenario === 'future date' ? 60_000
    : scenario === 'local move within 30 seconds' ? -30_000 : 2_000);
  const unchanged = ['other folders', 'unchanged', 'already local, identical inbox', 'live only with failed show'].includes(scenario);
  const alreadyLocal = scenario === 'contract already local and another arrival';
  const before = alreadyLocal ? `1|642|${local(-10_000)}` : unchanged ? `2|642|${local(-10_000)}` : `1|641|${local(-7_200_000)}`;
  const newest = unchanged ? local(-10_000) : received;
  const id = scenario === 'different account ID' ? 'account-B' : 'account-A';
  const after = `2|${alreadyLocal ? 643 : scenario === 'count alone' ? 641 : 642}|${newest}`;
  state.runProcess.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes('synchronize with acc')) {
      return { stdout: `${account}|before|account-A|${before}\n${account}|ok` };
    }
    if (args.includes('set inboxRef to mailbox "INBOX" of acc')) {
      const enabled = `#account|${account}`;
      return { stdout: [
        `${account}|after|${id}|${after}`,
        `${account}|${scenario === 'unreadable' ? 'error -1728' : newest}`,
        enabled, ...(scenario === 'duplicate display name' ? [enabled] : []),
      ].join('\n') };
    }
    if (args.includes('set msgRefs to messages of targetMailbox')) {
      const contract = LIST_OUTPUT.replace('2026-12-05T07:40:00', alreadyLocal ? local(-10_000) : newest);
      return { stdout: alreadyLocal ? `643|FYI|info@example.com|${newest}|true\n${contract}` : contract };
    }
    throw new Error('unexpected Mail script');
  });
  state.streamLog.mockImplementation(async () => {
    const owner = scenario === 'live other account' ? 'Home' : account;
    const timestamp = logTime(now.getTime() + (scenario === 'live timestamp before refresh' ? -1 : 1000));
    const entry = (folder: string, text: string) => JSON.stringify({
      category: 'IMAPSyncActivity', timestamp, eventMessage: `[${owner} - ${folder}] <Sync> ${text}`,
    });
    const fetched = 'Sync UIDs operation finished';
    if (scenario === 'live retry after connection failure' || scenario === 'later live failure' || scenario === 'simultaneous live failure') {
      const offset = scenario === 'live retry after connection failure' ? 500 : scenario === 'later live failure' ? 1500 : 1000;
      const failure = JSON.stringify({ timestamp: logTime(now.getTime() + offset), eventMessage: `[${owner}] Failed to connect to server` });
      return { stdout: [failure, entry('Inbox', fetched)].join('\n') };
    }
    if (scenario === 'other folders') return { stdout: ['Sent', 'Archive', 'Trash'].map(f => entry(f, fetched)).join('\n') };
    if (['unchanged', 'local move within 30 seconds', 'both dropped', 'old envelope', 'future date', 'count alone'].includes(scenario)) {
      return { stdout: entry('Inbox', 'Created mailbox sync task') };
    }
    return { stdout: scenario === 'live offline'
      ? [entry('Inbox', fetched), entry('Inbox', 'Stopping because account went offline')].join('\n')
      : entry('Inbox', fetched) };
  });
  state.runLog.mockImplementation(async (_file: string, args: string[]) => {
    if (scenario === 'live only with failed show') throw new Error('log show failed');
    const event = (eventMessage: string) => JSON.stringify({ timestamp: logTime(Date.now()), eventMessage });
    const broad = args.at(-1) === 'process == "Mail"';
    if (scenario === 'offline') return { stdout: event(`[${account} - Inbox] Stopping because account went offline`) };
    if (scenario === 'other folders') return { stdout: ['Sent', 'Archive', 'Trash'].map(
      folder => event(`[${account} - ${folder}] Sync UIDs operation finished`),
    ).join('\n') };
    if (scenario === 'live offline') return { stdout: event(`[${account} - Inbox] Sync UIDs operation finished`) };
    if (scenario === 'dropped' || scenario === 'both dropped') return { stdout: broad
      ? (event('Mail activity') + '\n').repeat(20_000)
      : event(`[${account} - Inbox] Created mailbox sync task`) };
    if (!broad || scenario === 'silent') return { stdout: '' };
    return { stdout: scenario === 'account failure after quarantine'
      ? [event(quarantine), event(`[${account}] Failed to connect to server`)].join('\n') : event(quarantine) };
  });

  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(now);
  const result = await runTriage(account);
  expect(result).toMatchObject({ urgency: confirmed ? 'must_today' : 'can_wait' });
  expect(state.streamLog).toHaveBeenCalledTimes(1);
  expect(state.streamLog.mock.invocationCallOrder[0]).toBeLessThan(state.runProcess.mock.invocationCallOrder[0]);
  expect(state.notifyTaskComplete).toHaveBeenCalledTimes(confirmed ? 1 : 0);
  if (confirmed) {
    expect(result?.digest.summary).toContain('urgency: must_today\n今天必须处理：客户要求你今天 11:00 前本人到场签合同');
    expect(state.notifyTaskComplete.mock.calls[0][1]).toEqual({ force: true, urgent: true });
    expect(state.log.info).toHaveBeenCalledWith('Mail sync before read', expect.objectContaining({
      accounts: [account], liveInboxFetches: [account], reused: false,
      ...(!unchanged ? { inboxArrivals: [account] } : {}),
    }));
  } else {
    expect(result?.digest.summary).toMatch(/^urgency: can_wait\n/);
    expect(state.log.warn).toHaveBeenCalledWith('Mail sync before read', expect.objectContaining({
      failures: [{ account, reason: scenario === 'unreadable' ? 'script_error'
        : ['offline', 'live offline', 'account failure after quarantine', 'later live failure', 'simultaneous live failure'].includes(scenario)
          ? 'offline' : 'not_fetched' }],
    }));
  }
});

it.each([
  ['normal stream deadline', 2_000, true],
  ['stream still open after ten seconds', 6_000, false],
] as const)('CronService.triggerJob: late INBOX fetch with %s', async (label, scriptMs, obeyTimeout) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const start = new Date(2026, 11, 5, 8, 30).getTime();
  vi.setSystemTime(start);
  const account = `Late-${label}`;
  const sample = 'A|1|642|2026-12-05T07:40:00';
  const end = start + scriptMs + MAIL_APP_SYNC.SETTLE_MS;
  const started = Promise.withResolvers<void>();
  let stoppedAt: number | undefined;
  state.runProcess.mockImplementation(async (_file: string, args: string[]) => {
    if (args.includes('synchronize with acc')) {
      started.resolve();
      await new Promise(resolve => setTimeout(resolve, scriptMs));
      return { stdout: `${account}|before|${sample}\n${account}|ok` };
    }
    if (args.includes('set inboxRef to mailbox "INBOX" of acc')) {
      return { stdout: `${account}|after|${sample}\n${account}|2026-12-05T07:40:00\n#account|${account}` };
    }
    if (args.includes('set msgRefs to messages of targetMailbox')) return { stdout: LIST_OUTPUT };
    throw new Error('unexpected Mail script');
  });
  state.runLog.mockImplementation(async (_file: string, args: string[]) => ({
    stdout: args.at(-1) === 'process == "Mail"' ? JSON.stringify({ timestamp: logTime(end), eventMessage: quarantine }) : '',
  }));
  state.streamLog.mockImplementation((args, { timeout, signal }) => {
    const stdout = new EventEmitter();
    queueMicrotask(() => stdout.emit('data', 'Filtering the log data'));
    const stream = new Promise<{ stdout: string }>((resolve, reject) => {
      const deadline = Number(args[args.indexOf('--timeout') + 1]) * 1_000;
      let data = '';
      setTimeout(() => {
        data = JSON.stringify({ timestamp: logTime(Date.now()), eventMessage: `[${account} - Inbox] Sync UIDs operation finished` });
      }, end - start - 100);
      if (obeyTimeout) setTimeout(() => resolve({ stdout: data }), deadline);
      setTimeout(() => reject(Object.assign(new Error('timeout'), { killed: true, stdout: data })), timeout);
      signal.addEventListener('abort', () => {
        stoppedAt = Date.now();
        // promisified execFile returns the bytes read before cancellation on AbortError.
        reject(Object.assign(new Error('stop'), { code: 'ABORT_ERR', stdout: data }));
      });
    });
    return Object.assign(stream, { child: { stdout } });
  });

  const result = await runTriage(account, { started: started.promise, durationMs: scriptMs });
  expect(result).toMatchObject({ urgency: 'must_today' });
  expect(stoppedAt).toBe(end);
  expect(state.notifyTaskComplete).toHaveBeenCalledTimes(1);
  expect(state.log.warn).not.toHaveBeenCalledWith('Mail sync log query failed', expect.anything());
});
