// ============================================================================
// 重启后批准幸存停车审批：run 已被 recoverDurable 认领成 waiting、没有活 handle
// （N-FIX-PARKED-APPROVAL-RESUME-INACTIVE-RUN）
// ----------------------------------------------------------------------------
// 重启前进程已死（租约过期）；重启后 recoverDurable 把 run 回收成 waiting——只登记 durable
// owner + envelope，不注册 RunHandle。批准一路走生产入口：
//   resumeSurvivingParkedApproval → executeRecoveredLedgerTool → 真 ToolExecutor.execute
//   → prepareNativeToolCheckpoint（读 application run registry）→ 真 Write 工具落盘。
// 修复前：hasDurableOwner 为真 → checkpointNativeToolOperation 抛
// 「Native Durable Run … is not active」→ 工具根本没跑，却被报成 executed。
//
// run 上带 waiting 的 approval 操作是恢复契约里的「等审批」形状（durableRunKernel 对它的
// 分类、NativeRecoveryHost 的 approval 分支都按它写），本文件前 3 例用它造「有 durable owner、
// 没有 handle」的状态。现网原生 run 的 pending 操作里只有 model 操作、不写 approval 操作
// （真跑库 durable_run_pending_operations 实测），那个形状见末尾「现网原生形状」一例。
// 证据档位：hermetic-protocol（real file-backed SQLite + 真 kernel/registry + 真工具落盘）。
// ============================================================================

import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';

vi.mock('../../../src/host/tools/shell/dynamicDescription', () => ({
  generateBashDescription: async () => null,
}));

import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../src/host/app/applicationRunRegistry';
import { createApplicationNativeRecoveryPorts } from '../../../src/host/app/nativeRecoveryHost';
import { executeRecoveredLedgerTool, type LedgerToolExecutionPorts } from '../../../src/host/runtime/ledgerToolExecution';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import type { DurableRecoveryDispatchResult } from '../../../src/host/runtime/durableRecoveryDispatcher';
import { createDurableRecoveryRuntime } from '../../../src/host/runtime/durableRecoveryRuntime';
import type { NativeRecoveryDescriptor } from '../../../src/host/runtime/nativeRecoveryHost';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { notificationService } from '../../../src/host/services/infra/notificationService';
import { hydrateApprovalGatesAtBoot } from '../../../src/host/agent/parkedApprovalHydration';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
import { sanitizeToolCallsForHistory } from '../../../src/host/agent/messageHandling/converter';
import { computeLedgerArgsSurvival } from '../../../src/host/agent/parkedApprovalSurvival';
import {
  resumeSurvivingParkedApproval,
  type ParkedApprovalResumePorts,
} from '../../../src/host/agent/parkedApprovalResume';
import { getToolCache } from '../../../src/host/services/infra/toolCache';
import { fileReadTracker } from '../../../src/host/tools/fileReadTracker';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import type { Message } from '../../../src/shared/contract';
import type { PermissionResponse } from '../../../src/shared/contract/permission';
import type { PendingOperation } from '../../../src/shared/contract/durableRun';

/**
 * 生产恢复端口的 approval.read 经 getDatabase 单例读审批仓储：装了替身就指到本例的真实
 * SQLite 仓储，没装时原样交回真单例（前 3 例不走这条）。
 */
const coreDatabase = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/services/core/databaseService')>();
  return { ...actual, getDatabase: () => coreDatabase.current ?? actual.getDatabase() };
});

const planAttach = vi.fn(() => 0);
const launchAttach = vi.fn(() => 0);
vi.mock('../../../src/host/agent/planApproval', () => ({
  getPlanApprovalGate: () => ({ attachPersistence: planAttach }),
}));
vi.mock('../../../src/host/agent/swarmLaunchApproval', () => ({
  getSwarmLaunchApprovalGate: () => ({ attachPersistence: launchAttach }),
}));

describe('重启后批准幸存停车审批：run 已认领成 waiting、无活 handle（real SQLite + 真 ToolExecutor）', () => {
  let dir: string;
  let workspace: string;
  let db: BetterSqlite3.Database;
  let approvals: PendingApprovalRepository;
  let runs: DurableRunRepository;
  let first: RunRegistry;
  let second: RunRegistry;
  let messages: Message[];
  let persisted: Message[];

  const sessionId = 'recovered-run-session';
  const runId = 'run-recovered-waiting';
  const approvalId = 'appr-recovered-waiting';
  const toolCallId = 'call-recovered-waiting';
  const assistantMessageId = 'assistant-recovered-waiting';
  const reportRelativePath = 'weekly-progress.md';

  const kernelFor = (owner: string) => new DurableRunKernel({
    stores: runs, ownerId: owner, processInstanceId: `${owner}-process`, leaseDurationMs: 100,
  });

  beforeAll(() => { getProtocolRegistry(); });

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'parked-approval-recovered-run-')));
    workspace = realpathSync(mkdtempSync(path.join(dir, 'ws-')));
    db = new Database(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE pending_approvals (
        id TEXT PRIMARY KEY, kind TEXT, agent_id TEXT, agent_name TEXT, coordinator_id TEXT,
        payload_json TEXT, status TEXT, submitted_at INTEGER, resolved_at INTEGER, feedback TEXT
      );
    `);
    approvals = new PendingApprovalRepository(db);
    runs = new DurableRunRepository(db);
    runs.migrate();
    first = new RunRegistry();
    first.configureDurableKernel(kernelFor('first-host'));
    second = getApplicationRunRegistry();
    second.configureDurableKernel(kernelFor('second-host'));
    messages = [];
    persisted = [];
    getToolCache().clear();
    fileReadTracker.clear();
    resetPermissionModeManager();
  });

  afterEach(() => {
    first.clear();
    resetApplicationRunRegistryForTests();
    resetPermissionModeManager();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** 恢复宿主认得出的一条 run 的 native 描述符（workspace 指纹与生产 resolveWorkspace 同算法）。 */
  function nativeDescriptor(input: {
    logicalOperationId: string;
    operationId: string;
    phase: NativeRecoveryDescriptor['phase'];
    approvalId?: string;
  }): NativeRecoveryDescriptor {
    return {
      schemaVersion: 1,
      kind: 'native',
      sourceMessageId: 'user-recovered-waiting',
      provider: 'openai',
      model: 'gpt-test',
      workspace: { root: workspace, cwd: workspace, fingerprint: createHash('sha256').update(workspace).digest('hex') },
      logicalOperationId: input.logicalOperationId,
      operationId: input.operationId,
      phase: input.phase,
      checkpointSequence: 1,
      ...(input.approvalId ? { approvalId: input.approvalId } : {}),
    };
  }

  /**
   * 重启前：run 是 running，带 waiting 的 approval 操作，租约 1_100 过期（进程已死）。
   * asApprovalWait=true 时 checkpoint 状态是指向这条操作的 native 描述符 + approval_recovered
   * 事件——NativeRecoveryHost 要靠它才走得到 approval 分支（缺描述符判 descriptor_missing）。
   */
  async function seedRunningApprovalRun(asApprovalWait = false): Promise<void> {
    await first.startDurable({ runId, sessionId, workspace, cwd: workspace }, 1_000);
    const operation: PendingOperation = {
      ...kernelFor('seed').prepareOperation({
        runId, operationId: `approval:${approvalId}`, logicalOperationId: approvalId, attempt: 1,
        kind: 'approval', sideEffect: false, canDeduplicate: true, requiresHumanConfirmation: true,
        providerOperationId: `approval:${approvalId}`, now: 1_010,
      }),
      status: 'waiting',
    };
    await first.checkpointDurable(runId, {
      now: 1_020, status: 'running',
      state: asApprovalWait
        ? nativeDescriptor({ logicalOperationId: approvalId, operationId: operation.operationId, phase: 'approval_waiting', approvalId })
        : first.getDurableCheckpointState(runId),
      engineCursor: first.getDurableEnvelope(runId)?.cursor.engineCursor,
      pendingOperations: [operation], childRuns: [],
      events: [{
        type: asApprovalWait ? 'approval_recovered' : 'run_checkpointed',
        payload: asApprovalWait ? { runId } : {},
        recordedAt: 1_020,
      }],
    });
    first.clear(); // 进程死亡：不再续租
    expect((await runs.get(runId))?.status).toBe('running');
  }

  /**
   * 现网原生 run 的形状（真跑库 durable_run_pending_operations 实测）：停车审批的 run 上只有
   * 已成功的 model 操作，没有 approval 操作。
   */
  async function seedProductionNativeRun(): Promise<void> {
    await first.startDurable({ runId, sessionId, workspace, cwd: workspace }, 1_000);
    const modelOperationId = '3e532296-5ec7-4f94-aa0d-21b42c6c247e';
    const operation: PendingOperation = {
      ...kernelFor('seed').prepareOperation({
        runId, operationId: `model:${modelOperationId}`, logicalOperationId: modelOperationId, attempt: 1,
        kind: 'model_call', sideEffect: false, canDeduplicate: false, now: 1_010,
      }),
      status: 'succeeded',
      resultRef: `model-result:${modelOperationId}`,
    };
    await first.checkpointDurable(runId, {
      now: 1_020, status: 'running',
      state: nativeDescriptor({ logicalOperationId: modelOperationId, operationId: operation.operationId, phase: 'after_model_dispatch' }),
      engineCursor: { schemaVersion: 1, runtime: 'native', operationId: operation.operationId, phase: 'after_model_dispatch' },
      pendingOperations: [operation], childRuns: [],
      events: [{ type: 'native_model_operation', payload: { operationId: operation.operationId, status: 'succeeded' }, recordedAt: 1_020 }],
    });
    first.clear(); // 进程死亡：不再续租
    expect((await runs.get(runId))?.status).toBe('running');
  }

  /** 重启后：application run registry（ToolExecutor 读的那一个）认领回这条 run。 */
  async function recoverInSecondProcess(): Promise<RunRegistry> {
    await second.recoverDurable(2_010);
    expect(second.hasDurableOwner(runId)).toBe(true);
    expect(second.get(runId)).toBeUndefined();
    expect((await runs.get(runId))?.status).toBe('waiting');
    return second;
  }

  function seedParkedApprovalRow(tool: string, args: Record<string, unknown>, type = 'file_write'): void {
    messages = [
      { id: 'user-recovered-waiting', role: 'user', content: '把本周进展补一行', timestamp: 10 },
      {
        id: assistantMessageId, role: 'assistant', content: '', timestamp: 20,
        toolCalls: [{ id: toolCallId, name: tool, arguments: args }],
      },
    ] as Message[];
    approvals.insert({
      id: approvalId,
      kind: 'tool_approval',
      agentId: null,
      agentName: null,
      coordinatorId: sessionId,
      payload: {
        sessionId,
        toolCallId,
        tool,
        type,
        permissionLevel: type === 'command' ? 'execute' : 'write',
        requestedAt: 1_500,
        // 重启后一次性执行带着原 run 的 id 进 ToolExecutor → prepareNativeToolCheckpoint。
        nativeRunId: runId,
        argsRef: { sessionId, toolCallId },
        ...computeLedgerArgsSurvival(tool, args),
      },
      submittedAt: 1_500,
    });
  }

  /** 生产缺省端口的同形注入：真执行器 executeRecoveredLedgerTool，其余指向本例的真实仓储。 */
  function buildPorts(): ParkedApprovalResumePorts {
    return {
      repo: approvals,
      loadMessages: () => messages,
      resolveWorkingDirectory: () => workspace,
      executeTool: executeRecoveredLedgerTool,
      async persistToolMessage(_sessionId: string, message: Message) {
        persisted.push(message);
        messages = [...messages, message];
      },
      now: () => 5_000,
      durableRunRepository: runs,
    };
  }

  const resume = async (response: PermissionResponse, ports = buildPorts()) =>
    resumeSurvivingParkedApproval({ requestId: approvalId, response, now: 5_000, ports });

  it('does not send an inquiry from a recovered approval without the original live turn', async () => {
    await seedRunningApprovalRun();
    seedParkedApprovalRow('mail_send', {
      to: ['venue@example.com'], subject: 'Workshop', body: 'Which dates?', waitForReply: true,
    });
    await recoverInSecondProcess();
    expect(await resume('allow')).toMatchObject({ status: 'not_executed' });
    expect(persisted[0].toolResults?.[0]).toMatchObject({
      toolCallId, success: false, userMessage: expect.any(String),
      metadata: { executionStarted: false, code: 'ORIGINAL_TASK_REQUIRED' },
    });
    expect(await resume('allow')).toEqual({ handled: false });
    expect(persisted).toHaveLength(1);
  });

  describe('partial parallel approval recovery', () => {
    it('rejects swapped call references without closing the other call', async () => {
      const a = { file_path: path.join(workspace, 'a.txt'), content: 'A\n' };
      const b = { file_path: path.join(workspace, 'b.txt'), content: 'B\n' };
      seedParkedApprovalRow('Write', a);
      const original = approvals.getById(approvalId)!;
      const payload = JSON.parse(original.payloadJson);
      const otherCall = 'call-b';
      messages[1].toolCalls!.push({ id: otherCall, name: 'Write', arguments: b });
      approvals.insert({
        id: 'request-b', kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: sessionId,
        submittedAt: original.submittedAt,
        payload: { ...payload, toolCallId: otherCall, ...computeLedgerArgsSurvival('Write', b) },
      });
      approvals.updatePayloadJson(approvalId, JSON.stringify({
        ...payload, argsRef: { sessionId, toolCallId: otherCall },
      }));
      const ports = buildPorts();
      expect(hydrateApprovalGatesAtBoot(approvals, 3_000, {
        loadSessionMessages: ports.loadMessages, resolveWorkingDirectory: () => workspace,
        resolveSessionOriginKind: () => 'local', durableRunRepository: runs,
        persistToolMessage: ports.persistToolMessage,
      })).toMatchObject({ parked: 2, survived: 0 });
      await new Promise(resolve => setImmediate(resolve));
      expect(approvals.getById(approvalId)?.status).toBe('rejected');
      expect(approvals.getById('request-b')?.status).toBe('rejected');
      expect(persisted).toEqual([]);
      expect(await resume('allow')).toEqual({ handled: false });
      expect(existsSync(a.file_path)).toBe(false);
      expect(existsSync(b.file_path)).toBe(false);
    });

    it('does not restore a pending row from a stale boot snapshot', async () => {
      seedParkedApprovalRow('Write', { file_path: path.join(workspace, 'a.txt'), content: 'A\n' });
      const other = new Database(path.join(dir, 'test.db'));
      try {
        const concurrentApprovals = new PendingApprovalRepository(other);
        hydrateApprovalGatesAtBoot(approvals, 3_000, {
          loadSessionMessages: () => messages,
          resolveWorkingDirectory: () => {
            expect(concurrentApprovals.resolve({
              id: approvalId, status: 'approved', feedback: 'claimed by another host', resolvedAt: 2_999,
            })).toBe(1);
            return workspace;
          },
          resolveSessionOriginKind: () => 'local', durableRunRepository: runs,
        });
        expect(concurrentApprovals.getById(approvalId)).toMatchObject({
          status: 'approved', feedback: 'claimed by another host', resolvedAt: 2_999,
        });
        const executeTool = vi.fn();
        expect(await resume('allow', { ...buildPorts(), executeTool })).toEqual({ handled: false });
        expect(executeTool).not.toHaveBeenCalled();
      } finally {
        other.close();
      }
    });

    async function parallelApprovals() {
      db.exec('CREATE TABLE test_ledger (session_id TEXT, id TEXT PRIMARY KEY, message TEXT)');
      const append = (message: Message) => {
        db.prepare('INSERT INTO test_ledger VALUES (?, ?, ?)').run(sessionId, message.id, JSON.stringify(message));
      };
      const load = (id: string): Message[] => (db.prepare(
        'SELECT message FROM test_ledger WHERE session_id = ? ORDER BY rowid',
      ).all(id) as { message: string }[]).map(row => JSON.parse(row.message));
      const a = { file_path: path.join(workspace, 'a.txt'), content: 'A\n' };
      const oldB = { file_path: path.join(workspace, 'b.txt'), content: 'old B\n' };
      const newB = { ...oldB, content: 'new B\n' };
      const seed = (id: string, call: string, approved: typeof a, ledger = approved) => {
        append({
          id: `assistant-${call}`, role: 'assistant', content: '', timestamp: 1_500,
          toolCalls: [{ id: call, name: 'Write', arguments: ledger }],
        });
        approvals.insert({
          id, kind: 'tool_approval', agentId: null, agentName: null, coordinatorId: sessionId,
          submittedAt: 1_500,
          payload: {
            sessionId, nativeRunId: runId, toolCallId: call, tool: 'Write', requestedAt: 1_500,
            argsRef: { sessionId, toolCallId: call }, ...computeLedgerArgsSurvival('Write', approved),
          },
        });
      };
      const executeTool = vi.fn<ParkedApprovalResumePorts['executeTool']>(async ({ arguments: args }) => {
        writeFileSync(String(args.file_path), String(args.content), { flag: 'a' });
        return { success: true, output: 'written' };
      });
      const persistToolMessage: ParkedApprovalResumePorts['persistToolMessage'] = async (id, message) => {
        expect(id).toBe(sessionId);
        append(message);
      };
      let clock = 5_000;
      const decide = (requestId: string, response: PermissionResponse = 'allow') => resumeSurvivingParkedApproval({
        requestId, response, now: ++clock,
        ports: { ...buildPorts(), loadMessages: load, executeTool, persistToolMessage },
      });
      const boot = async (now: number) => {
        clock = now;
        resetApplicationRunRegistryForTests();
        second = getApplicationRunRegistry();
        db.close();
        db = new Database(path.join(dir, 'test.db'));
        db.pragma('foreign_keys = ON');
        approvals = new PendingApprovalRepository(db);
        runs = new DurableRunRepository(db);
        second.configureDurableKernel(kernelFor(`host-${now}`));
        const outcome = hydrateApprovalGatesAtBoot(approvals, now, {
          loadSessionMessages: load, resolveWorkingDirectory: () => workspace,
          resolveSessionOriginKind: () => 'local', durableRunRepository: runs, persistToolMessage,
        });
        await new Promise(resolve => setImmediate(resolve));
        await second.recoverDurable(now);
        return outcome;
      };

      await seedProductionNativeRun();
      seed('request-a', 'call-a', a);
      seed('request-b', 'call-b', oldB, newB);
      return { a, oldB, newB, decide, boot, load, append, executeTool };
    }

    it.each([true, false])('rejects exchanged request IDs (A executes first=%s)', async (aFirst) => {
      const { a, oldB, decide, boot, load, executeTool } = await parallelApprovals();
      const forA = { requestId: 'request-a', response: 'allow' } as const;
      const forB = { requestId: 'request-b', response: 'deny' } as const;
      const readState = () => ({
        rows: [approvals.getById(forA.requestId), approvals.getById(forB.requestId)],
        results: load(sessionId).flatMap(message => message.toolResults ?? []),
        files: [a, oldB].map(args => existsSync(args.file_path) ? readFileSync(args.file_path, 'utf8') : null),
      });
      // The wire carries only the addressed ID and decision. Target the terminal
      // sibling while the intended request is pending, then repeat after both close.
      const misdeliver = async (target: typeof forA | typeof forB, intended: typeof forA | typeof forB) => {
        const before = readState();
        const outcome = await decide(target.requestId, intended.response);
        expect(readState()).toEqual(before);
        expect(executeTool.mock.calls.map(([input]) => input.arguments)).toEqual(
          before.rows[0]?.status === 'approved' ? [a] : [],
        );
        expect(outcome).toEqual({ handled: false });
      };

      if (aFirst) {
        expect(await decide(forA.requestId)).toMatchObject({ status: 'executed' });
        expect(approvals.getById(forB.requestId)?.status).toBe('pending');
        await misdeliver(forA, forB);
      }
      await boot(6_000);
      expect(approvals.getById(forB.requestId)).toMatchObject({
        status: 'rejected', feedback: 'Auto-rejected after restart: args_unavailable',
      });
      if (!aFirst) {
        expect(approvals.getById(forA.requestId)?.status).toBe('pending');
        await misdeliver(forB, forA);
        expect(await decide(forA.requestId)).toMatchObject({ status: 'executed' });
      }
      expect(readState()).toMatchObject({
        rows: [{ status: 'approved' }, { status: 'rejected' }],
        files: [a.content, null],
      });
      expect(readState().results.map(r => [r.toolCallId, r.success]).sort()).toEqual([
        ['call-a', true], ['call-b', false],
      ]);
      await misdeliver(forB, forA);
      await misdeliver(forA, forB);
    });

    it.each([true, false])('keeps each decision bound to its request through requestPermission (A executes before boot=%s)', async (aFirst) => {
      const { a, oldB, newB, decide, boot, load, append, executeTool } = await parallelApprovals();
      if (aFirst) expect(await decide('request-a')).toMatchObject({ status: 'executed' });

      expect(await boot(6_000)).toMatchObject({ parked: 1, survived: aFirst ? 0 : 1 });
      expect(approvals.getById('request-b')).toMatchObject({
        status: 'rejected', feedback: 'Auto-rejected after restart: args_unavailable',
      });
      expect(await decide('request-b')).toEqual({ handled: false });
      if (aFirst) expect(await decide('request-a')).toEqual({ handled: false });
      else expect(await decide('request-a')).toMatchObject({ status: 'executed' });

      const closedB = approvals.getById('request-b');
      append({
        id: 'assistant-call-b-new', role: 'assistant', content: '', timestamp: 6_100,
        toolCalls: [{ id: 'call-b-new', name: 'Write', arguments: newB }],
      });
      const notify = vi.spyOn(notificationService, 'notifyNeedsInput').mockImplementation(() => {});
      const emitted: string[] = [];
      // Discard the detached host's timeout on crash. A graceful drain would reject the row.
      vi.useFakeTimers({ now: 6_200, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      try {
        const island = new OrchestratorPermissionIsland({
          getSettings: () => DEFAULT_SETTINGS,
          isDevModeAutoApproveEnabled: () => false,
          getExecutionTopology: () => 'async_agent',
          hasApprovalUi: () => false,
          isDetachedRun: () => true,
          injectedPendingApprovalRepo: approvals,
          onEvent: event => {
            if (event.type === 'permission_request') emitted.push(event.data.id);
          },
        });
        void island.requestPermission({
          sessionId, runId, parentToolUseId: 'call-b-new', type: 'file_write', tool: 'Write',
          reason: 'retry changed write', details: { filePath: newB.file_path },
          ...computeLedgerArgsSurvival('Write', newB),
        });
        expect(emitted).toHaveLength(1);
      } finally {
        vi.useRealTimers();
        notify.mockRestore();
      }
      const [retryId] = emitted;
      expect(retryId).toBeTruthy();
      expect(['request-a', 'request-b']).not.toContain(retryId);
      const pending = approvals.listByKindAndStatus('tool_approval', 'pending');
      expect(pending).toMatchObject([{ id: retryId, coordinatorId: sessionId, status: 'pending' }]);
      expect(JSON.parse(pending[0].payloadJson)).toMatchObject({
        sessionId, nativeRunId: runId, toolCallId: 'call-b-new', tool: 'Write',
        argsRef: { sessionId, toolCallId: 'call-b-new' }, ...computeLedgerArgsSurvival('Write', newB),
      });
      expect(await boot(7_000)).toMatchObject({ parked: 0, survived: 1 });
      expect(await decide('request-b')).toEqual({ handled: false });
      expect(await decide('request-a')).toEqual({ handled: false });
      expect(approvals.getById(retryId)?.status).toBe('pending');
      expect(await decide(retryId)).toMatchObject({ status: 'executed' });
      expect(await decide(retryId)).toEqual({ handled: false });

      expect(approvals.getById('request-b')).toEqual(closedB);
      for (const [id, call, args, status] of [
        ['request-a', 'call-a', a, 'approved'],
        ['request-b', 'call-b', oldB, 'rejected'],
        [retryId, 'call-b-new', newB, 'approved'],
      ] as const) {
        const row = approvals.getById(id);
        expect(row).toMatchObject({ id, coordinatorId: sessionId, status });
        expect(JSON.parse(row!.payloadJson)).toMatchObject({
          sessionId, nativeRunId: runId, toolCallId: call,
          argsRef: { sessionId, toolCallId: call }, ...computeLedgerArgsSurvival('Write', args),
        });
      }
      expect(executeTool.mock.calls.map(([input]) => ({
        toolCallId: input.toolCallId, sessionId: input.sessionId, runId: input.runId, args: input.arguments,
      }))).toEqual([
        { toolCallId: 'call-a', sessionId, runId, args: a },
        { toolCallId: 'call-b-new', sessionId, runId, args: newB },
      ]);
      expect(load(sessionId).flatMap(message => message.toolResults ?? []).map(
        ({ toolCallId: call, success }) => [call, success],
      ).sort()).toEqual([['call-a', true], ['call-b', false], ['call-b-new', true]]);
      expect(readFileSync(a.file_path, 'utf8')).toBe(a.content);
      expect(readFileSync(newB.file_path, 'utf8')).toBe(newB.content);
    });
  });

  const summary = '# 云桥项目周报摘要（2026-12-07 至 2026-12-11）\n导入测试 24 条已通过 18 条、新手指南初稿完成；剩余 6 条补测与回退指引复核是灰度前置条件，灰度暂定 12 月 17 日。\n';

  async function parkFileChange(tool: 'Edit' | 'Write', scenario = 'unchanged') {
    const file = path.join(workspace, reportRelativePath);
    writeFileSync(file, 'pending\n');
    const args = tool === 'Write'
      ? { file_path: file, ...(scenario === 'derived' ? { content: summary, content_length: '162' } : { content: 'done\n' }) }
      : { file_path: file, edits: [{ old_text: 'pending', new_text: 'done' }] };
    seedParkedApprovalRow(tool, args, tool === 'Edit' ? 'file_edit' : 'file_write');
    const parked = messages.find(m => m.id === assistantMessageId)!;
    parked.toolCalls = sanitizeToolCallsForHistory(parked.toolCalls);
    if (scenario !== 'missing') {
      const readArgs = { file_path: reportRelativePath };
      const result = await executeRecoveredLedgerTool({
        name: 'Read', arguments: readArgs, sessionId, workingDirectory: workspace,
        toolCallId: 'read', sourceMessageId: 'read-request',
      });
      expect(result.success).toBe(true);
      expect(fileReadTracker.getReadRecord(file, `${sessionId}:primary`)).toBeDefined();
      const history: Message[] = [
        { id: 'read-request', role: 'assistant', content: '', timestamp: 11,
          toolCalls: [{ id: 'read', name: 'Read', arguments: readArgs }] },
        { id: 'read-result', role: 'tool', content: '', timestamp: 12,
          toolResults: [{ toolCallId: 'read', success: scenario !== 'failed', duration: 0,
            output: scenario === 'invalid' ? `body\n${result.output}` : result.output }] },
      ];
      if (scenario === 'late') messages.push(...history);
      else messages.splice(1, 0, ...history);
    }
    await seedRunningApprovalRun();
    fileReadTracker.clear();
    await recoverInSecondProcess();
    return file;
  }

  it.each([false, true])('derived Write length at restart (changed content=%s)', async (tampered) => {
    const file = await parkFileChange('Write', 'derived');
    const assistant = messages.find(m => m.id === assistantMessageId)!;
    const args = assistant.toolCalls![0].arguments;
    expect(args.content_length).toBe(102);
    expect(hydrateApprovalGatesAtBoot(approvals, 3_000, {
      loadSessionMessages: () => messages, resolveWorkingDirectory: () => workspace,
      resolveSessionOriginKind: () => 'local', durableRunRepository: runs,
      persistToolMessage: buildPorts().persistToolMessage,
    }).survived).toBe(1);
    expect(approvals.getById(approvalId)?.status).toBe('pending');
    if (tampered) args.content = summary.replace('18', '19');
    const outcome = await resume('allow');
    expect(outcome).toMatchObject(tampered ? { status: 'closed', reason: 'args_unavailable' } : { status: 'executed' });
    const duplicate = await resume('allow');
    expect(duplicate).toEqual({ handled: false });
    expect(persisted).toHaveLength(1);
    expect(persisted[0].toolResults?.[0]).toMatchObject({ toolCallId, success: !tampered });
    expect(readFileSync(file, 'utf8')).toBe(tampered ? 'pending\n' : summary);
  });

  it.each(['Edit', 'Write'] as const)('%s unchanged after restart executes once', async (tool) => {
    const file = await parkFileChange(tool);
    expect(await resume('allow')).toMatchObject({ status: 'executed' });
    expect(readFileSync(file, 'utf8')).toBe('done\n');
    expect(persisted[0].toolResults?.[0]).toMatchObject({
      toolCallId, success: true, metadata: { executionStarted: true },
    });
    writeFileSync(file, 'manual note\n');
    expect(await resume('allow')).toEqual({ handled: false });
    expect(readFileSync(file, 'utf8')).toBe('manual note\n');
    expect(persisted).toHaveLength(1);
  });

  it.each([
    ['Edit', 'changed', 'STALE_FILE'],
    ['Write', 'changed', 'STALE_FILE'],
    ['Edit', 'missing', 'NOT_READ'],
    ['Write', 'missing', 'NOT_READ'],
    ['Edit', 'deleted', 'NOT_READ'],
    ['Write', 'deleted', 'NOT_READ'],
    ['Edit', 'invalid', 'NOT_READ'],
    ['Edit', 'failed', 'NOT_READ'],
    ['Edit', 'late', 'NOT_READ'],
  ] as const)('%s %s file or Read after restart closes without dispatch', async (tool, scenario, code) => {
    const file = await parkFileChange(tool, scenario);
    if (scenario === 'changed') writeFileSync(file, 'outside\n');
    if (scenario === 'deleted') rmSync(file);
    expect(await resume('allow')).toMatchObject({ status: 'not_executed' });
    expect(persisted[0].toolResults?.[0]).toMatchObject({
      toolCallId, success: false, metadata: { code, executionStarted: false },
    });
    expect(await resume('allow')).toEqual({ handled: false });
    expect(persisted).toHaveLength(1);
    if (scenario === 'deleted') expect(existsSync(file)).toBe(false);
    else expect(readFileSync(file, 'utf8')).toBe(scenario === 'changed' ? 'outside\n' : 'pending\n');
  });

  it('批准：工具真执行一次（文件落盘），结果消息 success:true + executionStarted:true，回报 executed', async () => {
    await seedRunningApprovalRun();
    await recoverInSecondProcess();
    const reportPath = path.join(workspace, reportRelativePath);
    const args = { file_path: reportPath, content: '本周进展：重启后批准的停车审批已验证\n' };
    seedParkedApprovalRow('Write', args);

    const outcome = await resume('allow');

    // 先钉台账里落的结果（修复前这里落的是「Native Durable Run … is not active」失败结果），再比回报状态。
    expect(persisted).toHaveLength(1);
    expect(persisted[0]).toMatchObject({
      id: `${assistantMessageId}:approved-tool-result:${toolCallId}`,
      role: 'tool',
    });
    expect(persisted[0].toolResults?.[0]).toMatchObject({
      toolCallId,
      success: true,
      metadata: { executionStarted: true },
    });
    expect(JSON.stringify(persisted[0])).not.toContain('is not active');
    expect(outcome).toEqual({
      handled: true,
      status: 'executed',
      resultRef: `message-ledger:${assistantMessageId}:approved-tool-result:${toolCallId}`,
    });
    // 判据锚真实副作用：批准的那次写入落在了盘上。
    expect(existsSync(reportPath)).toBe(true);
    expect(readFileSync(reportPath, 'utf8')).toBe(args.content);
    expect(approvals.getById(approvalId)).toMatchObject({ status: 'approved', resolvedAt: 5_000 });

    // 再点一次：行已非 pending，不接手、不第二次执行（at-most-once 不变）。
    expect(await resume('allow')).toEqual({ handled: false });
    expect(persisted).toHaveLength(1);
  });

  it('工具重启后已不存在（真 ToolExecutor 未派发即失败）→ 台账落失败结果，如实回报 not_executed', async () => {
    await seedRunningApprovalRun();
    await recoverInSecondProcess();
    const reportPath = path.join(workspace, 'must-not-exist.txt');
    const args = { file_path: reportPath, content: 'never written' };
    seedParkedApprovalRow('ToolRemovedByRestart', args);

    const outcome = await resume('allow');

    expect(outcome).toEqual({
      handled: true,
      status: 'not_executed',
      resultRef: `message-ledger:${assistantMessageId}:approved-tool-result:${toolCallId}`,
    });
    expect(existsSync(reportPath)).toBe(false);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].toolResults?.[0]).toMatchObject({
      toolCallId,
      success: false,
      error: 'Unknown tool: ToolRemovedByRestart',
      metadata: { executionStarted: false },
    });
    expect(approvals.getById(approvalId)).toMatchObject({ status: 'approved', resolvedAt: 5_000 });
  });

  it('守卫：run 有活 handle 时 durable 工具检查点照记（dispatched → succeeded），一次性执行不绕过记账', async () => {
    await seedRunningApprovalRun();
    const registry = await recoverInSecondProcess();
    // 恢复宿主领养了这条 run：活 handle 回到 registry（与 agentOrchestrator / TaskManager 同口径）。
    registry.adoptRecoveredRun({ runId, sessionId, workspace, cwd: workspace });
    expect(registry.get(runId)).toBeDefined();
    const reportPath = path.join(workspace, 'adopted.txt');
    seedParkedApprovalRow('Write', { file_path: reportPath, content: 'adopted\n' });

    const outcome = await resume('allow');

    expect(outcome).toMatchObject({ handled: true, status: 'executed' });
    expect(readFileSync(reportPath, 'utf8')).toBe('adopted\n');
    expect(persisted[0].toolResults?.[0]).toMatchObject({ success: true, metadata: { executionStarted: true } });
    const operations = (await runs.get(runId))?.pendingOperations ?? [];
    expect(operations.find((operation) => operation.operationId === `tool:${toolCallId}`)).toMatchObject({
      status: 'succeeded',
      resultRef: expect.stringMatching(/^tool-ledger:/),
    });
  });

  /**
   * 崩溃窗口的 at-most-once（PR #4579 审查 I1）。认领只挡得住点击路径的重复派发；恢复宿主
   * NativeRecoveryHost.recover 看到「审批已 approved、approval 操作仍 waiting、台账无结果」
   * 会经 approval.dispatchPrepared 再执行一次。两次启动都走生产恢复运行时
   * （createDurableRecoveryRuntime：清扫器同一条路 recoverDurable → dispatcher →
   * NativeRecoveryHost + 生产端口），批准走生产入口 + 真执行器 + 真 Bash 追加写。
   */
  describe('崩溃窗口的 at-most-once：副作用已落盘、结果消息未写入时进程被杀', () => {
    let executions: number;
    /** 工具开始执行的那一刻，这条审批在 durable run 上的 approval 操作是什么状态。 */
    let approvalOperationAtDispatch: PendingOperation['status'] | null;

    beforeEach(() => {
      executions = 0;
      approvalOperationAtDispatch = null;
      coreDatabase.current = { getPendingApprovalRepo: () => approvals };
    });

    afterEach(() => {
      coreDatabase.current = null;
    });

    /**
     * 一次启动：hydrate（生产启动序里先于清扫器）→ 生产恢复运行时 recoverAndDispatch。
     * 给了 owner 就是新进程：旧进程先死（停心跳、丢内存里的 owner / envelope）。
     * 端口里的 executeTool 是生产注入缝（createApplicationNativeRecoveryPorts 的 overrides），
     * 只多计一次数，执行的仍是真执行器。
     */
    async function boot(input: { now: number; owner?: string; hydrate?: boolean }): Promise<DurableRecoveryDispatchResult[]> {
      if (input.owner) {
        second.clear();
        resetApplicationRunRegistryForTests();
        second = getApplicationRunRegistry();
        second.configureDurableKernel(kernelFor(input.owner));
      }
      if (input.hydrate) {
        hydrateApprovalGatesAtBoot(approvals, input.now, {
          loadSessionMessages: () => messages,
          resolveWorkingDirectory: () => workspace,
          durableRunRepository: runs,
          persistToolMessage: async () => undefined,
        });
        await new Promise((resolve) => setImmediate(resolve));
      }
      const runtime = createDurableRecoveryRuntime({
        registry: second,
        kernel: kernelFor(`${input.owner ?? 'second-host'}-runtime`),
        dataDir: dir,
        nativeRecoveryPorts: createApplicationNativeRecoveryPorts(second, {
          sessions: { getMessages: async () => [...messages], updateMessage: async () => undefined },
          tasks: { resumeExistingDurableRun: async () => undefined },
          executeTool: async (toolInput) => {
            executions += 1;
            return executeRecoveredLedgerTool(toolInput);
          },
          persistToolMessage: async (_sessionId, message) => {
            persisted.push(message);
            messages = [...messages, message];
          },
          now: () => input.now,
        }),
      });
      try {
        return await runtime.recoverAndDispatch(input.now);
      } finally {
        await runtime.shutdown();
      }
    }

    const engineResult = (results: DurableRecoveryDispatchResult[]) => results.find((result) => (
      result.runId === runId && result.phase === 'engine'
    ));

    class SimulatedProcessKill extends Error {
      constructor() {
        super('simulated kill -9');
        this.name = 'SimulatedProcessKill';
      }
    }
    const killed = async (): Promise<never> => { throw new SimulatedProcessKill(); };

    /**
     * 进程在副作用落盘后、结果消息写入前被杀：批准的那次调用真跑完，之后这个进程的落盘
     * （结果消息、run 收口）都不再发生。审批行的认领在工具执行之前就已经落库。
     */
    function killedAfterSideEffectPorts(): ParkedApprovalResumePorts {
      return {
        ...buildPorts(),
        executeTool: async (toolInput: Parameters<LedgerToolExecutionPorts['executeTool']>[0]) => {
          executions += 1;
          approvalOperationAtDispatch = (await runs.get(runId))?.pendingOperations
            ?.find((operation) => operation.operationId === `approval:${approvalId}`)?.status ?? null;
          await executeRecoveredLedgerTool(toolInput);
          return killed();
        },
        persistToolMessage: killed,
        durableRunRepository: { closeParkedWaitingRunForSession: killed } as unknown as DurableRunRepository,
      };
    }

    /** 周报起始内容 + 批准的那条追加命令（与真跑同一个形状：echo … >> 文件）。 */
    function seedWeeklyReport(): { reportPath: string; appendedReport: string } {
      const reportPath = path.join(workspace, reportRelativePath);
      writeFileSync(reportPath, '# 周报\n');
      const line = '本周进展：重启后批准的停车审批已能真正执行';
      seedParkedApprovalRow('Bash', { command: `echo "${line}" >> "${reportPath}"` }, 'command');
      return { reportPath, appendedReport: `# 周报\n${line}\n` };
    }

    it('run 上有 waiting 的 approval 操作：批准后进程被杀，下次启动恢复宿主不再执行第二次，停下等人工确认', async () => {
      await seedRunningApprovalRun(true);
      const { reportPath, appendedReport } = seedWeeklyReport();
      // 重启 #1：审批仍 pending → 恢复同一张审批卡，run 停在 waiting，不续跑。
      expect(engineResult(await boot({ now: 2_010 }))).toMatchObject({
        handler: 'native_production',
        status: 'observing',
        reason: 'restore_same_approval',
      });
      expect(approvals.getById(approvalId)?.status).toBe('pending');

      await resume('allow', killedAfterSideEffectPorts());
      // 批准的那次调用真跑完，进程随即被杀：副作用在盘上，行已认领，台账里没有结果消息。
      expect(approvals.getById(approvalId)).toMatchObject({ status: 'approved' });
      expect(messages.filter((message) => message.role === 'tool')).toHaveLength(0);

      // 重启 #2：新进程、同一份库，恢复宿主接手这条 run。
      const secondBoot = await boot({ now: Date.now() + 1_000, owner: 'third-host' });

      expect({
        approvalOperationAtDispatch,
        executions,
        report: readFileSync(reportPath, 'utf8'),
      }).toEqual({
        // 栅栏先于副作用：派发时这条审批的操作已经不在 waiting
        approvalOperationAtDispatch: 'unknown',
        // 两次启动加起来，批准的那次调用只执行了一遍
        executions: 1,
        report: appendedReport,
      });
      expect(engineResult(secondBoot)).toMatchObject({
        handler: 'native_production',
        status: 'requires_review',
        reason: 'approval_dispatch_outcome_unknown',
      });
      expect((await runs.get(runId))?.pendingOperations?.[0]).toMatchObject({
        operationId: `approval:${approvalId}`,
        status: 'unknown',
        requiresHumanConfirmation: true,
      });
      expect(persisted).toHaveLength(0);
    });

    it('栅栏写不进去就不执行：工具一次都没跑，台账落失败结果', async () => {
      await seedRunningApprovalRun(true);
      const { reportPath } = seedWeeklyReport();
      await boot({ now: 2_010 });
      const kernel = kernelFor('second-host');
      vi.spyOn(kernel, 'checkpoint').mockRejectedValue(new Error('disk full'));
      second.configureDurableKernel(kernel);
      const executeTool = vi.fn(executeRecoveredLedgerTool);

      const outcome = await resume('allow', { ...buildPorts(), executeTool });

      expect(executeTool).not.toHaveBeenCalled();
      expect(readFileSync(reportPath, 'utf8')).toBe('# 周报\n');
      expect(outcome).toEqual({ handled: true, status: 'denied', resultRef: null });
      expect(persisted).toHaveLength(1);
      expect(persisted[0].toolResults?.[0]).toMatchObject({
        toolCallId,
        success: false,
        error: 'approval execution failed after restart: disk full',
      });
    });

    it('现网原生形状（run 上没有 approval 操作、被启动收口停成 waiting + guard_halt）：同一崩溃窗口后重启，恢复派发器不进任何引擎处理器', async () => {
      await seedProductionNativeRun();
      const { reportPath, appendedReport } = seedWeeklyReport();

      // 重启 #1：生产启动序 = hydrate（幸存行保持 pending，会话的 run 停靠 guard_halt）→ 清扫器。
      const firstBoot = await boot({ now: 2_010, hydrate: true });
      expect(approvals.getById(approvalId)?.status).toBe('pending');
      expect(await runs.get(runId)).toMatchObject({ status: 'waiting', interruptCause: 'guard_halt' });
      expect(engineResult(firstBoot)).toMatchObject({ handler: 'dispatcher', status: 'observing' });

      await resume('allow', killedAfterSideEffectPorts());
      expect(executions).toBe(1);
      expect(readFileSync(reportPath, 'utf8')).toBe(appendedReport);

      // 重启 #2：停靠的 run 被原样认领（不自动续跑），没有任何处理器碰它。
      const secondBoot = await boot({ now: Date.now() + 1_000, owner: 'third-host', hydrate: true });

      expect(executions).toBe(1);
      expect(readFileSync(reportPath, 'utf8')).toBe(appendedReport);
      expect(engineResult(secondBoot)).toMatchObject({ handler: 'dispatcher', status: 'observing' });
      expect(await runs.get(runId)).toMatchObject({ status: 'waiting', interruptCause: 'guard_halt' });
    });

    it('run 还没被这个进程认领（旧租约未过期）：写不了栅栏，批准照常执行一次，并留痕说明这一笔没有栅栏', async () => {
      await seedRunningApprovalRun(true);
      const { reportPath, appendedReport } = seedWeeklyReport();
      await boot({ now: 2_010 });

      // 新进程已起、清扫器还没认领这条 run（旧租约未过期）的时候，用户点了批准。
      second.clear();
      resetApplicationRunRegistryForTests();
      second = getApplicationRunRegistry();
      second.configureDurableKernel(kernelFor('third-host'));
      expect(second.hasDurableOwner(runId)).toBe(false);
      const stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      try {
        const outcome = await resume('allow');

        expect(readFileSync(reportPath, 'utf8')).toBe(appendedReport);
        expect(outcome).toMatchObject({ handled: true, status: 'executed' });
        // 这一笔没有栅栏：approval 操作仍是 waiting（已知窗口，靠日志留痕）。
        expect((await runs.get(runId))?.pendingOperations?.[0]).toMatchObject({
          operationId: `approval:${approvalId}`,
          status: 'waiting',
        });
        expect(stderr.mock.calls.some(([line]) => (
          String(line).includes('Parked approval dispatch fence skipped: run not owned by this process')
        ))).toBe(true);
      } finally {
        stderr.mockRestore();
      }
    });
  });
});
