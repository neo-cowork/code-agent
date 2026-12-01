import express from 'express';
import http from 'http';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { app as platformApp } from 'electron';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DurableRunReadService } from '../../../src/host/app/durableRunReadService';
import { resolveDurableRunRollout } from '../../../src/host/app/durableRunRollout';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import { SessionLifecycleAppService } from '../../../src/host/app/sessionLifecycleAppService';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { getTaskManager } from '../../../src/host/task/TaskManager';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { saveStreamSnapshot } from '../../../src/host/session/streamSnapshot';
import { withDurableSessionReplayPayload } from '../../../src/web/helpers/durableSessionPayload';
import { createAgentDurableRouteRunLifecycle } from '../../../src/web/routes/agentDurableRouteLifecycle';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import type { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import type { AgentEvent, AppSettings } from '../../../src/shared/contract';
import {
  deliverForegroundPermissionResponse,
  listForegroundPermissionRequests,
  registerForegroundPermissionIsland,
  unregisterForegroundPermissionIsland,
} from '../../../src/web/foregroundPermissionRegistry';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';

vi.hoisted(() => vi.stubEnv('CODE_AGENT_WEB_MODE', '1'));

vi.mock('../../../src/shared/constants', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/shared/constants')>();
  return {
    ...actual,
    CANCELLATION_TIMEOUTS: {
      ...actual.CANCELLATION_TIMEOUTS,
      // Keep unit tests fast while still exercising the settle/timeout branches.
      ROUTE_SETTLE_WAIT: 80,
      ROUTE_SETTLE_POLL: 10,
    },
  };
});

const { registerAgentCancelRoute } = await import('../../../src/web/routes/registerAgentCancelRoute');

describe('registerAgentCancelRoute honest cancel settlement (A3)', () => {
  let server: http.Server | undefined;
  let baseUrl = '';
  let dataDir: string;

  beforeAll(() => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'cancel-route-data-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    vi.spyOn(platformApp, 'getPath').mockReturnValue(dataDir);
  });

  afterAll(() => {
    getDatabase().close();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  async function start(
    registry: RunRegistry,
    readService?: DurableRunReadService,
    onRecoveredWaitingCancelled?: (input: { runId: string; sessionId: string }) => void,
  ) {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    registerAgentCancelRoute(router, registry, () => readService, onRecoveredWaitingCancelled);
    app.use('/api', router);
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('no port');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }

  /** N-DURABLE-WAITING-NO-EXIT 现场：重启恢复成 waiting 的 native run——有 owner 没 handle。 */
  async function recoveredWaitingRegistry(input: { runId: string; sessionId: string }) {
    const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'cancel-route-waiting-')));
    const db = new Database(':memory:');
    const repository = new DurableRunRepository(db);
    repository.migrate();
    const kernel = (processInstanceId: string) => new DurableRunKernel({
      stores: repository,
      ownerId: 'route-test',
      processInstanceId,
      leaseDurationMs: 100,
    });
    const first = new RunRegistry();
    first.configureDurableKernel(kernel('before-crash'));
    await first.startDurable({
      runId: input.runId,
      sessionId: input.sessionId,
      workspace,
      cwd: workspace,
    }, 1_000);
    await first.checkpointNativeModelOperation({
      runId: input.runId,
      sourceMessageId: 'message-route',
      provider: 'provider',
      model: 'model',
      logicalOperationId: 'route-turn',
      phase: 'after_model_dispatch',
      status: 'dispatched',
      now: 1_010,
    });
    first.clear();
    const recovered = new RunRegistry();
    recovered.configureDurableKernel(kernel('after-crash'));
    await recovered.recoverDurable(2_000);
    await recovered.checkpointDurable(input.runId, {
      now: 2_000,
      status: 'waiting',
      state: null,
      pendingOperations: [],
      childRuns: [],
      events: [{ type: 'native_recovery_requires_review', payload: { reason: 'fixture' }, recordedAt: 2_000 }],
    });
    return { registry: recovered, db, repository, workspace };
  }

  it('returns Cancelled only after the run leaves the active registry', async () => {
    const registry = new RunRegistry();
    const handle = registry.start({
      runId: 'run-settle',
      sessionId: 'session-settle',
      workspace: '/tmp/native-run-workspace',
    });
    let releaseCancel!: () => void;
    const cancelGate = new Promise<void>((resolve) => {
      releaseCancel = resolve;
    });
    await handle.attach({
      cancel: async () => {
        await cancelGate;
        registry.unregister(handle.context.runId, handle);
      },
    });
    await start(registry);

    const pending = fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runId: 'run-settle' }),
    });

    // Still active while cancel is in flight — must not claim Cancelled yet.
    await new Promise((r) => setTimeout(r, 20));
    expect(registry.get('run-settle')).toBeTruthy();

    releaseCancel();
    const response = await pending;
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Cancelled',
      runId: 'run-settle',
      sessionId: 'session-settle',
    });
    expect(registry.get('run-settle')).toBeUndefined();
  });

  it('returns cancel_requested when settlement times out', async () => {
    const registry = new RunRegistry();
    const handle = registry.start({
      runId: 'run-timeout',
      sessionId: 'session-timeout',
      workspace: '/tmp/native-run-workspace',
    });
    await handle.attach({
      cancel: async () => {
        // Delivered but never settles — registry keeps the run.
      },
    });
    await start(registry);

    const response = await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-timeout' }),
    });

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      message: 'cancel_requested',
      code: 'CANCEL_REQUESTED',
      runId: 'run-timeout',
      sessionId: 'session-timeout',
    });
    expect(registry.get('run-timeout')).toBe(handle);
  });

  it('does not let a stale durable terminal hide a newer active registry run', async () => {
    const registry = new RunRegistry();
    const handle = registry.start({
      runId: 'run-current',
      sessionId: 'session-reused',
      workspace: '/tmp/native-run-workspace',
    });
    let cancelCount = 0;
    await handle.attach({
      cancel: async () => {
        cancelCount += 1;
        registry.unregister(handle.context.runId, handle);
      },
    });
    const readService = {
      readNativeControl: vi.fn(async () => ({
        source: 'durable',
        consumer: 'native_control',
        runId: 'run-previous',
        sessionId: 'session-reused',
        status: 'completed',
        engine: { kind: 'native' },
        terminal: true,
      })),
    } as unknown as DurableRunReadService;
    await start(registry, readService);

    const response = await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'session-reused' }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      message: 'Cancelled',
      runId: 'run-current',
      sessionId: 'session-reused',
    });
    expect(cancelCount).toBe(1);
    expect(registry.get('run-current')).toBeUndefined();
  });

  it('still accepts pre-attach cancel without claiming a settled Cancelled too early', async () => {
    const registry = new RunRegistry();
    registry.start({
      runId: 'run-pre',
      sessionId: 'session-pre',
      workspace: '/tmp/native-run-workspace',
    });
    await start(registry);

    // Cancel before attach: cancel is remembered on the handle, but run stays reserved.
    const response = await fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ runId: 'run-pre' }),
    });

    // Honest: still reserved after timeout → cancel_requested, not Cancelled.
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toMatchObject({
      message: 'cancel_requested',
      code: 'CANCEL_REQUESTED',
    });
    expect(registry.hasSession('session-pre')).toBe(true);
  });

  it('terminalizes a recovered waiting durable run that resolve() cannot see', async () => {
    const { registry, db, repository, workspace } = await recoveredWaitingRegistry({
      runId: 'run-route-waiting',
      sessionId: 'session-route-waiting',
    });
    const cancelledEvents: { runId: string; sessionId: string }[] = [];
    try {
      await start(registry, undefined, (input) => cancelledEvents.push(input));

      const response = await fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session-route-waiting' }),
      });

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        message: 'Cancelled',
        runId: 'run-route-waiting',
        sessionId: 'session-route-waiting',
      });
      expect(await repository.get('run-route-waiting')).toMatchObject({
        status: 'cancelled',
        terminal: { status: 'cancelled', reason: 'recovered_waiting_run_cancelled' },
      });
      expect(registry.hasDurableOwner('run-route-waiting')).toBe(false);
      expect(cancelledEvents).toEqual([{ runId: 'run-route-waiting', sessionId: 'session-route-waiting' }]);
    } finally {
      registry.clear();
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('answers Cancelled to a caller that joined an in-flight waiting cancel without re-publishing the event', async () => {
    const { registry, db, workspace } = await recoveredWaitingRegistry({
      runId: 'run-route-joined',
      sessionId: 'session-route-joined',
    });
    const cancelledEvents: { runId: string; sessionId: string }[] = [];
    try {
      // 另一端（手机）的取消正在提交中（终态提交被卡住）：这次 HTTP 调用只并入它。
      let releaseCommit!: () => void;
      const commitGate = new Promise<void>((resolve) => { releaseCommit = resolve; });
      const terminalDurable = registry.terminalDurable.bind(registry);
      vi.spyOn(registry, 'terminalDurable').mockImplementation(async (...args) => {
        await commitGate;
        return terminalDurable(...args);
      });
      const inFlight = registry.terminalRecoveredWaitingRun({ runId: 'run-route-joined' });
      await start(registry, undefined, (input) => cancelledEvents.push(input));
      const pending = fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session-route-joined' }),
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      releaseCommit();
      const response = await pending;
      await expect(inFlight).resolves.toEqual({ runId: 'run-route-joined', sessionId: 'session-route-joined' });
      expect(registry.terminalDurable).toHaveBeenCalledTimes(1);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ message: 'Cancelled', runId: 'run-route-joined' });
      expect(cancelledEvents).toEqual([]);
    } finally {
      registry.clear();
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it('keeps a mismatched runId from touching the session waiting run', async () => {
    const { registry, db, repository, workspace } = await recoveredWaitingRegistry({
      runId: 'run-route-fence',
      sessionId: 'session-route-fence',
    });
    try {
      await start(registry);
      const response = await fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId: 'run-someone-else', sessionId: 'session-route-fence' }),
      });

      // runId 对不上：不动那个 waiting run，也不谎报 Cancelled。
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ message: 'No active agent to cancel' });
      expect(await repository.get('run-route-fence')).toMatchObject({ status: 'waiting' });
      expect(registry.hasDurableOwner('run-route-fence')).toBe(true);
    } finally {
      registry.clear();
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  /**
   * N-FIX-STOP-BEFORE-FIRST-RESPONSE-STUCK-RUNNING-FU1：首包前 Stop 后 run 停靠成
   * waiting/user_stop；连点 Stop（含带 runId 的重复 POST）不得把它覆写成 cancelled，
   * 只有「放弃」入口显式带 abandonParked 才终态化。
   */
  it('repeated cancels keep a user_stop park waiting; abandonParked terminalizes it', async () => {
    const fixture = await recoveredWaitingRegistry({
      runId: 'run-route-userstop',
      sessionId: 'session-route-userstop',
    });
    const { registry, db, repository, workspace } = fixture;
    await registry.checkpointDurable('run-route-userstop', {
      now: 2_050,
      status: 'waiting',
      state: null,
      pendingOperations: [],
      childRuns: [],
      interruptCause: 'user_stop',
      events: [{ type: 'run_checkpointed', payload: { reason: 'fixture' }, recordedAt: 2_050 }],
    });
    const cancelledEvents: { runId: string; sessionId: string }[] = [];
    try {
      await start(registry, undefined, (input) => cancelledEvents.push(input));
      expect(await repository.get('run-route-userstop')).toMatchObject({ status: 'waiting', interruptCause: 'user_stop' });

      const cancel = (body: Record<string, unknown>) => fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

      // 连点 Stop：sessionId-only 与带 runId 的重复取消都是 no-op。
      for (const body of [
        { sessionId: 'session-route-userstop' },
        { runId: 'run-route-userstop', sessionId: 'session-route-userstop' },
        { runId: 'run-route-userstop', sessionId: 'session-route-userstop' },
      ]) {
        const response = await cancel(body);
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({ message: 'No active agent to cancel' });
      }
      expect(await repository.get('run-route-userstop')).toMatchObject({ status: 'waiting', interruptCause: 'user_stop' });
      expect((await repository.get('run-route-userstop'))?.terminal).toBeUndefined();
      expect(registry.hasDurableOwner('run-route-userstop')).toBe(true);
      expect(cancelledEvents).toEqual([]);

      // 放弃（abandonParked）：终态化 + 补发一次 agent_cancelled。
      const abandon = await cancel({ runId: 'run-route-userstop', sessionId: 'session-route-userstop', abandonParked: true });
      expect(abandon.status).toBe(200);
      await expect(abandon.json()).resolves.toMatchObject({ message: 'Cancelled', runId: 'run-route-userstop' });
      expect(await repository.get('run-route-userstop')).toMatchObject({
        status: 'cancelled',
        terminal: { status: 'cancelled', reason: 'recovered_waiting_run_cancelled' },
      });
      expect(cancelledEvents).toEqual([{ runId: 'run-route-userstop', sessionId: 'session-route-userstop' }]);
    } finally {
      registry.clear();
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each([
    { timing: 'before reply text', partialContent: '' },
    { timing: 'after reply text starts', partialContent: '1. Inventory the library collection.' },
  ])('one abandon after Stop $timing survives session reload', async ({ timing, partialContent }) => {
    const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'cancel-after-stop-')));
    const db = new Database(':memory:');
    const repository = new DurableRunRepository(db);
    repository.migrate();
    const registry = new RunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: repository, ownerId: 'route-test', processInstanceId: 'stop-abandon', leaseDurationMs: 60_000,
    }));
    const sessionId = `session-fresh-stop-${timing.replaceAll(' ', '-')}`;
    try {
      const database = getDatabase();
      await database.initialize();
      database.createSessionWithId(sessionId, {
        title: 'Library reopening plan',
        workingDirectory: workspace,
        modelConfig: { provider: 'openai', model: 'gpt-4o-mini' },
      });
      const lifecycle = new SessionLifecycleAppService({
        getTaskManager,
        getConfigService: () => null,
        getCurrentSessionId: () => sessionId,
        setCurrentSessionId: () => {},
        getWorkingDirectory: () => workspace,
      });
      const readService = new DurableRunReadService(resolveDurableRunRollout({}), repository);
      const reload = async () => withDurableSessionReplayPayload(await lifecycle.loadSession(sessionId), readService);
      const run = createAgentDurableRouteRunLifecycle({
        runRegistry: registry, sessionId, workspace, durableActivation: true,
        logger: { info() {}, warn() {}, error() {} },
      });
      const { runHandle } = await run.start();
      const { runId } = runHandle.context;
      await registry.checkpointNativeModelOperation({
        runId, sourceMessageId: 'message-stop', provider: 'openai', model: 'gpt-4o-mini',
        logicalOperationId: 'turn-stop', phase: 'after_model_dispatch', status: 'dispatched',
      });
      await runHandle.attach({
        cancel: async () => {
          saveStreamSnapshot({
            content: partialContent, reasoning: '', toolCalls: [],
            estimatedTokens: partialContent ? 8 : 0, timestamp: Date.now(), isFinal: false,
          }, { sessionId, runId, workingDir: workspace, turnId: 'assistant-stop' });
          await run.markSuccess({ finalStatus: 'interrupted' });
          await run.release();
        },
      });
      await start(registry, readService);
      const cancel = (body: { sessionId: string; runId?: string; abandonParked?: true }) =>
        fetch(`${baseUrl}/api/cancel`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
        });

      const stopped = await cancel({ sessionId });
      await expect(stopped.json()).resolves.toMatchObject({ message: 'Cancelled', runId });
      const parked = await reload();
      expect(parked.durableResume).toMatchObject({ runId, interruptCause: 'user_stop' });
      expect(parked.streamSnapshot).toMatchObject({ runId, content: partialContent });

      const abandoned = await cancel({ sessionId, runId: parked.durableResume!.runId, abandonParked: true });
      await expect(abandoned.json()).resolves.toMatchObject({ message: 'Cancelled', runId });
      expect(await repository.get(runId)).toMatchObject({
        status: 'cancelled', terminal: { abandonedParked: true },
      });
      const reloaded = await reload();
      expect(reloaded.status).toBe('cancelled');
      expect(reloaded.durableResume).toBeUndefined();
      expect(reloaded.streamSnapshot).toBeUndefined();
    } finally {
      registry.clear();
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it.each([
    { name: 'clears the abandoned run snapshot from loadSession', scenario: 'web' },
    { name: 'preserves a newer run snapshot in the same session', scenario: 'newer' },
    { name: 'desktop abandonment clears only the requested parked run snapshot', scenario: 'desktop' },
  ])('$name', async ({ scenario }) => {
    const sessionId = `session-snapshot-${scenario}`;
    const runId = 'run-abandoned';
    const { registry, db, repository, workspace } = await recoveredWaitingRegistry({ runId, sessionId });
    try {
      const database = getDatabase();
      await database.initialize();
      database.createSessionWithId(sessionId, {
        title: 'Stopped task',
        workingDirectory: workspace,
        modelConfig: { provider: 'openai', model: 'gpt-4o-mini' },
      });
      await registry.checkpointDurable(runId, {
        now: 2_050,
        status: 'waiting',
        state: null,
        pendingOperations: [],
        childRuns: [],
        interruptCause: 'user_stop',
        events: [{ type: 'run_checkpointed', payload: { reason: 'fixture' }, recordedAt: 2_050 }],
      });
      const lifecycle = new SessionLifecycleAppService({
        getTaskManager,
        getConfigService: () => null,
        getCurrentSessionId: () => sessionId,
        setCurrentSessionId: () => {},
        getWorkingDirectory: () => workspace,
      });
      const partial = { content: 'Partial reply', reasoning: '', toolCalls: [], estimatedTokens: 2, timestamp: 2_030, isFinal: false };
      saveStreamSnapshot(partial, { sessionId, runId, workingDir: workspace, turnId: 'stopped-turn' });
      const readService = new DurableRunReadService(resolveDurableRunRollout({}), repository);
      const parked = await withDurableSessionReplayPayload(await lifecycle.loadSession(sessionId), readService);
      expect(parked.streamSnapshot).toMatchObject({ runId });
      expect(parked.status).toBe('interrupted');
      if (scenario === 'newer') {
        saveStreamSnapshot(partial, { sessionId, runId: 'run-newer', workingDir: workspace, turnId: 'newer-turn' });
      }
      if (scenario === 'desktop') {
        const agent = new AgentAppServiceImpl(getTaskManager, () => null, () => sessionId, () => {}, registry);
        await agent.cancel(sessionId, undefined, { abandonParked: true, runId: 'run-stale' });
        expect((await lifecycle.loadSession(sessionId)).streamSnapshot).toMatchObject({ runId });
        await agent.cancel(sessionId, undefined, { abandonParked: true, runId });
      } else {
        await start(registry);
        const response = await fetch(`${baseUrl}/api/cancel`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId, runId, abandonParked: true }),
        });
        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toMatchObject({ message: 'Cancelled', runId });
      }
      const loaded = await withDurableSessionReplayPayload(await lifecycle.loadSession(sessionId), readService);
      expect(loaded.status).toBe('cancelled');
      expect(loaded.durableResume).toBeUndefined();
      if (scenario === 'newer') {
        expect(loaded.streamSnapshot).toMatchObject({ runId: 'run-newer', turnId: 'newer-turn' });
      } else {
        expect(loaded.streamSnapshot).toBeUndefined();
      }
    } finally {
      registry.clear();
      db.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });
  /**
   * N-FIX-SESSION-CONFLICT-RETRY-POLLS-DEAD-RUN：没有可取消目标时 message 不变，
   * 用稳定 code 区分「旧 run 已不存在」和「旧 run 还在、租约没回收」。
   */
  describe('no-target reply codes', () => {
    const noTargetFixture = (processInstanceId: string) => {
      const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'cancel-route-no-target-')));
      const db = new Database(':memory:');
      const repository = new DurableRunRepository(db);
      repository.migrate();
      const kernelFor = (instance: string) => new DurableRunKernel({
        stores: repository, ownerId: 'route-test', processInstanceId: instance, leaseDurationMs: 60_000,
      });
      const registryFor = (instance: string) => {
        const registry = new RunRegistry();
        registry.configureDurableKernel(kernelFor(instance));
        return registry;
      };
      const readService = new DurableRunReadService(resolveDurableRunRollout({}), repository);
      return { workspace, db, repository, kernelFor, registryFor, registry: registryFor(processInstanceId), readService };
    };
    const cancelSession = (sessionId: string) => fetch(`${baseUrl}/api/cancel`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, abandonParked: true }),
    });

    it('answers NO_ACTIVE_RUN when the session latest durable run already completed', async () => {
      const { workspace, db, repository, registry, readService } = noTargetFixture('finished');
      const sessionId = 'session-no-target-completed';
      try {
        const run = createAgentDurableRouteRunLifecycle({
          runRegistry: registry, sessionId, workspace, durableActivation: true,
          logger: { info() {}, warn() {}, error() {} },
        });
        const { runHandle } = await run.start();
        const { runId } = runHandle.context;
        await run.markSuccess({ finalStatus: 'completed' });
        await run.release();
        expect(await repository.get(runId)).toMatchObject({ status: 'completed' });
        expect(registry.get(runId)).toBeUndefined();
        await start(registry, readService);

        const response = await cancelSession(sessionId);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
        expect(await repository.get(runId)).toMatchObject({ status: 'completed', terminal: { status: 'completed' } });
      } finally {
        registry.clear();
        db.close();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it('answers RUN_STILL_ACTIVE and leaves the row alone while another process still holds the lease', async () => {
      const { workspace, db, repository, registry: crashed, registryFor, readService } = noTargetFixture('before-crash');
      const sessionId = 'session-no-target-leased';
      const runId = 'run-no-target-leased';
      const restarted = registryFor('after-crash');
      try {
        const startedAt = Date.now();
        await crashed.startDurable({ runId, sessionId, workspace, cwd: workspace }, startedAt);
        await crashed.checkpointNativeModelOperation({
          runId, sourceMessageId: 'message-leased', provider: 'provider', model: 'model',
          logicalOperationId: 'leased-turn', phase: 'after_model_dispatch', status: 'dispatched', now: startedAt + 10,
        });
        // 崩溃：进程没了，行还是 running，租约（60 秒）没过期，重启后的进程认领不到它。
        crashed.clear();
        await expect(restarted.recoverDurable(startedAt + 20)).resolves.toEqual([]);
        expect(restarted.hasDurableOwner(runId)).toBe(false);
        const before = await repository.get(runId);
        expect(before).toMatchObject({ status: 'running', owner: { processInstanceId: 'before-crash' } });
        await start(restarted, readService);

        const response = await cancelSession(sessionId);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ message: 'No active agent to cancel', code: 'RUN_STILL_ACTIVE' });
        expect(await repository.get(runId)).toEqual(before);
      } finally {
        crashed.clear();
        restarted.clear();
        db.close();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it('keeps polling while a newer completed child masks a leased session root', async () => {
      const { workspace, db, repository, registry: crashed, kernelFor, registryFor, readService } = noTargetFixture('before-crash');
      const restarted = registryFor('after-crash');
      const sessionId = 'session-no-target-child-mask';
      const runId = 'run-still-leased';
      const startedAt = Date.now();
      try {
        await crashed.startDurable({ runId, sessionId, workspace, cwd: workspace }, startedAt);
        const kernel = kernelFor('before-crash');
        const childRunId = 'run-completed-child';
        const child = await kernel.createNativeRun({ runId: childRunId, sessionId, parentRunId: runId, now: startedAt + 1 });
        await kernel.terminal({
          runId: childRunId, attempt: child.attempt.attempt, owner: child.owner, status: 'completed',
          now: startedAt + 2, event: { type: 'run_completed', payload: {}, recordedAt: startedAt + 2 },
        });
        crashed.clear();
        await expect(restarted.recoverDurable(startedAt + 3)).resolves.toEqual([]);
        expect(await repository.getLatestBySession(sessionId)).toMatchObject({ runId: childRunId, status: 'completed' });
        const rootBefore = await repository.get(runId);
        expect(rootBefore).toMatchObject({ status: 'running', owner: { processInstanceId: 'before-crash' } });
        await start(restarted, readService);

        const response = await cancelSession(sessionId);

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ message: 'No active agent to cancel', code: 'RUN_STILL_ACTIVE' });
        expect(await repository.get(runId)).toEqual(rootBefore);
      } finally {
        crashed.clear();
        restarted.clear();
        db.close();
        rmSync(workspace, { recursive: true, force: true });
      }
    });

    it('answers NO_ACTIVE_RUN for a session that never had a durable run', async () => {
      const { workspace, db, registry, readService } = noTargetFixture('idle');
      try {
        await start(registry, readService);

        const response = await cancelSession('session-no-target-never-ran');

        expect(response.status).toBe(200);
        await expect(response.json()).resolves.toEqual({ message: 'No active agent to cancel', code: 'NO_ACTIVE_RUN' });
      } finally {
        registry.clear();
        db.close();
        rmSync(workspace, { recursive: true, force: true });
      }
    });
  });

  // N-FIX-COMPOSER-STOP-BG-BROWSER-SUBAGENT-REDESIGN：web 主链前台 run 只在 RunRegistry，
  // 前台 idle（委派之后的常态）时 resolve() 为空——后台级联仍须发出，否则 Stop 静默无效。
  it('fires the session background cascade even when no foreground run is registered', async () => {
    const cascade = vi.spyOn(getTaskManager(), 'cancelSessionBackgroundWork').mockResolvedValue(undefined);
    try {
      await start(new RunRegistry());
      const response = await fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: 'session-idle-foreground' }),
      });

      expect(response.status).toBe(200);
      expect(cascade).toHaveBeenCalledTimes(1);
      expect(cascade).toHaveBeenCalledWith('session-idle-foreground');
    } finally {
      cascade.mockRestore();
    }
  });

  it('fires the cascade for the resolved run session when the caller only sent a runId', async () => {
    const cascade = vi.spyOn(getTaskManager(), 'cancelSessionBackgroundWork').mockResolvedValue(undefined);
    try {
      const registry = new RunRegistry();
      const handle = registry.start({ runId: 'run-cascade', sessionId: 'session-cascade', workspace: '/tmp/native-run-workspace' });
      await handle.attach({ cancel: async () => { registry.unregister(handle.context.runId, handle); } });
      await start(registry);

      const response = await fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runId: 'run-cascade' }),
      });

      expect(response.status).toBe(200);
      expect(cascade).toHaveBeenCalledWith('session-cascade');
    } finally {
      cascade.mockRestore();
    }
  });

  function backgroundLaneIsland(resolveRow: () => number, onEvent: (event: AgentEvent) => void): OrchestratorPermissionIsland {
    return new OrchestratorPermissionIsland({
      getSettings: () => ({
        permissions: { autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [], devModeAutoApprove: false },
      } as unknown as AppSettings),
      injectedPendingApprovalRepo: { insert: vi.fn(), resolve: resolveRow } as unknown as PendingApprovalRepository,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => true,
      onEvent,
    });
  }

  /** 后台子代理（带 agentId/runId 身份）把周报写到项目外：交互审批，挂在会话岛上。 */
  function askBackgroundWrite(island: OrchestratorPermissionIsland, sessionId: string, toolCallId: string) {
    return island.requestPermission({
      type: 'file_write',
      tool: 'Write',
      details: { path: '~/outside-workspace/report-A.md' },
      sessionId,
      agentId: 'subagent-bg-1',
      runId: 'bg-run-1',
      parentToolUseId: toolCallId,
      forceConfirm: true,
    });
  }

  // N-SUBAGENT-APPROVAL-BUBBLE-UP-CARD-REPRO-FU1：前台回复已收线、会话岛上只剩后台子代理的审批卡时按 Stop。
  // 先发后台 abort，再整岛收回卡（resolved:true + 台账 rejected/run cancelled）并注销岛，之后的「允许」送不到。
  it('Stop while idle withdraws the background-lane card still registered for the session', async () => {
    const sessionId = 'session-bg-card';
    const order: string[] = [];
    const cascade = vi.spyOn(getTaskManager(), 'cancelSessionBackgroundWork').mockImplementation(() => {
      order.push('background-abort');
      return Promise.resolve();
    });
    const events: AgentEvent[] = [];
    const resolveRow = vi.fn(() => 1);
    const island = backgroundLaneIsland(resolveRow, (event) => {
      if (event.type === 'permission_request' && event.data?.resolved) order.push('card-withdrawn');
      events.push(event);
    });
    const approval = askBackgroundWrite(island, sessionId, 'call-write-1');
    await vi.waitFor(() => expect(island.listPendingRequests()).toHaveLength(1));
    const [request] = island.listPendingRequests();
    registerForegroundPermissionIsland(sessionId, island);
    // 前台 run 收线（agent.ts finally 同款）：后台 lane 的卡放过，岛继续注册。
    island.drainPendingPermissions('deny', { skipBackgroundLanes: true });
    expect(listForegroundPermissionRequests().map((pending) => pending.id)).toEqual([request!.id]);

    try {
      await start(new RunRegistry());
      const response = await fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });

      expect(response.status).toBe(200);
      expect(order).toEqual(['background-abort', 'card-withdrawn']);
      await expect(approval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      expect(events).toContainEqual({ type: 'permission_request', data: { ...request, resolved: true } });
      expect(resolveRow).toHaveBeenCalledWith(expect.objectContaining({ id: request!.id, status: 'rejected', feedback: 'run cancelled' }));
      expect(listForegroundPermissionRequests()).toEqual([]);
      expect(deliverForegroundPermissionResponse(sessionId, request!.id, 'allow')).toBeUndefined();
    } finally {
      cascade.mockRestore();
    }
  });
  // r1（PR#4264 I1）：前台 run 还在收尾时按 Stop：卡照样收回，但岛不注销——注册归这条 run 自己的收线清理管。
  // 收尾期间又抛出的审批必须仍然送得到；注销了的话这张卡点了没反应，交互审批又无超时，永久挂住。
  it('Stop while a foreground run is still settling withdraws cards but keeps its island reachable', async () => {
    const sessionId = 'session-bg-card-live';
    const cascade = vi.spyOn(getTaskManager(), 'cancelSessionBackgroundWork').mockResolvedValue(undefined);
    const island = backgroundLaneIsland(vi.fn(() => 1), () => {});
    const first = askBackgroundWrite(island, sessionId, 'call-write-1');
    await vi.waitFor(() => expect(island.listPendingRequests()).toHaveLength(1));
    registerForegroundPermissionIsland(sessionId, island);
    const registry = new RunRegistry();
    const handle = registry.start({ runId: 'run-live-settling', sessionId, workspace: '/tmp/native-run-workspace' });
    // cancel 已送达但 run 还没收线（与 'returns cancel_requested when settlement times out' 同形）。
    await handle.attach({ cancel: async () => {} });

    try {
      await start(registry);
      const response = await fetch(`${baseUrl}/api/cancel`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });

      expect(response.status).toBe(202);
      await expect(first).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      const late = askBackgroundWrite(island, sessionId, 'call-write-2');
      await vi.waitFor(() => expect(island.listPendingRequests()).toHaveLength(1));
      const [lateRequest] = island.listPendingRequests();
      expect(deliverForegroundPermissionResponse(sessionId, lateRequest!.id, 'deny')).toBe('delivered');
      await expect(late).resolves.toMatchObject({ approved: false, denialSource: 'user' });
    } finally {
      cascade.mockRestore();
      unregisterForegroundPermissionIsland(sessionId, island);
    }
  });
});
