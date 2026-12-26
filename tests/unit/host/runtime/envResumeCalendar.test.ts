// Evidence class: hermetic-protocol (SQLite durable kernel + production engine/resolver/finalizer/IPC; fake TCC bridges).
// N-FIX-ENV-ASSIST-CARD-STAYS-AFTER-GRANT ⑤: a refused calendar read parks the run, the card is shown,
// and the grant (button click) resumes the same run/tool call without the user re-asking.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import type { Message } from '../../../../src/shared/contract';
import type { PassiveBridge, PromptingBridge } from '../../../../src/host/permissions/envAssist/probes/types';

const store = vi.hoisted(() => ({ messages: [] as Message[], bridge: null as PassiveBridge | null, db: {} as Record<string, unknown> }));
vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => store.db }));
// Run history comes from the fixture's SQLite; the card message is kept beside it in memory.
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getMessages: async (sessionId: string) => [
      ...((store.db.getMessages as ((id: string) => Message[]) | undefined)?.(sessionId) ?? []),
      ...store.messages.map((m) => structuredClone(m)),
    ],
    addMessageToSession: async (_s: string, m: Message) => {
      const i = store.messages.findIndex((x) => x.id === m.id);
      if (i >= 0) store.messages[i] = m; else store.messages.push(m);
    },
  }),
}));
vi.mock('../../../../src/host/services/agentEngine/agentEngineEventSink', () => ({ emitExternalAgentEvent: () => undefined }));
vi.mock('../../../../src/host/permissions/envAssist/settingsPane', () => ({ canOpenEnvSettings: () => true, openEnvSettings: vi.fn(async () => true) }));
vi.mock('../../../../src/host/permissions/envAssist/shellBridge/client', () => ({
  canRequestEnvGrant: async () => true,
  resolveShellBridgeClientFromEnv: () => (store.bridge ? {} : null),
}));
vi.mock('../../../../src/host/permissions/envAssist/probes/shellPassiveBridge', () => ({ createShellPassiveBridge: () => store.bridge }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../src/host/services/infra/logger')>(),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), error: vi.fn(), warn }),
}));

import { harness, databasePorts, type EnvResumeHarnessOptions } from './envResumeHarness';
import { armEnvResumeOnSessionReturn, clearEnvResumeWaiter, registerEnvResumeContinuer } from '../../../../src/host/runtime/envResumeWaiter';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { continueParkedDurableRun } from '../../../../src/host/app/durableRunContinuation';
import { buildCalendarFallbackParkError } from '../../../../src/host/runtime/calendarAutoRecovery';
import { clearEnvBlockedNote, peekEnvBlockedNote } from '../../../../src/host/agent/runtime/envBlockedNotes';
import { mapDurableRunView, projectDurableRunToSessionPayload } from '../../../../src/host/app/durableRunReadService';
import { ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS, ENV_RESUME_POLL_INTERVAL_MS, ENV_RESUME_TIMEOUT_MS } from '../../../../src/shared/constants/envResume';
import { envResumeProbeFactory, registerEnvAssistHandlers } from '../../../../src/host/ipc/envAssist.ipc';
import { ipcHost, type HandlerFn } from '../../../../src/host/platform';
import { getDefaultWorkDirectory } from '../../../../src/host/config/configPaths';

/** Calendar is EventKit (perm_calendars): 0 undecided → the one dialog → 3 full access; 2 refused. Never Apple events. */
const tcc = { status: 0 as 0 | 2 | 3 };
const noAppleEvents = async (): Promise<never> => { throw new Error('calendar must not touch Apple events'); };
const passive: PassiveBridge = {
  AXIsProcessTrusted: async () => false, CGPreflightScreenCaptureAccess: async () => false, IOHIDCheckAccess: async () => 1,
  AEDeterminePermissionToAutomateTarget: noAppleEvents,
  EKAuthorizationStatusForEvents: async () => tcc.status,
};
const grant: PromptingBridge = {
  requestAccessibility: async () => undefined, CGRequestScreenCaptureAccess: async () => undefined, IOHIDRequestAccess: async () => undefined,
  AEDeterminePermissionToAutomateTarget: noAppleEvents,
  requestFullAccessToEvents: async () => { tcc.status = 3; },
};

let fixture: Awaited<ReturnType<typeof harness>> | undefined;
let workspace = '';
afterEach(() => {
  fixture?.close(); fixture = undefined; registerEnvResumeContinuer(null); vi.useRealTimers(); vi.restoreAllMocks();
  warn.mockClear(); store.messages.length = 0; store.bridge = null; tcc.status = 0;
  if (workspace) rmSync(workspace, { recursive: true, force: true });
});

/**
 * Wait for the continuation to either reach the live loop or stop. Only the waiter's own stop counts:
 * other warns (e.g. the connector reconnect warn on not_authorized, #3342) fire at park time and would end the wait early.
 */
async function settled(f: NonNullable<typeof fixture>) {
  const stopped = () => warn.mock.calls.some(([message, data]) => message === 'Environment auto-continue stopped'
    && (data as { reason?: string } | undefined)?.reason !== 'timeout');
  await vi.waitFor(() => expect(f.counts().resumes > 0 || stopped()).toBe(true), { timeout: 5000 });
  await f.resumeIdle();
}

async function parkedCalendar(plannedFolder?: string, options?: EnvResumeHarnessOptions) {
  vi.useFakeTimers();
  workspace = plannedFolder ?? realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-cal-')));
  fixture = await harness(workspace, ':memory:', false, true, false, undefined, undefined, options);
  store.db = databasePorts.current;
  return fixture;
}

/** Simulate restart lease reclaim on a fresh kernel instance so attempt increments (> 1). */
async function simulateRestartReclaim(f: NonNullable<typeof fixture>, now = Date.now() + 180_000) {
  clearEnvResumeWaiter('env-run');
  const nextKernel = new DurableRunKernel({
    stores: f.repository,
    ownerId: 'env-host-restarted',
    processInstanceId: `env-process-restarted-${process.pid}`,
    leaseDurationMs: 120_000,
  });
  f.registry.clear();
  f.registry.configureDurableKernel(nextKernel);
  const plans = await f.registry.recoverDurable(now);
  expect(plans).toHaveLength(1);
  expect(plans[0].resumeBlocked).toBe(true);
  expect((await f.repository.get('env-run'))?.attempt).toBe(2);
}

describe('⑤ calendar refusal parks the run and the grant resumes it', () => {
  it('a refused calendar read parks (no failed result to the model) and shows the allow card', async () => {
    const f = await parkedCalendar();
    f.wire(async () => 'red');
    const { emitted } = await f.park();
    expect(await f.repository.get('env-run')).toMatchObject({
      status: 'waiting', interruptCause: 'env_blocked', envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId: 'env-call' },
    });
    expect(f.db.prepare("SELECT * FROM tool_execution_events WHERE phase='complete'").all()).toHaveLength(0);
    const card = emitted.find((e) => e.type === 'env_assist_notice')?.data as { id: string; phase: string; action: { kind: string } };
    expect(card).toMatchObject({ class: 'perm_calendars', phase: 'needs_user', parkedToolCallId: 'env-call', target: { id: 'calendar' }, action: { kind: 'request_grant', payload: { pane: 'calendars' } } });
    expect(store.messages.find((m) => m.id === `env-assist:${card.id}`)?.metadata?.envAssist).toMatchObject({ phase: 'needs_user', parkedToolCallId: 'env-call' });
  });

  it('real shape: the session folder (任务_…) was never created because the run only read — resume recreates it instead of native_workspace_unavailable', async () => {
    const planned = path.join(getDefaultWorkDirectory(), `任务_1115_日历续做-${process.pid}-${Date.now()}`);
    expect(existsSync(planned)).toBe(false);
    const f = await parkedCalendar(planned);
    let granted = false;
    f.wire(async () => granted ? 'green' : 'red');
    await f.park();
    expect(existsSync(planned)).toBe(false); // what the Dev package had at resume time
    f.green(); granted = true;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    // mkdir/realpath are real filesystem I/O: let the event loop run instead of only fake-timer ticks.
    await settled(f);
    expect(warn).not.toHaveBeenCalledWith('Environment auto-continue stopped', expect.anything());
    expect(existsSync(planned)).toBe(true);
    expect(f.counts()).toMatchObject({ executions: 2, resumes: 1, seenCalls: ['env-call', 'env-call'] });
  });

  it('clicking allow after the waiter timed out still resumes the same run/call once, and closes the card', async () => {
    const f = await parkedCalendar();
    let granted = false;
    f.wire(async () => granted ? 'green' : 'red');
    const { emitted } = await f.park();
    const card = emitted.find((e) => e.type === 'env_assist_notice')!.data as { id: string };
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1); // nobody clicked within the polling window
    expect(f.counts().resumes).toBe(0);

    let handler: HandlerFn | undefined;
    vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
    registerEnvAssistHandlers({
      available: () => true, open: vi.fn(async () => true), passiveBridge: passive, grantBridge: grant,
      calendarGranted: async () => undefined, sleep: async () => undefined,
      findNotice: async (id) => store.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
    });
    const res = await handler!({} as never, { action: 'act', payload: { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'calendars' } } });
    expect(res).toMatchObject({ data: { status: 'checked', outcome: { status: 'granted' } } });
    f.green(); granted = true;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(f);
    expect(f.counts()).toEqual({ executions: 2, resumes: 1, seenCalls: ['env-call', 'env-call'], seenRuns: ['env-run', 'env-run'] });
    expect(f.messages().filter((m) => m.role === 'user')).toHaveLength(1);
    expect(store.messages.find((m) => m.id === `env-assist:${card.id}`)?.metadata?.envAssist).toMatchObject({ phase: 'resolved' });
  });

  it('④ continues once after a parked Calendar card is refused, recording not run without replay', async () => {
    const f = await parkedCalendar();
    f.wire(async () => 'red');
    const { emitted } = await f.park();
    const card = emitted.find((e) => e.type === 'env_assist_notice')!.data as { id: string };
    let handler: HandlerFn | undefined;
    let resumed: ReturnType<typeof f.continueRun> | undefined;
    const resume = vi.fn(async () => { await (resumed = f.continueRun({ expectedRunId: 'env-run' })); });
    const open = vi.fn(async () => true);
    vi.spyOn(ipcHost, 'handle').mockImplementation((_c, fn) => { handler = fn; });
    registerEnvAssistHandlers({
      available: () => true, open, passiveBridge: passive,
      grantBridge: { ...grant, requestFullAccessToEvents: async () => { tcc.status = 2; } },
      sleep: async () => undefined, continueAfterSkip: resume,
      findNotice: async (id) => store.messages.find((m) => m.id === `env-assist:${id}`)?.metadata?.envAssist,
    });
    const request = { action: 'act', payload: { noticeId: card.id, actionKind: 'request_grant', payload: { pane: 'calendars' } } };
    expect(await handler!({} as never, request)).toMatchObject({ data: { notice: { sentenceKey: 'env.sentence.calendarDenied', resume: { mode: 'manual' } } } });
    expect(await handler!({} as never, request)).toMatchObject({ data: { status: 'rejected' } });
    expect(resume).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    await resumed;
    await f.resumeIdle();
    expect(f.counts()).toMatchObject({ executions: 1, resumes: 1, seenCalls: ['env-call'] });
    expect(f.messages().flatMap((m) => m.toolResults ?? [])).toContainEqual(expect.objectContaining({
      toolCallId: 'env-call', success: false, error: expect.stringContaining('not run because the user declined'),
    }));
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'completed' });
  });

  it('the production resume probe reads the EventKit truth passively (also for runs parked as perm_automation before the switch)', async () => {
    store.bridge = passive;
    for (const klass of ['perm_calendars', 'perm_automation'] as const) {
      const block = { class: klass, target: 'calendar', toolCallId: 'c' };
      tcc.status = 2;
      expect(await envResumeProbeFactory(block)()).toBe('red');
      tcc.status = 0;
      expect(await envResumeProbeFactory(block)()).toBe('red');
      tcc.status = 3;
      expect(await envResumeProbeFactory(block)()).toBe('green');
    }
    store.bridge = null;
    expect(await envResumeProbeFactory({ class: 'perm_calendars', target: 'calendar', toolCallId: 'c' })()).toBe('unavailable');
    expect(await envResumeProbeFactory({ class: 'perm_automation', target: 'photos', toolCallId: 'c' })()).toBe('unavailable');
    expect(warn).toHaveBeenCalledWith('Env resume probe unavailable', expect.objectContaining({ reason: 'unsupported_target' }));
  });

  it('the production continue route is registered with the real resume probe (static wiring)', () => {
    const agentRoutes = readFileSync(path.join(__dirname, '../../../../src/web/routes/agent.ts'), 'utf8');
    expect(agentRoutes).toContain('registerAgentContinueRoute(router, runRegistry, undefined, undefined, envResumeProbeFactory, queuedInputDrain.handleReleasedSession);');
  });

  it('calendar fallback: post-restart bridge read_failed publishes retryable fallback, blocks re-arm loop, and Retry recovers same run', async () => {
    let postRestartCalls = 0;
    const f = await parkedCalendar(undefined, {
      calendarExecute: async () => {
        postRestartCalls += 1;
        if (postRestartCalls === 1) return { ok: false, error: 'Calendar read failed', code: 'read_failed' };
        return { ok: true, output: '- [Project] Project handover' };
      },
    });
    store.bridge = passive;
    tcc.status = 2;
    f.wireFactory(envResumeProbeFactory);
    await f.park();
    await simulateRestartReclaim(f);
    f.green();
    tcc.status = 3;

    armEnvResumeOnSessionReturn('env-session', f.registry, 'GET /sessions/:id');
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(f);

    const parked = await f.repository.get('env-run');
    expect(parked).toMatchObject({
      status: 'waiting',
      interruptCause: 'env_blocked',
      envBlocked: {
        class: 'perm_calendars',
        target: 'calendar',
        toolCallId: 'env-call',
        autoRecoveryFallback: { reason: 'failed' },
      },
    });
    const projected = projectDurableRunToSessionPayload({ ...mapDurableRunView('session_replay', parked!), continuable: true });
    expect(projected.status).toBe('interrupted');
    expect(projected.durableResume).toMatchObject({
      runId: 'env-run',
      mode: 'continue',
      canContinue: true,
      interruptCause: 'env_blocked',
      envBlocked: { autoRecoveryFallback: { reason: 'failed' } },
    });
    // Lease guard: before reclaim (continuable: false) Retry is not actionable.
    const unreclaimed = projectDurableRunToSessionPayload({ ...mapDurableRunView('session_replay', parked!), continuable: false });
    expect(unreclaimed.durableResume?.canContinue).toBe(false);
    // Re-opening session while in fallback does not re-arm automatic polling.
    armEnvResumeOnSessionReturn('env-session', f.registry, 'domain:session:load');
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS * 2);
    expect(postRestartCalls).toBe(1);
    expect(f.messages().some((m) => m.role === 'tool')).toBe(false);

    // Stale run guard rejects mismatched expectedRunId.
    await expect(continueParkedDurableRun({
      sessionId: 'env-session',
      expectedRunId: 'other-run',
      runRegistry: f.registry,
      taskManager: f.tasks,
      getMessages: async () => f.messages(),
    })).rejects.toThrow('Environment continuation run changed');

    // Retry via production continuation entry replays the same run & call once and clears fallback.
    await continueParkedDurableRun({
      sessionId: 'env-session',
      expectedRunId: 'env-run',
      runRegistry: f.registry,
      taskManager: f.tasks,
      getMessages: async () => f.messages(),
    });
    await f.resumeIdle();
    const done = await f.repository.get('env-run');
    expect(done?.status).toBe('completed');
    expect(projectDurableRunToSessionPayload(mapDurableRunView('session_replay', done!)).durableResume).toBeUndefined();
    expect(postRestartCalls).toBe(2);
    expect(f.counts()).toMatchObject({ executions: 3, resumes: 1, seenCalls: ['env-call', 'env-call', 'env-call'], seenRuns: ['env-run', 'env-run', 'env-run'] });
    expect(f.messages().filter((m) => m.role === 'user')).toHaveLength(1);
    expect(f.messages().find((m) => m.role === 'tool')?.toolResults?.[0]).toMatchObject({
      toolCallId: 'env-call',
      success: true,
      output: '- [Project] Project handover',
    });
  });

  it('calendar fallback: thrown recovery port publishes failed fallback; timeout fences delayed completion and blocks duplicate retry', async () => {
    let releaseDelayed: ((value: { ok: true; output: string }) => void) | undefined;
    let releaseRetry: ((value: { ok: true; output: string }) => void) | undefined;
    let postRestartCalls = 0;
    const f = await parkedCalendar(undefined, {
      calendarExecute: async () => {
        postRestartCalls += 1;
        if (postRestartCalls === 1) {
          return await new Promise<{ ok: true; output: string }>((resolve) => { releaseDelayed = resolve; });
        }
        return await new Promise<{ ok: true; output: string }>((resolve) => { releaseRetry = resolve; });
      },
    });
    store.bridge = passive;
    tcc.status = 2;
    f.wireFactory(envResumeProbeFactory);
    await f.park();
    await simulateRestartReclaim(f);
    f.green();
    tcc.status = 3;

    // 1. Thrown continuation through the production recovery port records failed fallback.
    await expect(continueParkedDurableRun({
      sessionId: 'env-session',
      expectedRunId: 'env-run',
      runRegistry: f.registry,
      taskManager: f.tasks,
      getMessages: async () => f.messages(),
      autoRecovery: { calendarFallback: true },
      envRecoveryPorts: {
        ...f.ports,
        tool: { ...f.ports.tool, dispatchPrepared: async () => { throw new Error('port dispatch exploded'); } },
      },
    })).rejects.toThrow('port dispatch exploded');
    expect((await f.repository.get('env-run'))?.envBlocked).toMatchObject({ autoRecoveryFallback: { reason: 'failed' } });

    // 1b. CalendarAutoRecoveryFallbackParkError (subclass of EnvBlockedError thrown by real calendar.ts)
    // must preserve failed fallback rather than being stripped as not_authorized, and must clear envBlockedNotes.
    await f.registry.parkDurable('env-run', {
      reason: 'env_blocked',
      envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId: 'env-call' },
      armEnvWaiter: false,
    });
    await expect(continueParkedDurableRun({
      sessionId: 'env-session',
      expectedRunId: 'env-run',
      runRegistry: f.registry,
      taskManager: f.tasks,
      getMessages: async () => f.messages(),
      autoRecovery: { calendarFallback: true },
      envRecoveryPorts: {
        ...f.ports,
        tool: {
          ...f.ports.tool,
          dispatchPrepared: async () => {
            throw buildCalendarFallbackParkError({ runId: 'env-run', toolCallId: 'env-call', reason: 'failed' });
          },
        },
      },
    })).rejects.toThrow();
    expect((await f.repository.get('env-run'))?.envBlocked).toMatchObject({ autoRecoveryFallback: { reason: 'failed' } });
    expect(peekEnvBlockedNote('env-run')).toBeUndefined();
    clearEnvBlockedNote('env-run');

    // 2. Re-park cleanly (without fallback) to test timeout through session return.
    await f.registry.parkDurable('env-run', {
      reason: 'env_blocked',
      envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId: 'env-call' },
      armEnvWaiter: false,
    });
    armEnvResumeOnSessionReturn('env-session', f.registry, 'domain:session:load');
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(releaseDelayed).toBeDefined(), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(ENV_RESUME_CALENDAR_AUTO_TIMEOUT_MS);
    await vi.waitFor(async () => {
      const env = await f.repository.get('env-run');
      expect(env?.status).toBe('waiting');
      expect(env?.envBlocked).toMatchObject({ autoRecoveryFallback: { reason: 'timeout' } });
    }, { timeout: 5000 });
    expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({
      runId: 'env-run',
      reason: 'continuer_timeout',
      calendarFallback: true,
    }));

    // Delayed completion after timeout cannot settle the run or persist a tool message.
    releaseDelayed!({ ok: true, output: 'stale delayed appointment' });
    await vi.advanceTimersByTimeAsync(50);
    expect((await f.repository.get('env-run'))?.status).toBe('waiting');
    expect(f.counts().resumes).toBe(0);
    expect(f.messages().some((m) => m.role === 'tool')).toBe(false);

    // Concurrent duplicate Retry clicks: second returns alreadyContinuing without launching a second replay.
    const firstRetry = continueParkedDurableRun({
      sessionId: 'env-session',
      expectedRunId: 'env-run',
      runRegistry: f.registry,
      taskManager: f.tasks,
      getMessages: async () => f.messages(),
    });
    await vi.waitFor(() => expect(releaseRetry).toBeDefined(), { timeout: 5000 });
    const duplicateRetry = await continueParkedDurableRun({
      sessionId: 'env-session',
      expectedRunId: 'env-run',
      runRegistry: f.registry,
      taskManager: f.tasks,
      getMessages: async () => f.messages(),
    });
    expect(duplicateRetry).toEqual({ runId: 'env-run', alreadyContinuing: true });
    expect(postRestartCalls).toBe(2);

    releaseRetry!({ ok: true, output: '- [Project] Project handover' });
    await firstRetry;
    await f.resumeIdle();
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
    expect(f.counts().resumes).toBe(1);
    expect(f.messages().filter((m) => m.role === 'user')).toHaveLength(1);
  });

  it('calendar fallback guards: red probe timeout, live-run failure, and revoked not_authorized never publish granted-state fallback', async () => {
    // 1. Live-run park (attempt = 1, no restart): green probe + read_failed must NOT re-park into env_blocked
    // or publish restart fallback; it finishes the resumed turn with the normal tool error result.
    const liveFixture = await parkedCalendar(undefined, {
      calendarExecute: async () => ({ ok: false, error: 'Calendar read failed', code: 'read_failed' }),
    });
    store.bridge = passive;
    tcc.status = 2;
    liveFixture.wireFactory(envResumeProbeFactory);
    await liveFixture.park();
    warn.mockClear();
    liveFixture.green();
    tcc.status = 3;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(liveFixture);
    const liveDone = await liveFixture.repository.get('env-run');
    expect(liveDone?.status).toBe('completed');
    expect(liveDone?.envBlocked).toBeUndefined();
    expect(liveFixture.counts().resumes).toBe(1);
    liveFixture.close();
    fixture = undefined;
    store.messages.length = 0;
    if (workspace) { rmSync(workspace, { recursive: true, force: true }); workspace = ''; }

    // 2. Restart reclaim (attempt = 2) with RED probe timing out or revoked not_authorized: no granted-state fallback.
    const f = await parkedCalendar(undefined, {
      calendarExecute: async () => ({ ok: false, error: 'Calendar not authorized', code: 'not_authorized' }),
    });
    store.bridge = passive;
    tcc.status = 2;
    f.wireFactory(envResumeProbeFactory);
    await f.park();
    warn.mockClear();
    await simulateRestartReclaim(f);
    tcc.status = 2;
    armEnvResumeOnSessionReturn('env-session', f.registry, 'GET /sessions/:id');
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1);
    expect((await f.repository.get('env-run'))?.envBlocked).not.toHaveProperty('autoRecoveryFallback');

    // Restart reclaim with probe green then bridge returning 403 not_authorized: no granted-state fallback.
    warn.mockClear();
    tcc.status = 3;
    armEnvResumeOnSessionReturn('env-session', f.registry, 'GET /sessions/:id');
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await settled(f);
    const reparked = await f.repository.get('env-run');
    expect(reparked?.status).toBe('waiting');
    expect(reparked?.envBlocked).not.toHaveProperty('autoRecoveryFallback');
  });
});
