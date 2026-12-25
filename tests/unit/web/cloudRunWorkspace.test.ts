import express from 'express';
import http from 'node:http';
import * as fs from 'node:fs/promises';
import { existsSync, mkdirSync, lstatSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { createAgentRouter } from '../../../src/web/routes/agent';
import { planCloudRunWorkspace } from '../../../src/web/routes/cloudRunWorkspace';
import { handleServerError } from '../../../src/web/middleware/serverErrors';
import type { WebRouteLogger } from '../../../src/web/routes/routeTypes';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { createCloudRunLedger, type CloudRunLedger } from '../../../src/host/services/cloudRun/cloudRunLedger';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { getDefaultWorkDirectory } from '../../../src/host/config/configPaths';
import { setDbAvailable } from '../../../src/web/helpers/sessionCache';
import { inMemorySessionsProjection, sessionMessagesProjection } from '../../../src/web/helpers/webSessionStore';
import type { Session } from '../../../src/shared/contract/session';
import { MimoCliAdapter } from '../../../src/host/services/agentEngine/mimoCliAdapter';
import { UNSORTED_PROJECT_ID, type WorkspaceScope } from '../../../src/shared/contract/project';

interface CapturedLoopCall {
  workingDirectory: string;
  modelFacePrompt: string;
  visiblePrompt?: string;
}

const mockCreateAgentLoop = vi.fn();
const mockCreateRunToolExecutor = vi.fn(() => ({ execute: vi.fn() }));
const mockBroadcastSSE = vi.hoisted(() => vi.fn());
/** Lets a test act between listing a file and copying it. */
const beforeCopy = vi.hoisted(() => ({ hook: undefined as ((from: string) => void) | undefined }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      beforeCopy.hook?.(String(args[0]));
      await actual.copyFile(...args);
    },
  };
});
const projectScopes = new Map<string, WorkspaceScope>();
let activeDb: BetterSqlite3.Database | null = null;
let storedSessions = new Map<string, Session>();
const recordedOtherSessions = new Map<string, string>();

const baseSettings = vi.hoisted(() => ({
  permissions: {
    autoApprove: { read: true, write: false, execute: false, network: false },
    devModeAutoApprove: false,
  },
  models: { default: 'openai', providers: {}, routing: {} },
  ui: { language: 'zh' },
}));

vi.mock('../../../src/host/model/quickModel', () => ({
  isQuickModelAvailable: () => false,
  quickTask: vi.fn(),
}));

vi.mock('../../../src/cli/adapter', () => ({
  createCLIAgent: vi.fn(async (opts: { project?: string }) => ({
    getConfig: () => ({
      workingDirectory: opts.project ?? '',
      modelConfig: {
        provider: 'xiaomi',
        model: 'mimo-v2.5-pro',
        apiKey: 'mock-key',
      },
      systemPrompt: '',
    }),
  })),
}));

vi.mock('../../../src/cli/bootstrap', () => ({
  createAgentLoop: (...args: unknown[]) => mockCreateAgentLoop(...args),
  createRunToolExecutor: () => mockCreateRunToolExecutor(),
  getToolExecutor: vi.fn(() => undefined),
}));

vi.mock('../../../src/host/services/core/configService', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/services/core/configService')>(
    '../../../src/host/services/core/configService',
  );
  return {
    ...actual,
    getConfigService: () => ({
      onSettingsUpdated: vi.fn(),
      getSettings: () => baseSettings,
      isDevModeAutoApproveEnabled: () => false,
    }),
  };
});

vi.mock('../../../src/web/helpers/sse', async () => {
  const actual = await vi.importActual<typeof import('../../../src/web/helpers/sse')>(
    '../../../src/web/helpers/sse',
  );
  return {
    ...actual,
    broadcastSSE: mockBroadcastSSE,
  };
});

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getDb: () => activeDb!,
    getSession: (id: string) => storedSessions.get(id) ?? null,
    getMessages: () => [],
    getRecentMessages: () => [],
    getTodos: () => [],
    getSessionForkLineage: () => null,
    getSessionForkWorkspaceScope: () => null,
    listRecordedWorkingDirectories: (exceptSessionId?: string) =>
      [...recordedOtherSessions.entries()]
        .filter(([id]) => id !== exceptSessionId)
        .map(([, dir]) => dir),
    getCloudRunLedger: () => {
      throw new Error('use injected ledger');
    },
  }),
}));

vi.mock('../../../src/host/services/project/projectService', () => ({
  getProjectService: () => ({
    getWorkspaceScope: (projectId: string) => projectScopes.get(projectId),
    getProjectForWorkspace: () => null,
    findProjectForWorkspace: () => null,
  }),
}));

vi.mock('../../../src/host/telemetry', () => ({
  getTelemetryCollector: () => ({
    endSession: vi.fn(),
  }),
}));

const ACCOUNT_ID = 'acct_cloud_ws_test';

const CLOUD_ENV_SELECTION = {
  environmentId: 'env-cloud-ws',
  cwd: '/workspace/placeholder',
  workspaceRoots: ['/workspace/placeholder'],
  config: {
    internet: 'deny' as const,
    credentialPlaceholders: [],
  },
};

function makeSession(overrides: Partial<Session> & { id: string }): Session {
  const now = Date.now();
  return {
    title: '周报整理',
    modelConfig: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('cloud run per-run managed workspace (N-CLOUD-RUN-RETENTION-SRV-WORKSPACE)', () => {
  const originalDataDir = process.env.CODE_AGENT_DATA_DIR;
  let tempRoot: string;
  let dbFile: string;
  let db: BetterSqlite3.Database;
  let ledger: CloudRunLedger;
  let server: http.Server | undefined;
  let baseUrl: string;
  let runRegistry: RunRegistry;
  let sessions: Map<string, Session>;
  let updateSession: Mock<(id: string, updates: Partial<Session>, options?: { commit?: (write: () => void) => void }) => Promise<void>>;
  let getSession: Mock<(id: string) => Promise<Session | null>>;
  let capturedCalls: CapturedLoopCall[];
  let loopBehavior: (callIndex: number, cwd: string, onEvent: (e: { type: string; data: unknown }) => void) => Promise<void>;
  let logger: WebRouteLogger;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cloud-run-ws-route-'));
    const dataDir = path.join(tempRoot, 'data');
    mkdirSync(dataDir, { recursive: true });
    process.env.CODE_AGENT_DATA_DIR = dataDir;

    dbFile = path.join(dataDir, 'agent.db');
    db = new Database(dbFile);
    logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    applySchema(db, logger as unknown as Parameters<typeof applySchema>[1]);
    activeDb = db;
    ledger = createCloudRunLedger({
      db,
      accountResolver: () => ACCOUNT_ID,
    });

    runRegistry = new RunRegistry();
    const durableRepo = new DurableRunRepository(db);
    durableRepo.migrate();
    runRegistry.configureDurableKernel(new DurableRunKernel({
      stores: durableRepo,
      ownerId: 'web-native-host',
      processInstanceId: 'test-cloud-ws',
      leaseDurationMs: 60_000,
    }));
    sessions = new Map();
    storedSessions = sessions;
    capturedCalls = [];
    recordedOtherSessions.clear();
    projectScopes.clear();
    inMemorySessionsProjection.clear();
    sessionMessagesProjection.clear();
    setDbAvailable(true);

    loopBehavior = async (_idx, _cwd, onEvent) => {
      onEvent({ type: 'turn_end', data: null });
    };

    mockCreateAgentLoop.mockReset();
    mockCreateAgentLoop.mockImplementation((config: { workingDirectory: string }, onEvent: (e: { type: string; data: unknown }) => void) => {
      const callIndex = capturedCalls.length;
      return {
        run: vi.fn(async (modelFacePrompt: string, visiblePrompt?: string) => {
          capturedCalls.push({
            workingDirectory: config.workingDirectory,
            modelFacePrompt,
            visiblePrompt,
          });
          await loopBehavior(callIndex, config.workingDirectory, onEvent);
        }),
        cancel: vi.fn(),
        steer: vi.fn(),
      };
    });

    getSession = vi.fn(async (id: string) => sessions.get(id) ?? null);
    updateSession = vi.fn(async (id, updates, options) => {
      const existing = sessions.get(id);
      if (!existing) throw new Error(`Session ${id} not found`);
      const write = () => { sessions.set(id, { ...existing, ...updates }); };
      if (options?.commit) options.commit(write); else write();
    });
    const sessionManager = {
      getSession,
      updateSession,
      createSession: vi.fn(async (input: { id?: string; title?: string; workingDirectory?: string }) => {
        const id = input.id ?? `s-${Date.now()}`;
        const created = makeSession({ id, title: input.title ?? '新对话', workingDirectory: input.workingDirectory });
        sessions.set(id, created);
        return created;
      }),
      getMessages: vi.fn(async () => []),
      addMessageToSession: vi.fn(async (id: string, _message: unknown, createOptions?: Partial<Session>) => {
        if (!sessions.has(id) && createOptions) sessions.set(id, makeSession({ ...createOptions, id }));
        if (!sessions.has(id)) throw new Error(`Session ${id} not found`);
      }),
    };

    const app = express();
    app.use(express.json());
    app.use('/api', createAgentRouter({
      runRegistry,
      pendingLocalToolCalls: new Map(),
      logger,
      tryGetSessionManager: async () => sessionManager,
      tryGetCLISessionManager: async () => sessionManager,
      getSupabaseForSession: async () => null,
      getCloudRunLedger: () => ledger,
    } as Parameters<typeof createAgentRouter>[0]));
    app.use(handleServerError(logger));

    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
    db.close();
    activeDb = null;
    if (originalDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = originalDataDir;
    rmSync(tempRoot, { recursive: true, force: true });
  });

  async function postRun(body: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/api/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text };
  }

  function listLedgerRuns(sessionId: string) {
    return db
      .prepare('SELECT run_id, state, workspace_path FROM cloud_runs WHERE session_id = ? ORDER BY rowid ASC')
      .all(sessionId) as Array<{ run_id: string; state: string; workspace_path: string | null }>;
  }

  it('验收①：云端 run 起跑时建目录并按 runId 可查；排队中为空，提升后落盘且等于 cwd', async () => {
    const sessionId = 'sess-acc-1';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '整理周报', projectId: UNSORTED_PROJECT_ID }));

    let releaseRun1: (() => void) | undefined;
    let run1Started = false;
    loopBehavior = async (idx, _cwd, onEvent) => {
      if (idx === 0) {
        run1Started = true;
        await new Promise<void>((resolve) => { releaseRun1 = resolve; });
      }
      onEvent({ type: 'turn_end', data: null });
    };

    const run1Promise = postRun({
      sessionId,
      prompt: '第一轮整理周报',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });

    let firstPath: string | null | undefined;
    let queuedRunId: string;
    try {
      await waitForCondition(() => run1Started);
      const rowsAfter1 = listLedgerRuns(sessionId);
      expect(rowsAfter1).toHaveLength(1);
      firstPath = ledger.getRun(rowsAfter1[0].run_id)?.workspacePath;
      expect(firstPath).toBeTruthy();
      expect(existsSync(firstPath!)).toBe(true);
      expect(capturedCalls[0].workingDirectory).toBe(firstPath);

      const queued = await postRun({
        sessionId,
        prompt: '第二轮加计划',
        protocolVersion: 'environment-selection/1',
        environmentSelection: CLOUD_ENV_SELECTION,
      });
      expect(queued.status).toBe(202);
      const receipt = JSON.parse(queued.text) as { runId: string; status: string };
      expect(receipt.status).toBe('queued');
      queuedRunId = receipt.runId;
      expect(ledger.getRun(queuedRunId)?.workspacePath).toBeNull();
    } finally {
      releaseRun1?.();
      await run1Promise;
    }
    await waitForCondition(() => capturedCalls.length === 2);
    await waitForCondition(() => ledger.getRun(queuedRunId)?.state === 'succeeded');

    const promotedRecord = ledger.getRun(queuedRunId);
    expect(promotedRecord?.workspacePath).toBeTruthy();
    expect(promotedRecord?.workspacePath).not.toBe(firstPath);
    expect(existsSync(promotedRecord!.workspacePath!)).toBe(true);
    expect(capturedCalls[1].workingDirectory).toBe(promotedRecord!.workspacePath);
  });

  it.each([undefined, 'not-yet-persisted'])('G1: first cloud run creates session %s and the next run seeds from it', async (sessionId) => {
    loopBehavior = async (index, cwd, onEvent) => {
      if (index === 0) writeFileSync(path.join(cwd, 'first.md'), 'first run');
      onEvent({ type: 'turn_end', data: null });
    };
    const cloud = { protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    const first = await postRun({ sessionId, prompt: 'First cloud report', ...cloud });
    expect(first.status).toBe(200);
    const id = sessionId ?? [...sessions.keys()][0];
    expect(id).toBeTruthy();
    const firstPath = listLedgerRuns(id)[0].workspace_path;
    expect(firstPath).toBe(capturedCalls[0].workingDirectory);
    expect(sessions.get(id)?.workingDirectory).toBe(firstPath);
    const second = await postRun({ sessionId: id, prompt: 'Continue the report', ...cloud });
    expect(second.status).toBe(200);
    const secondPath = listLedgerRuns(id)[1].workspace_path;
    expect(secondPath).toBe(capturedCalls[1].workingDirectory);
    expect(secondPath).not.toBe(firstPath);
    expect(readFileSync(path.join(secondPath!, 'first.md'), 'utf8')).toBe('first run');
  });

  it.each([false, true])('G2: a legacy session plan is still recognised after rotation (queued=%s)', async (queued) => {
    const sessionId = 'local-before-cloud';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '连续周报', projectId: UNSORTED_PROJECT_ID }));
    let releaseCloud: (() => void) | undefined;
    loopBehavior = async (index, cwd, onEvent) => {
      if (index === 0) {
        await fs.mkdir(cwd, { recursive: true });
        writeFileSync(path.join(cwd, 'local.md'), 'before cloud');
      }
      if (index === 1) {
        writeFileSync(path.join(cwd, 'cloud.md'), 'first cloud');
        if (queued) await new Promise<void>((resolve) => { releaseCloud = resolve; });
      }
      onEvent({ type: 'turn_end', data: null });
    };
    expect((await postRun({ sessionId, prompt: 'Create a local report' })).status).toBe(200);
    const project = capturedCalls[0].workingDirectory;
    const cloud = { sessionId, project, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    const cloudFirst = postRun({ ...cloud, prompt: 'Extend the local report in the cloud' });
    if (queued) {
      try {
        await waitForCondition(() => Boolean(releaseCloud));
        const second = await postRun({ ...cloud, prompt: 'Continue using the original directory in the request' });
        expect(second.status).toBe(202);
        expect(listLedgerRuns(sessionId)[1].workspace_path).toBeNull();
      } finally {
        releaseCloud?.();
        await cloudFirst;
      }
      await waitForCondition(() => listLedgerRuns(sessionId)[1]?.state === 'succeeded');
    } else {
      expect((await cloudFirst).status).toBe(200);
      expect((await postRun({ ...cloud, prompt: 'Continue using the original directory in the request' })).status).toBe(200);
    }
    const paths = listLedgerRuns(sessionId).map((row) => row.workspace_path);
    expect(paths).toEqual([capturedCalls[1].workingDirectory, capturedCalls[2].workingDirectory]);
    expect(new Set([project, ...paths]).size).toBe(3);
    expect(readFileSync(path.join(paths[1]!, 'cloud.md'), 'utf8')).toBe('first cloud');
    expect(readFileSync(path.join(paths[1]!, 'local.md'), 'utf8')).toBe('before cloud');
    expect(existsSync(path.join(project, 'cloud.md'))).toBe(false);
  });

  it('launches an external engine in the seeded workspace, not its previous cwd', async () => {
    const sessionId = 'external-cloud-session';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '外部运行' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    loopBehavior = async (_index, cwd, onEvent) => {
      writeFileSync(path.join(cwd, 'first.md'), 'first run');
      onEvent({ type: 'turn_end', data: null });
    };
    expect((await postRun({ ...cloud, prompt: 'Create a report' })).status).toBe(200);
    const formerCwd = capturedCalls[0].workingDirectory;
    sessions.get(sessionId)!.engine = { kind: 'mimo_code', cwd: formerCwd, permissionProfile: 'read_only', origin: 'manual', updatedAt: Date.now() };
    // The registry still builds a real adapter; its run is replaced, so this covers what the route hands over.
    const externalRun = vi.spyOn(MimoCliAdapter.prototype, 'run')
      .mockResolvedValue({ runId: 'external-run', sessionId, engine: 'mimo_code', status: 'completed', outputText: 'The report is ready.' });
    onTestFinished(() => externalRun.mockRestore());
    expect((await postRun({ ...cloud, prompt: 'Read the report' })).status).toBe(200);
    expect(listLedgerRuns(sessionId)[1].state).toBe('succeeded');
    const newCwd = listLedgerRuns(sessionId)[1].workspace_path;
    expect(newCwd).not.toBe(formerCwd);
    const canonicalCwd = await fs.realpath(newCwd!);
    expect(externalRun).toHaveBeenCalledWith(expect.objectContaining({
      cwd: canonicalCwd,
      workspaceRoot: canonicalCwd,
      prompt: expect.stringContaining('work on these copies'),
      displayPrompt: 'Read the report',
    }));
  });

  /** Start a run that writes `report.md` into its folder and stays active until released. */
  async function startHeldRun(body: Record<string, unknown>, text: string) {
    let release: (() => void) | undefined;
    let folder = '';
    loopBehavior = async (_index, cwd, onEvent) => {
      folder = cwd;
      await fs.mkdir(cwd, { recursive: true });
      writeFileSync(path.join(cwd, 'report.md'), text);
      await new Promise<void>((resolve) => { release = resolve; });
      onEvent({ type: 'turn_end', data: null });
    };
    const response = postRun(body);
    await waitForCondition(() => release !== undefined);
    return { folder, finish: async () => { release?.(); return response; } };
  }

  const finishAtOnce: typeof loopBehavior = async (_index, _cwd, onEvent) => {
    onEvent({ type: 'turn_end', data: null });
  };

  it('I1: a cloud run refused while a local run is active leaves the session on the local folder', async () => {
    const sessionId = 'conflict-with-local';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '冲突周报' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    const local = await startHeldRun({ sessionId, prompt: 'Write the report locally' }, 'before the cloud request');
    const foldersBefore = await fs.readdir(getDefaultWorkDirectory());
    try {
      const refused = await postRun({ ...cloud, prompt: 'Extend the report in the cloud' });
      expect(refused.status).toBe(409);
      expect(JSON.parse(refused.text).code).toBe('RUN_SESSION_CONFLICT');
      expect(listLedgerRuns(sessionId)).toEqual([expect.objectContaining({ state: 'failed', workspace_path: null })]);
      expect(sessions.get(sessionId)?.workingDirectory).toBe(local.folder);
      expect(await fs.readdir(getDefaultWorkDirectory())).toEqual(foldersBefore);
      // The local run is still working in its own folder after the refusal.
      writeFileSync(path.join(local.folder, 'report.md'), 'finished after the refusal');
    } finally {
      await local.finish();
    }

    loopBehavior = finishAtOnce;
    expect((await postRun({ ...cloud, prompt: 'Try the cloud again' })).status).toBe(200);
    const next = listLedgerRuns(sessionId)[1].workspace_path;
    expect(next).not.toBe(local.folder);
    expect(readFileSync(path.join(next!, 'report.md'), 'utf8')).toBe('finished after the refusal');
  });

  it('I1: the cloud run owns the session while it copies, so a local run cannot write to the old folder meanwhile', async () => {
    const sessionId = 'local-during-copy';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '复制期间' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    loopBehavior = finishAtOnce;
    expect((await postRun({ ...cloud, prompt: 'First cloud report' })).status).toBe(200);

    let finishCopy: (() => void) | undefined;
    const write = updateSession.getMockImplementation()!;
    updateSession.mockImplementationOnce(async (id, updates, options) => {
      await new Promise<void>((resolve) => { finishCopy = resolve; });
      await write(id, updates, options);
    });
    const second = postRun({ ...cloud, prompt: 'Second cloud report' });
    await waitForCondition(() => finishCopy !== undefined);
    try {
      const local = await postRun({ sessionId, prompt: 'Local run during the copy' });
      expect(local.status).toBe(409);
      expect(capturedCalls).toHaveLength(1);
    } finally {
      finishCopy?.();
    }
    expect((await second).status).toBe(200);
    expect(sessions.get(sessionId)?.workingDirectory).toBe(listLedgerRuns(sessionId)[1].workspace_path);
  });

  it('I1: a failed preparation gives the session back before the queued cloud run is promoted', async () => {
    const sessionId = 'failed-then-promoted';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '失败后提升' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    loopBehavior = async (_index, cwd, onEvent) => {
      writeFileSync(path.join(cwd, 'report.md'), 'first');
      onEvent({ type: 'turn_end', data: null });
    };
    expect((await postRun({ ...cloud, prompt: 'First cloud report' })).status).toBe(200);
    loopBehavior = finishAtOnce;

    let failPreparation: (() => void) | undefined;
    updateSession.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
      failPreparation = () => reject(new Error('session row is not writable'));
    }));
    const failing = postRun({ ...cloud, prompt: 'Preparation fails' });
    await waitForCondition(() => failPreparation !== undefined);
    const queued = await postRun({ ...cloud, prompt: 'Queued behind the failure' });
    expect(queued.status).toBe(202);
    let heldWhenSettled: boolean | undefined;
    ledger.onTransition(({ toState }) => {
      if (toState === 'failed') heldWhenSettled ??= runRegistry.getBySessionId(sessionId) !== undefined;
    });
    failPreparation?.();

    const failed = await failing;
    expect(failed.status).toBe(500);
    expect(JSON.parse(failed.text).code).toBe('RUN_WORKSPACE_UNAVAILABLE');
    await waitForCondition(() => ['succeeded', 'failed'].includes(listLedgerRuns(sessionId)[2]?.state));
    const rows = listLedgerRuns(sessionId);
    expect(rows.map((row) => row.state)).toEqual(['succeeded', 'failed', 'succeeded']);
    expect(heldWhenSettled).toBe(false);
    expect(readFileSync(path.join(rows[2].workspace_path!, 'report.md'), 'utf8')).toBe('first');
    expect(db.prepare('SELECT status FROM durable_runs WHERE run_id = (SELECT execution_run_id FROM cloud_runs WHERE run_id = ?)')
      .get(rows[1].run_id)).toEqual({ status: 'failed' });
  });

  it.each(['before the run owned the session', 'during the copy'])('a session folder the user changed %s is not overwritten', async (moment) => {
    const sessionId = 'folder-changed-at-start';
    const chosen = path.join(tempRoot, 'chosen-meanwhile');
    mkdirSync(chosen);
    const stale = makeSession({ id: sessionId, title: '目录变更' });
    const choose = () => sessions.set(sessionId, { ...stale, workingDirectory: chosen });
    if (moment === 'during the copy') {
      sessions.set(sessionId, stale);
      const write = updateSession.getMockImplementation()!;
      updateSession.mockImplementationOnce(async (id, updates, options) => {
        choose();
        await write(id, updates, options);
      });
    } else {
      choose();
      getSession.mockImplementation(async (id) => (runRegistry.getBySessionId(id) ? sessions.get(id) ?? null : stale));
    }
    const response = await postRun({
      sessionId, prompt: 'Create a report', protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(response.status).toBe(500);
    expect(JSON.parse(response.text).code).toBe('RUN_WORKSPACE_UNAVAILABLE');
    expect(sessions.get(sessionId)?.workingDirectory).toBe(chosen);
    expect(await fs.readdir(chosen)).toEqual([]);
    expect(listLedgerRuns(sessionId).map((row) => row.state)).toEqual(['failed']);
    expect(capturedCalls).toHaveLength(0);
  });

  it('does not collect late files from a folder that was deleted and created again by someone else', async () => {
    const sessionId = 'reused-folder';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '目录被复用' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    loopBehavior = finishAtOnce;
    expect((await postRun({ ...cloud, prompt: 'First' })).status).toBe(200);
    expect((await postRun({ ...cloud, prompt: 'Second' })).status).toBe(200);
    const [first] = listLedgerRuns(sessionId).map((row) => row.workspace_path!);
    rmSync(first, { recursive: true });
    mkdirSync(first);
    writeFileSync(path.join(first, 'private.md'), 'belongs to another session');

    expect((await postRun({ ...cloud, prompt: 'Third' })).status).toBe(200);
    expect(await fs.readdir(capturedCalls[2].workingDirectory)).toEqual([]);
  });

  it('leaves a folder alone that another session took over: no late files from it, no run registered on it', async () => {
    const cloud = { protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    sessions.set('previous-owner', makeSession({ id: 'previous-owner', title: '目录被接管' }));
    loopBehavior = finishAtOnce;
    expect((await postRun({ ...cloud, sessionId: 'previous-owner', prompt: 'First' })).status).toBe(200);
    expect((await postRun({ ...cloud, sessionId: 'previous-owner', prompt: 'Second' })).status).toBe(200);
    const taken = listLedgerRuns('previous-owner')[0].workspace_path!;
    sessions.set('new-owner', makeSession({ id: 'new-owner', workingDirectory: taken }));
    writeFileSync(path.join(taken, 'private.md'), 'belongs to the other session');

    expect((await postRun({ ...cloud, sessionId: 'new-owner', prompt: 'Work here' })).status).toBe(200);
    expect(capturedCalls[2].workingDirectory).toBe(taken);
    expect(listLedgerRuns('new-owner')[0].workspace_path).toBeNull();

    recordedOtherSessions.set('new-owner', taken);
    expect((await postRun({ ...cloud, sessionId: 'previous-owner', prompt: 'Third' })).status).toBe(200);
    expect(await fs.readdir(capturedCalls[3].workingDirectory)).toEqual([]);
  });

  it('does not register a folder that something else created first', async () => {
    const sessionId = 'name-taken-at-start';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '被抢建' }));
    const start = runRegistry.startDurable.bind(runRegistry);
    let foreign = '';
    vi.spyOn(runRegistry, 'startDurable').mockImplementationOnce(async (input, now) => {
      foreign = input.workspace!;
      mkdirSync(foreign, { recursive: true });
      writeFileSync(path.join(foreign, 'foreign.md'), 'not ours');
      return start(input, now);
    });
    const response = await postRun({
      sessionId, prompt: 'Create a report', protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(response.status).toBe(500);
    const body = JSON.parse(response.text) as { code: string; error: string };
    expect(body.code).toBe('RUN_WORKSPACE_UNAVAILABLE');
    expect(body.error).not.toContain(tempRoot);
    expect(listLedgerRuns(sessionId)).toEqual([expect.objectContaining({ state: 'failed', workspace_path: null })]);
    expect(await fs.readdir(foreign)).toEqual(['foreign.md']);
    expect(sessions.get(sessionId)?.workingDirectory).toBeUndefined();
  });

  it('points links into the copied folder at the copy and leaves links to other places alone', async () => {
    const sessionId = 'links';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '链接' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    const outside = path.join(tempRoot, 'outside.md');
    writeFileSync(outside, 'outside');
    loopBehavior = async (index, cwd, onEvent) => {
      if (index === 0) {
        mkdirSync(path.join(cwd, 'nested'));
        writeFileSync(path.join(cwd, 'report.md'), 'first version');
        symlinkSync(path.join(cwd, 'report.md'), path.join(cwd, 'nested', 'absolute'));
        symlinkSync(path.join(await fs.realpath(cwd), 'report.md'), path.join(cwd, 'canonical'));
        symlinkSync(path.join('..', path.basename(cwd), 'report.md'), path.join(cwd, 'roundabout'));
        symlinkSync(outside, path.join(cwd, 'outside'));
      } else {
        for (const link of ['nested/absolute', 'canonical', 'roundabout']) writeFileSync(path.join(cwd, link), `changed through ${link}`);
      }
      onEvent({ type: 'turn_end', data: null });
    };
    expect((await postRun({ ...cloud, prompt: 'First' })).status).toBe(200);
    expect((await postRun({ ...cloud, prompt: 'Second' })).status).toBe(200);
    const [first, second] = capturedCalls.map((call) => call.workingDirectory);
    expect(readFileSync(path.join(first, 'report.md'), 'utf8')).toBe('first version');
    expect(readFileSync(path.join(second, 'report.md'), 'utf8')).toBe('changed through roundabout');
    expect(readlinkSync(path.join(second, 'nested', 'absolute'))).toBe(path.join(second, 'report.md'));
    expect(readlinkSync(path.join(second, 'outside'))).toBe(outside);
  });

  it('skips a file that a background task removes during the copy', async () => {
    const sessionId = 'vanishing';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '临时文件' }));
    const cloud = { sessionId, protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    loopBehavior = async (index, cwd, onEvent) => {
      if (index === 0) for (const name of ['report.md', 'write.tmp']) writeFileSync(path.join(cwd, name), name);
      onEvent({ type: 'turn_end', data: null });
    };
    expect((await postRun({ ...cloud, prompt: 'First' })).status).toBe(200);
    beforeCopy.hook = (from) => { if (from.endsWith('write.tmp')) rmSync(from); };
    onTestFinished(() => { beforeCopy.hook = undefined; });
    expect((await postRun({ ...cloud, prompt: 'Second' })).status).toBe(200);
    expect(await fs.readdir(capturedCalls[1].workingDirectory)).toEqual(['report.md']);
  });

  it('never registers one path for two runs and still finds a name after 100 collisions', async () => {
    const now = new Date();
    const base = path.join(getDefaultWorkDirectory(), `任务_${`${now.getMonth() + 1}`.padStart(2, '0')}${`${now.getDate()}`.padStart(2, '0')}_撞名`);
    const cloud = { protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION };
    // Registered by another session's run; its folder no longer exists on disk.
    const other = ledger.admit({ sessionId: 'earlier-session', trigger: 'manual', requestJson: '{}' }).record;
    ledger.setWorkspacePath(other.runId, base);
    ledger.transition(other.runId, 'succeeded');
    loopBehavior = finishAtOnce;

    sessions.set('collides', makeSession({ id: 'collides', title: '撞名' }));
    expect((await postRun({ ...cloud, sessionId: 'collides', prompt: 'One' })).status).toBe(200);
    expect(listLedgerRuns('collides')[0].workspace_path).toBe(`${base}-2`);

    for (let suffix = 3; suffix <= 100; suffix++) mkdirSync(`${base}-${suffix}`);
    expect((await postRun({ ...cloud, sessionId: 'collides', prompt: 'Two' })).status).toBe(200);
    const [, row] = listLedgerRuns('collides');
    expect(row.workspace_path).toBe(`${base}-${row.run_id.slice(0, 8)}`);
    expect(row.state).toBe('succeeded');
  });

  it('验收②：两次 run 互不覆盖、含子目录与符号链接、忽略请求过期目录、晚到文件补齐且不复活已删文件', async () => {
    const sessionId = 'sess-acc-2';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '周报项目' }));

    // 其它会话占位同名目录，确保规划器避开其它会话占用
    const defaultWork = getDefaultWorkDirectory();
    const now = new Date();
    const mmdd = `${now.getMonth() + 1}`.padStart(2, '0') + `${now.getDate()}`.padStart(2, '0');
    const otherPlanned = path.join(defaultWork, `任务_${mmdd}_周报项目`);
    recordedOtherSessions.set('other-sess', otherPlanned);

    let run1Dir = '';
    let run2Dir = '';
    loopBehavior = async (idx, cwd, onEvent) => {
      if (idx === 0) {
        run1Dir = cwd;
        writeFileSync(path.join(cwd, 'report.md'), 'v1-report', 'utf8');
        mkdirSync(path.join(cwd, 'nested', 'deep'), { recursive: true });
        writeFileSync(path.join(cwd, 'nested', 'deep', 'notes.txt'), 'nested-v1', 'utf8');
        symlinkSync('report.md', path.join(cwd, 'latest.link'));
        writeFileSync(path.join(cwd, 'to-delete.txt'), 'delete-me-in-run2', 'utf8');
      } else if (idx === 1) {
        run2Dir = cwd;
        // 核对 run 2 看到了 run 1 的全部文件且符号链接保持为链接
        expect(readFileSync(path.join(cwd, 'report.md'), 'utf8')).toBe('v1-report');
        expect(readFileSync(path.join(cwd, 'nested', 'deep', 'notes.txt'), 'utf8')).toBe('nested-v1');
        expect(lstatSync(path.join(cwd, 'latest.link')).isSymbolicLink()).toBe(true);
        expect(readlinkSync(path.join(cwd, 'latest.link'))).toBe('report.md');
        expect(readFileSync(path.join(cwd, 'to-delete.txt'), 'utf8')).toBe('delete-me-in-run2');

        // run 2 修改 report.md 并删除 to-delete.txt
        writeFileSync(path.join(cwd, 'report.md'), 'v2-report-updated', 'utf8');
        await fs.unlink(path.join(cwd, 'to-delete.txt'));
      }
      onEvent({ type: 'turn_end', data: null });
    };

    const r1 = await postRun({
      sessionId,
      prompt: '生成周报',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(r1.status).toBe(200);
    expect(run1Dir).not.toBe(otherPlanned);
    // 首轮无前序文件，不注入 seeded 提示行
    expect(capturedCalls[0].modelFacePrompt).not.toContain('Files from the previous run were copied');

    const r2 = await postRun({
      sessionId,
      prompt: '补充下周计划',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(r2.status).toBe(200);
    expect(run2Dir).not.toBe(run1Dir);
    // run 1 字节原封不动
    expect(readFileSync(path.join(run1Dir, 'report.md'), 'utf8')).toBe('v1-report');
    expect(existsSync(path.join(run1Dir, 'to-delete.txt'))).toBe(true);
    // run 2 模型输入收到一行提示，visiblePrompt 不受污染
    expect(capturedCalls[1].modelFacePrompt).toContain('Files from the previous run were copied into the current working directory');
    expect(capturedCalls[1].modelFacePrompt).toContain('work on these copies, not on earlier paths');
    expect(capturedCalls[1].visiblePrompt).toBe('补充下周计划');

    // 模拟 run 1 后台任务在 run 2 起跑后才往 run 1 目录写入晚到文件，并也碰了一下 report.md
    const futureTime = new Date(Date.now() + 5000);
    writeFileSync(path.join(run1Dir, 'late-output.txt'), 'written-late-by-run1-bg', 'utf8');
    await fs.utimes(path.join(run1Dir, 'late-output.txt'), futureTime, futureTime);
    mkdirSync(path.join(run1Dir, 'late-sub'), { recursive: true });
    writeFileSync(path.join(run1Dir, 'late-sub', 'deep-late.txt'), 'deep-late', 'utf8');
    await fs.utimes(path.join(run1Dir, 'late-sub', 'deep-late.txt'), futureTime, futureTime);
    // 也把 run 1 的 report.md mtime 改晚，验证绝不覆盖 run 2 里更新的版本
    await fs.utimes(path.join(run1Dir, 'report.md'), futureTime, futureTime);
    await fs.utimes(path.join(run1Dir, 'to-delete.txt'), futureTime, futureTime);

    // run 3 客户端故意带上过期的 run 1 目录（outdated folder in request）
    const r3 = await postRun({
      sessionId,
      prompt: '汇总最终版',
      project: run1Dir,
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(r3.status).toBe(200);
    const run3Dir = capturedCalls[2].workingDirectory;
    expect(run3Dir).not.toBe(run1Dir);
    expect(run3Dir).not.toBe(run2Dir);

    // 源目录取自会话行（run 2）而非过期请求（run 1），且不被 run 1 的 report.md 覆盖
    expect(readFileSync(path.join(run3Dir, 'report.md'), 'utf8')).toBe('v2-report-updated');
    // run 2 删除的文件绝不复活
    expect(existsSync(path.join(run3Dir, 'to-delete.txt'))).toBe(false);
    // 晚到文件（根目录 + 嵌套子目录）都被带到 run 3
    expect(readFileSync(path.join(run3Dir, 'late-output.txt'), 'utf8')).toBe('written-late-by-run1-bg');
    expect(readFileSync(path.join(run3Dir, 'late-sub', 'deep-late.txt'), 'utf8')).toBe('deep-late');
    // 验收③：重开数据库文件，三条 run 都能查回各自 workspace_path
    const reopenedDb = new Database(dbFile, { readonly: true });
    try {
      const persistedRows = reopenedDb
        .prepare('SELECT run_id, workspace_path FROM cloud_runs WHERE session_id = ? ORDER BY rowid ASC')
        .all(sessionId) as Array<{ run_id: string; workspace_path: string | null }>;
      expect(persistedRows.map((row) => row.workspace_path)).toEqual([run1Dir, run2Dir, run3Dir]);
    } finally {
      reopenedDb.close();
    }

    // A harvested file is also tombstoned if a later run deletes it. A different
    // late file is still eligible against run 2's start, not run 3's start.
    await fs.unlink(path.join(run3Dir, 'late-output.txt'));
    const [, second, third] = ledger.listSessionWorkspaces(ACCOUNT_ID, sessionId);
    const between = new Date((second.startedAt + third.startedAt) / 2);
    writeFileSync(path.join(run1Dir, 'remaining-late.txt'), 'still eligible');
    await fs.utimes(path.join(run1Dir, 'remaining-late.txt'), between, between);
    const r4 = await postRun({ sessionId, prompt: '继续汇总', protocolVersion: 'environment-selection/1', environmentSelection: CLOUD_ENV_SELECTION });
    expect(r4.status).toBe(200);
    expect(existsSync(path.join(capturedCalls[3].workingDirectory, 'late-output.txt'))).toBe(false);
    expect(readFileSync(path.join(capturedCalls[3].workingDirectory, 'remaining-late.txt'), 'utf8')).toBe('still eligible');
  });

  it('验收④：用户自选目录、真实项目会话与通道 run 均不登记（workspace_path 保持 NULL，不新建不复制）', async () => {
    const workRoot = getDefaultWorkDirectory();
    const beforeWorkEntries = existsSync(workRoot) ? await fs.readdir(workRoot) : [];

    // 1) 请求自带用户目录
    const userFolder = path.join(tempRoot, 'user-chosen-folder');
    mkdirSync(userFolder, { recursive: true });
    writeFileSync(path.join(userFolder, 'notes.md'), 'user-notes', 'utf8');
    sessions.set('sess-user-req', makeSession({ id: 'sess-user-req' }));

    const rUser = await postRun({
      sessionId: 'sess-user-req',
      prompt: '读取用户目录',
      project: userFolder,
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(rUser.status).toBe(200);
    expect(capturedCalls[0].workingDirectory).toBe(userFolder);
    expect(listLedgerRuns('sess-user-req')[0].workspace_path).toBeNull();
    expect(capturedCalls[0].modelFacePrompt).not.toContain('Files from the previous run were copied');

    // 2) 会话绑定了真实 Project（WorkspaceScope）
    const projectRoot = path.join(tempRoot, 'real-project');
    mkdirSync(projectRoot, { recursive: true });
    projectScopes.set('proj-1', {
      projectId: 'proj-1',
      primaryRoot: projectRoot,
      roots: [{ sourceId: 'src-1', path: projectRoot, role: 'primary', access: 'read_write' }],
      version: 'v1:test',
    });
    sessions.set('sess-real-proj', makeSession({
      id: 'sess-real-proj',
      projectId: 'proj-1',
      workingDirectory: projectRoot,
    }));

    const rProj = await postRun({
      sessionId: 'sess-real-proj',
      prompt: '在项目里改文件',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(rProj.status).toBe(200);
    expect(capturedCalls[1].workingDirectory).toBe(projectRoot);
    expect(listLedgerRuns('sess-real-proj')[0].workspace_path).toBeNull();

    // 3) 会话行已有用户自选目录、请求省略 project，或请求指向其它会话的规划目录：一律不登记
    sessions.set('sess-user-stored', makeSession({ id: 'sess-user-stored', workingDirectory: userFolder }));
    const rStoredUser = await postRun({
      sessionId: 'sess-user-stored',
      prompt: '沿用会话行用户目录',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(rStoredUser.status).toBe(200);
    expect(capturedCalls[2].workingDirectory).toBe(userFolder);
    expect(listLedgerRuns('sess-user-stored')[0].workspace_path).toBeNull();

    const otherPlannedFolder = path.join(workRoot, '任务_1223_别人的会话');
    sessions.set('sess-other-planned', makeSession({ id: 'sess-other-planned' }));
    const rOtherPlanned = await postRun({
      sessionId: 'sess-other-planned',
      prompt: '误传他人规划目录',
      project: otherPlannedFolder,
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(rOtherPlanned.status).toBe(200);
    expect(capturedCalls[3].workingDirectory).toBe(otherPlannedFolder);
    expect(listLedgerRuns('sess-other-planned')[0].workspace_path).toBeNull();

    // 4) 通道 run（trigger = 'channel'）
    const channelRow = ledger.admit({
      sessionId: 'sess-channel',
      trigger: 'channel',
      channelDeliveryId: 'feishu-msg-1',
      requestJson: JSON.stringify({ prompt: '来自飞书' }),
    }).record;
    const channelResult = await planCloudRunWorkspace({
      cloudRunId: channelRow.runId,
      sessionId: 'sess-channel',
      ledger,
      requestedWorkingDirectory: undefined,
      persistedSession: makeSession({ id: 'sess-channel' }),
      sessionPreflightReadFailed: false,
      runWorkspaceScope: undefined,
      plannedWorkingDirectory: undefined,
      prompt: '来自飞书',
      reservedPaths: [],
      readStoredWorkingDirectory: () => undefined,
      updateSession: vi.fn(),
      logger,
    });
    expect(channelResult).toBeUndefined();
    expect(ledger.getRun(channelRow.runId)?.workspacePath).toBeNull();

    // 确认默认工作根下未新增任何目录
    const afterWorkEntries = existsSync(workRoot) ? await fs.readdir(workRoot) : [];
    expect(afterWorkEntries).toEqual(beforeWorkEntries);
  });

  it('验收⑤：本机运行（无 cloudRunId）行为不变——两轮同目录、不写账本行、模型输入无额外提示行', async () => {
    const sessionId = 'sess-local-1';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '本机任务' }));

    const r1 = await postRun({ sessionId, prompt: '第一轮本机运行' });
    expect(r1.status).toBe(200);
    // 模拟本机首轮写文件落盘
    mkdirSync(capturedCalls[0].workingDirectory, { recursive: true });
    writeFileSync(path.join(capturedCalls[0].workingDirectory, 'local.txt'), 'v1', 'utf8');

    const r2 = await postRun({ sessionId, prompt: '第二轮本机运行' });
    expect(r2.status).toBe(200);

    expect(capturedCalls[1].workingDirectory).toBe(capturedCalls[0].workingDirectory);
    expect(listLedgerRuns(sessionId)).toHaveLength(0);
    expect(capturedCalls[0].modelFacePrompt).not.toContain('Files from the previous run were copied');
    expect(capturedCalls[1].modelFacePrompt).not.toContain('Files from the previous run were copied');
  });

  it('验收⑥：复制失败以 RUN_WORKSPACE_UNAVAILABLE 结算 failed 且不动原目录、不删新建目录；前目录缺失时启空目录并留区分日志', async () => {
    const sessionId = 'sess-acc-6';
    sessions.set(sessionId, makeSession({ id: sessionId, title: '失败测试' }));

    let run1Dir = '';
    loopBehavior = async (idx, cwd, onEvent) => {
      if (idx === 0) {
        run1Dir = cwd;
        writeFileSync(path.join(cwd, 'keep.txt'), 'original-bytes', 'utf8');
        writeFileSync(path.join(cwd, 'locked.txt'), 'cannot-read', 'utf8');
      }
      onEvent({ type: 'turn_end', data: null });
    };

    const r1 = await postRun({
      sessionId,
      prompt: '准备文件',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(r1.status).toBe(200);

    // 制造真实复制失败（源文件无读权限 EACCES）
    const lockedFile = path.join(run1Dir, 'locked.txt');
    await fs.chmod(lockedFile, 0o000);
    try {
      const r2 = await postRun({
        sessionId,
        prompt: '复制应失败',
        protocolVersion: 'environment-selection/1',
        environmentSelection: CLOUD_ENV_SELECTION,
      });
      expect(r2.status).toBe(500);
      expect(JSON.parse(r2.text).code).toBe('RUN_WORKSPACE_UNAVAILABLE');

      const runs = listLedgerRuns(sessionId);
      expect(runs).toHaveLength(2);
      expect(runs[1].state).toBe('failed');
      expect(runs[1].workspace_path).toBeTruthy();
      // 纪律：失败后不删除目录
      expect(existsSync(runs[1].workspace_path!)).toBe(true);
      // 原目录与会话行完好无损，绝不回落到共享目录执行
      expect(readFileSync(path.join(run1Dir, 'keep.txt'), 'utf8')).toBe('original-bytes');
      expect(sessions.get(sessionId)?.workingDirectory).toBe(run1Dir);
      expect(capturedCalls).toHaveLength(1);
      expect(logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Failed to prepare managed cloud run workspace'),
        expect.objectContaining({ reason: 'workspace_prepare_failed' }),
      );
    } finally {
      await fs.chmod(lockedFile, 0o644);
    }

    // 前序目录已消失：启空目录并留与复制失败可区分的日志
    rmSync(run1Dir, { recursive: true, force: true });
    const r3 = await postRun({
      sessionId,
      prompt: '前目录已删',
      protocolVersion: 'environment-selection/1',
      environmentSelection: CLOUD_ENV_SELECTION,
    });
    expect(r3.status).toBe(200);
    const runsAfterMissing = listLedgerRuns(sessionId);
    expect(runsAfterMissing).toHaveLength(3);
    expect(runsAfterMissing[2].state).toBe('succeeded');
    expect(existsSync(runsAfterMissing[2].workspace_path!)).toBe(true);
    expect(await fs.readdir(runsAfterMissing[2].workspace_path!)).toEqual([]);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('Previous directory missing'),
      expect.objectContaining({ reason: 'previous_workspace_missing' }),
    );
    expect(capturedCalls[1].modelFacePrompt).not.toContain('Files from the previous run were copied');
  });
});
