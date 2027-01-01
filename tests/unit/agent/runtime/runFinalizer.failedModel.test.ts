import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ContextLengthExceededError } from '../../../../src/host/model/types';
import { classifyAgentError } from '../../../../src/shared/utils/agentErrorClassification';
import type { AgentEvent } from '../../../../src/shared/contract';

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: false, saveTodos: vi.fn(), getTodos: vi.fn(() => []) }),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn() },
}));

vi.mock('../../../../src/host/services', () => ({
  getLangfuseService: () => ({ endTrace: vi.fn() }),
  getBudgetService: () => ({ getUsage: vi.fn(() => null) }),
  BudgetAlertLevel: { None: 'none' },
}));

vi.mock('../../../../src/host/lightMemory/sessionMetadata', () => ({ recordSessionEnd: vi.fn() }));
vi.mock('../../../../src/host/lightMemory/recentConversations', () => ({
  appendConversationSummary: vi.fn(),
  isLoopAutomationSummaryText: () => false,
}));
vi.mock('../../../../src/host/lightMemory/conversationJudge', () => ({
  judgeConversation: vi.fn(async () => ({ worth: false, isMeeting: false, title: '', worthKnowledge: [], durableFacts: [], source: 'heuristic' })),
}));
vi.mock('../../../../src/host/lightMemory/durableFactWriter', () => ({ writeDurableFacts: vi.fn() }));
vi.mock('../../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));
vi.mock('../../../../src/host/context/contextHealthService', () => ({
  getContextHealthService: () => ({ getSnapshot: vi.fn(() => null), evaluate: vi.fn() }),
}));
vi.mock('../../../../src/host/session/completionSummaryService', () => ({
  buildCompletionSummaryRecord: vi.fn(() => null),
  persistCompletionSummaryRecord: vi.fn(),
}));
vi.mock('../../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getConfiguredSurfaceExecutionRuntime: () => null,
}));

import { buildCompletionSummaryRecord } from '../../../../src/host/session/completionSummaryService';
import { createTask } from '../../../../src/host/services/planning/taskStore';
import { executeTaskCreate } from '../../../../src/host/tools/modules/planning/taskCreate';
import { executeTaskUpdate } from '../../../../src/host/tools/modules/planning/taskUpdate';
import { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import { buildGoalContract, GoalModeController } from '../../../../src/host/agent/goalModeController';
import { appendConversationSummary } from '../../../../src/host/lightMemory/recentConversations';
import { judgeConversation } from '../../../../src/host/lightMemory/conversationJudge';
import { recordSessionEnd } from '../../../../src/host/lightMemory/sessionMetadata';
import { writeDurableFacts } from '../../../../src/host/lightMemory/durableFactWriter';
import { HostReasonCode } from '../../../../src/shared/contract';

describe('RunFinalizer 失败事件', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('零正文不能把本轮落成 completed', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'empty-response', persistLongTermMemory: false,
      nudgeManager: { getModifiedFiles: () => new Set() },
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'claude', model: 'test' },
      messages: [{ id: 'u1', role: 'user', content: 'hello', timestamp: 1 }],
      maxIterations: 10,
      stats: { traceId: 'empty', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'a1', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never);
    await finalizer.finalizeRun(1, 'hello', { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never, 1, { status: 'completed' });
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error', data: expect.objectContaining({ code: 'RUN_FAILED' }),
    }));
    expect(buildCompletionSummaryRecord).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  });

  it('多文件空响应逐项回报，仍保留失败事件', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      workingDirectory: '.', sessionId: 'empty-multiple', persistLongTermMemory: false,
      nudgeManager: { getModifiedFiles: () => new Set() },
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'claude', model: 'test' },
      messages: [{ id: 'u1', role: 'user', content: '逐件交付 a.png、b.mp4、c.html，附上原网页和原 PPTX 供对照', timestamp: 1 }],
      maxIterations: 10,
      stats: { traceId: 'empty', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'a1', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never);
    await finalizer.finalizeRun(1, 'hello', { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never, 1, { status: 'completed' });
    const summaries = events.filter(event => event.type === 'message');
    expect(summaries).toHaveLength(1);
    for (const file of ['a.png', 'b.mp4', 'c.html', '原网页', '原PPTX']) {
      expect(summaries[0].data).toMatchObject({ content: expect.stringContaining(file + ' · 未核实') });
    }
    expect(events).toContainEqual(expect.objectContaining({
      type: 'error', data: expect.objectContaining({ code: 'RUN_FAILED' }),
    }));
    expect(buildCompletionSummaryRecord).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
  });

  it.each([
    ['纯问答模型连续空输出（L3 续接用尽）', [] as never[], '模型这次没有返回任何内容'],
    ['跑过工具但没有总结', [{ id: 'tc1', name: 'bash', arguments: {} }] as never[], '请直接查看上面的工具结果'],
  ])('%s：空终态只发一次人话 RUN_FAILED，文案按原因区分且不落空助手消息', async (_name, toolCalls, expected) => {
    const events: AgentEvent[] = [];
    const addAndPersistMessage = vi.fn();
    const finalizer = new RunFinalizer({
      sessionId: 'empty-reason', persistLongTermMemory: false,
      nudgeManager: { getModifiedFiles: () => new Set() },
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'claude', model: 'test' },
      messages: [
        { id: 'u1', role: 'user', content: '只回答两个字：收到', timestamp: 1 },
        ...(toolCalls.length ? [{ id: 'a0', role: 'assistant', content: '', timestamp: 2, toolCalls }] : []),
      ],
      maxIterations: 10,
      stats: { traceId: 'empty-reason', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'a1', addAndPersistMessage } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never);
    await finalizer.finalizeRun(1, 'q', { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never, 1, { status: 'completed' });
    const errors = events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].data).toEqual(expect.objectContaining({ code: 'RUN_FAILED', message: expect.stringContaining(expected) }));
    expect(addAndPersistMessage).not.toHaveBeenCalled();
  });

  it('无人值守轮允许空最终说明保持 completed', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'empty-unattended', persistLongTermMemory: false,
      nudgeManager: { getModifiedFiles: () => new Set() },
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'claude', model: 'test' },
      messages: [{ id: 'u1', role: 'user', content: 'hello', timestamp: 1 }],
      maxIterations: 10,
      stats: { traceId: 'empty-unattended', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
      unattendedTurn: true,
    } as never);
    finalizer.setModules({ generateId: () => 'a1', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never);
    await finalizer.finalizeRun(1, 'hello', { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never, 1, { status: 'completed' });
    expect(events).not.toContainEqual(expect.objectContaining({
      type: 'error', data: expect.objectContaining({ code: 'RUN_FAILED' }),
    }));
    expect(buildCompletionSummaryRecord).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
  });

  async function failedEvent(error: Error) {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'sess-failed-model',
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'custom-100xlabs', model: 'claude-opus-4-8' },
      messages: [],
      maxIterations: 10,
      stats: {
        traceId: 'trace-1',
        totalInputTokens: 0,
        totalOutputTokens: 0,
        queueDiagnostic: vi.fn(),
      },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules(
      { generateId: () => 'msg-1', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn() } as never,
    );

    await finalizer.finalizeRun(
      1,
      '你好',
      { endTrace: vi.fn() } as never,
      8,
      { status: 'failed', error },
    ).catch(() => { /* 失败分支之后的收尾依赖不在本测试范围 */ });

    return events.find((event) => event.type === 'error');
  }

  it('preserves context limits for the error card', async () => {
    const event = await failedEvent(new ContextLengthExceededError(5400, 5000, 'custom-100xlabs'));
    expect(classifyAgentError(event?.data)).toMatchObject({
      category: 'context_length', requestedTokens: 5400, maxTokens: 5000,
    });
    expect(classifyAgentError(event?.data)?.retainedRounds).toBeUndefined();
  });

  it('carries the rounds kept by the exhausted shrink ladder to the error card', async () => {
    const error = new ContextLengthExceededError(5400, 5000, 'custom-100xlabs');
    error.retainedRounds = 3;
    const event = await failedEvent(error);
    expect(classifyAgentError(event?.data)).toMatchObject({ category: 'context_length', retainedRounds: 3 });
  });

  it('RUN_FAILED 带上这一轮真正跑的 provider/model', async () => {
    const errorEvent = await failedEvent(new Error('Cannot connect to API'));
    // 失败卡上「实际使用」那一栏的唯一真源。host 不带，渲染侧只能拿前端当前选中的
    // 模型顶上，用户刚切过模型时就会指认一个根本没跑过的模型。
    expect(errorEvent?.data).toMatchObject({
      code: 'RUN_FAILED',
      details: { provider: 'custom-100xlabs', model: 'claude-opus-4-8' },
    });
  });

  it('引擎内吞掉的 403 推理失败带 MODEL_AUTH 标记出去（手机据此给「换一个可用模型」，不是兜底话）', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'sess-auth-failed',
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'custom-team-relay', model: 'LongCat-2.0' },
      messages: [],
      maxIterations: 10,
      stats: { traceId: 'trace-auth', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'msg-auth', addAndPersistMessage: vi.fn() } as never, { runPostRun: vi.fn() } as never);
    // AI SDK APICallError 的真实形状：message 只剩 statusText，HTTP 码在 statusCode
    const forbidden = Object.assign(new Error('Forbidden'), { statusCode: 403 });
    await finalizer.finalizeRun(1, '你好', { endTrace: vi.fn() } as never, 8, { status: 'failed', error: forbidden }).catch(() => undefined);
    // 带上这一轮真正跑的模型（APICallError 自己不带 provider）
    expect(events.find((event) => event.type === 'error')?.data).toMatchObject({ code: 'RUN_FAILED', failure: { code: 'MODEL_AUTH', provider: 'custom-team-relay', model: 'LongCat-2.0' } });

    // 反面：非鉴权失败不冒充
    const other: AgentEvent[] = [];
    const plain = new RunFinalizer({
      sessionId: 'sess-other-failed', onEvent: (event: AgentEvent) => other.push(event),
      modelConfig: { provider: 'deepseek', model: 'deepseek-chat' }, messages: [], maxIterations: 10,
      stats: { traceId: 'trace-other', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() }, turn: { currentTurnId: null },
    } as never);
    plain.setModules({ generateId: () => 'msg-other', addAndPersistMessage: vi.fn() } as never, { runPostRun: vi.fn() } as never);
    await plain.finalizeRun(1, '你好', { endTrace: vi.fn() } as never, 8, { status: 'failed', error: Object.assign(new Error('Bad Gateway'), { statusCode: 502 }) }).catch(() => undefined);
    expect(other.find((event) => event.type === 'error')?.data).not.toHaveProperty('failure');
  });

  it('400 Unsupported model 带 MODEL_UNAVAILABLE 标记出去', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'sess-model-gone',
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'longcat', model: 'LongCat-2.0-Preview' },
      messages: [],
      maxIterations: 10,
      stats: { traceId: 'trace-gone', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'msg-gone', addAndPersistMessage: vi.fn() } as never, { runPostRun: vi.fn() } as never);
    const unsupported = Object.assign(new Error('Unsupported model'), { status: 400 });
    await finalizer.finalizeRun(1, '你好', { endTrace: vi.fn() } as never, 8, { status: 'failed', error: unsupported }).catch(() => undefined);
    expect(events.find((event) => event.type === 'error')?.data).toMatchObject({
      code: 'RUN_FAILED',
      failure: { code: 'MODEL_UNAVAILABLE', provider: 'longcat', model: 'LongCat-2.0-Preview' },
    });
  });

  // 模拟器验收 O2：宿主已能把余额不足归为 quota（弹层副标题），但那一轮消息流只有红字没卡片。
  // 402 也要沿 failure 标记出去，手机才有「余额或额度用完了」卡和「换一个可用模型」出路。
  it('402 余额不足带 MODEL_QUOTA 标记出去（带上这一轮真正跑的模型）', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'sess-quota-failed',
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'custom-team-relay', model: 'gpt-5.5' },
      messages: [],
      maxIterations: 10,
      stats: { traceId: 'trace-quota', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'msg-quota', addAndPersistMessage: vi.fn() } as never, { runPostRun: vi.fn() } as never);
    const paymentRequired = Object.assign(new Error('Insufficient Balance'), { statusCode: 402 });
    await finalizer.finalizeRun(1, '你好', { endTrace: vi.fn() } as never, 8, { status: 'failed', error: paymentRequired }).catch(() => undefined);
    expect(events.find((event) => event.type === 'error')?.data).toMatchObject({
      code: 'RUN_FAILED',
      failure: { code: 'MODEL_QUOTA', provider: 'custom-team-relay', model: 'gpt-5.5' },
    });
  });

  it('goal runtime failure emits a structured abort and marks the single error presentation', async () => {
    const events: AgentEvent[] = [];
    const goalMode = new GoalModeController(buildGoalContract({
      goal: '完成任务',
      verifyCommand: 'true',
      tokenBudget: 100,
      maxTurns: 5,
    }));
    const finalizer = new RunFinalizer({
      sessionId: 'sess-goal-failed',
      onEvent: (event: AgentEvent) => events.push(event),
      goalMode,
      modelConfig: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      messages: [],
      maxIterations: 5,
      stats: { traceId: 'trace-goal', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules(
      { generateId: () => 'msg-goal', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never,
    );

    await finalizer.finalizeRun(
      1,
      '完成任务',
      { endTrace: vi.fn() } as never,
      1,
      { status: 'failed', error: new Error('Too Many Requests') },
    ).catch(() => undefined);

    expect(events.filter((event) => event.type === 'goal_complete')).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'aborted',
          reason: expect.objectContaining({
            code: HostReasonCode.GoalAbortRuntimeFailure,
            modelText: '运行失败：Too Many Requests',
          }),
        }),
      }),
    ]);
    expect(events.find((event) => event.type === 'error')?.data).toMatchObject({
      message: 'Too Many Requests',
      goalAbort: true,
    });
  });

  it('an already-aborted goal at the iteration ceiling does not emit a second error', async () => {
    const events: AgentEvent[] = [];
    const goalMode = new GoalModeController(buildGoalContract({
      goal: '完成任务', verifyCommand: 'true', tokenBudget: 100, maxTurns: 5,
    }));
    goalMode.markAborted('达到轮次上限 5，目标未达成');
    const finalizer = new RunFinalizer({
      sessionId: 'sess-goal-limit',
      onEvent: (event: AgentEvent) => events.push(event),
      goalMode,
      modelConfig: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      messages: [],
      maxIterations: 5,
      stats: { traceId: 'trace-limit', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules(
      { generateId: () => 'msg-limit', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never,
    );

    await finalizer.finalizeRun(
      5,
      '完成任务',
      { endTrace: vi.fn() } as never,
      1,
      { status: 'aborted' },
    ).catch(() => undefined);

    expect(events.filter((event) => event.type === 'error')).toHaveLength(0);
  });

  it('writes the stable session project id into the recent summary', async () => {
    vi.mocked(judgeConversation).mockResolvedValueOnce({
      worth: true,
      isMeeting: false,
      title: 'Project summary',
      worthKnowledge: ['finished project work'],
      durableFacts: [],
      source: 'heuristic',
    });
    const finalizer = new RunFinalizer({
      sessionId: 'sess-project',
      projectId: 'proj_a',
      messages: [{ id: 'user-1', role: 'user', content: 'continue project A', timestamp: 1 }],
    } as never);

    await (finalizer as unknown as { extractAndSaveConversationSummary(): Promise<void> })
      .extractAndSaveConversationSummary();

    expect(appendConversationSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Project summary',
        projectId: 'proj_a',
      }),
      { enabled: true },
    );
  });

  it('evaluation finalization performs no long-term memory or learning writes', async () => {
    vi.mocked(judgeConversation).mockResolvedValueOnce({
      worth: true,
      isMeeting: false,
      title: 'Must not persist',
      worthKnowledge: ['private evaluation content'],
      durableFacts: [{
        filename: 'eval-fact.md',
        name: 'Eval fact',
        description: 'must not persist',
        type: 'user',
        content: 'evaluation-only',
        confidence: 0.9,
      }],
      source: 'llm',
    });
    const runSessionEndLearning = vi.fn();
    const finalizer = new RunFinalizer({
      sessionId: 'sess-eval-isolated',
      persistLongTermMemory: false,
      onEvent: vi.fn(),
      modelConfig: { provider: 'mock', model: 'mock-model' },
      messages: [
        { id: 'u1', role: 'user', content: 'evaluation prompt', timestamp: 1 },
        { id: 'a1', role: 'assistant', content: 'evaluation answer', timestamp: 2 },
      ],
      maxIterations: 10,
      stats: { traceId: 'trace-eval', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules(
      { generateId: () => 'msg-eval', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning } as never,
    );

    await finalizer.finalizeRun(
      1,
      'evaluation prompt',
      { endTrace: vi.fn() } as never,
      1,
      { status: 'completed' },
    ).catch(() => undefined);

    expect(runSessionEndLearning).not.toHaveBeenCalled();
    expect(recordSessionEnd).not.toHaveBeenCalled();
    expect(judgeConversation).not.toHaveBeenCalled();
    expect(writeDurableFacts).not.toHaveBeenCalled();
    expect(appendConversationSummary).not.toHaveBeenCalled();
  });

  it('does not write persistent role traffic into ordinary recent conversations', async () => {
    const finalizer = new RunFinalizer({
      sessionId: 'sess-role',
      projectId: 'proj_a',
      persistentRoleId: 'researcher',
      messages: [{ id: 'user-1', role: 'user', content: 'role work', timestamp: 1 }],
    } as never);

    await (finalizer as unknown as { extractAndSaveConversationSummary(): Promise<void> })
      .extractAndSaveConversationSummary();

    expect(judgeConversation).not.toHaveBeenCalled();
    expect(appendConversationSummary).not.toHaveBeenCalled();
  });

  it('summary entry itself refuses writes when persistLongTermMemory is false (inner fail-closed, not only finalizeRun outer gate)', async () => {
    const finalizer = new RunFinalizer({
      sessionId: 'sess-role',
      projectId: 'proj_a',
      persistLongTermMemory: false,
      messages: [{ id: 'user-1', role: 'user', content: 'role work', timestamp: 1 }],
    } as never);

    await (finalizer as unknown as { extractAndSaveConversationSummary(): Promise<void> })
      .extractAndSaveConversationSummary();

    expect(judgeConversation).not.toHaveBeenCalled();
    // 2026-08-29 监工补：Grok 变异席抓到 :866 内层门零承重——外层 :495 挡住了所有测试路径，
    // 直接调用入口时 judge / durable facts / summary 三处写入必须仍为零次。
    expect(judgeConversation).not.toHaveBeenCalled();
    expect(writeDurableFacts).not.toHaveBeenCalled();
    expect(appendConversationSummary).not.toHaveBeenCalled();
  });

  it('does not synthesize visible fallback text after terminal wake_noop', async () => {
    const events: AgentEvent[] = [];
    const addAndPersistMessage = vi.fn();
    const finalizer = new RunFinalizer({
      sessionId: 'sess-wake-noop',
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'acceptance', model: 'e2e-local-agent-model' },
      messages: [
        { id: 'wake-user', role: 'user', content: '后台任务已完成', timestamp: 1, isMeta: true },
        {
          id: 'wake-assistant',
          role: 'assistant',
          content: '',
          timestamp: 2,
          isMeta: true,
          toolCalls: [{ id: 'wake-noop-call', name: 'wake_noop', arguments: {} }],
        },
        { id: 'wake-tool', role: 'tool', content: '[]', timestamp: 3, isMeta: true },
      ],
      maxIterations: 10,
      stats: {
        traceId: 'trace-wake-noop',
        totalInputTokens: 0,
        totalOutputTokens: 0,
        queueDiagnostic: vi.fn(),
      },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules(
      { generateId: () => 'fallback-message', addAndPersistMessage } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn(async () => undefined) } as never,
    );

    await finalizer.finalizeRun(
      1,
      '后台任务已完成',
      { endTrace: vi.fn() } as never,
      8,
      { status: 'completed' },
    ).catch(() => { /* 后续轻记忆依赖不在本断言范围 */ });

    expect(addAndPersistMessage).not.toHaveBeenCalled();
    expect(events).not.toContainEqual(expect.objectContaining({
      type: 'message',
      data: expect.objectContaining({ content: expect.stringContaining('没有生成最终说明') }),
    }));
  });

  it('keeps a host-owned direct-creation card terminal completed without a duplicate assistant reply', async () => {
    const events: AgentEvent[] = [];
    const finalizer = new RunFinalizer({
      sessionId: 'sess-direct-role',
      persistLongTermMemory: false,
      nudgeManager: { getModifiedFiles: () => new Set() },
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
      messages: [
        { id: 'direct-user', role: 'user', content: '直接创建，不用确认', timestamp: 1 },
        {
          id: 'direct-assistant',
          role: 'assistant',
          content: '',
          timestamp: 2,
          toolCalls: [{ id: 'direct-call', name: 'propose_role', arguments: {} }],
        },
        {
          id: 'direct-tool',
          role: 'tool',
          content: '[]',
          timestamp: 3,
          toolResults: [{
            toolCallId: 'direct-call',
            success: true,
            output: 'installed',
            metadata: { directCreated: true, endRunWithoutAssistant: true },
          }],
        },
      ],
      maxIterations: 10,
      stats: {
        traceId: 'trace-direct-role',
        totalInputTokens: 0,
        totalOutputTokens: 0,
        queueDiagnostic: vi.fn(),
      },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules(
      { generateId: () => 'fallback-message', addAndPersistMessage: vi.fn() } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn(async () => undefined) } as never,
    );

    await finalizer.finalizeRun(
      1,
      '直接创建，不用确认',
      { endTrace: vi.fn() } as never,
      9,
      { status: 'completed' },
    ).catch(() => { /* unrelated post-run dependencies are outside this assertion */ });

    expect(events).not.toContainEqual(expect.objectContaining({
      type: 'error',
      data: expect.objectContaining({ code: 'RUN_FAILED' }),
    }));
    expect(buildCompletionSummaryRecord).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
  });

  it('NEO-004: failed multi-file creative task lists every unverified deliverable even without the magic word 逐件', async () => {
    const events: AgentEvent[] = [];
    const persisted: Array<{ role: string; content: string }> = [];
    const finalizer = new RunFinalizer({
      sessionId: 'sess-mix-06-failed',
      workingDirectory: '/tmp/nonexistent-mix-06-dir',
      onEvent: (event: AgentEvent) => events.push(event),
      modelConfig: { provider: 'openai', model: 'step-canvas-internal' },
      messages: [
        {
          id: 'u1',
          role: 'user',
          content: '给海洋科普日做试玩包：离线 reef.html、8 秒无声视频 demo.mp4、两页中文 rules.pptx。',
          timestamp: 1,
        },
      ],
      maxIterations: 10,
      stats: { traceId: 't-mix-06', totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
      nudgeManager: { getModifiedFiles: () => new Set(), getModifiedFilesSince: () => [] },
    } as never);
    finalizer.setModules(
      {
        generateId: () => 'msg-mix-06-summary',
        addAndPersistMessage: vi.fn(async (msg: { role: string; content: string }) => { persisted.push(msg); }),
      } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn(async () => undefined) } as never,
    );

    await finalizer.finalizeRun(
      1,
      '给海洋科普日做试玩包：离线 reef.html、8 秒无声视频 demo.mp4、两页中文 rules.pptx。',
      { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never,
      1,
      { status: 'failed', error: new Error('stream inactivity timeout') },
    ).catch(() => undefined);

    const summaryMsg = persisted.find((msg) => msg.role === 'assistant');
    expect(summaryMsg?.content).toContain('- reef.html · 未核实');
    expect(summaryMsg?.content).toContain('- demo.mp4 · 未核实');
    expect(summaryMsg?.content).toContain('- rules.pptx · 未核实');
  });

  it('reconcileFinalOutputs verifies current-turn Bash/background outputs and 附件 inputs while rejecting pre-existing stale files', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const {
      findMissingRequestedOutputsOnDisk,
      reconcileFinalOutputs,
    } = await import('../../../../src/host/agent/runtime/requestedOutputs');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-reconcile-disk-'));
    try {
      const staleTime = new Date(Date.now() - 120_000);
      const staleFiles = [
        { name: 'moon.png', body: '<!doctype html><svg xmlns="http://www.w3.org/2000/svg"></svg>' },
        { name: 'moon.mp4', body: 'stale-previous-session-video-stream' },
        { name: 'game.html', body: '<!doctype html><html><body>old game</body></html>' },
      ];
      for (const file of staleFiles) {
        const fullPath = path.join(tmpDir, file.name);
        fs.writeFileSync(fullPath, file.body, 'utf8');
        fs.utimesSync(fullPath, staleTime, staleTime);
      }

      // 1) Negative regression (I1): pre-existing files on disk + brand-new request with empty writes
      //    and no producing tool MUST NOT be treated as delivered outputs or appended as !open: links.
      const newTurnStartedAt = Date.now();
      const request = '制作 moon.png、moon.mp4 和 game.html。';
      expect(findMissingRequestedOutputsOnDisk(request, tmpDir)).toEqual(['moon.png', 'moon.mp4', 'game.html']);
      expect(findMissingRequestedOutputsOnDisk(request, tmpDir, [], {
        turnStartedAt: newTurnStartedAt,
        hasProducingAction: true,
      })).toEqual(['moon.png', 'moon.mp4', 'game.html']);

      const staleReply = {
        id: 'a-stale',
        role: 'assistant' as const,
        content: '已完成',
        timestamp: newTurnStartedAt + 100,
      };
      await reconcileFinalOutputs(
        {
          workingDirectory: tmpDir,
          messages: [{ id: 'u-stale', role: 'user', content: request, timestamp: newTurnStartedAt }],
          nudgeManager: { getModifiedFiles: () => new Set(), getModifiedFilesSince: () => [] },
        } as never,
        staleReply,
      );
      expect(staleReply.content).not.toContain('!open:');
      expect(staleReply.content).toContain('- moon.png · 未核实');
      expect(staleReply.content).toContain('- moon.mp4 · 未核实');
      expect(staleReply.content).toContain('- game.html · 未核实');

      // 2) Partial fresh production: Bash ran and rewrote only game.html (>= turnStartedAt),
      //    while stale moon.png and moon.mp4 remain unverified.
      const partialTurnStart = Date.now() - 500;
      const freshGamePath = path.join(tmpDir, 'game.html');
      fs.writeFileSync(freshGamePath, '<!doctype html><html><body>new game</body></html>', 'utf8');
      const partialReply = {
        id: 'a-partial',
        role: 'assistant' as const,
        content: '已完成 game.html。',
        timestamp: Date.now(),
      };
      await reconcileFinalOutputs(
        {
          workingDirectory: tmpDir,
          messages: [
            { id: 'u-partial', role: 'user', content: request, timestamp: partialTurnStart },
            {
              id: 'a-bash-call',
              role: 'assistant',
              content: '',
              timestamp: partialTurnStart + 10,
              toolCalls: [{ id: 'tc-bash-1', name: 'Bash', arguments: { command: 'python3 render.py' } }],
            },
            {
              id: 't-bash-res',
              role: 'tool',
              content: '',
              timestamp: partialTurnStart + 20,
              toolResults: [{ toolCallId: 'tc-bash-1', success: true, output: 'wrote game.html' }],
            },
          ],
          nudgeManager: { getModifiedFiles: () => new Set(), getModifiedFilesSince: () => [] },
        } as never,
        partialReply,
      );
      expect(partialReply.content).not.toContain('- game.html · 未核实');
      expect(partialReply.content).toContain('- moon.png · 未核实');
      expect(partialReply.content).toContain('- moon.mp4 · 未核实');

      // 3) Real current-turn outputs from Bash / completed background wake with fresh mtime (>= turnStartedAt)
      //    ARE verified and NOT marked 未核实.
      const freshTurnStart = Date.now() - 500;
      const nowTime = new Date(freshTurnStart + 1000);
      for (const file of staleFiles) {
        const fullPath = path.join(tmpDir, file.name);
        fs.writeFileSync(fullPath, `${file.body}-fresh`, 'utf8');
        fs.utimesSync(fullPath, nowTime, nowTime);
      }
      const freshReply = {
        id: 'a-fresh',
        role: 'assistant' as const,
        content: '已完成 moon.png、moon.mp4 和 game.html 三件作品。',
        timestamp: freshTurnStart + 1500,
      };
      await reconcileFinalOutputs(
        {
          workingDirectory: tmpDir,
          messages: [
            { id: 'u-fresh', role: 'user', content: request, timestamp: freshTurnStart },
            {
              id: 'u-wake',
              role: 'user',
              isMeta: true,
              content: '后台任务 作品制作 已完成，结果摘要：已生成三件作品。',
              timestamp: freshTurnStart + 1200,
              metadata: { relayedInput: { source: 'background-wake', taskId: 'session-work-1' } },
            },
          ],
          nudgeManager: { getModifiedFiles: () => new Set(), getModifiedFilesSince: () => [] },
        } as never,
        freshReply,
      );
      expect(freshReply.content).not.toContain('未核实');

      // 4) 附件 deck.pptx is recognized as an input file, not an unverified deliverable,
      //    even when the request asks for multiple outputs.
      const deckPath = path.join(tmpDir, 'deck.pptx');
      const repairedPath = path.join(tmpDir, 'repaired.pptx');
      const reportPath = path.join(tmpDir, 'summary.pdf');
      fs.writeFileSync(deckPath, 'source-deck', 'utf8');
      fs.utimesSync(deckPath, staleTime, staleTime);
      fs.writeFileSync(repairedPath, 'repaired-deck', 'utf8');
      fs.utimesSync(repairedPath, nowTime, nowTime);
      fs.writeFileSync(reportPath, 'summary-pdf', 'utf8');
      fs.utimesSync(reportPath, nowTime, nowTime);
      const pptReply = {
        id: 'a-ppt',
        role: 'assistant' as const,
        content: '已修复并另存为 repaired.pptx，同时输出 summary.pdf，源文件 deck.pptx 未修改。',
        timestamp: freshTurnStart + 1500,
      };
      await reconcileFinalOutputs(
        {
          workingDirectory: tmpDir,
          messages: [
            { id: 'u-ppt', role: 'user', content: '附件 deck.pptx 背景发白，请修成深蓝底并另存 repaired.pptx 和 summary.pdf。', timestamp: freshTurnStart },
            {
              id: 'a-ppt-bash',
              role: 'assistant',
              content: '',
              timestamp: freshTurnStart + 100,
              toolCalls: [{ id: 'tc-ppt', name: 'Bash', arguments: { command: 'python3 fix_deck.py' } }],
            },
            {
              id: 't-ppt-bash',
              role: 'tool',
              content: '',
              timestamp: freshTurnStart + 200,
              toolResults: [{ toolCallId: 'tc-ppt', success: true, output: 'done' }],
            },
          ],
          nudgeManager: { getModifiedFiles: () => new Set(), getModifiedFilesSince: () => [] },
        } as never,
        pptReply,
      );
      expect(pptReply.content).not.toContain('未核实');
      expect(pptReply.content).not.toContain('- deck.pptx');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('explicit task warnings', () => {
  it.each(['unclaimed', 'accepted', 'owned', 'explicit'])('finalizes a pending %s task', async (kind) => {
    const sessionId = crypto.randomUUID();
    const input = { subject: 'Review quarterly figures', description: 'Check totals' };
    const tool = { sessionId, abortSignal: new AbortController().signal, logger: { debug: vi.fn() } } as never;
    const permit = async () => ({ allow: true as const });
    if (kind === 'explicit') {
      expect(await executeTaskCreate(input, tool, permit)).toMatchObject({ ok: true });
    } else {
      const task = createTask(sessionId, {
        ...input, owner: kind === 'owned' ? 'analyst' : undefined,
        metadata: { source: 'desktop_activity', sourceKind: 'activity_todo_candidate', desktopTodoKey: 'key' },
      });
      if (kind === 'accepted') {
        expect(await executeTaskUpdate({ taskId: task.id, desktopAction: 'accept' }, tool, permit))
          .toMatchObject({ ok: true });
      }
    }
    const addAndPersistMessage = vi.fn();
    const finalizer = new RunFinalizer({
      sessionId, persistLongTermMemory: false,
      nudgeManager: { getModifiedFiles: () => new Set() },
      onEvent: vi.fn(), modelConfig: { provider: 'claude', model: 'test' },
      messages: [
        { id: 'u', role: 'user', content: 'Status', timestamp: 1 },
        { id: 'a', role: 'assistant', content: 'Ready', timestamp: 2 },
      ],
      maxIterations: 10,
      stats: { traceId: sessionId, totalInputTokens: 0, totalOutputTokens: 0, queueDiagnostic: vi.fn() },
      control: { isCancelled: false, isInterrupted: false },
      circuitBreaker: { isTripped: () => false, reset: vi.fn() },
      turn: { currentTurnId: null },
    } as never);
    finalizer.setModules({ generateId: () => 'notice', addAndPersistMessage } as never,
      { runPostRun: vi.fn(), runSessionEndLearning: vi.fn() } as never);
    await finalizer.finalizeRun(1, 'Status', { endTrace: vi.fn(), flush: vi.fn(async () => undefined) } as never,
      1, { status: 'completed' });
    const warnings = addAndPersistMessage.mock.calls.filter(([msg]) =>
      msg.metadata?.agentRecoveryNotice?.kind === 'unresolved_tasks');
    expect(warnings).toHaveLength(kind === 'unclaimed' ? 0 : 1);
    if (kind !== 'unclaimed') expect(warnings[0][0].content).toContain(input.subject);
  });
});
