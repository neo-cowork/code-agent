import { describe, expect, it, vi } from 'vitest';
import {
  DurableRunReadService,
  hasDurableWaitingApprovalRun,
  projectDurableRunToSessionPayload,
} from '../../../../src/host/app/durableRunReadService';
import { resolveDurableRunRollout } from '../../../../src/host/app/durableRunRollout';

const envelope = {
  schemaVersion: 1 as const, runId: 'durable', sessionId: 'session', engine: { kind: 'native' as const },
  status: 'completed' as const, attempt: 2, cursor: { nextEventSeq: 2, checkpointSeq: 1 },
  terminal: { status: 'completed' as const, eventSeq: 1, at: 2 }, createdAt: 1, updatedAt: 2,
};

describe('DurableRunReadService migrated consumers', () => {
  it('uses the Durable terminal for every migrated consumer', async () => {
    const reader = { getLatestBySession: vi.fn(async () => envelope) };
    const service = new DurableRunReadService(resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), reader);
    const legacy = vi.fn(() => ({ runId: 'legacy', status: 'running' as const }));
    const views = await Promise.all([
      service.readNativeStatus('session', legacy), service.readNativeControl('session', legacy),
      service.readAgentTeamOrAutoAgent('session', legacy), service.readDynamicWorkflow('session', legacy),
      service.readExternalEngine('session', legacy), service.readSessionReplay('session', legacy),
    ]);
    expect(views.every((view) => view.source === 'durable' && view.terminal && view.status === 'completed')).toBe(true);
    expect(legacy).not.toHaveBeenCalled();
  });

  it('keeps a later session failure on replay without changing the completed child or next primary', async () => {
    const reader = {
      getLatestBySession: vi.fn(async (): Promise<typeof envelope & { parentRunId?: string }> =>
        ({ ...envelope, parentRunId: 'parent' })),
      hasSessionErrorAfter: vi.fn(() => true),
    };
    const service = new DurableRunReadService(resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), reader);
    const replay = () => service.readSessionReplay('session', () => ({}));
    const child = await replay();
    expect(reader.hasSessionErrorAfter).toHaveBeenCalledWith('session', envelope.updatedAt);
    expect(child.status).toBe('completed');
    expect(projectDurableRunToSessionPayload(child).status).toBe('error');
    reader.getLatestBySession.mockResolvedValueOnce(envelope);
    expect(projectDurableRunToSessionPayload(await replay()).status).toBe('completed');
    reader.hasSessionErrorAfter.mockReturnValue(false);
    expect(projectDurableRunToSessionPayload(await replay()).status).toBe('completed');
  });

  it('lets a failed parent end a paused team, and leaves a live or unowned wait alone', async () => {
    const parent = { ...envelope, runId: 'parent', status: 'failed' as 'failed' | 'waiting' };
    const child = { ...envelope, parentRunId: 'parent', status: 'waiting' as const, terminal: undefined,
      engine: { kind: 'agent_team' as const, treeId: 'tree' } };
    const reader = { getLatestBySession: vi.fn(async (): Promise<typeof child | typeof envelope> => child), get: vi.fn(async () => parent) };
    const service = new DurableRunReadService(resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), reader);
    const payload = async () => projectDurableRunToSessionPayload(await service.readSessionReplay('session', () => ({})));
    expect(await payload()).toEqual({ status: 'error' });
    parent.status = 'waiting';
    expect(await payload()).toEqual({ status: 'running', durableWaitingInput: true });
  });

  it('falls back only for a missing row and propagates repository errors', async () => {
    const policy = resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' });
    const missing = new DurableRunReadService(policy, { getLatestBySession: vi.fn(async () => null) });
    await expect(missing.readNativeStatus('historical', () => ({ status: 'idle' }))).resolves.toMatchObject({ source: 'legacy' });
    const failing = new DurableRunReadService(policy, { getLatestBySession: vi.fn(async () => { throw new Error('db failed'); }) });
    await expect(failing.readNativeStatus('session', () => ({ status: 'running' }))).rejects.toThrow('db failed');
  });

  it('derives durable waiting approval only from raw durable waiting while keeping the session projection running', async () => {
    const waiting = { ...envelope, status: 'waiting' as const, terminal: undefined };
    const reader = { getLatestBySession: vi.fn(async () => waiting) };
    const service = new DurableRunReadService(resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), reader);

    const view = await service.readSessionReplay('session', () => ({ status: 'idle' }));
    expect(hasDurableWaitingApprovalRun(view)).toBe(true);
    expect(projectDurableRunToSessionPayload(view)).toEqual({
      status: 'running',
      durableWaitingInput: true,
    });
  });

  it('does not derive durable waiting approval for running or terminal durable rows', async () => {
    const running = {
      ...envelope,
      status: 'running' as const,
      terminal: undefined,
    };
    const terminal = {
      ...envelope,
      status: 'completed' as const,
      terminal: { status: 'completed' as const, eventSeq: 1, at: 2 },
    };

    expect(projectDurableRunToSessionPayload({
      source: 'durable',
      consumer: 'session_replay',
      runId: running.runId,
      sessionId: running.sessionId,
      status: running.status,
      engine: running.engine,
      terminal: false,
    })).toEqual({ status: 'running' });
    expect(projectDurableRunToSessionPayload({
      source: 'durable',
      consumer: 'session_replay',
      runId: terminal.runId,
      sessionId: terminal.sessionId,
      status: terminal.status,
      engine: terminal.engine,
      terminal: true,
    })).toEqual({ status: 'completed' });
  });

  it('projects parked user stops and exhausted crash resumes to the Continue button', () => {
    const base = {
      source: 'durable' as const,
      consumer: 'session_replay' as const,
      runId: 'parked',
      sessionId: 'session',
      status: 'waiting' as const,
      engine: { kind: 'native' as const },
      terminal: false,
    };
    expect(projectDurableRunToSessionPayload({ ...base, interruptCause: 'user_stop', autoResumeCount: 0 })).toMatchObject({
      status: 'interrupted',
      durableResume: {
        runId: 'parked', mode: 'continue', interruptCause: 'user_stop', canContinue: true,
      },
    });
    // ADR-075 修订二：预算耗尽的停靠显式记 budget_exhausted 才出「继续」；crash_or_quit 的 waiting
    // 计数再高也是等审批（「预算耗尽后又等审批」），不出「继续」。
    expect(projectDurableRunToSessionPayload({ ...base, interruptCause: 'budget_exhausted', autoResumeCount: 2 })).toMatchObject({
      status: 'interrupted',
      durableResume: {
        runId: 'parked', mode: 'continue', interruptCause: 'budget_exhausted', canContinue: true,
      },
    });
    expect(projectDurableRunToSessionPayload({ ...base, interruptCause: 'crash_or_quit', autoResumeCount: 2 })).toEqual({
      status: 'running',
      durableWaitingInput: true,
    });
    expect(projectDurableRunToSessionPayload({
      ...base,
      interruptCause: 'quota_wait',
      quotaWaitDueAt: 1_000,
    }).durableResume?.quotaWait).toEqual({ dueAt: 1_000, duePassed: true });
    expect(projectDurableRunToSessionPayload({ ...base, interruptCause: 'crash_or_quit', autoResumeCount: 1 })).toEqual({
      status: 'running',
      durableWaitingInput: true,
    });
  });

  it('carries the env_blocked park target to the session projection (N-FIX-STEP-HEADER-AND-STOPPED-ROW-REPEAT ⑤)', async () => {
    const envBlocked = { class: 'perm_automation' as const, target: 'calendar', toolCallId: 'call_cal' };
    const parked = { ...envelope, runId: 'env-parked', status: 'waiting' as const, terminal: undefined, interruptCause: 'env_blocked' as const, envBlocked };
    const reader = { getLatestBySession: vi.fn(async () => parked) };
    const service = new DurableRunReadService(resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }), reader, () => true);
    const view = await service.readSessionReplay('session', () => ({ status: 'idle' }));
    expect(projectDurableRunToSessionPayload(view).durableResume).toMatchObject({ mode: 'continue', interruptCause: 'env_blocked', envBlocked });
    // 其它停靠原因不带授权目标
    expect(projectDurableRunToSessionPayload({ ...view, interruptCause: 'user_stop' }).durableResume?.envBlocked).toBeUndefined();
  });

  it('keeps user_stop interrupted during cold boot, then exposes Continue only after ownership', async () => {
    const parked = { ...envelope, runId: 'parked', status: 'waiting' as const, terminal: undefined, interruptCause: 'user_stop' as const };
    const reader = { getLatestBySession: vi.fn(async () => parked) };
    const policy = resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' });
    const owned = new DurableRunReadService(policy, reader, () => true);
    const orphaned = new DurableRunReadService(policy, reader, () => false);

    const ownedView = await owned.readSessionReplay('session', () => ({ status: 'idle' }));
    const orphanedView = await orphaned.readSessionReplay('session', () => ({ status: 'idle' }));

    expect(projectDurableRunToSessionPayload(ownedView)).toMatchObject({
      status: 'interrupted',
      durableResume: { mode: 'continue', canContinue: true },
    });
    expect(projectDurableRunToSessionPayload(orphanedView).durableResume).toBeUndefined();
    expect(projectDurableRunToSessionPayload(orphanedView).status).toBe('interrupted');
    expect(projectDurableRunToSessionPayload({ ...orphanedView, interruptCause: 'crash_or_quit' })).toMatchObject({
      status: 'running', durableWaitingInput: true,
    });
    expect(projectDurableRunToSessionPayload({ ...orphanedView, hasActionablePendingInput: true })).toMatchObject({
      status: 'running', durableWaitingInput: true,
    });
  });

  it('projects an unclaimed env_blocked calendar park as interrupted without Continue', async () => {
    const envBlocked = { class: 'perm_calendars' as const, target: 'calendar', toolCallId: 'call_cal' };
    const parked = {
      ...envelope,
      runId: 'env-unclaimed',
      status: 'waiting' as const,
      terminal: undefined,
      interruptCause: 'env_blocked' as const,
      envBlocked,
    };
    const reader = { getLatestBySession: vi.fn(async () => parked) };
    const service = new DurableRunReadService(
      resolveDurableRunRollout({ CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' }),
      reader,
      () => false,
    );
    const view = await service.readSessionReplay('session', () => ({ status: 'idle' }));
    const payload = projectDurableRunToSessionPayload(view);
    expect(payload).toMatchObject({
      status: 'interrupted',
      durableResume: { mode: 'continue', canContinue: false, interruptCause: 'env_blocked', envBlocked },
    });
    expect(payload.durableResume?.envBlocked?.class).toBe('perm_calendars');
    expect(payload.durableWaitingInput).toBeUndefined();
  });

  it('projects an in-flight crash recovery as one auto-resume signal', () => {
    expect(projectDurableRunToSessionPayload({
      source: 'durable', consumer: 'session_replay', runId: 'recovering', sessionId: 'session',
      status: 'recovering', engine: { kind: 'native' }, terminal: false,
      interruptCause: 'crash_or_quit', autoResumeCount: 1,
    })).toMatchObject({
      status: 'running',
      durableResume: {
        runId: 'recovering', mode: 'auto-resuming', interruptCause: 'crash_or_quit', canContinue: false,
      },
    });
  });

  it('keeps the resume notice visible after recovery enters the running turn', () => {
    expect(projectDurableRunToSessionPayload({
      source: 'durable', consumer: 'session_replay', runId: 'running-recovery', sessionId: 'session',
      status: 'running', engine: { kind: 'native' }, terminal: false,
      attempt: 2, interruptCause: 'crash_or_quit', autoResumeCount: 1,
    })).toMatchObject({
      status: 'running',
      durableResume: {
        runId: 'running-recovery', mode: 'auto-resuming', interruptCause: 'crash_or_quit', canContinue: false,
      },
    });

    expect(projectDurableRunToSessionPayload({
      source: 'durable', consumer: 'session_replay', runId: 'fresh-running', sessionId: 'session',
      status: 'running', engine: { kind: 'native' }, terminal: false,
      attempt: 1, autoResumeCount: 0,
    }).durableResume).toBeUndefined();

    expect(projectDurableRunToSessionPayload({
      source: 'durable', consumer: 'session_replay', runId: 'finished-recovery', sessionId: 'session',
      status: 'completed', engine: { kind: 'native' }, terminal: true,
      attempt: 2, interruptCause: 'crash_or_quit', autoResumeCount: 1,
    }).durableResume).toBeUndefined();
  });

  it('does not expose Continue for external engine runs', () => {
    expect(projectDurableRunToSessionPayload({
      source: 'durable',
      consumer: 'session_replay',
      runId: 'external-parked',
      sessionId: 'session',
      status: 'waiting',
      engine: { kind: 'external_cli', engine: 'codex_cli' },
      terminal: false,
      interruptCause: 'user_stop',
      autoResumeCount: 0,
    })).toEqual({ status: 'running', durableWaitingInput: true });
  });

  it.each([
    ['failed', 'error'],
    ['completed', 'completed'],
    ['cancelled', 'interrupted'],
  ] as const)('projects durable %s to session %s for list and recovery payloads', (durableStatus, sessionStatus) => {
    for (const consumer of ['session_replay', 'native_status'] as const) {
      expect(projectDurableRunToSessionPayload({
        source: 'durable',
        consumer,
        runId: envelope.runId,
        sessionId: envelope.sessionId,
        status: durableStatus,
        engine: envelope.engine,
        terminal: true,
      })).toEqual({ status: sessionStatus });
    }
  });
});
