import { afterEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

import { assembleDurableRun } from '../../../../src/host/app/initializeDurableRun';
import { projectDurableRunToSessionPayload } from '../../../../src/host/app/durableRunReadService';
import { reclaimUserStopParkedRuns } from '../../../../src/host/runtime/durableRecoveryRuntime';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import type { RunRehydrationPlan, RunStore } from '../../../../src/host/runtime/durableRunStores';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import {
  createDurableStartupGates,
  createEarlyParkedClaimCallbacks,
  startDurableRunStartup,
} from '../../../../src/web/durableRunStartup';
import { MAX_AUTO_RESUME_COUNT, type RunInterruptCause } from '../../../../src/shared/contract/durableRun';

const openDbs: Database.Database[] = [];
const shutdowns: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (shutdowns.length > 0) {
    await shutdowns.pop()?.();
  }
  while (openDbs.length > 0) {
    openDbs.pop()?.close();
  }
});

function createDbFixture() {
  const db = new Database(':memory:');
  openDbs.push(db);
  db.pragma('foreign_keys = ON');
  const repository = new DurableRunRepository(db);
  repository.migrate();
  return { db, repository };
}

async function seedParkedRun(
  kernel: DurableRunKernel,
  input: {
    runId: string;
    sessionId: string;
    cause: RunInterruptCause;
    createdAt: number;
    parkedAt: number;
    budgetExhaustedCrash?: boolean;
  },
) {
  const created = await kernel.createNativeRun({
    runId: input.runId,
    sessionId: input.sessionId,
    now: input.createdAt,
  });
  if (input.budgetExhaustedCrash) {
    await kernel.checkpoint({
      runId: input.runId,
      attempt: created.attempt.attempt,
      owner: created.owner,
      now: input.parkedAt,
      status: 'running',
      state: { sourceMessageId: `msg-${input.runId}` },
      pendingOperations: [],
      interruptCause: 'crash_or_quit',
      autoResumeCount: MAX_AUTO_RESUME_COUNT,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: input.parkedAt }],
    });
  } else {
    await kernel.checkpoint({
      runId: input.runId,
      attempt: created.attempt.attempt,
      owner: created.owner,
      now: input.parkedAt,
      status: 'waiting',
      state: { sourceMessageId: `msg-${input.runId}` },
      pendingOperations: [],
      interruptCause: input.cause,
      autoResumeCount: input.cause === 'budget_exhausted' ? MAX_AUTO_RESUME_COUNT : 0,
      ...(input.cause === 'quota_wait' ? { quotaWaitDueAt: input.parkedAt + 60_000 } : {}),
      ...(input.cause === 'env_blocked'
        ? { envBlocked: { class: 'perm_calendars' as const, target: 'calendar', toolCallId: `call-${input.runId}` } }
        : {}),
      events: [{ type: 'run_interrupted', payload: { cause: input.cause }, recordedAt: input.parkedAt }],
    });
  }
  await kernel.release(input.runId, created.owner, input.parkedAt);
}

function createHandlerSpies() {
  const native = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'native' }));
  const agentTeam = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'agent_team' }));
  const externalEngine = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'external_cli' }));
  const dynamicWorkflow = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'dynamic_workflow' }));
  const backgroundSubagent = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'subagent_single' }));
  const loop = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'loop' }));
  const mcpOperation = vi.fn(async (_plan: RunRehydrationPlan) => ({ status: 'recovered' as const, reason: 'mcp' }));
  return {
    spies: { native, agentTeam, externalEngine, dynamicWorkflow, backgroundSubagent, loop, mcpOperation },
    overrides: {
      native: { name: 'spy-native', engineKind: 'native' as const, recover: native },
      agentTeam: { name: 'spy-team', engineKind: 'agent_team' as const, recover: agentTeam },
      externalEngine: { name: 'spy-ext', engineKind: 'external_cli' as const, recover: externalEngine },
      dynamicWorkflow: { name: 'spy-wf', engineKind: 'dynamic_workflow' as const, recover: dynamicWorkflow },
      backgroundSubagent: { name: 'spy-bg', engineKind: 'subagent_single' as const, recover: backgroundSubagent },
      loop: { name: 'spy-loop', engineKind: 'loop' as const, recover: loop },
      mcpOperation: { name: 'spy-mcp', matches: () => false, recover: mcpOperation },
    },
  };
}

describe('durable parked startup reclaim', () => {
  it('claims 250 older mixed-cause parked runs plus the newest user_stop run in one recover pass without executing any handler', async () => {
    const { repository } = createDbFixture();
    const seedKernel = new DurableRunKernel({
      stores: repository,
      ownerId: 'web-native-host',
      processInstanceId: 'old-process',
      leaseDurationMs: 15_000,
    });

    const olderCauses: Array<{ cause: RunInterruptCause; budgetExhaustedCrash?: boolean }> = [
      { cause: 'user_stop' },
      { cause: 'guard_halt' },
      { cause: 'budget_exhausted' },
      { cause: 'quota_wait' },
      { cause: 'env_blocked' },
      { cause: 'crash_or_quit', budgetExhaustedCrash: true },
    ];
    const olderRunIds: string[] = [];
    for (let i = 0; i < 250; i += 1) {
      const entry = olderCauses[i % olderCauses.length];
      const runId = `run-older-${String(i).padStart(3, '0')}`;
      olderRunIds.push(runId);
      await seedParkedRun(seedKernel, {
        runId,
        sessionId: `session-older-${String(i).padStart(3, '0')}`,
        cause: entry.cause,
        createdAt: 10_000 + i * 10,
        parkedAt: 20_000 + i * 10,
        budgetExhaustedCrash: entry.budgetExhaustedCrash,
      });
    }

    const newestRunId = 'run-newest-user-stop';
    const newestSessionId = 'session-newest-user-stop';
    await seedParkedRun(seedKernel, {
      runId: newestRunId,
      sessionId: newestSessionId,
      cause: 'user_stop',
      createdAt: 90_000,
      parkedAt: 95_000,
    });

    const registry = new RunRegistry();
    shutdowns.push(async () => { registry.clear(); });
    const assembly = assembleDurableRun({
      registry,
      repository,
      ownerId: 'web-native-host',
      processInstanceId: 'new-process',
      leaseDurationMs: 15_000,
      env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
      hasActionablePendingInput: () => false,
    });

    const { spies, overrides } = createHandlerSpies();
    const runtime = await assembly.recover({
      dataDir: '/tmp/durable-parked-reclaim-test',
      now: 200_000,
      recoveryHandlerOverrides: overrides,
    });
    shutdowns.push(() => runtime.shutdown());

    for (const runId of [...olderRunIds, newestRunId]) {
      expect(registry.hasDurableOwner(runId)).toBe(true);
      const stored = await repository.get(runId);
      expect(stored?.status).toBe('waiting');
      expect(stored?.attempt).toBe(2);
    }

    const view = await assembly.readService.readSessionReplay(newestSessionId, () => ({ status: 'idle' }));
    expect(projectDurableRunToSessionPayload(view)).toMatchObject({
      status: 'interrupted',
      durableResume: {
        runId: newestRunId,
        mode: 'continue',
        interruptCause: 'user_stop',
        canContinue: true,
      },
    });

    for (const spy of Object.values(spies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('ends cleanly and claims the remaining parked runs when claimLease keeps returning null for one run', async () => {
    const { repository } = createDbFixture();
    const seedKernel = new DurableRunKernel({
      stores: repository,
      ownerId: 'web-native-host',
      processInstanceId: 'old-process',
      leaseDurationMs: 15_000,
    });

    const runIds: string[] = [];
    for (let i = 0; i < 125; i += 1) {
      const runId = `run-null-claim-${String(i).padStart(3, '0')}`;
      runIds.push(runId);
      await seedParkedRun(seedKernel, {
        runId,
        sessionId: `session-null-claim-${String(i).padStart(3, '0')}`,
        cause: 'user_stop',
        createdAt: 10_000 + i * 10,
        parkedAt: 20_000 + i * 10,
      });
    }

    const blockedRunId = runIds[0];
    const originalClaimLease = repository.claimLease.bind(repository);
    const claimLeaseSpy = vi.spyOn(repository, 'claimLease').mockImplementation(async (claim) => {
      if (claim.runId === blockedRunId) return null;
      return originalClaimLease(claim);
    });

    const registry = new RunRegistry();
    shutdowns.push(async () => { registry.clear(); });
    const assembly = assembleDurableRun({
      registry,
      repository,
      ownerId: 'web-native-host',
      processInstanceId: 'new-process',
      leaseDurationMs: 15_000,
      env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
      hasActionablePendingInput: () => false,
    });

    const { spies, overrides } = createHandlerSpies();
    const runtime = await assembly.recover({
      dataDir: '/tmp/durable-parked-null-claim-test',
      now: 200_000,
      recoveryHandlerOverrides: overrides,
    });
    shutdowns.push(() => runtime.shutdown());

    expect(registry.hasDurableOwner(blockedRunId)).toBe(false);
    expect((await repository.get(blockedRunId))?.attempt).toBe(1);
    for (const runId of runIds.slice(1)) {
      expect(registry.hasDurableOwner(runId)).toBe(true);
      expect((await repository.get(runId))?.attempt).toBe(2);
    }
    expect(claimLeaseSpy.mock.calls.filter(([arg]) => arg.runId === blockedRunId)).toHaveLength(1);
    for (const spy of Object.values(spies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it('claims only user_stop runs early while capability bootstrap is pending and leaves other causes for normal recovery', async () => {
    const { repository } = createDbFixture();
    const seedKernel = new DurableRunKernel({
      stores: repository,
      ownerId: 'web-native-host',
      processInstanceId: 'old-process',
      leaseDurationMs: 15_000,
    });

    await seedParkedRun(seedKernel, {
      runId: 'run-early-user-stop', sessionId: 'session-early-user-stop',
      cause: 'user_stop', createdAt: 10_000, parkedAt: 20_000,
    });
    await seedParkedRun(seedKernel, {
      runId: 'run-early-env-blocked', sessionId: 'session-early-env-blocked',
      cause: 'env_blocked', createdAt: 10_100, parkedAt: 20_100,
    });
    await seedParkedRun(seedKernel, {
      runId: 'run-early-quota-wait', sessionId: 'session-early-quota-wait',
      cause: 'quota_wait', createdAt: 10_200, parkedAt: 20_200,
    });
    await seedParkedRun(seedKernel, {
      runId: 'run-early-guard-halt', sessionId: 'session-early-guard-halt',
      cause: 'guard_halt', createdAt: 10_300, parkedAt: 20_300,
    });
    await seedParkedRun(seedKernel, {
      runId: 'run-early-budget-exhausted', sessionId: 'session-early-budget-exhausted',
      cause: 'budget_exhausted', createdAt: 10_400, parkedAt: 20_400,
    });
    const crashed = await seedKernel.createNativeRun({
      runId: 'run-early-crashed', sessionId: 'session-early-crashed', now: 10_500,
    });
    await seedKernel.checkpoint({
      runId: crashed.envelope.runId,
      attempt: crashed.attempt.attempt,
      owner: crashed.owner,
      now: 20_500,
      status: 'running',
      state: { sourceMessageId: 'msg-crashed' },
      pendingOperations: [],
      interruptCause: 'crash_or_quit',
      autoResumeCount: 0,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 20_500 }],
    });

    const registry = new RunRegistry();
    shutdowns.push(async () => { registry.clear(); });
    const { spies, overrides } = createHandlerSpies();
    const gates = createDurableStartupGates({});
    let releaseCapabilities!: () => void;
    const capabilityBootstrap = new Promise<void>((resolve) => {
      releaseCapabilities = resolve;
    });
    const broadcastSessionListUpdated = vi.fn();
    const logger = { info: vi.fn(), warn: vi.fn() };
    const onRecoveryComplete = vi.fn((runtime: Awaited<ReturnType<ReturnType<typeof assembleDurableRun>['recover']>>) => {
      shutdowns.push(() => runtime.shutdown());
    });
    const onRecoveryError = vi.fn();
    let assembled!: ReturnType<typeof assembleDurableRun>;

    startDurableRunStartup({
      capabilityBootstrap,
      gates,
      assemble: () => assembleDurableRun({
        registry,
        repository,
        ownerId: 'web-native-host',
        processInstanceId: 'new-process',
        leaseDurationMs: 15_000,
        env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
        hasActionablePendingInput: () => false,
      }),
      claimEarlyParked: (assembly) => assembly.claimEarlyParked(200_000),
      ...createEarlyParkedClaimCallbacks(logger, broadcastSessionListUpdated),
      onAssemblyReady: (assembly) => { assembled = assembly; },
      onAssemblyError: vi.fn(),
      recover: (assembly) => assembly.recover({
        dataDir: '/tmp/durable-parked-early-selectivity-test',
        now: 201_000,
        recoveryHandlerOverrides: overrides,
      }),
      onRecoveryComplete,
      onRecoveryError,
    });

    // Before handlers-registered signal, nothing is claimed.
    await Promise.resolve();
    expect(registry.hasDurableOwner('run-early-user-stop')).toBe(false);
    expect(broadcastSessionListUpdated).not.toHaveBeenCalled();

    // Release handlers-registered signal while capabilityBootstrap is still pending.
    gates.markHandlersReady();
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalledWith(
      'Durable parked runs claimed early',
      expect.objectContaining({ count: 1, durationMs: expect.any(Number) }),
    ));

    expect(broadcastSessionListUpdated).toHaveBeenCalledTimes(1);
    expect(registry.hasDurableOwner('run-early-user-stop')).toBe(true);
    expect(registry.getTraceContext('run-early-user-stop')).toBeDefined();
    expect(registry.hasDurableOwner('run-early-env-blocked')).toBe(false);
    expect(registry.hasDurableOwner('run-early-quota-wait')).toBe(false);
    expect(registry.hasDurableOwner('run-early-guard-halt')).toBe(false);
    expect(registry.hasDurableOwner('run-early-budget-exhausted')).toBe(false);
    expect(registry.hasDurableOwner('run-early-crashed')).toBe(false);
    expect(onRecoveryComplete).not.toHaveBeenCalled();
    for (const spy of Object.values(spies)) {
      expect(spy).not.toHaveBeenCalled();
    }

    const earlyView = await assembled.readService.readSessionReplay('session-early-user-stop', () => ({ status: 'idle' }));
    expect(projectDurableRunToSessionPayload(earlyView)).toMatchObject({
      status: 'interrupted',
      durableResume: {
        runId: 'run-early-user-stop',
        mode: 'continue',
        interruptCause: 'user_stop',
        canContinue: true,
      },
    });

    // Once capability bootstrap finishes, normal recovery claims the remaining runs.
    releaseCapabilities();
    await vi.waitFor(() => expect(onRecoveryComplete).toHaveBeenCalledOnce());
    expect(onRecoveryError).not.toHaveBeenCalled();
    expect(registry.hasDurableOwner('run-early-env-blocked')).toBe(true);
    expect(registry.hasDurableOwner('run-early-quota-wait')).toBe(true);
    expect(registry.hasDurableOwner('run-early-guard-halt')).toBe(true);
    expect(registry.hasDurableOwner('run-early-budget-exhausted')).toBe(true);
    expect(registry.hasDurableOwner('run-early-crashed')).toBe(true);
    // user_stop run was already claimed in the early pass (attempt stays 2, not re-claimed).
    expect((await repository.get('run-early-user-stop'))?.attempt).toBe(2);
    // Only the crashed run entered the native recovery handler; none of the parked runs executed.
    expect(spies.native).toHaveBeenCalledTimes(1);
    expect(spies.native.mock.calls[0]?.[0]?.envelope.runId).toBe('run-early-crashed');
  });

  it('covers all seven early-reclaim paths end to end across store, repository, kernel, registry, recovery runtime, assembly, and startup gates', async () => {
    // 1) Store & Repository contract (durableRunStores.ts + DurableRunRepository.ts)
    //    and direct recovery runtime path (durableRecoveryRuntime.ts + runRegistry.ts + durableRunKernel.ts)
    const directFixture = createDbFixture();
    const directSeedKernel = new DurableRunKernel({
      stores: directFixture.repository,
      ownerId: 'web-native-host',
      processInstanceId: 'old-direct-process',
      leaseDurationMs: 15_000,
    });
    const directUserStopIds: string[] = [];
    for (let i = 0; i < 105; i += 1) {
      const runId = `run-direct-user-stop-${String(i).padStart(3, '0')}`;
      directUserStopIds.push(runId);
      await seedParkedRun(directSeedKernel, {
        runId,
        sessionId: `session-direct-user-stop-${String(i).padStart(3, '0')}`,
        cause: 'user_stop',
        createdAt: 10_000 + i * 10,
        parkedAt: 20_000 + i * 10,
      });
    }
    await seedParkedRun(directSeedKernel, {
      runId: 'run-direct-guard-halt',
      sessionId: 'session-direct-guard-halt',
      cause: 'guard_halt',
      createdAt: 10_005,
      parkedAt: 20_005,
    });
    await seedParkedRun(directSeedKernel, {
      runId: 'run-direct-env-blocked',
      sessionId: 'session-direct-env-blocked',
      cause: 'env_blocked',
      createdAt: 10_006,
      parkedAt: 20_006,
    });

    const runStore: RunStore = directFixture.repository;
    const filteredPage = await runStore.listParkedForReclaim?.(200_000, 50, { onlyUserStop: true });
    expect(filteredPage).toHaveLength(50);
    expect(filteredPage?.every((row) => row.status === 'waiting' && row.interruptCause === 'user_stop')).toBe(true);

    const directRegistry = new RunRegistry();
    shutdowns.push(async () => { directRegistry.clear(); });
    directRegistry.configureDurableKernel(new DurableRunKernel({
      stores: directFixture.repository,
      ownerId: 'web-native-host',
      processInstanceId: 'new-direct-process',
      leaseDurationMs: 15_000,
    }));

    const directPlans: RunRehydrationPlan[] = await reclaimUserStopParkedRuns(directRegistry, 200_000);
    expect(directPlans).toHaveLength(105);
    expect(directPlans.map((plan) => plan.envelope.runId)).toEqual(directUserStopIds);
    expect(directRegistry.hasDurableOwner(directUserStopIds[104])).toBe(true);
    expect(directRegistry.getTraceContext(directUserStopIds[104])).toBeDefined();
    expect(directRegistry.hasDurableOwner('run-direct-guard-halt')).toBe(false);
    expect(directRegistry.hasDurableOwner('run-direct-env-blocked')).toBe(false);
    expect((await directFixture.repository.get('run-direct-guard-halt'))?.attempt).toBe(1);
    expect((await directFixture.repository.get('run-direct-env-blocked'))?.attempt).toBe(1);

    // 2) Assembly & startup orchestration (initializeDurableRun.ts + durableRunStartup.ts)
    const degradedRegistry = new RunRegistry();
    shutdowns.push(async () => { degradedRegistry.clear(); });
    const degradedAssembly = assembleDurableRun({
      registry: degradedRegistry,
      repository: null,
      persistenceUnavailable: true,
      ownerId: 'web-native-host',
      processInstanceId: 'degraded-process',
      env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
      hasActionablePendingInput: () => false,
    });
    expect(await degradedAssembly.claimEarlyParked(200_000)).toEqual({ count: 0, durationMs: 0 });

    const { repository } = createDbFixture();
    const seedKernel = new DurableRunKernel({
      stores: repository,
      ownerId: 'web-native-host',
      processInstanceId: 'old-startup-process',
      leaseDurationMs: 15_000,
    });
    for (let i = 0; i < 105; i += 1) {
      await seedParkedRun(seedKernel, {
        runId: `run-chain-older-${String(i).padStart(3, '0')}`,
        sessionId: `session-chain-older-${String(i).padStart(3, '0')}`,
        cause: 'user_stop',
        createdAt: 10_000 + i * 10,
        parkedAt: 20_000 + i * 10,
      });
    }
    await seedParkedRun(seedKernel, {
      runId: 'run-chain-newest-user-stop',
      sessionId: 'session-chain-newest-user-stop',
      cause: 'user_stop',
      createdAt: 90_000,
      parkedAt: 95_000,
    });
    await seedParkedRun(seedKernel, {
      runId: 'run-chain-quota-wait',
      sessionId: 'session-chain-quota-wait',
      cause: 'quota_wait',
      createdAt: 10_001,
      parkedAt: 20_001,
    });

    const registry = new RunRegistry();
    shutdowns.push(async () => { registry.clear(); });
    const gates = createDurableStartupGates({});
    const { spies, overrides } = createHandlerSpies();
    const logger = { info: vi.fn(), warn: vi.fn() };
    const broadcast = vi.fn();
    let releaseCapabilities!: () => void;
    const capabilityBootstrap = new Promise<void>((resolve) => { releaseCapabilities = resolve; });
    const onRecoveryComplete = vi.fn((runtime: Awaited<ReturnType<ReturnType<typeof assembleDurableRun>['recover']>>) => {
      shutdowns.push(() => runtime.shutdown());
    });
    let assembled!: ReturnType<typeof assembleDurableRun>;

    startDurableRunStartup({
      capabilityBootstrap,
      gates,
      assemble: () => assembleDurableRun({
        registry,
        repository,
        ownerId: 'web-native-host',
        processInstanceId: 'new-startup-process',
        leaseDurationMs: 15_000,
        env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
        hasActionablePendingInput: () => false,
      }),
      claimEarlyParked: (assembly) => assembly.claimEarlyParked(200_000),
      ...createEarlyParkedClaimCallbacks(logger, broadcast),
      onAssemblyReady: (assembly) => { assembled = assembly; },
      onAssemblyError: vi.fn(),
      recover: (assembly) => assembly.recover({
        dataDir: '/tmp/durable-parked-all-seven-paths-test',
        now: 201_000,
        recoveryHandlerOverrides: overrides,
      }),
      onRecoveryComplete,
      onRecoveryError: vi.fn(),
    });

    gates.markHandlersReady();
    await vi.waitFor(() => expect(logger.info).toHaveBeenCalledWith(
      'Durable parked runs claimed early',
      expect.objectContaining({ count: 106, durationMs: expect.any(Number) }),
    ));
    expect(broadcast).toHaveBeenCalledTimes(1);
    expect(registry.hasDurableOwner('run-chain-newest-user-stop')).toBe(true);
    expect((await repository.get('run-chain-newest-user-stop'))?.attempt).toBe(2);
    expect(registry.hasDurableOwner('run-chain-quota-wait')).toBe(false);
    expect((await repository.get('run-chain-quota-wait'))?.attempt).toBe(1);
    expect(onRecoveryComplete).not.toHaveBeenCalled();

    const earlyView = await assembled.readService.readSessionReplay('session-chain-newest-user-stop', () => ({ status: 'idle' }));
    expect(projectDurableRunToSessionPayload(earlyView)).toMatchObject({
      status: 'interrupted',
      durableResume: {
        runId: 'run-chain-newest-user-stop',
        mode: 'continue',
        interruptCause: 'user_stop',
        canContinue: true,
      },
    });

    releaseCapabilities();
    await vi.waitFor(() => expect(onRecoveryComplete).toHaveBeenCalledOnce());
    expect(registry.hasDurableOwner('run-chain-quota-wait')).toBe(true);
    expect((await repository.get('run-chain-quota-wait'))?.attempt).toBe(2);
    expect((await repository.get('run-chain-newest-user-stop'))?.attempt).toBe(2);
    for (const spy of Object.values(spies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
