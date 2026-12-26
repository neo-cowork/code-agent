// Hermetic-protocol: production resolver, connector modules and grant IPC; native bridge/AppleScript fakes.
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getToolResolver } from '../../../../../src/host/tools/dispatch/toolResolver';
import { getProtocolRegistry } from '../../../../../src/host/tools/protocolRegistry';
import { getConnectorRegistry } from '../../../../../src/host/connectors/registry';
import { resetCalendarConnectorReadiness } from '../../../../../src/host/connectors/native/calendar';
import { resetMailConnectorReadiness } from '../../../../../src/host/connectors/native/mail';
import { resetRemindersConnectorReadiness } from '../../../../../src/host/connectors/native/reminders';
import { calendarSchema } from '../../../../../src/host/tools/modules/connectors/calendar.schema';
import { mailSchema } from '../../../../../src/host/tools/modules/connectors/mail.schema';
import { mailDraftSchema } from '../../../../../src/host/tools/modules/connectors/mailDraft.schema';
import { remindersCreateSchema } from '../../../../../src/host/tools/modules/connectors/remindersCreate.schema';
import type { Connector } from '../../../../../src/host/connectors/base';
import type { ToolContext } from '../../../../../src/host/tools/types';
import { MAILBOX_CONNECTOR_ID } from '../../../../../src/shared/constants';
import { ENV_ASSIST_AUTOMATION_OBSERVE_MS } from '../../../../../src/shared/constants/envAssist';
import { clearFreshNativeRefusals } from '../../../../../src/host/permissions/envAssist/nativeToolPermission';
import { appleEventsDeniedError } from '../../agent/envAssistConnectorPath';

const { fake, automation } = await vi.hoisted(async () => ({
  fake: (await import('../../../connectors/fakeCalendarBridge')).createFakeCalendarBridge(),
  automation: { status: -1744, launchState: undefined as number | undefined, reads: [] as number[], script: vi.fn() },
}));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<object>()),
  resolveShellBridgeClientFromEnv: () => ({
    async post<T>(path: string, body?: Record<string, unknown>): Promise<T> {
      if (path === '/v1/passive/automation') {
        automation.reads.push(automation.status);
        return { code: automation.status } as T;
      }
      return fake.client.post<T>(path, body);
    },
  }),
}));
vi.mock('../../../../../src/host/connectors/native/osascript', async (orig) => ({
  ...(await orig<object>()), runAppleScript: automation.script,
}));
vi.mock('../../../../../src/host/app/applicationRunRegistry', async (orig) => ({
  ...(await orig<object>()),
  getConfiguredApplicationRunRegistry: () => ({
    hasDurableOwner: () => true,
    getDurableEnvelope: () => ({}),
    getDurableCheckpointState: () => ({ schemaVersion: 1, kind: 'native', sourceMessageId: 'user', provider: 'openai', model: 'fixture',
      workspace: { root: '/tmp', cwd: '/tmp', fingerprint: 'fixture' }, logicalOperationId: 'call', operationId: 'tool:call',
      phase: 'tool_dispatched', checkpointSequence: 1 }),
  }),
}));

const { useDarwinPlatform } = await import('../../../connectors/fakeCalendarBridge');
useDarwinPlatform();
const args = {
  calendar: { action: 'list_calendars' }, mail: { action: 'list_accounts' } as Record<string, unknown>, mail_draft: { subject: 'Weekly report', to: ['a@acme.com'] },
  reminders_create: { title: 'Send weekly report' },
};
const runId = 'fresh-native-refusal';
const run = (tool: keyof typeof args, id = 'call', input: Record<string, unknown> = args[tool]) => getToolResolver().execute(tool, input, {
  workingDirectory: '/tmp', requestPermission: vi.fn(async () => true), abortSignal: new AbortController().signal,
  currentToolCallId: id, sessionId: 's', runId, foregroundToolFace: true,
} as unknown as ToolContext);

beforeEach(() => {
  fake.reset();
  fake.state.status = 0;
  fake.state.answer = 2;
  Object.assign(automation, { status: -1744, launchState: undefined, reads: [] });
  automation.script.mockReset().mockImplementation(async () => {
    if (automation.status === -600 && automation.launchState !== undefined) {
      automation.status = automation.launchState;
      await delay(3 * ENV_ASSIST_AUTOMATION_OBSERVE_MS);
    }
    automation.status = -1743;
    throw appleEventsDeniedError('Mail or Reminders');
  });
  resetCalendarConnectorReadiness(); resetMailConnectorReadiness(); resetRemindersConnectorReadiness();
  const protocol = getProtocolRegistry();
  if (!protocol.has('calendar')) protocol.register(calendarSchema, async () => (await import('../../../../../src/host/tools/modules/connectors/calendar')).calendarModule);
  if (!protocol.has('mail')) protocol.register(mailSchema, async () => (await import('../../../../../src/host/tools/modules/connectors/mail')).mailModule);
  if (!protocol.has('mail_draft')) protocol.register(mailDraftSchema, async () => (await import('../../../../../src/host/tools/modules/connectors/mailDraft')).mailDraftModule);
  if (!protocol.has('reminders_create')) protocol.register(remindersCreateSchema, async () => (await import('../../../../../src/host/tools/modules/connectors/remindersCreate')).remindersCreateModule);
  getConnectorRegistry().configure(['calendar', 'mail', 'reminders']);
});
afterEach(() => clearFreshNativeRefusals(runId));

describe('③ fresh native refusal stays an ordinary failure', () => {
  it.each(['calendar', 'mail_draft', 'reminders_create'] as const)('%s: refused now and retried in the same run', async (tool) => {
    expect(await run(tool)).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });
    expect(await run(tool, 'call-2')).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });
    if (tool === 'calendar') expect(fake.state.grants).toBe(1);
    else expect(automation.reads).toEqual(expect.arrayContaining([-1744, -1743]));
  });

  it.each(['calendar', 'mail_draft'] as const)('%s: refuses an already denied call by parking as before', async (tool) => {
    fake.state.status = 2;
    automation.status = -1743;
    await expect(run(tool)).rejects.toMatchObject({ class: tool === 'calendar' ? 'perm_calendars' : 'perm_automation' });
    expect(fake.state.grants).toBe(0);
  });

  it('a Mail refusal leaves the separately connected mailbox readable in the same run', async () => {
    const address = 'owner@example.com';
    const mailbox: Connector = {
      id: MAILBOX_CONNECTOR_ID, label: 'Mailbox', capabilities: ['get_status', 'list_messages'],
      getCachedStatus: () => ({ connected: true, capabilities: [] }) as never,
      getStatus: async () => ({ connected: true, capabilities: [] }) as never,
      execute: async (action: string) => (action === 'get_status'
        ? { data: { configured: true, connected: true, address } }
        : { data: { uidValidity: 7, total: 0, scanned: 0, messages: [] } }),
    };
    getConnectorRegistry().register(mailbox);
    try {
      expect(await run('mail_draft')).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });
      const scripts = automation.script.mock.calls.length;
      expect(await run('mail', 'direct', { action: 'list_messages', account: address })).toMatchObject({ success: true });
      expect(automation.script).toHaveBeenCalledTimes(scripts);
      // Mac Mail itself stays refused, as an ordinary failure.
      expect(await run('mail', 'mac')).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });
    } finally {
      getConnectorRegistry().unregister(MAILBOX_CONNECTOR_ID);
    }
  });

  it('a closed Mail app becomes undecided during the tool call, then refuses', async () => {
    automation.status = -600;
    automation.launchState = -1744;
    expect(await run('mail_draft')).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });
    expect(automation.reads[0]).toBe(-600);
    expect(automation.reads).toEqual(expect.arrayContaining([-1744, -1743]));
  });

  it('a closed Mail app already denied still parks when no undecided reading was observed', async () => {
    automation.status = -600;
    automation.launchState = -1743;
    await expect(run('mail_draft')).rejects.toMatchObject({ class: 'perm_automation', target: 'mail' });
    expect(automation.reads[0]).toBe(-600);
    expect(automation.reads).toContain(-1743);
    expect(automation.reads).not.toContain(-1744);
  });
});
