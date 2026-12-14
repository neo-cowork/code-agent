// ============================================================================
// 停车审批收口后会话不再 running、run 离开 waiting
// （N-FIX-PARKED-APPROVAL-SURVIVE-RESTART-RESUME-FU1-FU1）
// 证据档：real file-backed SQLite（sessions/messages/pending_approvals/durable_runs 全真）+ 真 hydrate/resume。
// ============================================================================

import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { hydrateApprovalGatesAtBoot } from '../../../src/host/agent/parkedApprovalHydration';
import { resumeSurvivingParkedApproval, type ParkedApprovalResumePorts } from '../../../src/host/agent/parkedApprovalResume';
import { computeLedgerArgsSurvival, describeParkedApprovalClosure } from '../../../src/host/agent/parkedApprovalSurvival';
import { mapDurableRunToSessionStatus, mapDurableRunView, projectDurableRunToSessionPayload } from '../../../src/host/app/durableRunReadService';
import { LAUNCH_EXPIRY_FEEDBACK_PREFIX } from '../../../src/shared/constants/pendingApproval';
import type { createLogger } from '../../../src/host/services/infra/logger';
import type { PendingOperation } from '../../../src/shared/contract/durableRun';
import type { Message, Session } from '../../../src/shared/contract';

vi.mock('../../../src/host/agent/planApproval', () => ({
  getPlanApprovalGate: () => ({ attachPersistence: () => 0 }),
}));
vi.mock('../../../src/host/agent/swarmLaunchApproval', () => ({
  getSwarmLaunchApprovalGate: () => ({ attachPersistence: () => 0 }),
}));

const HOUR = 3_600_000;

describe('parked approval closure → ledger denied result + run leaves waiting (real SQLite)', () => {
  let dir: string;
  let db: BetterSqlite3.Database;
  let sessions: SessionRepository;
  let approvals: PendingApprovalRepository;
  let runs: DurableRunRepository;
  let registry: RunRegistry;

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'parked-closure-')));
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
    registry = new RunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({
      stores: runs, ownerId: 'first-host', processInstanceId: 'first-process', leaseDurationMs: 100,
    }));
  });
  afterEach(() => {
    registry.clear();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const persistToolMessage = async (sessionId: string, message: Message) => {
    sessions.addMessage(sessionId, message);
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  function seedSession(id: string, cwd: string | null, command = 'echo hi', toolCallId = `call-${id}`) {
    sessions.createSession({
      id, title: id, modelConfig: { provider: 'openai', model: 'gpt-5' },
      ...(cwd ? { workingDirectory: cwd } : {}), createdAt: 1, updatedAt: 1, status: 'running',
    } as Session);
    sessions.addMessage(id, {
      id: `${id}-assistant`, role: 'assistant', content: '', timestamp: 10,
      toolCalls: [{ id: toolCallId, name: 'Bash', arguments: { command } }],
    } as Message);
  }

  function seedRow(id: string, sessionId: string, toolCallId: string, requestedAt: number, command = 'echo hi') {
    approvals.insert({
      id, kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: sessionId,
      payload: {
        sessionId, toolCallId, tool: 'Bash', type: 'command', permissionLevel: 'medium', requestedAt,
        argsRef: { sessionId, toolCallId },
        ...computeLedgerArgsSurvival('Bash', { command }),
      },
      submittedAt: requestedAt,
    });
  }

  async function seedWaitingRun(runId: string, sessionId: string) {
    await registry.startDurable({ runId, sessionId, workspace: dir, cwd: dir }, 1_000);
    await registry.checkpointDurable(runId, {
      now: 1_020, status: 'waiting',
      state: registry.getDurableCheckpointState(runId),
      engineCursor: registry.getDurableEnvelope(runId)?.cursor.engineCursor,
      pendingOperations: registry.getDurableEnvelope(runId)?.pendingOperations ?? [],
      childRuns: [], interruptCause: 'guard_halt', autoResumeCount: 0,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_020 }],
    });
    expect((await runs.get(runId))?.status).toBe('waiting');
  }

  const deniedResults = (sessionId: string) => sessions.getMessages(sessionId)
    .filter((m) => m.role === 'tool').flatMap((m) => m.toolResults ?? []);

  it('① 无 cwd 的 args_unavailable 行：行 rejected、台账有 denied 结果句、run cancelled、投影 interrupted', async () => {
    seedSession('s1', null);
    seedRow('a1', 's1', 'call-s1', 1_000);
    await seedWaitingRun('run-1', 's1');
    expect(mapDurableRunToSessionStatus('waiting')).toBe('running'); // 修前的僵尸投影

    hydrateApprovalGatesAtBoot(approvals, 2_000, {
      loadSessionMessages: (id) => sessions.getMessages(id),
      resolveWorkingDirectory: (id) => sessions.getSession(id)?.workingDirectory || null,
      durableRunRepository: runs,
      persistToolMessage,
    });
    await flush();

    expect(approvals.getById('a1')).toMatchObject({ status: 'rejected' });
    const results = deniedResults('s1');
    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].error).toBe(describeParkedApprovalClosure('args_unavailable', 'working_directory_unavailable'));
    const env = await runs.get('run-1');
    expect(env?.status).toBe('cancelled');
    expect(mapDurableRunToSessionStatus(env!.status)).toBe('interrupted');
  });

  it('② expired_after_restart_24h（25h 老行）：同样落句 + 收 run', async () => {
    seedSession('s2', '/work/s2');
    const requestedAt = 1_000;
    seedRow('a2', 's2', 'call-s2', requestedAt);
    await seedWaitingRun('run-2', 's2');

    hydrateApprovalGatesAtBoot(approvals, requestedAt + 25 * HOUR, {
      loadSessionMessages: (id) => sessions.getMessages(id),
      resolveWorkingDirectory: () => '/work/s2',
      durableRunRepository: runs,
      persistToolMessage,
    });
    await flush();

    expect(approvals.getById('a2')?.feedback).toBe('Auto-rejected after restart: expired_after_restart_24h');
    expect(deniedResults('s2')[0].error).toBe('这一步等你确认超过 24 小时，已自动作废，没有执行。');
    expect((await runs.get('run-2'))?.status).toBe('cancelled');
  });

  it('③ 点击批准：命令只执行一次、run 离开 waiting；二次点击不再执行', async () => {
    seedSession('s3', '/work/s3');
    seedRow('a3', 's3', 'call-s3', 1_000);
    await seedWaitingRun('run-3', 's3');
    const executeTool = vi.fn(async () => ({ success: true, output: 'hi' }));
    const ports = {
      repo: approvals,
      loadMessages: (id: string) => sessions.getMessages(id),
      resolveWorkingDirectory: () => '/work/s3',
      executeTool,
      persistToolMessage,
      now: () => 2_000,
      durableRunRepository: runs,
    } as unknown as ParkedApprovalResumePorts;

    const first = await resumeSurvivingParkedApproval({ requestId: 'a3', response: 'allow', now: 2_000, ports });
    expect(first).toMatchObject({ handled: true, status: 'executed' });
    const second = await resumeSurvivingParkedApproval({ requestId: 'a3', response: 'allow', now: 2_001, ports });
    expect(second.handled).toBe(false);

    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(sessions.getMessages('s3').filter((m) => m.role === 'tool')).toHaveLength(1);
    expect((await runs.get('run-3'))?.status).toBe('cancelled');
  });

  it('④ 同会话还有另一条幸存待批行：run 保持停靠，不收口', async () => {
    seedSession('s4', '/work/s4', 'echo a', 'call-a');
    sessions.addMessage('s4', {
      id: 's4-assistant-2', role: 'assistant', content: '', timestamp: 11,
      toolCalls: [{ id: 'call-b', name: 'Bash', arguments: { command: 'echo b' } }],
    } as Message);
    seedRow('a4', 's4', 'call-a', 1_000, 'echo a');
    seedRow('b4', 's4', 'call-b', 1_000, 'echo b');
    await seedWaitingRun('run-4', 's4');
    const ports = {
      repo: approvals,
      loadMessages: (id: string) => sessions.getMessages(id),
      resolveWorkingDirectory: () => '/work/s4',
      executeTool: vi.fn(async () => ({ success: true, output: 'ok' })),
      persistToolMessage,
      now: () => 2_000,
      durableRunRepository: runs,
    } as unknown as ParkedApprovalResumePorts;

    await resumeSurvivingParkedApproval({ requestId: 'a4', response: 'allow', now: 2_000, ports });

    expect(approvals.getById('b4')?.status).toBe('pending');
    expect((await runs.get('run-4'))?.status).toBe('waiting');
  });

  it('④ hydrate：会话里有幸存行 + 被拒行 → 不收 run', async () => {
    seedSession('s5', '/work/s5', 'echo a', 'call-a');
    sessions.addMessage('s5', {
      id: 's5-assistant-2', role: 'assistant', content: '', timestamp: 11,
      toolCalls: [{ id: 'call-b', name: 'Bash', arguments: { command: 'echo b' } }],
    } as Message);
    seedRow('a5', 's5', 'call-a', 1_000, 'echo a');
    approvals.insert({
      id: 'b5', kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: 's5',
      payload: { sessionId: 's5', toolCallId: 'call-b', tool: 'Bash', type: 'command', permissionLevel: 'medium', requestedAt: 1_000, argsRef: { sessionId: 's5', toolCallId: 'call-b' } },
      submittedAt: 1_000,
    });
    await seedWaitingRun('run-5', 's5');

    const counts = hydrateApprovalGatesAtBoot(approvals, 2_000, {
      loadSessionMessages: (id) => sessions.getMessages(id),
      resolveWorkingDirectory: () => '/work/s5',
      durableRunRepository: runs,
      persistToolMessage,
    });
    await flush();

    expect(counts).toMatchObject({ survived: 1, parked: 1 });
    expect((await runs.get('run-5'))?.status).toBe('waiting');
  });

  it('r1 hydrate：审批早于该会话当前 waiting run（run2）→ 不收 run2', async () => {
    seedSession('s6', null);
    seedRow('a6', 's6', 'call-s6', 500); // 审批发起于 run 创建（1_000）之前 → 属于旧 run1
    await seedWaitingRun('run-6', 's6');

    hydrateApprovalGatesAtBoot(approvals, 2_000, {
      loadSessionMessages: (id) => sessions.getMessages(id),
      resolveWorkingDirectory: () => null,
      durableRunRepository: runs,
      persistToolMessage,
    });
    await flush();

    expect(approvals.getById('a6')?.status).toBe('rejected');
    expect((await runs.get('run-6'))?.status).toBe('waiting');
  });

  it('r1 点击：审批早于该会话当前 waiting run（run2）→ 执行后不收 run2', async () => {
    seedSession('s7', '/work/s7');
    seedRow('a7', 's7', 'call-s7', 500);
    await seedWaitingRun('run-7', 's7');
    const ports = {
      repo: approvals,
      loadMessages: (id: string) => sessions.getMessages(id),
      resolveWorkingDirectory: () => '/work/s7',
      executeTool: vi.fn(async () => ({ success: true, output: 'ok' })),
      persistToolMessage,
      now: () => 2_000,
      durableRunRepository: runs,
    } as unknown as ParkedApprovalResumePorts;

    const out = await resumeSurvivingParkedApproval({ requestId: 'a7', response: 'allow', now: 2_000, ports });

    expect(out).toMatchObject({ handled: true, status: 'executed' });
    expect((await runs.get('run-7'))?.status).toBe('waiting');
  });

  it('⑧ 超 24h 的团队启动审批：行作废、停着的 run 收掉（不再每次启动都提醒等确认）；24h 内的照旧留着', async () => {
    const seedLaunch = (id: string, sessionId: string, requestedAt: number) => approvals.insert({
      id, kind: 'launch', agentId: null, agentName: null, coordinatorId: null,
      payload: { id, sessionId, status: 'pending', requestedAt, summary: '准备并行启动 2 个 agent', tasks: [] },
      submittedAt: requestedAt,
    });
    seedSession('s8', '/work/s8');
    seedSession('s9', '/work/s9');
    seedLaunch('launch-old', 's8', 1_000);
    seedLaunch('launch-fresh', 's9', 24 * HOUR);
    await seedWaitingRun('run-8', 's8');
    await seedWaitingRun('run-9', 's9');

    hydrateApprovalGatesAtBoot(approvals, 1_000 + 25 * HOUR, {
      loadSessionMessages: (id) => sessions.getMessages(id),
      resolveWorkingDirectory: (id) => sessions.getSession(id)?.workingDirectory || null,
      resolveSessionOriginKind: () => null,
      durableRunRepository: runs,
      persistToolMessage,
    });
    await flush();

    expect(approvals.getById('launch-old')).toMatchObject({ status: 'rejected' });
    // 用启动审批超时的同一前缀、不带分钟数：会话历史卡（launchApprovalsBySession）读成「已作废 · 等待确认超时」，不是「已拒绝」。
    const feedback = approvals.getById('launch-old')?.feedback ?? '';
    expect(feedback.startsWith(LAUNCH_EXPIRY_FEEDBACK_PREFIX)).toBe(true);
    expect(/^(\d+) minutes\./.test(feedback.slice(LAUNCH_EXPIRY_FEEDBACK_PREFIX.length))).toBe(false);
    expect((await runs.get('run-8'))?.status).toBe('cancelled');
    expect(approvals.getById('launch-fresh')?.status).toBe('pending');
    expect((await runs.get('run-9'))?.status).toBe('waiting');
  });

  async function seedRootWithParkedChild(sessionId: string, finishRoot = true) {
    await registry.startDurable({ runId: `${sessionId}-root`, sessionId, workspace: dir, cwd: dir }, 1_000);
    await registry.startAuxiliaryDurableChild({
      runId: `${sessionId}-continue`, sessionId, workspace: dir, cwd: dir,
    }, `${sessionId}-root`, 1_100);
    const continueEnvelope = registry.getDurableEnvelope(`${sessionId}-continue`);
    await registry.checkpointDurable(`${sessionId}-continue`, {
      now: 1_110, status: 'waiting',
      state: registry.getDurableCheckpointState(`${sessionId}-continue`),
      pendingOperations: continueEnvelope?.pendingOperations ?? [],
      childRuns: [], interruptCause: 'user_stop', autoResumeCount: 0,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_110 }],
    });
    await registry.startAuxiliaryDurableChild({
      runId: `${sessionId}-child`, sessionId, workspace: dir, cwd: dir,
    }, `${sessionId}-root`, 1_200);
    const childEnvelope = registry.getDurableEnvelope(`${sessionId}-child`);
    await registry.checkpointDurable(`${sessionId}-child`, {
      now: 1_210, status: 'waiting',
      state: registry.getDurableCheckpointState(`${sessionId}-child`),
      pendingOperations: childEnvelope?.pendingOperations ?? [],
      childRuns: [], interruptCause: 'guard_halt', autoResumeCount: 0,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_210 }],
    });
    if (!finishRoot) return;
    await registry.terminalDurable(`${sessionId}-root`, {
      now: 1_300, status: 'completed',
      event: { type: 'run_completed', payload: {}, recordedAt: 1_300 },
    });
  }

  async function waitingProjection(sessionId: string) {
    const latest = await runs.getLatestBySession(sessionId);
    // 重启后这条 run 不在本进程的可继续表里，读层把 continuable 标成 false，侧栏才显示等确认。
    return projectDurableRunToSessionPayload({
      ...mapDurableRunView('session_replay', latest!),
      continuable: false,
    });
  }

  function resumePorts(sessionId: string): ParkedApprovalResumePorts {
    return {
      repo: approvals,
      loadMessages: (id: string) => sessions.getMessages(id),
      resolveWorkingDirectory: () => `/work/${sessionId}`,
      executeTool: vi.fn(async () => ({ success: true, output: 'ok' })),
      persistToolMessage,
      now: () => 2_000,
      durableRunRepository: runs,
    } as unknown as ParkedApprovalResumePorts;
  }

  it('根 run 已结束时，最后一条待批答完会收掉 guard_halt 子 run，投影不再等确认', async () => {
    seedSession('s10', '/work/s10');
    seedRow('a10', 's10', 'call-s10', 1_500);
    await seedRootWithParkedChild('s10');
    expect((await waitingProjection('s10')).durableWaitingInput).toBe(true);

    await resumeSurvivingParkedApproval({ requestId: 'a10', response: 'allow', now: 2_000, ports: resumePorts('s10') });

    expect((await runs.get('s10-root'))?.status).toBe('completed');
    expect((await runs.get('s10-continue'))?.status).toBe('waiting');
    expect((await runs.get('s10-child'))?.status).toBe('cancelled');
    expect(await waitingProjection('s10')).not.toHaveProperty('durableWaitingInput');
  });

  it.each(['completed', 'cancelled'] as const)('父 run %s：hydrate 后答完最后一张审批，保留仅在信封标记预算耗尽的子 run', async (rootStatus) => {
    seedSession('s15', '/work/s15');
    seedRow('a15', 's15', 'call-s15', 1_500);
    await seedRootWithParkedChild('s15', rootStatus === 'completed');
    // 同 durableRunKernel 的预算耗尽投影，不追加 run_interrupted 事件。
    const child = (await runs.get('s15-continue'))!;
    await runs.replaceRecoveryProjection({
      runId: child.runId, attempt: child.attempt, expectedOwnerEpoch: child.owner!.epoch,
      status: 'waiting', pendingOperations: await runs.listPendingOperations(child.runId),
      interruptCause: 'budget_exhausted', updatedAt: 1_400,
    });

    const counts = hydrateApprovalGatesAtBoot(approvals, 1_800, {
      loadSessionMessages: (id) => sessions.getMessages(id),
      resolveWorkingDirectory: () => '/work/s15',
      durableRunRepository: runs,
      persistToolMessage,
    });
    await flush();
    expect(counts.survived).toBe(1);
    expect((await runs.get('s15-root'))?.status).toBe(rootStatus === 'completed' ? 'completed' : 'waiting');
    await resumeSurvivingParkedApproval({ requestId: 'a15', response: 'allow', now: 2_000, ports: resumePorts('s15') });

    expect((await runs.get('s15-root'))?.status).toBe(rootStatus);
    expect((await runs.get('s15-child'))?.status).toBe('cancelled');
    expect(await runs.get(child.runId)).toMatchObject({ status: 'waiting', interruptCause: 'budget_exhausted' });
  });

  it('同会话还有另一条待批时，guard_halt 子 run 继续停靠', async () => {
    seedSession('s11', '/work/s11', 'echo a', 'call-a');
    sessions.addMessage('s11', {
      id: 's11-assistant-2', role: 'assistant', content: '', timestamp: 11,
      toolCalls: [{ id: 'call-b', name: 'Bash', arguments: { command: 'echo b' } }],
    } as Message);
    seedRow('a11', 's11', 'call-a', 1_500, 'echo a');
    seedRow('b11', 's11', 'call-b', 1_500, 'echo b');
    await seedRootWithParkedChild('s11');

    await resumeSurvivingParkedApproval({ requestId: 'a11', response: 'allow', now: 2_000, ports: resumePorts('s11') });

    expect(approvals.getById('b11')?.status).toBe('pending');
    expect((await runs.get('s11-child'))?.status).toBe('waiting');
    expect((await waitingProjection('s11')).durableWaitingInput).toBe(true);
  });

  it('父 run 还在跑时，guard_halt 子 run 不收', async () => {
    seedSession('s12', '/work/s12');
    seedRow('a12', 's12', 'call-s12', 1_500);
    await registry.startDurable({ runId: 's12-root', sessionId: 's12', workspace: dir, cwd: dir }, 1_000);
    await registry.startAuxiliaryDurableChild({
      runId: 's12-child', sessionId: 's12', workspace: dir, cwd: dir,
    }, 's12-root', 1_200);
    const child = registry.getDurableEnvelope('s12-child');
    await registry.checkpointDurable('s12-child', {
      now: 1_210, status: 'waiting',
      state: registry.getDurableCheckpointState('s12-child'),
      pendingOperations: child?.pendingOperations ?? [],
      childRuns: [], interruptCause: 'guard_halt', autoResumeCount: 0,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_210 }],
    });
    // 测试内核租约只有 100ms。钉住未过期，旧的根 run 收口才不会把还在跑的父 run 当成死进程收掉。
    db.prepare('UPDATE durable_runs SET lease_expires_at = ? WHERE run_id = ?').run(9_000, 's12-root');

    await resumeSurvivingParkedApproval({ requestId: 'a12', response: 'allow', now: 2_000, ports: resumePorts('s12') });

    expect((await runs.get('s12-root'))?.status).toBe('running');
    expect((await runs.get('s12-child'))?.status).toBe('waiting');
  });

  it('未知写入还等确认的子 run，父 run 已结束也不收', async () => {
    seedSession('s13', '/work/s13');
    seedRow('a13', 's13', 'call-s13', 1_500);
    await registry.startDurable({ runId: 's13-root', sessionId: 's13', workspace: dir, cwd: dir }, 1_000);
    await registry.startAuxiliaryDurableChild({
      runId: 's13-child', sessionId: 's13', workspace: dir, cwd: dir,
    }, 's13-root', 1_200);
    const operation: PendingOperation = {
      ...new DurableRunKernel({
        stores: runs, ownerId: 'seed', processInstanceId: 'seed', leaseDurationMs: 100,
      }).prepareOperation({
        runId: 's13-child', operationId: 'tool:unknown', logicalOperationId: 'tool:unknown', attempt: 1,
        kind: 'tool_call', sideEffect: true, canDeduplicate: false, requiresHumanConfirmation: true, now: 1_210,
      }),
      status: 'unknown',
    };
    await registry.checkpointDurable('s13-child', {
      now: 1_220, status: 'waiting',
      state: registry.getDurableCheckpointState('s13-child'),
      pendingOperations: [operation],
      childRuns: [], interruptCause: 'guard_halt', autoResumeCount: 0,
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_220 }],
    });
    await registry.terminalDurable('s13-root', {
      now: 1_300, status: 'completed',
      event: { type: 'run_completed', payload: {}, recordedAt: 1_300 },
    });

    await resumeSurvivingParkedApproval({ requestId: 'a13', response: 'allow', now: 2_000, ports: resumePorts('s13') });

    expect((await runs.get('s13-root'))?.status).toBe('completed');
    expect((await runs.get('s13-child'))?.status).toBe('waiting');
  });

  it('hydrate 把 user_stop 改成 guard_halt 后，可继续的子 run 仍不收', async () => {
    seedSession('s14', '/work/s14');
    seedRow('a14', 's14', 'call-s14', 1_500);
    await registry.startDurable({ runId: 's14-root', sessionId: 's14', workspace: dir, cwd: dir }, 1_000);
    await registry.startAuxiliaryDurableChild({
      runId: 's14-child', sessionId: 's14', workspace: dir, cwd: dir,
    }, 's14-root', 1_200);
    const child = registry.getDurableEnvelope('s14-child');
    await registry.checkpointDurable('s14-child', {
      now: 1_210, status: 'waiting',
      state: registry.getDurableCheckpointState('s14-child'),
      pendingOperations: child?.pendingOperations ?? [],
      childRuns: [], interruptCause: 'guard_halt', autoResumeCount: 0,
      events: [{ type: 'run_interrupted', payload: { cause: 'user_stop' }, recordedAt: 1_210 }],
    });
    await registry.terminalDurable('s14-root', {
      now: 1_300, status: 'completed',
      event: { type: 'run_completed', payload: {}, recordedAt: 1_300 },
    });

    await resumeSurvivingParkedApproval({ requestId: 'a14', response: 'allow', now: 2_000, ports: resumePorts('s14') });

    expect((await runs.get('s14-root'))?.status).toBe('completed');
    expect((await runs.get('s14-child'))?.status).toBe('waiting');
    expect((await runs.get('s14-child'))?.interruptCause).toBe('guard_halt');
  });
});
