import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { getSwarmLaunchApprovalGate } from '../../../src/host/agent/swarmLaunchApproval';
import { assembleDurableRun } from '../../../src/host/app/initializeDurableRun';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import type { ParkedApprovalResumePorts } from '../../../src/host/agent/parkedApprovalResume';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { Message, Session } from '../../../src/shared/contract';
import type { createLogger } from '../../../src/host/services/infra/logger';
import { getSessionStatusPresentation } from '../../../src/renderer/utils/sessionPresentation';
import { hasNeedsInputForSession } from '../../../src/renderer/utils/sessionNeedsInput';

const dbHolder = vi.hoisted(() => ({
  isReady: true,
  approvals: null as PendingApprovalRepository | null,
  sessions: null as SessionRepository | null,
  runs: null as DurableRunRepository | null,
}));

const resumePortsHolder = vi.hoisted(() => ({
  ports: null as ParkedApprovalResumePorts | null,
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    isReady: dbHolder.isReady,
    getPendingApprovalRepo: () => dbHolder.approvals!,
    getDurableRunRepository: () => dbHolder.runs!,
    getSession: (id: string) => dbHolder.sessions?.getSession(id) ?? null,
    getMessages: (id: string) => dbHolder.sessions?.getMessages(id) ?? [],
    addMessage: (id: string, message: Message) => dbHolder.sessions?.addMessage(id, message),
  }),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => ({
    handlePermissionResponse: () => 'no_session',
    listPendingPermissionRequests: () => [],
  }),
}));

vi.mock('../../../src/host/task/TaskManager', () => ({
  getTaskManager: () => ({
    handlePermissionResponse: () => 'no_session',
    listPendingPermissionRequests: () => [],
  }),
}));

vi.mock('../../../src/host/agent/parkedApprovalResume', async () => {
  const actual = await vi.importActual<typeof import('../../../src/host/agent/parkedApprovalResume')>(
    '../../../src/host/agent/parkedApprovalResume',
  );
  return {
    ...actual,
    resumeSurvivingParkedApproval: (input: { requestId: string; response: string }) =>
      actual.resumeSurvivingParkedApproval({
        ...input,
        now: 2_000,
        ...(resumePortsHolder.ports ? { ports: resumePortsHolder.ports } : {}),
      } as Parameters<typeof actual.resumeSurvivingParkedApproval>[0]),
  };
});

import {
  __resetSSEReplayBufferForTests,
  registerSSEClient,
  sseClients,
} from '../../../src/web/helpers/sse';
import { withDurableSessionReplayPayload } from '../../../src/web/helpers/durableSessionPayload';
import { installPermissionResponseHandler } from '../../../src/web/webPermissionResponseHandler';

function sseClient() {
  const frames: string[] = [];
  const res = {
    destroyed: false,
    write: (chunk: string) => {
      frames.push(chunk);
      return true;
    },
    once: () => res,
    removeListener: () => res,
  } as unknown as Response;
  registerSSEClient(res, true);
  return { res, frames };
}

function parseSSEFrames(frames: string[]) {
  return frames
    .flatMap((chunk) => chunk.split('\n'))
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)) as { channel: string; args?: Record<string, unknown> });
}

function presentSessionStatus(projected: Session & { durableWaitingInput?: true }) {
  const durableWaitingApprovalSessionIds = new Set(
    projected.durableWaitingInput === true ? [projected.id] : [],
  );
  const hasNeedsInput = hasNeedsInputForSession(projected.id, { durableWaitingApprovalSessionIds });
  return {
    hasNeedsInput,
    presentation: getSessionStatusPresentation({
      sessionStatus: projected.status,
      hasNeedsInput,
      language: 'zh',
    }),
  };
}

describe('parked child status projection and multi-subscriber sync after restart', () => {
  let dir: string;
  let db: BetterSqlite3.Database;
  let sessions: SessionRepository;
  let approvals: PendingApprovalRepository;
  let runs: DurableRunRepository;
  let firstRegistry: RunRegistry;
  let restartedRegistry: RunRegistry;

  beforeEach(() => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'parked-child-proj-')));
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
    dbHolder.isReady = true;
    dbHolder.approvals = approvals;
    dbHolder.sessions = sessions;
    dbHolder.runs = runs;
    firstRegistry = new RunRegistry();
    firstRegistry.configureDurableKernel(new DurableRunKernel({
      stores: runs,
      ownerId: 'web-native-host',
      processInstanceId: 'old-process',
      leaseDurationMs: 15_000,
    }));
    restartedRegistry = new RunRegistry();
    resumePortsHolder.ports = null;
  });

  afterEach(() => {
    sseClients.clear();
    __resetSSEReplayBufferForTests();
    firstRegistry.clear();
    restartedRegistry.clear();
    resumePortsHolder.ports = null;
    dbHolder.approvals = null;
    dbHolder.sessions = null;
    dbHolder.runs = null;
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function makeSession(sessionId: string): Session {
    const record: Session = {
      id: sessionId,
      title: 'Parked child test',
      modelConfig: { provider: 'openai', model: 'gpt-5' },
      workingDirectory: dir,
      createdAt: 1_000,
      updatedAt: 1_000,
      status: 'completed',
    };
    sessions.createSession(record);
    return record;
  }

  async function seedCompletedRootAndParkedChild(
    sessionId: string,
    rootRunId: string,
    childRunId: string,
    cause: 'guard_halt' | 'budget_exhausted',
  ): Promise<void> {
    await firstRegistry.startDurable({ runId: rootRunId, sessionId, workspace: dir, cwd: dir }, 1_000);
    await firstRegistry.startAuxiliaryDurableChild(
      { runId: childRunId, sessionId, workspace: dir, cwd: dir },
      rootRunId,
      1_010,
    );
    await firstRegistry.terminalDurable(rootRunId, {
      status: 'completed',
      now: 1_020,
      event: { type: 'run_completed', payload: {}, recordedAt: 1_020 },
    });
    await firstRegistry.checkpointDurable(childRunId, {
      now: 1_030,
      status: 'waiting',
      state: firstRegistry.getDurableCheckpointState(childRunId),
      engineCursor: firstRegistry.getDurableEnvelope(childRunId)?.cursor.engineCursor,
      pendingOperations: firstRegistry.getDurableEnvelope(childRunId)?.pendingOperations ?? [],
      childRuns: [],
      interruptCause: cause,
      autoResumeCount: cause === 'budget_exhausted' ? 2 : 0,
      events: [{ type: 'run_checkpointed', payload: { cause }, recordedAt: 1_030 }],
    });
  }

  function seedParkedToolApproval(
    sessionId: string,
    requestId: string,
    toolCallId: string,
    childRunId: string,
  ): void {
    const args = { file_path: path.join(dir, 'summary.md'), content: 'line 1\nline 2\nline 3\n' };
    sessions.addMessage(sessionId, {
      id: `assistant-${toolCallId}`,
      role: 'assistant',
      content: '',
      timestamp: 1_025,
      toolCalls: [{ id: toolCallId, name: 'Write', arguments: args }],
    } as Message);
    approvals.insert({
      id: requestId,
      kind: 'tool_approval',
      agentId: childRunId,
      agentName: 'Write summary',
      coordinatorId: sessionId,
      payload: {
        sessionId,
        toolCallId,
        tool: 'Write',
        type: 'file_write',
        permissionLevel: 'write',
        forceConfirm: true,
        nativeRunId: childRunId,
        requestedAt: 1_026,
        argsRef: { sessionId, toolCallId },
        ...computeLedgerArgsSurvival('Write', args),
      },
      submittedAt: 1_026,
    });
  }

  function installResumeAndDeliver() {
    resumePortsHolder.ports = {
      repo: approvals,
      loadMessages: (sid: string) => sessions.getMessages(sid),
      resolveWorkingDirectory: () => dir,
      executeTool: async () => ({ success: true, output: 'written', metadata: { executionStarted: true } }),
      persistToolMessage: async (sid: string, message: Message) => {
        sessions.addMessage(sid, message);
      },
      now: () => 2_000,
    };
    return installPermissionResponseHandler({
      handlers: new Map(),
      pendingDevPermissions: new Map(),
      getCurrentSessionId: () => null,
      logger: { info: vi.fn(), warn: vi.fn() },
    });
  }

  function assembleAfterRestart() {
    return assembleDurableRun({
      registry: restartedRegistry,
      repository: runs,
      ownerId: 'web-native-host',
      processInstanceId: 'restarted-process',
      env: { CODE_AGENT_DURABLE_RUN_MODE: 'durable_preferred' },
    });
  }

  it.each(['guard_halt', 'budget_exhausted'] as const)(
    'clears approval/needs-input after resolving the last parked approval while keeping the %s child waiting and resumable',
    async (cause) => {
      const sessionId = `sess-${cause}`;
      const rootRunId = `root-${cause}`;
      const childRunId = `child-${cause}`;
      const requestId = `perm-${cause}`;
      const session = makeSession(sessionId);
      await seedCompletedRootAndParkedChild(sessionId, rootRunId, childRunId, cause);
      seedParkedToolApproval(sessionId, requestId, `call-${cause}`, childRunId);

      const assembly = assembleAfterRestart();
      const before = await withDurableSessionReplayPayload(session, assembly.readService);
      expect(before.durableWaitingInput).toBe(true);
      expect(presentSessionStatus(before).presentation.kind).toBe('approval');

      const deliver = installResumeAndDeliver();
      await expect(deliver(requestId, 'allow', sessionId)).resolves.toMatchObject({
        success: true,
        data: { requestId, resumed: 'executed' },
      });

      const after = await withDurableSessionReplayPayload(session, assembly.readService);
      expect(after.durableWaitingInput).toBeUndefined();
      const { hasNeedsInput, presentation } = presentSessionStatus(after);
      expect(hasNeedsInput).toBe(false);
      expect(presentation.kind).not.toBe('approval');
      expect(presentation.kind).toBe('incomplete');

      const childRow = await runs.get(childRunId);
      expect(childRow?.status).toBe('waiting');
      expect(childRow?.interruptCause).toBe(cause);
      expect(childRow?.terminal).toBeUndefined();
    },
  );

  it('ignores a persisted launch without a live waiter before and after gate hydration', async () => {
    const sessionId = 'sess-orphan-launch';
    const session = makeSession(sessionId);
    await seedCompletedRootAndParkedChild(sessionId, 'root-ended', 'child-paused', 'budget_exhausted');
    const id = 'launch-without-waiter';
    approvals.insert({
      id,
      kind: 'launch',
      agentId: 'child-paused',
      agentName: 'Helper',
      coordinatorId: sessionId,
      payload: { id, sessionId, runId: 'child-paused', treeId: 'tree-ended', tasks: [] },
      submittedAt: Date.now(),
    });

    const assembly = assembleAfterRestart();
    const before = await withDurableSessionReplayPayload(session, assembly.readService);
    const gate = getSwarmLaunchApprovalGate();
    try {
      expect(gate.attachPersistence(approvals)).toBe(1);
      expect(gate.getRequest(id)?.status).toBe('pending');
      expect(gate.hasLiveWaiter(id)).toBe(false);
      const after = await withDurableSessionReplayPayload(session, assembly.readService);
      expect.soft(presentSessionStatus(before).hasNeedsInput).toBe(false);
      expect(presentSessionStatus(after).hasNeedsInput).toBe(false);
      expect(presentSessionStatus(after).presentation.kind).toBe('incomplete');
    } finally {
      gate.cancelAll('test teardown');
    }
  });

  it('keeps approval status when a second parked approval remains pending after resolving the first', async () => {
    const sessionId = 'sess-two-parked';
    const rootRunId = 'root-two-parked';
    const childRunId = 'child-two-parked';
    const session = makeSession(sessionId);
    await seedCompletedRootAndParkedChild(sessionId, rootRunId, childRunId, 'guard_halt');
    seedParkedToolApproval(sessionId, 'perm-1', 'call-1', childRunId);
    seedParkedToolApproval(sessionId, 'perm-2', 'call-2', childRunId);

    const assembly = assembleAfterRestart();
    const deliver = installResumeAndDeliver();
    await expect(deliver('perm-1', 'allow', sessionId)).resolves.toMatchObject({
      success: true,
      data: { requestId: 'perm-1', resumed: 'executed' },
    });

    const afterFirst = await withDurableSessionReplayPayload(session, assembly.readService);
    expect(afterFirst.durableWaitingInput).toBe(true);
    expect(presentSessionStatus(afterFirst).presentation.kind).toBe('approval');
    expect((await runs.get(childRunId))?.status).toBe('waiting');
  });

  it('keeps approval status when an ask_user_question remains pending after resolving the parked approval', async () => {
    const sessionId = 'sess-parked-and-question';
    const rootRunId = 'root-parked-and-question';
    const childRunId = 'child-parked-and-question';
    const session = makeSession(sessionId);
    await seedCompletedRootAndParkedChild(sessionId, rootRunId, childRunId, 'guard_halt');
    seedParkedToolApproval(sessionId, 'perm-only', 'call-only', childRunId);
    approvals.insert({
      id: 'q-still-open',
      kind: 'user_question',
      agentId: childRunId,
      agentName: 'Helper',
      coordinatorId: sessionId,
      payload: {
        sessionId,
        requesterName: 'Helper',
        askedAt: 1_028,
        request: {
          id: 'q-still-open',
          sessionId,
          timestamp: 1_028,
          questions: [{ question: 'Which title?', header: 'Title', options: [{ label: 'A', description: 'A' }], multiSelect: false }],
        },
      },
      submittedAt: 1_028,
    });

    const assembly = assembleAfterRestart();
    const deliver = installResumeAndDeliver();
    await expect(deliver('perm-only', 'allow', sessionId)).resolves.toMatchObject({
      success: true,
      data: { requestId: 'perm-only', resumed: 'executed' },
    });

    const after = await withDurableSessionReplayPayload(session, assembly.readService);
    expect(after.durableWaitingInput).toBe(true);
    expect(presentSessionStatus(after).presentation.kind).toBe('approval');
    expect((await runs.get(childRunId))?.status).toBe('waiting');
  });

  it('broadcasts cleared state refresh to both SSE subscribers so both see the cleared status', async () => {
    const windowA = sseClient();
    const windowB = sseClient();
    const sessionId = 'sess-two-subscribers';
    const rootRunId = 'root-two-subscribers';
    const childRunId = 'child-two-subscribers';
    const requestId = 'perm-two-subscribers';
    const session = makeSession(sessionId);
    await seedCompletedRootAndParkedChild(sessionId, rootRunId, childRunId, 'guard_halt');
    seedParkedToolApproval(sessionId, requestId, 'call-two-subscribers', childRunId);

    const assembly = assembleAfterRestart();
    const deliver = installResumeAndDeliver();
    await expect(deliver(requestId, 'allow', sessionId)).resolves.toMatchObject({
      success: true,
      data: { requestId, resumed: 'executed' },
    });

    for (const subscriber of [windowA, windowB]) {
      const events = parseSSEFrames(subscriber.frames);
      const resolvedSync = events.filter((event) => event.channel === IPC_CHANNELS.PERMISSION_SYNC);
      expect(resolvedSync).toHaveLength(1);
      expect(resolvedSync[0].args?.request).toMatchObject({ id: requestId, resolved: true });
      expect(resolvedSync[0].args?.request).not.toHaveProperty('decision');

      const listRefresh = events.filter((event) => event.channel === IPC_CHANNELS.SESSION_LIST_UPDATED);
      expect(listRefresh).toHaveLength(1);

      const projected = await withDurableSessionReplayPayload(session, assembly.readService);
      expect(projected.durableWaitingInput).toBeUndefined();
      expect(presentSessionStatus(projected).presentation.kind).toBe('incomplete');
    }

    expect((await runs.get(childRunId))?.status).toBe('waiting');
  });
});
