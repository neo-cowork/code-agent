// ============================================================================
// 「本次任务内允许」run 档按用户指令作用域释放（ADR-093）
// ============================================================================
// finalizeRun 仅摘除本 run；同一句话派出的其他运行仍在时授权保留，
// 全部成员结束后清空该作用域。缺失 runId 时 fail-closed 退回整会话清空并留 warn。
// ============================================================================

import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../../src/shared/contract';
import type { TaskManager } from '../../../../src/host/task/TaskManager';

const loggerWarn = vi.hoisted(() => vi.fn());

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => {
  const fake = { debug: vi.fn(), info: vi.fn(), warn: loggerWarn, error: vi.fn() };
  return { createLogger: () => fake, logger: fake, default: fake };
});
vi.mock('../../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), browser: vi.fn() },
}));
vi.mock('../../../../src/host/services', () => ({
  getLangfuseService: vi.fn(),
  getBudgetService: vi.fn(),
  BudgetAlertLevel: { None: 'none' },
}));
vi.mock('../../../../src/host/lightMemory/sessionMetadata', () => ({
  recordSessionEnd: vi.fn(async () => undefined),
}));
vi.mock('../../../../src/host/lightMemory/recentConversations', () => ({
  appendConversationSummary: vi.fn(),
  isLoopAutomationSummaryText: () => false,
}));
vi.mock('../../../../src/host/lightMemory/conversationJudge', () => ({
  judgeConversation: vi.fn(async () => ({
    worth: false,
    isMeeting: false,
    title: '',
    worthKnowledge: [],
    durableFacts: [],
    source: 'heuristic',
  })),
}));
vi.mock('../../../../src/host/lightMemory/durableFactWriter', () => ({ writeDurableFacts: vi.fn() }));
vi.mock('../../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));
vi.mock('../../../../src/host/session/completionSummaryService', () => ({
  buildCompletionSummaryRecord: vi.fn(async () => ({ id: 'summary-1', status: 'failed' })),
  persistCompletionSummaryRecord: vi.fn(),
}));
vi.mock('../../../../src/host/agent/runtime/turnOutcomeStamp', () => ({
  recordTurnOutcomeStamp: vi.fn(),
}));
vi.mock('../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getConfiguredSurfaceExecutionRuntime: () => null,
}));
vi.mock('../../../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));
vi.mock('../../../../src/host/mcp/cuaSessionLock', () => ({ releaseCuaLock: vi.fn(), CUA_READONLY_TOOLS: new Set() }));
vi.mock('../../../../src/host/mcp/cuaTrajectoryBudget', () => ({ resetCuaBudget: vi.fn() }));

import { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import { noteCuaTakeoverCall } from '../../../../src/host/mcp/cuaTakeoverWindow';
import { recordHumanGrant } from '../../../../src/host/permissions/humanGrantPolicy';
import { registerRunGrantScopeForTurn } from '../../../../src/host/permissions/runGrantScope';
import { resolvePreAskGrant } from '../../../../src/host/permissions/preAskGrant';
import {
  bindToolGrantDatabase,
  listToolGrants,
  matchToolGrant,
  mintToolRunGrant,
} from '../../../../src/host/permissions/toolGrantStore';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { SessionCommandCenter } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents = vi.fn(() => () => undefined);
  getSessionState = vi.fn(() => ({ status: 'idle' }));
  hasActivePrimaryRun = vi.fn(() => false);
}

function makeFinalizer(sessionId: string, runId?: string): RunFinalizer {
  const events: AgentEvent[] = [];
  const finalizer = new RunFinalizer({
    sessionId,
    ...(runId ? { runId } : {}),
    workingDirectory: process.cwd(),
    onEvent: (event: AgentEvent) => events.push(event),
    persistMessage: vi.fn(async () => undefined),
    modelConfig: { provider: 'test', model: 'test-model' },
    messages: [
      { id: 'user-1', role: 'user', content: '干活', timestamp: 1 } as Message,
      { id: 'assistant-1', role: 'assistant', content: '完成', timestamp: 2 } as Message,
    ],
    maxIterations: 10,
    stats: {
      traceId: `trace-${runId ?? 'none'}`,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      queueDiagnostic: vi.fn(),
    },
    control: { isCancelled: false, isInterrupted: false },
    circuitBreaker: { isTripped: () => false, reset: vi.fn() },
    nudgeManager: { getModifiedFiles: () => new Set() },
    turn: { currentTurnId: 'assistant-1' },
  } as never);
  finalizer.setModules(
    { generateId: () => 'fallback', addAndPersistMessage: vi.fn() } as never,
    { runSessionEndLearning: vi.fn(async () => undefined) } as never,
  );
  return finalizer;
}

type Terminal = NonNullable<Parameters<RunFinalizer['finalizeRun']>[4]>;

async function runFinalize(
  finalizer: RunFinalizer,
  terminal: Terminal = { status: 'failed', error: new Error('test terminal') },
): Promise<void> {
  await finalizer.finalizeRun(
    1,
    '干活',
    { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never,
    8,
    terminal,
  );
}

describe('RunFinalizer 按指令作用域释放 run 档工具授权（ADR-093）', () => {
  beforeEach(() => {
    loggerWarn.mockReset();
    bindToolGrantDatabase(null, true);
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it('ADR-093：前台 run 结束不清空同句仍在跑的后台 run 授权，最后一个成员结束后才清空', async () => {
    const manager = new FakeTaskManager();
    const center = new SessionCommandCenter(manager as unknown as TaskManager, {
      projectTerminalResult: vi.fn().mockResolvedValue(undefined),
      wakeForegroundBrain: vi.fn().mockResolvedValue(undefined),
    });
    const scope = createWorkspaceScope('session-run-end', [{
      sourceId: 'src-1', path: '/tmp/run-finalizer-scope', role: 'primary', access: 'read_write',
    }]);

    registerRunGrantScopeForTurn({ sessionId: 'session-run-end', runId: 'fg-run-1', messages: [{ id: 'user-msg-1', role: 'user' }] });
    const spawned = await center.spawn({
      sessionId: 'session-run-end',
      title: '后台下载',
      shortName: '下载',
      laneKey: 'curl-1',
      submissionKey: 'sub-1',
      prompt: '抓取页面',
      workspaceScope: scope,
      parentRunId: 'fg-run-1',
    });
    if (spawned.outcome === 'requires_choice') throw new Error('unexpected requires_choice');
    const bgRunId = spawned.task.id;

    recordHumanGrant('allow_run', {
      id: 'req-1',
      sessionId: 'session-run-end',
      runId: bgRunId,
      tool: 'Bash',
      type: 'command',
      timestamp: 1,
      details: { command: 'curl https://example.com' },
    });
    recordHumanGrant('allow_run', {
      id: 'req-other',
      sessionId: 'session-other',
      runId: 'other-run-1',
      tool: 'Bash',
      type: 'command',
      timestamp: 1,
      details: { command: 'curl https://example.com' },
    });

    // 前台 run 收尾：同句后台 run 仍在，授权保留
    await runFinalize(makeFinalizer('session-run-end', 'fg-run-1'));
    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.org',
      sessionId: 'session-run-end',
      runId: bgRunId,
      sourceMessageId: 'bg-synthetic-delegation-msg',
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })?.ledgerReason).toBe('tool_grant:run');

    // 最后一个后台 run 收尾：该作用域归零并清空，其他会话不受影响
    await runFinalize(makeFinalizer('session-run-end', bgRunId));
    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.org',
      sessionId: 'session-run-end',
      runId: bgRunId,
      sourceMessageId: 'user-msg-1',
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })).toBeNull();
    expect(listToolGrants().filter((g) => g.sessionId === 'session-run-end')).toEqual([]);
    expect(resolvePreAskGrant({
      toolName: 'Bash',
      command: 'curl https://example.com',
      sessionId: 'session-other',
      runId: 'other-run-1',
      standingGrantTarget: null,
      computerApp: null,
      blocked: false,
    })?.ledgerReason).toBe('tool_grant:run');
    center.dispose();
  });

  it('ADR-093：缺少 runId 时按 fail-closed 整会话清空并记录带独立 reason 的 warn，其他会话不受影响', async () => {
    mintToolRunGrant('session-no-runid', 'Write', null, 1);
    mintToolRunGrant('session-other', 'Write', null, 1);
    expect(matchToolGrant('session-no-runid', 'Write', null, 2)).toBe('run');

    await runFinalize(makeFinalizer('session-no-runid'));

    expect(matchToolGrant('session-no-runid', 'Write', null, 3)).toBeNull();
    expect(matchToolGrant('session-other', 'Write', null, 3)).toBe('run');
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        reason: 'missing_run_id_session_clear',
        sessionId: 'session-no-runid',
      }),
    );
  });
});

describe('RunFinalizer closes the takeover window of a run that operated the computer', () => {
  it.each<Terminal>([
    { status: 'completed' },
    { status: 'cancelled' },
    { status: 'interrupted' },
    { status: 'failed', error: new Error('driver went away') },
  ])('when the run is $status', async (terminal) => {
    const phases: string[] = [];
    noteCuaTakeoverCall({
      toolCallId: 'call-1', toolName: 'click', args: { delivery_mode: 'foreground' }, lockScope: 'session-takeover',
      owner: {
        sessionId: 'session-takeover', runId: 'run-takeover',
        emit: (_event, data) => { phases.push((data as { phase: string }).phase); },
      },
    });
    await runFinalize(makeFinalizer('session-takeover', 'another-run'), terminal);
    expect(phases).toEqual(['start']);
    await runFinalize(makeFinalizer('session-takeover', 'run-takeover'), terminal);
    expect(phases).toEqual(['start', 'end']);
  });
});
