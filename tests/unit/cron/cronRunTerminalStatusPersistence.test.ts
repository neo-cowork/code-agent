// 定时运行的终态由 settlePrimaryRunSessionStatus 落库。收尾必须走生产入口
// executeCronAgentAction → releaseSettledSession，不能再把 sessions.status 写回 idle，
// 也不能改那次终态的 updated_at。同一会话的写入轨迹要能证明：终态先落库，清理后仍是那一行。
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentAction, CronJobDefinition } from '../../../src/shared/contract/cron';
import type { Session } from '../../../src/shared/contract';
import { IPC_CHANNELS } from '../../../src/shared/ipc/legacy-channels';

vi.unmock('better-sqlite3');

const testState = vi.hoisted(() => {
  // vi.hoisted 在 ESM import 初始化之前执行，这里用不到文件顶部的 import。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeFs = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodeOs = require('node:os') as typeof import('node:os');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodePath = require('node:path') as typeof import('node:path');
  const userDataPath = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'cron-terminal-status-'));
  const previousCliMode = process.env.CODE_AGENT_CLI_MODE;
  const previousWebMode = process.env.CODE_AGENT_WEB_MODE;
  // setup 把 CLI 模式打开后，better-sqlite3 装载器直接返回 null。这条回归要真 SQLite。
  delete process.env.CODE_AGENT_CLI_MODE;
  process.env.CODE_AGENT_WEB_MODE = '1';
  return {
    userDataPath,
    previousCliMode,
    previousWebMode,
    frames: [] as unknown[][],
    session: null as { id: string; workingDirectory?: string } | null,
  };
});

vi.mock('electron', () => ({
  hasInteractiveUi: () => false,
  setBrowserWindowInteractionProbe: () => {},
  broadcastToRenderer: (...args: unknown[]) => { testState.frames.push(args); },
  app: {
    getPath: (name: string) => name === 'userData' ? testState.userDataPath : path.join(os.tmpdir(), `cron-terminal-status-${name}`),
    getAppPath: () => process.cwd(),
    getName: () => 'code-agent-test',
    getVersion: () => '0.0.0-test',
    isPackaged: false,
    on: () => {},
    once: () => {},
    quit: () => {},
  },
  AppWindow: class MockBrowserWindow {
    static getAllWindows() { return []; }
    static getFocusedWindow() { return null; }
    webContents = { send: () => {} };
    on() { return this; }
    once() { return this; }
  },
  ipcHost: { on: () => {}, once: () => {}, handle: () => {}, removeHandler: () => {} },
  clipboard: {
    readText: () => '',
    readImage: () => ({ isEmpty: () => true, toDataURL: () => '' }),
    writeText: () => {},
  },
  globalShortcut: { register: () => true, unregister: () => {} },
  nativeImage: { createFromDataURL: () => ({ isEmpty: () => true }) },
  shell: { openExternal: () => Promise.resolve() },
}));

vi.mock('../../../src/host/cron/cronAgentSession', () => ({
  createCronAgentSession: async () => {
    if (!testState.session) throw new Error('createCronAgentSession called before the session row was inserted');
    return testState.session;
  },
}));

import { ModelRouter } from '../../../src/host/model/modelRouter';
import { AgentOrchestrator } from '../../../src/host/agent/agentOrchestrator';
import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
import { StreamHandler } from '../../../src/host/agent/runtime/streamHandler';
import { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { getLangfuseService } from '../../../src/host/services';
import { BackgroundTaskLedger } from '../../../src/host/task/backgroundTaskLedger';
import { SqliteBackgroundTaskStore } from '../../../src/host/task/backgroundTaskStore';
import { CronService } from '../../../src/host/cron/cronService';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { AgentAppServiceImpl } from '../../../src/host/app/agentAppService';
import { getTaskManager, initTaskManager, resetTaskManager, TaskManager } from '../../../src/host/task/TaskManager';
import { DatabaseService, getDatabase, initDatabase } from '../../../src/host/services/core/databaseService';
import { getAuthService } from '../../../src/host/services/auth/authService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';

const SUCCESS_TEXT = '会议纪要里的待办已写成三条行动项。';

type TerminalStatus = 'completed' | 'error' | 'interrupted';
type TraceEvent = {
  seq: number;
  phase: 'db-update' | 'cleanup-enter';
  sessionId: string;
  status?: string;
  updatedAt?: number;
};

const trace: TraceEvent[] = [];
let traceSeq = 0;
let caseSeq = 0;

const gate = {
  calls: 0,
  mode: 'success' as 'success' | 'failure' | 'cancel' | 'notDone',
  started: undefined as (() => void) | undefined,
  release: undefined as ((error?: Error) => void) | undefined,
};

function traceLine(event: TraceEvent): void {
  trace.push(event);
  process.stdout.write(`[cron-terminal-trace] ${JSON.stringify(event)}\n`);
}

function record(partial: Omit<TraceEvent, 'seq'>): void {
  traceSeq += 1;
  traceLine({ seq: traceSeq, ...partial });
}

function readRow(sessionId: string): { status: string; updated_at: number } {
  const db = getDatabase().getDb();
  if (!db) throw new Error('database is not open');
  const row = db.prepare('SELECT status, updated_at FROM sessions WHERE id = ?').get(sessionId) as
    | { status: string; updated_at: number }
    | undefined;
  if (!row) throw new Error(`session row missing: ${sessionId}`);
  return row;
}

function ownerId(): string | null {
  return getAuthService().getCurrentUser()?.id ?? null;
}

function insertSession(sessionId: string): void {
  getDatabase().createSessionWithId(sessionId, {
    title: '周会行动项',
    userId: ownerId(),
    modelConfig: { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' },
    createdAt: 1,
    updatedAt: 1,
  });
  testState.session = { id: sessionId };
}

function definitionFor(id: string): { definition: CronJobDefinition; action: AgentAction } {
  const action: AgentAction = {
    type: 'agent',
    agentType: 'default',
    prompt: '读会议纪要，写一份短的行动项报告',
  };
  const definition: CronJobDefinition = {
    id,
    runsOn: 'local',
    name: '周会行动项',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * *' },
    action,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
  };
  return { definition, action };
}

function hostFor(seen: { executionId?: string; sessionId?: string }) {
  return {
    loadJob: (id: string) => definitionFor(id).definition,
    updateJob: vi.fn(async () => undefined),
    deliverCronResult: vi.fn(async () => undefined),
    recordSessionId: vi.fn(async (executionId: string, sessionId: string) => {
      seen.executionId = executionId;
      seen.sessionId = sessionId;
    }),
  };
}

function assertTerminalSurvives(sessionId: string, expected: TerminalStatus): void {
  const terminalWrites = trace.filter((event) =>
    event.phase === 'db-update' && event.sessionId === sessionId && event.status === expected);
  expect(terminalWrites.length, `terminal ${expected} write`).toBeGreaterThan(0);
  const first = terminalWrites[0]!;
  const cleanup = trace.find((event) => event.phase === 'cleanup-enter' && event.sessionId === sessionId);
  expect(cleanup, 'cleanup entered').toBeTruthy();
  expect(cleanup!.seq).toBeGreaterThan(first.seq);
  expect(cleanup!.status).toBe(expected);
  expect(Number(cleanup!.updatedAt)).toBe(Number(first.updatedAt));
  const laterStatus = trace.filter((event) =>
    event.phase === 'db-update'
    && event.sessionId === sessionId
    && event.seq > first.seq
    && event.status !== undefined
    && event.status !== expected);
  expect(laterStatus).toEqual([]);
  const laterStamp = trace.filter((event) =>
    event.phase === 'db-update'
    && event.sessionId === sessionId
    && event.seq > first.seq
    && event.updatedAt !== undefined
    && Number(event.updatedAt) !== Number(first.updatedAt));
  expect(laterStamp).toEqual([]);
  const row = readRow(sessionId);
  expect(row.status).toBe(expected);
  expect(Number(row.updated_at)).toBe(Number(first.updatedAt));
  process.stdout.write(`[cron-terminal-row] ${JSON.stringify({ sessionId, ...row })}\n`);
}

function isSessionUpdated(args: unknown[]): args is [string, { sessionId?: string; updates?: { status?: string } }] {
  return args[0] === IPC_CHANNELS.SESSION_UPDATED && typeof args[1] === 'object' && args[1] !== null;
}

function assertTerminalBroadcast(sessionId: string, expected: TerminalStatus): void {
  const frames = testState.frames.filter(isSessionUpdated).filter((args) => args[1].sessionId === sessionId);
  process.stdout.write(`[cron-terminal-broadcast] ${JSON.stringify(frames)}\n`);
  const terminalIndex = frames.findIndex((args) => args[1].updates?.status === expected);
  expect(terminalIndex).toBeGreaterThanOrEqual(0);
  const idleAfter = frames.slice(terminalIndex + 1).some((args) => args[1].updates?.status === 'idle');
  expect(idleAfter).toBe(false);
}

function assertRuntimeReleased(sessionId: string): void {
  const tm = getTaskManager();
  expect(tm.getStats().running).toBe(0);
  expect(tm.getOrchestrator(sessionId)).toBeUndefined();
  expect(tm.getWaitingQueue()).not.toContain(sessionId);
  expect(tm.getAllStates().has(sessionId)).toBe(false);
}

describe('scheduled run terminal status survives production cleanup', () => {
  beforeAll(async () => {
    const database = await initDatabase();
    const ownDb = path.join(testState.userDataPath, 'code-agent.db');
    if (!fs.existsSync(ownDb)) {
      throw new Error(`sqlite did not open in the isolated dir ${ownDb} (dbPath via ready=${database.isReady})`);
    }
  }, 120_000);

  afterAll(async () => {
    getDatabase().close();
    await getSessionManager().dispose();
    if (testState.previousCliMode === undefined) delete process.env.CODE_AGENT_CLI_MODE;
    else process.env.CODE_AGENT_CLI_MODE = testState.previousCliMode;
    if (testState.previousWebMode === undefined) delete process.env.CODE_AGENT_WEB_MODE;
    else process.env.CODE_AGENT_WEB_MODE = testState.previousWebMode;
    fs.rmSync(testState.userDataPath, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    trace.length = 0;
    traceSeq = 0;
    testState.frames.length = 0;
    testState.session = null;
    gate.calls = 0;
    gate.mode = 'success';
    gate.started = undefined;
    gate.release = undefined;
    resetTaskManager();
    initTaskManager();
    getTaskManager().initialize({
      configService: {
        getSettings: () => ({
          permissions: { autoApprove: { read: true, write: true, execute: false, network: false } },
          models: { default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'neohorse-1.5-flash-preview' } } },
          ui: { language: 'zh' },
        }),
        getApiKey: () => 'fixture-key',
        getServiceApiKey: () => '',
        isDevModeAutoApproveEnabled: () => false,
      } as never,
      onAgentEvent: () => undefined,
    });
    const originalUpdate = DatabaseService.prototype.updateSession;
    vi.spyOn(DatabaseService.prototype, 'updateSession').mockImplementation(function (
      this: DatabaseService,
      sessionId: string,
      updates: Partial<Session>,
      options?: { syncOrigin?: 'local' | 'remote'; isDeleted?: boolean },
    ) {
      if (typeof updates.status === 'string' || typeof updates.updatedAt === 'number') {
        record({
          phase: 'db-update',
          sessionId,
          ...(typeof updates.status === 'string' ? { status: updates.status } : {}),
          ...(typeof updates.updatedAt === 'number' ? { updatedAt: updates.updatedAt } : {}),
        });
      }
      return originalUpdate.call(this, sessionId, updates, options);
    });
    const originalRelease = TaskManager.prototype.releaseSettledSession;
    vi.spyOn(TaskManager.prototype, 'releaseSettledSession').mockImplementation(function (this: TaskManager, sessionId: string) {
      const row = readRow(sessionId);
      record({ phase: 'cleanup-enter', sessionId, status: row.status, updatedAt: Number(row.updated_at) });
      return originalRelease.call(this, sessionId);
    });
    vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation((async (_messages, _tools, _config, _onStream, signal) => {
      gate.calls += 1;
      if (gate.calls > 1) {
        if (signal?.aborted || gate.mode === 'cancel') return { type: 'text' as const, content: '', finishReason: 'end_turn' };
        throw new Error('cron-terminal-model-failed');
      }
      return await new Promise<{ type: 'text'; content: string; finishReason: 'end_turn'; usage: { inputTokens: number; outputTokens: number } }>((resolve, reject) => {
        const failAborted = () => {
          const error = new Error('aborted');
          error.name = 'AbortError';
          reject(error);
        };
        gate.release = (error?: Error) => {
          signal?.removeEventListener('abort', failAborted);
          if (error) reject(error);
          else resolve({
            type: 'text',
            content: gate.mode === 'notDone' ? 'No sources connected.\n<cron_summary>\noutcome: not_done\n</cron_summary>' : SUCCESS_TEXT,
            finishReason: 'end_turn',
            usage: { inputTokens: 12, outputTokens: 8 },
          });
        };
        if (signal?.aborted) failAborted();
        else signal?.addEventListener('abort', failAborted, { once: true });
        gate.started?.();
      });
    }) as ModelRouter['inference']);
    // 记忆 / 规划 / 开跑装配不参与终态落库。桩掉它们，避免这一条回归去打外部模型以外的启动链。
    vi.spyOn(ConversationRuntime.prototype, 'initializeRun').mockImplementation(async function (this: ConversationRuntime, prompt) {
      const runtime = (this as unknown as { ctx: RuntimeContext }).ctx;
      runtime.turn.beginRun(prompt);
      return { langfuse: getLangfuseService(), isSimpleTask: true, genNum: 8 } as never;
    });
    vi.spyOn(StreamHandler.prototype, 'injectContextualMemory').mockResolvedValue(undefined);
    vi.spyOn(StreamHandler.prototype, 'injectPlanContext').mockResolvedValue(undefined);
  });

  afterEach(async () => {
    resetTaskManager();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  async function runScheduled(mode: 'success' | 'failure' | 'cancel'): Promise<string> {
    caseSeq += 1;
    const sessionId = `cron-terminal-${mode}-${caseSeq}`;
    const executionId = `exec-terminal-${mode}-${caseSeq}`;
    insertSession(sessionId);
    expect(readRow(sessionId).status).toBe('idle');
    gate.mode = mode;
    const started = new Promise<void>((resolve) => { gate.started = resolve; });
    const seen: { executionId?: string; sessionId?: string } = {};
    const { definition, action } = definitionFor(`job-${mode}-${caseSeq}`);
    const tm = getTaskManager();
    const run = executeCronAgentAction(hostFor(seen), definition, action, executionId);
    await Promise.race([
      started,
      run.then(() => { throw new Error('scheduled run finished before inference started'); }, (error: unknown) => {
        throw new Error(`scheduled run failed before inference started: ${error instanceof Error ? error.message : String(error)}`);
      }),
    ]);
    expect(gate.calls).toBe(1);
    expect(tm.getStats().running).toBe(1);
    expect(tm.getOrchestrator(sessionId)).toBeDefined();
    expect(seen).toEqual({ executionId, sessionId });
    if (mode === 'success') gate.release?.();
    if (mode === 'failure') gate.release?.(new Error('cron-terminal-model-failed'));
    if (mode === 'cancel') {
      const app = new AgentAppServiceImpl(getTaskManager, () => null, () => null, vi.fn());
      await app.cancel(sessionId);
    }
    if (mode === 'failure') {
      await expect(run).rejects.toThrow('cron-terminal-model-failed');
    } else {
      await run;
    }
    await tm.whenAgentEventsSettled(sessionId);
    return sessionId;
  }

  it('persists cron_not_done on the execution linked to the error session (FB-4605)', async () => {
    const sessionId = 'cron-terminal-not-done';
    insertSession(sessionId);
    gate.mode = 'notDone';
    gate.started = () => gate.release?.();
    const service = new CronService();
    try {
      const { definition } = definitionFor('missing-sources');
      const job = await service.createJob({ ...definition, enabled: false });
      const run = await service.triggerJob(job.id);
      expect(run?.sessionId).toBe(sessionId);
      assertTerminalSurvives(sessionId, 'error');
      const row = getDatabase().getDb()!.prepare(`
        SELECT s.status AS session_status, e.status, e.error, json_extract(e.result, '$.digest.notDone') AS not_done
        FROM cron_executions e JOIN sessions s ON s.id = e.session_id
        WHERE e.id = ? AND e.job_id = ? AND s.id = ?
      `).get(run!.id, job.id, sessionId);
      expect(row).toEqual({ session_status: 'error', status: 'incomplete', error: 'cron_not_done', not_done: 1 });
      expect(run).toMatchObject({ status: 'incomplete', error: 'cron_not_done', result: { digest: { notDone: true } } });
      const ledger = new BackgroundTaskLedger({ store: new SqliteBackgroundTaskStore(getDatabase().getDb()!) });
      const id = `cron:${run!.id}`;
      const task = ledger.getTask(id);
      expect(task).toMatchObject({ id, sessionId, metadata: { cronStatus: 'incomplete' } });
      expect(task?.summary).toBeUndefined();
      expect(task?.failure).toBeUndefined();
      expect(ledger.listTasks({ source: 'cron' })).toContainEqual(task);
    } finally {
      await service.dispose();
    }
  }, 30_000);

  it('keeps completed after the production cleanup', async () => {
    const sessionId = await runScheduled('success');
    assertTerminalSurvives(sessionId, 'completed');
    assertTerminalBroadcast(sessionId, 'completed');
    assertRuntimeReleased(sessionId);
  }, 30_000);

  it('keeps error after the production cleanup and still propagates the failure', async () => {
    const sessionId = await runScheduled('failure');
    assertTerminalSurvives(sessionId, 'error');
    assertTerminalBroadcast(sessionId, 'error');
    assertRuntimeReleased(sessionId);
  }, 30_000);

  it('keeps interrupted after the production cleanup when Stop cancels the run', async () => {
    const sessionId = await runScheduled('cancel');
    assertTerminalSurvives(sessionId, 'interrupted');
    assertTerminalBroadcast(sessionId, 'interrupted');
    assertRuntimeReleased(sessionId);
  }, 30_000);

  it('still persists idle for an ordinary user-started TaskManager run', async () => {
    caseSeq += 1;
    const sessionId = `manual-idle-${caseSeq}`;
    insertSession(sessionId);
    vi.spyOn(AgentOrchestrator.prototype, 'sendMessage').mockResolvedValue(undefined as never);
    await getTaskManager().startTask(sessionId, '帮我整理这三条会议待办');
    const running = trace.find((event) => event.phase === 'db-update' && event.sessionId === sessionId && event.status === 'running');
    const idle = [...trace].reverse().find((event) => event.phase === 'db-update' && event.sessionId === sessionId && event.status === 'idle');
    expect(running).toBeTruthy();
    expect(idle).toBeTruthy();
    expect(idle!.seq).toBeGreaterThan(running!.seq);
    expect(trace.some((event) => event.phase === 'cleanup-enter' && event.sessionId === sessionId)).toBe(false);
    const row = readRow(sessionId);
    expect(row.status).toBe('idle');
    expect(Number(row.updated_at)).toBe(Number(idle!.updatedAt));
    expect(getTaskManager().getSessionState(sessionId).status).toBe('idle');
    process.stdout.write(`[cron-terminal-manual-row] ${JSON.stringify({ sessionId, status: row.status, updated_at: row.updated_at, runtime: getTaskManager().getSessionState(sessionId).status })}\n`);
  }, 30_000);
});
