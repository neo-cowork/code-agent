import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../../src/host/services/core/repositories/PendingApprovalRepository';
import { DurableRunReadService, projectDurableRunToSessionPayload } from '../../../../src/host/app/durableRunReadService';
import { resolveDurableRunRollout } from '../../../../src/host/app/durableRunRollout';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { cancelRunsOnStopIntentShutdown } from '../../../../src/host/runtime/stopIntentShutdownCancel';
import * as quitIntent from '../../../../src/host/services/daemon/quitIntent';
import { DatabaseService } from '../../../../src/host/services/core/databaseService';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../../src/host/services/core/database/migrations';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import {
  SessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import {
  getBackgroundTaskLedger,
  resetBackgroundTaskLedgerForTest,
} from '../../../../src/host/task/backgroundTaskLedger';
import { SqliteBackgroundTaskStore } from '../../../../src/host/task/backgroundTaskStore';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { runStartupSweeps } from '../../../../src/web/startupSweeps';
import { resolveBackgroundRunTerminal } from '../../../../src/host/task/backgroundRunOutcome';
import { sensitiveStepHandbackResolution } from '../../../../src/host/permissions/cuaSensitiveStep';
import {
  ENTRY_CLAIMS, HELPER_TEXT_SOURCES, INVOICE_LINE, NONSENSE, PASSWORD_RECEIPT, REMAINING_WORK, helperFinalText,
} from '../../task/handbackReceiptClaims';
import type { TaskManager } from '../../../../src/host/task/TaskManager';
import { BACKGROUND_TASK_BROWSER_TAKEOVER } from '../../../../src/shared/constants';
import type { AgentEvent, Message } from '../../../../src/shared/contract';

const coreDatabase = vi.hoisted(() => ({ current: null as unknown }));
const uiLanguage = vi.hoisted(() => ({ value: 'zh' as 'zh' | 'en' }));
const authHarness = vi.hoisted(() => ({
  user: null as { id: string } | null,
  callbacks: [] as Array<(user: { id: string } | null, status: string) => void>,
}));

vi.mock('../../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDatabase: () => {
    if (!coreDatabase.current) throw new Error('core database unavailable');
    return coreDatabase.current;
  },
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getSettings: () => ({ ui: { language: uiLanguage.value } }) }),
}));
vi.mock('../../../../src/host/services/core/configService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getSettings: () => ({ ui: { language: uiLanguage.value } }) }),
}));
vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({
    getCurrentUser: () => authHarness.user,
    addAuthChangeCallback: (callback: (user: { id: string } | null, status: string) => void) => {
      authHarness.callbacks.push(callback);
      return () => {
        const index = authHarness.callbacks.indexOf(callback);
        if (index > -1) authHarness.callbacks.splice(index, 1);
      };
    },
  }),
}));
vi.mock('../../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => null,
  isSupabaseInitialized: () => false,
}));

import { getSessionManager } from '../../../../src/host/services/infra/sessionManager';

const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const SESSION_ID = 'session-restart-a';

/** startBackgroundTask 永不 settle：模拟宿主在任务运行中被杀。 */
class HangingTaskManager extends EventEmitter {
  getBackgroundTaskState = vi.fn(() => ({ status: 'running' }));
  startBackgroundTask = vi.fn().mockReturnValue(new Promise(() => undefined));
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents = vi.fn((_observer: (sessionId: string, event: AgentEvent, taskId: string) => void) => () => undefined);
}

describe('指挥台任务：宿主重启后的收口', () => {
  let tmpDir: string;
  let previousDataDir: string | undefined;
  let coreDb: DatabaseService;
  let connection: Database.Database;
  const startupLog = { info: vi.fn(), warn: vi.fn() };

  function openDatabase(): void {
    coreDb = new DatabaseService();
    connection = new Database(path.join(tmpDir, 'code-agent.db'));
    connection.pragma('journal_mode = WAL');
    applySchema(connection, logger as never);
    applySessionsMigrations(connection, logger as never);
    const durableRunRepository = new DurableRunRepository(connection);
    durableRunRepository.migrate();
    Object.assign(coreDb as unknown as Record<string, unknown>, {
      db: connection,
      durableRunRepository,
      pendingApprovalRepo: new PendingApprovalRepository(connection),
      sessionRepo: new SessionRepository(connection),
    });
    vi.spyOn(coreDb, 'logAuditEvent').mockImplementation(() => undefined);
    coreDatabase.current = coreDb;
  }

  function closeDatabase(): void {
    try { connection.close(); } catch { /* noop */ }
    coreDatabase.current = null;
  }

  /** 「重启」：丢掉所有内存对象，在同一数据目录/DB 文件上重建，然后跑宿主启动收口入口。 */
  async function restartHost(): Promise<void> {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    getSessionManager().clearCache();
    closeDatabase();
    openDatabase();
    await runStartupSweeps(startupLog);
  }

  async function transcript(): Promise<Message[]> {
    const session = await getSessionManager().getSession(SESSION_ID, 100);
    return (session?.messages ?? []).filter((m) => m.content.startsWith(uiLanguage.value === 'en' ? '[Task result] ' : '[任务结果]'));
  }

  async function spawnHangingTask(wake = vi.fn().mockResolvedValue(undefined), manager = new HangingTaskManager()): Promise<SessionCommandCenter> {
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: wake,
    });
    const result = await center.spawn({
      sessionId: SESSION_ID,
      title: '后台调研',
      shortName: 'researcher',
      laneKey: 'lane-a',
      submissionKey: 'sub-a',
      prompt: 'do it',
      workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
    });
    expect(result.outcome).toBe('started');
    return center;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmd-center-restart-'));
    process.env.CODE_AGENT_DATA_DIR = tmpDir;
    uiLanguage.value = 'zh';
    authHarness.user = null;
    authHarness.callbacks.length = 0;
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    getSessionManager().clearCache();
    openDatabase();
    coreDb.createSessionWithId(SESSION_ID, {
      title: 'restart',
      modelConfig: { provider: 'zhipu', model: 'glm-5' },
    });
    getBackgroundTaskLedger().setStore(new SqliteBackgroundTaskStore(connection));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetSessionCommandCenterForTest();
    resetBackgroundTaskLedgerForTest();
    getSessionManager().clearCache();
    closeDatabase();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('cancels a persisted takeover when startup finds no surviving park or running marker', async () => {
    getBackgroundTaskLedger().upsertTask({
      id: 'orphaned-takeover',
      source: 'session_command_center',
      sessionId: SESSION_ID,
      title: 'Check orders',
      toolCallId: 'takeover-delegate-call',
      status: 'failed',
      summary: 'Waiting for you',
      failure: { reason: BACKGROUND_TASK_BROWSER_TAKEOVER, message: 'Waiting for you' },
    });
    getBackgroundTaskLedger().addOutputRef({
      taskId: 'orphaned-takeover', type: 'url', uri: 'http://example.test/portal', label: 'Purchasing portal',
    });
    await restartHost();
    const recovered = getBackgroundTaskLedger().getTask('orphaned-takeover');
    expect(recovered).toMatchObject({
      status: 'cancelled', summary: '', source: 'session_command_center', sessionId: SESSION_ID,
      title: 'Check orders', toolCallId: 'takeover-delegate-call',
      outputRefs: [expect.objectContaining({ uri: 'http://example.test/portal' })],
    });
    expect(recovered?.failure).toBeUndefined();
    expect(await transcript()).toHaveLength(0);
  });

  it('同会话中只保留待批任务，其他中断任务仍有回执', async () => {
    const { markSessionCommandTaskRunning } = await import('../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery');
    for (const id of ['mine', 'other']) {
      markSessionCommandTaskRunning({ id, sessionId: SESSION_ID, shortName: id, title: id, createdAt: Date.now() });
    }
    coreDb.getPendingApprovalRepo().insert({
      id: 'review', kind: 'tool_approval', agentId: 'mine', coordinatorId: SESSION_ID, agentName: null,
      payload: { sessionId: SESSION_ID, nativeRunId: 'mine', toolCallId: 'check', requestedAt: Date.now() },
      submittedAt: Date.now(),
    });
    await restartHost();
    expect((await transcript()).map(m => m.id)).toEqual(['session-task-result-interrupted-other']);
    expect(getBackgroundTaskLedger().getTask('mine')).toBeNull();
  });

  it('运行中被重启打断：下次启动在原会话补且只补一条失败消息，第二次启动不再写', async () => {
    await spawnHangingTask();
    expect(await transcript()).toHaveLength(0);

    await restartHost();
    const afterFirst = await transcript();
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0].content).toContain('researcher｜已失败｜');
    expect(afterFirst[0].content).toContain('应用重启');
    expect(afterFirst[0].metadata).toMatchObject({
      backgroundTaskResult: { status: 'failed', shortName: 'researcher' },
      backgroundTaskInterrupted: { taskId: expect.any(String) },
    });
    const ledgerTask = getBackgroundTaskLedger().getTask(
      (afterFirst[0].metadata as { backgroundTaskResult: { taskId: string } }).backgroundTaskResult.taskId,
    );
    expect(ledgerTask?.status).toBe('failed');
    expect(ledgerTask?.failure?.reason).toBe('session_command_task_interrupted_by_restart');

    await restartHost();
    expect(await transcript()).toHaveLength(1);
  });

  async function seedLeasedChild() {
    const center = await spawnHangingTask();
    const taskId = center.list(SESSION_ID)[0].id;
    const registry = new RunRegistry();
    const stores = coreDb.getDurableRunRepository();
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    registry.configureDurableKernel(new DurableRunKernel({
      stores, ownerId: 'host', processInstanceId: 'previous', leaseDurationMs: 100,
    }));
    const context = { sessionId: SESSION_ID, workspace: tmpDir, cwd: tmpDir };
    await registry.startDurable({ ...context, runId: 'parent' }, now);
    await registry.startAuxiliaryDurableChild({ ...context, runId: taskId }, 'parent', now);
    registry.clear();
    center.dispose();
    return { taskId, stores, now, clock };
  }

  it('recovers an interrupted child on a second boot after lease expiry without a second notice', async () => {
    const { taskId, stores, now, clock } = await seedLeasedChild();
    const live = await stores.get(taskId);
    clock.mockReturnValue(now + 50);
    await restartHost();
    expect(await coreDb.getDurableRunRepository().get(taskId)).toEqual(live);
    const first = await transcript();
    expect(first.map(m => m.id)).toEqual([`session-task-result-interrupted-${taskId}`]);
    // No sweep in between. The old connection is closed and its deferred jobs cannot help.
    clock.mockReturnValue(now + 101);
    await restartHost();
    expect((await coreDb.getDurableRunRepository().get(taskId))?.status).toBe('cancelled');
    expect(await transcript()).toEqual(first);
  });

  it('session replay distinguishes an interrupted child awaiting lease expiry from live work and approvals', async () => {
    const { taskId } = await seedLeasedChild();
    const replay = async (approval = false) => {
      const reader = new DurableRunReadService(resolveDurableRunRollout({}), coreDb.getDurableRunRepository(), undefined, () => approval);
      return projectDurableRunToSessionPayload(await reader.readSessionReplay(SESSION_ID, () => ({})));
    };
    expect((await replay()).status).toBe('running');
    await restartHost();
    expect(await replay(true)).toMatchObject({ durableWaitingInput: true });
    expect(await replay()).toEqual({ status: 'interrupted' });
    expect((await coreDb.getDurableRunRepository().get(taskId))?.status).toBe('running');
  });

  async function shutdown(center: SessionCommandCenter, onStop: () => void) {
    vi.spyOn(quitIntent, 'getDaemonQuitIntent').mockReturnValue('stop');
    center.beginStopIntentShutdown();
    await cancelRunsOnStopIntentShutdown(new RunRegistry(), {
      center,
      manager: {
        getBackgroundTaskState: () => ({ status: 'running' }),
        cancelBackgroundTask: async () => true,
        cancelSessionBackgroundWork: async () => onStop(),
      },
      log: vi.fn(),
    });
    center.dispose();
  }

  it.each(['zh', 'en'] as const)('stop intent reports one interruption across two boots (%s)', async language => {
    uiLanguage.value = language;
    const manager = new HangingTaskManager();
    const center = await spawnHangingTask(undefined, manager);
    const taskId = center.list(SESSION_ID)[0].id;
    await shutdown(center, () => {
      manager.emit('task_cancelled', { type: 'task_cancelled', sessionId: SESSION_ID, data: { taskId } });
    });
    for (let boot = 0; boot < 2; boot++) {
      await restartHost();
      const messages = (await getSessionManager().getSession(SESSION_ID, 100))!.messages;
      expect(messages.map(m => m.id)).toEqual([`session-task-result-interrupted-${taskId}`]);
      expect(messages[0].content).toContain(language === 'zh' ? '已被中断' : 'was interrupted');
      expect(messages[0].metadata?.backgroundTaskInterrupted).toEqual({ taskId });
      expect(getBackgroundTaskLedger().getTask(taskId)?.failure?.reason).toBe('session_command_task_interrupted_by_restart');
    }
  });

  it.each(['cancelled', 'completed'] as const)('stop intent preserves prior %s settlement', async status => {
    const manager = new HangingTaskManager();
    const center = await spawnHangingTask(undefined, manager);
    const taskId = center.list(SESSION_ID)[0].id;
    if (status === 'cancelled') await center.cancel(SESSION_ID, taskId);
    const type = `task_${status}`;
    manager.emit(type, { type, sessionId: SESSION_ID, data: { taskId, conclusion: 'ok' } });
    await vi.waitFor(async () => expect(await transcript()).toHaveLength(1));
    await shutdown(center, vi.fn());
    await restartHost();
    await restartHost();
    const messages = await transcript();
    expect(messages.map(m => m.id)).toEqual([`session-task-result-${taskId}`]);
    expect(messages[0].metadata?.backgroundTaskResult).toMatchObject({ status });
    expect(messages[0].metadata?.backgroundTaskInterrupted).toBeUndefined();
  });

  it('英文界面写英文句子', async () => {
    uiLanguage.value = 'en';
    await spawnHangingTask();
    await restartHost();
    const messages = await transcript();
    expect(messages).toHaveLength(1);
    expect(messages[0].content).toContain('restarted');
  });

  it('projects distinct tool calls across iterations and persists the count at settlement', async () => {
    const manager = new HangingTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    try {
      await center.spawn({
        sessionId: SESSION_ID, title: 'Weekly report', shortName: 'report', laneKey: 'report',
        submissionKey: 'report', prompt: 'Summarize the notes',
        workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
      });
      const taskId = center.list(SESSION_ID)[0].id;
      const [observe] = manager.observeAgentEvents.mock.calls[0];
      for (const toolCallId of ['1', '2', '3', '4', '5', '6', '7', '1', undefined]) {
        observe(SESSION_ID, {
          type: 'task_progress',
          data: { turnId: 'turn-a', phase: 'tool_running', tool: 'Read', toolIndex: 0, toolTotal: 1, toolCallId },
        }, taskId);
      }
      expect(getBackgroundTaskLedger().getTask(taskId)?.progress).toMatchObject({ toolSteps: 7, current: 1, total: 1 });

      manager.emit('task_completed', {
        type: 'task_completed', sessionId: SESSION_ID, data: { taskId, conclusion: 'Report written' },
      });
      await vi.waitFor(async () => expect(await transcript()).toHaveLength(1));
      closeDatabase();
      openDatabase();
      const stored = new SqliteBackgroundTaskStore(connection).loadTerminalTask(taskId);
      expect(stored).toMatchObject({ status: 'completed', progress: { toolSteps: 7, current: 1, total: 1 } });
    } finally {
      center.dispose();
    }
  });

  it('正常结算的任务不留标记：重启后不会再补消息', async () => {
    const manager = new HangingTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    await center.spawn({
      sessionId: SESSION_ID, title: 't', shortName: 'quick', laneKey: 'l', submissionKey: 's', prompt: 'p',
      workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
    });
    const taskId = center.list(SESSION_ID)[0].id;
    manager.emit('task_completed', { type: 'task_completed', sessionId: SESSION_ID, data: { taskId, conclusion: 'ok' } });
    await vi.waitFor(async () => expect(await transcript()).toHaveLength(1));

    expect((await transcript())[0].metadata?.backgroundTaskInterrupted).toBeUndefined();
    await restartHost();
    expect(await transcript()).toHaveLength(1);
  });

  it('唤醒前台失败：会话里仍恰好有一条该任务的 [任务结果]', async () => {
    const wake = vi.fn().mockRejectedValue(new Error('no live owner lease'));
    const manager = new HangingTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, { wakeForegroundBrain: wake });
    await center.spawn({
      sessionId: SESSION_ID, title: 't', shortName: 'wakefail', laneKey: 'l', submissionKey: 's', prompt: 'p',
      workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
    });
    const taskId = center.list(SESSION_ID)[0].id;
    manager.emit('task_completed', { type: 'task_completed', sessionId: SESSION_ID, data: { taskId, conclusion: 'done' } });
    await vi.waitFor(() => expect(wake).toHaveBeenCalled());
    await vi.waitFor(async () => expect(await transcript()).toHaveLength(1));
    const [message] = await transcript();
    expect(message.content).toContain('wakefail｜已完成｜');
    expect(message.metadata).toMatchObject({ backgroundTaskResult: { taskId } });
  });

  it('登录恢复窗口里写不进中断消息：账本行照落、标记保留，owner 恢复后补写且只补一条', async () => {
    // 会话归属 u1，当前 owner 为空：重启收口正撞登录恢复窗口。
    coreDb.createSessionWithId('session-owned', {
      title: 'owned', userId: 'u1', modelConfig: { provider: 'zhipu', model: 'glm-5' },
    });
    const ownedTask = {
      sessionId: 'session-owned', title: '后台调研', shortName: 'researcher',
      laneKey: 'lane-o', submissionKey: 'sub-o', prompt: 'do it',
      workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
    };
    const center = new SessionCommandCenter(new HangingTaskManager() as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    await center.spawn(ownedTask);
    const taskId = center.list('session-owned')[0].id;
    const markerFile = path.join(tmpDir, 'session-command-running', `${encodeURIComponent(taskId)}.json`);
    expect(fs.existsSync(markerFile)).toBe(true);

    await restartHost();
    // 标记没被删：中断报告不能跟着写失败一起消失
    expect(fs.existsSync(markerFile)).toBe(true);
    // 账本终态行不依赖会话可读：立刻就有
    const ledgerTask = getBackgroundTaskLedger().getTask(taskId);
    expect(ledgerTask?.status).toBe('failed');
    expect(ledgerTask?.failure?.reason).toBe('session_command_task_interrupted_by_restart');
    // 消息还写不进去
    const ownedTranscript = async () => {
      const session = await getSessionManager().getSession('session-owned', 100);
      return (session?.messages ?? []).filter((m) => m.content.startsWith('[任务结果]'));
    };
    expect(await ownedTranscript()).toHaveLength(0);

    // owner 恢复 → 补写中断行（人话状态词），标记随即清掉
    authHarness.user = { id: 'u1' };
    for (const callback of [...authHarness.callbacks]) callback(authHarness.user, 'authenticated');
    await vi.waitFor(async () => expect((await ownedTranscript()).length).toBe(1));
    const [row] = await ownedTranscript();
    expect(row.content).toContain('researcher｜已失败｜');
    expect(row.content).toContain('应用重启');
    expect(row.metadata).toMatchObject({
      backgroundTaskResult: { taskId, status: 'failed' },
      backgroundTaskInterrupted: { taskId },
    });
    await vi.waitFor(() => expect(fs.existsSync(markerFile)).toBe(false));

    // 再重启一次不会重复补写
    await restartHost();
    expect(await ownedTranscript()).toHaveLength(1);
  });

  it('重试窗口内崩溃：重启恢复按标记里的终态快照补投真实结果，不把 completed 改写成 interrupted failed', async () => {
    // 会话归属 u1、owner 为空：任务正常完成，但 [任务结果] 投影撞登录恢复窗口进入延迟重试。
    coreDb.createSessionWithId('session-crash-window', {
      title: 'crash-window', userId: 'u1', modelConfig: { provider: 'zhipu', model: 'glm-5' },
    });
    const manager = new HangingTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    const spawned = await center.spawn({
      sessionId: 'session-crash-window', title: '后台周报', shortName: '周报',
      laneKey: 'lane-c', submissionKey: 'sub-c', prompt: 'do it',
      workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const taskId = spawned.task.id;
    const markerFile = path.join(tmpDir, 'session-command-running', `${encodeURIComponent(taskId)}.json`);
    manager.emit('task_completed', { type: 'task_completed', sessionId: 'session-crash-window', data: { taskId, conclusion: '周报已写好' } });
    // settle 已把账本终态投成 completed（投影消息本身写不进、进入重试）
    await vi.waitFor(() => expect(getBackgroundTaskLedger().getTask(taskId)?.status).toBe('completed'));
    // 标记还在，且带终态快照（补快照发生在投影失败的 catch 里，异步落）
    await vi.waitFor(() => {
      expect(fs.existsSync(markerFile)).toBe(true);
      expect(JSON.parse(fs.readFileSync(markerFile, 'utf8')).terminal).toMatchObject({ status: 'completed' });
    });

    // 宿主在重试窗口内「崩溃重启」（同数据目录）：恢复不得把 completed 覆盖成 failed(interrupted)
    await restartHost();
    const afterRestart = getBackgroundTaskLedger().getTask(taskId);
    expect(afterRestart?.status).toBe('completed');
    expect(afterRestart?.failure?.reason).toBeUndefined();

    // owner 恢复 → 补投的是真实结果行（已完成 + 真实结论），不是中断句；标记清掉
    const transcript = async () => {
      const session = await getSessionManager().getSession('session-crash-window', 100);
      return (session?.messages ?? []).filter((m) => m.content.startsWith('[任务结果]'));
    };
    authHarness.user = { id: 'u1' };
    for (const callback of [...authHarness.callbacks]) callback(authHarness.user, 'authenticated');
    await vi.waitFor(async () => expect((await transcript()).length).toBeGreaterThanOrEqual(1));
    const rows = await transcript();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(`session-task-result-${taskId}`);
    expect(rows[0].content).toBe('[任务结果] 周报｜已完成｜周报已写好');
    expect(rows[0].metadata).toMatchObject({ backgroundTaskResult: { taskId, status: 'completed' } });
    expect((rows[0].metadata as { backgroundTaskInterrupted?: unknown }).backgroundTaskInterrupted).toBeUndefined();
    await vi.waitFor(() => expect(fs.existsSync(markerFile)).toBe(false));
  });

  // The row written after a restart is the stored receipt. The receipt is built from tool receipts alone, so whatever the
  // helper wrote in its reply body, otherWork or remaining-work reason is absent here as well, and the invoice line
  // appears only when a text entry and a later read of that field prove it.
  const reloadCases = (['zh', 'en'] as const).flatMap(language => [...ENTRY_CLAIMS[language], NONSENSE[language]]
    .flatMap(said => HELPER_TEXT_SOURCES.flatMap(source => [false, true].map(invoice => [language, source, invoice, said] as const))));
  it.each([
    ['zh', 'reason', false, '口令未通过', '你亲手完成了密码步骤。Neo 没有执行这一步。随后 Neo 按了一次回车提交。提交后窗口显示「口令未通过」。'],
    ...reloadCases.map(([language, source, invoice, said]) => [
      language, source, invoice, said, PASSWORD_RECEIPT[language] + (invoice ? `\n\n${INVOICE_LINE[language]}` : ''),
    ] as const),
  ] as const)('带回车提交与同窗结果的交回回执在重启后逐字保留且只补写一条 (%s, %s, 发票回执 %s, %s)', async (language, source, invoice, said, receipt) => {
    uiLanguage.value = language;
    const unfinished = REMAINING_WORK[language];
    const result = said === '口令未通过' ? said : language === 'zh' ? '已签到' : 'Checked in';
    coreDb.createSessionWithId('session-handback-restart', {
      title: 'handback-restart', userId: 'u1', modelConfig: { provider: 'zhipu', model: 'glm-5' },
    });
    const manager = new HangingTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    const spawned = await center.spawn({
      sessionId: 'session-handback-restart', title: '后台签到', shortName: '签到',
      laneKey: 'lane-hb', submissionKey: 'sub-hb', prompt: 'check in',
      workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: tmpDir, role: 'primary', access: 'read_write' }]),
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected admission result');
    const taskId = spawned.task.id;
    const markerFile = path.join(tmpDir, 'session-command-running', `${encodeURIComponent(taskId)}.json`);

    // Replay the helper's words through the real terminal before deferring the row.
    const target = { pid: 42, window_id: 7 };
    const invoices = { pid: 42, window_id: 9 };
    const handback = sensitiveStepHandbackResolution({ kind: 'password', elementLabel: 'Password' }, 'done_by_user');
    const terminal = resolveBackgroundRunTerminal({
      locale: language, artifactCount: 0, workingDirectory: undefined,
      messages: [
        { id: 'a', role: 'assistant', timestamp: 1, content: '', toolCalls: [
          ...(invoice ? [
            { id: 'i', name: 'mcp__cua-driver__type_text', arguments: { ...invoices, text: 'INV-2041' } },
            { id: 'ir', name: 'mcp__cua-driver__get_window_state', arguments: invoices },
          ] : []),
          { id: 'h', name: 'mcp__cua-driver__click', arguments: { ...target, element_index: 1 } },
          { id: 'k', name: 'mcp__cua-driver__press_key', arguments: { ...target, key: 'return' } },
          { id: 'r', name: 'mcp__cua-driver__get_window_state', arguments: target },
        ] },
        { id: 't', role: 'tool', timestamp: 2, content: '', toolResults: [
          ...(invoice ? [
            { toolCallId: 'i', success: true, output: 'ok' },
            { toolCallId: 'ir', success: true, output: `- [3] AXTextField = "INV-2041" (${language === 'zh' ? '发票号' : 'Invoice number'})` },
          ] : []),
          { toolCallId: 'h', success: true, output: handback.result, metadata: { ...handback.metadata, executionStarted: false } },
          { toolCallId: 'k', success: true, output: 'ok' },
          { toolCallId: 'r', success: true, output: `- AXStaticText = "${result}"` },
        ] },
      ],
      finalText: helperFinalText(source, said, 'partial'),
    });
    if (said !== result) expect(JSON.stringify(terminal)).not.toContain(said);
    expect(JSON.stringify(terminal)).not.toContain('INV-2041');
    expect(terminal.type).toBe('task_error');
    expect(terminal.data.sensitiveStepReport).toBe(receipt);
    manager.emit('task_error', {
      type: 'task_error',
      sessionId: 'session-handback-restart',
      data: {
        taskId,
        error: unfinished,
        sensitiveStepReport: terminal.data.sensitiveStepReport,
        outcome: { status: 'partial' },
      },
    });
    await vi.waitFor(() => {
      expect(fs.existsSync(markerFile)).toBe(true);
      expect(JSON.parse(fs.readFileSync(markerFile, 'utf8')).terminal).toMatchObject({
        status: 'failed',
        sensitiveStepReport: receipt,
      });
    });

    await restartHost();

    const assistantRows = async () => {
      const session = await getSessionManager().getSession('session-handback-restart', 100);
      return (session?.messages ?? []).filter((m) => m.id === `session-task-sensitive-step-${taskId}`);
    };
    authHarness.user = { id: 'u1' };
    for (const callback of [...authHarness.callbacks]) callback(authHarness.user, 'authenticated');
    await vi.waitFor(async () => expect((await assistantRows()).length).toBe(1));
    const [reply] = await assistantRows();
    expect(reply.role).toBe('assistant');
    expect(reply.content).toBe(`${receipt}\n\n${unfinished}`);
    await vi.waitFor(() => expect(fs.existsSync(markerFile)).toBe(false));

    // Nothing stored for this session repeats the helper's words or the typed value.
    const stored = JSON.stringify((await getSessionManager().getSession('session-handback-restart', 100))?.messages ?? []);
    if (said !== result) expect(stored).not.toContain(said);
    expect(stored).not.toContain('INV-2041');
    if (!invoice) expect(stored).not.toMatch(/发票|invoice/iu);

    await restartHost();
    expect(await assistantRows()).toHaveLength(1);
    expect((await assistantRows())[0].content).toBe(`${receipt}\n\n${unfinished}`);
  });
});
