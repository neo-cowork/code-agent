import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { calendarModule } from '../../../src/host/tools/modules/connectors/calendar';
import { remindersModule } from '../../../src/host/tools/modules/connectors/reminders';
import { mailModule } from '../../../src/host/tools/modules/connectors/mail';
import { mailSendModule } from '../../../src/host/tools/modules/connectors/mailSend';
import { meetingRecordsModule } from '../../../src/host/tools/modules/lightMemory/meetingRecords';
import { ToolExecutor, type ToolExecutorConfig } from '../../../src/host/tools/toolExecutor';

import { overrideBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { recordHumanGrant } from '../../../src/host/permissions/humanGrantPolicy';
import { getPolicyEngine, resetPolicyEngine } from '../../../src/host/permissions/policyEngine';

const connector = vi.hoisted(() => ({ execute: vi.fn(async () => ({ data: [] })) }));
vi.mock('../../../src/host/connectors', async (original) => ({
  ...await original<typeof import('../../../src/host/connectors')>(),
  getConnectorRegistry: () => ({ get: () => connector }),
}));

const reads = [calendarModule, remindersModule, mailModule, meetingRecordsModule];
const registered: string[] = [];
beforeAll(() => {
  const restore = overrideBrowserWindowInteractionProbe(() => true);
  const registry = getProtocolRegistry();
  for (const mod of [...reads, mailSendModule]) {
    if (registry.has(mod.schema.name)) continue;
    registry.register(mod.schema, async () => mod);
    registered.push(mod.schema.name);
  }
  return restore;
});
afterAll(() => registered.forEach(name => getProtocolRegistry().unregister(name)));

function setup(mode: ToolExecutorConfig['permissionModeOverride'] = 'default') {
  const ask = vi.fn<ToolExecutorConfig['requestPermission']>().mockResolvedValue({ approved: false, denialSource: 'user' });
  const executor = new ToolExecutor({ workingDirectory: tmpdir(), requestPermission: ask, permissionModeOverride: mode });
  executor.setAuditEnabled(false);
  const options = { sessionId: randomUUID(), sourceMessageId: randomUUID() };
  function allowSession() {
    ask.mockImplementation(async request => {
      recordHumanGrant('allow_session', { ...request, id: randomUUID(), timestamp: Date.now() });
      return { approved: true, approvalSource: 'user' };
    });
  }
  return { executor, ask, options, allowSession };
}

const matrix = reads.flatMap(({ schema }) =>
  schema.inputSchema.properties!.action.enum!.map(action => [schema.name, String(action)] as const));
it.each(matrix)('first read %s %s', async (tool, action) => {
  const { executor, ask, options } = setup();
  const result = await executor.execute(tool, { action }, options);
  if (action === 'get_status') {
    // Exempt only from private-read consent. Preserve the existing connector probe gate.
    expect(ask).toHaveBeenCalledOnce();
    expect(ask.mock.calls[0][0].privateRead).toBeUndefined();
    expect(ask.mock.calls[0][0].details.action).toBe('get_status');
    expect(result.success).toBe(false);
    return;
  }
  expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    tool, privateRead: expect.objectContaining({ category: tool }), forceConfirm: true,
  }));
  expect(result.success).toBe(false);
});

it('allow covers only this conversation across messages', async () => {
  const { executor, ask, options, allowSession } = setup();
  allowSession();
  for (const sessionId of [options.sessionId, options.sessionId, randomUUID()]) {
    await executor.execute('reminders', { action: 'list_lists' }, { sessionId, sourceMessageId: randomUUID() });
  }
  expect(ask).toHaveBeenCalledTimes(2);
});

it('allow covers only this category including normalized calendar windows', async () => {
  const { executor, ask, options, allowSession } = setup();
  allowSession();
  await executor.execute('calendar', { action: 'list_calendars' }, options);
  await executor.execute('calendar', { action: 'list_events', from_local: '2026-12-03 08:00' }, options);
  await executor.execute('reminders', { action: 'list_lists' }, options);
  expect(ask.mock.calls.map(([r]) => r.tool)).toEqual(['calendar', 'reminders']);
});

it('allow covers only this account until all accounts are approved', async () => {
  const { executor, ask, options, allowSession } = setup();
  allowSession();
  for (const account of ['A', 'A', ' A ', 'B', undefined, 'C']) {
    await executor.execute('mail', { action: 'list_mailboxes', account }, options);
  }
  expect(ask.mock.calls.map(([r]) => r.privateRead?.account)).toEqual(['A', 'B', undefined]);
});

it('deny refuses the read and holds until the next user message even with preapproval', async () => {
  const { executor, ask, options } = setup();
  connector.execute.mockClear();
  const opts = { ...options, preApprovedTools: new Set(['reminders']) };
  for (const action of ['list_lists', 'list_reminders']) {
    expect((await executor.execute('reminders', { action }, opts)).success).toBe(false);
  }
  expect(ask).toHaveBeenCalledOnce();
  await executor.execute('reminders', { action: 'list_lists' }, { ...opts, sourceMessageId: randomUUID() });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(connector.execute).not.toHaveBeenCalled();
});

it('a read grant never replaces an outbound confirmation', async () => {
  const { executor, ask, options, allowSession } = setup();
  allowSession();
  await executor.execute('mail', { action: 'list_accounts' }, options);
  ask.mockResolvedValue({ approved: false, denialSource: 'user' });
  const result = await executor.execute('mail_send', { subject: 'Report', to: ['recipient@acme.com'] }, options);
  expect(result.success).toBe(false);
  expect(ask.mock.calls.map(([r]) => r.tool)).toEqual(['mail', 'mail_send']);
});

it('respects an exact connector allow rule', async () => {
  const { executor, ask, options } = setup();
  getPolicyEngine().loadUserRules({ allow: ['reminders'] }, 'user-ui');
  try {
    await executor.execute('reminders', { action: 'list_lists' }, options);
    expect(ask).not.toHaveBeenCalled();
  } finally {
    resetPolicyEngine();
  }
});

it.each(['acceptEdits', 'readOnly', 'bypassPermissions', 'dontAsk', 'plan', 'delegate'] as const)(
  'keeps %s outside private read consent', async mode => {
    const { executor, ask, options } = setup(mode);
    await executor.execute('reminders', { action: 'list_lists' }, options);
    expect(ask.mock.calls.some(([r]) => r.privateRead)).toBe(false);
  },
);

it('coalesces simultaneous first reads', async () => {
  const { executor, ask, options, allowSession } = setup();
  allowSession();
  await Promise.all(['list_lists', 'list_reminders'].map(action => executor.execute('reminders', { action }, options)));
  expect(ask).toHaveBeenCalledOnce();
});

it('list_accounts with account A still needs all accounts and denial prevents enumeration', async () => {
  const { executor, ask, options, allowSession } = setup();
  allowSession();
  const scoped = await executor.execute('mail', { action: 'list_mailboxes', account: 'A' }, options);
  expect(scoped.success).toBe(true);
  expect(ask.mock.calls[0][0].privateRead?.account).toBe('A');

  const args = { action: 'list_accounts', account: 'A' };
  connector.execute.mockClear();
  ask.mockResolvedValue({ approved: false, denialSource: 'user' });
  const refused = await executor.execute('mail', args, { ...options, sourceMessageId: randomUUID() });
  expect(connector.execute).not.toHaveBeenCalled();
  expect(refused.success).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[1][0].privateRead).toEqual({ category: 'mail', account: undefined });

  allowSession();
  const approved = await executor.execute('mail', args, { ...options, sourceMessageId: randomUUID() });
  expect(approved.success).toBe(true);
  expect(ask).toHaveBeenCalledTimes(3);
  expect(connector.execute).toHaveBeenCalledExactlyOnceWith('list_accounts', expect.anything());
  await executor.execute('mail', { action: 'list_mailboxes', account: 'B' }, options);
  expect(ask).toHaveBeenCalledTimes(3);
});
