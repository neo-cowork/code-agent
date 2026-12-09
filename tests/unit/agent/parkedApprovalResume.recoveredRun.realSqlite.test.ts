// ============================================================================
// 重启后批准幸存停车审批：run 已被 recoverDurable 认领成 waiting、没有活 handle
// （N-FIX-PARKED-APPROVAL-RESUME-INACTIVE-RUN）
// ----------------------------------------------------------------------------
// 重启前的真实形状：root run 是 running（带 waiting 的 approval 操作，租约已过期 = 进程已死）。
// 重启后 recoverDurable 把它回收成 waiting——只登记 durable owner + envelope，不注册
// RunHandle。批准一路走生产入口：
//   resumeSurvivingParkedApproval → executeRecoveredLedgerTool → 真 ToolExecutor.execute
//   → prepareNativeToolCheckpoint（读 application run registry）→ 真 Write 工具落盘。
// 修复前：hasDurableOwner 为真 → checkpointNativeToolOperation 抛
// 「Native Durable Run … is not active」→ 工具根本没跑，却被报成 executed。
// 证据档位：hermetic-protocol（real file-backed SQLite + 真 kernel/registry + 真工具落盘）。
// ============================================================================

import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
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
import { executeRecoveredLedgerTool } from '../../../src/host/runtime/ledgerToolExecution';
import { DurableRunKernel } from '../../../src/host/runtime/durableRunKernel';
import { RunRegistry } from '../../../src/host/runtime/runRegistry';
import { DurableRunRepository } from '../../../src/host/services/core/repositories/DurableRunRepository';
import { PendingApprovalRepository } from '../../../src/host/services/core/repositories/PendingApprovalRepository';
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

  /** 重启前：run 是 running，带 waiting 的 approval 操作，租约 1_100 过期（进程已死）。 */
  async function seedRunningApprovalRun(): Promise<void> {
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
      state: first.getDurableCheckpointState(runId),
      engineCursor: first.getDurableEnvelope(runId)?.cursor.engineCursor,
      pendingOperations: [operation], childRuns: [],
      events: [{ type: 'run_checkpointed', payload: {}, recordedAt: 1_020 }],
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

  function seedParkedApprovalRow(tool: string, args: Record<string, unknown>): void {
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
        type: 'file_write',
        permissionLevel: 'write',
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
});
