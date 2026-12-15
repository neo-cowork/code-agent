// ============================================================================
// Duty-first natural-language create-role routing through ConversationRuntime.run
// ============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { ContextHealthState } from '../../../../src/host/agent/runtime/contextHealthState';
import { CompressionState } from '../../../../src/host/context/compressionState';
import type { ToolDefinition } from '../../../../src/shared/contract';
import type { ModelMessage } from '../../../../src/host/model/types';

const transportStub = vi.hoisted(() => ({
  inferenceViaAiSdk: vi.fn(),
}));

vi.mock('../../../../src/host/model/adapters/aiSdkAdapter', () => ({
  aiSdkSupportsProvider: () => true,
  inferenceViaAiSdk: (...args: unknown[]) => transportStub.inferenceViaAiSdk(...args),
}));

const routeLog = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => routeLog,
  logger: routeLog,
}));

vi.mock('../../../../src/host/mcp/logCollector', () => ({
  logCollector: { agent: vi.fn(), addLog: vi.fn(), tool: vi.fn(), browser: vi.fn() },
}));
vi.mock('../../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), addLog: vi.fn(), tool: vi.fn(), browser: vi.fn() },
}));

vi.mock('../../../../src/host/agent/runtime/turnSnapshotWriter', () => ({
  writeTurnSnapshot: vi.fn(),
}));

vi.mock('../../../../src/host/services/skills/skillDiscoveryService', async () => {
  const { BUILTIN_SKILLS } = await import('../../../../src/host/services/skills/builtinSkillsData');
  return {
    getSkillDiscoveryService: () => ({
      ensureInitialized: vi.fn().mockResolvedValue(undefined),
      getUserInvocableSkills: () => BUILTIN_SKILLS,
    }),
  };
});

vi.mock('../../../../src/host/services/roleAssets/roleDraftQueue', () => ({
  listRoleDrafts: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../../src/host/services', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn().mockReturnValue('mock-key'),
    getSettings: () => ({ ui: { language: 'zh' }, models: { providers: {} } }),
  }),
  getAuthService: () => ({}),
  getLangfuseService: () => ({
    startTrace: vi.fn(),
    logEvent: vi.fn(),
    endTrace: vi.fn(),
    startSpan: vi.fn().mockReturnValue('span-1'),
    endSpan: vi.fn(),
    startGenerationInSpan: vi.fn(),
    endGeneration: vi.fn(),
  }),
  getBudgetService: () => ({
    checkBudget: vi.fn().mockReturnValue({ exceeded: false }),
    recordUsage: vi.fn(),
  }),
  BudgetAlertLevel: { NONE: 'none', WARNING: 'warning', CRITICAL: 'critical' },
  getSessionManager: () => ({
    getTodos: vi.fn().mockResolvedValue([]),
    saveTodos: vi.fn(),
    addMessage: vi.fn(),
    addMessageToSession: vi.fn(),
    replaceMessages: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/planning/taskComplexityAnalyzer', () => ({
  taskComplexityAnalyzer: {
    analyze: vi.fn().mockReturnValue({
      complexity: 'simple',
      confidence: 0.8,
      reasons: [],
      targetFiles: [],
    }),
    generateComplexityHint: vi.fn().mockReturnValue(''),
  },
}));

vi.mock('../../../../src/host/planning/taskOrchestrator', () => ({
  getTaskOrchestrator: () => ({
    judge: vi.fn().mockResolvedValue({ shouldParallel: false, confidence: 0.5 }),
    generateParallelHint: vi.fn().mockReturnValue(''),
  }),
}));

vi.mock('../../../../src/host/services/cloud/featureFlagService', () => ({
  getMaxIterations: vi.fn().mockReturnValue(25),
  getFeatureFlagService: () => ({ isEnabled: vi.fn().mockReturnValue(false) }),
}));

vi.mock('../../../../src/host/hooks', () => ({
  HookManager: class MockHookManager {
    initialize = vi.fn().mockResolvedValue(undefined);
    triggerUserPromptSubmit = vi.fn().mockResolvedValue({ shouldProceed: true });
    triggerSessionStart = vi.fn().mockResolvedValue({});
  },
  createHookManager: vi.fn().mockReturnValue({
    initialize: vi.fn().mockResolvedValue(undefined),
    triggerUserPromptSubmit: vi.fn().mockResolvedValue({ shouldProceed: true }),
    triggerSessionStart: vi.fn().mockResolvedValue({}),
  }),
}));

vi.mock('../../../../src/host/agent/sessionRecovery', () => ({
  getSessionRecoveryService: () => ({
    checkPreviousSession: vi.fn().mockResolvedValue(null),
    saveSessionState: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/utils/seedMemoryInjector', () => ({
  buildPackedManualPreferences: vi.fn().mockResolvedValue(null),
  buildPackedSeedMemory: vi.fn().mockResolvedValue(null),
  buildPackedUserDirectives: vi.fn().mockResolvedValue(null),
  buildSeedMemoryBlock: vi.fn().mockReturnValue(null),
}));

vi.mock('../../../../src/host/services/activity/activityContextProvider', () => ({
  getCurrentActivityContext: vi.fn().mockResolvedValue({
    generatedAtMs: 1_800_000,
    maxChars: 1_000,
    tokenBudgetHint: { maxChars: 1_000, targetTokens: 250 },
    sources: [],
    evidenceRefs: [],
  }),
}));

vi.mock('../../../../src/host/services/activity/activityPromptFormatter', () => ({
  formatActivityPromptContext: vi.fn().mockReturnValue({
    mode: 'legacySeparate',
    screenMemoryBlock: '',
    desktopActivityBlock: '',
  }),
}));

vi.mock('../../../../src/host/memory/desktopActivityUnderstandingService', () => ({
  getDesktopActivityUnderstandingService: () => ({
    ensureFreshData: vi.fn(),
    listTodoItems: vi.fn().mockReturnValue([]),
    syncTodoCandidatesToTasks: vi.fn().mockReturnValue({ created: [], updated: [], tasks: [], totalCandidates: 0 }),
    buildContextBlock: vi.fn().mockReturnValue(null),
  }),
}));

vi.mock('../../../../src/host/memory/desktopActivityPlanningBridge', () => ({
  syncDesktopTasksToPlanningService: vi.fn().mockResolvedValue({
    createdPlan: false,
    createdPhase: false,
    addedSteps: [],
    updatedSteps: [],
  }),
}));

vi.mock('../../../../src/host/memory/workspaceActivitySearchService', () => ({
  buildWorkspaceActivityContextBlock: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../../src/host/planning/recoveredWorkOrchestrator', () => ({
  buildRecoveredWorkOrchestrationHint: vi.fn().mockResolvedValue(null),
  isContinuationLikeRequest: vi.fn().mockReturnValue(false),
  recoverRecentWorkIntoPlanning: vi.fn().mockResolvedValue({ planChanged: false, planningSync: { addedSteps: [] } }),
}));

vi.mock('../../../../src/host/planning', () => ({
  publishPlanningStateToRenderer: vi.fn(),
}));

vi.mock('../../../../src/host/lightMemory/sessionMetadata', () => ({
  recordSessionStart: vi.fn().mockResolvedValue(undefined),
  buildSessionMetadataBlock: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../../src/host/lightMemory/recentConversations', () => ({
  buildRecentConversationsBlock: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: vi.fn().mockReturnValue([]),
}));

vi.mock('../../../../src/host/agent/runtime/messageProcessor', () => ({
  MessageProcessor: class MockMessageProcessor {
    handleTextResponse = vi.fn().mockResolvedValue('break');
    handleToolResponse = vi.fn().mockResolvedValue('break');
    detectAndForceExecuteTextToolCall = vi.fn().mockReturnValue({
      shouldContinue: false,
      response: { type: 'text', content: 'ok' },
      wasForceExecuted: false,
    });
    recordModelCallTelemetry = vi.fn();
    injectSteerMessage = vi.fn();
    generateTruncationWarning = vi.fn().mockReturnValue('Warning: context truncated');
    generateAutoContinuationPrompt = vi.fn().mockReturnValue('Continue...');
  },
}));

vi.mock('../../../../src/host/agent/runtime/streamHandler', () => ({
  StreamHandler: class MockStreamHandler {
    setupIteration = vi.fn();
    injectPlanContext = vi.fn();
    injectContextualMemory = vi.fn();
    emitModelResponse = vi.fn();
  },
}));

import { ConversationRuntime } from '../../../../src/host/agent/runtime/conversationRuntime';
import { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { resetToolSearchService } from '../../../../src/host/services/toolSearch';

const ORIGINAL_DUTY_FIRST_REQUEST = '帮我建一个每天早上看日历、告诉我今天安排的专家';
const EXPLICIT_SCHEDULE_CONTROL = '每周五汇总会议纪要，建成定时任务';

function runOrdinaryChatTurn(userMessage: string) {
  let capturedTools: ToolDefinition[] = [];
  let capturedMessages: ModelMessage[] = [];

  transportStub.inferenceViaAiSdk.mockImplementation(
    async (messages: ModelMessage[], tools: ToolDefinition[]) => {
      capturedMessages = messages;
      capturedTools = tools;
      return { type: 'text', content: 'stubbed model response' };
    },
  );

  const modelRouter = {
    detectRequiredCapabilities: vi.fn().mockReturnValue([]),
    getModelInfo: vi.fn().mockReturnValue({ supportsTool: true, supportsVision: false, capabilities: [] }),
    getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
    getFallbackConfig: vi.fn().mockReturnValue(null),
    inference: vi.fn().mockImplementation(async (messages: ModelMessage[], tools: ToolDefinition[]) => {
      capturedMessages = messages;
      capturedTools = tools;
      return { type: 'text', content: 'stubbed model response' };
    }),
  };

  const ctx = {
    systemPrompt: 'You are an AI assistant.',
    modelConfig: { provider: 'mock-provider', model: 'mock-model', maxTokens: 8192 },
    toolRegistry: { getTools: vi.fn().mockReturnValue([]), getTool: vi.fn() } as unknown as RuntimeContext['toolRegistry'],
    toolExecutor: { execute: vi.fn() } as unknown as RuntimeContext['toolExecutor'],
    messages: [{ id: 'msg-user-1', role: 'user', content: userMessage, timestamp: Date.now() }],
    onEvent: vi.fn(),
    modelRouter: modelRouter as unknown as RuntimeContext['modelRouter'],
    maxIterations: 5,
    workingDirectory: '/tmp/test-duty-first-route',
    isDefaultWorkingDirectory: true,
    sessionId: 'session-duty-first-route',
    userId: 'test-user',
    circuitBreaker: {
      isTripped: vi.fn().mockReturnValue(false),
      recordSuccess: vi.fn(),
      recordFailure: vi.fn(),
      reset: vi.fn(),
    } as unknown as RuntimeContext['circuitBreaker'],
    antiPatternDetector: { detect: vi.fn().mockReturnValue([]), reset: vi.fn() } as unknown as RuntimeContext['antiPatternDetector'],
    goalTracker: {
      initialize: vi.fn(),
      shouldInject: vi.fn().mockReturnValue(false),
      buildInjection: vi.fn().mockReturnValue(''),
      recordAction: vi.fn(),
      getGoal: vi.fn().mockReturnValue(''),
    } as unknown as RuntimeContext['goalTracker'],
    nudgeManager: { check: vi.fn().mockReturnValue(null) } as unknown as RuntimeContext['nudgeManager'],
    hookMessageBuffer: { append: vi.fn(), flush: vi.fn().mockReturnValue([]) } as unknown as RuntimeContext['hookMessageBuffer'],
    messageHistoryCompressor: {
      compress: vi.fn(),
      shouldProactivelyCompress: vi.fn().mockReturnValue(false),
      shouldCompress: vi.fn().mockReturnValue(false),
    } as unknown as RuntimeContext['messageHistoryCompressor'],
    autoCompressor: {
      compress: vi.fn(),
      getConfig: vi.fn().mockReturnValue({ triggerTokens: 100_000 }),
    } as unknown as RuntimeContext['autoCompressor'],
    control: ControlState.forTest(),
    autoApprovePlan: false,
    enableHooks: false,
    maxStopHookRetries: 1,
    maxToolCallRetries: 1,
    enableToolDeferredLoading: true,
    maxStructuredOutputRetries: 1,
    stepByStepMode: false,
    turnTrace: {
      setTurn: () => {},
      record: () => {},
      flush: () => {},
      getEvents: () => [],
    } as unknown as RuntimeContext['turnTrace'],
    turnQualityState: {},
    goalEvidenceState: { bounces: 0 },
    turn: TurnState.forTest({ isSimpleTaskMode: true, effortLevel: 'normal' as never }),
    contextHealth: ContextHealthState.forTest(),
    compressionState: new CompressionState(),
    consecutiveErrors: 0,
    artifact: ArtifactState.forTest(),
    stats: RunStatsState.forTest({
      pendingRuntimeDiagnostics: [],
      totalInputTokens: 0,
      totalOutputTokens: 0,
      runStartTime: 0,
      totalTokensUsed: 0,
      totalToolCallCount: 0,
    } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    persistentSystemContext: [],
  } as unknown as RuntimeContext;

  const contextAssembly = new ContextAssembly(ctx);
  const runFinalizer = {
    finalizeRun: vi.fn(),
    checkAndEmitBudgetStatus: vi.fn().mockReturnValue(false),
    emitTaskProgress: vi.fn(),
    emitTaskComplete: vi.fn(),
    tryParseTodosFromResponse: vi.fn(),
  } as unknown as Parameters<ConversationRuntime['setModules']>[2];
  contextAssembly.setModules(runFinalizer as unknown as Parameters<ContextAssembly['setModules']>[0]);

  const runtime = new ConversationRuntime(ctx);
  runtime.setModules(
    {
      resetRepairGate: vi.fn(),
      consecutiveErrors: 0,
      executeToolCalls: vi.fn(),
      executeSingleTool: vi.fn(),
    } as unknown as Parameters<ConversationRuntime['setModules']>[0],
    contextAssembly,
    runFinalizer,
    { learn: vi.fn() } as unknown as Parameters<ConversationRuntime['setModules']>[3],
  );

  return runtime.run(userMessage).then(() => ({
    ctx,
    capturedTools,
    capturedMessages,
    toolNames: capturedTools.map((tool) => tool.name),
  }));
}

beforeEach(() => {
  resetToolSearchService();
  routeLog.info.mockClear();
  routeLog.warn.mockClear();
  routeLog.error.mockClear();
  routeLog.debug.mockClear();
});

describe('ConversationRuntime.run duty-first expert routing', () => {
  it('routes the original duty-first expert request through ordinary chat', async () => {
    const { ctx, toolNames, capturedMessages } = await runOrdinaryChatTurn(ORIGINAL_DUTY_FIRST_REQUEST);

    expect(ctx.turn.activeSkillInvocation?.skillName).toBe('create-role');
    expect(ctx.turn.skillToolBoundary).toMatchObject({
      skillName: 'create-role',
      strict: true,
    });
    expect(ctx.turn.skillToolBoundary?.allowedTools).toContain('propose_role');
    expect(ctx.turn.skillToolBoundary?.allowedTools).not.toContain('schedule_task');

    expect(toolNames).toContain('propose_role');
    expect(toolNames).not.toContain('schedule_task');

    expect(routeLog.info).toHaveBeenCalledWith(
      '[AgentLoop] Natural-language create-role route fired',
      {
        matchedText: ORIGINAL_DUTY_FIRST_REQUEST,
        resolvedSkill: 'create-role',
      },
    );

    const serializedMessages = capturedMessages
      .map((msg) => (typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)))
      .join('\n');
    expect(serializedMessages).toContain(ORIGINAL_DUTY_FIRST_REQUEST);
  });

  it('keeps explicit scheduled-task request outside create-role with normal scheduling tool surface', async () => {
    const { ctx, toolNames } = await runOrdinaryChatTurn(EXPLICIT_SCHEDULE_CONTROL);

    expect(ctx.turn.activeSkillInvocation).toBeUndefined();
    expect(ctx.turn.skillToolBoundary).toBeUndefined();
    expect(toolNames).toContain('schedule_task');
    expect(toolNames).not.toContain('propose_role');
    expect(routeLog.info).not.toHaveBeenCalledWith(
      '[AgentLoop] Natural-language create-role route fired',
      expect.anything(),
    );
  });

  it.each([
    '帮我创建一个日程管家专家，负责看日历和提醒',
    'Create an expert that checks my calendar every morning and tells me what is coming up',
  ])('continues routing existing short Chinese and English expert requests: %s', async (prompt) => {
    const { ctx, toolNames } = await runOrdinaryChatTurn(prompt);

    expect(ctx.turn.activeSkillInvocation?.skillName).toBe('create-role');
    expect(ctx.turn.skillToolBoundary).toMatchObject({ skillName: 'create-role', strict: true });
    expect(toolNames).toContain('propose_role');
    expect(toolNames).not.toContain('schedule_task');
  });

  it.each([
    '不要帮我建一个每天早上看日历、告诉我今天安排的专家',
    '帮我建一个每天早上看日历、告诉我今天安排的专家介绍页面',
  ])('keeps negated duty-first and long expert-introduction-page requests outside create-role: %s', async (prompt) => {
    const { ctx, toolNames } = await runOrdinaryChatTurn(prompt);

    expect(ctx.turn.activeSkillInvocation).toBeUndefined();
    expect(ctx.turn.skillToolBoundary).toBeUndefined();
    expect(toolNames).not.toContain('propose_role');
  });
});
