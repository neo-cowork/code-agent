// Hermetic-protocol: production click handler and wait loop; fake native bridge, run registry and continue route.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';

const state = vi.hoisted(() => ({
  messages: [] as Message[],
  /** What the run waits on; undefined while no lease on it is held (still parking, or not reclaimed after a restart). */
  waitingOn: undefined as string | undefined,
  resumed: vi.fn(async () => ({ runId: 'run-1' })),
}));
vi.mock('../../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async () => state.messages.map((m) => structuredClone(m)),
    addMessageToSession: async (_s: string, m: Message) => { state.messages[state.messages.findIndex((x) => x.id === m.id)] = m; },
  }),
}));
vi.mock('../../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: () => undefined }));
vi.mock('../../../../../src/host/app/applicationRunRegistry', async (orig) => ({
  ...(await orig<object>()),
  getApplicationRunRegistry: () => ({
    findRecoveredWaitingRun: ({ sessionId }: { sessionId: string }) => state.waitingOn && { sessionId, runId: 'run-1' },
    getDurableEnvelope: () => ({ runId: 'run-1', interruptCause: 'env_blocked',
      envBlocked: { class: 'perm_automation', target: 'mail', toolCallId: state.waitingOn } }),
  }),
}));
vi.mock('../../../../../src/host/app/durableRunContinuation', () => ({ continueParkedDurableRun: state.resumed }));
vi.mock('../../../../../src/host/task/TaskManager', () => ({ getTaskManager: () => ({}) }));

import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { clearFreshNativeRefusals } from '../../../../../src/host/permissions/envAssist/nativeToolPermission';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_RECLAIM_WAIT_MS } from '../../../../../src/shared/constants/envResume';

const card: EnvAssistNotice = {
  id: 'run-1|perm_calendars|calendar', sessionId: 's', runId: 'run-1', class: 'perm_calendars',
  target: { id: 'calendar', labelKey: 'env.target.calendar' }, phase: 'needs_user', sentenceKey: 'env.sentence.calendar',
  action: { kind: 'request_grant', labelKey: 'env.allow.calendar', payload: { pane: 'calendars' } },
  resume: { mode: 'auto' }, updatedAt: 1, parkedToolCallId: 'calendar-call',
};
let calendarStatus: 0 | 2;
const passive: PassiveBridge = {
  AXIsProcessTrusted: async () => false, CGPreflightScreenCaptureAccess: async () => false, IOHIDCheckAccess: async () => 1,
  AEDeterminePermissionToAutomateTarget: async () => -1743, EKAuthorizationStatusForEvents: async () => calendarStatus,
};
const grant: PromptingBridge = {
  requestAccessibility: async () => undefined, CGRequestScreenCaptureAccess: async () => undefined, IOHIDRequestAccess: async () => undefined,
  AEDeterminePermissionToAutomateTarget: async () => undefined, requestFullAccessToEvents: async () => { calendarStatus = 2; },
};
let handler: HandlerFn;
const refuseOnCard = async () => {
  expect(await handler({} as never, { action: 'act', payload: { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'calendars' } } }))
    .toMatchObject({ data: { outcome: { status: 'denied' }, notice: { sentenceKey: 'env.sentence.calendarDenied' } } });
};

beforeEach(() => {
  vi.useFakeTimers();
  calendarStatus = 0;
  state.waitingOn = undefined;
  state.resumed.mockClear();
  state.messages = [{ id: `env-assist:${card.id}`, role: 'assistant', content: '', timestamp: 1, metadata: { envAssist: structuredClone(card) } }];
  vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
  registerEnvAssistHandlers({
    available: () => true, open: async () => true, passiveBridge: passive, grantBridge: grant, sleep: async () => undefined,
    findNotice: async (id) => state.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
  });
});
afterEach(() => { clearFreshNativeRefusals('run-1'); vi.useRealTimers(); });

describe('a refusal on a parked card finishes the step it belongs to', () => {
  it('continues the run that waits on this call', async () => {
    state.waitingOn = 'calendar-call';
    await refuseOnCard();
    await vi.waitFor(() => expect(state.resumed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: 's', expectedRunId: 'run-1' })));
  });

  it('continues once the run can be claimed when the user answers first (right after a restart)', async () => {
    await refuseOnCard();
    await vi.advanceTimersByTimeAsync(3 * ENV_RESUME_POLL_INTERVAL_MS);
    expect(state.resumed).not.toHaveBeenCalled();
    state.waitingOn = 'calendar-call';
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(state.resumed).toHaveBeenCalledTimes(1));
  });

  it('leaves a run alone that now waits on another step', async () => {
    state.waitingOn = 'mail-call';
    await refuseOnCard();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_RECLAIM_WAIT_MS);
    expect(state.resumed).not.toHaveBeenCalled();
  });
});
