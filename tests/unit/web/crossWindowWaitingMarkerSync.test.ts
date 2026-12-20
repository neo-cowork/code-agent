// ============================================================================
// 同一会话开着两个窗口，两边都在等待期间读过会话列表（行上带 durableWaitingInput）。
// 窗口 A 走生产入口答完提问、批准或拒绝团队启动后，窗口 B 必须收到会话列表刷新信号；
// 按这个信号重读宿主投影，会话仍在跑、但不再标「等你确认」。同会话还有别的待答时标记保留。
// 生产入口：USER_QUESTION_RESPONSE、启动卡的 swarm:approve-launch / swarm:reject-launch、
// 收件箱的 installPermissionResponseHandler。会话行投影走 withDurableSessionReplayPayload，
// 与 sessions 列表路由共用；宿主读服务由 assembleDurableRun 装配（默认的待答判据）。
// ============================================================================
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

const dbHolder = vi.hoisted(() => ({
  approvals: null as unknown,
  sessions: null as unknown,
  runs: null as unknown,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: dbHolder.approvals !== null,
    isDegradedMode: () => false,
    getPendingApprovalRepo: () => {
      if (!dbHolder.approvals) throw new Error('database not ready');
      return dbHolder.approvals;
    },
    getDurableRunRepository: () => dbHolder.runs,
    getSession: (id: string) => (dbHolder.sessions as SessionRepository | null)?.getSession(id) ?? null,
    getMessageById: () => null,
    getMessages: () => [],
    addMessage: () => {},
  }),
}));

vi.mock('../../../src/host/task/TaskManager', () => ({
  getTaskManager: () => ({ listPendingPermissionRequests: () => [] }),
}));

vi.mock('../../../src/host/services/auth/authService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/services/auth/authService')>(),
  getAuthService: () => ({ getCurrentUser: () => null }),
}));

// 恢复的后台提问被关掉后会给已停的助手补一条完成通知，那条链不在本测试范围内。
vi.mock('../../../src/host/agent/backgroundSubagentIdleWake', () => ({
  scheduleBackgroundSubagentIdleWake: vi.fn(),
}));

import '../../../src/host/ipc/swarm.ipc';
import { registerSwarmHandlers } from '../../../src/host/ipc/swarm.ipc';
import { registerSwarmServices, resetSwarmServices, type SwarmServices } from '../../../src/host/agent/swarmServices';
import { AppWindow, ipcHost, setBrowserWindowInteractionProbe } from '../../../src/host/platform';
import type { HandlerFn } from '../../../src/host/platform';
import { broadcastToRenderer, onRendererPush } from '../../../src/host/platform/windowBridge';
import {
  __resetSSEReplayBufferForTests,
  broadcastSSE,
  registerSSEClient,
  sseClients,
} from '../../../src/web/helpers/sse';
import { withDurableSessionReplayPayload } from '../../../src/web/helpers/durableSessionPayload';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';
import {
  listForegroundPermissionRequests,
  registerForegroundPermissionIsland,
  unregisterForegroundPermissionIsland,
} from '../../../src/web/foregroundPermissionRegistry';
import { AgentRunController } from '../../../src/web/routes/agentRunController';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { hydrateUserQuestionsAtBoot, promptUserInChat } from '../../../src/host/tools/utils/userQuestionPrompt';
import { getBackgroundSubagentRegistry } from '../../../src/host/agent/backgroundSubagentRegistry';
import { getSwarmLaunchApprovalGate, type SwarmLaunchApprovalResult } from '../../../src/host/agent/swarmLaunchApproval';
import { PlanApprovalGate } from '../../../src/host/agent/planApproval';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { assembleDurableRun } from '../../../src/host/app/initializeDurableRun';
import type { DurableRunReadService } from '../../../src/host/app/durableRunReadService';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import type { createLogger } from '../../../src/host/services/infra/logger';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { AgentEvent, Session, UserQuestion, UserQuestionResponse } from '../../../src/shared/contract';
import { createScopedSwarmAgentId, type SwarmRunScope } from '../../../src/shared/contract/swarm';

type Frame = { channel: string; args?: Record<string, unknown> };

const ipcHandlers = new Map<string, HandlerFn>();
const QUESTION: UserQuestion[] = [{
  question: 'Which title do you prefer for this week\'s report?',
  header: 'Title',
  options: [
    { label: 'Weekly recap', description: 'Short' },
    { label: 'This week at a glance', description: 'Glance' },
  ],
}];

function parsed(frames: string[]): Frame[] {
  return frames
    .flatMap((frame) => frame.split('\n').filter((line) => line.startsWith('data: ')))
    .map((line) => JSON.parse(line.slice('data: '.length)) as Frame);
}

/** 一个已连上的窗口：收 SSE 帧，见到会话列表刷新信号就按宿主投影重读会话行。 */
function openWindow() {
  const frames: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    write: (chunk: string) => { frames.push(chunk); return true; },
    once: () => {},
    removeListener: () => {},
  } as unknown as Response;
  registerSSEClient(res, true);
  return {
    res,
    frames: () => parsed(frames),
    listRefreshCount: () => parsed(frames).filter((frame) => frame.channel === IPC_CHANNELS.SESSION_LIST_UPDATED).length,
  };
}

describe('两个窗口等待期间读过会话列表，一边答完后另一边的「等你确认」由宿主重算', () => {
  let dir: string;
  let db: BetterSqlite3.Database;
  let runs: DurableRunRepository;
  let sessions: SessionRepository;
  let approvals: PendingApprovalRepository;
  let seedRegistry: RunRegistry;
  let planGate: PlanApprovalGate;
  let readService: DurableRunReadService;
  let detachBridge: (() => void) | undefined;
  const aborts: AbortController[] = [];

  beforeAll(() => {
    detachBridge = onRendererPush((channel, data) => broadcastSSE(channel, data));
  });

  afterAll(() => {
    detachBridge?.();
    setBrowserWindowInteractionProbe(null);
  });

  beforeEach(() => {
    resetPermissionModeManager();
    setBrowserWindowInteractionProbe(() => true);
    vi.spyOn(AppWindow, 'getAllWindows').mockReturnValue([{
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: unknown) => broadcastToRenderer(channel, payload),
      },
    } as unknown as AppWindow]);
    vi.spyOn(ipcHost, 'handle').mockImplementation((channel, handler) => {
      ipcHandlers.set(channel, handler as HandlerFn);
    });
    sseClients.clear();
    __resetSSEReplayBufferForTests();

    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'cross-window-marker-')));
    db = new Database(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as ReturnType<typeof createLogger>;
    applySchema(db, logger);
    applySessionsMigrations(db, logger);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    sessions = new SessionRepository(db);
    approvals = new PendingApprovalRepository(db);
    runs = new DurableRunRepository(db);
    runs.migrate();
    dbHolder.approvals = approvals;
    dbHolder.sessions = sessions;
    dbHolder.runs = runs;
    getSwarmLaunchApprovalGate().attachPersistence(approvals);

    seedRegistry = new RunRegistry();
    seedRegistry.configureDurableKernel(new DurableRunKernel({
      stores: runs,
      ownerId: 'web-native-host',
      processInstanceId: 'seed-process',
      leaseDurationMs: 15_000,
    }));
    readService = assembleDurableRun({
      registry: new RunRegistry(),
      repository: runs,
      ownerId: 'web-native-host',
      processInstanceId: 'web-process',
      env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
    }).readService;

    planGate = new PlanApprovalGate({ approvalTimeoutMs: 120_000 });
    planGate.attachPersistence(approvals);
    registerSwarmServices({
      planApproval: planGate,
      launchApproval: getSwarmLaunchApprovalGate(),
      parallelCoordinators: {
        getByRun: (ref: { sessionId: string; runId: string }) => ({
          getScope: () => ({ sessionId: ref.sessionId, runId: ref.runId, treeId: `tree-${ref.runId}` }),
        }),
        finalize: vi.fn(),
      },
    } as unknown as SwarmServices);
    registerSwarmHandlers(() => null);
  }, 30_000);

  afterEach(() => {
    for (const abort of aborts.splice(0)) abort.abort();
    getSwarmLaunchApprovalGate().cancelAll('test teardown');
    planGate.cancelAll('test teardown');
    resetSwarmServices();
    vi.restoreAllMocks();
    seedRegistry.clear();
    dbHolder.approvals = null;
    dbHolder.sessions = null;
    dbHolder.runs = null;
    db.close();
    rmSync(dir, { recursive: true, force: true });
    sseClients.clear();
    __resetSSEReplayBufferForTests();
  });

  async function runningSession(sessionId: string): Promise<{ session: Session; runId: string }> {
    const session: Session = {
      id: sessionId,
      title: 'Weekly report',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      workingDirectory: dir,
      createdAt: 1_000,
      updatedAt: 1_000,
      status: 'running',
    };
    sessions.createSession(session);
    const runId = `run-${sessionId}`;
    await seedRegistry.startDurable({ runId, sessionId, workspace: dir, cwd: dir }, 1_000);
    expect((await runs.get(runId))?.status).toBe('running');
    return { session, runId };
  }

  /** 窗口读一次会话列表（与 sessions 路由同一个投影）。 */
  function loadRow(session: Session) {
    return withDurableSessionReplayPayload(session, readService);
  }

  async function askQuestion(sessionId: string, windowA: ReturnType<typeof openWindow>): Promise<{
    requestId: string;
    answer: Promise<unknown>;
  }> {
    const abort = new AbortController();
    aborts.push(abort);
    const before = windowA.frames().filter((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_ASK).length;
    const answer = promptUserInChat(QUESTION, { sessionId, abortSignal: abort.signal });
    await vi.waitFor(() => {
      expect(windowA.frames().filter((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_ASK)).toHaveLength(before + 1);
    });
    const asked = windowA.frames().filter((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_ASK).at(-1);
    const requestId = asked?.args?.id;
    if (typeof requestId !== 'string') throw new Error('question id missing');
    return { requestId, answer };
  }

  async function answerQuestion(requestId: string): Promise<void> {
    await ipcHandlers.get(IPC_CHANNELS.USER_QUESTION_RESPONSE)!(null, {
      requestId,
      answers: { Title: 'Weekly recap' },
    } satisfies UserQuestionResponse);
  }

  async function requestLaunch(scope: SwarmRunScope, windowA: ReturnType<typeof openWindow>): Promise<{
    requestId: string;
    decision: Promise<SwarmLaunchApprovalResult>;
  }> {
    const decision = getSwarmLaunchApprovalGate().requestApproval({
      scope,
      tasks: [{ id: 'writer', role: 'coder', task: 'Write the weekly summary', tools: ['Write'], writeAccess: true }],
    });
    await vi.waitFor(() => {
      expect(windowA.frames().some((frame) => frame.channel === 'swarm:event' && frame.args?.type === 'swarm:launch:requested')).toBe(true);
    });
    const requestId = getSwarmLaunchApprovalGate().getPendingRequests(scope)[0]?.id;
    if (!requestId) throw new Error('launch request id missing');
    return { requestId, decision };
  }

  it('提问：窗口 A 作答后，窗口 B 收到列表刷新，重读时会话仍在跑、不再标等你确认', async () => {
    const { session, runId } = await runningSession('sess-question-marker');
    const windowA = openWindow();
    const windowB = openWindow();
    const { requestId, answer } = await askQuestion(session.id, windowA);

    const rowA = await loadRow(session);
    const rowB = await loadRow(session);
    expect(rowA.durableWaitingInput).toBe(true);
    expect(rowB).toMatchObject({ status: 'running', durableWaitingInput: true });
    const refreshesBefore = windowB.listRefreshCount();

    await answerQuestion(requestId);
    await expect(answer).resolves.toMatchObject({ status: 'answered' });

    expect(sseClients.has(windowA.res)).toBe(true);
    expect(sseClients.has(windowB.res)).toBe(true);
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
    expect((await runs.get(runId))?.status).toBe('running');
  });

  it('提问被取消：窗口 B 同样收到列表刷新，重读时不再标等你确认', async () => {
    const { session } = await runningSession('sess-question-cancel');
    openWindow();
    const windowB = openWindow();
    const abort = new AbortController();
    const answer = promptUserInChat(QUESTION, { sessionId: session.id, abortSignal: abort.signal });
    await vi.waitFor(() => {
      expect(windowB.frames().some((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_ASK)).toBe(true);
    });
    expect((await loadRow(session)).durableWaitingInput).toBe(true);
    const refreshesBefore = windowB.listRefreshCount();

    abort.abort();
    await expect(answer).resolves.toMatchObject({ status: 'aborted' });

    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
  });

  it.each([
    ['approve', IPC_CHANNELS.SWARM_APPROVE_LAUNCH, true],
    ['reject', IPC_CHANNELS.SWARM_REJECT_LAUNCH, false],
  ] as const)('团队启动：窗口 A 在启动卡上 %s 后，窗口 B 收到列表刷新，重读时不再标等你确认', async (_label, channel, approved) => {
    const { session, runId } = await runningSession(`sess-launch-${_label}`);
    const scope = { sessionId: session.id, runId, treeId: `tree-${runId}` };
    const windowA = openWindow();
    const windowB = openWindow();
    const { requestId, decision } = await requestLaunch(scope, windowA);

    expect((await loadRow(session)).durableWaitingInput).toBe(true);
    expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });
    const refreshesBefore = windowB.listRefreshCount();

    await expect(ipcHandlers.get(channel)!(null, {
      sessionId: session.id,
      runId,
      requestId,
      feedback: approved ? undefined : 'Not now',
    })).resolves.toBe(true);
    await expect(decision).resolves.toMatchObject({ approved });

    expect(sseClients.has(windowA.res)).toBe(true);
    expect(sseClients.has(windowB.res)).toBe(true);
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
    expect((await runs.get(runId))?.status).toBe('running');
  });

  it('重启后恢复的后台提问：窗口 A 关掉后，窗口 B 收到列表刷新，重读时不再标等你确认', async () => {
    const { session, runId } = await runningSession('sess-recovered-question');
    const requestId = 'q-recovered-before-restart';
    const askedAt = Date.now();
    approvals.insert({
      id: requestId,
      kind: 'user_question',
      agentId: 'task-notes',
      agentName: 'Notes helper',
      coordinatorId: session.id,
      payload: {
        sessionId: session.id,
        requesterName: 'Notes helper',
        askedAt,
        request: { id: requestId, sessionId: session.id, timestamp: askedAt, requesterTaskId: 'task-notes', questions: QUESTION },
      },
      submittedAt: askedAt,
    });
    vi.spyOn(getBackgroundSubagentRegistry(), 'restoreCompletionNotifications').mockImplementation(() => {});
    hydrateUserQuestionsAtBoot(approvals);
    openWindow();
    const windowB = openWindow();
    expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });
    const refreshesBefore = windowB.listRefreshCount();

    await ipcHandlers.get(IPC_CHANNELS.USER_QUESTION_RESPONSE)!(null, {
      requestId,
      declined: true,
    } satisfies UserQuestionResponse);

    expect(windowB.frames().filter((frame) => frame.channel === IPC_CHANNELS.USER_QUESTION_CLOSED))
      .toEqual([expect.objectContaining({ args: { id: requestId, sessionId: session.id } })]);
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
    expect((await runs.get(runId))?.status).toBe('running');
  });

  it('同会话提问加团队成员计划待批：答掉提问仍标等你确认（计划行按 scope 归会话），在计划卡上批准后才清掉', async () => {
    const { session, runId } = await runningSession('sess-question-and-plan');
    const scope = { sessionId: session.id, runId, treeId: `tree-${runId}` };
    const windowA = openWindow();
    const windowB = openWindow();
    const question = await askQuestion(session.id, windowA);
    const planDecision = planGate.submitForApproval({
      agentId: 'writer',
      agentName: 'Summary writer',
      coordinatorId: 'coordinator',
      plan: 'Write weekly-summary.md from the decisions and action items.',
      risk: { level: 'high', reasons: ['writes files'] },
      scope,
    });
    await vi.waitFor(() => {
      expect(planGate.getPendingPlans(scope)).toHaveLength(1);
    });
    const planId = planGate.getPendingPlans(scope)[0]!.id;
    expect((await loadRow(session)).durableWaitingInput).toBe(true);

    const refreshesBefore = windowB.listRefreshCount();
    await answerQuestion(question.requestId);
    await expect(question.answer).resolves.toMatchObject({ status: 'answered' });
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });

    await expect(ipcHandlers.get('swarm:approve-plan')!(null, {
      ...scope,
      agentId: createScopedSwarmAgentId(scope, 'writer'),
      planId,
    })).resolves.toBe(true);
    await expect(planDecision).resolves.toMatchObject({ approved: true });
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 2);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
  });

  /** 与 web 路由同接线：前台岛的事件经 emitIslandEvent → AgentRunController（直连轮，发起窗口另有响应流）。 */
  function foregroundRun(sessionId: string, runId: string) {
    const direct = {
      writableEnded: false,
      destroyed: false,
      write: () => true,
      end: () => undefined,
    } as unknown as Response;
    const controller = new AgentRunController({
      res: direct,
      runId,
      sessionId,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as never,
      tryGetSessionManager: async () => null,
      mirrorToBroadcast: false,
    });
    const island = new OrchestratorPermissionIsland({
      getSettings: (() => ({
        permissions: { autoApprove: { read: true, write: false, execute: false, network: false }, devModeAutoApprove: false },
        models: { default: 'openai', providers: {}, routing: {} },
      })) as never,
      isDevModeAutoApproveEnabled: () => false,
      getExecutionTopology: () => 'main',
      hasApprovalUi: () => true,
      onEvent: (event: AgentEvent) => {
        controller.emitAgentEvent(event);
        controller.flush();
      },
    });
    registerForegroundPermissionIsland(sessionId, island);
    return { island, dispose: () => unregisterForegroundPermissionIsland(sessionId, island) };
  }

  it('前台审批：窗口 A 在审批卡上允许后，窗口 B 收到列表刷新，重读时不再标等你确认', async () => {
    const { session, runId } = await runningSession('sess-foreground-permission');
    const { island, dispose } = foregroundRun(session.id, runId);
    try {
      openWindow();
      const windowB = openWindow();
      const approval = island.requestPermission({
        type: 'file_write', tool: 'Write', sessionId: session.id, reason: 'gate', details: {}, runId,
      });
      await Promise.resolve();
      const requestId = island.listPendingRequests()[0]!.id;
      expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });
      const refreshesBefore = windowB.listRefreshCount();

      const deliver = installPermissionResponseHandler({
        handlers: new Map(),
        pendingDevPermissions: new Map(),
        getCurrentSessionId: () => null,
        listPendingPermissionRequests: () => listForegroundPermissionRequests(),
        logger: { info: vi.fn(), warn: vi.fn() },
      });
      await expect(deliver(requestId, 'allow', session.id)).resolves.toMatchObject({
        success: true,
        data: { source: 'foreground-permission-island' },
      });
      await expect(approval).resolves.toMatchObject({ approved: true });

      expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
      const reloadedB = await loadRow(session);
      expect(reloadedB.status).toBe('running');
      expect(reloadedB.durableWaitingInput).toBeUndefined();
    } finally {
      island.drainPendingPermissions();
      dispose();
    }
  });

  it('前台审批被改向撤销（superseded）：窗口 B 收到列表刷新，重读时不再标等你确认', async () => {
    const { session, runId } = await runningSession('sess-foreground-superseded');
    const { island, dispose } = foregroundRun(session.id, runId);
    try {
      openWindow();
      const windowB = openWindow();
      const approval = island.requestPermission({
        type: 'file_write', tool: 'Write', sessionId: session.id, reason: 'gate', details: {}, runId,
      });
      await Promise.resolve();
      expect(island.listPendingRequests()).toHaveLength(1);
      expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });
      const refreshesBefore = windowB.listRefreshCount();

      island.supersedeInteractivePendingApprovals();
      await expect(approval).resolves.toMatchObject({ approved: false });

      const superseded = windowB.frames().filter((frame) => frame.channel === IPC_CHANNELS.PERMISSION_SYNC
        && (frame.args?.request as { decision?: unknown } | undefined)?.decision === 'superseded');
      expect(superseded).toHaveLength(1);
      expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
      const reloadedB = await loadRow(session);
      expect(reloadedB.status).toBe('running');
      expect(reloadedB.durableWaitingInput).toBeUndefined();
    } finally {
      island.drainPendingPermissions();
      dispose();
    }
  });

  it('同会话两条提问：答掉一条仍标等你确认，答掉最后一条才清掉', async () => {
    const { session } = await runningSession('sess-two-questions');
    const windowA = openWindow();
    const windowB = openWindow();
    const first = await askQuestion(session.id, windowA);
    const second = await askQuestion(session.id, windowA);
    expect((await loadRow(session)).durableWaitingInput).toBe(true);

    const refreshesBefore = windowB.listRefreshCount();
    await answerQuestion(first.requestId);
    await expect(first.answer).resolves.toMatchObject({ status: 'answered' });
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });

    await answerQuestion(second.requestId);
    await expect(second.answer).resolves.toMatchObject({ status: 'answered' });
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 2);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
  });

  it('同会话提问加团队启动：收件箱里批掉启动仍标等你确认，答掉提问后才清掉', async () => {
    const { session, runId } = await runningSession('sess-question-and-launch');
    const scope = { sessionId: session.id, runId, treeId: `tree-${runId}` };
    const windowA = openWindow();
    const windowB = openWindow();
    const question = await askQuestion(session.id, windowA);
    const launch = await requestLaunch(scope, windowA);
    expect((await loadRow(session)).durableWaitingInput).toBe(true);

    const deliver = installPermissionResponseHandler({
      handlers: new Map(),
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => null,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
    const refreshesBefore = windowB.listRefreshCount();
    await expect(deliver(launch.requestId, 'allow', session.id)).resolves.toMatchObject({
      success: true,
      data: { source: 'team-launch-approval', decision: 'approved' },
    });
    await expect(launch.decision).resolves.toMatchObject({ approved: true });
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 1);
    expect(await loadRow(session)).toMatchObject({ status: 'running', durableWaitingInput: true });

    await answerQuestion(question.requestId);
    await expect(question.answer).resolves.toMatchObject({ status: 'answered' });
    expect(windowB.listRefreshCount()).toBe(refreshesBefore + 2);
    const reloadedB = await loadRow(session);
    expect(reloadedB.status).toBe('running');
    expect(reloadedB.durableWaitingInput).toBeUndefined();
  });
});
