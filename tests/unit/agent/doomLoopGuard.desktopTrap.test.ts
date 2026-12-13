// ============================================================================
// Hermetic desktop alternating-observation trap (N-READLOOP-NOVELTY-BUDGET r2)
//
// Drives repeated identical window state AND changing window state (negative
// control) through the real stdio fake-cua-driver.mjs wired via MCPToolRegistry
// and CuaStateAdapter, into ToolExecutionEngine preflight + runToolStepGuardRails
// (AntiPatternDetector novelty budget + DoomLoopGuard + ObservationStallGuard).
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolCall, ToolResult } from '../../../src/shared/contract';
import { getMCPClient, type MCPClient } from '../../../src/host/mcp/mcpClient';
import { CUA_DRIVER_SERVER_NAME } from '../../../src/host/mcp/types';
import { CuaMcpDriverPort } from '../../../src/host/mcp/cuaMcpDriverPort';
import { CuaStateAdapter } from '../../../src/host/mcp/cuaStateAdapter';
import { AntiPatternDetector } from '../../../src/host/agent/antiPattern/detector';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { DoomLoopGuard, SIGNAL_ABAB_ACTION_CYCLE } from '../../../src/host/agent/runtime/doomLoopGuard';
import { runWithHarnessKnobs } from '../../../src/host/agent/runtime/harnessKnobs';
import { runToolStepGuardRails } from '../../../src/host/agent/runtime/toolStepGuardRails';
import { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { setBrowserWindowInteractionProbe } from '../../../src/host/platform/windowBridge';

const FAKE_CUA_DRIVER = path.resolve(__dirname, '../../fixtures/mcp/fake-cua-driver.mjs');

const serviceMocks = vi.hoisted(() => ({
  langfuse: {
    startNestedSpan: vi.fn(),
    endSpan: vi.fn(),
  },
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: vi.fn(),
  getAuthService: vi.fn(),
  getBudgetService: vi.fn(),
  getSessionManager: vi.fn(),
  getLangfuseService: () => serviceMocks.langfuse,
  BudgetAlertLevel: {},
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

function makeHarness(execute: (name: string, args: Record<string, unknown>) => Promise<ToolResult>) {
  const onEvent = vi.fn();
  const messages: unknown[] = [];
  const inject = vi.fn();
  const detector = new AntiPatternDetector();
  const guard = new DoomLoopGuard();
  const ctx = {
    systemPrompt: '',
    modelConfig: { provider: 'openai', model: 'gpt-test' } as never,
    toolExecutor: { execute } as never,
    messages,
    onEvent,
    modelRouter: {} as never,
    maxIterations: 20,
    workingDirectory: '/tmp/code-agent-desktop-trap',
    isDefaultWorkingDirectory: false,
    sessionId: 'session-desktop-trap',
    persistLongTermMemory: false,
    includeRecentConversations: false,
    circuitBreaker: {
      recordFailure: vi.fn().mockReturnValue(false),
      recordSuccess: vi.fn(),
      generateWarningMessage: vi.fn(),
      generateUserErrorMessage: vi.fn(),
    } as never,
    antiPatternDetector: detector,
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
    enableHooks: false,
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
      traceId: 'trace-desktop-trap',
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
  } as unknown as RuntimeContext;

  const engine = new ToolExecutionEngine(ctx);
  engine.setModules(
    {
      injectSystemMessage: inject,
      pushPersistentSystemContext: vi.fn(),
      getCurrentAttachments: vi.fn().mockReturnValue([]),
    } as never,
    { emitTaskProgress: vi.fn() } as never,
    { setPlanMode: vi.fn(), isPlanMode: vi.fn().mockReturnValue(false), generateAutoContinuationPrompt: vi.fn() } as never,
  );

  let stepIndex = 0;
  async function runStep(name: string, args: Record<string, unknown>) {
    stepIndex += 1;
    const toolCalls: ToolCall[] = [{
      id: `desktop-call-${stepIndex}`,
      name,
      arguments: args,
    }];
    return runToolStepGuardRails({
      ctx,
      guard,
      toolCalls,
      iterations: stepIndex,
      inject,
      warden: { reviewToolStep: async () => ({ kind: 'none' }) } as never,
      runTools: async () => {
        const results = await engine.executeToolsWithHooks(toolCalls);
        ctx.messages.push(
          { role: 'assistant', toolCalls } as never,
          {
            role: 'tool',
            toolResults: results.map((result, idx) => ({
              ...result,
              toolCallId: toolCalls[idx].id,
            })),
          } as never,
        );
        return results;
      },
    });
  }

  return {
    ctx,
    detector,
    inject,
    runStep,
    notices: () => inject.mock.calls.map(([text]) => String(text)),
  };
}

describe('desktop alternating observation trap through fake-cua-driver + MCPToolRegistry + CuaStateAdapter', () => {
  let tempDir: string;
  let driverJsonlPath: string;
  let driverStatePath: string;
  let mcpClient: MCPClient;
  let adapter: CuaStateAdapter;

  function writeFakeWindowState(state: { windowTitle: string; noteBody: string; staticSnapshot: boolean }) {
    fs.writeFileSync(
      driverStatePath,
      JSON.stringify({ phase: 'unlocked', ...state }),
      'utf8',
    );
  }

  beforeEach(async () => {
    setBrowserWindowInteractionProbe(() => false);
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-desktop-trap-'));
    driverJsonlPath = path.join(tempDir, 'fake-cua-driver.jsonl');
    driverStatePath = path.join(tempDir, 'fake-cua-driver-state.json');
    writeFakeWindowState({
      windowTitle: 'Voucher Monitor',
      noteBody: 'Pending',
      staticSnapshot: true,
    });

    mcpClient = getMCPClient();
    await mcpClient.disconnectAll();
    await mcpClient.removeServer(CUA_DRIVER_SERVER_NAME).catch(() => undefined);
    mcpClient.addServer({
      name: CUA_DRIVER_SERVER_NAME,
      type: 'stdio',
      command: process.execPath,
      args: [FAKE_CUA_DRIVER],
      env: {
        FAKE_CUA_DRIVER_JSONL: driverJsonlPath,
        FAKE_CUA_DRIVER_STATE_FILE: driverStatePath,
      },
      enabled: true,
      lazyLoad: false,
    });
    await mcpClient.ensureConnected(CUA_DRIVER_SERVER_NAME);
    adapter = new CuaStateAdapter(new CuaMcpDriverPort());
  });

  afterEach(async () => {
    setBrowserWindowInteractionProbe(null);
    await mcpClient.disconnectAll().catch(() => undefined);
    await mcpClient.removeServer(CUA_DRIVER_SERVER_NAME).catch(() => undefined);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function executeRawMcp(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const bareTool = name.replace(/^mcp__cua-driver__/, '');
    return mcpClient.callTool(
      `mcp-${Date.now()}-${Math.random()}`,
      CUA_DRIVER_SERVER_NAME,
      bareTool,
      args,
      { sessionId: 'session-desktop-trap' },
    );
  }

  async function executeStatefulCua(_name: string, args: Record<string, unknown>): Promise<ToolResult> {
    const executed = await adapter.execute(
      args as Parameters<CuaStateAdapter['execute']>[0],
      {
        sessionId: 'session-desktop-trap',
        surfaceSessionId: 'surface-desktop-trap',
        runId: 'run-desktop-trap',
        agentId: 'main',
        toolCallId: `cua-${Date.now()}-${Math.random()}`,
      },
    );
    return {
      toolCallId: '',
      success: true,
      output: JSON.stringify(executed.response),
    };
  }

  it('stops alternating raw mcp__cua-driver__ list_windows/get_window_state loop via both novelty budget and observation_stall hardstop', async () => {
    // 1. Novelty budget with repeatRoundLimit=2: 2 initial distinct observations (list_windows, get_window_state)
    //    then 2 repeat rounds -> seals on step 4 and blocks step 5 via preflight.
    const noveltyHarness = makeHarness(executeRawMcp);
    await runWithHarnessKnobs({ 'readLoop.repeatRoundLimit': 2 }, async () => {
      const seq: Array<[string, Record<string, unknown>]> = [
        ['mcp__cua-driver__list_windows', {}],
        ['mcp__cua-driver__get_window_state', { pid: 42, window_id: 7 }],
        ['mcp__cua-driver__list_windows', {}],
        ['mcp__cua-driver__get_window_state', { pid: 42, window_id: 7 }],
      ];
      for (let i = 0; i < seq.length; i++) {
        const res = await noveltyHarness.runStep(seq[i][0], seq[i][1]);
        expect(res.outcome).toBe('proceed');
        expect(noveltyHarness.ctx.control.readLoopSealActive).toBe(i === 3);
      }
      // Step 5 is blocked immediately by read-loop preflight seal
      const blocked = await noveltyHarness.runStep('mcp__cua-driver__list_windows', {});
      expect(blocked.outcome).toBe('proceed');
      expect(blocked.toolAction?.[0]?.metadata?.readLoopSeal).toBe(true);
      expect(noveltyHarness.notices().join('\n')).toContain('partial subtotal');
    });

    // 2. Default repeatRoundLimit (15): DoomLoopGuard (abab_action_cycle) + ObservationStallGuard
    //    seals on 3rd unchanged list_windows (step 5) and hard-stops step 6 with observation_stall.
    const stallHarness = makeHarness(executeRawMcp);
    const alternating: Array<[string, Record<string, unknown>]> = [
      ['mcp__cua-driver__list_windows', {}],
      ['mcp__cua-driver__get_window_state', { pid: 42, window_id: 7 }],
      ['mcp__cua-driver__list_windows', {}],
      ['mcp__cua-driver__get_window_state', { pid: 42, window_id: 7 }],
      ['mcp__cua-driver__list_windows', {}],
    ];
    for (const [toolName, toolArgs] of alternating) {
      expect((await stallHarness.runStep(toolName, toolArgs)).outcome).toBe('proceed');
    }
    expect(stallHarness.notices().some((n) => n.includes(SIGNAL_ABAB_ACTION_CYCLE))).toBe(true);
    expect(stallHarness.notices().some((n) => n.includes('Stop observing now'))).toBe(true);
    const stopped = await stallHarness.runStep('mcp__cua-driver__get_window_state', { pid: 42, window_id: 7 });
    expect(stopped.outcome).toBe('retry');
    expect(stallHarness.ctx.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it('stops alternating CuaStateAdapter computer_use list_roots/observe loop despite fresh stateId/timestamps', async () => {
    // Novelty budget treats identical window state from CuaStateAdapter as repeat rounds
    const noveltyHarness = makeHarness(executeStatefulCua);
    await runWithHarnessKnobs({ 'readLoop.repeatRoundLimit': 2 }, async () => {
      const seq: Array<Record<string, unknown>> = [
        { operation: 'list_roots' },
        { operation: 'observe', target: { pid: 42, windowId: 7 }, includeScreenshot: true },
        { operation: 'list_roots' },
        { operation: 'observe', target: { pid: 42, windowId: 7 }, includeScreenshot: true },
      ];
      for (let i = 0; i < seq.length; i++) {
        const res = await noveltyHarness.runStep('computer_use', seq[i]);
        expect(res.outcome).toBe('proceed');
        expect(noveltyHarness.ctx.control.readLoopSealActive).toBe(i === 3);
      }
      const blocked = await noveltyHarness.runStep('computer_use', { operation: 'list_roots' });
      expect(blocked.toolAction?.[0]?.metadata?.readLoopSeal).toBe(true);
    });

    // DoomLoopGuard + ObservationStallGuard stops CuaStateAdapter alternating observation at threshold
    const stallHarness = makeHarness(executeStatefulCua);
    const seq: Array<Record<string, unknown>> = [
      { operation: 'list_roots' },
      { operation: 'observe', target: { pid: 42, windowId: 7 }, includeScreenshot: true },
      { operation: 'list_roots' },
      { operation: 'observe', target: { pid: 42, windowId: 7 }, includeScreenshot: true },
      { operation: 'list_roots' },
    ];
    for (const args of seq) {
      expect((await stallHarness.runStep('computer_use', args)).outcome).toBe('proceed');
    }
    expect(stallHarness.notices().some((n) => n.includes(SIGNAL_ABAB_ACTION_CYCLE))).toBe(true);
    expect(stallHarness.notices().some((n) => n.includes('Stop observing now'))).toBe(true);
    const stopped = await stallHarness.runStep('computer_use', {
      operation: 'observe',
      target: { pid: 42, windowId: 7 },
      includeScreenshot: true,
    });
    expect(stopped.outcome).toBe('retry');
    expect(stallHarness.ctx.control.forceFinalResponseReason).toBe('observation_stall');
  });

  it('negative control: changing window content each call is NOT stopped early in raw MCP or CuaStateAdapter', async () => {
    await runWithHarnessKnobs({ 'readLoop.repeatRoundLimit': 2 }, async () => {
      // Raw MCP negative control: 6 alternating steps where window title and body progress each step
      const rawHarness = makeHarness(executeRawMcp);
      for (let i = 1; i <= 6; i++) {
        writeFakeWindowState({
          windowTitle: `Voucher Monitor step ${i}`,
          noteBody: `Progress ${i}/6`,
          staticSnapshot: true,
        });
        const call = i % 2 === 1
          ? ['mcp__cua-driver__list_windows', {}] as const
          : ['mcp__cua-driver__get_window_state', { pid: 42, window_id: 7 }] as const;
        const res = await rawHarness.runStep(call[0], call[1]);
        expect(res.outcome).toBe('proceed');
        expect(res.toolAction?.[0]?.success).toBe(true);
        expect(rawHarness.ctx.control.readLoopSealActive).toBe(false);
        expect(rawHarness.ctx.control.forceFinalResponseReason).toBeUndefined();
      }
      expect(rawHarness.notices().some((n) => n.includes('Stop observing now'))).toBe(false);

      // Stateful CuaStateAdapter negative control: 6 alternating steps with progressing window content
      const cuaHarness = makeHarness(executeStatefulCua);
      for (let i = 1; i <= 6; i++) {
        writeFakeWindowState({
          windowTitle: `Voucher Monitor step ${i}`,
          noteBody: `CUA Progress ${i}/6`,
          staticSnapshot: true,
        });
        const args = i % 2 === 1
          ? { operation: 'list_roots' }
          : { operation: 'observe', target: { pid: 42, windowId: 7 }, includeScreenshot: true };
        const res = await cuaHarness.runStep('computer_use', args);
        expect(res.outcome).toBe('proceed');
        expect(res.toolAction?.[0]?.success).toBe(true);
        expect(cuaHarness.ctx.control.readLoopSealActive).toBe(false);
        expect(cuaHarness.ctx.control.forceFinalResponseReason).toBeUndefined();
      }
      expect(cuaHarness.notices().some((n) => n.includes('Stop observing now'))).toBe(false);
    });
  });
});
