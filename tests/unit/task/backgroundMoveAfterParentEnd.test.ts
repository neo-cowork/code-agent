import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import Database from 'better-sqlite3';
import {
  getApplicationRunRegistry,
  resetApplicationRunRegistryForTests,
} from '../../../src/host/app/applicationRunRegistry';
import type { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import type { ModelResponse } from '../../../src/host/model/types';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getConfigService } from '../../../src/host/services/core/configService';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { recordApprovedRmSettlementTargets } from '../../../src/host/session/approvedRmSettlementTargets';
import { executingBackgroundPrimaryRunId } from '../../../src/host/session/backgroundSettlementHold';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { MessageDeltaAccumulator } from '../../../src/host/protocol/messageDeltaAccumulator';
import { persistTaskManagerEvent } from '../../../src/host/task/taskManagerEventPersistence';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { buildProtocolContext } from '../../../src/host/tools/dispatch/shadowAdapter';
import { BACKGROUND_TASK_CANCELLED, BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
import type { BackgroundSessionInfo } from '../../../src/shared/contract/sessionState';
import { createBackgroundRouter } from '../../../src/web/routes/background';

vi.unmock('better-sqlite3');

const h = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  approvals: undefined as PendingApprovalRepository | undefined,
}));

vi.mock('../../../src/host/services/core/databaseService', async (original) => ({
  ...(await original<typeof import('../../../src/host/services/core/databaseService')>()),
  getDatabase: () => ({
    isReady: false,
    getSession: () => null,
    appendUsageRecord: vi.fn(),
    getPendingApprovalRepo: () => h.approvals,
  }),
}));

vi.mock('../../../src/host/agent/orchestratorPermissions', async (original) => {
  const actual = await original<typeof import('../../../src/host/agent/orchestratorPermissions')>();
  return {
    ...actual,
    OrchestratorPermissionIsland: class extends actual.OrchestratorPermissionIsland {
      constructor(options: ConstructorParameters<typeof actual.OrchestratorPermissionIsland>[0]) {
        super({ ...options, injectedPendingApprovalRepo: options.injectedPendingApprovalRepo ?? h.approvals });
      }
    },
  };
});

vi.mock('../../../src/host/hooks/configParser', async (original) => ({
  ...(await original<typeof import('../../../src/host/hooks/configParser')>()),
  loadAllHooksConfig: async () => [],
}));

vi.mock('../../../src/host/services/infra/logger', async (original) => {
  const actual = await original<typeof import('../../../src/host/services/infra/logger')>();
  return {
    ...actual,
    createLogger: (tag: string) => tag === 'BackgroundSettlementHold'
      ? { info: h.info, warn: h.warn }
      : actual.createLogger(tag),
  };
});

const done: ModelResponse = { type: 'text', content: 'Temporary export files deleted.', finishReason: 'stop' };

describe('background settlement when moved to background after parent turn ends', () => {
  const background = getBackgroundTaskManager();
  let db: Database.Database;
  let registry: RunRegistry;
  let manager: TaskManager;
  let center: SessionCommandCenter;
  let sessionId: string;
  let workspace: string;
  let baseUrl: string;
  let server: ReturnType<express.Express['listen']>;
  let backgroundNotices: MockInstance<typeof notificationService.notifyTaskComplete>;
  const pendingModels: Array<(response: ModelResponse) => void> = [];

  beforeEach(async () => {
    h.info.mockClear();
    h.warn.mockClear();
    resetApplicationRunRegistryForTests();
    workspace = await mkdtemp(join(tmpdir(), 'neo-bg-move-after-parent-'));
    await writeFile(join(workspace, 'export-1.csv'), 'temp-1');
    await writeFile(join(workspace, 'export-2.csv'), 'temp-2');
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    db = new Database(':memory:');
    applySchema(db, createLogger('MoveAfterParentSchema'));
    h.approvals = new PendingApprovalRepository(db);
    sessionId = randomUUID();
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockResolvedValue({
      id: sessionId,
      title: 'Delete temporary exports',
      workingDirectory: workspace,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      todos: [],
      messageCount: 0,
    });
    vi.spyOn(sessions, 'getSessionTitle').mockReturnValue('Delete temporary exports');
    vi.spyOn(sessions, 'addMessageToSession').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    backgroundNotices = vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);

    registry = getApplicationRunRegistry();
    manager = new TaskManager();
    manager.initialize({ runRegistry: registry, configService: getConfigService(), onAgentEvent: vi.fn() });
    center = new SessionCommandCenter(manager, {
      projectTerminalResult: async () => undefined,
      wakeForegroundBrain: async () => undefined,
    });

    const app = express();
    app.use(express.json());
    app.use('/api', createBackgroundRouter({
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Background router did not bind TCP port');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    for (const finish of pendingModels.splice(0)) finish(done);
    for (const child of center?.active(sessionId) ?? []) await center.cancel(sessionId, child.id);
    center?.dispose();
    resetApplicationRunRegistryForTests();
    db?.close();
    h.approvals = undefined;
    background.moveToForeground(sessionId);
    server?.closeAllConnections();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  async function spawnChild(parentRunId: string) {
    const inference = vi.spyOn(ModelRouter.prototype, 'inference');
    const model = Promise.withResolvers<ModelResponse>();
    pendingModels.push(model.resolve);
    let entered = false;
    inference.mockImplementationOnce(() => {
      entered = true;
      return model.promise;
    }).mockResolvedValue(done);
    const result = await center.spawn({
      sessionId,
      title: 'Delete temporary export files',
      shortName: 'Delete exports',
      laneKey: randomUUID(),
      submissionKey: randomUUID(),
      prompt: 'Delete the two temporary export files.',
      workspaceScope: createWorkspaceScope('exports-project', [{
        sourceId: 'exports-root', path: workspace, role: 'primary', access: 'read_write',
      }]),
      parentRunId,
    });
    expect(result.outcome).toBe('started');
    await vi.waitFor(() => expect(entered).toBe(true), { timeout: 5000 });
    return model.resolve;
  }

  async function persistTerminalEvent(
    eventType: 'agent_complete' | 'agent_cancelled' = 'agent_complete',
    terminalError?: { message: string; code?: string },
  ) {
    const backgroundRunTerminalErrors = new Map<string, { message: string; code?: string }>();
    if (terminalError) backgroundRunTerminalErrors.set(sessionId, terminalError);
    await persistTaskManagerEvent({
      turnStateBySession: new Map(),
      backgroundPermissionOwners: new Map(),
      backgroundRunTerminalErrors,
      messageDeltaAccumulator: new MessageDeltaAccumulator(),
      primaryRunId: executingBackgroundPrimaryRunId(sessionId) ?? registry.getBySessionId(sessionId)?.context.runId,
      getRunContext: (runId) => registry.get(runId)?.context,
      isPrimaryRunActive: () => manager.getSessionState(sessionId).status === 'running' || manager.hasActivePrimaryRun(sessionId),
    }, sessionId, { type: eventType, data: null }, null, sessionId);
  }

  async function persistAgentComplete() {
    await persistTerminalEvent('agent_complete');
  }

  async function postMoveToBackground(): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${baseUrl}/api/background/move-to-background`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    });
    return { status: res.status, body: await res.json() };
  }

  async function getBackgroundRow(): Promise<BackgroundSessionInfo | undefined> {
    const res = await fetch(`${baseUrl}/api/background/tasks`);
    const payload = await res.json() as { success: boolean; data: BackgroundSessionInfo[] };
    return payload.data.find((row) => row.sessionId === sessionId);
  }

  it('holds at move time when moved after primary run ends, settles on child terminal, and skips later auxiliary wake terminal', async () => {
    const parentHandle = registry.start({ sessionId, workspace });
    const parentRunId = parentHandle.context.runId;
    const finishChild = await spawnChild(parentRunId);

    // Primary run ends while still in the foreground (not background).
    await persistAgentComplete();
    registry.unregister(parentRunId, parentHandle);
    expect(registry.hasSession(sessionId)).toBe(false);

    const logIndexBeforeMove = h.info.mock.calls.length;
    const moveRes = await postMoveToBackground();
    expect(moveRes).toMatchObject({ status: 200, body: { success: true, data: { sessionId } } });

    // Order assertion 1: HELD at move time with inFlightChildCount >= 1.
    const moveLogs = h.info.mock.calls.slice(logIndexBeforeMove);
    const heldIdx = moveLogs.findIndex(([event, meta]) => (
      event === 'BACKGROUND_SETTLEMENT_HELD'
      && meta?.sessionId === sessionId
      && meta?.runId === parentRunId
      && typeof meta?.inFlightChildCount === 'number'
      && meta.inFlightChildCount >= 1
      && typeof meta?.reason === 'string'
    ));
    expect(heldIdx).toBeGreaterThanOrEqual(0);
    expect((await getBackgroundRow())?.status).toBe('running');
    expect(backgroundNotices).not.toHaveBeenCalled();

    // Child finishes through real SessionCommandCenter -> backgroundChildSettled.
    finishChild(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((c) => c.status)).toEqual(['completed']), { timeout: 5000 });
    await vi.waitFor(async () => expect((await getBackgroundRow())?.status).toBe('completed'), { timeout: 5000 });
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), { timeout: 5000 });

    // Order assertion 2: RELEASED logged after move-time HELD.
    const logsAfterChild = h.info.mock.calls.slice(logIndexBeforeMove);
    const releasedIdx = logsAfterChild.findIndex(([event, meta]) => (
      event === 'BACKGROUND_SETTLEMENT_RELEASED'
      && meta?.sessionId === sessionId
      && meta?.runId === parentRunId
      && meta?.inFlightChildCount === 0
    ));
    expect(releasedIdx).toBeGreaterThan(heldIdx);
    expect(backgroundNotices.mock.calls[0]?.[0]).toMatchObject({ sessionId });
    expect(backgroundNotices.mock.calls[0]?.[0]?.succeeded).not.toBe(false);

    // Later auxiliary wake run (mirrors foregroundWake.ts runRegistration: 'auxiliary' -> startAuxiliary).
    const wakeHandle = registry.startAuxiliary({ sessionId, workspace });
    expect(registry.getBySessionId(sessionId)).toBeUndefined();
    await persistAgentComplete();
    registry.unregister(wakeHandle.context.runId, wakeHandle);

    // Order assertion 3: later wake terminal is a logged no-op, still exactly one notification.
    const logsAfterWake = h.info.mock.calls.slice(logIndexBeforeMove);
    const skippedIdx = logsAfterWake.findIndex(([event, meta]) => (
      event === 'BACKGROUND_SETTLEMENT_SKIPPED'
      && meta?.reason === 'stale_run'
      && meta?.sessionId === sessionId
      && meta?.runId === undefined
    ));
    expect(skippedIdx).toBeGreaterThan(releasedIdx);
    expect(backgroundNotices).toHaveBeenCalledTimes(1);
    expect((await getBackgroundRow())?.status).toBe('completed');
  });

  it('does not report success when the parent terminal outcome cannot be attributed and the auxiliary wake runs', async () => {
    const parentHandle = registry.start({ sessionId, workspace });
    const parentRunId = parentHandle.context.runId;
    const finishChild = await spawnChild(parentRunId);

    // The primary ID is unavailable when the terminal hook runs, so the move cannot know its outcome.
    registry.unregister(parentRunId, parentHandle);
    await persistAgentComplete();

    const moveRes = await postMoveToBackground();
    expect(moveRes.status).toBe(200);

    finishChild(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((c) => c.status)).toEqual(['completed']), { timeout: 5000 });

    // Auxiliary wake runs and ends with primaryRunId === undefined (H1 path).
    const wakeHandle = registry.startAuxiliary({ sessionId, workspace });
    expect(registry.getBySessionId(sessionId)).toBeUndefined();
    await persistAgentComplete();
    registry.unregister(wakeHandle.context.runId, wakeHandle);

    await vi.waitFor(async () => expect((await getBackgroundRow())?.status).toBe('failed'), { timeout: 5000 });
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(backgroundNotices).toHaveBeenCalledWith(expect.objectContaining({ sessionId, succeeded: false }), { force: true });
    expect(h.info).toHaveBeenCalledWith('BACKGROUND_SETTLEMENT_SKIPPED', expect.objectContaining({
      reason: 'stale_run',
      sessionId,
      runId: undefined,
    }));
  });

  it('settles as failed with DELETE_INCOMPLETE and no success notice when child reports leftoverPaths', async () => {
    const leftoverFile = join(workspace, 'export-1.csv');
    const parentHandle = registry.start({ sessionId, workspace });
    const parentRunId = parentHandle.context.runId;
    const finishChild = await spawnChild(parentRunId);
    const childTask = center.active(sessionId)[0];
    expect(childTask).toBeDefined();
    recordApprovedRmSettlementTargets(sessionId, childTask!.id, [leftoverFile]);

    await persistAgentComplete();
    registry.unregister(parentRunId, parentHandle);

    const logIndexBeforeMove = h.info.mock.calls.length;
    const moveRes = await postMoveToBackground();
    expect(moveRes.status).toBe(200);
    expect(h.info.mock.calls.slice(logIndexBeforeMove)).toContainEqual([
      'BACKGROUND_SETTLEMENT_HELD',
      expect.objectContaining({
        sessionId,
        runId: parentRunId,
        inFlightChildCount: 1,
        reason: expect.any(String),
      }),
    ]);

    finishChild(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((c) => c.status)).toEqual(['failed']), { timeout: 5000 });
    await vi.waitFor(async () => expect((await getBackgroundRow())?.status).toBe('failed'), { timeout: 5000 });

    const row = await getBackgroundRow();
    expect(row?.completionMessage).toBe(BACKGROUND_TASK_DELETE_INCOMPLETE);
    expect(row?.leftoverPaths).toEqual([leftoverFile]);
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(backgroundNotices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
    expect(backgroundNotices.mock.calls.some(([notice]) => notice.succeeded !== false)).toBe(false);
  });

  it('preserves parent foreground failure outcome when moved to background with an in-flight child', async () => {
    const parentHandle = registry.start({ sessionId, workspace });
    const parentRunId = parentHandle.context.runId;
    const finishChild = await spawnChild(parentRunId);

    await persistTerminalEvent('agent_complete', { message: 'Model upstream failed' });
    registry.unregister(parentRunId, parentHandle);

    const moveRes = await postMoveToBackground();
    expect(moveRes.status).toBe(200);
    expect((await getBackgroundRow())?.status).toBe('running');

    finishChild(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((c) => c.status)).toEqual(['completed']), { timeout: 5000 });
    await vi.waitFor(async () => expect((await getBackgroundRow())?.status).toBe('failed'), { timeout: 5000 });

    const row = await getBackgroundRow();
    expect(row?.completionMessage).toBe('Model upstream failed');
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), { timeout: 5000 });
    expect(backgroundNotices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false }),
      { force: true },
    );
    expect(backgroundNotices.mock.calls.some(([notice]) => notice.succeeded !== false)).toBe(false);
  });

  it('preserves parent foreground cancelled outcome when moved to background with an in-flight child', async () => {
    const parentHandle = registry.start({ sessionId, workspace });
    const parentRunId = parentHandle.context.runId;
    const finishChild = await spawnChild(parentRunId);

    await persistTerminalEvent('agent_cancelled');
    registry.unregister(parentRunId, parentHandle);

    const moveRes = await postMoveToBackground();
    expect(moveRes.status).toBe(200);
    expect((await getBackgroundRow())?.status).toBe('running');

    finishChild(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((c) => c.status)).toEqual(['completed']), { timeout: 5000 });
    await vi.waitFor(async () => expect((await getBackgroundRow())?.status).toBe('completed'), { timeout: 5000 });

    expect((await getBackgroundRow())?.completionMessage).toBe(BACKGROUND_TASK_CANCELLED);
  });

  it('holds at move time when moved after foreground terminal event before runRegistry.unregister completes', async () => {
    const parentHandle = registry.start({ sessionId, workspace });
    const parentRunId = parentHandle.context.runId;
    const finishChild = await spawnChild(parentRunId);

    // Foreground terminal hook ran, but post-turn async work (e.g. cloud sync) has not unregistered the run yet.
    await persistAgentComplete();
    expect(registry.hasSession(sessionId)).toBe(true);

    const logIndexBeforeMove = h.info.mock.calls.length;
    const moveRes = await postMoveToBackground();
    expect(moveRes.status).toBe(200);
    expect(h.info.mock.calls.slice(logIndexBeforeMove)).toContainEqual([
      'BACKGROUND_SETTLEMENT_HELD',
      expect.objectContaining({
        sessionId,
        runId: parentRunId,
        inFlightChildCount: 1,
        reason: 'moved_to_background_with_in_flight_children',
      }),
    ]);

    registry.unregister(parentRunId, parentHandle);
    finishChild(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((c) => c.status)).toEqual(['completed']), { timeout: 5000 });
    await vi.waitFor(async () => expect((await getBackgroundRow())?.status).toBe('completed'), { timeout: 5000 });
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), { timeout: 5000 });
  });

  it('preserves parentRunId through run-scoped ToolExecutor and protocol context (tests H2)', () => {
    const parentHandle = registry.start({ sessionId, workspace });
    const baseExecutor = new ToolExecutor({
      workingDirectory: workspace,
      requestPermission: async () => true,
    });
    const runExecutor = baseExecutor.forRun(parentHandle.context);
    const protoCtx = buildProtocolContext({
      runId: runExecutor.getRunContext()?.runId,
      sessionId,
      workspace,
      workingDirectory: workspace,
      legacyCtx: {
        runId: runExecutor.getRunContext()?.runId,
        workingDirectory: workspace,
        requestPermission: async () => true,
      } as unknown as Parameters<typeof buildProtocolContext>[0]['legacyCtx'],
    });
    expect(protoCtx.runId).toBe(parentHandle.context.runId);
    registry.unregister(parentHandle.context.runId, parentHandle);
  });
});
