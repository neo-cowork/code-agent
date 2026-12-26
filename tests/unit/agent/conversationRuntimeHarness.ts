import { vi, beforeEach } from 'vitest';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { ToolResult } from '../../../src/shared/contract';

const activityMocks = vi.hoisted(() => ({
  getCurrentActivityContext: vi.fn(),
  formatActivityPromptContext: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../src/host/mcp/logCollector', () => ({
  logCollector: {
    agent: vi.fn(),
    tool: vi.fn(),
    addLog: vi.fn(),
    browser: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  },
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: vi.fn().mockReturnValue('mock-key') }),
  getAuthService: () => ({}),
  getLangfuseService: () => ({
    startTrace: vi.fn(),
    logEvent: vi.fn(),
    endTrace: vi.fn(),
    startSpan: vi.fn().mockReturnValue('span-1'),
    endSpan: vi.fn(),
  }),
  getBudgetService: () => ({
    checkBudget: vi.fn().mockReturnValue({ exceeded: false }),
    recordUsage: vi.fn(),
  }),
  BudgetAlertLevel: { NONE: 'none', WARNING: 'warning', CRITICAL: 'critical' },
  getSessionManager: () => ({
    getTodos: vi.fn().mockResolvedValue([]),
    saveTodos: vi.fn(),
  }),
}));

vi.mock('../../../src/host/planning/taskComplexityAnalyzer', () => ({
  taskComplexityAnalyzer: {
    analyze: vi.fn().mockReturnValue({ complexity: 'simple', confidence: 0.8, reasons: [], targetFiles: [] }),
    generateComplexityHint: vi.fn().mockReturnValue(''),
  },
}));

vi.mock('../../../src/host/planning/taskOrchestrator', () => ({
  getTaskOrchestrator: () => ({
    judge: vi.fn().mockResolvedValue({ shouldParallel: false, confidence: 0.5 }),
    generateParallelHint: vi.fn().mockReturnValue(''),
  }),
}));

vi.mock('../../../src/host/services/cloud/featureFlagService', () => ({
  getMaxIterations: vi.fn().mockReturnValue(25),
}));

vi.mock('../../../src/host/hooks', () => ({
  HookManager: class MockHookManager {
    initialize = vi.fn();
    triggerUserPromptSubmit = vi.fn().mockResolvedValue({ shouldProceed: true });
    triggerSessionStart = vi.fn().mockResolvedValue({});
  },
  createHookManager: vi.fn().mockReturnValue({
    initialize: vi.fn(),
    triggerUserPromptSubmit: vi.fn().mockResolvedValue({ shouldProceed: true }),
    triggerSessionStart: vi.fn().mockResolvedValue({}),
  }),
}));

vi.mock('../../../src/host/agent/sessionRecovery', () => ({
  getSessionRecoveryService: () => ({
    checkPreviousSession: vi.fn().mockResolvedValue(null),
    saveSessionState: vi.fn(),
  }),
}));

vi.mock('../../../src/host/utils/seedMemoryInjector', () => ({
  buildPackedManualPreferences: vi.fn().mockResolvedValue(null),
  buildPackedSeedMemory: vi.fn().mockResolvedValue(null),
  buildPackedUserDirectives: vi.fn().mockResolvedValue(null),
  buildSeedMemoryBlock: vi.fn().mockReturnValue(null),
}));

vi.mock('../../../src/host/services/activity/activityContextProvider', () => ({
  getCurrentActivityContext: activityMocks.getCurrentActivityContext,
}));

vi.mock('../../../src/host/services/activity/activityPromptFormatter', () => ({
  formatActivityPromptContext: activityMocks.formatActivityPromptContext,
}));

vi.mock('../../../src/host/memory/desktopActivityUnderstandingService', () => ({
  getDesktopActivityUnderstandingService: () => ({
    ensureFreshData: vi.fn(),
    listTodoItems: vi.fn().mockReturnValue([]),
  }),
}));

vi.mock('../../../src/host/memory/continuousLearningService', () => ({
  getContinuousLearningService: vi.fn(),
}));

vi.mock('../../../src/host/services/toolSearch', () => ({
  getToolSearchService: () => ({ beginRound: vi.fn() }),
}));

vi.mock('../../../src/host/services/skills/skillInvocationResolver', () => ({
  resolveSkillInvocation: vi.fn().mockResolvedValue(null),
  buildSkillInvocationContext: vi.fn(),
}));

vi.mock('../../../src/host/lightMemory/recentConversations', () => ({
  buildRecentConversationsBlock: vi.fn().mockResolvedValue(null),
}));

import { ConversationRuntime } from '../../../src/host/agent/runtime/conversationRuntime';
export function createMockContext(overrides: Partial<RuntimeContext> = {}): RuntimeContext {
  return {
    systemPrompt: 'You are an AI assistant.',
    modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
    toolRegistry: { getTools: vi.fn().mockReturnValue([]), getTool: vi.fn() } as any,
    toolExecutor: { execute: vi.fn() } as any,
    messages: [],
    onEvent: vi.fn(),
    modelRouter: {} as any,
    maxIterations: 25,
    workingDirectory: '/tmp/planexit-k1-test',
    isDefaultWorkingDirectory: true,
    sessionId: 'planexit-session-1',
    userId: 'test-user',
    runId: 'run-e2e-1',
    circuitBreaker: {
      isTripped: vi.fn().mockReturnValue(false),
      recordSuccess: vi.fn(),
      recordFailure: vi.fn(),
      reset: vi.fn(),
    } as any,
    antiPatternDetector: {
      detect: vi.fn().mockReturnValue([]),
      reset: vi.fn(),
      detectFailedToolCallPattern: vi.fn().mockReturnValue(null),
      // allowlist 门判定只读 Bash 用（与 planExitFallback.test.ts 同款判据）
      isReadOnlyShellCommand: (command: string) => /^(grep|ls|cat)\b/.test(command),
    } as any,
    goalTracker: { initialize: vi.fn(), shouldInject: vi.fn().mockReturnValue(false), buildInjection: vi.fn().mockReturnValue(''), recordAction: vi.fn(), getGoal: vi.fn().mockReturnValue(''), getGoalCheckpoint: vi.fn().mockReturnValue(null) } as any,
    nudgeManager: {
      runNudgeChecks: vi.fn().mockReturnValue(false),
      runOutputValidation: vi.fn().mockReturnValue(false),
      getModifiedFiles: vi.fn().mockReturnValue(new Set<string>()),
      check: vi.fn().mockReturnValue(null),
      checkProgressState: vi.fn().mockReturnValue(null),
    } as any,
    hookMessageBuffer: { append: vi.fn(), flush: vi.fn().mockReturnValue([]) } as any,
    messageHistoryCompressor: { compress: vi.fn() } as any,
    autoCompressor: { compress: vi.fn() } as any,
    control: ControlState.forTest(),
    autoApprovePlan: false,
    enableHooks: false,
    maxStopHookRetries: 3,
    maxToolCallRetries: 3,
    enableToolDeferredLoading: false,
    maxStructuredOutputRetries: 3,
    stepByStepMode: false,
    turnTrace: {
      setTurn: vi.fn(),
      record: vi.fn(),
      flush: vi.fn(),
      getEvents: vi.fn().mockReturnValue([]),
    } as any,
    turnQualityState: {},
    goalEvidenceState: { bounces: 0 },
    turn: TurnState.forTest({
      isSimpleTaskMode: true,
      effortLevel: 'normal' as never,
      currentTurnId: 'turn-1',
      currentIterationSpanId: 'iteration-1',
      researchModeActive: false,
      toolsUsedInTurn: [],
    } as never),
    consecutiveErrors: 0,
    artifact: ArtifactState.forTest(),
    stats: RunStatsState.forTest({ pendingRuntimeDiagnostics: [], totalInputTokens: 0, totalOutputTokens: 0, runStartTime: 0, totalTokensUsed: 0, totalToolCallCount: 0 } as never),
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'hash-1' } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    persistentSystemContext: [],
    telemetryAdapter: { onTurnStart: vi.fn(), onTurnEnd: vi.fn(), onModelCall: vi.fn() },
    ...overrides,
  } as RuntimeContext;
}

export function createMockModules(ctx: RuntimeContext) {
  return {
    toolEngine: {
      resetRepairGate: vi.fn(),
      consecutiveErrors: 0,
      noProgressStopped: false,
      executeToolCalls: vi.fn(),
      executeSingleTool: vi.fn(),
      executeToolsWithHooks: vi.fn().mockResolvedValue([] as ToolResult[]),
      runtimeControl: { isPlanMode: () => false, setPlanMode: vi.fn() },
    } as any,
    contextAssembly: {
      inference: vi.fn().mockResolvedValue({ type: 'text', content: '占位' } as ModelResponse),
      injectSystemMessage: vi.fn<(content: string, source?: string) => void>(),
      injectResearchModePrompt: vi.fn(),
      pushPersistentSystemContext: vi.fn(),
      checkAndAutoCompress: vi.fn(),
      addAndPersistMessage: vi.fn(async (message: any) => { ctx.messages.push(message); }),
      generateId: vi.fn().mockReturnValue('generated-msg-id'),
      stripInternalFormatMimicry: vi.fn((content: string) => content),
      updateContextHealth: vi.fn(),
      flushHookMessageBuffer: vi.fn(),
      maybeInjectThinking: vi.fn(),
    } as any,
    runFinalizer: {
      finalizeRun: vi.fn(),
      checkAndEmitBudgetStatus: vi.fn().mockReturnValue(false),
      emitTaskProgress: vi.fn(),
      emitTaskComplete: vi.fn(),
      emitTaskStats: vi.fn(),
      tryParseTodosFromResponse: vi.fn(),
      autoAdvanceTodos: vi.fn(),
      processSkillActivation: vi.fn(),
    } as any,
    learningPipeline: { learn: vi.fn() } as any,
  };
}

export function buildRuntime(planMode: boolean, ctxOverrides: Partial<RuntimeContext> = {}) {
  const ctx = createMockContext(ctxOverrides);
  const modules = createMockModules(ctx);
  const runtime = new ConversationRuntime(ctx);
  runtime.setModules(modules.toolEngine, modules.contextAssembly, modules.runFinalizer, modules.learningPipeline);
  if (planMode) runtime.setPlanMode(true);
  modules.toolEngine.runtimeControl = { isPlanMode: () => runtime.isPlanMode(), setPlanMode: (a: boolean) => runtime.setPlanMode(a) };
  return { ctx, modules, runtime };
}

beforeEach(() => {
  vi.clearAllMocks();
  activityMocks.getCurrentActivityContext.mockResolvedValue({
    generatedAtMs: 1_800_000,
    maxChars: 1_000,
    tokenBudgetHint: { maxChars: 1_000, targetTokens: 250 },
    sources: [],
    evidenceRefs: [],
  });
  activityMocks.formatActivityPromptContext.mockReturnValue({
    mode: 'legacySeparate',
    screenMemoryBlock: 'screen context',
    desktopActivityBlock: 'desktop activity',
  });
});
