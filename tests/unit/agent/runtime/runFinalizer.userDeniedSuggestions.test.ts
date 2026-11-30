// ============================================================================
// 拒绝审批后的建议芯片：从生产入口 RunFinalizer.finalizeRun 走（N-FIX-SUGGESTION-BAR-AFTER-USER-DENY-NETWORK-RETRY）
// ============================================================================
// 后台任务的 run 收尾时读到被用户拒绝的工具结果 → 发出的 suggestions_update 是三条 user_denied 固定建议，
// 不调快模型；分类日志带的是这个 run 自己的 runId / auxiliaryRun（后台 run 和主 run 共用会话 id）。
// ============================================================================

import { describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message } from '../../../../src/shared/contract';

const log = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
const quickTask = vi.hoisted(() => vi.fn(async () => ({ success: true, content: '检查网络连接状态\n重新尝试执行命令' })));

vi.mock('../../../../src/host/model/quickModel', () => ({ quickTask }));
vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => log,
}));
vi.mock('../../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn() },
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
  buildCompletionSummaryRecord: vi.fn(async () => ({ id: 'summary-1', status: 'completed' })),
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
vi.mock('../../../../src/host/services/roleAssets/roleProactivity', () => ({
  triggerEventWakes: vi.fn(async () => undefined),
}));
vi.mock('../../../../src/host/mcp/cuaSessionLock', () => ({ releaseCuaLock: vi.fn() }));
vi.mock('../../../../src/host/mcp/cuaTrajectoryBudget', () => ({ resetCuaBudget: vi.fn() }));

import { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import { createHostReason, HostReasonCode } from '../../../../src/shared/contract/permission';
import { USER_DENIED_SUGGESTION_IDS } from '../../../../src/shared/constants/followUpSuggestions';

const DENY_TEXT = 'Permission denied by user. The user just declined this kind of action.';
const SESSION_ID = 'session_1795930003283_caaec3c2';
const BACKGROUND_RUN_ID = 'session-work-1795930020000-abc123';

/** 后台任务 run 的消息：委派下来的指令 → Bash 调用 → 用户拒绝 → 一句收尾（F06 db 快照同形）。 */
const BACKGROUND_RUN_MESSAGES = [
  { id: 'u-1', role: 'user', content: '用 curl 抓取 https://example.org，存成 example-org.html', timestamp: 1 },
  {
    id: 'a-1', role: 'assistant', content: '', timestamp: 2,
    toolCalls: [{ id: 'call_bash', name: 'Bash', arguments: { command: 'curl -sSL -o example-org.html https://example.org' } }],
  },
  {
    id: 't-1', role: 'tool', content: DENY_TEXT, timestamp: 3,
    toolResults: [{
      toolCallId: 'call_bash',
      success: false,
      error: DENY_TEXT,
      metadata: { failureCode: 'permission-denied', hostReason: createHostReason(HostReasonCode.PermissionDeniedByUser, DENY_TEXT, { toolName: 'Bash' }) },
    }],
  },
  { id: 'a-2', role: 'assistant', content: '你拒绝了这条 curl 抓取命令，所以 example-org.html 没有生成。', timestamp: 4 },
] as Message[];

describe('RunFinalizer → generateContextSuggestions：run 以用户拒绝收尾', () => {
  it('emits the three user_denied chips without calling the quick model, and logs this run\'s own identity', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: SESSION_ID,
      runId: BACKGROUND_RUN_ID,
      auxiliaryRun: true,
      workingDirectory: process.cwd(),
      onEvent: (event: AgentEvent) => events.push(event),
      persistMessage: vi.fn(async () => undefined),
      modelConfig: { provider: 'test', model: 'test-model' },
      messages: BACKGROUND_RUN_MESSAGES,
      maxIterations: 10,
      persistLongTermMemory: false,
      stats: {
        traceId: 'trace-user-denied',
        totalInputTokens: 0,
        totalOutputTokens: 0,
        queueDiagnostic: vi.fn(),
      },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      nudgeManager: { getModifiedFiles: () => new Set() },
      turn: { currentTurnId: 'a-2' },
    } as never);
    finalizer.setModules(
      { generateId: () => 'fallback', addAndPersistMessage: vi.fn() } as never,
      { runSessionEndLearning: vi.fn(async () => undefined) } as never,
    );

    await finalizer.finalizeRun(
      2,
      '用 curl 抓取 https://example.org，存成 example-org.html',
      { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never,
      8,
      { status: 'completed' },
    );
    await finalizer.whenPostTerminalWorkSettled();

    const updates = events.filter((event) => event.type === 'suggestions_update');
    expect(updates).toEqual([{
      type: 'suggestions_update',
      data: Object.values(USER_DENIED_SUGGESTION_IDS).map((id) => ({ id, text: '', source: 'user_denied' })),
    }]);
    expect(quickTask).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith('Follow-up suggestions: run terminal kind', {
      terminalKind: 'user_denied',
      sessionId: SESSION_ID,
      runId: BACKGROUND_RUN_ID,
      auxiliaryRun: true,
    });
  });
});
