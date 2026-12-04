import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { AntiPatternDetector } from '../../../src/host/agent/antiPattern/detector';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import type { ToolCall } from '../../../src/shared/contract';
import { CompressionPipeline } from '../../../src/host/context/compressionPipeline';
import { CompressionState } from '../../../src/host/context/compressionState';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { buildContextTranscriptEntries } from '../../../src/host/agent/runtime/contextAssembly/transcriptProjection';
import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { createLogger } from '../../../src/host/services/infra/logger';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../src/host/services/core/database/migrations';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { recordCuaResult, resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';
import { PermissionRequestReason } from '../../../src/shared/contract/permission';

vi.unmock('better-sqlite3');

vi.mock('../../../src/host/services', () => ({
  getConfigService: vi.fn(),
  getAuthService: vi.fn(),
  getBudgetService: vi.fn(),
  getSessionManager: vi.fn(),
  getLangfuseService: () => ({ startNestedSpan: vi.fn(), endSpan: vi.fn() }),
  BudgetAlertLevel: {},
}));

vi.mock('../../../src/host/context/contextEventLedger', () => ({
  getContextEventLedger: () => ({ upsertEvents: vi.fn() }),
}));

vi.mock('../../../src/host/services/citation/citationService', () => ({
  getCitationService: () => ({ extractAndStore: vi.fn().mockReturnValue([]) }),
}));

vi.mock('../../../src/host/services/git/fileWatcherService', () => ({
  getFileWatcherService: () => ({
    getRecentExternalChanges: vi.fn().mockReturnValue([]),
    markAsAgentModified: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/git/gitStatusService', () => ({
  getGitStatusService: () => ({ onPostToolUse: vi.fn() }),
}));

const driver = vi.hoisted(() => ({ execute: vi.fn(), callTool: vi.fn() }));
const ROOT = '/tmp/cua-handback-test';
const SESSION_ID = 'cua-handback-session';
const CLICK: ToolCall = {
  id: 'pay-click',
  name: 'mcp__cua-driver__click',
  arguments: { pid: 4321, window_id: 7, element_index: 5 },
};

vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: () => ({
      name: CLICK.name,
      description: 'Click an element in a window',
      inputSchema: { type: 'object', properties: {}, required: [] },
      requiresPermission: true,
      permissionLevel: 'execute',
      readOnly: false,
    }),
    execute: driver.execute,
  }),
}));

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    callTool: driver.callTool,
    getToolAnnotationsMap: () => new Map(),
    getToolDefinitions: () => [],
  }),
}));

function makeRuntimeContext(
  toolExecutor: ToolExecutor,
  persistMessage?: RuntimeContext['persistMessage'],
): RuntimeContext {
  return {
    systemPrompt: '',
    modelConfig: { provider: 'openai', model: 'gpt-test' } as never,
    toolExecutor,
    messages: [],
    onEvent: vi.fn(),
    modelRouter: {} as never,
    maxIterations: 10,
    workingDirectory: ROOT,
    isDefaultWorkingDirectory: false,
    sessionId: SESSION_ID,
    persistMessage,
    persistLongTermMemory: true,
    includeRecentConversations: true,
    circuitBreaker: {
      recordFailure: vi.fn().mockReturnValue(false),
      recordSuccess: vi.fn(),
      generateWarningMessage: vi.fn(),
      generateUserErrorMessage: vi.fn(),
    } as never,
    antiPatternDetector: new AntiPatternDetector(),
    goalTracker: { recordAction: vi.fn() } as never,
    nudgeManager: {
      trackModifiedFile: vi.fn(),
      checkProgressState: vi.fn(),
      checkPostForceExecute: vi.fn(),
    } as never,
    hookMessageBuffer: {} as never,
    messageHistoryCompressor: {} as never,
    autoCompressor: {} as never,
    compressionPipeline: {} as never,
    telemetryAdapter: {
      onTurnStart: vi.fn(),
      onModelCall: vi.fn(),
      onToolCallStart: vi.fn(),
      onToolCallEnd: vi.fn(),
      onTurnEnd: vi.fn(),
    },
    turnTrace: {
      setTurn: vi.fn(),
      record: vi.fn(),
      flush: vi.fn(),
      getEvents: vi.fn().mockReturnValue([]),
    } as never,
    turn: TurnState.forTest({
      currentIterationSpanId: 'iteration-1',
      currentTurnId: 'turn-1',
      turnStartTime: Date.now(),
      effortLevel: 'medium' as never,
    }),
    autoApprovePlan: false,
    enableHooks: true,
    maxStopHookRetries: 0,
    maxToolCallRetries: 0,
    enableToolDeferredLoading: false,
    maxMode: false,
    maxModeCandidates: 1,
    maxStructuredOutputRetries: 0,
    stepByStepMode: false,
    turnQualityState: {},
    goalEvidenceState: { bounces: 0 },
    control: ControlState.forTest({} as never),
    budgetScope: 'foreground',
    consecutiveErrors: 0,
    stats: RunStatsState.forTest({
      traceId: 'trace-1',
      totalInputTokens: 0,
      totalOutputTokens: 0,
      runStartTime: Date.now(),
      totalTokensUsed: 0,
      totalToolCallCount: 0,
    } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    MAX_CONSECUTIVE_COMPACTS: 3,
    contextHealth: ContextHealthState.forTest({ persistentSystemContext: [] } as never),
    artifact: ArtifactState.forTest(),
    enableDeliveryCritic: false,
  };
}

describe('CUA sensitive click hand-back tool result', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getProtocolRegistry();
    resetPermissionModeManager();
    resetCuaNarrationCacheForTest();
    // Same driver response shape used by toolExecutor.cuaSensitiveButton.test.ts.
    driver.callTool.mockResolvedValue({
      success: true,
      output: '✅ Found 1 app(s): 1 running, 0 installed-not-running.\n- Shop (pid 4321) [com.example.shop]',
      metadata: { mcpStructuredContent: { apps: [{ pid: 4321, name: 'Shop', bundle_id: 'com.example.shop' }] } },
    });
    recordCuaResult('get_window_state', { pid: 4321, window_id: 7 }, [
      'window_id=7 pid=4321 size=430x222 elements=2',
      '',
      '- [0] AXWindow "Cart"',
      '  - [5] AXButton "Pay now" [actions=[press]]',
    ].join('\n'));
  });

  function setup(persistMessage?: RuntimeContext['persistMessage']) {
    const requestPermission = vi.fn().mockResolvedValue(true);
    const executor = new ToolExecutor({ requestPermission, workingDirectory: ROOT });
    const ctx = makeRuntimeContext(executor, persistMessage);
    const assembly = new ContextAssembly(ctx);
    vi.spyOn(assembly, 'flushHookMessageBuffer').mockImplementation(() => {});
    vi.spyOn(assembly, 'updateContextHealth').mockImplementation(() => {});
    vi.spyOn(assembly, 'checkAndAutoCompress').mockResolvedValue(undefined);
    vi.spyOn(assembly, 'maybeInjectThinking').mockResolvedValue(undefined);
    const finalizer = new RunFinalizer(ctx);
    const engine = new ToolExecutionEngine(ctx);
    engine.setModules(
      assembly,
      finalizer,
      { setPlanMode: vi.fn(), isPlanMode: vi.fn(() => false) } as never,
    );

    return { ctx, engine, assembly, finalizer, requestPermission };
  }

  it('tells the model that the user completed the click by hand', async () => {
    const { engine, requestPermission } = setup();
    const [result] = await engine.executeToolsWithHooks([CLICK]);
    expect(requestPermission).toHaveBeenCalledWith(expect.objectContaining({
      forceConfirm: true,
      reasonCode: PermissionRequestReason.SensitiveStepHandback,
    }));
    expect(driver.execute).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      toolCallId: CLICK.id,
      success: true,
      metadata: { code: 'SENSITIVE_STEP_HANDBACK', outcome: 'done_by_user', executionStarted: false },
    });
    expect(result.output).toContain('I did NOT perform this step');
    expect(result.output).toContain('The user completed "Pay now" (payment) by hand');
  });

  it('stores the hand-back output in SQLite and replays it from the loaded tool message', async () => {
    const db = new Database(':memory:');
    try {
      const logger = createLogger('CuaHandbackTest');
      applySchema(db, logger);
      applySessionsMigrations(db, logger);
      const sessions = new SessionRepository(db);
      const { ctx, engine, assembly, finalizer } = setup(async (message) => {
        sessions.addMessage(SESSION_ID, message);
      });
      sessions.createSession({
        id: ctx.sessionId,
        title: 'CUA hand-back',
        modelConfig: ctx.modelConfig,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
      const processor = new MessageProcessor(ctx, assembly, finalizer, engine);
      await processor.handleToolResponse(
        { type: 'tool_use', content: '', toolCalls: [CLICK] },
        false, 1, { endSpan: vi.fn() },
      );

      const loaded = sessions.getMessages(ctx.sessionId);
      const [toolMessage] = loaded.filter((message) => message.role === 'tool');
      const output = toolMessage?.toolResults?.[0]?.output;
      expect(output).toContain('I did NOT perform this step');
      expect(output).toContain('The user completed "Pay now" (payment) by hand');
      expect(ctx.messages.find((message) => message.role === 'tool')?.toolResults?.[0]?.output).toBe(output);
      const projectionContext: Pick<ContextAssemblyCtx, 'runtime' | 'getBudgetedPersistentSystemContext'> = {
        runtime: ctx,
        getBudgetedPersistentSystemContext: () => [],
      };
      const transcript = buildContextTranscriptEntries(projectionContext as unknown as ContextAssemblyCtx, loaded);
      const { apiView } = await new CompressionPipeline().evaluate(transcript, new CompressionState(), {
        maxTokens: 8_192,
        currentTurnIndex: 0,
        isMainThread: true,
        cacheHot: true,
        idleMinutes: 0,
        enableSnip: true,
        enableMicrocompact: true,
        enableContextCollapse: true,
      });
      expect(apiView).toContainEqual(expect.objectContaining({
        role: 'tool',
        toolCallId: CLICK.id,
        content: output,
      }));
    } finally {
      db.close();
    }
  });
});
