// ============================================================================
// Route-level & multi-island acceptance tests for
// N-FIX-BG-APPROVAL-CANCELLED-ON-FOLLOWUP-MSG (验收②, 验收③, 验收⑤)
// ============================================================================

import express from 'express';
import http from 'http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRouter } from '../../../src/web/routes/agent';
import {
  deliverForegroundPermissionResponse,
  drainForegroundPermissionIsland,
  hasPendingForegroundPermission,
  listForegroundPermissionRequests,
  registerForegroundPermissionIsland,
  reregisterForegroundPermissionIsland,
} from '../../../src/web/foregroundPermissionRegistry';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { getTaskManager, resetTaskManager, type TaskManager } from '../../../src/host/task/TaskManager';
import type { TaskManagerEvent } from '../../../src/host/task/taskManagerTypes';
import { clearSteerSupersede } from '../../../src/host/agent/steerSupersedeRegistry';
import { getSpawnGuard, resetSpawnGuard } from '../../../src/host/agent/spawnGuard';
import { resetSessionCommandCenterForTest } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { executeCancelTask, executeDelegateTask } from '../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { executeCloseAgent } from '../../../src/host/tools/modules/multiagent/closeAgent';
import type { ToolContext } from '../../../src/host/protocol/tools';
import type { ToolContext as ExecutorToolContext } from '../../../src/host/tools/types';
import { buildCanUseToolFromLegacy } from '../../../src/host/tools/dispatch/shadowAdapter';
import { observeWorkflowChildApprovals } from '../../../src/host/agent/workflowToolApprovals';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { overrideBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { QueuedInputRepository } from '../../../src/host/services/core/repositories/QueuedInputRepository';
import { inMemorySessionsProjection, sessionMessagesProjection } from '../../../src/web/helpers/webSessionStore';
import type { Message } from '../../../src/shared/contract';

const mockRun = vi.fn();
const mockCancel = vi.fn();
const mockSteer = vi.fn();
const mockCreateAgentLoop = vi.fn();
const mockCreateRunToolExecutor = vi.fn((..._args: unknown[]) => ({ execute: vi.fn() }));
const mockBroadcastSSE = vi.hoisted(() => vi.fn());

const baseSettings = vi.hoisted(() => ({
  permissions: {
    autoApprove: { read: true, write: false, execute: false, network: false },
    devModeAutoApprove: false,
  },
  models: { default: 'openai', providers: {}, routing: {} },
  ui: { language: 'zh' },
}));

const configServiceMocks = vi.hoisted(() => ({
  onSettingsUpdated: vi.fn(),
  getSettings: vi.fn(() => baseSettings),
  isDevModeAutoApproveEnabled: vi.fn(() => false),
  getApiKey: vi.fn(() => 'mock-key'),
}));

const mockDb = vi.hoisted(() => ({
  getDb: vi.fn(() => ({})),
  getSession: vi.fn(() => ({ id: 'session-followup', title: 'Followup' })),
  createSessionWithId: vi.fn(),
  updateSession: vi.fn(),
  addMessage: vi.fn(),
  updateMessage: vi.fn(),
  getMessages: vi.fn(() => []),
  getRecentMessages: vi.fn((): Message[] => []),
  getTodos: vi.fn(() => []),
  listRecordedWorkingDirectories: vi.fn(() => []),
  getSessionForkLineage: vi.fn(() => null),
  getSessionForkContextSource: vi.fn(() => null),
  getSessionForkContextHandoff: vi.fn(() => null),
}));

vi.mock('../../../src/host/model/quickModel', () => ({ isQuickModelAvailable: () => false, quickTask: vi.fn(async () => ({ success: false })) }));
vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async () => ({
    getConfig: () => ({
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.5-pro', apiKey: 'mock-key' },
      systemPrompt: '',
    }),
  })),
}));
vi.mock('../../../src/cli/bootstrap', () => ({
  createAgentLoop: (...args: unknown[]) => mockCreateAgentLoop(...args),
  createRunToolExecutor: (...args: unknown[]) => mockCreateRunToolExecutor(...args),
  getToolExecutor: vi.fn(() => undefined),
}));
vi.mock('../../../src/host/services/core/configService', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/core/configService')>(
    '../../../src/host/services/core/configService',
  );
  return { ...actual, getConfigService: () => configServiceMocks };
});
vi.mock('../../../src/web/helpers/sse', async () => {
  const actual = await vi.importActual<typeof import('../../../src/web/helpers/sse')>(
    '../../../src/web/helpers/sse',
  );
  return { ...actual, broadcastSSE: mockBroadcastSSE };
});
vi.mock('../../../src/host/services/core/databaseService', () => ({ getDatabase: () => mockDb }));
vi.mock('../../../src/host/session/modelSessionState', () => ({ getModelSessionState: () => ({ getOverride: () => null }) }));
vi.mock('../../../src/host/session/modelOverridePersistence', () => ({ rehydrateModelOverrideFromSession: () => null }));
vi.mock('../../../src/host/task/backgroundTaskLedger', () => ({
  getBackgroundTaskLedger: () => ({ upsertTask: vi.fn(), appendEvent: vi.fn(), queueNotification: vi.fn() }),
}));
vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({
    getWorkspaceScope: vi.fn(),
    getProjectForWorkspace: vi.fn(),
    findProjectForWorkspace: vi.fn(),
  }),
}));
vi.spyOn(QueuedInputRepository.prototype, 'enqueue').mockImplementation(() => undefined);

async function waitForCondition(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for condition');
}

function toolCtx(sessionId: string): ToolContext {
  return {
    sessionId,
    workingDir: '/tmp/followup',
    abortSignal: new AbortController().signal,
    emit: () => undefined,
    logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
  };
}
const permitAll = async () => ({ allow: true as const });

/** Registers a sub-agent with the host the way spawn_agent does and returns the identity its cards carry. */
function subAgent(sessionId: string, agentId: string, background = true): { agentId: string; runId: string } {
  getSpawnGuard().register(agentId, 'explore', 'Tidy the drafts', new Promise(() => {}), new AbortController(), { treeId: sessionId, background });
  return { agentId, runId: `run-${agentId}` };
}

/** A confirmation raised from inside a tool of the main turn, forwarded by the real protocol adapter. It carries that turn's runId. */
function askFromInsideForegroundTool(sessionId: string, ask: OrchestratorPermissionIsland['requestPermission']) {
  const context = {
    sessionId, runId: 'run-main-turn', workingDirectory: '/tmp/followup',
    requestPermission: async (request: Parameters<typeof ask>[0]) => (await ask(request)).approved,
  } as unknown as ExecutorToolContext;
  return buildCanUseToolFromLegacy(context, 'github_pr')('github_pr', { action: 'merge', pr: 42 }, 'dangerous: merge pull request #42');
}

/** The main chat's own orchestrator, alive between turns the way TaskManager keeps it on the desktop. */
function makeIdleDesktopChat(sessionId: string) {
  const manager = getTaskManager();
  const chat = new AgentOrchestrator({ configService: configServiceMocks as never, hasApprovalUi: () => true, onEvent: () => {} });
  chat.setSessionId(sessionId);
  vi.spyOn(chat as unknown as { runNormalMode: () => Promise<void> }, 'runNormalMode').mockResolvedValue(undefined);
  vi.spyOn(manager, 'startTask').mockImplementation(async (_sessionId, message, attachments, options, metadata, clientMessageId) => {
    await chat.sendMessage(message, attachments, options, metadata, clientMessageId);
  });
  const helper = subAgent(sessionId, 'helper-desktop-1');
  const askAsHelper = () => chat.requestInteractiveToolPermission({
    type: 'command', tool: 'Bash', sessionId, ...helper,
    forceConfirm: true, details: { command: 'rm old.md' },
  });
  return { chat, askAsHelper };
}

/**
 * A background run started through a production entry point: TaskManager builds the orchestrator, registers the run,
 * emits its lifecycle events and releases it. Only the model loop is a stand-in. It stays open until it is cancelled
 * or the test ends it, the way a real loop does while one of its tools waits for approval.
 */
async function startWaitingBackgroundRun(sessionId: string, start: (manager: TaskManager) => Promise<unknown>) {
  const manager = getTaskManager();
  manager.initialize({ configService: configServiceMocks as never, onAgentEvent: () => {} });
  const lifecycle: TaskManagerEvent[] = [];
  manager.on('event', (event: TaskManagerEvent) => lifecycle.push(event));

  let endLoop!: () => void;
  const loop = new Promise<void>((resolve) => { endLoop = resolve; });
  let orchestrator: AgentOrchestrator | undefined;
  let statusWhenLoopStopped: string | undefined;
  const modelLoop = vi.spyOn(AgentOrchestrator.prototype as unknown as { runNormalMode: () => Promise<void> }, 'runNormalMode')
    .mockImplementation(async function standInLoop(this: unknown) {
      const owner = this as AgentOrchestrator;
      orchestrator = owner;
      const cancel = async () => {
        statusWhenLoopStopped = manager.getBackgroundTaskState(taskIdOf(lifecycle))?.status;
        endLoop();
      };
      Object.assign(owner, { agentLoop: { cancel }, activeRunPromise: loop });
      await loop;
      Object.assign(owner, { agentLoop: null, activeRunPromise: null });
    });
  void start(manager);
  try {
    await waitForCondition(() => orchestrator !== undefined);
  } finally {
    modelLoop.mockRestore();
  }
  const run = orchestrator!;
  const taskId = taskIdOf(lifecycle);

  const askApproval = (command = 'rm 旧草稿1.md') => run.requestInteractiveToolPermission({
    type: 'command',
    tool: 'Bash',
    sessionId,
    parentToolUseId: `call-${taskId}`,
    forceConfirm: true,
    details: { command },
  });
  // The run becomes the card's owner when the event is persisted, just after the card is sent out; a user clicks later than that.
  const cardClickable = () => waitForCondition(() => run.getPendingPermissionRequests()
    .some((req) => (manager as unknown as { backgroundPermissionOwners: Map<string, string> }).backgroundPermissionOwners.get(req.id) === taskId));
  const released = () => waitForCondition(() => manager.getBackgroundTaskState(taskId) === undefined);

  return {
    taskId,
    orchestrator: run,
    askApproval,
    cardClickable,
    released,
    /** How the run ended, as TaskManager announced it. */
    endings: () => lifecycle.filter((event) => event.type !== 'task_started' && (event.data as { taskId?: string })?.taskId === taskId),
    statusWhenLoopStopped: () => statusWhenLoopStopped,
    cleanup: async () => {
      run.getPendingPermissionRequests().forEach((req) => run.cancelInteractiveToolPermission(req.id));
      endLoop();
      await released();
    },
  };
}

function taskIdOf(lifecycle: TaskManagerEvent[]): string {
  const started = lifecycle.find((event) => event.type === 'task_started');
  return (started?.data as { taskId: string }).taskId;
}

const makeRealBackgroundRun = (sessionId: string, taskId: string) => startWaitingBackgroundRun(
  sessionId,
  (manager) => manager.startBackgroundTask(taskId, sessionId, 'Delete the old draft', undefined, { mode: 'normal' }, undefined, undefined, 'Delete old draft'),
);

describe('Background approvals survive ordinary follow-ups and supplement steers (验收②, 验收③, 验收⑤)', () => {
  let server: http.Server;
  let baseUrl: string;
  let restoreUiProbe: () => void;
  let capturedPermissions: Array<OrchestratorPermissionIsland['requestPermission']> = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    resetTaskManager();
    resetSpawnGuard();
    inMemorySessionsProjection.clear();
    sessionMessagesProjection.clear();
    capturedPermissions = [];
    restoreUiProbe = overrideBrowserWindowInteractionProbe(() => true);

    mockRun.mockResolvedValue(undefined);
    mockCancel.mockResolvedValue(undefined);
    mockSteer.mockResolvedValue(undefined);
    mockCreateRunToolExecutor.mockImplementation((...args: unknown[]) => {
      capturedPermissions.push(args[2] as OrchestratorPermissionIsland['requestPermission']);
      return { execute: vi.fn() };
    });
    mockCreateAgentLoop.mockImplementation(() => ({
      run: (...args: unknown[]) => mockRun(...args),
      cancel: (...args: unknown[]) => mockCancel(...args),
      pause: vi.fn(),
      resume: vi.fn(),
      steer: (...args: unknown[]) => mockSteer(...args),
      getToolExecutor: vi.fn(),
    }));

    const app = express();
    app.use(express.json());
    const runRegistry = new RunRegistry();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const testRunKernel = {
      createRun: vi.fn(async (input: { runId: string; sessionId: string; engine: { kind: string }; now: number }) => {
        const owner = { ownerId: 'test', processInstanceId: 'test-process', epoch: 1, leaseExpiresAt: input.now + 60_000 };
        return {
          owner,
          attempt: { runId: input.runId, attempt: 1, processInstanceId: 'test-process', ownerId: 'test', ownerEpoch: 1, status: 'active' as const, startedAt: input.now },
          envelope: { schemaVersion: 1 as const, runId: input.runId, sessionId: input.sessionId, engine: input.engine, status: 'running' as const, attempt: 1, cursor: { nextEventSeq: 1, checkpointSeq: 0 }, owner, pendingOperations: [], childRuns: [], createdAt: input.now, updatedAt: input.now },
        };
      }),
      createNativeRun: vi.fn(async (input: { runId: string; sessionId: string; now: number }) => {
        const owner = { ownerId: 'test', processInstanceId: 'test-process', epoch: 1, leaseExpiresAt: input.now + 60_000 };
        return {
          owner,
          attempt: { runId: input.runId, attempt: 1, processInstanceId: 'test-process', ownerId: 'test', ownerEpoch: 1, status: 'active' as const, startedAt: input.now },
          envelope: { schemaVersion: 1 as const, runId: input.runId, sessionId: input.sessionId, engine: { kind: 'native' as const }, status: 'running' as const, attempt: 1, cursor: { nextEventSeq: 1, checkpointSeq: 0 }, owner, createdAt: input.now, updatedAt: input.now },
        };
      }),
      heartbeat: vi.fn(async (_runId: string, owner: unknown) => owner),
      checkpoint: vi.fn(async (input: { runId: string; attempt: number; status: string; events?: unknown[]; engineCursor?: unknown; state?: unknown; now: number }) => ({
        runId: input.runId,
        checkpointSeq: 1,
        attempt: input.attempt,
        eventSeq: input.events?.length ?? 0,
        status: input.status,
        cursor: { nextEventSeq: 2, checkpointSeq: 1, engineCursor: input.engineCursor },
        state: input.state,
        checksum: 'test-checksum',
        createdAt: input.now,
      })),
      terminal: vi.fn(async () => ({})),
      release: vi.fn(async () => true),
      recoverOnStartup: vi.fn(async () => []),
      prepareOperation: vi.fn((input: { runId: string; operationId: string; attempt: number; kind: string; now: number }) => ({
        runId: input.runId,
        operationId: input.operationId,
        attempt: input.attempt,
        kind: input.kind,
        status: 'prepared' as const,
        idempotencyKey: `stable:${input.runId}:${input.operationId}`,
        sideEffect: true,
        preparedAt: input.now,
        updatedAt: input.now,
      })),
      prepareToolOperation: vi.fn(),
    };
    runRegistry.configureDurableKernel(testRunKernel as never);
    const cloudRunLedgerStub = {
      admit: vi.fn((input: { sessionId: string }) => ({
        record: { runId: 'cloud-run-stub', sessionId: input.sessionId, state: 'running' },
        duplicate: false,
        position: null,
      })),
      bindExecutionRunId: vi.fn(),
      getRun: vi.fn(() => null),
      onTransition: vi.fn(),
      setPromotionEligibility: vi.fn(),
      refreshQueueProjection: vi.fn(),
    };
    app.use('/api', createAgentRouter({
      runRegistry,
      pendingLocalToolCalls: new Map(),
      logger: logger as never,
      tryGetSessionManager: async () => null,
      tryGetCLISessionManager: async () => null,
      getSupabaseForSession: async () => null,
      getCloudRunLedger: () => cloudRunLedgerStub as never,
    } as never));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    restoreUiProbe();
    resetTaskManager();
    resetSpawnGuard();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const post = (endpoint: string, body: Record<string, unknown>, signal?: AbortSignal) =>
    fetch(`${baseUrl}/api/${endpoint}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });

  // ── 验收②: delegate_task background task with real TaskManager ─────────

  it('验收②a: plain /api/run leaves waiting background task running, keeps requestId listed, and delivers Allow', async () => {
    const sessionId = 'ac2-plain-run';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-plain');
    try {
      const approval = bg.askApproval();
      await bg.cardClickable();
      const before = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId)!;

      const res = await post('run', { sessionId, prompt: '查一下刚才后台任务的进度，不要取消任务' });
      const bodyText = await res.text();
      expect(res.status, bodyText).toBe(200);

      expect(getTaskManager().getBackgroundTaskState('task-bg-plain')?.status).toBe('running');
      const after = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId);
      expect(after?.id).toBe(before.id);

      expect(getTaskManager().handlePermissionResponse(sessionId, before.id, 'allow')).toBe('delivered');
      await expect(approval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    } finally {
      await bg.cleanup();
      clearSteerSupersede(sessionId);
    }
  });

  it('验收②b: /api/interrupt with mode=supplement on a LIVE turn supersedes only main-turn card and keeps background task + card clickable', async () => {
    const sessionId = 'ac2-interrupt-live-supplement';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-live-supp');
    let finishLiveRun!: () => void;
    mockRun.mockImplementationOnce(() => new Promise<void>((resolve) => { finishLiveRun = resolve; }));
    const controller = new AbortController();
    try {
      const bgApproval = bg.askApproval();
      await bg.cardClickable();
      const bgReq = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId)!;

      const liveRes = await post('run', { sessionId, prompt: '回答我一个问题' }, controller.signal);
      expect(liveRes.status).toBe(200);
      await waitForCondition(() => capturedPermissions.length === 1);

      // Main turn opens its own interactive approval card
      const mainAsk = capturedPermissions[0];
      const mainApproval = mainAsk({
        type: 'command', tool: 'Bash', sessionId, parentToolUseId: 'main-cmd-1', forceConfirm: true,
        details: { command: 'echo main' },
      });
      await waitForCondition(() => listForegroundPermissionRequests().some((r) => r.sessionId === sessionId));

      const interrupted = await post('interrupt', {
        sessionId,
        content: '顺便问一下进度',
        context: { runtimeInput: { mode: 'supplement' } },
      });
      expect(interrupted.status).toBe(200);
      expect(await interrupted.json()).toEqual({ success: true, data: { outcome: 'steered' } });

      // Main turn's own card keeps today's behaviour (superseded)
      await expect(mainApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

      // Background task and its card are untouched and still clickable
      expect(getTaskManager().getBackgroundTaskState('task-bg-live-supp')?.status).toBe('running');
      const listed = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId);
      expect(listed?.id).toBe(bgReq.id);

      expect(getTaskManager().handlePermissionResponse(sessionId, bgReq.id, 'allow')).toBe('delivered');
      await expect(bgApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });

      finishLiveRun();
      await liveRes.text();
    } finally {
      finishLiveRun?.();
      controller.abort();
      drainForegroundPermissionIsland(sessionId);
      await bg.cleanup();
      clearSteerSupersede(sessionId);
    }
  });

  it('验收②c: /api/interrupt with mode=supplement on an IDLE main chat behaves like a plain turn and keeps background task + card clickable', async () => {
    const sessionId = 'ac2-interrupt-idle-supplement';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-idle-supp');
    try {
      const bgApproval = bg.askApproval();
      await bg.cardClickable();
      const bgReq = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId)!;

      const interrupted = await post('interrupt', {
        sessionId,
        content: '查一下进度',
        context: { runtimeInput: { mode: 'supplement' } },
      });
      expect(interrupted.status).toBe(200);
      expect(await interrupted.json()).toEqual({ success: true, data: { outcome: 'steered' } });
      await waitForCondition(() => mockRun.mock.calls.length === 1);

      expect(getTaskManager().getBackgroundTaskState('task-bg-idle-supp')?.status).toBe('running');
      const listed = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId);
      expect(listed?.id).toBe(bgReq.id);

      expect(getTaskManager().handlePermissionResponse(sessionId, bgReq.id, 'allow')).toBe('delivered');
      await expect(bgApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    } finally {
      drainForegroundPermissionIsland(sessionId);
      await bg.cleanup();
      clearSteerSupersede(sessionId);
    }
  });

  it.each([
    ['supplement', { workbench: { runtimeInputMode: 'supplement' as const } }, 'desktop-msg-1'],
    ['supplement without a message id', { workbench: { runtimeInputMode: 'supplement' as const } }, undefined],
  ])('验收②d (desktop twin): an idle TaskManager.interruptAndContinue with %s leaves the task, its card and the helper card alone', async (_name, metadata, messageId) => {
    const sessionId = 'ac2-desktop-supplement';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-desktop');
    const manager = getTaskManager();
    const { chat, askAsHelper } = makeIdleDesktopChat(sessionId);
    try {
      const bgApproval = bg.askApproval();
      const helperApproval = askAsHelper();
      const bgReq = bg.orchestrator.getPendingPermissionRequests()[0]!;
      const helperReq = chat.getPendingPermissionRequests()[0]!;

      await manager.interruptAndContinue(sessionId, '查一下后台进度', undefined, undefined, metadata, messageId);

      expect(manager.getBackgroundTaskState('task-bg-desktop')?.status).toBe('running');
      expect(manager.listPendingPermissionRequests().map((r) => r.id)).toContain(bgReq.id);
      expect(chat.getPendingPermissionRequests().map((r) => r.id)).toEqual([helperReq.id]);

      // An ordinary next turn does not touch them either.
      await chat.sendMessage('普通追问', undefined, undefined, undefined, 'desktop-msg-2');
      expect(chat.getPendingPermissionRequests().map((r) => r.id)).toEqual([helperReq.id]);

      expect(chat.handlePermissionResponse(helperReq.id, 'allow')).toBe('delivered');
      await expect(helperApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
      expect(manager.handlePermissionResponse(sessionId, bgReq.id, 'allow')).toBe('delivered');
      await expect(bgApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    } finally {
      await bg.cleanup();
      chat.getPendingPermissionRequests().forEach((r) => chat.cancelInteractiveToolPermission(r.id));
      clearSteerSupersede(sessionId);
    }
  });

  // ── the main turn's own cards are not background work, whatever ids they carry ──

  const foregroundAsks = [
    ['a confirmation from inside a main-turn tool', (sessionId: string, ask: OrchestratorPermissionIsland['requestPermission']) =>
      askFromInsideForegroundTool(sessionId, ask).then((result) => result.allow)],
    ['a sub-agent the main turn is waiting for', (sessionId: string, ask: OrchestratorPermissionIsland['requestPermission']) =>
      ask({ type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'inline-agent', false), forceConfirm: true, details: { command: 'rm 旧草稿1.md' } })
        .then((result) => result.approved)],
  ] as const;

  it.each(foregroundAsks)('a supplement on a live turn still withdraws %s', async (_name, raise) => {
    const sessionId = 'foreground-card-supplement';
    let finishLiveRun!: () => void;
    mockRun.mockImplementationOnce(() => new Promise<void>((resolve) => { finishLiveRun = resolve; }));
    const controller = new AbortController();
    try {
      const live = await post('run', { sessionId, prompt: '合并这个改动' }, controller.signal);
      await waitForCondition(() => capturedPermissions.length === 1);
      const allowed = raise(sessionId, capturedPermissions[0]);
      await waitForCondition(() => listForegroundPermissionRequests().some((r) => r.sessionId === sessionId));
      const card = listForegroundPermissionRequests().find((r) => r.sessionId === sessionId)!;

      const interrupted = await post('interrupt', { sessionId, content: '顺便问一下进度', context: { runtimeInput: { mode: 'supplement' } } });
      expect(interrupted.status).toBe(200);

      expect(listForegroundPermissionRequests().map((r) => r.id)).not.toContain(card.id);
      expect(deliverForegroundPermissionResponse(sessionId, card.id, 'allow')).not.toBe('delivered');
      await expect(allowed).resolves.toBe(false);
      finishLiveRun();
      await live.text();
    } finally {
      finishLiveRun?.();
      controller.abort();
      drainForegroundPermissionIsland(sessionId);
      clearSteerSupersede(sessionId);
    }
  });

  it.each(foregroundAsks)('a plain next message still withdraws %s left over from the previous turn', async (_name, raise) => {
    const sessionId = 'foreground-card-next-turn';
    let allowed!: Promise<boolean>;
    mockRun.mockImplementationOnce(async () => { allowed = raise(sessionId, capturedPermissions[0]); });
    try {
      await (await post('run', { sessionId, prompt: '合并这个改动' })).text();
      await (await post('run', { sessionId, prompt: '今天星期几' })).text();
      expect(listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId)).toEqual([]);
      await expect(allowed).resolves.toBe(false);
    } finally {
      drainForegroundPermissionIsland(sessionId);
      clearSteerSupersede(sessionId);
    }
  });

  it('an ordinary follow-up keeps the card of an agent that a running workflow started', async () => {
    const sessionId = 'workflow-agent-card';
    const identity = { agentId: 'workflow-agent-1', runId: 'run-main-turn' };
    const release = observeWorkflowChildApprovals(sessionId, identity.agentId, () => {});
    let approval!: ReturnType<OrchestratorPermissionIsland['requestPermission']>;
    mockRun.mockImplementationOnce(async () => {
      approval = capturedPermissions[0]({ type: 'command', tool: 'Bash', sessionId, ...identity, forceConfirm: true, details: { command: 'rm 旧草稿1.md' } });
    });
    try {
      await (await post('run', { sessionId, prompt: '跑整理流程' })).text();
      const card = listForegroundPermissionRequests().find((r) => r.sessionId === sessionId)!;
      await (await post('run', { sessionId, prompt: '今天星期几' })).text();
      expect(deliverForegroundPermissionResponse(sessionId, card.id, 'allow')).toBe('delivered');
      await expect(approval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    } finally {
      release();
      drainForegroundPermissionIsland(sessionId);
      clearSteerSupersede(sessionId);
    }
  });

  // ── redirect / no mode: today's behaviour stays ──────────────────────────

  it.each([
    ['redirect', { workbench: { runtimeInputMode: 'redirect' as const } }, 'desktop-steer-1'],
    ['redirect without a message id', { workbench: { runtimeInputMode: 'redirect' as const } }, undefined],
    ['no mode', undefined, 'desktop-steer-2'],
  ])('an idle desktop interrupt with %s still withdraws the waiting task and the helper card', async (_name, metadata, messageId) => {
    const sessionId = 'desktop-redirect';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-redirect');
    const manager = getTaskManager();
    const { chat, askAsHelper } = makeIdleDesktopChat(sessionId);
    try {
      const bgApproval = bg.askApproval();
      const helperApproval = askAsHelper();
      await manager.interruptAndContinue(sessionId, '别删了', undefined, undefined, metadata, messageId);
      await expect(bgApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      await expect(helperApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      await bg.released();
      expect(bg.statusWhenLoopStopped()).toBe('cancelling');
      expect(bg.endings()).toEqual([
        { type: 'task_cancelled', sessionId, data: { taskId: 'task-bg-redirect', cancellationReason: 'approval-withdrawn' } },
      ]);
      expect(chat.getPendingPermissionRequests()).toEqual([]);

      // Only the redirect's own turn withdraws: a helper card raised afterwards survives the next plain message.
      const later = askAsHelper();
      await chat.sendMessage('普通追问', undefined, undefined, undefined, 'desktop-plain-after');
      const laterReq = chat.getPendingPermissionRequests()[0]!;
      expect(chat.handlePermissionResponse(laterReq.id, 'allow')).toBe('delivered');
      await expect(later).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    } finally {
      await bg.cleanup();
      chat.getPendingPermissionRequests().forEach((r) => chat.cancelInteractiveToolPermission(r.id));
      clearSteerSupersede(sessionId);
    }
  });

  it.each([['redirect', { runtimeInput: { mode: 'redirect' } }], ['no mode', undefined]])(
    'a live /api/interrupt with %s voids helper cards on every older island',
    async (_name, context) => {
      const sessionId = 'live-redirect-islands';
      let finishLiveRun!: () => void;
      let helperApproval!: Promise<unknown>;
      mockRun
        .mockImplementationOnce(async () => {
          helperApproval = capturedPermissions[0]({
            type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'helper-r'),
            forceConfirm: true, details: { command: 'rm 旧草稿1.md' },
          });
        })
        .mockImplementationOnce(() => new Promise<void>((resolve) => { finishLiveRun = resolve; }));
      const controller = new AbortController();
      try {
        await (await post('run', { sessionId, prompt: '启动后台助手' })).text();
        const live = await post('run', { sessionId, prompt: '再聊点别的' }, controller.signal);
        await waitForCondition(() => capturedPermissions.length === 2);
        expect(listForegroundPermissionRequests().map((r) => r.agentId)).toEqual(['helper-r']);

        expect((await post('interrupt', { sessionId, content: '别删了', context })).status).toBe(200);
        await expect(helperApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
        expect(listForegroundPermissionRequests()).toEqual([]);
        finishLiveRun();
        await live.text();
      } finally {
        finishLiveRun?.();
        controller.abort();
        drainForegroundPermissionIsland(sessionId);
        clearSteerSupersede(sessionId);
      }
    },
  );

  it.each([['redirect', false], ['supplement', true]] as const)(
    'an idle /api/interrupt with %s on a parked helper card: kept = %s',
    async (mode, kept) => {
      const sessionId = `idle-parked-${mode}`;
      const repo = { insert: vi.fn(), resolve: vi.fn(() => 1) };
      const olderIsland = new OrchestratorPermissionIsland({
        getSettings: () => baseSettings as never,
        isDevModeAutoApproveEnabled: () => false,
        getExecutionTopology: () => 'async_agent',
        hasApprovalUi: () => true,
        isDetachedRun: () => true,
        injectedPendingApprovalRepo: repo as never,
        onEvent: () => {},
      });
      try {
        const helperApproval = olderIsland.requestPermission({
          type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'helper-parked'),
          forceConfirm: true, details: { command: 'rm 旧草稿1.md' },
        });
        expect(repo.insert).toHaveBeenCalledTimes(1);
        const request = olderIsland.listPendingRequests()[0]!;
        registerForegroundPermissionIsland(sessionId, olderIsland);

        const response = await post('interrupt', { sessionId, content: '说一句', context: { runtimeInput: { mode } } });
        expect(response.status).toBe(200);
        await waitForCondition(() => mockRun.mock.calls.length === 1);

        expect(listForegroundPermissionRequests().some((r) => r.id === request.id)).toBe(kept);
        if (kept) expect(deliverForegroundPermissionResponse(sessionId, request.id, 'allow')).toBe('delivered');
        await expect(helperApproval).resolves.toMatchObject({ approved: kept });
      } finally {
        drainForegroundPermissionIsland(sessionId);
        olderIsland.drainPendingPermissions();
        clearSteerSupersede(sessionId);
      }
    },
  );

  // ── 验收③: spawn_agent helpers across multiple turns + late first card ──

  it('验收③a: spawn_agent helper card survives two further turns and a main-chat card in between; each answer reaches its own request and drops older island when settled', async () => {
    const sessionId = 'ac3-helper-multi-turn';
    let releaseTurn2!: () => void;
    let releaseTurn3!: () => void;
    mockRun
      .mockResolvedValueOnce(undefined) // Turn 1 finishes while helper still waits
      .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTurn2 = resolve; })) // Turn 2 opens main-chat card
      .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTurn3 = resolve; })); // Turn 3 receives supplement interrupt

    const ctrl2 = new AbortController();
    const ctrl3 = new AbortController();
    try {
      // Turn 1: spawn_agent helper raises an approval card on Turn 1's island
      let helperApproval!: Promise<unknown>;
      mockRun.mockReset();
      mockRun
        .mockImplementationOnce(async () => {
          const ask1 = capturedPermissions[0];
          helperApproval = ask1({
            type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'helper-1'),
            forceConfirm: true, details: { command: 'rm 旧草稿1.md' },
          });
        })
        .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTurn2 = resolve; }))
        .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTurn3 = resolve; }));

      const turn1 = await post('run', { sessionId, prompt: '启动后台助手删旧草稿' });
      expect(turn1.status).toBe(200);
      await turn1.text();

      const helperReq = listForegroundPermissionRequests().find((r) => r.agentId === 'helper-1')!;
      expect(helperReq).toBeDefined();
      expect(hasPendingForegroundPermission(sessionId)).toBe(true);

      // Turn 2: registers new island and opens a main-chat card in between
      const turn2 = await post('run', { sessionId, prompt: '顺便帮我看个东西' }, ctrl2.signal);
      expect(turn2.status).toBe(200);
      await waitForCondition(() => capturedPermissions.length === 2);
      const mainAsk2 = capturedPermissions[1];
      const mainApproval2 = mainAsk2({
        type: 'command', tool: 'Bash', sessionId, parentToolUseId: 'main-2', forceConfirm: true,
        details: { command: 'ls -la' },
      });
      await waitForCondition(() => listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId).length === 2);
      const mainReq2 = listForegroundPermissionRequests().find((r) => r.parentToolUseId === 'main-2')!;
      expect(mainReq2).toBeDefined();
      // Both cards are listed simultaneously
      expect(listForegroundPermissionRequests().map((r) => r.id)).toEqual(expect.arrayContaining([helperReq.id, mainReq2.id]));

      // Answer Turn 2's main-chat card -> reaches ONLY mainApproval2, helper stays pending
      expect(deliverForegroundPermissionResponse(sessionId, mainReq2.id, 'allow')).toBe('delivered');
      await expect(mainApproval2).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
      expect(listForegroundPermissionRequests().map((r) => r.id)).toContain(helperReq.id);
      releaseTurn2();
      await turn2.text();

      // Turn 3: registers yet another island + supplement interrupt
      const turn3 = await post('run', { sessionId, prompt: '再问一次进度' }, ctrl3.signal);
      expect(turn3.status).toBe(200);
      await waitForCondition(() => capturedPermissions.length === 3);
      const suppRes = await post('interrupt', {
        sessionId,
        content: '补充说明，别取消',
        context: { runtimeInput: { mode: 'supplement' } },
      });
      expect(suppRes.status).toBe(200);

      // Helper card is STILL listed with the exact same requestId
      expect(listForegroundPermissionRequests().map((r) => r.id)).toContain(helperReq.id);
      expect(deliverForegroundPermissionResponse(sessionId, helperReq.id, 'allow')).toBe('delivered');
      await expect(helperApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });

      // Older island is dropped once its last request settles
      expect(listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId)).toHaveLength(0);
      expect(hasPendingForegroundPermission(sessionId)).toBe(false);
      releaseTurn3();
      await turn3.text();
    } finally {
      releaseTurn2?.();
      releaseTurn3?.();
      ctrl2.abort();
      ctrl3.abort();
      drainForegroundPermissionIsland(sessionId);
      clearSteerSupersede(sessionId);
    }
  });

  it('验收③b: spawn_agent helper that raises its FIRST card AFTER a newer turn has registered is reregistered, listed, and answerable', async () => {
    const sessionId = 'ac3-late-first-card';
    let releaseTurn2!: () => void;
    mockRun
      .mockResolvedValueOnce(undefined) // Turn 1 finishes with zero pending cards -> island unregistered
      .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTurn2 = resolve; }));

    const ctrl2 = new AbortController();
    try {
      const turn1 = await post('run', { sessionId, prompt: '启动慢热后台助手' });
      expect(turn1.status).toBe(200);
      await turn1.text();
      expect(capturedPermissions).toHaveLength(1);
      const turn1Ask = capturedPermissions[0];

      // Turn 2 starts and registers its own active island
      const turn2 = await post('run', { sessionId, prompt: '问一下进度' }, ctrl2.signal);
      expect(turn2.status).toBe(200);
      await waitForCondition(() => capturedPermissions.length === 2);
      const turn2Ask = capturedPermissions[1];

      // Turn 2 opens its own main-chat card
      const turn2Approval = turn2Ask({
        type: 'command', tool: 'Bash', sessionId, parentToolUseId: 'turn2-main', forceConfirm: true,
        details: { command: 'echo turn2' },
      });

      // NOW the helper from Turn 1 raises its very first card -> emitIslandEvent reregisters Turn 1's island into retained
      const lateHelperApproval = turn1Ask({
        type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'late-helper-1'),
        forceConfirm: true, details: { command: 'rm 旧草稿1.md' },
      });

      await waitForCondition(() => listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId).length === 2);
      const listed = listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId);
      const lateReq = listed.find((r) => r.agentId === 'late-helper-1')!;
      const turn2Req = listed.find((r) => r.parentToolUseId === 'turn2-main')!;
      expect(lateReq).toBeDefined();
      expect(turn2Req).toBeDefined();
      expect(hasPendingForegroundPermission(sessionId)).toBe(true);

      // Each answer reaches its own request
      expect(deliverForegroundPermissionResponse(sessionId, lateReq.id, 'allow')).toBe('delivered');
      await expect(lateHelperApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
      expect(deliverForegroundPermissionResponse(sessionId, turn2Req.id, 'allow')).toBe('delivered');
      await expect(turn2Approval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });

      expect(listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId)).toHaveLength(0);
      releaseTurn2();
      await turn2.text();
    } finally {
      releaseTurn2?.();
      ctrl2.abort();
      drainForegroundPermissionIsland(sessionId);
      clearSteerSupersede(sessionId);
    }
  });

  it('验收③c: a helper that asks after its turn was replaced but before that turn finished closing is listed and answerable', async () => {
    const sessionId = 'ac3-replaced-not-settled';
    let finishTurn!: () => void;
    mockRun.mockImplementationOnce(() => new Promise<void>((resolve) => { finishTurn = resolve; }));
    const controller = new AbortController();
    const newerIsland = new OrchestratorPermissionIsland({
      getSettings: () => baseSettings as never,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: () => {},
    });
    try {
      const turn = await post('run', { sessionId, prompt: '启动后台助手' }, controller.signal);
      await waitForCondition(() => capturedPermissions.length === 1);
      registerForegroundPermissionIsland(sessionId, newerIsland);

      const helperApproval = capturedPermissions[0]({
        type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'helper-late'),
        forceConfirm: true, details: { command: 'rm 旧草稿1.md' },
      });
      await waitForCondition(() => listForegroundPermissionRequests().length === 1);
      const request = listForegroundPermissionRequests()[0]!;
      finishTurn();
      await turn.text();

      expect(listForegroundPermissionRequests().map((r) => r.id)).toEqual([request.id]);
      expect(deliverForegroundPermissionResponse(sessionId, request.id, 'allow')).toBe('delivered');
      await expect(helperApproval).resolves.toMatchObject({ approved: true, approvalSource: 'user' });
    } finally {
      finishTurn?.();
      controller.abort();
      drainForegroundPermissionIsland(sessionId);
    }
  });

  // ── 验收⑤: Reverse — explicit deny, Stop (/api/cancel), cancel_task, close_agent ──

  it('验收⑤a: explicit deny cancels the approval and refuses a late Allow', async () => {
    const sessionId = 'ac5-deny';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-deny');
    let executed = false;
    try {
      const approval = bg.askApproval().then((res) => {
        if (res.approved) executed = true;
        return res;
      });
      await bg.cardClickable();
      const req = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId)!;

      expect(getTaskManager().handlePermissionResponse(sessionId, req.id, 'deny')).toBe('delivered');
      await expect(approval).resolves.toMatchObject({ approved: false, denialSource: 'user' });
      expect(executed).toBe(false);
      expect(getTaskManager().listPendingPermissionRequests().some((r) => r.id === req.id)).toBe(false);
      expect(getTaskManager().handlePermissionResponse(sessionId, req.id, 'allow')).not.toBe('delivered');
      expect(bg.orchestrator.handlePermissionResponse(req.id, 'allow')).toBe('unknown_request');
      expect(executed).toBe(false);
    } finally {
      await bg.cleanup();
    }
  });

  it('验收⑤b: Stop (/api/cancel) empties ALL islands (active + retained) and cancels background tasks; late Allow is refused', async () => {
    const sessionId = 'ac5-stop';
    const bg = await makeRealBackgroundRun(sessionId, 'task-bg-stop');
    let bgExecuted = false;
    let helperExecuted = false;
    let releaseTurn2!: () => void;
    let helperApproval!: Promise<unknown>;

    mockRun
      .mockImplementationOnce(async () => {
        helperApproval = capturedPermissions[0]({
          type: 'command', tool: 'Bash', sessionId, ...subAgent(sessionId, 'helper-stop'),
          forceConfirm: true, details: { command: 'rm helper.md' },
        }).then((res) => { if (res.approved) helperExecuted = true; return res; });
      })
      .mockImplementationOnce(() => new Promise<void>((resolve) => { releaseTurn2 = resolve; }));

    const ctrl2 = new AbortController();
    try {
      const bgApproval = bg.askApproval().then((res) => {
        if (res.approved) bgExecuted = true;
        return res;
      });
      await bg.cardClickable();
      const bgReq = getTaskManager().listPendingPermissionRequests().find((r) => r.sessionId === sessionId)!;

      // Turn 1 leaves helper card on retained island; Turn 2 starts and opens another card on active island
      const t1 = await post('run', { sessionId, prompt: 'start helper' });
      await t1.text();
      const t2 = await post('run', { sessionId, prompt: 'second turn' }, ctrl2.signal);
      await waitForCondition(() => capturedPermissions.length === 2);
      const activeApproval = capturedPermissions[1]({
        type: 'command', tool: 'Bash', sessionId, parentToolUseId: 'active-stop', forceConfirm: true,
        details: { command: 'rm active.md' },
      });

      const helperReq = listForegroundPermissionRequests().find((r) => r.agentId === 'helper-stop')!;
      const activeReq = listForegroundPermissionRequests().find((r) => r.parentToolUseId === 'active-stop')!;
      expect(helperReq).toBeDefined();
      expect(activeReq).toBeDefined();

      // Release Turn 2 loop when cancel is called
      mockCancel.mockImplementationOnce(async () => { releaseTurn2(); });

      const cancelRes = await post('cancel', { sessionId });
      expect(cancelRes.status).toBe(200);

      await expect(bgApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      await expect(helperApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      await expect(activeApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });

      expect(listForegroundPermissionRequests().filter((r) => r.sessionId === sessionId)).toHaveLength(0);
      expect(hasPendingForegroundPermission(sessionId)).toBe(false);
      expect(getTaskManager().listPendingPermissionRequests().filter((r) => r.sessionId === sessionId)).toHaveLength(0);

      // Late Allow is refused for every single card and nothing executes
      expect(deliverForegroundPermissionResponse(sessionId, helperReq.id, 'allow')).toBeUndefined();
      expect(deliverForegroundPermissionResponse(sessionId, activeReq.id, 'allow')).toBeUndefined();
      expect(getTaskManager().handlePermissionResponse(sessionId, bgReq.id, 'allow')).not.toBe('delivered');
      expect(bg.orchestrator.handlePermissionResponse(bgReq.id, 'allow')).toBe('unknown_request');
      expect(bgExecuted).toBe(false);
      expect(helperExecuted).toBe(false);
      await bg.released();
      expect(bg.statusWhenLoopStopped()).toBe('cancelling');
      expect(bg.endings()).toEqual([{ type: 'task_cancelled', sessionId, data: { taskId: 'task-bg-stop' } }]);
      await t2.text();
    } finally {
      releaseTurn2?.();
      ctrl2.abort();
      drainForegroundPermissionIsland(sessionId);
      await bg.cleanup();
    }
  });

  it('验收⑤c: cancel_task cancels the waiting background task and refuses a late Allow', async () => {
    const sessionId = 'ac5-cancel-task';
    const manager = getTaskManager();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    const scope = createWorkspaceScope('ac5', [{ sourceId: 'ws', path: '/tmp/ac5', role: 'primary', access: 'read_write' }]);
    const bg = await startWaitingBackgroundRun(sessionId, () => executeDelegateTask({
      title: '清理草稿箱里的旧文件',
      short_name: '删除旧草稿1',
      lane_key: 'delete-draft',
      submission_key: 'delete-draft',
      prompt: '删除旧草稿1.md',
    }, { ...toolCtx(sessionId), workspace: scope.primaryRoot, workspaceScope: scope }, permitAll));
    let executed = false;

    try {
      const approval = bg.askApproval().then((res) => {
        if (res.approved) executed = true;
        return res;
      });
      await bg.cardClickable();
      const req = manager.listPendingPermissionRequests().find((r) => r.sessionId === sessionId)!;

      // Another draft's name shortens to the same key (删除旧) but is not this task: nothing is cancelled.
      const miss = await executeCancelTask({ target: '删除旧草稿2' }, toolCtx(sessionId), permitAll);
      expect(miss).toMatchObject({ ok: true, output: expect.stringContaining('什么都没改') });
      expect(manager.listPendingPermissionRequests().some((r) => r.id === req.id)).toBe(true);

      // The model names the task by the short_name it wrote itself; the host shows the shortened form.
      const cancelled = await executeCancelTask({ target: '删除旧草稿1' }, toolCtx(sessionId), permitAll);
      expect(cancelled).toMatchObject({ ok: true, output: expect.stringContaining('取消「删除旧」') });

      await expect(approval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      expect(manager.listPendingPermissionRequests().some((r) => r.id === req.id)).toBe(false);
      expect(manager.handlePermissionResponse(sessionId, req.id, 'allow')).not.toBe('delivered');
      expect(bg.orchestrator.handlePermissionResponse(req.id, 'allow')).toBe('unknown_request');
      expect(executed).toBe(false);
      await bg.released();
      expect(bg.statusWhenLoopStopped()).toBe('cancelling');
      expect(bg.endings()).toEqual([{ type: 'task_cancelled', sessionId, data: { taskId: bg.taskId } }]);
    } finally {
      resetSessionCommandCenterForTest();
      resetSessionTaskConcurrencyPoolForTest();
      await bg.cleanup();
    }
  });

  it('验收⑤d: close_agent withdraws only that helper card on retained island and refuses late Allow', async () => {
    const sessionId = 'ac5-close-agent';
    const controller = new AbortController();
    let executed = false;
    getSpawnGuard().register('helper-close-1', 'explore', 'delete draft', new Promise(() => {}), controller, {
      treeId: sessionId,
    });

    const oldIsland = new OrchestratorPermissionIsland({
      getSettings: () => baseSettings as never,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'async_agent',
      hasApprovalUi: () => true,
      onEvent: () => {},
    });
    const activeIsland = new OrchestratorPermissionIsland({
      getSettings: () => baseSettings as never,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: () => {},
    });
    try {
      const helperApproval = oldIsland.requestPermission({
        type: 'command', tool: 'Bash', sessionId, agentId: 'helper-close-1', runId: 'run-close-1',
        forceConfirm: true, details: { command: 'rm 旧草稿1.md' },
      }).then((res) => { if (res.approved) executed = true; return res; });
      const helperReq = oldIsland.listPendingRequests()[0]!;

      // Place oldIsland into retained behind activeIsland
      reregisterForegroundPermissionIsland(sessionId, activeIsland);
      reregisterForegroundPermissionIsland(sessionId, oldIsland);
      expect(listForegroundPermissionRequests().map((r) => r.id)).toContain(helperReq.id);

      const closed = await executeCloseAgent({ agentId: 'helper-close-1' }, toolCtx(sessionId), permitAll);
      expect(closed).toMatchObject({ ok: true, output: expect.stringContaining('cancelled') });

      await expect(helperApproval).resolves.toMatchObject({ approved: false, denialSource: 'cancelled' });
      expect(listForegroundPermissionRequests().map((r) => r.id)).not.toContain(helperReq.id);
      expect(hasPendingForegroundPermission(sessionId)).toBe(false);
      expect(deliverForegroundPermissionResponse(sessionId, helperReq.id, 'allow')).toBeUndefined();
      expect(executed).toBe(false);
    } finally {
      drainForegroundPermissionIsland(sessionId);
      oldIsland.drainPendingPermissions();
      activeIsland.drainPendingPermissions();
    }
  });
});
