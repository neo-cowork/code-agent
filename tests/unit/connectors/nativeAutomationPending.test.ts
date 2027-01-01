// Hermetic protocol: real tool handlers and native connectors, with the process and passive shell boundaries stubbed.
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connector } from '../../../src/host/connectors/base';
import type { ToolContext, ToolModule } from '../../../src/host/protocol/tools';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS, ENV_ASSIST_BRIDGE_TIMEOUT_MS, MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS, MAIL_WRITE_TOTAL_BUDGET_MS } from '../../../src/shared/constants/envAssist';
import { MAIL_APP_SYNC } from '../../../src/shared/constants/mailbox';

type ProcessOptions = { timeout: number; signal?: AbortSignal };

const mock = vi.hoisted(() => ({
  probe: vi.fn<(target: string, ask: false) => Promise<number>>(),
  remindersData: vi.fn<() => Promise<number>>(),
  stream: vi.fn<(options: ProcessOptions) => Promise<{ stdout: string }>>(),
  launch: vi.fn<(cmd: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>>(),
  get: vi.fn<(name: string) => Connector | undefined>(),
}));
vi.mock('child_process', async (original) => ({
  ...await original<typeof import('child_process')>(),
  execFile: Object.assign(vi.fn(), {
    // Only Apple Events can wait on the automation dialog. The live log observer runs independently.
    [Symbol.for('nodejs.util.promisify.custom')]: (cmd: string, args: string[], options: ProcessOptions) =>
      cmd === 'log' && args[0] === 'stream' ? mock.stream(options) : mock.launch(cmd, args, options),
  }),
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  resolveShellBridgeClientFromEnv: () => ({}),
}));
vi.mock('../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => ({
    AEDeterminePermissionToAutomateTarget: mock.probe, EKAuthorizationStatusForReminders: mock.remindersData,
  }),
}));
vi.mock('../../../src/host/connectors', () => ({ getConnectorRegistry: () => ({ get: mock.get }) }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'en' } }) }),
}));

import { mailConnector, resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
import { classifyEnvBlocker } from '../../../src/host/permissions/envAssist/classify';
import { mailModule } from '../../../src/host/tools/modules/connectors/mail';
import { mailDraftModule } from '../../../src/host/tools/modules/connectors/mailDraft';
import { mailSendModule } from '../../../src/host/tools/modules/connectors/mailSend';
import { remindersModule } from '../../../src/host/tools/modules/connectors/reminders';
import { remindersCreateModule } from '../../../src/host/tools/modules/connectors/remindersCreate';
import { remindersUpdateModule } from '../../../src/host/tools/modules/connectors/remindersUpdate';
import { remindersDeleteModule } from '../../../src/host/tools/modules/connectors/remindersDelete';

const mailWrite = { subject: 'Fixture draft', to: ['a@x.com'], content: 'Fixture body' };
const mailbox = { mailbox: 'INBOX' };
const reminder = { list: 'Fixture list', reminder_id: 'fixture-id', title: 'Fixture reminder' };
const normalRead = 15_000;
const cases = [
  { connector: mailConnector, bundle: 'com.apple.mail', actions: {
    list_accounts: [{}, normalRead], list_mailboxes: [{}, normalRead], list_messages: [mailbox, normalRead],
    read_message: [{ ...mailbox, message_id: 1 }, normalRead], sync_before_read: [{}, MAIL_APP_SYNC.COMMAND_TIMEOUT_MS],
    probe_access: [{}, normalRead], repair_permissions: [{}, normalRead],
    draft_message: [mailWrite, MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS], send_message: [mailWrite, MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS],
  } },
  { connector: remindersConnector, bundle: 'com.apple.reminders', actions: {
    list_lists: [{}, normalRead], list_reminders: [reminder, normalRead], get_reminder: [reminder, normalRead],
    create_reminder: [reminder, normalRead], update_reminder: [reminder, normalRead], delete_reminder: [reminder, normalRead],
    probe_access: [{}, normalRead], repair_permissions: [{}, normalRead],
  } },
] as const;

let testTime = Date.UTC(2026, 0, 1);
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  vi.useFakeTimers();
  // Keep app-level cooldowns from one test out of the next test's clock.
  testTime += 600_000;
  vi.setSystemTime(testTime);
  vi.resetAllMocks();
  mock.stream.mockResolvedValue({ stdout: '' });
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
  mock.get.mockImplementation((id) => cases.find((entry) => entry.connector.id === id)?.connector);
  mock.probe.mockResolvedValue(-1744);
  // An older shell without this route: every test that does not set it keeps the automation answer alone.
  mock.remindersData.mockRejectedValue(new Error('env_assist_bridge:unknown_route'));
});
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.useRealTimers();
});

for (const { connector, bundle, actions } of cases) {
  describe(`① ${connector.id} action budgets`, () => {
    it('lists every execute branch, including actions only used internally', () => {
      const branches = [...connector.execute.toString().matchAll(/case\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
      expect(branches.sort()).toEqual([...Object.keys(actions), 'get_status', 'disconnect', 'remove'].sort());
    });

    for (const [action, [payload, ordinary]] of Object.entries(actions)) {
      it.each([-1744, -600, 0, -1743])('%s passive result for ' + action, async (probe) => {
        mock.probe.mockResolvedValue(probe);
        const stop = new Error('script boundary reached');
        // Prevent a follow-up in the sync probe and avoid requiring app-specific output fixtures.
        mock.launch.mockRejectedValue(stop);
        const result = connector.execute(action, { ...payload });
        if (action === 'sync_before_read') await expect(result).resolves.toMatchObject({ data: { ok: false } });
        else await expect(result).rejects.toBe(stop);
        expect(mock.probe).toHaveBeenCalledWith(bundle, false);
        if (action === 'sync_before_read') {
          expect(mock.stream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            timeout: MAIL_APP_SYNC.STREAM_TIMEOUT_MS + MAIL_APP_SYNC.SYNC_LOG_TIMEOUT_MS, signal: expect.objectContaining({ aborted: true }),
          }));
        } else {
          expect(mock.stream).not.toHaveBeenCalled();
        }
        expect(mock.launch).toHaveBeenCalledExactlyOnceWith('osascript', expect.any(Array), {
          timeout: probe === -1744 || probe === -600 ? APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS : ordinary,
          maxBuffer: expect.any(Number),
        });
      });
    }
  });
}

const answeredMark = 'neo:app-answered';

describe('the event that waits behind the dialog is never a write', () => {
  // The user may allow access after Neo stopped the script. Only its first event has reached the app by then.
  const firstAppEvent = (args: string[]) => args.filter((_, index) => args[index - 1] === '-e')
    .find((line) => /^\s*(tell application|make new|set \w+ to (make new|default list))/.test(line));

  it.each([
    { name: 'create_reminder in a named list', connector: remindersConnector, action: 'create_reminder', payload: reminder, read: 'tell application id "com.apple.reminders" to get name of every list' },
    // No list lookup comes first here: this is the script that writes.
    { name: 'create_reminder in the default list', connector: remindersConnector, action: 'create_reminder', payload: { title: 'Fixture reminder' }, read: 'tell application id "com.apple.reminders" to get name of every list', writes: true },
    { name: 'draft_message', connector: mailConnector, action: 'draft_message', payload: mailWrite, read: 'tell application id "com.apple.mail" to count windows', writes: true },
    { name: 'send_message', connector: mailConnector, action: 'send_message', payload: mailWrite, read: 'tell application id "com.apple.mail" to count windows', writes: true },
  ])('$name', async ({ connector, action, payload, read, writes }) => {
    mock.launch.mockRejectedValue(new Error('script boundary reached'));
    for (const probe of [-1744, -600]) {
      mock.probe.mockResolvedValue(probe);
      await expect(connector.execute(action, { ...payload })).rejects.toThrow('script boundary reached');
      const args = mock.launch.mock.lastCall![1];
      expect(firstAppEvent(args)).toBe(read);
      // The mark follows the harmless read and comes before anything of the script itself.
      expect(args.slice(0, 8)).toEqual(['-e', 'try', '-e', read, '-e', 'end try', '-e', `log "${answeredMark}"`]);
      if (writes) expect(args.slice(8).join('\n')).toMatch(/make new (reminder|outgoing message)/);
    }
    mock.probe.mockResolvedValue(0);
    await expect(connector.execute(action, { ...payload })).rejects.toThrow('script boundary reached');
    expect(mock.launch.mock.lastCall![1].join('\n')).not.toMatch(/count windows|get name of every list|neo:app-answered/);
  });
});

function killAtBudget(stderr = '', message = 'Command failed: osascript') {
  mock.launch.mockImplementation((_cmd, _args, { timeout }) => new Promise((_, reject) => {
    setTimeout(() => reject(Object.assign(new Error(message), { killed: true, signal: 'SIGTERM', stderr })), timeout);
  }));
}

async function run(module: ToolModule<Record<string, unknown>, string>, args: Record<string, unknown>, stop = new AbortController()) {
  const handler = await module.createHandler();
  const ctx: ToolContext = {
    sessionId: 'fixture-session', workingDir: process.cwd(),
    abortSignal: stop.signal, logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    emit: () => undefined,
  };
  return handler.execute(args, ctx, async () => ({ allow: true }));
}

const listMail = { action: 'list_messages', ...mailbox, limit: 3 };
const wait = APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS;

describe('③ tools stop after one permission wait', () => {
  it.each(([
    [mailModule, listMail, /data was not read/],
    [remindersModule, { ...reminder, action: 'list_reminders' }, /data was not read/],
    [remindersCreateModule, reminder, /Nothing was created/],
    [remindersUpdateModule, reminder, /reminder was not changed/],
    [remindersDeleteModule, reminder, /reminder was not deleted/],
    [mailDraftModule, mailWrite, /draft was not created/],
    [mailSendModule, mailWrite, /email was not sent/],
  ] as const).map(([module, args, unchanged]) => ({ module, args, unchanged })))('$module.schema.name finishes under the tool limit without a second script', async ({ module, args, unchanged }) => {
    killAtBudget();
    const result = run(module, args);
    const settled = vi.fn();
    void result.then(settled);
    await vi.advanceTimersByTimeAsync(wait);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'awaiting_permission', error: expect.stringMatching(unchanged) }));
    const failed = await result;
    if (failed.ok) throw new Error('A tool must not succeed while the dialog is unanswered');
    expect(failed.error).not.toMatch(/timeout|did not respond|超时/i);
    if (module.schema.permissionLevel === 'write') expect(failed.error).toMatch(/Do not work around this by running osascript/);
    expect(mock.launch).toHaveBeenCalledTimes(1);
    const connector = module.schema.name.startsWith('mail') ? mailConnector : remindersConnector;
    expect(connector.getCachedStatus?.()).toMatchObject({ readiness: 'failed', detailCode: 'awaiting_permission' });
    // The model often checks the status next: that answer must not turn the wait back into a slow app.
    const status = await run(connector === mailConnector ? mailModule : remindersModule, { action: 'get_status' });
    if (!status.ok) throw new Error('get_status must stay readable while the dialog is unanswered');
    expect(`${status.output} ${status.meta?.modelGuidance}`).toMatch(/waiting for them to allow (Mail|Reminders)/);
    expect(`${status.output} ${status.meta?.modelGuidance}`).not.toMatch(/timeout|did not respond/i);
    expect(mock.launch).toHaveBeenCalledTimes(1);
    mock.probe.mockResolvedValue(0);
    await expect(connector.getStatus()).resolves.toMatchObject({ readiness: 'ready', detailCode: 'ready' });
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it('parallel Mail calls and a queued draft fail with the same reason; a later request gets a fresh budget', async () => {
    killAtBudget();
    const first = run(mailModule, listMail);
    await vi.advanceTimersByTimeAsync(0);
    const parallel = run(mailModule, { action: 'list_mailboxes' });
    const draft = run(mailDraftModule, mailWrite);
    const draftSettled = vi.fn();
    void draft.then(draftSettled);
    const queueExpiry = MAIL_WRITE_TOTAL_BUDGET_MS - MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS + 1;
    await vi.advanceTimersByTimeAsync(queueExpiry);
    expect(draftSettled).toHaveBeenCalledWith(expect.objectContaining({ code: 'awaiting_permission', error: expect.stringContaining('draft was not created') }));
    await vi.advanceTimersByTimeAsync(wait - queueExpiry);
    await expect(Promise.all([first, parallel])).resolves.toEqual([
      expect.objectContaining({ code: 'awaiting_permission' }), expect.objectContaining({ code: 'awaiting_permission' }),
    ]);
    expect(mock.launch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS);
    const another = run(mailModule, listMail);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(another).resolves.toMatchObject({ code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(2);
    expect(mock.launch.mock.lastCall?.[2].timeout).toBe(wait);
  });
});

/** Real macOS: the silent check answers in milliseconds, but is held while the system dialog for that app is open. */
function holdCheckWhileDialogIsOpen(before = -1744) {
  mock.probe.mockImplementation(() => mock.launch.mock.calls.length === 0
    ? Promise.resolve(before)
    : new Promise((_, reject) => {
      setTimeout(() => reject(new Error('env_assist_bridge:bridge_unreachable')), ENV_ASSIST_BRIDGE_TIMEOUT_MS);
    }));
}
const toolLimit = 120_000;

describe('a real dialog holds the silent check', () => {
  it.each([
    [mailModule, listMail], [remindersModule, { ...reminder, action: 'list_reminders' }],
    [remindersCreateModule, reminder], [remindersUpdateModule, reminder], [remindersDeleteModule, reminder],
    [mailDraftModule, mailWrite], [mailSendModule, mailWrite],
  ].flatMap(([module, args]) => [-1744, -600].map((before) => ({
    module: module as ToolModule<Record<string, unknown>, string>, args: args as Record<string, unknown>, before,
  }))))('$module.schema.name (first reading $before) still says waiting, under the tool limit', async ({ module, args, before }) => {
    killAtBudget();
    holdCheckWhileDialogIsOpen(before);
    const settled = vi.fn();
    void run(module, args).then(settled);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'awaiting_permission' }));
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it('a call that starts while the dialog is open waits for the answer instead of the ordinary budget', async () => {
    killAtBudget();
    holdCheckWhileDialogIsOpen();
    const first = run(remindersModule, { action: 'list_lists' });
    await vi.advanceTimersByTimeAsync(1_000);
    const settled = vi.fn();
    void run(remindersCreateModule, reminder).then(settled);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    await expect(first).resolves.toMatchObject({ code: 'awaiting_permission' });
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ code: 'awaiting_permission', error: expect.stringContaining('Nothing was created') }));
    expect(mock.launch.mock.calls.map((call) => call[2].timeout)).toEqual([wait, wait]);
  });

  // A machine short of memory can take longer than the held-check budget without any dialog.
  it.each([
    ['an earlier reading', () => mock.probe.mockResolvedValue(0)],
    ['a script that returned', () => mock.probe.mockRejectedValue(new Error('env_assist_bridge:bridge_unreachable'))],
  ])('a slow check is not a dialog once access is known from %s', async (_name, before) => {
    before();
    mock.launch.mockResolvedValueOnce({ stdout: '' });
    await remindersConnector.execute('list_lists', {});
    mock.launch.mockClear();
    killAtBudget();
    mock.probe.mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve(0), 6_000); }));
    const result = run(remindersDeleteModule, reminder);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    const failed = await result;
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining('could not be confirmed') });
    expect(mock.launch.mock.calls[0]?.[2].timeout).toBe(normalRead);
  });

  it('an answer read during the wait wins over a slow check afterwards', async () => {
    killAtBudget();
    mock.probe.mockResolvedValue(-1744);
    const result = run(mailSendModule, mailWrite);
    await vi.advanceTimersByTimeAsync(30_000);
    mock.probe.mockResolvedValue(0);
    await mailConnector.getStatus();
    mock.probe.mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve(0), 6_000); }));
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    const failed = await result;
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining('could not be confirmed') });
    expect(failed).not.toHaveProperty('code');
  });

  it('Mail calls queued behind the dialog all end under the tool limit, with one script', async () => {
    killAtBudget();
    holdCheckWhileDialogIsOpen();
    const codes: unknown[] = [];
    for (const action of ['list_accounts', 'list_mailboxes', 'list_accounts', 'list_mailboxes', 'list_accounts', 'list_mailboxes']) {
      void mailConnector.execute(action, {}).catch((error: { code?: unknown }) => codes.push(error.code));
    }
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    expect(codes).toEqual(Array(6).fill('awaiting_permission'));
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['answered at the last second', () => Promise.resolve(0)],
    ['check fails at once', () => Promise.reject(new Error('env_assist_bridge:bridge_unreachable'))],
  ])('%s: the write stays unconfirmed', async (_name, second) => {
    killAtBudget();
    mock.probe.mockImplementation(() => mock.launch.mock.calls.length === 0 ? Promise.resolve(-1744) : second());
    const result = run(mailSendModule, mailWrite);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    const failed = await result;
    expect(failed).toMatchObject({ ok: false, error: expect.stringContaining('could not be confirmed') });
    expect(failed).not.toHaveProperty('code');
  });
});

const defaultListReminder = { title: 'Fixture reminder' };
const bridgeGone = () => new Promise<number>((_, reject) => {
  setTimeout(() => reject(new Error('env_assist_bridge:bridge_unreachable')), ENV_ASSIST_BRIDGE_TIMEOUT_MS);
});
const budgets = () => mock.launch.mock.calls.map((call) => call[2].timeout);

describe('a stopped script shows whether the app had answered', () => {
  it.each([
    // EventKit can keep answering "not decided" after the user allowed access.
    ['reminders_create', 'a stale data status', remindersCreateModule, defaultListReminder, () => Promise.resolve(0)],
    ['reminders_create', 'a held check', remindersCreateModule, defaultListReminder, bridgeGone],
    ['mail_send', 'an undecided check', mailSendModule, mailWrite, () => Promise.resolve(-1744)],
    ['mail_send', 'a held check', mailSendModule, mailWrite, bridgeGone],
  ] as const)('%s stopped after the app answered stays unconfirmed despite %s, without a second full wait', async (_name, _check, module, args, second) => {
    killAtBudget(`${answeredMark}\n`);
    mock.remindersData.mockResolvedValue(0);
    mock.probe.mockImplementation(() => mock.launch.mock.calls.length === 0 ? Promise.resolve(-1744) : second());
    const settled = vi.fn();
    void run(module, args).then(settled);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: expect.stringContaining('could not be confirmed') }));
    expect(settled).not.toHaveBeenCalledWith(expect.objectContaining({ code: 'awaiting_permission' }));
    // Creating a reminder is followed by one short lookup.
    expect(budgets()).toEqual(module === remindersCreateModule ? [wait, normalRead] : [wait]);
  });

  it('text the user wrote is not read as a refusal', async () => {
    // Node repeats the whole command, so the title is part of the error message.
    const title = 'Ask about: Not authorized to send Apple events (-1743)';
    killAtBudget('', `Command failed: osascript -e set name to "${title}"`);
    const result = run(remindersCreateModule, { title });
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    await expect(result).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
  });
});

describe('the second Reminders dialog, for the reminders themselves', () => {
  const calls = ([
    ['read', remindersModule, { ...reminder, action: 'list_reminders' }, /data was not read/],
    ['create in a named list', remindersCreateModule, reminder, /Nothing was created/],
    ['create in the default list', remindersCreateModule, defaultListReminder, /Nothing was created/],
    ['update', remindersUpdateModule, reminder, /reminder was not changed/],
    ['delete', remindersDeleteModule, reminder, /reminder was not deleted/],
  ] as const).map(([name, module, args, unchanged]) => ({ name, module, args, unchanged }));
  beforeEach(() => {
    killAtBudget();
    mock.probe.mockResolvedValue(0);
    mock.remindersData.mockResolvedValue(0);
  });

  it.each(calls)('$name: one 90-second wait, then waiting for you to allow', async ({ module, args, unchanged }) => {
    const settled = vi.fn();
    void run(module, args).then(settled);
    await vi.advanceTimersByTimeAsync(wait);
    expect(budgets()).toEqual([wait]);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'awaiting_permission', error: expect.stringMatching(unchanged) }));
    const status = await run(remindersModule, { action: 'get_status' });
    if (!status.ok) throw new Error('get_status must stay readable while the dialog is unanswered');
    expect(`${status.output} ${status.meta?.modelGuidance}`).toMatch(/waiting for them to allow Reminders/);
    mock.remindersData.mockResolvedValue(3);
    await expect(remindersConnector.getStatus()).resolves.toMatchObject({ readiness: 'ready', detailCode: 'ready' });
    expect(budgets()).toEqual([wait]);
  });

  it.each(calls)('$name: the same when the open dialog holds the second reading', async ({ module, args }) => {
    mock.remindersData.mockImplementation(() => mock.launch.mock.calls.length === 0 ? Promise.resolve(0) : bridgeGone());
    const settled = vi.fn();
    void run(module, args).then(settled);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'awaiting_permission' }));
    expect(budgets()).toEqual([wait]);
  });

  it.each(calls)('$name: both dialogs in one action still take one wait', async ({ module, args }) => {
    mock.probe.mockResolvedValue(-1744);
    const settled = vi.fn();
    void run(module, args).then(settled);
    await vi.advanceTimersByTimeAsync(30_000);
    mock.probe.mockResolvedValue(0); // the first dialog was allowed; the second one is open now
    await vi.advanceTimersByTimeAsync(wait - 30_000);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false, code: 'awaiting_permission' }));
    expect(budgets()).toEqual([wait]);
  });

  it.each([
    ['access allowed', () => Promise.resolve(3)],
    ['restricted', () => Promise.resolve(1)], ['refused', () => Promise.resolve(2)], ['add only', () => Promise.resolve(4)],
    ['status unreadable', () => Promise.reject(new Error('env_assist_bridge:unknown_route'))],
    ['unknown status', () => Promise.resolve(9)],
  ])('%s: the ordinary budget and an ordinary timeout', async (_name, data) => {
    mock.remindersData.mockImplementation(data);
    for (const { module, args } of calls) {
      mock.launch.mockClear();
      const result = run(module, args);
      await vi.advanceTimersByTimeAsync(toolLimit - 1);
      const failed = await result;
      expect(failed.ok).toBe(false);
      expect(failed).not.toHaveProperty('code', 'awaiting_permission');
      expect(new Set(budgets())).toEqual(new Set([normalRead]));
    }
  });

  it('a status check that the open dialog leaves without an answer keeps saying waiting', async () => {
    const result = run(remindersModule, { action: 'list_lists' });
    await vi.advanceTimersByTimeAsync(wait);
    await expect(result).resolves.toMatchObject({ code: 'awaiting_permission' });
    mock.remindersData.mockImplementation(bridgeGone);
    for (let check = 0; check < 2; check++) {
      const status = remindersConnector.getStatus();
      await vi.advanceTimersByTimeAsync(ENV_ASSIST_BRIDGE_TIMEOUT_MS);
      await expect(status).resolves.toMatchObject({ readiness: 'failed', detailCode: 'awaiting_permission' });
    }
  });

  it('a check without an answer does not undo access that was already read', async () => {
    mock.remindersData.mockResolvedValueOnce(3).mockImplementation(bridgeGone);
    await remindersConnector.getStatus();
    const result = run(remindersDeleteModule, reminder);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    await expect(result).resolves.toMatchObject({ ok: false, error: expect.stringContaining('could not be confirmed') });
    expect(new Set(budgets())).toEqual(new Set([normalRead]));
  });

  it('refused while Neo waited: neither waiting nor ready', async () => {
    const result = run(remindersModule, { action: 'list_lists' });
    await vi.advanceTimersByTimeAsync(wait);
    await expect(result).resolves.toMatchObject({ code: 'awaiting_permission' });
    mock.remindersData.mockResolvedValue(2);
    await expect(remindersConnector.getStatus()).resolves.not.toMatchObject({ detailCode: 'awaiting_permission' });
    expect(remindersConnector.getCachedStatus?.()).not.toMatchObject({ readiness: 'ready' });
  });

  it('a script that returned data proves access, although macOS may keep answering "not decided"', async () => {
    mock.launch.mockResolvedValueOnce({ stdout: '' });
    await remindersConnector.execute('list_lists', {});
    const result = run(remindersDeleteModule, reminder);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    await expect(result).resolves.toMatchObject({ ok: false, error: expect.stringContaining('could not be confirmed') });
    expect(budgets()[0]).toBe(wait);
    expect(new Set(budgets().slice(1))).toEqual(new Set([normalRead]));
  });

  it('shows no card: its button only asks for Automation, which is already allowed', async () => {
    const card = (result: unknown) => classifyEnvBlocker({ toolName: 'reminders_create', result, sessionId: 'fixture-session', runId: 'r' });
    const second = run(remindersCreateModule, reminder);
    await vi.advanceTimersByTimeAsync(wait);
    const waiting = await second;
    expect(waiting).toMatchObject({ code: 'awaiting_permission' });
    expect(card(waiting)).toBeNull();
    // The first dialog keeps its card.
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS);
    mock.probe.mockResolvedValue(-1744);
    const first = run(remindersCreateModule, reminder);
    await vi.advanceTimersByTimeAsync(wait);
    expect(card(await first)).toMatchObject({ class: 'perm_automation' });
  });

  it('Mail is never asked about it', async () => {
    const result = run(mailModule, listMail);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    expect(await result).not.toHaveProperty('code', 'awaiting_permission');
    expect(mock.remindersData).not.toHaveBeenCalled();
    expect(new Set(budgets())).toEqual(new Set([normalRead]));
  });
});

describe('an app that never starts', () => {
  it.each([
    ['reminders_create', remindersCreateModule, defaultListReminder], ['reminders_update', remindersUpdateModule, reminder],
    ['reminders_delete', remindersDeleteModule, reminder], ['mail', mailModule, listMail],
  ] as const)('%s takes one full wait and still ends under the tool limit', async (_name, module, args) => {
    killAtBudget();
    mock.probe.mockResolvedValue(-600);
    const settled = vi.fn();
    void run(module, args).then(settled);
    await vi.advanceTimersByTimeAsync(toolLimit - 1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    expect(budgets()[0]).toBe(wait);
    expect(budgets().slice(1).filter((budget) => budget === wait)).toEqual([]);
  });
});

/** Like Node: the promise carries the child, and killing the child rejects it. `events` runs inside the script. */
function launchWithChild(events: (child: { stderr: EventEmitter }, finish: () => void) => void = () => undefined) {
  const kill = vi.fn();
  mock.launch.mockImplementation((_cmd, _args, { timeout }) => {
    const stderr = new EventEmitter();
    let text = '';
    stderr.on('data', (chunk: string) => { text += chunk; });
    let end: () => void = () => undefined;
    const running = new Promise<{ stdout: string }>((resolve, reject) => {
      end = () => reject(Object.assign(new Error('Command failed: osascript'), { killed: true, signal: 'SIGTERM', stderr: text }));
      setTimeout(end, timeout);
      events({ stderr }, () => resolve({ stdout: _args.includes('return (send newMessage)') ? 'true' : 'Fixture list' }));
    });
    return Object.assign(running, { child: { stderr, kill: () => { kill(); end(); } } });
  });
  return kill;
}

describe('Stop while a dialog is open', () => {
  const writes = [
    ['reminders_create in the default list', remindersCreateModule, defaultListReminder],
    ['reminders_create in a named list', remindersCreateModule, reminder],
    ['mail_draft', mailDraftModule, mailWrite], ['mail_send', mailSendModule, mailWrite],
  ] as const;

  it.each(writes)('%s: the waiting script ends at once, so allowing later writes nothing', async (_name, module, args) => {
    const kill = launchWithChild();
    const stop = new AbortController();
    const settled = vi.fn();
    void run(module, args, stop).then(settled);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(kill).not.toHaveBeenCalled();
    stop.abort();
    await vi.advanceTimersByTimeAsync(0);
    expect(kill).toHaveBeenCalledTimes(1);
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ ok: false }));
    await vi.advanceTimersByTimeAsync(toolLimit);
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it.each([['reminders_update', remindersUpdateModule], ['reminders_delete', remindersDeleteModule]] as const)(
    '%s: the write does not start when the lookup before it is allowed after Stop', async (_name, module) => {
      launchWithChild((_child, finish) => { setTimeout(finish, 30_000); });
      const stop = new AbortController();
      const result = run(module, reminder, stop);
      await vi.advanceTimersByTimeAsync(20_000);
      stop.abort();
      await vi.advanceTimersByTimeAsync(toolLimit);
      await expect(result).resolves.toMatchObject({ ok: false });
      expect(mock.launch).toHaveBeenCalledTimes(1);
    });

  it.each(writes.filter(([, , args]) => args !== reminder))('%s: a script that is past the dialog is left to finish', async (_name, module, args) => {
    const kill = launchWithChild((child, finish) => {
      setTimeout(() => child.stderr.emit('data', `${answeredMark}\n`), 10_000);
      setTimeout(finish, 30_000);
    });
    const stop = new AbortController();
    const result = run(module, args, stop);
    await vi.advanceTimersByTimeAsync(20_000);
    stop.abort();
    await vi.advanceTimersByTimeAsync(toolLimit);
    await result;
    expect(kill).not.toHaveBeenCalled();
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });
});

describe('repeating after allowing automation lets the second Reminders question run', () => {
  const harmlessRead = 'tell application id "com.apple.reminders" to get name of every list';
  const expectedPrefix = ['-e', 'try', '-e', harmlessRead, '-e', 'end try', '-e', `log "${answeredMark}"`];
  const listArgs = { action: 'list_reminders', list: 'Fixture list' };
  const reminderLine = 'stub-1|Fixture list|Check weekly notes|false||';

  it('①a starts a second 90-second guarded script for list_reminders inside the 5-second window and returns the reminders once data is allowed', async () => {
    killAtBudget();
    mock.probe.mockResolvedValue(-1744);
    mock.remindersData.mockResolvedValue(0);

    const first = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    mock.probe.mockResolvedValue(0);
    mock.remindersData.mockResolvedValue(0);
    const secondCallArgs: string[][] = [];
    mock.launch.mockImplementation((_cmd, args, { timeout }) => {
      secondCallArgs.push(args);
      const isRead = args.join('\n').includes('every reminder');
      return new Promise((resolve) => {
        setTimeout(() => resolve({ stdout: isRead ? reminderLine : 'Fixture list' }), Math.min(timeout, 25_000));
      });
    });

    await vi.advanceTimersByTimeAsync(1_000);
    const repeated = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mock.launch).toHaveBeenCalledTimes(2);
    expect(mock.launch.mock.calls[1]?.[2].timeout).toBe(wait);
    expect(secondCallArgs[0]?.slice(0, 8)).toEqual(expectedPrefix);

    mock.remindersData.mockResolvedValue(3);
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await repeated;
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining('Check weekly notes') });
  });

  it('①b starts the second guarded script when the silent check from the first dialog is still in flight and automation resolves while data is held', async () => {
    killAtBudget();
    let resolveProbe: ((code: number) => void) | undefined;
    let resolveData: ((status: number) => void) | undefined;
    mock.probe.mockImplementation(() => mock.launch.mock.calls.length === 0
      ? Promise.resolve(-1744)
      : new Promise<number>((resolve) => { resolveProbe = resolve; }));
    mock.remindersData.mockImplementation(() => new Promise<number>((resolve) => { resolveData = resolve; }));

    const first = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(wait);
    await vi.advanceTimersByTimeAsync(APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    resolveProbe?.(0);
    await Promise.resolve();
    await Promise.resolve();

    const secondCallArgs: string[][] = [];
    mock.launch.mockImplementation((_cmd, args) => {
      secondCallArgs.push(args);
      const isRead = args.join('\n').includes('every reminder');
      return new Promise((resolve) => {
        setTimeout(() => resolve({ stdout: isRead ? reminderLine : 'Fixture list' }), 25_000);
      });
    });

    const repeated = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mock.launch).toHaveBeenCalledTimes(2);
    expect(mock.launch.mock.calls[1]?.[2].timeout).toBe(wait);
    expect(secondCallArgs[0]?.slice(0, 8)).toEqual(expectedPrefix);

    resolveData?.(3);
    await vi.advanceTimersByTimeAsync(60_000);
    const result = await repeated;
    expect(result).toMatchObject({ ok: true, output: expect.stringContaining('Check weekly notes') });
  });

  it.each([
    ['automation still undecided', -1744, false],
    ['automation still held', -1744, true],
  ] as const)('③ %s inside the 5-second window does not start a second script', async (_label, probeCode, held) => {
    killAtBudget();
    if (held) holdCheckWhileDialogIsOpen(probeCode);
    else mock.probe.mockResolvedValue(probeCode);

    const first = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(held ? wait + APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS : wait);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    const repeated = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(toolLimit);
    await expect(repeated).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it('③ data question itself unanswered inside the 5-second window does not start a second script', async () => {
    killAtBudget();
    mock.probe.mockResolvedValue(0);
    mock.remindersData.mockResolvedValue(0);

    const first = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    const repeated = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(repeated).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it('③ Mail still undecided inside the 5-second window does not start a second script', async () => {
    killAtBudget();
    mock.probe.mockResolvedValue(-1744);

    const first = run(mailModule, listMail);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    const repeated = run(mailModule, listMail);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(repeated).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);
  });

  it('③ data refused after automation was allowed does not wait 90 seconds or report awaiting_permission', async () => {
    killAtBudget();
    mock.probe.mockResolvedValue(-1744);
    mock.remindersData.mockResolvedValue(0);

    const first = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    mock.probe.mockResolvedValue(0);
    mock.remindersData.mockResolvedValue(2);
    await vi.advanceTimersByTimeAsync(1_000);
    const repeated = run(remindersModule, listArgs);
    await vi.advanceTimersByTimeAsync(normalRead + 1_000);
    const failed = await repeated;
    expect(failed.ok).toBe(false);
    expect(failed).not.toHaveProperty('code', 'awaiting_permission');
    expect(budgets()).toEqual([wait, normalRead]);
  });

  it('③ reminders_create repeated after Allow still puts the harmless read before the write', async () => {
    killAtBudget();
    mock.probe.mockResolvedValue(-1744);
    mock.remindersData.mockResolvedValue(0);

    const first = run(remindersCreateModule, defaultListReminder);
    await vi.advanceTimersByTimeAsync(wait);
    await expect(first).resolves.toMatchObject({ ok: false, code: 'awaiting_permission' });
    expect(mock.launch).toHaveBeenCalledTimes(1);

    mock.probe.mockResolvedValue(0);
    mock.remindersData.mockResolvedValue(0);
    const secondCallArgs: string[][] = [];
    mock.launch.mockImplementation((_cmd, args) => {
      secondCallArgs.push(args);
      return Promise.reject(new Error('script boundary reached'));
    });

    await vi.advanceTimersByTimeAsync(1_000);
    const repeated = run(remindersCreateModule, defaultListReminder);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(repeated).resolves.toMatchObject({ ok: false });
    expect(mock.launch).toHaveBeenCalledTimes(2);
    expect(mock.launch.mock.calls[1]?.[2].timeout).toBe(wait);
    expect(secondCallArgs[0]?.slice(0, 8)).toEqual(expectedPrefix);
    expect(secondCallArgs[0]?.slice(8).join('\n')).toMatch(/make new reminder/);
  });
});
