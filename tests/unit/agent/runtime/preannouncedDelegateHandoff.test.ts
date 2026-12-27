import { networkReply } from '../../../../src/host/agent/runtime/foregroundNetworkTurn';
import { validateToolArgs } from '../../../../src/host/agent/runtime/toolArgsValidator';
import { delegateTaskSchema } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter.schema';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, ToolCall, ToolResult } from '../../../../src/shared/contract';
import type { Task } from '../../../../src/shared/contract/backgroundTask';
import { BACKGROUND_TASK_PREANNOUNCE } from '../../../../src/shared/constants/backgroundTaskPreannounce';
import type { ModelResponse } from '../../../../src/host/agent/loopTypes';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { ContextHealthState } from '../../../../src/host/agent/runtime/contextHealthState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { ConversationRuntime } from '../../../../src/host/agent/runtime/conversationRuntime';
import { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import {
  emitCommandCenterToolStart,
  finishCommandCenterPreannounce,
} from '../../../../src/host/agent/runtime/contextAssembly/sessionCommandCenterPreannounce';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import {
  BACKGROUND_HANDOFF_PENDING_REPLY,
  BACKGROUND_HANDOFF_PENDING_REPLY_EN,
} from '../../../../src/host/services/commandCenter/delegationGuidance';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import { projectTurns } from '../../../../src/renderer/hooks/useTurnProjection';
import { languages } from '../../../../src/renderer/i18n';
import { projectBackgroundReceipts } from '../../../../src/renderer/utils/backgroundReceiptProjection';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { ELSEWHERE_RULED_OUT, SUPPLIED_HOME_PAGES, UNCLEAR_PAGE_QUESTIONS } from '../../tools/foregroundPage.table';

const logState = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

const localeState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: logState,
  createLogger: () => logState,
}));

vi.mock('../../../../src/host/config/hostUiLocale', () => ({
  getHostUiLocale: () => localeState.language,
  getHostUiSurface: () => 'web',
}));

vi.mock('../../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));
vi.mock('../../../../src/host/lightMemory/sessionMetadata', () => ({ recordSessionEnd: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../../src/host/lightMemory/recentConversations', () => ({
  appendConversationSummary: vi.fn().mockResolvedValue(undefined),
  buildRecentConversationsBlock: vi.fn().mockResolvedValue(null),
  isLoopAutomationSummaryText: () => false,
}));
vi.mock('../../../../src/host/memory/desktopActivityUnderstandingService', () => ({
  getDesktopActivityUnderstandingService: () => ({
    ensureFreshData: vi.fn(),
    listTodoItems: vi.fn().mockReturnValue([]),
  }),
}));
vi.mock('../../../../src/host/memory/continuousLearningService', () => ({
  getContinuousLearningService: vi.fn(),
}));
vi.mock('../../../../src/host/services/toolSearch', () => ({
  getToolSearchService: () => ({ beginRound: vi.fn() }),
}));
vi.mock('../../../../src/host/services/skills/skillInvocationResolver', () => ({
  resolveSkillInvocation: vi.fn().mockResolvedValue(null),
  buildSkillInvocationContext: vi.fn(),
}));
vi.mock('../../../../src/host/lightMemory/conversationJudge', () => ({
  judgeConversation: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../../src/host/lightMemory/durableFactWriter', () => ({
  writeDurableFacts: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../src/host/session/completionSummaryService', () => ({
  buildCompletionSummaryRecord: vi.fn().mockResolvedValue({ id: 'summary-1', status: 'completed' }),
  persistCompletionSummaryRecord: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../../src/host/services/checkpoint/turnDiffService', () => ({
  captureTurnDiff: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../../src/host/services/surfaceExecution/keptBrowserRegistry', () => ({
  getKeptBrowserRegistry: () => ({ getParkedAlive: () => undefined }),
}));
vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    updateSession: vi.fn(),
    getSession: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services', () => ({
  getSessionManager: () => ({
    addMessage: vi.fn(),
    addMessageToSession: vi.fn().mockResolvedValue(undefined),
    getMessages: vi.fn().mockResolvedValue([]),
  }),
  getLangfuseService: () => ({
    startTrace: vi.fn(),
    startSpan: vi.fn(() => 'span-1'),
    startNestedSpan: vi.fn(() => 'span-nested'),
    endSpan: vi.fn(),
    endTrace: vi.fn(),
    logEvent: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
  }),
  getConfigService: () => ({
    getSettings: () => ({ ui: { language: localeState.language } }),
  }),
  getBudgetService: () => ({
    checkBudget: () => ({ alertLevel: 'normal', usagePercentage: 0, remaining: 100 }),
  }),
  BudgetAlertLevel: { NORMAL: 'normal', WARNING: 'warning', CRITICAL: 'critical' },
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessage: vi.fn(),
    addMessageToSession: vi.fn().mockResolvedValue(undefined),
    getMessages: vi.fn().mockResolvedValue([]),
  }),
}));

vi.mock('../../../../src/host/mcp/logCollector.js', () => ({
  logCollector: { agent: vi.fn(), browser: vi.fn(), tool: vi.fn() },
}));

const taskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => taskManagerHolder.manager,
}));

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents(): () => void {
    return () => {};
  }
}

const WORKSPACE = createWorkspaceScope('preannounce-handoff', [{
  sourceId: 'preannounce-handoff-root',
  path: '/tmp/preannounce-handoff-project',
  role: 'primary',
  access: 'read_write',
}]);

const allowTool: CanUseToolFn = async () => ({ allow: true });

interface HarnessOptions {
  /** Read web_fetch through the real executor against this response. */
  page?: { status: number; body: string };
  locale: 'zh' | 'en';
  userPrompt: string;
  withWorkspace?: boolean;
  invalidDelegate?: boolean;
  scriptedTurns: Array<{
    streamPreannounce?: boolean;
    response: ModelResponse;
  }>;
}

function buildRuntimeHarness(options: HarnessOptions) {
  localeState.language = options.locale;
  const events: AgentEvent[] = [];
  const persisted: Message[] = [];
  let messageSeq = 0;

  const userMessage: Message = {
    id: 'user-1',
    role: 'user',
    content: options.userPrompt,
    timestamp: 1,
  };
  const messages: Message[] = [userMessage];

  const ctx = {
    sessionId: `session-preannounce-${options.locale}`,
    runId: 'run-preannounce-1',
    userId: 'user-test',
    workingDirectory: '/tmp/preannounce-handoff-project',
    workspaceScope: options.withWorkspace === false ? undefined : WORKSPACE,
    foregroundToolFace: true,
    allowedToolNames: ['delegate_task', 'Read'],
    historyVisibility: 'visible',
    persistLongTermMemory: false,
    maxIterations: 8,
    autoApprovePlan: false,
    enableHooks: false,
    maxStopHookRetries: 3,
    maxToolCallRetries: 3,
    enableToolDeferredLoading: false,
    maxStructuredOutputRetries: 3,
    stepByStepMode: false,
    modelConfig: { provider: 'mock', model: 'scripted-model', apiKey: 'test', temperature: 0, maxTokens: 4096 },
    messages,
    turn: new TurnState(),
    control: new ControlState(),
    artifact: ArtifactState.forTest(),
    stats: RunStatsState.forTest({ traceId: 'trace-preannounce-handoff', runStartTime: 1 } as never),
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'hash-1' } as never),
    circuitBreaker: {
      isTripped: () => false,
      recordSuccess: vi.fn(),
      recordFailure: vi.fn(),
      reset: vi.fn(),
    },
    antiPatternDetector: {
      detect: vi.fn().mockReturnValue([]),
      reset: vi.fn(),
      detectFailedToolCallPattern: vi.fn().mockReturnValue(null),
    },
    goalTracker: {
      initialize: vi.fn(),
      shouldInject: vi.fn().mockReturnValue(false),
      buildInjection: vi.fn().mockReturnValue(''),
      recordAction: vi.fn(),
      getGoal: vi.fn().mockReturnValue(''),
      getGoalCheckpoint: vi.fn().mockReturnValue(null),
    },
    nudgeManager: {
      runNudgeChecks: vi.fn().mockReturnValue(false),
      runOutputValidation: vi.fn().mockReturnValue(false),
      getModifiedFiles: vi.fn().mockReturnValue(new Set<string>()),
      check: vi.fn().mockReturnValue(null),
      checkProgressState: vi.fn(),
      checkPostForceExecute: vi.fn(),
      reset: vi.fn(),
    },
    hookMessageBuffer: { append: vi.fn(), flush: vi.fn().mockReturnValue([]) },
    messageHistoryCompressor: { compress: vi.fn() },
    autoCompressor: { compress: vi.fn() },
    toolRegistry: { getTools: vi.fn().mockReturnValue([]), getTool: vi.fn() },
    modelRouter: {},
    turnTrace: {
      setTurn: vi.fn(),
      record: vi.fn(),
      flush: vi.fn(),
      getEvents: vi.fn().mockReturnValue([]),
    },
    turnQualityState: {},
    goalEvidenceState: { bounces: 0 },
    toolExecutor: { getExecutionTopology: () => 'main' },
    telemetryAdapter: { onTurnStart: vi.fn(), onTurnEnd: vi.fn(), onModelCall: vi.fn() },
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    persistentSystemContext: [],
    persistMessage: vi.fn(async (message: Message) => {
      persisted.push(message);
    }),
    onEvent: (event: AgentEvent) => {
      events.push(event);
    },
  } as unknown as RuntimeContext;

  let inferenceIndex = 0;
  const inferenceMock = vi.fn(async (): Promise<ModelResponse> => {
    const step = options.scriptedTurns[inferenceIndex];
    inferenceIndex += 1;
    if (!step) {
      throw new Error(`Unexpected inference call #${inferenceIndex}`);
    }
    const response: ModelResponse = {
      ...step.response,
      toolCalls: step.response.toolCalls?.map((call) => ({ ...call, arguments: { ...call.arguments } })),
    };

    let preannounce = ctx.turn.submissionCommandCenterPreannounce;
    if (step.streamPreannounce !== false && response.type === 'tool_use' && response.toolCalls?.length) {
      if (response.content?.trim()) {
        ctx.turn.appendStreamedContent(response.content);
      }
      for (const call of response.toolCalls) {
        preannounce = emitCommandCenterToolStart({
          toolName: call.name,
          locale: options.locale,
          commandCenterEnabled: true,
          streamedContent: ctx.turn.lastStreamedContent,
          existingPreannounce: preannounce,
          messages: ctx.messages,
          userMessage: options.userPrompt,
          emitPreview: (preview) => {
            if (ctx.turn.noteSubmissionCommandCenterPreannounce(preview)) {
              ctx.onEvent({
                type: 'message_delta',
                data: {
                  role: 'assistant',
                  path: 'content',
                  op: 'append',
                  text: preview,
                  turnId: ctx.turn.currentTurnId,
                  deltaSeq: ctx.turn.messageDeltaSeq,
                },
              });
            }
          },
          emitToolStart: () => {
            ctx.onEvent({
              type: 'stream_tool_call_start',
              data: { id: call.id, name: call.name, turnId: ctx.turn.currentTurnId },
            } as AgentEvent);
          },
        });
      }
    }
    return finishCommandCenterPreannounce(
      response,
      preannounce,
      options.userPrompt,
      ctx.turn,
      ctx.messages,
      ctx.persistMessage,
    );
  });

  const contextAssembly = {
    inference: inferenceMock,
    injectSystemMessage: vi.fn(),
    injectResearchModePrompt: vi.fn(),
    pushPersistentSystemContext: vi.fn(),
    checkAndAutoCompress: vi.fn().mockResolvedValue(undefined),
    addAndPersistMessage: vi.fn(async (message: Message) => {
      ctx.messages.push(message);
      persisted.push(message);
    }),
    generateId: vi.fn(() => `msg-${++messageSeq}`),
    stripInternalFormatMimicry: vi.fn((content: string) => content),
    updateContextHealth: vi.fn(),
    flushHookMessageBuffer: vi.fn(),
    maybeInjectThinking: vi.fn().mockResolvedValue(undefined),
  };

  const toolEngine = {
    resetRepairGate: vi.fn(),
    consecutiveErrors: 0,
    noProgressStopped: false,
    runtimeControl: { isPlanMode: () => false, setPlanMode: vi.fn() },
    executeToolsWithHooks: vi.fn(async (toolCalls: ToolCall[]): Promise<ToolResult[]> => {
      const results: ToolResult[] = [];
      for (const call of toolCalls) {
        if (call.name === 'delegate_task') {
          const validation = validateToolArgs(call.name, delegateTaskSchema.inputSchema,
            options.invalidDelegate ? { ...call.arguments, title_language: 'en' } : call.arguments);
          if (!validation.ok) {
            results.push({ toolCallId: call.id, success: false, error: validation.message });
            continue;
          }
          const toolCtx: ToolContext = {
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            turnId: ctx.turn.currentTurnId,
            currentToolCallId: call.id,
            sourceMessageId: userMessage.id,
            workingDir: ctx.workingDirectory,
            workspace: options.withWorkspace === false ? '' : WORKSPACE.primaryRoot,
            workspaceScope: options.withWorkspace === false ? undefined : WORKSPACE,
            abortSignal: ctx.control.runAbortController?.signal ?? new AbortController().signal,
            logger: logState as never,
            emit: ctx.onEvent,
          };
          const raw = await executeDelegateTask(call.arguments, toolCtx, allowTool, undefined, { includeTaskIds: true });
          results.push(raw.ok
            ? { toolCallId: call.id, success: true, output: raw.output, metadata: raw.meta }
            : { toolCallId: call.id, success: false, error: raw.error, metadata: { code: raw.code } });
        } else if (call.name === 'web_fetch' && options.page) {
          // The real executor and page reader. Only the network is replaced.
          const page = options.page;
          vi.stubGlobal('fetch', vi.fn(async () => new Response(page.body, { status: page.status, headers: { 'content-type': 'text/html' } })));
          const executor = new ToolExecutor({ workingDirectory: WORKSPACE.primaryRoot, requestPermission: async () => true });
          executor.setAuditEnabled(false);
          const read = await executor.execute('web_fetch', call.arguments, {
            sessionId: ctx.sessionId, foregroundToolFace: true, allowedToolNames: ctx.allowedToolNames, foregroundUserPrompt: options.userPrompt,
          });
          results.push({ toolCallId: call.id, success: read.success, output: read.output, error: read.error, metadata: read.metadata });
        } else if (call.name === 'web_fetch') {
          results.push({ toolCallId: call.id, success: false, metadata: { foregroundSignInRequired: true }, error: 'This page requires sign-in. Would you like me to open it in the background?' });
        } else {
          results.push({ toolCallId: call.id, success: true, output: `read:${call.name}` });
        }
      }
      return results;
    }),
  };

  const runFinalizer = new RunFinalizer(ctx);
  const learningPipeline = { learn: vi.fn() };
  runFinalizer.setModules(contextAssembly as never, learningPipeline as never);

  const runtime = new ConversationRuntime(ctx);
  runtime.setModules(toolEngine as never, contextAssembly as never, runFinalizer, learningPipeline as never);

  return { ctx, runtime, events, persisted, inferenceMock };
}

function makeDelegateCall(id: string, overrides: Record<string, unknown> = {}): ToolCall {
  return {
    id,
    name: 'delegate_task',
    arguments: {
      title: 'Delete neo-test.txt',
      short_name: '删文件',
      lane_key: 'delete-neo-test',
      submission_key: `sub-${id}`,
      prompt: 'Delete ~/Desktop/neo-test.txt',
      ...overrides,
    },
  };
}

describe('preannounced delegate_task foreground hand-off (single reply)', () => {
  let taskManager: FakeTaskManager;

  beforeEach(() => {
    vi.clearAllMocks();
    resetBackgroundTaskLedgerForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetSessionCommandCenterForTest();
    taskManager = new FakeTaskManager();
    taskManagerHolder.manager = taskManager;
  });

  afterEach(() => {
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  const verify = 'Verify online whether IANA still manages the example domains.';
  it.each<{ name: string; response: ModelResponse }>([
    { name: 'c5 missing call', response: { type: 'text', content: "I've handed this to a background task." } },
    { name: 'c5b invalid arguments', response: { type: 'tool_use', content: '', toolCalls: [
      makeDelegateCall('bad', { prompt: verify, title_language: 'en' }),
    ] } },
  ])('$name confirms only after a real task receipt', async ({ response }) => {
    const { runtime, persisted, events, inferenceMock } = buildRuntimeHarness({
      locale: 'en', userPrompt: verify, scriptedTurns: [{ response }],
    });
    await runtime.run(verify);
    expect(taskManager.startBackgroundTask).toHaveBeenCalledOnce();
    const receipt = persisted.findIndex(m => m.toolResults?.[0]?.success);
    expect(receipt).toBeGreaterThanOrEqual(0);
    expect(persisted.slice(0, receipt).filter(m => m.role === 'assistant' && m.content)).toEqual([]);
    expect(persisted.at(-1)?.content).toContain('started in the background');
    expect(persisted.find(m => m.toolCalls)?.toolCalls?.[0].arguments).not.toHaveProperty('title_language');
    expect(events.some(e => e.type === 'message_delta' && JSON.stringify(e).includes('handed'))).toBe(false);
    expect(inferenceMock).not.toHaveBeenCalled();
    expect(events.filter(e => e.type === 'turn_end')).toHaveLength(1);
  });

  // A model that answers "I cannot reach the web" must not be able to drop this request.
  const pages = '请总结 https://example.com 列出的前三个网页的内容';
  it.each([
    { locale: 'zh' as const, prompt: pages, reply: '已在后台开始读取这些网页' },
    { locale: 'zh' as const, prompt: '总结 https://example.com 链接到的详情页', reply: '已在后台开始读取这些网页' },
    { locale: 'zh' as const, prompt: 'https://example.com 的注册页写了什么', reply: '已在后台开始读取这些网页' },
    { locale: 'zh' as const, prompt: '看看 https://example.com 的标题和所有子页面的第一段', reply: '已在后台开始读取这些网页' },
    { locale: 'en' as const, prompt: 'Summarize the first three pages listed on https://example.com', reply: 'started reading those pages in the background' },
    { locale: 'en' as const, prompt: 'Summarize the pages https://example.com links to', reply: 'started reading those pages in the background' },
    { locale: 'en' as const, prompt: 'Summarize the first three pages listed on https://example.com/条目列表', reply: 'started reading those pages in the background' },
  ])('hands linked pages to one background task without asking the model: $prompt', async ({ locale, prompt, reply }) => {
    const { runtime, persisted, inferenceMock } = buildRuntimeHarness({
      locale, userPrompt: prompt, scriptedTurns: [{ response: { type: 'text', content: '我这一轮没法联网，读不到这个网页。' } }],
    });
    await runtime.run(prompt);
    expect(taskManager.startBackgroundTask).toHaveBeenCalledOnce();
    expect(inferenceMock).not.toHaveBeenCalled();
    expect(persisted.find(m => m.toolCalls)?.toolCalls?.[0]).toMatchObject({ name: 'delegate_task', arguments: { prompt } });
    expect(persisted.find(m => m.toolResults)?.toolResults?.[0].metadata?.sessionTask).toMatchObject({ outcome: 'accepted' });
    expect(persisted.at(-1)?.content).toContain(reply);
  });

  it('does not claim the linked pages are being read when no task starts', async () => {
    const { runtime, persisted } = buildRuntimeHarness({
      locale: 'zh', userPrompt: pages, withWorkspace: false, scriptedTurns: [],
    });
    await runtime.run(pages);
    expect(taskManager.startBackgroundTask).not.toHaveBeenCalled();
    expect(persisted.at(-1)?.content).toContain('没能确认');
  });

  it.each([
    'https://example.com 的标题是什么？',
    'https://example.com 这个商品详情页的标题是什么？',
    'https://example.com 详情页写了什么？',
    '总结一下 https://example.com 的首页',
    'How do I summarize the pages linked from https://example.com?',
    '我该怎么总结 https://example.com 链接到的详情页？',
    '不要联网，解释 https://example.com 列出的前三个网页的内容',
    '请总结 https://example.com 列出的前三个网页的内容，别交给后台',
    '先让我确认，再总结 https://example.com 列出的前三个网页的内容',
    '按刚才的格式总结 https://example.com 列出的前三个网页',
    '让溯真总结 https://example.com 列出的前三个网页的内容',
    '请溯真总结 https://example.com 列出的前三个网页的内容',
    'Ask Suzhen to summarize the first three pages listed on https://example.com',
    'Have Suzhen summarize the pages https://example.com links to',
    'https://example.com 列出的前三个网页，请溯真总结',
    '总结 https://example.com 列出的前三个网页，做成 PPT',
    '打开 https://example.com，点按钮后告诉我出现了什么',
    'Ask me before you summarize the first three pages listed on https://example.com',
    ...[...SUPPLIED_HOME_PAGES, ...UNCLEAR_PAGE_QUESTIONS].map(([question]) => question),
    ...ELSEWHERE_RULED_OUT, 'Explain https://example.com offline.',
  ])('leaves the decision to the model for %s', async (prompt) => {
    const { runtime, inferenceMock } = buildRuntimeHarness({
      locale: 'zh', userPrompt: prompt, scriptedTurns: [{ response: { type: 'text', content: '好的。' } }],
    });
    await runtime.run(prompt);
    expect(inferenceMock).toHaveBeenCalled();
    expect(taskManager.startBackgroundTask).not.toHaveBeenCalled();
  });

  it('reports a repeated online check as still running without starting another task', async () => {
    const options = { locale: 'en' as const, userPrompt: verify, scriptedTurns: [] };
    await buildRuntimeHarness(options).runtime.run(verify);
    const { runtime, persisted, inferenceMock } = buildRuntimeHarness(options);
    await runtime.run(verify);
    expect(taskManager.startBackgroundTask).toHaveBeenCalledOnce();
    expect(persisted.find(m => m.toolResults)?.toolResults?.[0].metadata?.sessionTask).toMatchObject({ outcome: 'reused' });
    expect(persisted.at(-1)?.content).toContain('still in progress');
    expect(inferenceMock).not.toHaveBeenCalled();
  });

  it('distinguishes a queued duplicate, a decline, and an unanswered overflow card', () => {
    const { ctx } = buildRuntimeHarness({ locale: 'en', userPrompt: verify, scriptedTurns: [] });
    const call = makeDelegateCall('verify');
    const reply = (sessionTask?: unknown) => networkReply(ctx, [call], [{
      toolCallId: call.id, success: true, metadata: { sessionTask },
    }], call);
    expect(reply({ outcome: 'reused', tasks: [{ taskId: 'existing', status: 'queued' }] })).toContain('already queued');
    expect(reply({ outcome: 'declined', tasks: [] })).toContain('did not create');
    expect(reply()).toBeUndefined();
    expect(reply({ outcome: 'reused', tasks: [{ taskId: 'old', status: 'completed' }] })).toBeUndefined();
  });

  it.each(['missing workspace', 'schema rejection'])('never confirms verification on %s', async failure => {
    const { runtime, persisted } = buildRuntimeHarness({
      locale: 'en', userPrompt: verify, withWorkspace: failure !== 'missing workspace', invalidDelegate: failure === 'schema rejection',
      scriptedTurns: [{ response: { type: 'text', content: "I've handed this to a background task." } }],
    });
    await runtime.run(verify);
    expect(taskManager.startBackgroundTask).not.toHaveBeenCalled();
    expect(persisted.at(-1)?.content).toContain('could not confirm');
    if (failure === 'schema rejection') expect(persisted.find(m => m.toolResults)?.toolResults?.[0].error).toContain('title_language');
    expect(persisted.filter(m => m.role === 'assistant' && m.content)).toHaveLength(1);
  });

  it('offers to open the page for the user to sign in', async () => {
    const userPrompt = 'What is the title of https://example.com/members?';
    const { runtime, ctx, persisted } = buildRuntimeHarness({
      locale: 'en', userPrompt, scriptedTurns: [
        { response: { type: 'tool_use', content: '', toolCalls: [
          { id: 'page', name: 'web_fetch', arguments: { url: 'https://example.com/members' } },
        ] } },
        { response: { type: 'text', content: '[Open it so I can sign in](!send)' } },
      ],
    });
    ctx.allowedToolNames?.push('web_fetch');
    await runtime.run(userPrompt);
    expect(persisted.at(-1)?.content).toContain('[Open it in the background so you can sign in](!send)');
    expect(taskManager.startBackgroundTask).not.toHaveBeenCalled();
  });

  // Recorded from a real run: the model misplaced the brackets, so nothing could be clicked.
  const malformedOffer = '这个地址打不开。\n\n要不要我[用浏览器后台打开看看](用浏览器后台打开这个地址看看有没有内容)!send)';
  const readPage = async (locale: 'zh' | 'en', userPrompt: string, url: string, page: { status: number; body: string }, answer = malformedOffer) => {
    const harness = buildRuntimeHarness({
      locale, userPrompt, page, scriptedTurns: [
        { response: { type: 'tool_use', content: '', toolCalls: [{ id: 'page', name: 'web_fetch', arguments: { url, prompt: 'Read it' } }] } },
        { response: { type: 'text', content: answer } },
      ],
    });
    harness.ctx.allowedToolNames?.push('web_fetch');
    try {
      await harness.runtime.run(userPrompt);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(taskManager.startBackgroundTask).not.toHaveBeenCalled();
    return String(harness.persisted.at(-1)?.content);
  };

  it.each([
    ['zh', 'https://example.com/index.html 的首页写了什么', 404, '这个地址上没有页面，我没读到内容。\n\n[在后台打开这个网页](!send)'],
    ['zh', 'https://example.com/index.html 的首页写了什么', 503, '这个网站暂时出了问题，我没读到内容。\n\n[在后台打开这个网页](!send)'],
    ['zh', 'https://example.com/index.html 的首页写了什么', 403, '我没能读到这个网页的内容。\n\n[在后台打开这个网页](!send)'],
    ['en', 'What does the home page of https://example.com/index.html say?', 404, 'There is no page at that address, so I couldn’t read it.\n\n[Open this page in the background](!send)'],
    ['en', 'What does the home page of https://example.com/index.html say?', 503, 'The site is having a temporary problem, so I couldn’t read this page.\n\n[Open this page in the background](!send)'],
    ['en', 'What does the home page of https://example.com/index.html say?', 403, 'I couldn’t read this page.\n\n[Open this page in the background](!send)'],
  ] as const)('explains a failed read with one usable background choice (%s: %s, HTTP %s)', async (locale, userPrompt, status, expected) => {
    const reply = await readPage(locale, userPrompt, 'https://example.com/index.html', { status, body: '<title>Invented</title>' });
    expect(reply).toBe(expected);
    expect(reply.match(/\[[^\]]+\]\(!send\)/g)).toHaveLength(1);
    expect(reply.replace(/\[[^\]]+\]\(!send\)/, '')).not.toContain('!send');
  }, 15000);

  it('does not offer the background after the user declined it', async () => {
    const reply = await readPage('zh', '看看 https://example.com/a 的标题是什么，不要放到后台', 'https://example.com/a', { status: 404, body: '' });
    expect(reply).toBe('这个地址上没有页面，我没读到内容。');
  });

  it('keeps the sign-in wording and leaves a successful read to the model', async () => {
    const question = 'https://example.com/a 的标题是什么？';
    expect(await readPage('zh', question, 'https://example.com/a', { status: 401, body: '' }))
      .toBe('这个页面需要你登录，我还没读到内容。\n\n[在后台打开页面，由你登录](!send)');
    expect(await readPage('zh', question, 'https://example.com/a', { status: 200, body: '<title>周报</title><p>正文</p>' }, '周报')).toBe('周报');
  });

  it.each([
    {
      locale: 'zh' as const,
      userPrompt: '帮我把桌面的测试文件删掉',
      expectedPreview: BACKGROUND_TASK_PREANNOUNCE.zh.named.replace('{title}', '帮我把桌面的测试文件删掉'),
    },
    {
      locale: 'en' as const,
      userPrompt: 'Please delete the test file',
      expectedPreview: BACKGROUND_TASK_PREANNOUNCE.en.generic,
    },
  ])('ends after accepted delegate_task in %s without a second inference', async ({ locale, userPrompt, expectedPreview }) => {
    const { ctx, runtime, events, inferenceMock } = buildRuntimeHarness({
      locale,
      userPrompt,
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: '',
            toolCalls: [makeDelegateCall('call-delegate-1')],
          },
        },
        {
          response: {
            type: 'text',
            content: 'Duplicate hand-off sentence that must not run.',
          },
        },
      ],
    });

    await runtime.run(userPrompt);

    expect(inferenceMock).toHaveBeenCalledTimes(1);
    const assistantRows = ctx.messages.filter((message) => message.role === 'assistant');
    expect(assistantRows).toHaveLength(1);
    expect(assistantRows[0].content).toBe(expectedPreview);
    expect(assistantRows[0].metadata?.backgroundTaskPreannounce?.text).toBe(expectedPreview);
    expect(assistantRows[0].content).not.toContain(BACKGROUND_HANDOFF_PENDING_REPLY);
    expect(assistantRows[0].content).not.toContain(BACKGROUND_HANDOFF_PENDING_REPLY_EN);

    const eventTypes = events.map((event) => event.type);
    expect(eventTypes).toContain('turn_end');
    expect(eventTypes).toContain('agent_complete');
    expect(eventTypes).not.toContain('error');
    expect(logState.info).toHaveBeenCalledWith(
      'Ending foreground turn after preannounced delegate_task handoff',
      expect.objectContaining({
        sessionId: ctx.sessionId,
        toolCallId: 'call-delegate-1',
        outcome: 'accepted',
      }),
    );
  });

  it('ends after queued delegate_task without a second inference', async () => {
    const sessionId = 'session-preannounce-en';
    await getSessionCommandCenter().spawn({
      sessionId,
      title: 'Existing work on same lane',
      shortName: 'Existing',
      laneKey: 'shared-lane',
      submissionKey: 'sub-existing-running',
      prompt: 'Run existing job',
      workspaceScope: WORKSPACE,
    });

    const { ctx, runtime, events, inferenceMock } = buildRuntimeHarness({
      locale: 'en',
      userPrompt: 'Summarize the weekly notes',
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: '',
            toolCalls: [makeDelegateCall('call-delegate-queued', {
              lane_key: 'shared-lane',
              submission_key: 'sub-queued-next',
            })],
          },
        },
        {
          response: {
            type: 'text',
            content: 'Should not run second inference for queued hand-off.',
          },
        },
      ],
    });

    await runtime.run('Summarize the weekly notes');

    expect(inferenceMock).toHaveBeenCalledTimes(1);
    expect(ctx.messages.filter((message) => message.role === 'assistant')).toHaveLength(1);
    expect(events.map((event) => event.type)).toContain('agent_complete');
    expect(logState.info).toHaveBeenCalledWith(
      'Ending foreground turn after preannounced delegate_task handoff',
      expect.objectContaining({
        toolCallId: 'call-delegate-queued',
        outcome: 'queued',
      }),
    );
  });

  it('runs the second inference when delegation is not created (missing workspace)', async () => {
    const failureReply = 'I could not start the background task because no workspace folder is selected.';
    const { ctx, runtime, events, inferenceMock } = buildRuntimeHarness({
      locale: 'en',
      userPrompt: 'Please delete the test file',
      withWorkspace: false,
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: '',
            toolCalls: [makeDelegateCall('call-delegate-no-ws')],
          },
        },
        {
          response: {
            type: 'text',
            content: failureReply,
          },
        },
      ],
    });

    await runtime.run('Please delete the test file');

    expect(inferenceMock).toHaveBeenCalledTimes(2);
    const assistantRows = ctx.messages.filter((message) => message.role === 'assistant');
    expect(assistantRows).toHaveLength(2);
    expect(assistantRows[1].content).toBe(failureReply);
    expect(events.map((event) => event.type)).toContain('agent_complete');
  });

  it('runs the second inference when delegate_task returns reused', async () => {
    const sessionId = 'session-preannounce-en';
    await getSessionCommandCenter().spawn({
      sessionId,
      title: 'Already running task',
      shortName: 'Running',
      laneKey: 'reuse-lane',
      submissionKey: 'sub-reused-same',
      prompt: 'Already running job',
      workspaceScope: WORKSPACE,
    });

    const reusedReply = 'That background task is already running.';
    const { ctx, runtime, inferenceMock } = buildRuntimeHarness({
      locale: 'en',
      userPrompt: 'Summarize the weekly notes',
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: '',
            toolCalls: [makeDelegateCall('call-delegate-reused', {
              lane_key: 'reuse-lane',
              submission_key: 'sub-reused-same',
            })],
          },
        },
        {
          response: {
            type: 'text',
            content: reusedReply,
          },
        },
      ],
    });

    await runtime.run('Summarize the weekly notes');

    expect(inferenceMock).toHaveBeenCalledTimes(2);
    const assistantRows = ctx.messages.filter((message) => message.role === 'assistant');
    expect(assistantRows).toHaveLength(2);
    expect(assistantRows[1].content).toBe(reusedReply);
  });

  it('runs the second inference when another tool call accompanies delegate_task in the same response', async () => {
    const combinedReply = 'Started the background task and read the file.';
    const { ctx, runtime, inferenceMock } = buildRuntimeHarness({
      locale: 'en',
      userPrompt: 'Summarize the weekly notes',
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: '',
            toolCalls: [
              makeDelegateCall('call-delegate-multi'),
              { id: 'call-read-1', name: 'Read', arguments: { path: 'notes.md' } },
            ],
          },
        },
        {
          response: {
            type: 'text',
            content: combinedReply,
          },
        },
      ],
    });

    await runtime.run('Summarize the weekly notes');

    expect(inferenceMock).toHaveBeenCalledTimes(2);
    const assistantRows = ctx.messages.filter((message) => message.role === 'assistant');
    expect(assistantRows).toHaveLength(2);
    expect(assistantRows[1].content).toBe(combinedReply);
  });

  it('runs the second inference when no preview was published before delegate_task', async () => {
    const secondReply = 'Handed off to a background task.';
    const { ctx, runtime, inferenceMock } = buildRuntimeHarness({
      locale: 'en',
      userPrompt: 'Summarize the weekly notes',
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: 'Let me check that for you.',
            toolCalls: [makeDelegateCall('call-delegate-no-preview')],
          },
        },
        {
          response: {
            type: 'text',
            content: secondReply,
          },
        },
      ],
    });

    await runtime.run('Summarize the weekly notes');

    expect(inferenceMock).toHaveBeenCalledTimes(2);
    expect(ctx.messages.filter((message) => message.role === 'assistant')).toHaveLength(2);
  });

  it('retracting preview on cancel and marking interrupted handoff preserve existing renderer projection', async () => {
    const userPrompt = 'Summarize the weekly notes';
    const { ctx, runtime } = buildRuntimeHarness({
      locale: 'en',
      userPrompt,
      scriptedTurns: [
        {
          response: {
            type: 'tool_use',
            content: '',
            toolCalls: [makeDelegateCall('call-delegate-cancel')],
          },
        },
      ],
    });

    await runtime.run(userPrompt);

    const assistant = ctx.messages.find((message) => message.role === 'assistant')!;
    const tool = ctx.messages.find((message) => message.role === 'tool')!;
    const taskId = ((tool.toolResults?.[0].metadata?.sessionTask as { tasks?: Array<{ taskId?: string }> })?.tasks?.[0]?.taskId) ?? 'task-1';
    const hydratedDispatch: Message = {
      ...assistant,
      toolCalls: assistant.toolCalls?.map((call) => ({
        ...call,
        result: tool.toolResults?.find((res) => res.toolCallId === call.id),
      })),
    };

    const cancelledTask: Task = {
      id: taskId,
      source: 'session_command_center',
      title: userPrompt,
      status: 'cancelled',
      createdAt: 2,
      updatedAt: 3,
      events: [],
      outputRefs: [],
    };
    const cancelledProjection = projectBackgroundReceipts(
      projectTurns([ctx.messages[0], hydratedDispatch], ctx.sessionId, false),
      [cancelledTask],
      [],
      languages.en,
    );
    const cancelledTexts = cancelledProjection.turns.flatMap((turn) => turn.nodes)
      .filter((node) => node.type === 'assistant_text');
    expect(cancelledTexts.map((node) => node.content)).toEqual(['']);
    expect(cancelledTexts[0].metadata?.backgroundTaskPreannounce).toBeUndefined();

    const interruptedTask: Task = {
      ...cancelledTask,
      status: 'failed',
      failure: { message: 'Interrupted', reason: 'session_command_task_interrupted_by_restart' },
    };
    const withModelNote: Message = {
      ...hydratedDispatch,
      content: `${hydratedDispatch.content}\nI will report back when it finishes.`,
      contentParts: undefined,
    };
    const interruptedProjection = projectBackgroundReceipts(
      projectTurns([ctx.messages[0], withModelNote], ctx.sessionId, false),
      [interruptedTask],
      [],
      languages.en,
    );
    const interruptedTexts = interruptedProjection.turns.flatMap((turn) => turn.nodes)
      .filter((node) => node.type === 'assistant_text');
    expect(interruptedTexts[0].content).toBe('I will report back when it finishes.');
    expect(interruptedTexts[0].metadata?.backgroundHandoffEnded).toBe('interrupted');
  });
});
