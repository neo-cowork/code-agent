// ============================================================================
// ADR-093 验收 ②(a)-(g)：run 档工具授权按整句用户指令作用域流转
// 通过生产入口（recordHumanGrant / resolvePreAskGrant / SessionCommandCenter.spawn
// / RunFinalizer.finalizeRun）端到端闭环验证，无手工替身。
// ============================================================================

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, PermissionRequest } from '../../../src/shared/contract';
import type { TaskManager } from '../../../src/host/task/TaskManager';

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false }),
}));
vi.mock('../../../src/host/services/infra/logger', () => {
  const fake = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return { createLogger: () => fake, logger: fake, default: fake };
});
vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), browser: vi.fn() },
}));
vi.mock('../../../src/host/services', () => ({
  getLangfuseService: vi.fn(),
  getBudgetService: vi.fn(),
  BudgetAlertLevel: { None: 'none' },
}));
vi.mock('../../../src/host/lightMemory/sessionMetadata', () => ({
  recordSessionEnd: vi.fn(async () => undefined),
}));
vi.mock('../../../src/host/lightMemory/recentConversations', () => ({
  appendConversationSummary: vi.fn(),
  isLoopAutomationSummaryText: () => false,
}));
vi.mock('../../../src/host/lightMemory/conversationJudge', () => ({
  judgeConversation: vi.fn(async () => ({
    worth: false,
    isMeeting: false,
    title: '',
    worthKnowledge: [],
    durableFacts: [],
    source: 'heuristic',
  })),
}));
vi.mock('../../../src/host/lightMemory/durableFactWriter', () => ({ writeDurableFacts: vi.fn() }));
vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));
vi.mock('../../../src/host/session/completionSummaryService', () => ({
  buildCompletionSummaryRecord: vi.fn(async () => ({ id: 'summary-1', status: 'completed' })),
  persistCompletionSummaryRecord: vi.fn(),
}));
vi.mock('../../../src/host/agent/runtime/turnOutcomeStamp', () => ({
  recordTurnOutcomeStamp: vi.fn(),
}));
vi.mock('../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getConfiguredSurfaceExecutionRuntime: () => null,
}));
vi.mock('../../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));
vi.mock('../../../src/host/mcp/cuaSessionLock', () => ({ releaseCuaLock: vi.fn() }));
vi.mock('../../../src/host/mcp/cuaTrajectoryBudget', () => ({ resetCuaBudget: vi.fn() }));

import { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import { recordHumanGrant } from '../../../src/host/permissions/humanGrantPolicy';
import { registerRunGrantScopeForTurn } from '../../../src/host/permissions/runGrantScope';
import { resolvePreAskGrant } from '../../../src/host/permissions/preAskGrant';
import { bindToolGrantDatabase, listToolGrants } from '../../../src/host/permissions/toolGrantStore';
import { createWorkspaceScope } from '../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../src/host/task/backgroundTaskLedger';

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents = vi.fn(() => () => undefined);
  getSessionState = vi.fn(() => ({ status: 'idle' }));
  hasActivePrimaryRun = vi.fn(() => false);
}

function makeWorkspace(sessionId: string) {
  return createWorkspaceScope(sessionId, [{
    sourceId: `src-${sessionId}`,
    path: `/tmp/run-grant-scope-${sessionId}`,
    role: 'primary',
    access: 'read_write',
  }]);
}

function makeBashRequest(sessionId: string, runId: string, id = `req-${runId}`): PermissionRequest {
  return {
    id,
    sessionId,
    runId,
    turnOrigin: [{ senderKind: 'orchestrator', sessionId, runId }],
    tool: 'Bash',
    type: 'command',
    timestamp: Date.now(),
    details: { command: 'curl https://example.com' },
  };
}

function preAskBash(input: { sessionId: string; runId?: string; sourceMessageId?: string }) {
  return resolvePreAskGrant({
    toolName: 'Bash',
    command: 'curl https://example.org',
    sessionId: input.sessionId,
    runId: input.runId,
    sourceMessageId: input.sourceMessageId,
    turnOrigin: input.runId ? [{ runId: input.runId }] : undefined,
    standingGrantTarget: null,
    computerApp: null,
    blocked: false,
  });
}

async function finalizeRun(sessionId: string, runId: string): Promise<void> {
  const events: AgentEvent[] = [];
  const finalizer = new RunFinalizer({
    sessionId,
    runId,
    workingDirectory: process.cwd(),
    onEvent: (event: AgentEvent) => events.push(event),
    persistMessage: vi.fn(async () => undefined),
    modelConfig: { provider: 'test', model: 'test-model' },
    messages: [
      { id: 'u1', role: 'user', content: '执行任务', timestamp: 1 } as Message,
      { id: 'a1', role: 'assistant', content: '已完成', timestamp: 2 } as Message,
    ],
    maxIterations: 10,
    stats: {
      traceId: `trace-${runId}`,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      queueDiagnostic: vi.fn(),
    },
    control: { isCancelled: false, isInterrupted: false },
    circuitBreaker: { isTripped: () => false, reset: vi.fn() },
    nudgeManager: { getModifiedFiles: () => new Set() },
    turn: { currentTurnId: 'a1' },
  } as never);
  finalizer.setModules(
    { generateId: () => 'fallback', addAndPersistMessage: vi.fn() } as never,
    { runSessionEndLearning: vi.fn(async () => undefined) } as never,
  );
  await finalizer.finalizeRun(
    1,
    '执行任务',
    { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never,
    1,
    { status: 'completed' },
  );
}

describe('ADR-093 run 档工具授权指令作用域（验收 ②）', () => {
  let center: SessionCommandCenter;
  let manager: FakeTaskManager;

  beforeEach(() => {
    bindToolGrantDatabase(null, true);
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    manager = new FakeTaskManager();
    center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
  });

  afterEach(() => {
    center.dispose();
  });

  async function spawnBg(
    sessionId: string,
    laneKey: string,
    submissionKey: string,
    parentRunId: string,
    sourceMessageId?: string,
    queueWhenFull = false,
  ) {
    registerRunGrantScopeForTurn({ sessionId, runId: parentRunId, messages: sourceMessageId ? [{ id: sourceMessageId, role: 'user' }] : [] });
    const result = await center.spawn({
      sessionId,
      title: `后台任务 ${submissionKey}`,
      shortName: submissionKey,
      laneKey,
      submissionKey,
      prompt: `运行 ${submissionKey}`,
      workspaceScope: makeWorkspace(sessionId),
      parentRunId,
      queueWhenFull,
    });
    if (result.outcome === 'requires_choice') throw new Error(`unexpected requires_choice for ${submissionKey}`);
    return result;
  }

  it('②(a) 后台运行持有 allow_run，同句前台运行先收尾后后台下次同类调用仍命中 tool_grant:run', async () => {
    const bg = await spawnBg('sess-a', 'lane-1', 'sub-1', 'fg-run-a', 'user-msg-a');
    recordHumanGrant('allow_run', makeBashRequest('sess-a', bg.task.id));

    await finalizeRun('sess-a', 'fg-run-a');

    expect(preAskBash({
      sessionId: 'sess-a',
      runId: bg.task.id,
      sourceMessageId: 'bg-synthetic-delegation-msg',
    })?.ledgerReason).toBe('tool_grant:run');
  });

  it('②(b) 同句两个后台运行：run 1 铸权在 run 2 命中，且 run 1 收尾后 run 2 仍命中', async () => {
    const bg1 = await spawnBg('sess-b', 'lane-1', 'sub-1', 'fg-run-b', 'user-msg-b');
    const bg2 = await spawnBg('sess-b', 'lane-2', 'sub-2', 'fg-run-b', 'user-msg-b');

    recordHumanGrant('allow_run', makeBashRequest('sess-b', bg1.task.id));

    expect(preAskBash({
      sessionId: 'sess-b',
      runId: bg2.task.id,
      sourceMessageId: 'bg2-synthetic-msg',
    })?.ledgerReason).toBe('tool_grant:run');

    await finalizeRun('sess-b', bg1.task.id);
    await finalizeRun('sess-b', 'fg-run-b');

    expect(preAskBash({
      sessionId: 'sess-b',
      runId: bg2.task.id,
      sourceMessageId: 'bg2-synthetic-msg',
    })?.ledgerReason).toBe('tool_grant:run');
  });

  it('②(c) 同一句话全部运行都收尾后不再命中且 listToolGrants 无该行', async () => {
    const bg1 = await spawnBg('sess-c', 'lane-1', 'sub-1', 'fg-run-c', 'user-msg-c');
    const bg2 = await spawnBg('sess-c', 'lane-2', 'sub-2', 'fg-run-c', 'user-msg-c');
    recordHumanGrant('allow_run', makeBashRequest('sess-c', bg1.task.id));
    expect(listToolGrants()).toHaveLength(1);

    await finalizeRun('sess-c', 'fg-run-c');
    await finalizeRun('sess-c', bg1.task.id);
    await finalizeRun('sess-c', bg2.task.id);

    expect(preAskBash({ sessionId: 'sess-c', runId: bg2.task.id, sourceMessageId: 'user-msg-c' })).toBeNull();
    expect(listToolGrants()).toEqual([]);
  });

  it('②(d) 同会话下一条新用户消息在上一句后台运行仍存活时不命中授权', async () => {
    const bg = await spawnBg('sess-d', 'lane-1', 'sub-1', 'fg-run-d1', 'user-msg-d1');
    recordHumanGrant('allow_run', makeBashRequest('sess-d', bg.task.id));

    expect(preAskBash({
      sessionId: 'sess-d',
      runId: 'fg-run-d2',
      sourceMessageId: 'user-msg-d2',
    })).toBeNull();
    // 上一句后台运行本身仍命中
    expect(preAskBash({
      sessionId: 'sess-d',
      runId: bg.task.id,
      sourceMessageId: 'bg-synthetic-d1',
    })?.ledgerReason).toBe('tool_grant:run');
  });

  it('②(e) 其他会话永远不命中', async () => {
    const bg = await spawnBg('sess-e1', 'lane-1', 'sub-1', 'fg-run-e', 'user-msg-e');
    recordHumanGrant('allow_run', makeBashRequest('sess-e1', bg.task.id));

    expect(preAskBash({
      sessionId: 'sess-e2',
      runId: bg.task.id,
      sourceMessageId: 'user-msg-e',
    })).toBeNull();
  });

  it('②(f) 排队中的后台任务在结算前保活作用域，未启动就被取消后释放成员并清空授权', async () => {
    // 占满同一 lane 使第二条任务进入 queued 状态
    const blocker = await spawnBg('sess-f', 'shared-lane', 'sub-blocker', 'fg-other', 'user-msg-other');
    expect(blocker.outcome).toBe('started');

    const queued = await spawnBg('sess-f', 'shared-lane', 'sub-queued', 'fg-run-f', 'user-msg-f', true);
    expect(queued.outcome).toBe('queued');
    expect(queued.task.status).toBe('queued');

    recordHumanGrant('allow_run', makeBashRequest('sess-f', 'fg-run-f'));
    // 前台收尾，但 queued 任务还在队里 → 授权保留
    await finalizeRun('sess-f', 'fg-run-f');
    expect(preAskBash({
      sessionId: 'sess-f',
      runId: queued.task.id,
      sourceMessageId: 'queued-synthetic-msg',
    })?.ledgerReason).toBe('tool_grant:run');
    expect(listToolGrants()).toHaveLength(1);

    // 未启动即取消排队任务 → settle 释放成员 → 作用域归零清空授权
    const cancelled = await center.cancel('sess-f', queued.task.id);
    expect(cancelled.outcome).toBe('resolved');
    expect(preAskBash({
      sessionId: 'sess-f',
      runId: queued.task.id,
      sourceMessageId: 'user-msg-f',
    })).toBeNull();
    expect(listToolGrants()).toEqual([]);
  });

  it('②(g) 无用户消息起点的运行（cron/heartbeat/recovery）仅限定在自身 run 作用域', async () => {
    recordHumanGrant('allow_run', makeBashRequest('sess-g', 'cron-run-1'));

    expect(preAskBash({ sessionId: 'sess-g', runId: 'cron-run-1' })?.ledgerReason).toBe('tool_grant:run');
    expect(preAskBash({ sessionId: 'sess-g', runId: 'cron-run-2' })).toBeNull();

    await finalizeRun('sess-g', 'cron-run-1');
    expect(preAskBash({ sessionId: 'sess-g', runId: 'cron-run-1' })).toBeNull();
    expect(listToolGrants()).toEqual([]);
  });
});
