// ============================================================================
// N-FIX-MODEL-TURN-STALL-AFTER-CONNECTOR-TOOL-RESULT-FALLBACK：连接器工具结果之后，模型一直流思考、
// 不出正文。旧行为：思考增量算进展，卡住提示永远不出（探针 FI1：277s 内 19 帧 clear、0 帧 hint）。
// 走生产链：真实 AgentLoop.run（只 mock 掉 ConversationRuntime 等运行时模块）自己挂的
// startForegroundStallWatch → 真实 emitAssistantMessageDelta → noteStreamProgress / noteStreamThinking；
// 卡住提示从生产广播口 onRendererPush 收（/api/events 订阅的就是这个 bus）。视图内审批走真实
// OrchestratorPermissionIsland.requestPermission（outsideAgentTurn: true，与 mcpAppToolCall 同形）。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

const runtimeProbe = vi.hoisted(() => ({
  ctx: undefined as RuntimeContext | undefined,
  release: undefined as (() => void) | undefined,
}));

vi.mock('../../../src/host/agent/runtime/conversationRuntime', () => ({
  ConversationRuntime: class {
    constructor(private readonly ctx: RuntimeContext) {}
    setModules(): void {}
    run(): Promise<void> {
      runtimeProbe.ctx = this.ctx;
      return new Promise<void>((resolve) => { runtimeProbe.release = resolve; });
    }
    wasInterrupted(): boolean { return false; }
  },
}));
vi.mock('../../../src/host/agent/runtime/toolExecutionEngine', () => ({
  ToolExecutionEngine: class { setModules(): void {} resetRepairGate(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({
  ContextAssembly: class { setModules(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/runFinalizer', () => ({
  RunFinalizer: class { setModules(): void {} },
}));
vi.mock('../../../src/host/agent/runtime/learningPipeline', () => ({
  LearningPipeline: class {},
}));
vi.mock('../../../src/host/agent/runtime/runtimeStatePersistence', () => ({
  loadPersistedRuntimeState: vi.fn(() => null),
}));
vi.mock('../../../src/host/agent/runtime/scaffoldProfile', () => ({
  resolveScaffoldProfileForModel: vi.fn(() => ({ tier: 'standard', auditNudgeIntervalMultiplier: 1 })),
}));
vi.mock('../../../src/host/agent/runtime/turnCostPersistence', () => ({
  createTurnCostEventHandler: vi.fn(({ onEvent }: { onEvent: (event: unknown) => void }) => onEvent),
}));
vi.mock('../../../src/host/agent/persistentRoleResolution', () => ({
  resolvePersistentRoleId: vi.fn(async () => undefined),
}));
vi.mock('../../../src/host/agent/capabilityGapTurnRecorder', () => ({
  recordCapabilityGapTurn: vi.fn(async () => undefined),
}));
vi.mock('../../../src/host/services/cloud/featureFlagService', () => ({
  getMaxIterations: vi.fn(() => 1),
}));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../src/host/services/skills/comboRecorder', () => ({
  getComboRecorder: () => ({ startRecording: vi.fn(), markTurn: vi.fn() }),
}));
vi.mock('../../../src/host/context/autoCompressor', () => ({
  getAutoCompressor: vi.fn(() => ({})),
}));
vi.mock('../../../src/host/telemetry/telemetryAdapter', () => ({
  createTelemetryAdapter: vi.fn(() => ({})),
}));
vi.mock('../../../src/host/agent/metricsCollector', () => ({
  composeTelemetryAdapters: vi.fn((adapter: unknown) => adapter),
}));

import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { emitAssistantMessageDelta } from '../../../src/host/agent/runtime/contextAssembly/inferenceArtifactRepair';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import { stallClockHeld } from '../../../src/host/agent/stallObserver';
import { onRendererPush } from '../../../src/host/platform/windowBridge';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import type { AppSettings, PermissionRequest } from '../../../src/shared/contract';

const QUESTION = 'What time is it on the server? Convert it to London and New York so I can pick a meeting slot for all three.';

interface StallFrame {
  at: number;
  sessionId?: string;
  level?: string;
  phase?: string;
  detail?: string;
  clear?: boolean;
}

let frames: StallFrame[] = [];
let stopListening: (() => void) | undefined;

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function startTurn(sessionId: string) {
  const loop = new AgentLoop({
    modelConfig: { provider: 'mock', model: 'test-model', apiKey: 'test' },
    toolExecutor: {} as never,
    messages: [{ id: 'user-1', role: 'user', content: QUESTION, timestamp: Date.now() }],
    onEvent: vi.fn(),
    workingDirectory: '/workspace',
    sessionId,
    enableHooks: false,
  });
  const done = loop.run(QUESTION);
  for (let i = 0; i < 50 && !runtimeProbe.ctx; i += 1) await advance(0);
  const ctx = runtimeProbe.ctx;
  if (!ctx) throw new Error('conversation runtime was not entered');
  // emitAssistantMessageDelta 只读 ctx.runtime：用这一轮真实的 RuntimeContext。
  const assembly = { runtime: ctx } as unknown as ContextAssemblyCtx;
  return {
    ctx,
    done,
    reasoning: (text: string) => emitAssistantMessageDelta(assembly, 'reasoning', text),
    content: (text: string) => emitAssistantMessageDelta(assembly, 'content', text),
    finish: async () => {
      runtimeProbe.release?.();
      await advance(0);
      await done;
    },
  };
}

/** 第一次推理想了 3s → 调连接器工具 → 工具跑 4s 多 → 工具结果落地；返回工具结果时刻（故意不落在 5s 拍点上）。 */
async function reachToolResult(turn: Awaited<ReturnType<typeof startTurn>>): Promise<number> {
  for (let i = 0; i < 3; i += 1) {
    turn.reasoning('The user asks for the server time. ');
    await advance(1_000);
  }
  turn.ctx.messages.push({
    id: 'assistant-tool',
    role: 'assistant',
    content: '',
    timestamp: Date.now(),
    toolCalls: [{ id: 'call_clock', name: 'mcp__clock__get-time', arguments: {} }],
  });
  await advance(4_345);
  turn.ctx.messages.push({
    id: 'tool-result',
    role: 'tool',
    content: '2026-12-02T14:00:07.345Z',
    timestamp: Date.now(),
    toolResults: [{ toolCallId: 'call_clock', success: true, output: '2026-12-02T14:00:07.345Z' }],
  });
  return Date.now();
}

/** 工具结果之后只流思考：每 2s 一个思考块，直到 untilMs（相对 from）。 */
async function streamReasoningOnly(turn: Awaited<ReturnType<typeof startTurn>>, from: number, untilMs: number) {
  while (Date.now() - from < untilMs) {
    turn.reasoning('Hmm, let me reconsider the London offset. ');
    await advance(2_000);
  }
}

const firstHintAfter = (sessionId: string, from: number) => frames.find((frame) => (
  frame.sessionId === sessionId && frame.level === 'hint' && frame.at >= from
));

function makeIsland(): OrchestratorPermissionIsland {
  return new OrchestratorPermissionIsland({
    getSettings: () => ({
      permissions: {
        autoApprove: { read: false, write: false, execute: false, network: false },
        devModeAutoApprove: false,
      },
      models: { default: 'openai', providers: {}, routing: {} },
    }) as unknown as AppSettings,
    isDevModeAutoApproveEnabled: () => false,
    getExecutionTopology: () => 'main',
    hasApprovalUi: () => true,
    onEvent: () => {},
  });
}

// mcpAppToolCall 视图按钮的请求形状：ToolExecutor 产出的连接器审批 + outsideAgentTurn: true。
const viewToolRequest = (sessionId: string): Omit<PermissionRequest, 'id' | 'timestamp'> => ({
  type: 'network',
  tool: 'mcp__clock__get-time',
  sessionId,
  reason: 'Get Server Time',
  details: {},
  outsideAgentTurn: true,
});

describe('前台卡住提示：工具结果后只在思考、没开始回答（FALLBACK）', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-02T14:00:00.000Z') });
    runtimeProbe.ctx = undefined;
    runtimeProbe.release = undefined;
    frames = [];
    stopListening = onRendererPush((channel, data) => {
      if (channel !== IPC_CHANNELS.STALL_NOTICE) return;
      frames.push({ at: Date.now(), ...(data as Omit<StallFrame, 'at'>) });
    });
  });

  afterEach(() => {
    stopListening?.();
    vi.useRealTimers();
  });

  it('② reasoning-only deltas after the tool result → hint model_thinking within 95s; a content delta clears it', async () => {
    const sessionId = 'session-stall-thinking';
    const turn = await startTurn(sessionId);
    const toolResultAt = await reachToolResult(turn);

    await streamReasoningOnly(turn, toolResultAt, 89_000);
    expect(firstHintAfter(sessionId, toolResultAt)).toBeUndefined();

    await streamReasoningOnly(turn, toolResultAt, 100_000);
    const hint = firstHintAfter(sessionId, toolResultAt);
    const hintAfterMs = hint ? hint.at - toolResultAt : null;
    process.stdout.write(`[stall-fallback] thinking hint ${JSON.stringify(hint)} at +${hintAfterMs}ms after tool result\n`);
    expect(hint).toEqual({
      at: expect.any(Number), sessionId, level: 'hint', phase: 'model', detail: 'model_thinking',
    });
    expect(hintAfterMs).toBeGreaterThanOrEqual(90_000);
    expect(hintAfterMs).toBeLessThanOrEqual(95_000);
    expect(frames.some((frame) => frame.detail === '等模型回响')).toBe(false);

    const contentAt = Date.now();
    turn.content('The server time is 14:00 UTC, which is 14:00 in London and 09:00 in New York.');
    await advance(5_000);
    const cleared = frames.find((frame) => frame.sessionId === sessionId && frame.clear === true && frame.at >= contentAt);
    process.stdout.write(`[stall-fallback] content delta cleared the notice at +${cleared ? cleared.at - contentAt : null}ms\n`);
    expect(cleared).toBeDefined();
    expect(frames.filter((frame) => frame.level && frame.at >= contentAt)).toEqual([]);

    await turn.finish();
  });

  it('nothing streamed after the tool result → hint model_waiting within 95s', async () => {
    const sessionId = 'session-stall-waiting';
    const turn = await startTurn(sessionId);
    const toolResultAt = await reachToolResult(turn);
    await advance(96_000);
    const hint = firstHintAfter(sessionId, toolResultAt);
    expect(hint).toMatchObject({ level: 'hint', phase: 'model', detail: 'model_waiting' });
    expect(hint!.at - toolResultAt).toBeLessThanOrEqual(95_000);
    await turn.finish();
  });

  it('⑥ an in-view approval card left pending does not postpone the hint', async () => {
    const sessionId = 'session-stall-view-card';
    const island = makeIsland();
    const turn = await startTurn(sessionId);
    const toolResultAt = await reachToolResult(turn);

    await streamReasoningOnly(turn, toolResultAt, 20_000);
    const viewCard = island.requestPermission(viewToolRequest(sessionId));
    await advance(0);
    expect(island.listPendingRequests()).toHaveLength(1);

    await streamReasoningOnly(turn, toolResultAt, 100_000);
    const hint = firstHintAfter(sessionId, toolResultAt);
    process.stdout.write(`[stall-fallback] view card pending since +20s; hint at +${hint ? hint.at - toolResultAt : null}ms\n`);
    expect(hint).toMatchObject({ level: 'hint', phase: 'model', detail: 'model_thinking' });
    expect(hint!.at - toolResultAt).toBeLessThanOrEqual(95_000);
    expect(island.listPendingRequests()).toHaveLength(1);

    island.drainPendingPermissions();
    await viewCard;
    await turn.finish();
  });
});

describe('③ holdStallClock 只给挡住这一轮的审批', () => {
  it('an outsideAgentTurn card keeps the clock running while pending; an in-turn card still holds it', async () => {
    const sessionId = 'session-hold-scope';
    const island = makeIsland();

    const viewCard = island.requestPermission(viewToolRequest(sessionId));
    await Promise.resolve();
    expect(island.listPendingRequests().map((request) => request.outsideAgentTurn)).toEqual([true]);
    const heldWhileViewCardPending = stallClockHeld(sessionId);

    const { outsideAgentTurn: _viewOnly, ...turnRequest } = viewToolRequest(sessionId);
    const turnCard = island.requestPermission(turnRequest);
    await Promise.resolve();
    expect(island.listPendingRequests()).toHaveLength(2);
    const heldWhileTurnCardPending = stallClockHeld(sessionId);

    for (const pending of island.listPendingRequests()) island.handlePermissionResponse(pending.id, 'deny');
    await Promise.all([viewCard, turnCard]);
    const heldAfterBothSettled = stallClockHeld(sessionId);

    const timeline = { heldWhileViewCardPending, heldWhileTurnCardPending, heldAfterBothSettled };
    process.stdout.write(`[stall-hold] ${JSON.stringify(timeline)}\n`);
    expect(timeline).toEqual({
      heldWhileViewCardPending: false,
      heldWhileTurnCardPending: true,
      heldAfterBothSettled: false,
    });
  });
});
