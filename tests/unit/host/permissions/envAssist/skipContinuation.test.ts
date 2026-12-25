// Hermetic-protocol: production click handler, wait loop, continue route and queue delivery; fake native bridge, run registry and resumed run.
import { Router } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../../../src/shared/contract/envAssist';
import type { PassiveBridge, PromptingBridge } from '../../../../../src/host/permissions/envAssist/probes/types';

vi.unmock('better-sqlite3');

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
      envBlocked: { ...(state.waitingOn === 'mail-call' ? { class: 'perm_automation', target: 'mail' } : { class: 'perm_calendars', target: 'calendar' }), toolCallId: state.waitingOn } }),
  }),
}));
vi.mock('../../../../../src/host/app/durableRunContinuation', () => ({ continueParkedDurableRun: state.resumed }));
vi.mock('../../../../../src/host/task/TaskManager', () => ({ getTaskManager: () => ({}) }));

import Database from 'better-sqlite3';
import { registerEnvAssistHandlers } from '../../../../../src/host/ipc/envAssist.ipc';
import { clearFreshNativeRefusals } from '../../../../../src/host/permissions/envAssist/nativeToolPermission';
import { ipcHost, type HandlerFn } from '../../../../../src/host/platform';
import { registerEnvResumeContinuer } from '../../../../../src/host/runtime/envResumeWaiter';
import { registerQuotaWaitContinuer } from '../../../../../src/host/runtime/quotaWaitTimer';
import { QueuedInputRepository } from '../../../../../src/host/services/core/repositories/QueuedInputRepository';
import { registerAgentContinueRoute } from '../../../../../src/web/routes/registerAgentContinueRoute';
import { createWebQueuedInputDrain } from '../../../../../src/web/routes/webQueuedInputDrain';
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
const released = vi.fn<(sessionId: string) => void>();
const refuseOnCard = async () => {
  expect(await handler({} as never, { action: 'act', payload: { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'calendars' } } }))
    .toMatchObject({ data: { outcome: { status: 'denied' }, notice: { sentenceKey: 'env.sentence.calendarDenied' } } });
};

beforeEach(() => {
  vi.useFakeTimers();
  calendarStatus = 0;
  state.waitingOn = undefined;
  state.resumed.mockReset().mockResolvedValue({ runId: 'run-1' });
  released.mockReset();
  registerAgentContinueRoute(Router(), {} as never, () => ({}) as never, undefined, undefined, (sessionId) => released(sessionId));
  state.messages = [{ id: `env-assist:${card.id}`, role: 'assistant', content: '', timestamp: 1, metadata: { envAssist: structuredClone(card) } }];
  vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
  registerEnvAssistHandlers({
    available: () => true, open: async () => true, passiveBridge: passive, grantBridge: grant, sleep: async () => undefined,
    findNotice: async (id) => state.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
  });
});
afterEach(() => { clearFreshNativeRefusals('run-1'); registerEnvResumeContinuer(null); registerQuotaWaitContinuer(null); vi.useRealTimers(); });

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

  it('delivers a message the user queued while the run went on, once it ends', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE queued_inputs (
      id TEXT PRIMARY KEY, session_id TEXT NOT NULL, envelope_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
      retry_count INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL DEFAULT 0, paused_reason TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    const repository = new QueuedInputRepository(db);
    const sent: string[] = [];
    let running = false;
    const drain = createWebQueuedInputDrain({
      getRepository: () => repository, hasActiveRun: () => running, runEnvelope: async ({ content }) => { sent.push(content); },
      emitAgentEvent: () => undefined, notifyQueuedInputActivated: () => undefined, notifyQueuedInputSettled: () => undefined,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });
    released.mockImplementation(drain.handleReleasedSession);
    const run = Promise.withResolvers<void>();
    state.resumed.mockImplementation(async () => { running = true; await run.promise; running = false; return { runId: 'run-1' }; });
    try {
      state.waitingOn = 'calendar-call';
      await refuseOnCard();
      await vi.waitFor(() => expect(running).toBe(true));
      repository.enqueue({ id: 'q1', sessionId: 's', envelope: { content: 'One more thing', sessionId: 's' }, now: 1 });
      drain.handleEnqueued('s');
      await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
      expect(sent).toEqual([]);
      run.resolve();
      await vi.waitFor(() => expect(sent).toEqual(['One more thing']));
      expect(repository.getById('q1')?.status).toBe('consumed');
    } finally { db.close(); }
  });
});
