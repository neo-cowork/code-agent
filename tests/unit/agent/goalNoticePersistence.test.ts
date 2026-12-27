// ============================================================================
// N-FIX-GOAL-RECEIPT-NOT-PERSISTED：/goal 开始卡与回执落库
//
// 真实 AgentLoop.run（真实 ConversationRuntime / MessageProcessor / goal 闸），只把模型推理
// 与工具执行脚本化；落库走临时 SQLite 上的真实 SessionRepository。每个场景跑完关库再重开，
// 把重载出来的消息喂给渲染端的 projectTurns——落库行不手拼。
// ============================================================================
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const leaf = vi.hoisted(() => ({
  ctx: undefined as unknown,
  contextAssembly: undefined as any,
  toolEngine: undefined as any,
  runFinalizer: undefined as any,
  review: vi.fn(),
  warn: vi.fn(),
}));

// 与 conversationRuntimeHarness 同一组运行时依赖替身（这里不 import harness：本文件要自己
// 接管 logger 才能断言落库失败的告警）。
vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: leaf.warn, error: vi.fn() }),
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
  getCurrentActivityContext: vi.fn().mockResolvedValue({
    generatedAtMs: 1_800_000,
    maxChars: 1_000,
    tokenBudgetHint: { maxChars: 1_000, targetTokens: 250 },
    sources: [],
    evidenceRefs: [],
  }),
}));
vi.mock('../../../src/host/services/activity/activityPromptFormatter', () => ({
  formatActivityPromptContext: vi.fn().mockReturnValue({
    mode: 'legacySeparate',
    screenMemoryBlock: 'screen context',
    desktopActivityBlock: 'desktop activity',
  }),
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
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

// AgentLoop 的四个运行时叶子模块换成脚本模块：真实 ConversationRuntime / MessageProcessor /
// goal 闸照常跑，只有模型推理与工具执行是脚本。
function mockModules(ctx: unknown) {
  const context = ctx as { messages: unknown[] };
  return {
    contextAssembly: {
      inference: vi.fn().mockResolvedValue({ type: 'text', content: '占位' }),
      injectSystemMessage: vi.fn(),
      injectAdvisoryTailMessage: vi.fn(),
      injectResearchModePrompt: vi.fn(),
      pushPersistentSystemContext: vi.fn(),
      checkAndAutoCompress: vi.fn(),
      addAndPersistMessage: vi.fn(async (message: unknown) => { context.messages.push(message); }),
      generateId: vi.fn().mockReturnValue('generated-msg-id'),
      stripInternalFormatMimicry: vi.fn((content: string) => content),
      updateContextHealth: vi.fn(),
      flushHookMessageBuffer: vi.fn(),
      maybeInjectThinking: vi.fn(),
      setModules: vi.fn(),
    },
    toolEngine: {
      resetRepairGate: vi.fn(),
      consecutiveErrors: 0,
      noProgressStopped: false,
      executeToolCalls: vi.fn(),
      executeSingleTool: vi.fn(),
      executeToolsWithHooks: vi.fn().mockResolvedValue([]),
      runtimeControl: { isPlanMode: () => false, setPlanMode: vi.fn() },
      setModules: vi.fn(),
    },
    runFinalizer: {
      finalizeRun: vi.fn(),
      checkAndEmitBudgetStatus: vi.fn().mockReturnValue(false),
      emitTaskProgress: vi.fn(),
      emitTaskComplete: vi.fn(),
      emitTaskStats: vi.fn(),
      tryParseTodosFromResponse: vi.fn(),
      autoAdvanceTodos: vi.fn(),
      processSkillActivation: vi.fn(),
      setModules: vi.fn(),
    },
    learningPipeline: { learn: vi.fn() },
  };
}
vi.mock('../../../src/host/agent/runtime/contextAssembly', () => ({
  ContextAssembly: class {
    constructor(ctx: unknown) {
      leaf.ctx = ctx;
      leaf.contextAssembly = mockModules(ctx).contextAssembly;
      return leaf.contextAssembly;
    }
  },
}));
vi.mock('../../../src/host/agent/runtime/toolExecutionEngine', () => ({
  ToolExecutionEngine: class {
    constructor(ctx: unknown) {
      leaf.toolEngine = mockModules(ctx).toolEngine;
      return leaf.toolEngine;
    }
  },
}));
vi.mock('../../../src/host/agent/runtime/runFinalizer', () => ({
  RunFinalizer: class {
    constructor(ctx: unknown) {
      leaf.runFinalizer = mockModules(ctx).runFinalizer;
      return leaf.runFinalizer;
    }
  },
}));
vi.mock('../../../src/host/agent/runtime/learningPipeline', () => ({
  LearningPipeline: class {
    constructor(ctx: unknown) { return mockModules(ctx).learningPipeline; }
  },
}));

// 闸2 的 Reviewer 子代理脚本化为「通过」；闸本身的依赖与 goalCompletionGate.fullChain 同款。
vi.mock('../../../src/host/agent/subagentExecutor', () => ({
  getSubagentExecutor: () => ({ execute: leaf.review }),
}));
vi.mock('../../../src/host/tools/dispatch/toolResolver', () => ({ getToolResolver: () => ({}) }));
vi.mock('../../../src/host/agent/hybrid/coreAgents', () => ({
  getModelConfig: () => ({ provider: 'xiaomi', model: 'neohorse-1.5-flash-preview' }),
}));
vi.mock('../../../src/host/model/providers/providerResolution', () => ({
  resolveProviderApiKey: vi.fn().mockReturnValue('sk-test'),
}));
vi.mock('../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({ getHealthMap: () => new Map() }),
}));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ appendToolExecutionComplete: vi.fn() }),
}));

// AgentLoop 构造期的外围服务（与 agentLoop.turnSystemContext 同款）。
vi.mock('../../../src/host/agent/runtime/runtimeStatePersistence', () => ({ loadPersistedRuntimeState: vi.fn(() => null) }));
vi.mock('../../../src/host/agent/runtime/scaffoldProfile', () => ({
  resolveScaffoldProfileForModel: vi.fn(() => ({ tier: 'standard', auditNudgeIntervalMultiplier: 1 })),
}));
vi.mock('../../../src/host/agent/runtime/turnCostPersistence', () => ({
  createTurnCostEventHandler: vi.fn(({ onEvent }: { onEvent: (event: unknown) => void }) => onEvent),
}));
vi.mock('../../../src/host/agent/changeDetector', () => ({
  ChangeDetector: class {
    getChangedFilesForVerification() { return []; }
    async detectTriggeringChanges() { return { changedFiles: [], hasChanges: false }; }
  },
}));
vi.mock('../../../src/host/agent/persistentRoleResolution', () => ({ resolvePersistentRoleId: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/agent/capabilityGapTurnRecorder', () => ({ recordCapabilityGapTurn: vi.fn(async () => undefined) }));
vi.mock('../../../src/host/services/skills/comboRecorder', () => ({
  getComboRecorder: () => ({ startRecording: vi.fn(), markTurn: vi.fn() }),
}));
vi.mock('../../../src/host/context/autoCompressor', () => ({ getAutoCompressor: vi.fn(() => ({})) }));
vi.mock('../../../src/host/telemetry/telemetryAdapter', () => ({
  createTelemetryAdapter: vi.fn(() => ({ onTurnStart: vi.fn(), onTurnEnd: vi.fn(), onModelCall: vi.fn() })),
}));
vi.mock('../../../src/host/agent/metricsCollector', () => ({
  composeTelemetryAdapters: vi.fn((adapter: unknown) => adapter),
}));

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type BetterSqlite3 from 'better-sqlite3';
import { applySchema } from '../../../src/host/services/core/database/schema';
import { applySessionsMigrations, applyTelemetryTurnsMigrations } from '../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../src/host/services/core/database/schemaConversationBranch';
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { ConversationBranchRepository } from '../../../src/host/services/core/repositories/ConversationBranchRepository';
import { SessionForkRepository } from '../../../src/host/services/core/repositories/SessionForkRepository';
import { SessionRewindRepository } from '../../../src/host/services/core/repositories/SessionRewindRepository';
import { readConversationBoundary } from '../../../src/host/services/core/repositories/sessionRepositoryBoundary';
import { AgentLoop } from '../../../src/host/agent/agentLoop';
import { emitGoalAbort } from '../../../src/host/agent/runtime/goalAbort';
import { GoalNoticeJournal } from '../../../src/host/agent/runtime/goalNoticeJournal';
import { GoalModeController, type GoalContract, type GoalRecoverySnapshot } from '../../../src/host/agent/goalModeController';
import { toCachedSessionMessages } from '../../../src/web/helpers/sessionCache';
import { projectInferenceHistory } from '../../../src/host/context/inferenceHistory';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import {
  HostReasonCode,
  isGoalNoticeMessage,
  type AgentEvent,
  type GoalNoticeMetadata,
  type Message,
  type Session,
  type ToolCall,
} from '../../../src/shared/contract';
import type { AgentLoopConfig } from '../../../src/host/agent/loopTypes';

const SESSION = 'session-goal-notice';
const GOAL = '把项目周报.md 整理成三条要点，写进 weekly-summary.md';
const MODEL = { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview', apiKey: 'k' } as const;
const CONTRACT: GoalContract = { goal: GOAL, reviewCondition: '三条要点', tokenBudget: 200_000, maxTurns: 6 };
/** 开启话的时间戳：取一个固定的过去时刻（毫秒），回执落在「现在」，顺序与真实会话一致。 */
const T0 = 1_700_000_000_000;

let root: string;
let dbFile: string;
let db: BetterSqlite3.Database | undefined;

function openRepository(): SessionRepository {
  db = new Database(dbFile);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  applySchema(db, logger as never);
  applySessionsMigrations(db, logger as never);
  applyTelemetryTurnsMigrations(db, logger as never);
  applyConversationBranchSchema(db, { backfillLegacy: false });
  return new SessionRepository(db);
}

/** 关库再重开：之后读到的只有真正落了盘的行。 */
function reopen(): SessionRepository {
  db?.close();
  db = undefined;
  return openRepository();
}

function rows(repo: SessionRepository): Message[] {
  return repo.getMessages(SESSION);
}

function userRow(id: string, content: string, timestamp: number): Message {
  return { id, role: 'user', content, timestamp };
}

function persistWith(repo: SessionRepository): (message: Message) => Promise<void> {
  return async (message) => { repo.addMessage(SESSION, message); };
}

/**
 * 脚本模型：照真实做法先把 weekly-summary.md 写出来、再申请完成（走真实闸0 → 闸1 → 闸2），
 * 或只回一句没做完的话。回复行的落库与真实 ContextAssembly.addAndPersistMessage 同一步序：
 * 进模型历史 → 落库（message 事件由真实 MessageProcessor 发，这里不重复发）；隐藏轮（historyVisibility='meta'）里照真实实现标 isMeta。
 */
let generated = 0;
let callSeq = 0;
function scriptModel(reply: 'complete' | 'text'): void {
  const ctx = leaf.ctx as {
    messages: Message[];
    historyVisibility?: string;
    persistMessage?: (message: Message) => Promise<void>;
  };
  const assembly = leaf.contextAssembly;
  assembly.generateId.mockImplementation(() => `a-${++generated}`);
  assembly.addAndPersistMessage.mockImplementation(async (message: Message) => {
    if (ctx.historyVisibility === 'meta') message.isMeta = true;
    ctx.messages.push(message);
    await ctx.persistMessage?.(message);
  });
  const replyUsage = { inputTokens: 10, outputTokens: 5 };
  if (reply === 'text') {
    assembly.inference.mockImplementation(async () => ({
      type: 'text',
      content: '这一轮还没做完。',
      contentParts: [{ type: 'text', text: '这一轮还没做完。' }],
      usage: replyUsage,
    }));
    return;
  }
  // 工具引擎替身：写文件真的落到临时工作目录（闸0 要读回产物），并回一条成功结果。
  leaf.toolEngine.executeToolsWithHooks.mockImplementation(async (calls: ToolCall[]) => calls.map((call) => {
    writeFileSync(path.join(root, String(call.arguments.file_path)), String(call.arguments.content));
    return { toolCallId: call.id, success: true, output: 'ok', duration: 1 };
  }));
  let step = 0;
  assembly.inference.mockImplementation(async () => {
    const callId = `tc-${++callSeq}`;
    const first = step++ === 0;
    return {
      type: 'tool_use',
      content: '',
      toolCalls: [first
        ? { id: callId, name: 'write', arguments: { file_path: 'weekly-summary.md', content: '- 要点一\n- 要点二\n- 要点三' } }
        : {
            id: callId,
            name: 'attempt_completion',
            arguments: { summary: '三条要点已写进 weekly-summary.md', evidence: { deliverables: ['weekly-summary.md'] } },
          }],
      contentParts: [{ type: 'tool_call', toolCallId: callId }],
      usage: replyUsage,
    };
  });
}

interface RunOptions {
  script: 'complete' | 'text';
  persist: (message: Message) => Promise<void>;
  onEvent?: (event: AgentEvent) => void;
  /** 循环建好、开跑之前的一次性安排（例如给脚本化的收尾模块塞失败分支）。 */
  beforeRun?: () => void;
  config?: Partial<AgentLoopConfig>;
}

/** 一次可见的 /goal run：开启话在历史末尾，显示原话与模型面内容相同（web /api/run 同形）。 */
async function runGoal(messages: Message[], options: RunOptions): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const loop = new AgentLoop({
    modelConfig: MODEL,
    toolExecutor: {} as never,
    messages,
    onEvent: options.onEvent ?? ((event) => { events.push(event); }),
    persistMessage: options.persist,
    workingDirectory: root,
    sessionId: SESSION,
    enableHooks: false,
    persistLongTermMemory: false,
    goalContract: CONTRACT,
    ...options.config,
  } as AgentLoopConfig);
  scriptModel(options.script);
  options.beforeRun?.();
  const opening = messages[messages.length - 1];
  await loop.run(opening.content, opening.content);
  return events;
}

/**
 * 一次以运行失败收场的可见 /goal run：回复行写不进库 → 真实运行时在同一个 catch 里落下 failed 终态，
 * 收尾后把错误原样抛给调用方。RunFinalizer 是脚本化叶子：失败分支照真实 finalizeRun 的 failed 分支
 * 调同一个 emitGoalAbort。
 */
async function runFailingAtRuntime(repo: SessionRepository): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  const failing = runGoal([userRow('u-1', GOAL, T0)], {
    script: 'complete',
    onEvent: (event) => { events.push(event); },
    persist: async (message) => {
      if (message.role === 'assistant') throw new Error('database is locked');
      repo.addMessage(SESSION, message);
    },
    beforeRun: () => {
      leaf.runFinalizer.finalizeRun.mockImplementation(async (iterations: number) => {
        emitGoalAbort(leaf.ctx as never, {
          code: HostReasonCode.GoalAbortRuntimeFailure,
          modelText: '运行失败：Too Many Requests',
          turns: iterations,
          tokensUsed: 0,
        });
      });
    },
  });
  await expect(failing).rejects.toThrow('database is locked');
  return events;
}

function goalEvents(events: AgentEvent[]) {
  return events.filter((event) => event.type === 'goal_gate' || event.type === 'goal_complete');
}

function isGoalNoticeRow(value: unknown): value is Message {
  return typeof value === 'object' && value !== null && Boolean((value as Message).metadata?.goalNotice);
}

/** 作为 message 事件送出的目标卡（开始卡不走事件，这里实际只会收到回执）。 */
function receiptEvents(events: AgentEvent[]): Message[] {
  return events.flatMap((event) => {
    const data: unknown = event.data;
    return event.type === 'message' && isGoalNoticeRow(data) ? [data] : [];
  });
}

/** 渲染端重载会话时看到的卡片：按出现顺序，带 id 与载荷。 */
function cardNodes(messages: Message[], sessionId: string = SESSION) {
  const nodes = projectTurns(messages, sessionId, false).turns.flatMap((turn) => turn.nodes);
  return {
    order: nodes.map((node) => node.id),
    cards: nodes
      .filter((node) => node.subtype === 'goal_notice')
      .map((node) => ({ id: node.id, ...node.metadata?.goalNotice })),
  };
}

function storedCards(messages: Message[]): Array<{ id: string } & GoalNoticeMetadata> {
  return messages
    .filter((message) => message.metadata?.goalNotice)
    .map((message) => ({ id: message.id, ...message.metadata!.goalNotice! }));
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'goal-notice-')));
  dbFile = path.join(root, 'goal-notice.db');
  leaf.warn.mockClear();
  leaf.review.mockReset().mockResolvedValue({ success: true, output: '三条要点都在。VERDICT: PASS', iterations: 1, toolsUsed: [] });
  const repo = openRepository();
  repo.createSession({
    id: SESSION, title: '项目周报', modelConfig: MODEL,
    workingDirectory: root, createdAt: 1, updatedAt: 1, status: 'idle',
  } as Session);
  db?.close();
  db = undefined;
});

afterEach(() => {
  db?.close();
  db = undefined;
  rmSync(root, { recursive: true, force: true });
});

describe('goal 开始卡与回执落库（真实 AgentLoop.run + 临时 SQLite，关库重开）', () => {
  it('切走再切回：开始卡在开启话上方、回执在目标那一轮，重载后各一张', async () => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    const events = await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist: persistWith(repo) });

    expect(goalEvents(events).map((event) => event.type)).toEqual(['goal_gate', 'goal_gate', 'goal_gate', 'goal_complete']);
    expect(goalEvents(events).at(-1)?.data).toMatchObject({ status: 'met', turns: 2, tokensUsed: 30 });
    // 回执在 goal_complete 之后才写，落库之后才作为 message 事件发出。
    const [receiptEvent] = receiptEvents(events);
    expect(receiptEvent).toMatchObject({ id: 'goal-end:u-1', role: 'system', content: '' });
    expect(events.findIndex((event) => event.data === receiptEvent)).toBeGreaterThan(events.indexOf(goalEvents(events).at(-1)!));
    // 卡片不进模型历史。
    expect((leaf.ctx as { messages: Message[] }).messages.some((message) => message.metadata?.goalNotice)).toBe(false);

    const reloaded = rows(reopen());
    // 库里的顺序：开启话在前，开始卡紧随其后——同一时间戳、后写入。
    expect(reloaded.slice(0, 2).map((message) => [message.id, message.timestamp])).toEqual([['u-1', T0], ['goal-start:u-1', T0]]);
    expect(storedCards(reloaded).map((card) => [card.id, card.kind])).toEqual([['goal-start:u-1', 'start'], ['goal-end:u-1', 'met']]);
    const { order, cards } = cardNodes(reloaded);
    expect(order.indexOf('goal-start:u-1')).toBe(order.indexOf('u-1') - 1);
    // 回执在目标那一轮的结论上方。
    expect(order.indexOf('goal-end:u-1')).toBeGreaterThan(order.indexOf('u-1'));
    expect(order.indexOf('goal-end:u-1')).toBe(order.length - 2);
    expect(cards[0]).toMatchObject({ id: 'goal-start:u-1', kind: 'start', goal: GOAL });
    expect(cards[1]).toMatchObject({
      id: 'goal-end:u-1', kind: 'met', goal: GOAL, turns: 2, tokensUsed: 30,
      verificationCard: { status: 'not_run' },
    });
    // 校验卡只存状态：闸事件里带着摘要、计数和 evidence id，这些留在事件里，不进会话库。
    const gateWithCard = goalEvents(events).find((event) => event.type === 'goal_gate' && event.data.verificationCard);
    expect(gateWithCard?.type === 'goal_gate' ? gateWithCard.data.verificationCard : undefined)
      .toMatchObject({ status: 'not_run', summary: expect.any(String), counts: expect.any(Object), evidenceRefIds: expect.any(Array) });
    expect(cards[1].verificationCard).toEqual({ status: 'not_run' });
    expect(typeof cards[1].durationMs).toBe('number');
    // 落库的行里开始卡紧跟着开启话（同一时间戳、后写入）。直播时渲染端乐观插入的卡片排在开启话前面：
    // 行的先后不同，画面上的先后相同。
    const startRow = reloaded.find((message) => message.id === 'goal-start:u-1')!;
    const liveOrder = reloaded.filter((message) => message.id !== startRow.id);
    liveOrder.splice(liveOrder.findIndex((message) => message.id === 'u-1'), 0, startRow);
    expect(cardNodes(liveOrder).order).toEqual(order);
    // 同一张回执再送一次（直播收到过、重载又读到）不会多出卡片。
    const receiptRow = reloaded.find((message) => message.id === 'goal-end:u-1')!;
    expect(cardNodes([...reloaded, receiptRow]).cards).toHaveLength(2);
  });

  it('待上传云端的消息里没有目标卡：上传不带 metadata，传上去只会是一条认不出来的空 system 行', async () => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist: persistWith(repo) });

    const reopened = reopen();
    const stored = rows(reopened);
    expect(storedCards(stored).map((card) => card.kind)).toEqual(['start', 'met']);
    expect(reopened.getUnsyncedMessages().map((message) => message.id))
      .toEqual(stored.filter((message) => !message.metadata?.goalNotice).map((message) => message.id));
  });

  it('重启后重开：同一会话里第二个目标各写各的卡，重载后两对卡片都在原位', async () => {
    let repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist: persistWith(repo) });

    repo = reopen();
    const secondOpening = userRow('u-2', GOAL, Date.now());
    repo.addMessage(SESSION, secondOpening);
    await runGoal([...projectInferenceHistory(rows(repo)), secondOpening], { script: 'complete', persist: persistWith(repo) });

    const { order, cards } = cardNodes(rows(reopen()));
    expect(cards.map((card) => [card.id, card.kind])).toEqual([
      ['goal-start:u-1', 'start'], ['goal-end:u-1', 'met'], ['goal-start:u-2', 'start'], ['goal-end:u-2', 'met'],
    ]);
    for (const opening of ['u-1', 'u-2']) {
      expect(order.indexOf(`goal-start:${opening}`)).toBe(order.indexOf(opening) - 1);
      expect(order.indexOf(`goal-end:${opening}`)).toBeGreaterThan(order.indexOf(opening));
    }
    expect(order.indexOf('goal-end:u-1')).toBeLessThan(order.indexOf('goal-start:u-2'));
  });

  it('目标在后台会话里结束（眼前没有窗口在看这个事件流）：行照样落库，重载后看得到回执', async () => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist: persistWith(repo), onEvent: () => {} });

    const { cards } = cardNodes(rows(reopen()));
    expect(cards.map((card) => [card.id, card.kind])).toEqual([['goal-start:u-1', 'start'], ['goal-end:u-1', 'met']]);
    expect(cards[1].verificationCard).toMatchObject({ status: 'not_run' });
  });

  it('到轮次上限中止：回执只存稳定原因码，不存模型原话与计数', async () => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    const events = await runGoal([userRow('u-1', GOAL, T0)], {
      script: 'text',
      persist: persistWith(repo),
      config: { goalContract: { ...CONTRACT, maxTurns: 1 } },
    });

    expect(goalEvents(events).at(-1)?.data).toMatchObject({
      status: 'aborted', reason: { code: HostReasonCode.GoalAbortTurnLimit },
    });
    const reloaded = rows(reopen());
    const [aborted] = storedCards(reloaded).filter((card) => card.kind === 'aborted');
    expect(aborted).toEqual({ id: 'goal-end:u-1', kind: 'aborted', goal: '', reasonCode: HostReasonCode.GoalAbortTurnLimit });
    expect(JSON.stringify(aborted)).not.toMatch(/未达成|上限|turns|tokensUsed|durationMs|modelText/);
    expect(cardNodes(reloaded).cards.map((card) => card.kind)).toEqual(['start', 'aborted']);
  });

  it('降级放行：五种原因只存稳定码', async () => {
    const persisted: Message[] = [];
    const openJournal = async () => {
      const journal = new GoalNoticeJournal({
        goal: GOAL, visible: true, resumed: false, resumedElapsedMs: undefined,
        messages: [userRow('u-1', GOAL, T0)],
        persist: async (message) => { persisted.push(message); },
        emit: () => {},
      });
      await journal.open(GOAL);
      return journal;
    };
    const receiptOf = () => persisted.filter((message) => message.id.startsWith('goal-end')).at(-1)?.metadata?.goalNotice;
    const complete = (journal: GoalNoticeJournal, code: HostReasonCode, reason: string) => journal.observe({
      type: 'goal_complete', data: { status: 'met', turns: 3, tokensUsed: 12, degraded: true, degradedReason: reason, reason: { code, modelText: reason } },
    });

    const failed = await openJournal();
    failed.observe({
      type: 'goal_gate',
      data: {
        gate: 1, pass: false,
        verificationCard: {
          status: 'failed', summary: 'test: npm test exited 1.', counts: { passed: 0, failed: 1, notRun: 0, total: 1 },
          requiredStatus: 'failed', commands: [], evidenceRefIds: [], skippedChecks: [],
        },
      },
    });
    complete(failed, HostReasonCode.GoalReleasedCheckFailed, '验证命令 2 次修复机会用尽仍未通过：test: npm test exited 1.');
    expect(receiptOf()).toMatchObject({ kind: 'met', degraded: true, verificationCard: { status: 'failed' } });
    expect(receiptOf()).not.toHaveProperty('degradedReason');

    const notStarted = await openJournal();
    notStarted.observe({
      type: 'goal_gate',
      data: {
        gate: 1, pass: false,
        verificationCard: {
          status: 'not_run', summary: '', counts: { passed: 0, failed: 0, notRun: 1, total: 1 },
          requiredStatus: 'not_run', skippedChecks: [],
          commands: [{ id: 'test', command: 'missing-tool', kind: 'test', reason: 'verify', required: true, pass: false }],
          evidenceRefIds: [],
        },
      },
    });
    complete(notStarted, HostReasonCode.GoalReleasedCheckUnavailable, '验证基础设施不可用：spawn missing-tool ENOENT');
    expect(receiptOf()).toMatchObject({ kind: 'met', degraded: true, verificationCard: { status: 'not_run' } });
    expect(receiptOf()).not.toHaveProperty('degradedReason');

    const reviewed = await openJournal();
    reviewed.observe({
      type: 'goal_gate',
      data: {
        gate: 2, pass: false,
        verificationCard: {
          status: 'passed', summary: 'Command exited 0.', counts: { passed: 1, failed: 0, notRun: 0, total: 1 },
          requiredStatus: 'passed', commands: [], evidenceRefIds: ['evidence_568c5052'], skippedChecks: [],
        },
      },
    });
    complete(reviewed, HostReasonCode.GoalReleasedReviewFailed, '评审意见：缺日期');
    expect(receiptOf()).toMatchObject({ kind: 'met', degraded: true, reasonCode: HostReasonCode.GoalReleasedReviewFailed, verificationCard: { status: 'passed' } });
    complete(await openJournal(), HostReasonCode.GoalReleasedReviewUnavailable, 'Invalid API Key');
    complete(await openJournal(), HostReasonCode.GoalReleasedFileUnfixed, '/Users/someone/work/report.md');
    expect(persisted.filter(row => row.id.startsWith('goal-end')).map(row => row.metadata?.goalNotice?.reasonCode)).toEqual([
      HostReasonCode.GoalReleasedCheckFailed, HostReasonCode.GoalReleasedCheckUnavailable,
      HostReasonCode.GoalReleasedReviewFailed, HostReasonCode.GoalReleasedReviewUnavailable, HostReasonCode.GoalReleasedFileUnfixed,
    ]);
    expect(JSON.stringify(persisted)).not.toMatch(/degradedReason|Invalid API Key|report.md|缺日期|npm test|exited|missing-tool|ENOENT|evidence_|Command exited/);
  });

  it('子代理的闸判定与终态不算这一轮的：回执只认主线的校验状态，子代理的终态不写回执', async () => {
    const persisted: Message[] = [];
    const emitted: AgentEvent[] = [];
    const journal = new GoalNoticeJournal({
      goal: GOAL, visible: true, resumed: false, resumedElapsedMs: undefined,
      messages: [userRow('u-1', GOAL, T0)],
      persist: async (message) => { persisted.push(message); },
      emit: (event) => { emitted.push(event); },
    });
    await journal.open(GOAL);
    const card = (status: 'passed' | 'not_run') => ({
      status, summary: 'summary', counts: { passed: 0, failed: 0, notRun: 0, total: 0 },
      requiredStatus: status, commands: [], evidenceRefIds: [], skippedChecks: [],
    });
    journal.observe({ type: 'goal_gate', data: { gate: 1, pass: true, verificationCard: card('passed'), parentToolUseId: 'tc-sub' } });
    journal.observe({ type: 'goal_complete', data: { status: 'met', turns: 1, tokensUsed: 1, parentToolUseId: 'tc-sub' } });
    expect(persisted.map((message) => message.id)).toEqual(['goal-start:u-1']);
    journal.observe({ type: 'goal_gate', data: { gate: 1, pass: false, verificationCard: card('not_run') } });
    journal.observe({ type: 'goal_complete', data: { status: 'met', turns: 2, tokensUsed: 30 } });
    await journal.settle();

    expect(persisted.map((message) => message.id)).toEqual(['goal-start:u-1', 'goal-end:u-1']);
    expect(persisted[1].metadata?.goalNotice).toMatchObject({ kind: 'met', turns: 2, tokensUsed: 30, verificationCard: { status: 'not_run' } });
    expect(emitted.filter((event) => event.type === 'message').map((event) => (event.data as Message).id)).toEqual(['goal-end:u-1']);
  });

  it.each([
    ['中断前没有别的话', []],
    ['中断前用户补充过一句', [{
      ...userRow('u-more', '日期也写上', T0 + 5), metadata: { workbench: { runtimeInputMode: 'supplement' as const } },
    }]],
  ])('恢复续跑：不重复写开始卡，只补回执，回执认的是开启目标的那句（%s）', async (_name, addedWhileRunning) => {
    // 中断前的那次 run 也真的跑：以运行失败收场，开始卡已落库、没有回执。库里没有手拼的行。
    let repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    await runFailingAtRuntime(repo);
    expect(storedCards(rows(reopen())).map((card) => [card.id, card.kind])).toEqual([['goal-start:u-1', 'start']]);

    repo = reopen();
    for (const message of addedWhileRunning) repo.addMessage(SESSION, message);
    const snapshot: GoalRecoverySnapshot = new GoalModeController(CONTRACT).snapshot(0, 0, 0, 4_000);
    await runGoal(projectInferenceHistory(rows(repo)), {
      script: 'complete',
      persist: persistWith(repo),
      config: { goalContract: undefined, goalRecoverySnapshot: snapshot },
    });

    const reloaded = rows(reopen());
    const cards = storedCards(reloaded);
    expect(cards.map((card) => [card.id, card.kind])).toEqual([['goal-start:u-1', 'start'], ['goal-end:u-1', 'met']]);
    expect(cards[0]).toMatchObject({ kind: 'start', goal: GOAL });
    expect(cards[1]).toMatchObject({ kind: 'met', turns: 2, tokensUsed: 30 });
    expect(cards[1].durationMs).toBeGreaterThanOrEqual(4_000);
    // 开始卡还是中断前那一行：同一 id 在库里只有一行。
    expect(reloaded.filter((message) => message.id === 'goal-start:u-1')).toHaveLength(1);
  });

  it('运行失败：不落回执（随后的错误卡会说明原因），开始卡仍在', async () => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    const events = await runFailingAtRuntime(repo);

    expect(goalEvents(events).at(-1)?.data).toMatchObject({
      status: 'aborted', reason: { code: HostReasonCode.GoalAbortRuntimeFailure },
    });
    expect(receiptEvents(events)).toHaveLength(0);
    expect(storedCards(rows(reopen())).map((card) => card.id)).toEqual(['goal-start:u-1']);
  });

  it.each([
    ['隐藏轮', { historyVisibility: 'meta' as const }],
    ['无人值守轮', { unattendedTurn: true }],
    ['不发布上下文健康度的轮', { publishContextHealth: false }],
    ['委派轮', { delegationOrigin: { delegationId: 'delegation-1', actionFingerprint: 'fp-1' } }],
  ])('%s：目标照常结束，但不落开始卡也不落回执', async (_name, config) => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    const events = await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist: persistWith(repo), config });

    expect(goalEvents(events).at(-1)?.data).toMatchObject({ status: 'met' });
    expect(receiptEvents(events)).toHaveLength(0);
    expect(storedCards(rows(reopen()))).toEqual([]);
  });

  it('落库失败：记一条带原因的告警，回执仍随 message 事件送到眼前的会话', async () => {
    const persist = vi.fn(async (message: Message): Promise<void> => {
      if (message.id.startsWith('goal-end')) throw new Error('database is locked');
    });
    const events = await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist });

    expect(leaf.warn).toHaveBeenCalledWith('[AgentLoop] goal notice not persisted', {
      messageId: 'goal-end:u-1',
      reason: 'database is locked',
    });
    expect(receiptEvents(events).map((message) => message.id)).toEqual(['goal-end:u-1']);
  });

  it('keeps the completed run and stored receipt when sending the receipt event throws', async () => {
    const repo = openRepository();
    const opener = userRow('u-1', GOAL, T0);
    repo.addMessage(SESSION, opener);
    await expect(runGoal([opener], {
      script: 'complete',
      persist: persistWith(repo),
      onEvent: (event) => {
        if (event.type === 'message' && isGoalNoticeRow(event.data)) throw new Error('subscriber unavailable');
      },
    })).resolves.toEqual([]);
    expect(storedCards(rows(reopen())).map(({ kind }) => kind)).toEqual(['start', 'met']);
    expect(leaf.warn).toHaveBeenCalledWith('[AgentLoop] goal notice not emitted', {
      messageId: 'goal-end:u-1', reason: 'subscriber unavailable',
    });
  });

  it('run 返回之前一定等回执落库', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const persist = vi.fn(async (message: Message): Promise<void> => {
      if (message.id.startsWith('goal-end')) await gate;
    });
    let settled = false;
    const running = runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist }).then(() => { settled = true; });

    await vi.waitFor(() => expect(persist.mock.calls.some(([message]) => message.id === 'goal-end:u-1')).toBe(true));
    expect(settled).toBe(false);
    release();
    await running;
    expect(settled).toBe(true);
  });
});

describe('存储的卡片只用于展示', () => {
  it('开始卡、达成回执、中止回执都在的会话：web run 的消息与推理历史里没有卡片行，也没有卡片文本', async () => {
    let repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    await runGoal([userRow('u-1', GOAL, T0)], { script: 'complete', persist: persistWith(repo) });
    repo = reopen();
    const secondOpening = userRow('u-2', GOAL, Date.now());
    repo.addMessage(SESSION, secondOpening);
    await runGoal([...projectInferenceHistory(rows(repo)), secondOpening], {
      script: 'text',
      persist: persistWith(repo),
      config: { goalContract: { ...CONTRACT, maxTurns: 1 } },
    });

    const reloaded = rows(reopen());
    expect(storedCards(reloaded).map((card) => card.kind)).toEqual(['start', 'met', 'start', 'aborted']);
    const modelFacingIds = reloaded.filter((message) => !message.metadata?.goalNotice).map((message) => message.id);
    const projections: Array<[string, Message[]]> = [
      ['web run', projectInferenceHistory(toCachedSessionMessages(reloaded)) as Message[]],
      ['推理历史', projectInferenceHistory(reloaded)],
    ];
    for (const [name, history] of projections) {
      expect(history.some((message) => message.metadata?.goalNotice), name).toBe(false);
      expect(history.map((message) => message.id), name).toEqual(modelFacingIds);
      expect(JSON.stringify(history), name).not.toMatch(/goalNotice|reasonCode|GOAL_ABORT/);
    }
    // 界面照常投出四张卡。
    expect(cardNodes(reloaded).cards.map((card) => card.kind)).toEqual(['start', 'met', 'start', 'aborted']);
  });
});

describe('目标卡与会话分支账本（同一真实路径；分支仓储照线上接法启用）', () => {
  const CHILD = 'session-goal-notice-fork';

  /** 线上同一组仓储：审计、从回复建分支、回退与恢复都走它们各自的落库路径。 */
  function ledger() {
    const branchRepo = new ConversationBranchRepository(db!);
    const sessionsHaveProjectId = (db!.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>)
      .some((column) => column.name === 'project_id');
    return {
      audit: (sessionId: string) => branchRepo.auditLineage(
        sessionId,
        readConversationBoundary(db!, sessionsHaveProjectId, sessionId),
      ),
      forkAt: (anchorAssistantMessageId: string) => new SessionForkRepository(db!, branchRepo).createFork({
        sourceSessionId: SESSION,
        anchorAssistantMessageId,
        idempotencyKey: `fork-${CHILD}`,
        forkId: `fork-${CHILD}`,
        childSessionId: CHILD,
        childTitle: '项目周报 · 分支',
        workspaceMode: 'shared_current',
        contextDeliveryMode: 'validated_context_handoff',
      }),
      rewinds: () => new SessionRewindRepository(db!, branchRepo),
    };
  }

  it.each([
    ['目标达成', 'complete' as const, undefined, 'met'],
    ['到轮次上限中止', 'text' as const, { ...CONTRACT, maxTurns: 1 }, 'aborted'],
  ])('%s之后：分支账本健康，能从最后一条回复建分支，回退到目标那句再恢复也行', async (_name, script, goalContract, receiptKind) => {
    const repo = openRepository();
    repo.addMessage(SESSION, userRow('u-1', GOAL, T0));
    await runGoal([userRow('u-1', GOAL, T0)], {
      script,
      persist: persistWith(repo),
      ...(goalContract ? { config: { goalContract } } : {}),
    });
    const repoAfterRestart = reopen();

    // 账本按追加顺序记，审计按「时间戳、行号」读。开始卡是紧接着开启话追加的，时间戳必须相同：
    // 早一毫秒，两种顺序就对调，整个会话被隔离（从回复建分支、回退都用不了）。
    const branches = ledger();
    expect(branches.audit(SESSION)).toMatchObject({ status: 'healthy', issues: [] });

    const stored = repoAfterRestart.getMessages(SESSION);
    expect(stored.slice(0, 2).map((message) => [message.id, message.timestamp])).toEqual([['u-1', T0], ['goal-start:u-1', T0]]);
    expect(storedCards(stored).map((card) => card.kind)).toEqual(['start', receiptKind]);

    // 从最后一条回复建分支。子会话里的行是复制出来的，id 全部重新铸过：按 `goal-start:<开启话 id>` 对不上。
    // 复制的是库里到这条回复为止的前缀（中止时回执行排在收尾那句回复前面，也一起带过去）。
    const lastReply = stored.findLast((message) => message.role === 'assistant' && message.content.trim())!;
    const prefix = stored.slice(0, stored.indexOf(lastReply) + 1);
    const fork = branches.forkAt(lastReply.id);
    expect(fork.copiedMessageCount).toBe(prefix.length);
    expect(fork.messageMappings.at(-1)).toMatchObject({ sourceMessageId: lastReply.id });
    const child = repoAfterRestart.getMessages(CHILD);
    expect(child).toHaveLength(prefix.length);
    expect(child.every((message) => message.id.startsWith('msg_fork_'))).toBe(true);
    expect(child.map((message) => [message.role, message.content, message.timestamp]))
      .toEqual(prefix.map((message) => [message.role, message.content, message.timestamp]));
    const cardKinds = (messages: Message[]) => messages.filter(isGoalNoticeMessage).map((message) => message.metadata?.goalNotice?.kind);
    expect(cardKinds(child)).toEqual(cardKinds(prefix));
    expect(branches.audit(CHILD)).toMatchObject({ status: 'healthy', issues: [] });
    // 分支会话的画面：卡片一张不少，开始卡还是在那句请求上方；请求没丢也没挪位，后面照常是回复。
    const childView = cardNodes(child, CHILD);
    expect(childView.cards.map((card) => card.kind)).toEqual(['start', ...cardKinds(prefix).slice(1)]);
    expect(childView.order.slice(0, 2)).toEqual([child[1].id, child[0].id]);
    expect(childView.order.slice(2)).toEqual(cardNodes(child.slice(2), CHILD).order);

    // 回退到目标那句：开启话之后的全部收起——开始卡、回复、回执；请求自己留在原位。
    const rewinds = branches.rewinds();
    const rewind = rewinds.applyPromptRewind(SESSION, 'u-1', { ownerUserId: null });
    expect(rewind.hiddenMessageIds).toEqual(stored.slice(1).map((message) => message.id));
    expect(rewind.activeMessages.map((message) => message.id)).toEqual(['u-1']);
    expect(cardNodes(rewind.activeMessages)).toMatchObject({ order: ['u-1'], cards: [] });
    expect(branches.audit(SESSION)).toMatchObject({ status: 'healthy', issues: [] });

    // 恢复：两张卡各回来一张，行的顺序与回退前相同。
    const restore = rewinds.restorePromptRewind(SESSION, rewind.rewindId, Date.now(), null);
    expect(restore.activeMessages.map((message) => message.id)).toEqual(stored.map((message) => message.id));
    expect(cardNodes(restore.activeMessages).cards.map((card) => [card.id, card.kind]))
      .toEqual([['goal-start:u-1', 'start'], ['goal-end:u-1', receiptKind]]);
    expect(branches.audit(SESSION)).toMatchObject({ status: 'healthy', issues: [] });
  });
});
