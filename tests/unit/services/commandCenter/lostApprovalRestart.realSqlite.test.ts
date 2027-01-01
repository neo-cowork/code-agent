import { projectTurns } from '../../../../src/renderer/hooks/useTurnProjection';
import { resumeSurvivingParkedApproval } from '../../../../src/host/agent/parkedApprovalResume';
import { computeLedgerArgsSurvival } from '../../../../src/host/agent/parkedApprovalSurvival';
import { hydrateApprovalGatesAtBoot } from '../../../../src/host/agent/parkedApprovalHydration';
import { sessionCommandMarkerPath } from '../../../../src/host/services/commandCenter/sessionCommandTaskMarker';
import { INTERACTION_TIMEOUTS } from '../../../../src/shared/constants';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../../src/host/services/core/database/schemaConversationBranch';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { createUnavailableNativeRecoveryPorts } from '../../../../src/host/runtime/nativeRecoveryHost';
import { RunRegistry } from '../../../../src/host/runtime/runRegistry';
import { createDurableRecoveryRuntime } from '../../../../src/host/runtime/durableRecoveryRuntime';
import * as applicationRegistry from '../../../../src/host/app/applicationRunRegistry';
import { resolveDurableRunRollout } from '../../../../src/host/app/durableRunRollout';
import { DurableRunReadService, mapDurableRunView, projectDurableRunToSessionPayload } from '../../../../src/host/app/durableRunReadService';
import { markSessionCommandTaskRunning, recoverInterruptedSessionCommandTasks, settleSessionCommandTaskMarkerForDeferredProjection } from '../../../../src/host/services/commandCenter/sessionCommandTaskRestartRecovery';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import type { Message } from '../../../../src/shared/contract';
import { formatSessionTaskCommandFailed, formatSessionTaskOutcomeNotDone } from '../../../../src/shared/constants/sessionCommandCenter';

const ports = vi.hoisted(() => ({ database: null as unknown, sessions: null as unknown }));
vi.mock('../../../../src/host/services/core', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()), getDatabase: () => ports.database,
}));
vi.mock('../../../../src/host/services/core/configService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'en' } }) }),
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (id: string, message: Message) => (ports.sessions as SessionRepository).addMessage(id, message),
  }),
}));

const SESSION = 'lost-delete-session';
const RUN = 'lost-delete-root';
const dispatchTool = vi.fn(async (): Promise<never> => { throw new Error('Unexpected tool execution'); });
const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

describe('lost background approval restart closure (real file-backed SQLite)', () => {
  let dir: string;
  let previousDataDir: string | undefined;
  let db: Database.Database;
  let runs: DurableRunRepository;
  let approvals: PendingApprovalRepository;
  let sessions: SessionRepository;
  let registry: RunRegistry;
  let kernel: DurableRunKernel;
  let now: number;

  beforeEach(async () => {
    now = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    previousDataDir = process.env.CODE_AGENT_DATA_DIR;
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'lost-approval-restart-')));
    process.env.CODE_AGENT_DATA_DIR = dir;
    db = new Database(path.join(dir, 'test.db'));
    applySchema(db, logger as never);
    applySessionsMigrations(db, logger as never);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    sessions = new SessionRepository(db);
    approvals = new PendingApprovalRepository(db);
    runs = new DurableRunRepository(db);
    runs.migrate();
    ports.database = { getDb: () => db, getDurableRunRepository: () => runs, getPendingApprovalRepo: () => approvals };
    ports.sessions = sessions;
    sessions.createSession({
      id: SESSION, title: 'Clean old logs', modelConfig: { provider: 'test', model: 'test' },
      status: 'running', createdAt: now, updatedAt: now,
    });
    registry = new RunRegistry();
    kernel = new DurableRunKernel({ stores: runs, ownerId: 'host', processInstanceId: 'killed-process', leaseDurationMs: 100 });
    registry.configureDurableKernel(kernel);
    await registry.startDurable({ runId: RUN, sessionId: SESSION, workspace: dir, cwd: dir }, now);
    await checkpointTool(RUN, now);
    now = 1_010;
    markSessionCommandTaskRunning({ id: 'delete-task', sessionId: SESSION, title: 'Clean old logs', shortName: 'Cleanup', createdAt: now });
  });

  afterEach(() => {
    expect(dispatchTool).not.toHaveBeenCalled();
    dispatchTool.mockClear();
    registry.clear();
    resetBackgroundTaskLedgerForTest();
    db.close();
    vi.restoreAllMocks();
    if (previousDataDir === undefined) delete process.env.CODE_AGENT_DATA_DIR;
    else process.env.CODE_AGENT_DATA_DIR = previousDataDir;
    rmSync(dir, { recursive: true, force: true });
  });

  function restart() {
    registry.clear();
    registry = new RunRegistry();
    kernel = new DurableRunKernel({ stores: runs, ownerId: 'host', processInstanceId: 'restarted-process', leaseDurationMs: 100 });
    registry.configureDurableKernel(kernel);
  }

  async function checkpointTool(runId: string, at: number, status: 'dispatched' | 'succeeded' = 'dispatched') {
    await registry.checkpointNativeToolOperation({
      runId, sourceMessageId: 'cleanup-request', toolName: 'Bash', logicalOperationId: `${runId}-delete`,
      providerOperationId: `${runId}-execution`, sideEffect: true, status, now: at,
    });
  }

  function seedSurvivingApproval() {
    approvals.insert({
      id: 'surviving-delete', kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: SESSION,
      payload: { sessionId: SESSION, toolCallId: 'delete-call', tool: 'Bash', requestedAt: 1_005 },
      submittedAt: 1_005,
    });
  }

  function runtime() {
    const ports = createUnavailableNativeRecoveryPorts();
    return createDurableRecoveryRuntime({
      registry, kernel, dataDir: dir,
      nativeRecoveryPorts: { ...ports, tool: { ...ports.tool, dispatchPrepared: dispatchTool } },
    });
  }

  it('crash-interrupted native root is untouched by task restart recovery and remains recoverable', async () => {
    const closeRoot = vi.spyOn(runs, 'closeParkedWaitingRunForSession');
    const before = await runs.get(RUN);
    expect(await runs.listPendingOperations(RUN)).toMatchObject([
      { kind: 'tool_call', status: 'dispatched', sideEffect: true,
        providerOperationId: `${RUN}-execution`, requiresHumanConfirmation: undefined },
    ]);
    restart();
    now = 1_200;
    expect(await recoverInterruptedSessionCommandTasks()).toBe(1);
    expect(closeRoot).not.toHaveBeenCalled();
    expect(await runs.get(RUN)).toEqual(before);
    const plans = await registry.recoverDurable(now);
    expect(plans).toHaveLength(1);
    expect(plans[0].envelope).toMatchObject({ runId: RUN, status: 'recovering', engine: { kind: 'native' } });
    expect(plans[0].pendingOperations).toMatchObject([
      { kind: 'tool_call', status: 'prepared', providerOperationId: `${RUN}-execution` },
    ]);
    expect((await runs.get(RUN))?.terminal).toBeUndefined();
  });

  it('settled terminal marker only reprojects its result and leaves the root alone', async () => {
    const before = await runs.get(RUN);
    settleSessionCommandTaskMarkerForDeferredProjection({
      id: 'delete-task', sessionId: SESSION, title: 'Clean old logs', shortName: 'Cleanup',
      createdAt: 1_010, status: 'completed', resultText: 'Files reviewed',
    });
    restart();
    now = 1_200;
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get(RUN)).toEqual(before);
    expect(sessions.getMessages(SESSION).some((message) => message.metadata?.backgroundTaskInterrupted)).toBe(false);
  });

  it.each([true, false])('recovers a failed result with a safe card and model diagnostics (raw detail recorded: %s)', async (recordRawDetail) => {
    const command = 'cp reports/q3.txt archive/';
    const detail = formatSessionTaskOutcomeNotDone('en', 'failed');
    const rawDetail = formatSessionTaskCommandFailed('en', command, 'No such file or directory');
    settleSessionCommandTaskMarkerForDeferredProjection({
      id: 'delete-task', sessionId: SESSION, title: 'Archive report', shortName: 'Archive',
      createdAt: 1_010, status: 'failed', detail, resultText: `${detail}\n\n${rawDetail}`,
      ...(recordRawDetail ? { rawDetail } : {}),
    });

    await recoverInterruptedSessionCommandTasks();

    const message = sessions.getMessages(SESSION).find((entry) => entry.id === 'session-task-result-delete-task');
    expect(message?.content).toContain(rawDetail);
    expect(message?.metadata?.backgroundTaskResult).toMatchObject({ status: 'failed', summary: detail });
  });

  async function seedChild(status: 'running' | 'waiting' | 'recovering' = 'running', sessionId = SESSION, options: { sibling?: boolean; completed?: boolean } = {}) {
    await registry.startAuxiliaryDurableChild({
      runId: 'delete-task', sessionId, workspace: dir, cwd: dir,
    }, RUN, 1_020);
    await checkpointTool('delete-task', 1_020);
    if (status !== 'running') {
      // Snapshot the interrupted child's status through the same checkpoint writer,
      // preserving the production tool operation and native descriptor unchanged.
      const child = registry.getDurableEnvelope('delete-task')!;
      await registry.checkpointDurable('delete-task', {
        now: 1_021, status, state: registry.getDurableCheckpointState('delete-task'),
        pendingOperations: child.pendingOperations ?? [], childRuns: child.childRuns,
        events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_021 }],
      });
    }
    if (options.sibling) {
      await registry.startAuxiliaryDurableChild({
        runId: 'sibling-task', sessionId: SESSION, workspace: dir, cwd: dir,
      }, RUN, 1_021);
      await checkpointTool('sibling-task', 1_021);
    }
    if (options.completed) {
      await checkpointTool('delete-task', 1_023, 'succeeded');
      await registry.terminalDurable('delete-task', {
        status: 'completed', now: 1_023,
        event: { type: 'run_completed', payload: {}, recordedAt: 1_023 },
      });
    }
    await checkpointTool(RUN, 1_024, 'succeeded');
    await registry.terminalDurable(RUN, {
      now: 1_025, status: 'completed',
      event: { type: 'run_completed', payload: {}, recordedAt: 1_025 },
    });
    restart();
    now = 1_200;
  }

  async function latestProjection() {
    return projectDurableRunToSessionPayload(mapDurableRunView('session_replay', (await runs.getLatestBySession(SESSION))!));
  }

  it.each(['running', 'waiting', 'recovering'] as const)('child (a) production recovery closes expired %s task child; clears marker; second pass preserves updated_at', async (status) => {
    await seedChild(status);
    const root = await runs.get(RUN);
    expect(root?.status).toBe('completed');
    expect(await runs.listPendingOperations('delete-task')).toMatchObject([
      { kind: 'tool_call', status: 'dispatched', sideEffect: true,
        providerOperationId: 'delete-task-execution', requiresHumanConfirmation: undefined },
    ]);
    expect(approvals.listByKindAndStatus('tool_approval', 'pending')).toEqual([]);
    if (status === 'waiting') {
      expect(await latestProjection()).toMatchObject({ durableWaitingInput: true });
      console.log('PRE-FIX child engine_kind=native status=waiting pending_approvals=[] payload=', await latestProjection());
    }
    const closeRoot = vi.spyOn(runs, 'closeParkedWaitingRunForSession');
    await recoverInterruptedSessionCommandTasks();
    expect(closeRoot).not.toHaveBeenCalled();
    expect(await runs.get('delete-task')).toMatchObject({
      status: 'cancelled', attempt: 2, owner: { epoch: 2 },
      terminal: { reason: 'approval_lost_on_restart' },
    });
    expect(await latestProjection()).toEqual({ status: 'interrupted' });
    expect(dispatchTool).not.toHaveBeenCalled();
    const child = await runs.get('delete-task');
    const recovery = runtime();
    expect(await recovery.recoverAndDispatch(now)).toEqual([]);
    now = 1_500;
    expect(await recoverInterruptedSessionCommandTasks()).toBe(0);
    expect(await recovery.recoverAndDispatch(now)).toEqual([]);
    expect(await runs.get('delete-task')).toEqual(child);
    expect(await runs.get(RUN)).toEqual(root);
    await recovery.shutdown();
  });

  it('child (b) live lease remains untouched until production deferred retry at expiry', async () => {
    await seedChild();
    now = 1_050;
    const before = await runs.get('delete-task');
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get('delete-task')).toEqual(before);
    const recovery = runtime();
    expect(await recovery.recoverAndDispatch(1_100)).toEqual([]);
    expect(await runs.get('delete-task')).toEqual(before);
    expect(await recovery.recoverAndDispatch(1_120)).toEqual([]);
    expect(await runs.get('delete-task')).toMatchObject({ status: 'cancelled', terminal: { reason: 'approval_lost_on_restart' } });
    expect(await latestProjection()).toEqual({ status: 'interrupted' });
    await recovery.shutdown();
  });

  const file = () => sessionCommandMarkerPath('delete-task');
  const messages = () => sessions.getMessages(SESSION).filter(m => m.metadata?.backgroundTaskResult);
  const status = () => db.prepare("SELECT status FROM background_task_terminal_tasks WHERE id='delete-task'").get();
  const broadcast = vi.fn();
  async function parkApproval() {
    await seedChild('waiting');
    sessions.addMessage(SESSION, { id: 'review-request', role: 'user', content: 'Review', timestamp: 1021 });
    const args = { command: 'echo reviewed' };
    sessions.addMessage(SESSION, {
      id: 'assistant', role: 'assistant', content: '', timestamp: 1022,
      toolCalls: [{ id: 'review', name: 'Bash', arguments: args }],
    });
    approvals.insert({
      id: 'approval', kind: 'tool_approval', agentId: 'delete-task', agentName: null, coordinatorId: SESSION,
      submittedAt: 1023, payload: {
        sessionId: SESSION, nativeRunId: 'delete-task', requestedAt: 1023, tool: 'Bash',
        toolCallId: 'review', argsRef: { sessionId: SESSION, toolCallId: 'review' },
        ...computeLedgerArgsSurvival('Bash', args),
      },
    });
    restart();
    now = 1200;
    broadcast.mockClear();
    vi.spyOn(await import('../../../../src/host/task/TaskManager'), 'getTaskManager')
      .mockReturnValue({ broadcastPersistedMessage: broadcast } as never);
    await recoverInterruptedSessionCommandTasks();
  }

  it.each([
    ['allow', true, 'completed', 'reviewed once'],
    ['allow', false, 'failed', 'disk full'],
    ['deny', false, 'cancelled', 'declined'],
  ] as const)('two boots and competing %s clicks give one %s tool outcome and a %s report', async (response, success, expected, text) => {
    await parkApproval();
    restart();
    await recoverInterruptedSessionCommandTasks();
    expect(approvals.getById('approval')?.status).toBe('pending');
    expect(existsSync(file())).toBe(true);
    expect(messages()).toEqual([]);
    expect(status()).toBeUndefined();
    const executeTool = vi.fn(async () => success ? { success, output: `[cwd: /tmp/fixture/workspace]\n${text}` } : { success, error: text });
    const click = () => resumeSurvivingParkedApproval({
      requestId: 'approval', now, response,
      ports: {
        repo: approvals, durableRunRepository: runs, loadMessages: id => sessions.getMessages(id),
        resolveWorkingDirectory: () => dir, now: () => now, executeTool,
        persistToolMessage: async (id, message) => { sessions.addMessage(id, message); },
      },
    });
    await Promise.all([click(), click()]);
    expect(executeTool).toHaveBeenCalledTimes(response === 'allow' ? 1 : 0);
    expect(status()).toEqual({ status: expected });
    expect(messages()).toHaveLength(1);
    expect(messages()[0]).toMatchObject({
      id: 'session-task-result-delete-task', content: expect.stringContaining(text),
      metadata: { backgroundTaskResult: { status: expected } },
    });
    expect(messages()[0].content).not.toContain('[cwd:');
    const visible = projectTurns(sessions.getMessages(SESSION), SESSION, false).turns
      .flatMap(turn => turn.nodes).filter(node => node.messageId === messages()[0].id);
    expect(visible.map(node => node.content)).toEqual([expect.stringContaining(text)]);
    expect(messages()[0].metadata?.backgroundTaskInterrupted).toBeUndefined();
    expect(broadcast).toHaveBeenCalledWith(SESSION, expect.objectContaining({ id: messages()[0].id }));
    expect(existsSync(file())).toBe(false);
    expect((await runs.get('delete-task'))?.status).toBe('cancelled');
  });

  it.each(['owned', 'leased'] as const)('settled reply is independent and closes only the %s child when allowed', async mode => {
    await parkApproval();
    if (mode === 'owned') {
      const hydrated = hydrateApprovalGatesAtBoot(approvals, now, {
        durableRunRepository: runs, loadSessionMessages: id => sessions.getMessages(id),
        resolveWorkingDirectory: () => dir,
      });
      expect(hydrated.survived).toBe(1);
      await vi.waitFor(async () => expect((await runs.get('delete-task'))?.interruptCause).toBe('guard_halt'));
      await registry.recoverDurable(now);
      expect(registry.getDurableEnvelope('delete-task')?.status).toBe('waiting');
      expect(registry.hasDurableOwner('delete-task')).toBe(true);
      vi.spyOn(applicationRegistry, 'getConfiguredApplicationRunRegistry').mockReturnValue(registry);
    } else now = 1050;
    const before = await runs.get('delete-task');
    const read = async (pending = false) => {
      const service = new DurableRunReadService(resolveDurableRunRollout({}), runs, () => true, () => pending);
      return projectDurableRunToSessionPayload(await service.readSessionReplay(SESSION, () => ({})));
    };
    await resumeSurvivingParkedApproval({
      requestId: 'approval', now, response: 'allow',
      ports: {
        repo: approvals, durableRunRepository: runs, loadMessages: id => sessions.getMessages(id),
        resolveWorkingDirectory: () => dir, now: () => now, executeTool: async () => ({ success: true, output: 'done' }),
        persistToolMessage: async (id, message) => { sessions.addMessage(id, message); },
      },
    });
    if (mode === 'leased') {
      expect(await runs.get('delete-task')).toEqual(before);
      expect(await read(true)).toMatchObject({ durableWaitingInput: true });
      expect(await read()).toEqual({ status: 'completed' });
      now = 1500;
      restart();
      await recoverInterruptedSessionCommandTasks();
    }
    expect((await runs.get('delete-task'))?.terminal?.reason).toBe('parked_approval_closed');
    expect(registry.hasDurableOwner('delete-task')).toBe(false);
    expect(await read()).toEqual({ status: 'completed' });
    expect(messages()).toHaveLength(1);
    expect(broadcast.mock.calls[0][1].metadata.correlation?.turnId).toBe(messages()[0].id);
  });

  it.each(['expired', 'missing directory', 'later expiry'])('closes without execution on %s', async reason => {
    await parkApproval();
    if (reason === 'expired') now += INTERACTION_TIMEOUTS.PARKED_APPROVAL;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const hydration = hydrateApprovalGatesAtBoot(approvals, now, {
        durableRunRepository: runs, loadSessionMessages: id => sessions.getMessages(id),
        resolveWorkingDirectory: () => reason === 'missing directory' ? null : dir,
        persistToolMessage: async (id, message) => { sessions.addMessage(id, message); },
      });
      if (reason === 'later expiry') {
        expect(hydration.survived).toBe(1);
        now += INTERACTION_TIMEOUTS.PARKED_APPROVAL;
        await vi.advanceTimersByTimeAsync(INTERACTION_TIMEOUTS.PARKED_APPROVAL);
      }
    } finally {
      vi.useRealTimers();
    }
    await vi.waitFor(() => expect(status()).toEqual({ status: 'cancelled' }));
    expect(approvals.getById('approval')?.status).toBe('rejected');
    expect(messages()).toHaveLength(1);
    expect(messages()[0].content).toContain('not executed');
    expect(existsSync(file())).toBe(false);
  });

  it('child (c) surviving pending tool approval preserves waiting child and marker', async () => {
    await seedChild('waiting');
    seedSurvivingApproval();
    const before = await runs.get('delete-task');
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get('delete-task')).toEqual(before);
    expect(await latestProjection()).toMatchObject({ durableWaitingInput: true });
  });

  it('child deferred retry rechecks a pending tool approval inserted after startup', async () => {
    await seedChild('waiting');
    now = 1_050;
    await recoverInterruptedSessionCommandTasks();
    seedSurvivingApproval();
    const before = await runs.get('delete-task');
    const recovery = runtime();
    await recovery.recoverAndDispatch(1_100);
    expect(await runs.get('delete-task')).toEqual(before);
    expect(await latestProjection()).toMatchObject({ durableWaitingInput: true });
    await recovery.shutdown();
  });

  it('child (d) same-session sibling with another run_id stays untouched', async () => {
    await seedChild('running', SESSION, { sibling: true });
    const sibling = await runs.get('sibling-task');
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get('delete-task')).toMatchObject({ status: 'cancelled' });
    expect(await runs.get('sibling-task')).toEqual(sibling);
  });

  it('child belonging to another session is untouched even if taskId matches', async () => {
    await seedChild('waiting', 'another-session');
    const before = await runs.get('delete-task');
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get('delete-task')).toEqual(before);
  });

  it('already-terminal child is a no-op without an updated_at rewrite', async () => {
    await seedChild('running', SESSION, { completed: true });
    const before = await runs.get('delete-task');
    now = 1_500;
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get('delete-task')).toEqual(before);
  });

  it('existing abandoned claims still support their explicit live-lease takeover without the new opt-in', async () => {
    await seedChild();
    const child = (await runs.get('delete-task'))!;
    expect(await runs.claimAbandonedLease({
      runId: child.runId, expectedEpoch: child.owner!.epoch,
      abandonedProcessInstanceId: child.owner!.processInstanceId,
      ownerId: 'host', processInstanceId: 'explicit-abandoned-recovery', now: 1_050, leaseDurationMs: 100,
    })).toMatchObject({ envelope: { status: 'recovering' }, owner: { epoch: 2 } });
  });

  it('lease renewed between child read and abandoned claim is fenced atomically', async () => {
    await seedChild();
    const child = (await runs.get('delete-task'))!;
    const claim = runs.claimAbandonedLease.bind(runs);
    vi.spyOn(runs, 'claimAbandonedLease').mockImplementationOnce(async (input) => {
      await runs.renewLease(child.runId, child.owner!, 1_500);
      return claim(input);
    });
    await recoverInterruptedSessionCommandTasks();
    expect(await runs.get('delete-task')).toMatchObject({
      status: 'running', attempt: 1, owner: { epoch: 1, leaseExpiresAt: 1_500 },
    });
    expect((await runs.get('delete-task'))?.terminal).toBeUndefined();
    const recovery = runtime();
    expect(await recovery.recoverAndDispatch(1_500)).toEqual([]);
    expect(await runs.get('delete-task')).toMatchObject({ status: 'cancelled' });
    await recovery.shutdown();
  });

});
