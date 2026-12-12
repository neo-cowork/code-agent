// ============================================================================
// N-FIX-MODEL-TURN-STALL-AFTER-CONNECTOR-TOOL-RESULT-FALLBACK：连接器工具结果之后，模型一直流思考、
// 不出正文。旧行为：思考增量算进展，卡住提示永远不出（探针 FI1：277s 内 19 帧 clear、0 帧 hint）。
// 走生产链：真实 AgentLoop.run（只 mock 掉 ConversationRuntime 等运行时模块）自己挂的
// startForegroundStallWatch → 真实 emitAssistantMessageDelta → noteStreamProgress / noteStreamThinking；
// 卡住提示从生产广播口 onRendererPush 收（/api/events 订阅的就是这个 bus）。视图内审批走真实
// OrchestratorPermissionIsland.requestPermission（outsideAgentTurn: true，与 mcpAppToolCall 同形）。
// N-FIX-FOREGROUND-STALL-NOTICE-HOST-LOG：同一 emit 口还要同步落一条结构化宿主日志（sessionId / turnId /
// level / phase / detail / idleMs），与广播逐条对得上；clear 和正常答完的轮不落。
// idleMs 从进展落下的那一刻算（工具结果写入的那一拍、正文增量、开跑），不是轮询看到它的下一拍：
// 日志里的空闲时长 = 提示时刻 − 进展时刻，不然会少记最多一个检查间隔。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

const runtimeProbe = vi.hoisted(() => ({
  ctx: undefined as RuntimeContext | undefined,
  release: undefined as (() => void) | undefined,
}));

// 同名 context 共用一份 logger：createLogger('AgentLoop') 的调用方有十几个，AgentLoop 模块那份按
// context 取，不靠先后。
const loggerProbe = vi.hoisted(() => ({
  byContext: new Map<string, Record<'info' | 'debug' | 'warn' | 'error', ReturnType<typeof vi.fn>>>(),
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
vi.mock('../../../src/host/services/infra/logger', () => {
  const make = () => ({ info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() });
  return {
    createLogger: (context?: string) => {
      const key = context ?? '';
      let made = loggerProbe.byContext.get(key);
      if (!made) loggerProbe.byContext.set(key, made = make());
      return made;
    },
    logger: make(),
  };
});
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
import { FOREGROUND_STALL_TIMEOUTS, WORKFLOW_STALL_THRESHOLDS } from '../../../src/shared/constants';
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

/** emit 口落的宿主日志载荷。 */
interface StallLog {
  sessionId: string;
  turnId: string;
  level: string;
  phase: string;
  detail: string;
  idleMs: number;
}

let frames: StallFrame[] = [];
let stopListening: (() => void) | undefined;

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** AgentLoop logger 里的卡住快照行：message 提 stall、或结构化载荷带 phase + detail 的 logger.info。 */
function stallLogCalls(): [message: string, data: StallLog][] {
  return (loggerProbe.byContext.get('AgentLoop')?.info.mock.calls ?? [])
    .filter(([message, data]) => /stall/i.test(String(message))
      || (data !== null && typeof data === 'object' && 'phase' in data && 'detail' in data))
    .map(([message, data]) => [message, data as StallLog]);
}

async function startTurn(sessionId: string, turnId = `turn-${sessionId}`) {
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
  // 真实 ConversationRuntime 在 streamHandler 里开轮（turnState 的 turn id 就是日志要带的那一个）。
  ctx.turn.beginTurn(turnId, `span-${sessionId}`);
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

/** 第一次推理想了 3s → 调连接器工具；工具调用消息落地（结果还没回来）。 */
async function reachToolCall(turn: Awaited<ReturnType<typeof startTurn>>): Promise<void> {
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
}

/** 工具跑 4s 多 → 工具结果落地；返回工具结果时刻（故意不落在 5s 拍点上）。 */
async function reachToolResult(turn: Awaited<ReturnType<typeof startTurn>>): Promise<number> {
  await reachToolCall(turn);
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
    loggerProbe.byContext.get('AgentLoop')?.info.mockClear();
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
    const turnId = 'turn-stall-thinking';
    const turn = await startTurn(sessionId, turnId);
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

    // 宿主日志与广播同一拍、逐条对得上。idleMs 从工具结果写入的那一拍算（故意不落在 5s 拍点上）：
    // 按轮询拍记会少记 2655ms。
    const stallLog = stallLogCalls();
    process.stdout.write(`[stall-fallback] host stall log ${JSON.stringify(stallLog)}; hint.at - toolResultAt = ${hint!.at - toolResultAt}ms\n`);
    expect(stallLog).toEqual([['[AgentLoop] foreground stall notice', {
      sessionId, turnId, level: 'hint', phase: 'model', detail: 'model_thinking', idleMs: 92_655,
    }]]);
    expect(stallLog[0][1].idleMs).toBe(hint!.at - toolResultAt);
    expect(stallLog[0][1].idleMs).toBeGreaterThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS);
    expect(stallLog[0][1].idleMs).toBeLessThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS + FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);
    expect(stallLogCalls().map(([, log]) => [log.level, log.phase, log.detail])).toEqual(
      frames
        .filter((frame) => frame.sessionId === sessionId && frame.level && frame.at >= toolResultAt)
        .map((frame) => [frame.level, frame.phase, frame.detail]),
    );

    const contentAt = Date.now();
    turn.content('The server time is 14:00 UTC, which is 14:00 in London and 09:00 in New York.');
    await advance(5_000);
    const cleared = frames.find((frame) => frame.sessionId === sessionId && frame.clear === true && frame.at >= contentAt);
    process.stdout.write(`[stall-fallback] content delta cleared the notice at +${cleared ? cleared.at - contentAt : null}ms\n`);
    expect(cleared).toBeDefined();
    expect(frames.filter((frame) => frame.level && frame.at >= contentAt)).toEqual([]);

    await turn.finish();
    // clear 与收尾都不落卡住快照。
    expect(stallLogCalls()).toHaveLength(1);
  });

  it('nothing streamed after the tool result → hint model_waiting within 95s', async () => {
    const sessionId = 'session-stall-waiting';
    const turnId = 'turn-stall-waiting';
    const turn = await startTurn(sessionId, turnId);
    const toolResultAt = await reachToolResult(turn);
    await advance(96_000);
    const hint = firstHintAfter(sessionId, toolResultAt);
    expect(hint).toMatchObject({ level: 'hint', phase: 'model', detail: 'model_waiting' });
    expect(hint!.at - toolResultAt).toBeLessThanOrEqual(95_000);

    const stallLog = stallLogCalls();
    process.stdout.write(`[stall-fallback] waiting host stall log ${JSON.stringify(stallLog)}; hint.at - toolResultAt = ${hint!.at - toolResultAt}ms\n`);
    expect(stallLog).toEqual([['[AgentLoop] foreground stall notice', {
      sessionId, turnId, level: 'hint', phase: 'model', detail: 'model_waiting', idleMs: 92_655,
    }]]);
    expect(stallLog[0][1].idleMs).toBe(hint!.at - toolResultAt);
    expect(stallLog[0][1].idleMs).toBeGreaterThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS);
    expect(stallLog[0][1].idleMs).toBeLessThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS + FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);
    await turn.finish();
    expect(stallLogCalls()).toHaveLength(1);
  });

  it('still no answer at ESCALATE_MS → the escalated notice is logged with its own idleMs', async () => {
    const sessionId = 'session-stall-escalated';
    const turnId = 'turn-stall-escalated';
    const turn = await startTurn(sessionId, turnId);
    const toolResultAt = await reachToolResult(turn);

    await streamReasoningOnly(turn, toolResultAt, 310_000);
    const levels = frames
      .filter((frame) => frame.sessionId === sessionId && frame.level && frame.at >= toolResultAt)
      .map((frame) => [frame.level, frame.phase, frame.detail]);
    expect(levels).toEqual([
      ['hint', 'model', 'model_thinking'],
      ['escalated', 'model', 'model_thinking'],
    ]);
    const hintLog = { sessionId, turnId, level: 'hint', phase: 'model', detail: 'model_thinking', idleMs: 92_655 };
    const escalatedLog = { sessionId, turnId, level: 'escalated', phase: 'model', detail: 'model_thinking', idleMs: 302_655 };
    const stallLog = stallLogCalls();
    const hintedAt = frames.find((frame) => frame.level === 'hint' && frame.sessionId === sessionId)!.at;
    const escalatedAt = frames.find((frame) => frame.level === 'escalated' && frame.sessionId === sessionId)!.at;
    process.stdout.write(`[stall-escalated] host stall log ${JSON.stringify(stallLog)}; hint.at - toolResultAt = ${hintedAt - toolResultAt}ms; escalated.at - toolResultAt = ${escalatedAt - toolResultAt}ms\n`);
    expect(stallLog).toEqual([
      ['[AgentLoop] foreground stall notice', hintLog],
      ['[AgentLoop] foreground stall notice', escalatedLog],
    ]);
    expect(hintLog.idleMs).toBe(hintedAt - toolResultAt);
    expect(escalatedLog.idleMs).toBe(escalatedAt - toolResultAt);
    expect(escalatedLog.idleMs).toBeGreaterThanOrEqual(FOREGROUND_STALL_TIMEOUTS.ESCALATE_MS);
    expect(escalatedLog.idleMs).toBeLessThan(FOREGROUND_STALL_TIMEOUTS.ESCALATE_MS + FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);
    expect(escalatedLog.idleMs).toBeGreaterThan(hintLog.idleMs);

    turn.content('The server time is 14:00 UTC, which is 14:00 in London and 09:00 in New York.');
    await advance(5_000);
    await turn.finish();
    expect(stallLogCalls()).toHaveLength(2);
  });

  it('a tool quiet past N_SOFT_MS → the tool-phase hint is logged with the tool name as detail', async () => {
    const sessionId = 'session-stall-tool';
    const turnId = 'turn-stall-tool';
    const turn = await startTurn(sessionId, turnId);
    await reachToolCall(turn);
    const toolCallAt = Date.now();

    await advance(130_000);
    const hint = firstHintAfter(sessionId, toolCallAt);
    const stallLog = stallLogCalls();
    process.stdout.write(`[stall-tool] tool call landed at +${toolCallAt}ms; hint at +${hint ? hint.at - toolCallAt : null}ms; host stall log ${JSON.stringify(stallLog)}\n`);
    expect(hint).toMatchObject({
      sessionId, level: 'hint', phase: 'tool', detail: 'mcp__clock__get-time',
    });
    expect(stallLog).toEqual([['[AgentLoop] foreground stall notice', {
      sessionId, turnId, level: 'hint', phase: 'tool', detail: 'mcp__clock__get-time', idleMs: 122_000,
    }]]);
    // idleMs 从工具调用消息落地的那一拍算（+3000ms），不是看到它的第一个 5s 拍。
    expect(stallLog[0][1].idleMs).toBe(hint!.at - toolCallAt);
    expect(stallLog[0][1].idleMs).toBeGreaterThan(WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS);
    await turn.finish();
  });

  it('no tool step before the stall → idleMs counts from the run start; the boot clear tick is not progress', async () => {
    const sessionId = 'session-stall-first-answer';
    const turnId = 'turn-stall-first-answer';
    const turn = await startTurn(sessionId, turnId);
    const runStartedAt = Date.now();

    await streamReasoningOnly(turn, runStartedAt, 100_000);
    const hint = firstHintAfter(sessionId, runStartedAt);
    const stallLog = stallLogCalls();
    process.stdout.write(`[stall-first-answer] hint ${JSON.stringify(hint)} at +${hint ? hint.at - runStartedAt : null}ms after run start; host stall log ${JSON.stringify(stallLog)}\n`);
    expect(hint).toMatchObject({ sessionId, level: 'hint', phase: 'model', detail: 'model_thinking' });
    expect(hint!.at - runStartedAt).toBeGreaterThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS);
    expect(hint!.at - runStartedAt).toBeLessThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS + FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);
    expect(stallLog).toEqual([['[AgentLoop] foreground stall notice', {
      sessionId, turnId, level: 'hint', phase: 'model', detail: 'model_thinking', idleMs: 90_000,
    }]]);
    // 头一拍（开跑后 5s）的 clear 只是清掉上一轮的提示；用户发消息那一刻才是起点，不能少记一个检查间隔。
    expect(stallLog[0][1].idleMs).toBe(hint!.at - runStartedAt);

    await turn.finish();
    expect(stallLogCalls()).toHaveLength(1);
  });

  it('a content delta restarts the idle clock at the delta itself, not at the check tick that sees it', async () => {
    const sessionId = 'session-stall-mid-answer';
    const turnId = 'turn-stall-mid-answer';
    const turn = await startTurn(sessionId, turnId);
    await reachToolResult(turn);
    await advance(1_234);
    const contentAt = Date.now();
    turn.content('The server time is 14:00 UTC,');
    await advance(100_000);

    const hint = firstHintAfter(sessionId, contentAt);
    const stallLog = stallLogCalls();
    process.stdout.write(`[stall-mid-answer] content delta at +${contentAt}ms; hint ${JSON.stringify(hint)} at +${hint ? hint.at - contentAt : null}ms after the delta; host stall log ${JSON.stringify(stallLog)}\n`);
    expect(hint).toMatchObject({ sessionId, level: 'hint', phase: 'model', detail: 'model_waiting' });
    expect(stallLog).toEqual([['[AgentLoop] foreground stall notice', {
      sessionId, turnId, level: 'hint', phase: 'model', detail: 'model_waiting', idleMs: 91_421,
    }]]);
    expect(stallLog[0][1].idleMs).toBe(hint!.at - contentAt);
    expect(stallLog[0][1].idleMs).toBeGreaterThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS);
    expect(stallLog[0][1].idleMs).toBeLessThanOrEqual(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS + FOREGROUND_STALL_TIMEOUTS.CHECK_INTERVAL_MS);

    await turn.finish();
    expect(stallLogCalls()).toHaveLength(1);
  });

  it('a turn that answers normally before MODEL_HINT_MS → zero stall snapshot logs and no notice frame', async () => {
    const sessionId = 'session-stall-normal';
    const turnId = 'turn-stall-normal';
    const turn = await startTurn(sessionId, turnId);
    const toolResultAt = await reachToolResult(turn);

    await streamReasoningOnly(turn, toolResultAt, 10_000);
    turn.content('The server time is 14:00 UTC, which is 14:00 in London and 09:00 in New York.');
    await advance(20_000);
    await turn.finish();

    expect(Date.now() - toolResultAt).toBeLessThan(FOREGROUND_STALL_TIMEOUTS.MODEL_HINT_MS);
    expect(loggerProbe.byContext.get('AgentLoop')?.info).toBeDefined();
    expect(stallLogCalls()).toEqual([]);
    expect(frames.filter((frame) => frame.level)).toEqual([]);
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
