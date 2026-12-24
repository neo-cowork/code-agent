// Hermetic protocol: real tool handlers and native connectors, with the process and passive shell boundaries stubbed.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connector } from '../../../src/host/connectors/base';
import type { ToolContext, ToolModule } from '../../../src/host/protocol/tools';
import { APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS, APPLE_EVENTS_PERMISSION_RETRY_WINDOW_MS, ENV_ASSIST_BRIDGE_TIMEOUT_MS, MAIL_WRITE_APPLESCRIPT_TIMEOUT_MS, MAIL_WRITE_TOTAL_BUDGET_MS } from '../../../src/shared/constants/envAssist';
import { MAIL_APP_SYNC } from '../../../src/shared/constants/mailbox';

const mock = vi.hoisted(() => ({
  probe: vi.fn<(target: string, ask: false) => Promise<number>>(),
  launch: vi.fn<(cmd: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string }>>(),
  get: vi.fn<(name: string) => Connector | undefined>(),
}));
vi.mock('child_process', async (original) => ({
  ...await original<typeof import('child_process')>(),
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: mock.launch }),
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  resolveShellBridgeClientFromEnv: () => ({}),
}));
vi.mock('../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({
  createShellPassiveBridge: () => ({ AEDeterminePermissionToAutomateTarget: mock.probe }),
}));
vi.mock('../../../src/host/connectors', () => ({ getConnectorRegistry: () => ({ get: mock.get }) }));
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'en' } }) }),
}));

import { mailConnector, resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { remindersConnector, resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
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
  resetMailConnectorReadiness();
  resetRemindersConnectorReadiness();
  mock.get.mockImplementation((id) => cases.find((entry) => entry.connector.id === id)?.connector);
  mock.probe.mockResolvedValue(-1744);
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
        expect(mock.launch).toHaveBeenCalledExactlyOnceWith('osascript', expect.any(Array), {
          timeout: probe === -1744 || probe === -600 ? APPLE_EVENTS_PERMISSION_PROMPT_TIMEOUT_MS : ordinary,
          maxBuffer: expect.any(Number),
        });
      });
    }
  });
}

describe('the event that waits behind the dialog is never a write', () => {
  // The user may allow access after Neo stopped the script. Only its first event has reached the app by then.
  const firstAppEvent = (args: string[]) => args.filter((_, index) => args[index - 1] === '-e')
    .find((line) => /^\s*(tell application|make new|set \w+ to (make new|default list))/.test(line));

  it.each([
    { connector: remindersConnector, action: 'create_reminder', payload: reminder, bundle: 'com.apple.reminders' },
    { connector: mailConnector, action: 'draft_message', payload: mailWrite, bundle: 'com.apple.mail' },
    { connector: mailConnector, action: 'send_message', payload: mailWrite, bundle: 'com.apple.mail' },
  ])('$action', async ({ connector, action, payload, bundle }) => {
    mock.launch.mockRejectedValue(new Error('script boundary reached'));
    for (const probe of [-1744, -600]) {
      mock.probe.mockResolvedValue(probe);
      await expect(connector.execute(action, { ...payload })).rejects.toThrow('script boundary reached');
      expect(firstAppEvent(mock.launch.mock.lastCall![1])).toBe(`tell application id "${bundle}" to count windows`);
    }
    mock.probe.mockResolvedValue(0);
    await expect(connector.execute(action, { ...payload })).rejects.toThrow('script boundary reached');
    expect(mock.launch.mock.lastCall![1].join('\n')).not.toContain('count windows');
  });
});

function killAtBudget() {
  mock.launch.mockImplementation((_cmd, _args, { timeout }) => new Promise((_, reject) => {
    setTimeout(() => reject(Object.assign(new Error('Command failed: osascript'), { killed: true, signal: 'SIGTERM', stderr: '' })), timeout);
  }));
}

async function run(module: ToolModule<Record<string, unknown>, string>, args: Record<string, unknown>) {
  const handler = await module.createHandler();
  const ctx: ToolContext = {
    sessionId: 'fixture-session', workingDir: process.cwd(),
    abortSignal: new AbortController().signal, logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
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
