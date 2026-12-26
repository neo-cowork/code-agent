// Evidence class: hermetic-protocol (fake native bridge + in-memory message store). Not real-device proof.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';

const mocks = vi.hoisted(() => ({ messages: [] as Message[], events: [] as Array<{ sessionId: string; event: AgentEvent }> }));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => mocks.messages.map((m) => structuredClone(m)),
    addMessageToSession: async (_s: string, m: Message) => {
      const i = mocks.messages.findIndex((x) => x.id === m.id);
      if (i >= 0) mocks.messages[i] = m; else mocks.messages.push(m);
    },
  }),
}));
vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({
  emitExternalAgentEvent: (sessionId: string, event: AgentEvent) => { mocks.events.push({ sessionId, event }); },
}));
vi.mock('../../../../../src/host/permissions/envAssist/shellBridge/client', () => ({ canRequestEnvGrant: async () => true, resolveShellBridgeClientFromEnv: () => ({ post: async () => ({}) }) }));
vi.mock('../../../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({ createShellPassiveBridge: () => passive }));
vi.mock('../../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn(async () => true) }));

import { publishEnvAssistToolNotice } from '../../../../../src/host/permissions/envAssist/toolNotice';
import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';

/** Calendar is EventKit (perm_calendars): 0 undecided; the dialog answer flips it to 3 full access or 2 refused. */
const tcc = { status: 0 as 0 | 2 | 3, automation: -1744 as -1744 | -1743, allowOnPrompt: true, prompts: 0 };
const passive: PassiveBridge = {
  AXIsProcessTrusted: async () => false, CGPreflightScreenCaptureAccess: async () => false, IOHIDCheckAccess: async () => 1,
  AEDeterminePermissionToAutomateTarget: async () => tcc.automation,
  EKAuthorizationStatusForEvents: async () => tcc.status,
};
const grant: PromptingBridge = {
  requestAccessibility: async () => undefined, CGRequestScreenCaptureAccess: async () => undefined, IOHIDRequestAccess: async () => undefined,
  AEDeterminePermissionToAutomateTarget: async () => { tcc.prompts++; tcc.automation = -1743; },
  requestFullAccessToEvents: async () => { tcc.prompts++; tcc.status = tcc.allowOnPrompt ? 3 : 2; },
};
const settledAll = vi.fn(async () => undefined);
const open = vi.fn(async () => true);

let handler: HandlerFn;
const call = async (action: string, payload: unknown) => ((await handler({} as never, { action, payload })) as { data: unknown }).data;
const stored = () => mocks.messages.find((m) => m.id.startsWith('env-assist:'))!.metadata!.envAssist!;

async function showCalendarCard(toolName = 'calendar', runId = 'run-1'): Promise<EnvAssistNotice> {
  const result = { success: false, error: 'denied', metadata: { code: 'not_authorized' } } as never;
  await publishEnvAssistToolNotice({ toolName, result, sessionId: 's', runId, onEvent: () => undefined });
  return stored();
}

beforeEach(() => {
  mocks.messages.length = 0; mocks.events.length = 0;
  Object.assign(tcc, { status: 0, automation: -1744, allowOnPrompt: true, prompts: 0 });
  settledAll.mockClear(); open.mockClear();
  vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
  registerEnvAssistHandlers({
    available: () => true, open, passiveBridge: passive, grantBridge: grant,
    calendarGranted: settledAll, sleep: async () => undefined,
    findNotice: async (id) => mocks.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
  });
});

describe('env-assist card closes once the permission is granted', () => {
  it('①clicking allow → granted: persisted notice is resolved with no button, and broadcast', async () => {
    const card = await showCalendarCard();
    expect(card).toMatchObject({ class: 'perm_calendars', phase: 'needs_user', action: { kind: 'request_grant', payload: { pane: 'calendars' } } });
    expect(await call('act', { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'calendars' } }))
      .toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
    // What a reload reads back.
    expect(stored()).toMatchObject({ id: card.id, phase: 'resolved', doneKey: 'env.done.calendar' });
    expect(stored().action).toBeUndefined();
    expect(mocks.events).toEqual([{ sessionId: 's', event: { type: 'env_assist_notice', data: stored() } }]);
    expect(tcc.prompts).toBe(1);
    // One permission: the same grant settles every other calendar card / parked run too.
    expect(settledAll).toHaveBeenCalledWith('env_assist_granted');
    // A resolved card can't be clicked again.
    expect(await call('act', { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'calendars' } })).toMatchObject({ status: 'rejected' });
  });

  it.each([
    ['calendar', 'calendar', 'calendars'], ['mail_draft', 'mail', 'automation'], ['reminders_create', 'reminders', 'automation'],
  ])('①a click the user declines keeps the card open (%s)', async (tool, target, pane) => {
    tcc.allowOnPrompt = false;
    const card = await showCalendarCard(tool);
    const denied = { phase: 'needs_user', sentenceKey: `env.sentence.${target}Denied`,
      action: { kind: 'open_settings_pane', labelKey: 'env.allow.openSettings', payload: { pane } } };
    expect(await call('act', { noticeId: card.id, actionKind: 'request_grant', payload: { pane } }))
      .toMatchObject({ status: 'checked', outcome: { status: 'denied' }, notice: denied });
    expect(stored()).toMatchObject(denied);
    expect(mocks.events).toEqual([{ sessionId: 's', event: { type: 'env_assist_notice', data: stored() } }]);
    expect(open).not.toHaveBeenCalled(); // just answered "Don't Allow": respect it, don't chase with Settings
    expect(await call('act', { noticeId: card.id, actionKind: 'open_settings_pane', payload: { pane } }))
      .toMatchObject({ status: 'opened' });
    expect(open).toHaveBeenCalledExactlyOnceWith(pane);
    expect(tcc.prompts).toBe(1);
  });

  it('②granted in System Settings (no click): recheck closes the card without prompting', async () => {
    const card = await showCalendarCard();
    tcc.status = 2;
    expect(await call('recheck', { noticeId: card.id })).toMatchObject({ status: 'checked', outcome: { status: 'denied' },
      notice: { phase: 'needs_user', sentenceKey: 'env.sentence.calendarDenied', action: { labelKey: 'env.allow.openSettings' } } });
    expect(stored()).toMatchObject({ phase: 'needs_user', sentenceKey: 'env.sentence.calendarDenied' });
    expect(await showCalendarCard('calendar', 'run-2')).toMatchObject({ id: card.id, runId: 'run-2' });
    expect(mocks.messages).toHaveLength(1);
    tcc.status = 3; // user flipped the switch in Settings
    expect(await call('recheck', { noticeId: card.id })).toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
    expect(stored()).toMatchObject({ phase: 'resolved', doneKey: 'env.done.calendar' });
    expect(stored().action).toBeUndefined();
    expect(mocks.events).toHaveLength(2);
    expect(tcc.prompts).toBe(0);
    // A resolved card no longer probes; it gets its persisted done copy back (covers a broadcast missed by the chat view).
    expect(await call('recheck', { noticeId: card.id })).toMatchObject({ status: 'checked', notice: { id: card.id, phase: 'resolved' } });
    expect(tcc.prompts).toBe(0);
    expect(await call('recheck', { noticeId: 'missing' })).toMatchObject({ status: 'rejected' });
  });

  it('concurrent rechecks (mount + window focus) resolve and broadcast once', async () => {
    const card = await showCalendarCard();
    tcc.status = 3;
    await Promise.all([call('recheck', { noticeId: card.id }), call('recheck', { noticeId: card.id })]);
    expect(stored().phase).toBe('resolved');
    expect(mocks.events).toHaveLength(1);
  });

  it('④an old card from before the switch (perm_automation|calendar, pane automation) reads the EventKit truth, never Apple events', async () => {
    const old: EnvAssistNotice = {
      id: 'run-0|perm_automation|calendar', sessionId: 's', runId: 'run-0', class: 'perm_automation',
      target: { id: 'calendar', labelKey: 'env.target.calendar' }, phase: 'needs_user', sentenceKey: 'env.sentence.calendar',
      action: { kind: 'request_grant', labelKey: 'env.allow.calendar', payload: { pane: 'automation' } },
      resume: { mode: 'manual' }, updatedAt: 1,
    };
    mocks.messages.push({ id: `env-assist:${old.id}`, role: 'assistant', content: '', timestamp: 1, metadata: { envAssist: old } });
    expect(await call('recheck', { noticeId: old.id })).toMatchObject({ outcome: { status: 'undecided' } });
    // One click, one EventKit dialog (the legacy Apple-events grant is not asked again).
    expect(await call('act', { noticeId: old.id, actionKind: 'request_grant', payload: { pane: 'automation' } }))
      .toMatchObject({ status: 'checked', outcome: { status: 'granted' } });
    expect(tcc.prompts).toBe(1);
    expect(stored()).toMatchObject({ phase: 'resolved', doneKey: 'env.done.calendar' });
  });

  it('③model guidance (non-parking runs only) points at the card, asks to resend, and never promises a follow-up', async () => {
    const result = { success: false, error: 'denied', metadata: { code: 'not_authorized' } } as { error?: string };
    await publishEnvAssistToolNotice({ toolName: 'calendar', result: result as never, sessionId: 's', runId: 'run-2', onEvent: () => undefined });
    expect(result.error).toContain('allow it with that button on the card and then ask again');
    expect(result.error).toContain('Do not claim you will check or continue on your own');
  });
});
