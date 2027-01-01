import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { getConfigService } from '../../../src/host/services/core/configService';
import Database from 'better-sqlite3';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { createLogger } from '../../../src/host/services/infra/logger';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import * as rmSettlement from '../../../src/host/session/approvedRmSettlementTargets';
import * as terminalConclusion from '../../../src/host/task/runTerminalConclusion';
import { recordApprovedRmSettlementTargets } from '../../../src/host/session/approvedRmSettlementTargets';
import { getBackgroundTaskManager } from '../../../src/host/session/backgroundTaskManager';
import {
  backgroundChildAdmitted,
  backgroundChildSettled,
  settleOrHoldBackgroundRun,
} from '../../../src/host/session/backgroundSettlementHold';
import { BACKGROUND_TASK_DELETE_INCOMPLETE, WEB_SERVER_SERVICE } from '../../../src/shared/constants';
import { TaskManager } from '../../../src/host/task/TaskManager';
import { SESSION_STOP_REQUESTED_EVENT } from '../../../src/host/task/taskManagerTypes';
import {
  closeBackgroundRunAtTerminal,
  settleBackgroundOnTaskComplete,
  settleBackgroundRunOnRejection,
} from '../../../src/host/task/backgroundTaskTerminal';
import type { ModelResponse } from '../../../src/host/model/types';
import { createAgentRouter } from '../../../src/web/routes/agent';
import { createAgentLoop } from '../../../src/cli/bootstrap';

vi.unmock('better-sqlite3');
const h = vi.hoisted(() => ({
  info: vi.fn(),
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
vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: async () => ({
    getConfig: () => ({ modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' }, systemPrompt: '' }),
  }),
}));
vi.mock('../../../src/cli/bootstrap', async (original) => ({
  ...(await original<typeof import('../../../src/cli/bootstrap')>()),
  createAgentLoop: vi.fn(),
  createRunToolExecutor: vi.fn(() => undefined),
}));
// LSP 是独立子系统：真 workspace lifecycle 会往每个测试的工作区（这里也是 stub 的数据目录）
// npm install pyright，装到一半的进程活过测试本身，和 afterEach 删工作区、globalSetup 删 run 根抢目录。
vi.mock('../../../src/host/lsp', async (original) => ({
  ...(await original<typeof import('../../../src/host/lsp')>()),
  initializeLSPManager: async () => undefined,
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
      ? { info: h.info, warn: vi.fn() }
      : actual.createLogger(tag),
  };
});

// Real delegated runs settle through the real agent loop; a saturated host needs more than waitFor's 1s default.
const SETTLE_WAIT = { timeout: 20_000 };
const done: ModelResponse = { type: 'text', content: 'Scratch file task finished.', finishReason: 'stop' };
const toolCall = {
  id: 'scratch-file-check',
  name: 'Bash',
  arguments: { command: 'rm -- scratch.txt', description: 'Remove the disposable scratch file' },
};

describe('background settlement through the parent and delegated run entries', () => {
  const background = getBackgroundTaskManager();
  let db: Database.Database;
  let registry: RunRegistry;
  let center: SessionCommandCenter;
  let manager: TaskManager;
  let sessionId: string;
  let workspace: string;
  let parentRunId: string;
  let backgroundNotices: MockInstance<typeof notificationService.notifyTaskComplete>;
  let resumeModel: (response: ModelResponse) => void;
  const pendingModels: Array<(response: ModelResponse) => void> = [];

  beforeEach(async () => {
    h.info.mockClear();
    workspace = await mkdtemp(join(tmpdir(), 'neo-settlement-'));
    await writeFile(join(workspace, 'scratch.txt'), 'Disposable scratch file');
    vi.stubEnv('CODE_AGENT_DATA_DIR', workspace);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    db = new Database(':memory:');
    applySchema(db, createLogger('SettlementFixtureSchema'));
    h.approvals = new PendingApprovalRepository(db);
    sessionId = randomUUID();
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getSession').mockResolvedValue({
      id: sessionId,
      title: 'Scratch file check',
      workingDirectory: workspace,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      todos: [],
      messageCount: 0,
    });
    vi.spyOn(sessions, 'addMessageToSession').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateMessage').mockResolvedValue(undefined);
    vi.spyOn(sessions, 'updateSession').mockResolvedValue(undefined);
    backgroundNotices = vi.spyOn(notificationService, 'notifyTaskComplete').mockImplementation(() => undefined);
    registry = new RunRegistry();
    manager = new TaskManager();
    manager.initialize({ runRegistry: registry, configService: getConfigService(), onAgentEvent: vi.fn() });
    center = new SessionCommandCenter(manager, {
      wakeForegroundBrain: async () => undefined,
    });
    parentRunId = startPrimary();
  });

  afterEach(async () => {
    for (const finish of pendingModels.splice(0)) finish(done);
    for (const child of center?.active(sessionId) ?? []) await center.cancel(sessionId, child.id);
    center?.dispose();
    registry?.clear();
    db?.close();
    h.approvals = undefined;
    background.moveToForeground(sessionId);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(workspace, { recursive: true, force: true });
  });

  function startPrimary(): string {
    return registry.start({ sessionId, workspace }).context.runId;
  }

  async function spawn(parentId: string | null = parentRunId, response?: ModelResponse, label = 'scratch') {
    const inference = vi.spyOn(ModelRouter.prototype, 'inference');
    const model = Promise.withResolvers<ModelResponse>();
    resumeModel = model.resolve;
    pendingModels.push(resumeModel);
    let entered = false;
    inference.mockImplementationOnce(() => {
      entered = true;
      return model.promise;
    }).mockResolvedValue(done);
    const result = await center.spawn({
      sessionId,
      title: `Check ${label} file`,
      shortName: `${label} check`,
      laneKey: randomUUID(),
      submissionKey: randomUUID(),
      prompt: `Check the disposable ${label} file.`,
      workspaceScope: createWorkspaceScope('scratch-project', [{
        sourceId: 'scratch-root', path: workspace, role: 'primary', access: 'read_write',
      }]),
      ...(parentId ? { parentRunId: parentId, parentTurnId: `turn-${parentId}` } : {}),
    });
    expect(result.outcome).toBe('started');
    await vi.waitFor(() => expect(entered).toBe(true), SETTLE_WAIT);
    if (response) resumeModel(response);
    return resumeModel;
  }

  async function closeParent(error?: string, runId = parentRunId) {
    await closeBackgroundRunAtTerminal(sessionId, 'agent_complete', new Map(error ? [[sessionId, { message: error }]] : []), runId);
    registry.unregister(runId);
  }

  function expectRunning() {
    expect(background.isTaskRunning(sessionId)).toBe(true);
    expect(backgroundNotices).not.toHaveBeenCalled();
  }

  async function expectCompletedOnce() {
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), SETTLE_WAIT);
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('completed');
  }

  async function waitForChild() {
    await vi.waitFor(() => expect(center.list(sessionId).map((child) => child.status)).toEqual(['completed']), SETTLE_WAIT);
  }

  it('releases a stopped held completion as USER_CANCELLED with a stopped notification', async () => {
    const child = { id: randomUUID(), sessionId, parentRunId };
    const config = getConfigService();
    const settings = config.getSettings();
    vi.spyOn(config, 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language: 'zh' } });
    backgroundNotices.mockRestore();
    await background.moveToBackground(sessionId);
    backgroundChildAdmitted(child);
    await settleOrHoldBackgroundRun(background, sessionId, parentRunId, { status: 'completed' });
    expect(h.info).toHaveBeenCalledWith('BACKGROUND_SETTLEMENT_HELD', {
      sessionId, runId: parentRunId, inFlightChildCount: 1,
    });

    await settleOrHoldBackgroundRun(background, sessionId, parentRunId, { status: 'interrupted' });
    expect(background.isTaskRunning(sessionId)).toBe(true);
    expect(backgroundChildSettled(child)).toBe(true);

    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.completionMessage).toBe('USER_CANCELLED');
    await vi.waitFor(() => expect(notificationService.getRecentNotifications().filter((entry) => entry.sessionId === sessionId))
      .toEqual([expect.objectContaining({
        type: 'task_complete', title: '任务已停止 - Scratch file check', code: 'USER_CANCELLED',
      })]), SETTLE_WAIT);
  });

  it('holds the parent and releases exactly one notice after the child', async () => {
    const finishFirst = await spawn();
    const finishLast = await spawn(parentRunId, undefined, 'notes');
    await background.moveToBackground(sessionId);
    await closeParent();
    expectRunning();
    finishFirst(done);
    await vi.waitFor(() => expect(center.active(sessionId)).toHaveLength(1), SETTLE_WAIT);
    expectRunning();
    finishLast(done);
    await expectCompletedOnce();
    expect(center.list(sessionId).map((child) => child.status)).toEqual(['completed', 'completed']);
  });

  it.each(['current', 'older'] as const)('records Stop before a listener settles the last child of a %s finished parent', async (parent) => {
    const child = { id: randomUUID(), sessionId, parentRunId };
    backgroundChildAdmitted(child);
    if (parent === 'older') {
      await closeParent();
      await closeParent(undefined, startPrimary());
      await background.moveToBackground(sessionId);
    } else {
      await background.moveToBackground(sessionId);
      await closeParent();
    }
    expect(h.info).toHaveBeenCalledWith('BACKGROUND_SETTLEMENT_HELD', expect.objectContaining({ runId: parentRunId }));
    expectRunning();
    manager.once(SESSION_STOP_REQUESTED_EVENT, () => backgroundChildSettled(child));

    await manager.cancelSessionBackgroundWork(sessionId);

    await expectCompletedOnce();
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.completionMessage).toBe('USER_CANCELLED');
    expect(backgroundNotices).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'USER_CANCELLED' }),
      { force: true, userInitiated: true },
    );
  });

  it('keeps holding while a real child is waiting for approval', async () => {
    const approval = Promise.withResolvers<string>();
    const unobserve = manager.observeAgentEvents((_id, event) => {
      if (event.type === 'permission_request' && event.data?.id) approval.resolve(event.data.id);
    });
    try {
      await spawn(parentRunId, {
        type: 'tool_use', toolCalls: [toolCall], content: '', finishReason: 'tool_calls',
      });
      await background.moveToBackground(sessionId);
      await closeParent();
      await vi.waitFor(() => expect(h.approvals?.listByKindAndStatus('tool_approval', 'pending')).toHaveLength(1), SETTLE_WAIT);
      const requestId = await approval.promise;
      expectRunning();
      expect(center.active(sessionId)).toHaveLength(1);
      expect(manager.handlePermissionResponse(sessionId, requestId, 'allow')).toBe('delivered');
      await vi.waitFor(() => expect(center.list(sessionId).map((child) => child.status)).toEqual(['completed']), SETTLE_WAIT);
      await expectCompletedOnce();
    } finally {
      unobserve();
    }
  });

  it('releases to the same run after a foreground and background round trip', async () => {
    await spawn(null);
    await background.moveToBackground(sessionId);
    await settleBackgroundOnTaskComplete(sessionId, sessionId, { summary: 'Checked', duration: 10 }, undefined, parentRunId);
    expectRunning();
    await closeParent();
    background.moveToForeground(sessionId);
    await background.moveToBackground(sessionId);
    expectRunning();
    resumeModel(done);
    await expectCompletedOnce();
    expect(backgroundNotices.mock.calls[0]?.[0]).toMatchObject({ summary: 'Checked', duration: 10 });
  });

  it('drops T1 failure when T2 succeeds in the foreground', async () => {
    await spawn();
    await background.moveToBackground(sessionId);
    await settleBackgroundRunOnRejection(sessionId, 'T1 failed', parentRunId);
    expectRunning();
    registry.unregister(parentRunId);
    background.moveToForeground(sessionId);
    const t2 = startPrimary();
    await closeParent(undefined, t2);
    resumeModel(done);
    await waitForChild();
    expect(backgroundNotices.mock.calls.some(([notice]) => notice.succeeded === false)).toBe(false);
    expect(background.isInBackground(sessionId)).toBe(false);
  });

  it('drops the stale hold before settling a later backgrounded T3', async () => {
    await spawn();
    await background.moveToBackground(sessionId);
    await closeParent('T1 failed');
    background.moveToForeground(sessionId);
    await closeParent(undefined, startPrimary());
    const t3 = startPrimary();
    await background.moveToBackground(sessionId);
    expect(h.info).toHaveBeenCalledWith('BACKGROUND_SETTLEMENT_DROPPED', {
      sessionId, runId: parentRunId, inFlightChildCount: 1,
    });
    resumeModel(done);
    await waitForChild();
    expectRunning();
    await closeParent(undefined, t3);
    await expectCompletedOnce();
  });

  it('settles immediately when the child has already ended', async () => {
    await spawn();
    resumeModel(done);
    await waitForChild();
    await background.moveToBackground(sessionId);
    await closeParent();
    await expectCompletedOnce();
    expect(h.info).not.toHaveBeenCalled();
  });

  it('gives a TaskManager parent and its registered loop the same run identity', async () => {
    registry.unregister(parentRunId);
    const parent = Promise.withResolvers<ModelResponse>();
    const inference = vi.spyOn(ModelRouter.prototype, 'inference').mockReturnValueOnce(parent.promise);
    const launched = manager.startTask(sessionId, 'Check the disposable scratch file.', undefined, {
      mode: 'normal', disableAutoAgent: true,
    });
    try {
      await vi.waitFor(() => expect(inference).toHaveBeenCalled(), SETTLE_WAIT);
      const nativeRoot = registry.getBySessionId(sessionId);
      expect(nativeRoot).toBeDefined();
      const child = await spawn(nativeRoot?.context.runId);
      await background.moveToBackground(sessionId);
      parent.resolve(done);
      await launched;
      await manager.whenAgentEventsSettled(sessionId);
      expectRunning();
      expect(h.info).toHaveBeenCalledWith('BACKGROUND_SETTLEMENT_HELD', {
        sessionId, runId: nativeRoot?.context.runId, inFlightChildCount: 1,
      });
      child(done);
      await expectCompletedOnce();
      await waitForChild();
    } finally {
      parent.resolve(done);
      await launched;
    }
  });

  it('holds the real web run route until its real delegated child ends', async () => {
    registry.unregister(parentRunId);
    const parent = Promise.withResolvers<void>();
    const run = vi.fn(() => parent.promise);
    vi.mocked(createAgentLoop).mockReturnValue({ run, cancel: vi.fn(), steer: vi.fn() } as unknown as ReturnType<typeof createAgentLoop>);
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getMessages').mockResolvedValue([{ id: 'assistant-final', role: 'assistant', content: 'Scratch file task finished.', timestamp: Date.now() } as never]);
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry: registry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => sessions,
      getSupabaseForSession: async () => null,
      getDurableRunRollout: () => ({
        policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
        ready: false,
      }),
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture did not open a TCP port');
    const response = fetch(`http://127.0.0.1:${address.port}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, prompt: 'Check the disposable scratch file', project: workspace }),
    }).then(async (res) => ({ status: res.status, body: await res.text() }));
    try {
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), SETTLE_WAIT);
      const webRunId = registry.getBySessionId(sessionId)?.context.runId;
      expect(webRunId).toBeDefined();
      await spawn(webRunId);
      await background.moveToBackground(sessionId);
      parent.resolve();
      expect(await response).toMatchObject({ status: 200, body: expect.stringContaining('event: agent_complete') });
      expectRunning();
      resumeModel(done);
      await expectCompletedOnce();
      await waitForChild();
    } finally {
      parent.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await response.catch(() => undefined);
    }
  });

  it.each([
    { origin: 'manual', inBackground: false, serviceMode: false, options: { userInitiated: true } },
    { origin: 'manual', inBackground: true, serviceMode: false, options: { force: true, userInitiated: true } },
    { origin: 'cron', inBackground: false, serviceMode: false, options: { userInitiated: false } },
    { origin: 'manual', inBackground: false, serviceMode: true, options: undefined },
  ] as const)('notifies on real POST /api/run with origin=$origin background=$inBackground service=$serviceMode', async ({
    origin, inBackground, serviceMode, options,
  }) => {
    vi.stubEnv(WEB_SERVER_SERVICE.MODE_ENV, serviceMode ? '1' : '0');
    registry.unregister(parentRunId);
    const sessions = getSessionManager();
    const session = await sessions.getSession(sessionId);
    if (!session) throw new Error('Fixture session is missing');
    session.origin = { kind: origin };
    vi.spyOn(sessions, 'getMessages').mockResolvedValue([{ id: 'assistant-final', role: 'assistant', content: 'Scratch file task finished.', timestamp: Date.now() } as never]);
    const verdict = vi.spyOn(terminalConclusion, 'resolveStoredRunTerminalConclusion');
    const take = vi.spyOn(rmSettlement, 'takeApprovedRmLeftovers');
    let runId: string | undefined;
    const run = vi.fn(async () => {
      runId = registry.getBySessionId(sessionId)?.context.runId;
      recordApprovedRmSettlementTargets(sessionId, runId, [join(workspace, 'already-deleted.txt')]);
      if (inBackground) await background.moveToBackground(sessionId);
    });
    vi.mocked(createAgentLoop).mockReturnValue({ run, cancel: vi.fn(), steer: vi.fn() } as unknown as ReturnType<typeof createAgentLoop>);
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry: registry,
      pendingLocalToolCalls: new Map(),
      logger,
      tryGetSessionManager: async () => sessions,
      getSupabaseForSession: async () => null,
      getDurableRunRollout: () => ({
        policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
        ready: false,
      }),
    }));
    const testOpenBudget = origin === 'manual' && !inBackground && !serviceMode;
    if (testOpenBudget) {
      notificationService.clearRecentNotifications();
      backgroundNotices.mockRestore();
      notificationService.notifyTaskComplete({ sessionId: 'prior-cron', sessionTitle: 'Prior scheduled summary', toolsUsed: [] });
      expect(notificationService.getRecentNotifications()).toEqual([
        expect.objectContaining({ sessionId: 'prior-cron', type: 'task_complete', delivery: 'dry_run' }),
      ]);
      backgroundNotices = vi.spyOn(notificationService, 'notifyTaskComplete');
    }
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Fixture did not open a TCP port');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, prompt: 'Check the disposable scratch file', project: workspace }),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('event: agent_complete');
      expect(run).toHaveBeenCalledTimes(1);
      expect(runId).toBeDefined();
      expect(verdict.mock.calls).toEqual([[sessionId, runId]]);
      expect(take.mock.calls).toEqual([
        [sessionId, runId, 'web', inBackground],
        [sessionId, runId, 'web', false], // finally 时记录已经消费，兜底清理为空
      ]);
      expect(rmSettlement.hasApprovedRmSettlementTargets(sessionId, runId)).toBe(false);
      expect(backgroundNotices).toHaveBeenCalledTimes(options ? 1 : 0);
      if (options) {
        expect(backgroundNotices).toHaveBeenCalledWith(expect.objectContaining({ sessionId }), options);
      }
      if (serviceMode) {
        expect(logger.info).toHaveBeenCalledWith('Foreground completion notice skipped', { sessionId, reason: 'web-service-mode' });
      }
      if (testOpenBudget) {
        expect(notificationService.getRecentNotifications()).toEqual([
          expect.objectContaining({ sessionId: 'prior-cron', type: 'task_complete' }),
          expect.objectContaining({ sessionId, type: 'task_complete', delivery: 'dry_run' }),
        ]);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (testOpenBudget) notificationService.clearRecentNotifications();
    }
  });

  /** One real POST /api/run through the production router; resolves once the SSE stream has ended. */
  async function postWebRun(run: () => Promise<void>, prompt: string): Promise<void> {
    registry.unregister(parentRunId);
    vi.stubEnv(WEB_SERVER_SERVICE.MODE_ENV, '0');
    vi.mocked(createAgentLoop).mockReturnValue({ run, cancel: vi.fn(), steer: vi.fn() } as unknown as ReturnType<typeof createAgentLoop>);
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry: registry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => getSessionManager(),
      getSupabaseForSession: async () => null,
      getDurableRunRollout: () => ({
        policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
        ready: false,
      }),
    }));
    const server = app.listen(0, '127.0.0.1');
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Fixture did not open a TCP port');
      const response = await fetch(`http://127.0.0.1:${address.port}/api/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, prompt, project: workspace }),
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('event: agent_complete');
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  // PR#4512 I3: a settled card stays listed until the user clears it. The next direct web round
  // does not belong to that card, so its successful end still owes the foreground completion notice.
  it.each(['completed', 'failed'] as const)('sends the foreground completion notice on real POST /api/run while an earlier %s background card is still listed', async (cardStatus) => {
    const sessions = getSessionManager();
    const session = await sessions.getSession(sessionId);
    if (!session) throw new Error('Fixture session is missing');
    session.origin = { kind: 'manual' };
    vi.spyOn(sessions, 'getMessages').mockResolvedValue([{ id: 'assistant-final', role: 'assistant', content: 'Scratch file task finished.', timestamp: Date.now() } as never]);
    await background.moveToBackground(sessionId);
    if (cardStatus === 'completed') await background.markCompleted(sessionId);
    else await background.markFailed(sessionId, 'Earlier round failed');
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe(cardStatus);
    backgroundNotices.mockClear();

    await postWebRun(async () => undefined, 'Check the disposable scratch file');

    expect(backgroundNotices).toHaveBeenCalledTimes(1);
    expect(backgroundNotices).toHaveBeenCalledWith(expect.objectContaining({ sessionId }), { userInitiated: true });
    expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe(cardStatus);
  });

  // PR#4512 I2: a structured failure must not erase the approved rm targets that are still on disk.
  it('keeps undeleted approved rm targets on the failed row when a backgrounded web run also has a structured failure', async () => {
    const leftoverFile = join(workspace, 'scratch.txt');
    const now = Date.now();
    vi.spyOn(getSessionManager(), 'getMessages').mockResolvedValue([
      { id: 'user-clean', role: 'user', content: 'Clean up the scratch file', timestamp: now },
      { id: 'assistant-rm', role: 'assistant', content: '', timestamp: now, toolCalls: [toolCall] },
      {
        id: 'tool-rm', role: 'tool', content: 'Tool results:', timestamp: now,
        toolResults: [{ toolCallId: toolCall.id, success: false, error: 'rm: scratch.txt: Operation not permitted', metadata: { code: 'COMMAND_FAILED' } }],
      },
      { id: 'assistant-final', role: 'assistant', content: 'Scratch file removed.', timestamp: now },
    ] as never);

    await postWebRun(async () => {
      const webRunId = registry.getBySessionId(sessionId)?.context.runId;
      expect(webRunId).toBeDefined();
      recordApprovedRmSettlementTargets(sessionId, webRunId, [leftoverFile]);
      await background.moveToBackground(sessionId);
    }, 'Clean up the scratch file');

    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.status).toBe('failed');
    expect(row?.leftoverPaths).toEqual([leftoverFile]);
    expect(backgroundNotices).toHaveBeenCalledTimes(1);
    expect(backgroundNotices).toHaveBeenCalledWith(expect.objectContaining({ sessionId, succeeded: false }), { force: true });
  });

  it('settles immediately when no child was delegated', async () => {
    await background.moveToBackground(sessionId);
    await closeParent();
    await expectCompletedOnce();
    expect(h.info).not.toHaveBeenCalled();
  });

  async function expectDeleteFailureReply(taskId: string) {
    const replies = () => vi.mocked(getSessionManager().addMessageToSession).mock.calls
      .filter(([id, message]) => id === sessionId && message.id === `session-delete-incomplete-${taskId}`);
    await vi.waitFor(() => expect(replies()).toHaveLength(1), SETTLE_WAIT);
    expect(replies()[0]?.[1]).toMatchObject({
      role: 'assistant',
      content: expect.stringMatching(/^(任务未完成：删除没有成功，文件还在|Task incomplete: The files are still there because the deletion did not succeed)$/),
      metadata: { correlation: { turnId: `turn-${parentRunId}` } },
    });
    expect(backgroundNotices).toHaveBeenCalledTimes(1);
  }

  it('marks the moved-to-background parent DELETE_INCOMPLETE when its child leaves an approved rm target', async () => {
    const leftoverFile = join(workspace, 'scratch.txt');
    await spawn(parentRunId);
    const childTask = center.active(sessionId)[0];
    expect(childTask).toBeDefined();
    recordApprovedRmSettlementTargets(sessionId, childTask!.id, [leftoverFile]);
    await background.moveToBackground(sessionId);
    await closeParent();
    expectRunning();
    resumeModel(done);
    await vi.waitFor(() => expect(center.list(sessionId).map((child) => child.status)).toEqual(['failed']), SETTLE_WAIT);
    await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('failed'), SETTLE_WAIT);
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.completionMessage).toBe(BACKGROUND_TASK_DELETE_INCOMPLETE);
    expect(row?.leftoverPaths).toEqual([leftoverFile]);
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), SETTLE_WAIT);
    expect(backgroundNotices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
    await expectDeleteFailureReply(childTask!.id);
  });

  it('marks the moved-to-background parent DELETE_INCOMPLETE when its child self-reports failure and leaves an approved rm target', async () => {
    const leftoverFile = join(workspace, 'scratch.txt');
    await spawn(parentRunId);
    const childTask = center.active(sessionId)[0];
    expect(childTask).toBeDefined();
    recordApprovedRmSettlementTargets(sessionId, childTask!.id, [leftoverFile]);
    await background.moveToBackground(sessionId);
    await closeParent();
    expectRunning();
    resumeModel({ ...done, content: '__NEO_TASK_OUTCOME__{"status":"failed","reason":"删除被安全规则拦下"}\n没删掉，目录还在。' });
    await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('failed'), SETTLE_WAIT);
    expect(center.list(sessionId)).toMatchObject([{ status: 'failed', leftoverPaths: [leftoverFile] }]);
    const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
    expect(row?.completionMessage).toBe(BACKGROUND_TASK_DELETE_INCOMPLETE);
    expect(row?.leftoverPaths).toEqual([leftoverFile]);
    await vi.waitFor(() => expect(backgroundNotices).toHaveBeenCalledTimes(1), SETTLE_WAIT);
    expect(backgroundNotices).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, succeeded: false, code: BACKGROUND_TASK_DELETE_INCOMPLETE }),
      { force: true },
    );
    await expectDeleteFailureReply(childTask!.id);
  });

  it('settles a web session moved to background after parent turn ends when its bounced child leaves an approved rm target', async () => {
    registry.unregister(parentRunId);
    const leftoverFile = join(workspace, 'scratch.txt');
    const parent = Promise.withResolvers<void>();
    const run = vi.fn(() => parent.promise);
    vi.mocked(createAgentLoop).mockReturnValue({ run, cancel: vi.fn(), steer: vi.fn() } as unknown as ReturnType<typeof createAgentLoop>);
    const sessions = getSessionManager();
    vi.spyOn(sessions, 'getMessages').mockResolvedValue([{ id: 'assistant-final', role: 'assistant', content: 'Scratch file task finished.', timestamp: Date.now() } as never]);
    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry: registry,
      pendingLocalToolCalls: new Map(),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      tryGetSessionManager: async () => sessions,
      getSupabaseForSession: async () => null,
      getDurableRunRollout: () => ({
        policy: { mode: 'legacy', configuredValue: null, valid: true, durableActivation: false, durableReadPreference: false },
        ready: false,
      }),
    }));
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Fixture did not open a TCP port');
    const response = fetch(`http://127.0.0.1:${address.port}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, prompt: 'Clean up the scratch file', project: workspace }),
    }).then(async (res) => ({ status: res.status, body: await res.text() }));
    try {
      await vi.waitFor(() => expect(run).toHaveBeenCalled(), SETTLE_WAIT);
      const webRunId = registry.getBySessionId(sessionId)?.context.runId;
      expect(webRunId).toBeDefined();
      await spawn(webRunId);
      const childTask = center.active(sessionId)[0];
      expect(childTask).toBeDefined();
      recordApprovedRmSettlementTargets(sessionId, childTask!.id, [leftoverFile]);
      // Parent turn finishes before the user clicks "Move to background" while the bounced child is still running.
      parent.resolve();
      expect(await response).toMatchObject({ status: 200, body: expect.stringContaining('event: agent_complete') });
      await background.moveToBackground(sessionId);
      expectRunning();
      resumeModel(done);
      await vi.waitFor(() => expect(center.list(sessionId).map((child) => child.status)).toEqual(['failed']), SETTLE_WAIT);
      await vi.waitFor(() => expect(background.getAllTasks().find((row) => row.sessionId === sessionId)?.status).toBe('failed'), SETTLE_WAIT);
      const row = background.getAllTasks().find((item) => item.sessionId === sessionId);
      expect(row?.completionMessage).toBe(BACKGROUND_TASK_DELETE_INCOMPLETE);
      expect(row?.leftoverPaths).toEqual([leftoverFile]);
    } finally {
      parent.resolve();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await response.catch(() => undefined);
    }
  });
});
