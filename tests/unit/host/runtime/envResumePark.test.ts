import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import * as continuation from '../../../../src/host/app/durableRunContinuation';
import { harness, databasePorts } from './envResumeHarness';
import { registerEnvResumeContinuer, armEnvResumeOnPark, clearEnvResumeWaiter } from '../../../../src/host/runtime/envResumeWaiter';
import { OFFLINE_RESUME_TIMEOUT_MS, ENV_RESUME_SLOW_INTERVAL_MS, ENV_RESUME_TIMEOUT_MS, ENV_RESUME_POLL_INTERVAL_MS } from '../../../../src/shared/constants/envResume';
import { mapDurableRunView, projectDurableRunToSessionPayload } from '../../../../src/host/app/durableRunReadService';
import { assertRunEnvelope, withRunInterruptMetadata } from '../../../../src/shared/contract/durableRun';

vi.mock('../../../../src/host/services/core/databaseService', () => ({ getDatabase: () => databasePorts.current }));
const warn = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/services/infra/logger', async (importOriginal) => ({ ...await importOriginal<typeof import('../../../../src/host/services/infra/logger')>(), createLogger: () => ({ debug: vi.fn(), info: vi.fn(), error: vi.fn(), warn: (...args: unknown[]) => { warn(...args); process.stdout.write(`WARN ${JSON.stringify(args)}\n`); } }) }));

let fixture: Awaited<ReturnType<typeof harness>> | undefined;
let workspace: string;
afterEach(() => { fixture?.close(); fixture = undefined; registerEnvResumeContinuer(null); vi.useRealTimers(); vi.restoreAllMocks(); warn.mockClear(); if (workspace) rmSync(workspace, { recursive: true, force: true }); });
async function setup(write = false) {
  vi.useFakeTimers();
  workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'env-resume-')));
  fixture = await harness(workspace, ':memory:', write);
  return fixture;
}

it('polls Calendar at 120s then 125s and resumes on the first slow tick after a 300_000 ms grant', async () => {
  vi.useFakeTimers();
  const start = Date.now();
  const probes: number[] = [];
  const resume = vi.fn(async () => {});
  const scope = { runId: 'calendar-run', sessionId: 'calendar-session' };
  let granted = false;
  registerEnvResumeContinuer(resume, () => async () => {
    probes.push(Date.now() - start);
    return granted ? 'green' : 'red';
  });
  try {
    armEnvResumeOnPark({
      ...scope,
      envBlocked: { class: 'perm_calendars', target: 'calendar', toolCallId: 'calendar-read' },
    });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(probes.slice(118, 121)).toEqual([119_000, 120_000, 125_000]);
    expect(probes.at(-1)).toBe(300_000);
    granted = true;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(resume).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(resume).toHaveBeenCalledWith(expect.objectContaining(scope));
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS);
    expect(probes.at(-1)).toBe(305_000);
    expect(resume).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    clearEnvResumeWaiter(scope.runId);
  }
});

describe('environment parks through production engine, finalizer, registry and continuation', () => {
  it('route hookup continues once after red -> green with same run/call and no repeated user message', async () => {
    const f = await setup();
    const continueSpy = vi.spyOn(continuation, 'continueParkedDurableRun');
    let green = false;
    f.wire(async () => green ? 'green' : 'red');
    const { emitted } = await f.park();
    expect(emitted.some((event) => ['error', 'tool_call_end', 'env_assist_notice'].includes(event.type ?? ''))).toBe(false);
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked', envBlocked: { class: 'perm_automation', target: 'mail', toolCallId: 'env-call' }, pendingOperations: [{ status: 'dispatched' }] });
    expect(f.db.prepare("SELECT * FROM tool_execution_events WHERE phase='complete'").all()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS * 2);
    expect(f.counts()).toMatchObject({ executions: 1, resumes: 0 });
    f.green(); green = true;
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(f.counts().resumes).toBe(1));
    expect(f.counts()).toEqual({ executions: 2, resumes: 1, seenCalls: ['env-call', 'env-call'], seenRuns: ['env-run', 'env-run'] });
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'completed' });
    expect(f.messages().filter((message) => message.role === 'user')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS * 2);
    expect(f.counts().resumes).toBe(1);
    expect(continueSpy).toHaveBeenCalledTimes(1);
    expect(continueSpy).toHaveBeenCalledWith(expect.objectContaining({ expectedRunId: 'env-run', sessionId: 'env-session' }));
    expect(warn).not.toHaveBeenCalled();
    process.stdout.write(`CONTINUE_CALLS ${JSON.stringify({ count: continueSpy.mock.calls.length, runId: continueSpy.mock.calls[0][0].expectedRunId })}\n`);
    f.dump();
  });

  it('resumes once for a grant at 300_000 ms without a second action', async () => {
    const f = await setup();
    let granted = false;
    let probes = 0;
    f.wire(async () => {
      probes++;
      return granted ? 'green' : 'red';
    });
    await f.park();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(f.counts().resumes).toBe(0);
    granted = true;
    f.green();
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(f.counts().resumes).toBe(1));
    await f.resumeIdle();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(f.counts().resumes).toBe(1);
    expect(probes).toBe(157);
  });

  it('slows after two minutes and times out at ten with manual Continue intact', async () => {
    const f = await setup();
    let probes = 0;
    f.wire(async () => { probes++; return 'red'; });
    await f.park();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(probes).toBe(120);
    for (let minute = 2; minute < 10; minute++) {
      const before = probes;
      await vi.advanceTimersByTimeAsync(minute === 9 ? 59_999 : 60_000);
      expect(probes - before).toBeLessThanOrEqual(13);
      expect(probes - before).toBeGreaterThanOrEqual(11);
    }
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: 'timeout' }));
    f.green();
    await f.continueRun();
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });

  it('keeps offline probes five seconds apart until the original ten-minute deadline', async () => {
    const f = await setup();
    const probe = vi.fn(async () => 'red' as const);
    f.wire(probe);
    expect(OFFLINE_RESUME_TIMEOUT_MS).toBe(600_000);
    armEnvResumeOnPark({
      runId: 'env-run', sessionId: 'env-session',
      envBlocked: {
        class: 'offline', target: 'network', provider: 'test', endpoint: 'https://example.invalid',
        deadlineAt: Date.now() + OFFLINE_RESUME_TIMEOUT_MS,
      },
    });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(595_000);
    expect(probe).toHaveBeenCalledTimes(119);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: 'timeout' }));
  });

  it('never re-executes a sideEffect tool; the model receives an interrupted result', async () => {
    const f = await setup(true);
    f.wire(async () => 'red'); await f.park();
    f.green(); await f.continueRun();
    expect(f.counts()).toMatchObject({ executions: 1, resumes: 1 });
    expect(f.messages().find((message) => message.role === 'tool')?.toolResults?.[0]).toMatchObject({ toolCallId: 'env-call', success: false, error: expect.stringContaining('interrupted:') });
    expect((await f.repository.get('env-run'))?.pendingOperations?.[0]).toMatchObject({ status: 'succeeded', sideEffect: true, resultRef: expect.stringContaining('interrupted-tool-result:env-call') });
    f.dump(); process.stdout.write(`PENDING_OPERATIONS ${JSON.stringify((await f.repository.get('env-run'))?.pendingOperations)}\n`);
  });

  it.each(['red', 'unavailable', 'hung'] as const)('bounds %s probes and leaves manual Continue available', async (kind) => {
    const f = await setup();
    f.wire(() => kind === 'hung' ? new Promise(() => {}) : Promise.resolve(kind)); await f.park();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1);
    const envelope = (await f.repository.get('env-run'))!;
    expect(envelope.status).toBe('waiting');
    expect(projectDurableRunToSessionPayload(mapDurableRunView('session_replay', envelope)).durableResume).toMatchObject({ canContinue: true, mode: 'continue', interruptCause: 'env_blocked' });
    expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: kind === 'unavailable' ? 'probe_unavailable' : 'timeout' }));
    expect(f.counts().resumes).toBe(0);
    f.green(); await f.continueRun();
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });

  // The system dialog a card click raised keeps the shell busy, so nothing reads through until the user answers it.
  // A wait asked for by that click outlasts the unreadable probes; one from parking still ends on the first.
  it('a wait that tolerates unreadable probes resumes on the answer and stays quiet until then', async () => {
    const f = await setup();
    let answered = false;
    f.wire(async () => answered ? 'green' : 'unavailable'); await f.park();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS * 2);
    expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: 'probe_unavailable' }));
    const stopped = warn.mock.calls.length;
    armEnvResumeOnPark({ runId: 'env-run', sessionId: 'env-session', envBlocked: (await f.repository.get('env-run'))!.envBlocked!, tolerateUnavailableProbe: true });
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS / 2);
    expect(warn.mock.calls).toHaveLength(stopped);
    expect(f.counts().resumes).toBe(0);
    answered = true; f.green();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_SLOW_INTERVAL_MS);
    await vi.waitFor(() => expect(f.counts()).toMatchObject({ executions: 2, resumes: 1 }));
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'completed' });
    expect(warn.mock.calls).toHaveLength(stopped);
  });

  it('a wait that tolerates unreadable probes still ends with its deadline when the dialog is never answered', async () => {
    const f = await setup();
    f.wire(async () => 'unavailable'); await f.park();
    armEnvResumeOnPark({ runId: 'env-run', sessionId: 'env-session', envBlocked: (await f.repository.get('env-run'))!.envBlocked!, tolerateUnavailableProbe: true });
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS + 1);
    expect(warn).toHaveBeenLastCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: 'timeout' }));
    expect(f.counts().resumes).toBe(0);
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked' });
  });

  it('continuer failure warns and does not restart polling or lose the park metadata', async () => {
    const f = await setup(); await f.park();
    registerEnvResumeContinuer(async () => { throw new Error('injected continuer failure'); }, () => async () => 'green');
    armEnvResumeOnPark({ runId: 'env-run', sessionId: 'env-session', envBlocked: (await f.repository.get('env-run'))!.envBlocked! });
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS * 3);
    expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: 'continuer_failed' }));
    expect((await f.repository.get('env-run'))?.interruptCause).toBe('env_blocked');
  });

  it('can manually continue after a failed live-loop handoff without replaying an already settled tool', async () => {
    const f = await setup();
    const resume = f.tasks.resumeExistingDurableRun.bind(f.tasks);
    f.tasks.resumeExistingDurableRun = async () => { throw new Error('injected live-loop handoff failure'); };
    f.wire(async () => 'green'); await f.park(); f.green();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('Environment auto-continue stopped', expect.objectContaining({ reason: 'continuer_failed' })));
    expect(await f.repository.get('env-run')).toMatchObject({ status: 'waiting', interruptCause: 'env_blocked', envBlocked: { toolCallId: 'env-call' } });
    await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS * 2);
    expect(f.counts().executions).toBe(2);
    f.tasks.resumeExistingDurableRun = resume;
    await f.continueRun();
    expect(f.counts()).toMatchObject({ executions: 2, resumes: 1 });
    expect((await f.repository.get('env-run'))?.status).toBe('completed');
  });

  it('clears polling on user cancellation, including a late green probe', async () => {
    const f = await setup();
    let green!: (value: 'green') => void;
    f.wire(() => new Promise((resolve) => { green = resolve; })); await f.park();
    await vi.advanceTimersByTimeAsync(ENV_RESUME_POLL_INTERVAL_MS);
    await f.registry.terminalRecoveredWaitingRun({ runId: 'env-run' });
    green('green'); await vi.advanceTimersByTimeAsync(ENV_RESUME_TIMEOUT_MS * 2);
    expect(f.counts()).toMatchObject({ executions: 1, resumes: 0 });
    expect((await f.repository.get('env-run'))?.status).toBe('cancelled');
  });

  it('rejects a superseded source before replaying the blocked operation', async () => {
    const f = await setup(); f.wire(async () => 'red'); await f.park(); f.green();
    f.db.prepare('INSERT INTO messages (id,session_id,role,content,timestamp) VALUES (?,?,?,?,?)').run('new-user', 'env-session', 'user', 'New instruction', Date.now());
    await expect(f.continueRun()).rejects.toThrow('not the latest user turn');
    expect(f.counts()).toMatchObject({ executions: 1, resumes: 0 });
    expect((await f.repository.get('env-run'))?.status).toBe('waiting');
  });

  it('validates blocker fields and removes metadata when the cause changes', async () => {
    const f = await setup(); await f.park();
    const envelope = (await f.repository.get('env-run'))!;
    expect(() => assertRunEnvelope(envelope)).not.toThrow();
    for (const envBlocked of [undefined, { ...envelope.envBlocked!, class: 'invalid' }, { ...envelope.envBlocked!, target: '' }, { ...envelope.envBlocked!, toolCallId: '' }]) {
      expect(() => assertRunEnvelope({ ...envelope, envBlocked } as typeof envelope)).toThrow();
    }
    expect(withRunInterruptMetadata(envelope, { clearInterruptCause: true }).envBlocked).toBeUndefined();
    expect(withRunInterruptMetadata(envelope, { interruptCause: 'user_stop' }).envBlocked).toBeUndefined();
  });
});
