// Hermetic-protocol: production engine, resolver, connector tools and notice writer make the tool results;
// the stored conclusion judges them. Only the native bridge, AppleScript and the durable-run lookup are fakes.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, ToolCall, ToolResult } from '../../../src/shared/contract';
import type { ToolSchema } from '../../../src/host/protocol/tools';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { getPermissionModeManager } from '../../../src/host/permissions/modes';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getConnectorRegistry } from '../../../src/host/connectors/registry';
import { resetCalendarConnectorReadiness } from '../../../src/host/connectors/native/calendar';
import { resetMailConnectorReadiness } from '../../../src/host/connectors/native/mail';
import { resetRemindersConnectorReadiness } from '../../../src/host/connectors/native/reminders';
import { clearFreshNativeRefusals } from '../../../src/host/permissions/envAssist/nativeToolPermission';
import { calendarCreateEventSchema } from '../../../src/host/tools/modules/connectors/calendarCreateEvent.schema';
import { calendarDeleteEventSchema } from '../../../src/host/tools/modules/connectors/calendarDeleteEvent.schema';
import { calendarUpdateEventSchema } from '../../../src/host/tools/modules/connectors/calendarUpdateEvent.schema';
import { mailDraftSchema } from '../../../src/host/tools/modules/connectors/mailDraft.schema';
import { remindersCreateSchema } from '../../../src/host/tools/modules/connectors/remindersCreate.schema';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { resolveRunTerminalConclusion, resolveStoredRunTerminalConclusion } from '../../../src/host/task/runTerminalConclusion';
import { appleEventsDeniedError } from '../host/agent/envAssistConnectorPath';
import { makeEngine } from '../host/runtime/envResumeContext';

vi.unmock('better-sqlite3');
const { fake, automation } = await vi.hoisted(async () => ({
  fake: (await import('../connectors/fakeCalendarBridge')).createFakeCalendarBridge(),
  automation: { status: -1744, parkable: true, script: vi.fn() },
}));
vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async (orig) => ({
  ...(await orig<object>()),
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => ({
    async post<T>(path: string, body?: Record<string, unknown>): Promise<T> {
      if (path === '/v1/passive/automation') return { code: automation.status } as T;
      return fake.client.post<T>(path, body);
    },
  }),
}));
vi.mock('../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn(async () => true) }));
vi.mock('../../../src/host/connectors/native/osascript', async (orig) => ({ ...(await orig<object>()), runAppleScript: automation.script }));
vi.mock('../../../src/host/app/applicationRunRegistry', async (orig) => ({
  ...(await orig<object>()),
  getConfiguredApplicationRunRegistry: () => ({
    hasDurableOwner: () => automation.parkable,
    getDurableEnvelope: () => ({}),
    getDurableCheckpointState: () => ({ schemaVersion: 1, kind: 'native', sourceMessageId: 'user', provider: 'openai', model: 'fixture',
      workspace: { root: '/tmp', cwd: '/tmp', fingerprint: 'fixture' }, logicalOperationId: 'call', operationId: 'tool:call',
      phase: 'tool_dispatched', checkpointSequence: 1 }),
  }),
}));
const { useDarwinPlatform } = await import('../connectors/fakeCalendarBridge');
useDarwinPlatform();

const WRITES = {
  reminders_create: { target: 'reminders', args: { title: 'Send weekly report' } },
  mail_draft: { target: 'mail', args: { subject: 'Weekly report', to: ['a@acme.com'], content: 'Three points' } },
  calendar_create_event: { target: 'calendar', args: { title: 'Review', start_local: '2026-12-25 09:00' } },
  calendar_update_event: { target: 'calendar', args: { calendar: 'Work', event_uid: 'event-1', title: 'Review' } },
  calendar_delete_event: { target: 'calendar', args: { calendar: 'Work', event_uid: 'event-1' } },
} as const;
type WriteTool = keyof typeof WRITES;
const TOOLS = Object.keys(WRITES) as WriteTool[];
const runId = 'attended-refusal-run';
let sessionId = '';
let messages: Message[] = [];
let clock = 0;

const at = (message: Omit<Message, 'id' | 'timestamp'> & { id?: string }): Message => ({ id: randomUUID(), timestamp: ++clock, ...message });
const user = (extra: Partial<Message> = {}) => messages.push(at({ role: 'user', content: 'Do this, then summarize the minutes.', ...extra }));
const reply = (content = 'That part was not done because access is off. Here are the three points.') => messages.push(at({ role: 'assistant', content }));
const failed = (name: string, error: string, metadata?: ToolResult['metadata']) => {
  const call: ToolCall = { id: randomUUID(), name, arguments: { file_path: 'summary.md', content: 'text' } };
  messages.push(at({ role: 'assistant', content: '', toolCalls: [call] }));
  messages.push(at({ role: 'tool', content: '', toolResults: [{ toolCallId: call.id, success: false, error, ...(metadata ? { metadata } : {}) }] }));
};

/** One model step through the production engine; the stored rows are what the run would have saved. */
async function step(tool: WriteTool, ctxPatch: { foregroundToolFace?: boolean; unattendedTurn?: boolean } = { foregroundToolFace: true }) {
  const call: ToolCall = { id: randomUUID(), name: tool, arguments: { ...WRITES[tool].args } };
  messages.push(at({ role: 'assistant', content: 'On it.', toolCalls: [call] }));
  const { ctx, engine } = makeEngine((async (name: string, args: Record<string, unknown>, options: Record<string, unknown>) => getToolResolver().execute(name, args, {
    workingDirectory: '/tmp', requestPermission: async () => true, abortSignal: new AbortController().signal, ...options, sessionId, runId,
  } as never)) as never);
  Object.assign(ctx, { sessionId, runId, messages, ...ctxPatch });
  const results = await engine.executeToolsWithHooks([call]);
  messages.push(at({ role: 'tool', content: '', toolResults: results }));
  expect(results).toMatchObject([{ toolCallId: call.id }]);
  return results[0];
}

/** The step fails because access is off, and the denied card is shown. */
async function attempt(tool: WriteTool, ctxPatch?: Parameters<typeof step>[1]) {
  const result = await step(tool, ctxPatch);
  const notice = result.metadata?.envAssist as { target?: { id: string }; sentenceKey?: string } | undefined;
  expect(result.success).toBe(false);
  expect(notice).toMatchObject({ target: { id: WRITES[tool].target }, sentenceKey: `env.sentence.${WRITES[tool].target}Denied` });
}

beforeEach(() => {
  sessionId = randomUUID(); messages = []; clock = 0;
  const sessions = getSessionManager();
  vi.spyOn(sessions, 'getMessages').mockImplementation(async () => [...messages]);
  vi.spyOn(sessions, 'addMessageToSession').mockImplementation(async (_session: string, message: Message) => {
    const index = messages.findIndex(({ id }) => id === message.id);
    if (index < 0) messages.push(message); else messages[index] = message;
  });
  fake.reset(); fake.state.status = 0; fake.state.answer = 2;
  automation.status = -1744;
  automation.parkable = true;
  automation.script.mockReset().mockImplementation(async () => { automation.status = -1743; throw appleEventsDeniedError('Mail or Reminders'); });
  resetCalendarConnectorReadiness(); resetMailConnectorReadiness(); resetRemindersConnectorReadiness();
  const protocol = getProtocolRegistry();
  const register = (schema: ToolSchema, load: Parameters<typeof protocol.register>[1]) => { if (!protocol.has(schema.name)) protocol.register(schema, load); };
  register(remindersCreateSchema, async () => (await import('../../../src/host/tools/modules/connectors/remindersCreate')).remindersCreateModule);
  register(mailDraftSchema, async () => (await import('../../../src/host/tools/modules/connectors/mailDraft')).mailDraftModule);
  register(calendarCreateEventSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendarCreateEvent')).calendarCreateEventModule);
  register(calendarUpdateEventSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendarUpdateEvent')).calendarUpdateEventModule);
  register(calendarDeleteEventSchema, async () => (await import('../../../src/host/tools/modules/connectors/calendarDeleteEvent')).calendarDeleteEventModule);
  getConnectorRegistry().configure(['calendar', 'mail', 'reminders']);
});
afterEach(() => { clearFreshNativeRefusals(runId); getBackgroundTaskManager().moveToForeground(sessionId); vi.restoreAllMocks(); });

// These tests judge a terminal result, not a waiting run. A previously denied write now
// parks when it has a durable owner; use the ordinary failure path for these conclusions.
const alreadyDenied = () => { fake.state.status = 2; automation.status = -1743; automation.parkable = false; };
const writeFailed = { status: 'error', code: 'delivery_failure', detail: 'write_failed' };

describe('a write the user refused macOS access for, in a run they are watching', () => {
  it.each(TOOLS)('%s: the run that said so and did the rest ends as completed', async (tool) => {
    user(); await attempt(tool); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual({ status: 'completed' });
  });

  it.each(TOOLS)('%s: a second try in the same run changes nothing', async (tool) => {
    user(); await attempt(tool); await attempt(tool); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual({ status: 'completed' });
  });

  it.each(['reminders_create', 'calendar_create_event'] as const)('%s: access refused on an earlier day counts the same', async (tool) => {
    alreadyDenied();
    user(); await attempt(tool); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual({ status: 'completed' });
  });
});

describe('the user turns access on in System Settings while the run is still going', () => {
  it.each(['reminders_create', 'mail_draft', 'calendar_create_event'] as const)('%s: the next try runs instead of asking for access that is already on', async (tool) => {
    user(); await attempt(tool);
    fake.state.status = 3; automation.status = 0;
    automation.script.mockReset().mockResolvedValue('item-1|Work|Send weekly report|false|');
    const again = await step(tool);
    expect(again.metadata?.envAssist).toBeUndefined();
    expect(again).toMatchObject({ success: true });
    reply('It is saved now.');
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual({ status: 'completed' });
  });
});

describe('the desktop event path stores the same ending', () => {
  it.each([
    ['refused Reminders write', false, 'completed'],
    ['refused Reminders write plus a failed file write', true, 'error'],
  ] as const)('%s', async (_name, unrelatedFailure, status) => {
    user(); await attempt('reminders_create');
    if (unrelatedFailure) failed('Write', 'EACCES');
    reply();
    const update = vi.spyOn(getSessionManager(), 'updateSession').mockResolvedValue(undefined);
    await persistTaskManagerEvent({
      turnStateBySession: new Map(), backgroundPermissionOwners: new Map(), backgroundRunTerminalErrors: new Map(),
      messageDeltaAccumulator: new MessageDeltaAccumulator(), primaryRunId: runId,
    }, sessionId, { type: 'agent_complete', data: null } as AgentEvent);
    expect(update.mock.calls.filter(([id]) => id === sessionId).map(([, updates]) => updates.status)).toEqual([status]);
  });
});

describe('what still ends as a failure', () => {
  it('3a: any other failed write, also one that only lacks authorization', async () => {
    user(); failed('Write', 'EACCES'); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
    messages = []; user(); failed('reminders_create', 'not_authorized', { code: 'not_authorized' }); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it.each(['before', 'after'] as const)('3b: an unrelated write that failed %s the refused one', async (order) => {
    user();
    if (order === 'before') failed('Write', 'EACCES');
    await attempt('reminders_create');
    if (order === 'after') failed('Write', 'EACCES');
    reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it('3c: no final reply, even when the model wrote a line before calling the tool', async () => {
    user(); await attempt('reminders_create');
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
    reply('   ');
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it.each(['reminders_create', 'calendar_create_event'] as const)('3d: %s in a scheduled session', async (tool) => {
    alreadyDenied(); getPermissionModeManager().markUnattendedSession(sessionId);
    user(); await attempt(tool); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it.each([
    ['a delegated or background run (no foreground tools)', {}],
    ['a loop round nobody watches', { foregroundToolFace: true, unattendedTurn: true }],
  ] as const)('3d: %s', async (_name, ctxPatch) => {
    alreadyDenied();
    user(); await attempt('reminders_create', ctxPatch); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it('3d: a run the user moved to the background', async () => {
    vi.spyOn(getBackgroundTaskManager(), 'isTaskRunning').mockImplementation((id) => id === sessionId);
    user(); await attempt('reminders_create'); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it('3d: a turn Neo started itself to report a finished task', async () => {
    user({ isMeta: true, metadata: { relayedInput: { source: 'background-wake', taskId: 'task-1' } } });
    await attempt('reminders_create'); reply();
    expect(await resolveStoredRunTerminalConclusion(sessionId, runId)).toEqual(writeFailed);
  });

  it('3d: a caller that does not say the user is there', async () => {
    user(); await attempt('reminders_create'); reply();
    expect(resolveRunTerminalConclusion(messages)).toEqual(writeFailed);
  });
});
