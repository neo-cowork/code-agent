// 前台收窄的每一类都必须当场放行，或在同一轮交给生产 delegate_task。
// 豁免：plan-exit 兜底、角色边界、无人值守轮、foregroundToolFace 为 false。
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ModelResponse } from '../../../../src/host/agent/loopTypes';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import { ContextEventLedger } from '../../../../src/host/context/contextEventLedger';
import type { RunFinalizer } from '../../../../src/host/agent/runtime/runFinalizer';
import type { Message, ToolCall, ToolResult } from '../../../../src/shared/contract';
import type { AgentEvent } from '../../../../src/shared/contract';
import type { TaskManagerEvent } from '../../../../src/host/task/TaskManager';
import { settleForegroundToolDenial } from '../../../../src/host/agent/runtime/foregroundDenialHandoff';
import { getHostUiLocale } from '../../../../src/host/config/hostUiLocale';
import { getInabilityReplyGuidance } from '../../../../src/shared/inabilityReplyContract';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import { ToolExecutionEngine } from '../../../../src/host/agent/runtime/toolExecutionEngine';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { createRunContext } from '../../../../src/host/runtime/runContext';
import { getDefaultWorkDirectory } from '../../../../src/host/config/configPaths';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import { createBrowserShellDetourScope } from '../../../../src/host/tools/browserShellDetourGate';
import { browserPool } from '../../../../src/host/services/infra/browserPool';
import { getKeptBrowserRegistry } from '../../../../src/host/services/surfaceExecution/keptBrowserRegistry';
import {
  BACKGROUND_HANDOFF_PENDING_REPLY,
  BACKGROUND_HANDOFF_SENTENCE,
  BACKGROUND_HANDOFF_SENTENCE_EN,
  BACKGROUND_REFUSED_GUIDANCE,
  BACKGROUND_REFUSED_REPLY,
  BACKGROUND_REFUSED_REPLY_EN,
  BACKGROUND_STILL_RUNNING_SENTENCE,
  BACKGROUND_STILL_RUNNING_SENTENCE_EN,
  OUT_OF_SCOPE_REPLY,
  OUT_OF_SCOPE_REPLY_EN,
  buildDelegatedTaskPrompt,
} from '../../../../src/host/services/commandCenter/delegationGuidance';
import { buildGuestChannelAccessNote } from '../../../../src/host/channels/channelGuestToolPolicy';
import { CHANNEL_REPLY_STYLE_INSTRUCTION } from '../../../../src/host/channels/channelReplyBrevity';
import { wrapWithTurnSystemContext } from '../../../../src/shared/utils/turnScaffold';
import {
  getToolLedgerSink,
  setToolLedgerSink,
  type ToolLedgerSink,
} from '../../../../src/host/tools/toolLedgerSink';

const logState = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: logState,
  createLogger: () => logState,
}));

vi.mock('../../../../src/host/config/hostUiLocale', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/host/config/hostUiLocale')>()),
  getHostUiLocale: vi.fn(() => 'zh'),
}));

vi.mock('../../../../src/host/services', () => ({
  getSessionManager: () => ({ addMessage: vi.fn(), addMessageToSession: vi.fn(), getMessages: vi.fn().mockResolvedValue([]) }),
  getLangfuseService: () => ({ startNestedSpan: vi.fn(), endSpan: vi.fn() }),
  getConfigService: vi.fn(),
  getAuthService: vi.fn(),
  getBudgetService: vi.fn(),
  BudgetAlertLevel: {},
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessage: vi.fn(),
    addMessageToSession: vi.fn(),
    getMessages: vi.fn().mockResolvedValue([{ id: 'user-1', role: 'user', content: 'db-original' }]),
  }),
}));

vi.mock('../../../../src/host/services/git/fileWatcherService', () => ({
  getFileWatcherService: () => ({ getRecentExternalChanges: vi.fn().mockReturnValue([]), markAsAgentModified: vi.fn() }),
}));

vi.mock('../../../../src/host/services/git/gitStatusService', () => ({
  getGitStatusService: () => ({ onPostToolUse: vi.fn() }),
}));

vi.mock('../../../../src/host/services/citation/citationService', () => ({
  getCitationService: () => ({ extractAndStore: vi.fn().mockReturnValue([]) }),
}));

vi.mock('../../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({ getToolAnnotationsMap: () => new Map(), getToolDefinitions: () => [], parseMCPToolName: () => null }),
}));

const taskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));
vi.mock('../../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => taskManagerHolder.manager,
}));

import { getPermissionModeManager, resetPermissionModeManager } from '../../../../src/host/permissions/modes';
import { MessageProcessor } from '../../../../src/host/agent/runtime/messageProcessor';
import { getTextForegroundToolNamesForPrompt } from '../../../../src/host/app/sessionCommandCenterBrain';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import {
  getSessionTaskConcurrencyPool,
  resetSessionTaskConcurrencyPoolForTest,
} from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  interruptBackgroundTask = vi.fn().mockResolvedValue(true);
  cancelBackgroundTask = vi.fn().mockResolvedValue(true);
  observeAgentEvents(_observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    return () => {};
  }
  emitCancelled(taskId: string, sessionId: string): void {
    this.emit('task_cancelled', { type: 'task_cancelled', sessionId, data: { taskId } } satisfies TaskManagerEvent);
  }
}

const WORKSPACE = createWorkspaceScope('fg-handoff', [{
  sourceId: 'fg-handoff-root',
  path: '/tmp/fg-handoff-project',
  role: 'primary',
  access: 'read_write',
}]);

const ledgerEvents: Array<Record<string, unknown>> = [];
let previousSink: ToolLedgerSink;
const EVENT_PROC = { endSpan: vi.fn() } as never;

function buildCtx(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'runtime-session-1',
    runId: 'run-1',
    workingDirectory: '/tmp/code-agent-test',
    messages: [] as Message[],
    artifact: ArtifactState.forTest(),
    modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'hash-1' } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 'turn-1', currentIterationSpanId: 'iteration-1' } as never),
    turnQualityState: {},
    control: ControlState.forTest({} as never),
    stats: RunStatsState.forTest({ traceId: 'trace-1', totalToolCallCount: 0 } as never),
    nudgeManager: {
      runNudgeChecks: vi.fn(() => false),
      runOutputValidation: vi.fn(() => false),
      getModifiedFiles: vi.fn(() => new Set<string>()),
      trackModifiedFile: vi.fn(),
      checkProgressState: vi.fn(),
      checkPostForceExecute: vi.fn(),
    },
    antiPatternDetector: {
      trackToolFailure: vi.fn(),
      clearToolFailure: vi.fn(),
      trackDuplicateCall: vi.fn(),
      trackFileReread: vi.fn(),
      trackToolExecution: vi.fn(),
      trackReadOnlyShellCommand: vi.fn(),
      isReadOnlyShellCommand: vi.fn().mockReturnValue(false),
      preflightReadOnlyToolExecution: vi.fn().mockReturnValue(null),
      preflightReadOnlyShellCommand: vi.fn().mockReturnValue(null),
      generateHardLimitError: vi.fn(),
    },
    circuitBreaker: { recordFailure: vi.fn().mockReturnValue(false), recordSuccess: vi.fn(), generateWarningMessage: vi.fn(), generateUserErrorMessage: vi.fn() },
    goalTracker: { recordAction: vi.fn() },
    turnTrace: { setTurn: vi.fn(), record: vi.fn(), flush: vi.fn(), getEvents: vi.fn().mockReturnValue([]) },
    onEvent: vi.fn(),
    telemetryAdapter: { onTurnStart: vi.fn(), onModelCall: vi.fn(), onToolCallStart: vi.fn(), onToolCallEnd: vi.fn(), onTurnEnd: vi.fn() },
    toolExecutor: { execute: vi.fn() },
    enableHooks: true,
    enableDeliveryCritic: false,
    maxToolCallRetries: 2,
    ...overrides,
  };
}

function buildDeps(ctx: { messages: Message[] }) {
  const persisted: Message[] = [];
  const injected: string[] = [];
  const contextAssembly = {
    generateId: vi.fn(() => `msg-${persisted.length + 1}`),
    addAndPersistMessage: vi.fn(async (message: Message) => { persisted.push(message); ctx.messages.push(message); }),
    injectSystemMessage: vi.fn((msg: string) => { injected.push(msg); }),
    pushPersistentSystemContext: vi.fn(),
    stripInternalFormatMimicry: vi.fn((value: string) => value),
    flushHookMessageBuffer: vi.fn(),
    updateContextHealth: vi.fn(),
    checkAndAutoCompress: vi.fn(),
    maybeInjectThinking: vi.fn(),
    getCurrentAttachments: vi.fn(() => []),
    formatArtifactRepairToolResultContent: vi.fn((_r: ToolResult, output: string) => output),
  };
  const runFinalizer = { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn(), autoAdvanceTodos: vi.fn() };
  return { contextAssembly, runFinalizer, persisted, injected };
}

function responseOf(calls: Array<{ id: string; name: string; arguments: Record<string, unknown> }>): ModelResponse {
  return { type: 'tool_use', content: '', toolCalls: calls } as unknown as ModelResponse;
}

function prepare(prompt: string, overrides: Record<string, unknown> = {}, turnId = 'turn-1') {
  const ctx = buildCtx({
    foregroundToolFace: true,
    workspaceScope: WORKSPACE,
    allowedToolNames: getTextForegroundToolNamesForPrompt(prompt),
    messages: [{ id: 'user-1', role: 'user', content: prompt, timestamp: Date.now() }] as Message[],
    ...overrides,
  });
  (ctx.turn as TurnState).beginRun(prompt);
  (ctx.turn as TurnState).beginTurn(turnId, 'iteration-1');
  return ctx;
}

function assistantTexts(ctx: { onEvent: ReturnType<typeof vi.fn> }): string[] {
  return ctx.onEvent.mock.calls
    .map(([event]) => event as { type: string; data: Message })
    .filter((event) => event.type === 'message' && event.data.role === 'assistant' && !event.data.toolCalls?.length)
    .map((event) => event.data.content);
}

describe('foreground narrowing gate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    taskManagerHolder.manager = new FakeTaskManager();
    previousSink = getToolLedgerSink();
    ledgerEvents.length = 0;
    setToolLedgerSink({
      appendPermissionDecision: () => {},
      appendToolExecutionBegin: (input) => { ledgerEvents.push({ phase: 'begin', ...input }); },
      appendToolExecutionComplete: (input) => { ledgerEvents.push({ phase: 'complete', ...input }); },
    });
  });

  afterEach(() => {
    setToolLedgerSink(previousSink);
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  describe('handoff after a browser window was parked', () => {
    const sessionId = 'parked-browser-session';
    const earlierRequest = '读取图书馆本周值班。等我登录后告诉我分馆、时间和人员。';
    const continuation = '好了，继续';
    const url = 'http://127.0.0.1:18752/late';
    const title = '东桥图书馆 · 西馆本周值班';
    const registry = getKeptBrowserRegistry();

    async function spawnHandoff(
      parkedState: 'alive' | 'reclaimed' | 'absent',
      userText = continuation,
      call: ToolCall = { id: 'resume-browser', name: 'Browser', arguments: { action: 'get_content' } },
    ) {
      using _alive = vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
      if (parkedState !== 'absent') {
        registry.register({
          conversationId: sessionId,
          serviceKey: 'roster-window',
          url,
          title,
          keptAt: 5,
          parkedForUser: true,
          browserService: { listTabs: () => [{}] },
        });
        if (parkedState === 'reclaimed') registry.unpark(sessionId);
      }
      const ctx = prepare(userText, {
        sessionId,
        messages: [
          { id: 'old', role: 'user', content: 'Earlier unrelated request', timestamp: 1 },
          { id: 'roster', role: 'user', content: earlierRequest, timestamp: 2 },
          { id: 'rewound', role: 'user', content: 'Discarded request', visibility: 'rewound', timestamp: 3 },
          { id: 'meta', role: 'user', content: 'Internal turn', isMeta: true, timestamp: 4 },
          { id: 'equal', role: 'user', content: 'At parking time', timestamp: 5 },
          { id: 'user-1', role: 'user', content: userText, timestamp: 6 },
        ] satisfies Message[],
      });
      const { contextAssembly } = buildDeps(ctx);
      expect(await settleForegroundToolDenial({
        ctx: ctx as unknown as RuntimeContext,
        contextAssembly: contextAssembly as unknown as ContextAssembly,
        guard: { toolCallRetryCount: 0 },
        response: responseOf([call]),
        toolCalls: [call],
        planModeActive: () => false,
      })).toBe('break');
      expect(getSessionCommandCenter().list(sessionId)).toHaveLength(1);
      return getSessionCommandCenter().list(sessionId)[0]!;
    }

    afterEach(() => registry.unpark(sessionId));

    it('names the task after the earlier request and carries the current page into the prompt', async () => {
      const task = await spawnHandoff('alive');
      expect(task.title).toBe('读取图书馆本周值班');
      expect(task.prompt).toContain(`<original_user_request context_only="true">\n${earlierRequest}\n\n${continuation}\n</original_user_request>`);
      expect(task.prompt).toContain(`<drafted_task_plan>\n${continuation}\n\n`);
      expect(task.prompt).toContain(`"${title}" <${url}>`);
      expect(task.prompt).toContain('Do not navigate again');
    });

    it.each(['absent', 'reclaimed'] as const)('preserves the exact handoff prompt when the parked window is %s', async (state) => {
      const task = await spawnHandoff(state);
      expect(task.title).toBe('好了，继续');
      expect(task.prompt).toBe(buildDelegatedTaskPrompt(continuation, continuation));
    });

    it.each([
      '用命令行数一下 ~/Downloads 里有几个 PDF 文件',
      '继续之前，先帮我抓一下 https://example.com/news 的标题',
      '继续帮我数 PDF',
      'continue counting PDFs',
      '我已经登录了，先帮我数 PDF',
      '好了继续吧，再数一下 PDF',
      "I'm done, please count the PDFs",
      '好，帮我数 PDF',
      '嗯，帮我数 PDF',
    ])('hands off a new request independently while keeping the parked window: %s', async (userText) => {
      const task = await spawnHandoff('alive', userText, {
        id: 'new-request',
        name: 'Bash',
        arguments: { command: 'ls' },
      });
      expect(task.title).not.toBe('读取图书馆本周值班');
      expect(task.prompt).toBe(buildDelegatedTaskPrompt(userText, userText));
      expect(task.prompt).not.toContain('Do not navigate again');
      expect(task.prompt).not.toContain(url);
      using _alive = vi.spyOn(browserPool, 'isServiceAlive').mockReturnValue(true);
      expect(registry.getParkedAlive(sessionId)?.url).toBe(url);
    });

    it.each([
      '好',
      '嗯',
      ' 好！ ',
      '嗯。',
      'done, continue',
      '登录好了',
      '我登录好了',
      '已经登录了',
      '我已经登录了',
      '好了继续吧',
      'ok 继续',
      "I'm done",
      'done, please continue',
    ])('resumes the parked page for %s', async (userText) => {
      const task = await spawnHandoff('alive', userText);
      const reply = userText.trim();
      expect(task.title).toBe('读取图书馆本周值班');
      expect(task.prompt).toContain(`<original_user_request context_only="true">\n${earlierRequest}\n\n${reply}\n</original_user_request>`);
      expect(task.prompt).toContain(`<drafted_task_plan>\n${reply}\n\n`);
      expect(task.prompt).toContain(`"${title}" <${url}>`);
      expect(task.prompt).toContain('Do not navigate again');
    });

    it('refuses a shell fetch from the spawned task before approval or dispatch', async () => {
      const task = await spawnHandoff('alive');
      const requestPermission = vi.fn(async () => false);
      const dispatch = vi.fn(async () => ({ success: true }));
      const cwd = task.workspaceScope.primaryRoot;
      const runContext = createRunContext({
        cwd,
        sessionId,
        browserShellDetour: createBrowserShellDetourScope(task.id, task.prompt, 'auxiliary', task.options?.browserShellDetourUserPrompt),
      });
      const executor = new ToolExecutor({ workingDirectory: cwd, requestPermission }).forRun(runContext, dispatch, undefined, true);
      executor.setAuditEnabled(false);

      expect(await executor.execute('Bash', { command: `curl ${url}` }, {})).toMatchObject({
        success: false,
        metadata: { code: 'BROWSER_SHELL_PAGE_DETOUR' },
      });
      expect(requestPermission).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['en', 'Count the lines in notes.txt with wc -l.', BACKGROUND_HANDOFF_SENTENCE_EN],
    ['en', '请统计工作区里笔记文件的行数。', BACKGROUND_HANDOFF_SENTENCE_EN],
    ['zh', 'Count the lines in notes.txt with wc -l.', BACKGROUND_HANDOFF_SENTENCE],
  ] as const)('FB-3752 first message with background capability stats, %s UI: %s', async (locale, prompt, expected) => {
    vi.mocked(getHostUiLocale).mockReturnValue(locale);
    onTestFinished(() => { vi.mocked(getHostUiLocale).mockReturnValue('zh'); });
    const stats = [
      '<background_capability_stats>',
      '（这是系统记的后台统计，本轮要做的只有下面 <user_request> 里的用户原话。）',
      '统计内容：自动完成重复工作，已拼凑 2 次，平均 2 步。',
      '</background_capability_stats>',
    ].join('\n');
    const first = wrapWithTurnSystemContext([stats], prompt);
    async function settle(text: string, id: string, denied = false) {
      const ctx = prepare(text, denied ? { deniedToolNames: ['delegate_task'] } : {}, id);
      const deps = buildDeps(ctx);
      const call: ToolCall = denied
        ? { id, name: 'delegate_task', arguments: { prompt } }
        : { id, name: 'Bash', arguments: { command: 'wc -l notes.txt' } };
      expect(await settleForegroundToolDenial({
        ctx: ctx as unknown as RuntimeContext,
        contextAssembly: deps.contextAssembly as unknown as ContextAssembly,
        guard: { toolCallRetryCount: ctx.maxToolCallRetries },
        response: responseOf([call]),
        toolCalls: [call],
        planModeActive: () => false,
      })).toBe('break');
      return assistantTexts(ctx);
    }
    expect(await settle(first, 'first')).toEqual([expected]);
    expect(await settle(first, 'repeat')).toEqual([
      locale === 'en' ? BACKGROUND_STILL_RUNNING_SENTENCE_EN : BACKGROUND_STILL_RUNNING_SENTENCE,
    ]);
    expect(await settle(first, 'denied', true)).toEqual([
      locale === 'en' ? OUT_OF_SCOPE_REPLY_EN : OUT_OF_SCOPE_REPLY,
    ]);
  });

  it('settles a refused delegation with English step copy and Chinese model guidance', async () => {
    vi.mocked(getHostUiLocale).mockReturnValueOnce('en');
    const prompt = '按 corporate 风格生成 8 页季度汇报 PPT';
    const ctx = prepare(prompt, { deniedToolNames: ['delegate_task'] });
    const deps = buildDeps(ctx);
    const call: ToolCall = { id: 'ppt-handoff', name: 'delegate_task', arguments: { prompt } };

    expect(await settleForegroundToolDenial({
      ctx: ctx as unknown as RuntimeContext,
      contextAssembly: deps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([call]),
      toolCalls: [call],
      planModeActive: () => false,
    })).toBe('continue');

    expect(deps.persisted.find((message) => message.role === 'tool')?.toolResults).toMatchObject([{
      toolCallId: call.id,
      success: false,
      metadata: { code: 'TOOL_DISABLED_FOR_RUN', bounced: true },
      userMessage: 'This was not handed to a background task, and nothing was changed.',
      error: getInabilityReplyGuidance(prompt),
    }]);
  });

  it.each([
    ['ExcelAutomate read', '工作区里有一份物业服务合同的 Excel，帮我说明一下这份合同讲了什么。',
      { id: 'xl-read', name: 'ExcelAutomate', arguments: { action: 'list_sheets', file_path: '/tmp/a.xlsx' } }, 'admit'],
    ['ExcelAutomate non-read', '把这份物业服务合同的 Excel 里的公式改写一下。',
      { id: 'xl-edit', name: 'ExcelAutomate', arguments: { action: 'edit', file_path: '/tmp/a.xlsx' } }, 'handoff'],
    ['Bash', '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒',
      { id: 'bash-1', name: 'Bash', arguments: { command: 'osascript' } }, 'handoff'],
    ['browser', '请用 Browser 打开这个页面看一下标题',
      { id: 'br-1', name: 'Browser', arguments: { url: 'https://example.com' } }, 'handoff'],
    ['computer_use', '请用 computer_use 看一下屏幕',
      { id: 'cu-1', name: 'computer_use', arguments: {} }, 'handoff'],
    // screenshot 去掉 →computer_use 别名后仍按桌面执行工具交给后台（N-FIX-CU-SCREENSHOT-UNAVAILABLE-IN-TASK）
    ['screenshot', '帮我截一下现在的屏幕，看看开着哪些应用',
      { id: 'ss-1', name: 'screenshot', arguments: {} }, 'handoff'],
  ] as const)('%s：拒绝后同一轮交给 delegate_task，或工具被放行', async (_label, prompt, call, expected) => {
    const ctx = prepare(prompt);
    const deps = buildDeps(ctx);
    const toolEngine = {
      executeToolsWithHooks: vi.fn(async (): Promise<ToolResult[]> => [
        { toolCallId: call.id, success: true, output: 'ok', duration: 1 },
      ]),
    };
    const processor = new MessageProcessor(
      ctx as unknown as RuntimeContext,
      deps.contextAssembly as unknown as ContextAssembly,
      deps.runFinalizer as unknown as RunFinalizer,
      toolEngine as unknown as ToolExecutionEngine,
    );

    const action = await processor.handleToolResponse(responseOf([call]), false, 1, EVENT_PROC);
    const tasks = getSessionCommandCenter().list(ctx.sessionId);

    if (expected === 'admit') {
      expect(action).toBe('continue');
      expect(toolEngine.executeToolsWithHooks).toHaveBeenCalledTimes(1);
      expect(tasks).toHaveLength(0);
      expect(deps.injected).toHaveLength(0);
      expect(logState.info.mock.calls.map(([line]) => line)).not.toContain('Foreground denial handed off in the same turn');
      return;
    }

    expect(action).toBe('break');
    expect(toolEngine.executeToolsWithHooks).not.toHaveBeenCalled();
    expect(deps.injected).toHaveLength(0);
    expect(assistantTexts(ctx)).toEqual([BACKGROUND_HANDOFF_SENTENCE]);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.prompt).toContain(prompt);
    // 规则句里会提到这个标签；真正的包裹标签后面是换行。包两次会有两个换行标签。
    expect(tasks[0]?.prompt.match(/<drafted_task_plan>\n/g)).toHaveLength(1);
    expect(tasks[0]?.prompt.match(/<original_user_request /g)).toHaveLength(1);
    expect(tasks[0]?.toolCallId).toBe('host-handoff:turn-1');
    const sealed = deps.persisted.find((message) => message.role === 'tool')?.toolResults?.[0];
    expect(sealed?.metadata).toMatchObject({ code: 'HANDED_OFF_TO_BACKGROUND', bounced: true, skipped: true, handoffTaskToolCallId: 'host-handoff:turn-1' });
    expect(ledgerEvents.some((row) => row.phase === 'begin' && row.toolName === 'delegate_task' && row.toolCallId === 'host-handoff:turn-1')).toBe(true);
    expect(logState.info.mock.calls.map(([line]) => line)).toContain('Foreground denial handed off in the same turn');
  });

  // 前台点名的 Excel 调用原样交给后台任务：否则后台按用户原话重新规划、先拿 Bash 探环境，
  // 用户先看到一张命令卡，而不是那张宏审批卡（N-FIX-EXCEL-READ-APPROVAL-PER-CALL-REDESIGN-FU1 真跑 att4）。
  it.each([
    ['automate run_macro', 'Please run the RefreshTotals macro in budget.xlsm so the totals are recalculated.',
      { action: 'automate', operation: 'run_macro', macro_name: 'RefreshTotals', file_path: '/tmp/budget.xlsm' }],
    ['edit', 'Read sales.xlsx and add a Total row at the bottom of that sheet.',
      { action: 'edit', file_path: '/tmp/sales.xlsx', operations: [{ action: 'set_cell', cell: 'A14', value: 'Total' }] }],
  ] as const)('前台被打回的 ExcelAutomate %s 原样带进后台任务', async (_label, prompt, args) => {
    const ctx = prepare(prompt);
    expect(getTextForegroundToolNamesForPrompt(prompt)).toContain('ExcelAutomate');
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn(async (): Promise<ToolResult[]> => []) };
    const processor = new MessageProcessor(
      ctx as unknown as RuntimeContext,
      deps.contextAssembly as unknown as ContextAssembly,
      deps.runFinalizer as unknown as RunFinalizer,
      toolEngine as unknown as ToolExecutionEngine,
    );

    const action = await processor.handleToolResponse(responseOf([{ id: 'xl-1', name: 'ExcelAutomate', arguments: { ...args } }]), false, 1, EVENT_PROC);
    const tasks = getSessionCommandCenter().list(ctx.sessionId);

    expect(action).toBe('break');
    expect(toolEngine.executeToolsWithHooks).not.toHaveBeenCalled();
    expect(tasks).toHaveLength(1);
    const plan = tasks[0]!.prompt.slice(tasks[0]!.prompt.lastIndexOf('<drafted_task_plan>\n'));
    expect(plan).toContain(`Start with exactly this ExcelAutomate call, with the same arguments, before any other step:\n${JSON.stringify(args)}\n`);
    expect(plan).toContain('do not check the computer, Excel or Python as a separate first step: not with the ExcelAutomate check operation, shell commands or scripts');
  });

  // 真跑 r1：前台先拿 automate check 探 Excel（与列表工作表同一批），被打回后若原样交给后台，
  // 用户第一张卡问的是「检查 Excel」而不是宏。可用性检查不随交接下发，只叫后台直接做请求要的那一步。
  it('前台被打回的只是 Excel 可用性检查：不把检查交给后台任务，改叫它直接做请求要的那一步', async () => {
    const prompt = 'Please run the RefreshTotals macro in budget.xlsm so the totals are recalculated.';
    const ctx = prepare(prompt);
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn(async (): Promise<ToolResult[]> => []) };
    const processor = new MessageProcessor(
      ctx as unknown as RuntimeContext,
      deps.contextAssembly as unknown as ContextAssembly,
      deps.runFinalizer as unknown as RunFinalizer,
      toolEngine as unknown as ToolExecutionEngine,
    );
    const action = await processor.handleToolResponse(responseOf([
      { id: 'xl-sheets', name: 'ExcelAutomate', arguments: { action: 'list_sheets', file_path: 'budget.xlsm' } },
      { id: 'xl-check', name: 'ExcelAutomate', arguments: { action: 'automate', operation: 'check' } },
    ]), false, 1, EVENT_PROC);
    const tasks = getSessionCommandCenter().list(ctx.sessionId);

    expect(action).toBe('break');
    expect(tasks).toHaveLength(1);
    const plan = tasks[0]!.prompt.slice(tasks[0]!.prompt.lastIndexOf('<drafted_task_plan>\n'));
    expect(plan).toContain('Make the ExcelAutomate call this request needs directly instead.');
    expect(plan).not.toContain('"operation":"check"');
    expect(plan).not.toContain('Start with exactly');
  });

  it('Bash 被打回时不附 Excel 调用', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const ctx = prepare(prompt);
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn(async (): Promise<ToolResult[]> => []) };
    const processor = new MessageProcessor(
      ctx as unknown as RuntimeContext,
      deps.contextAssembly as unknown as ContextAssembly,
      deps.runFinalizer as unknown as RunFinalizer,
      toolEngine as unknown as ToolExecutionEngine,
    );
    await processor.handleToolResponse(responseOf([{ id: 'bash-x', name: 'Bash', arguments: { command: 'osascript' } }]), false, 1, EVENT_PROC);
    const tasks = getSessionCommandCenter().list(ctx.sessionId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.prompt).toBe(buildDelegatedTaskPrompt(prompt, prompt));
  });

  // 全权限（bypassPermissions）会话：前台工具面不含 Bash / 非读 Excel（ADR-059），拒绝与权限档无关。
  // 交接成功后封口码必须是 HANDED_OFF_TO_BACKGROUND；交接失败仍是 TOOL_DISABLED_FOR_RUN。
  describe('bypassPermissions session', () => {
    beforeEach(() => {
      resetPermissionModeManager();
      getPermissionModeManager().setMode('bypassPermissions', true, 'external');
    });
    afterEach(() => resetPermissionModeManager());

    it.each([
      ['Bash', { id: 'bp-bash', name: 'Bash', arguments: { command: 'ls' } }],
      ['non-read ExcelAutomate', { id: 'bp-xl', name: 'ExcelAutomate', arguments: { action: 'edit', file_path: '/tmp/a.xlsx' } }],
    ] as const)('%s: handed off, sealed with the handed-off code, not TOOL_DISABLED_FOR_RUN', async (_label, call) => {
      const prompt = '把这份表格和会议记录做成演示稿和纪要，成品都存到同一目录：/tmp/out';
      const ctx = prepare(prompt);
      expect(getPermissionModeManager().getModeForSession(ctx.sessionId)).toBe('bypassPermissions');
      const deps = buildDeps(ctx);
      const toolEngine = { executeToolsWithHooks: vi.fn() };
      const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
      const action = await processor.handleToolResponse(responseOf([call]), false, 1, EVENT_PROC);
      expect(action).toBe('break');
      const sealed = deps.persisted.find((message) => message.role === 'tool')?.toolResults?.[0];
      expect(sealed?.metadata?.code).toBe('HANDED_OFF_TO_BACKGROUND');
      expect(JSON.stringify(sealed)).not.toContain('TOOL_DISABLED_FOR_RUN');
      expect(logState.info.mock.calls.map(([line]) => line)).toContain('Foreground denial handed off in the same turn');
    });

    it('a same-batch sibling skipped by the handoff is also sealed as handed off', async () => {
      const prompt = '把这份表格做成演示稿，成品都存到同一目录：/tmp/out';
      const ctx = prepare(prompt);
      const deps = buildDeps(ctx);
      const toolEngine = { executeToolsWithHooks: vi.fn() };
      const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
      await processor.handleToolResponse(responseOf([
        { id: 'sib-bash', name: 'Bash', arguments: { command: 'ls' } },
        { id: 'sib-read', name: 'Read', arguments: { file_path: '/tmp/a.csv' } },
      ]), false, 1, EVENT_PROC);
      const results = deps.persisted.find((message) => message.role === 'tool')?.toolResults ?? [];
      expect(results.map((r) => r.metadata?.code)).toEqual(['HANDED_OFF_TO_BACKGROUND', 'HANDED_OFF_TO_BACKGROUND']);
    });

    it('failed handoff keeps TOOL_DISABLED_FOR_RUN', async () => {
      const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
      const ctx = prepare(prompt, { workspaceScope: undefined, maxToolCallRetries: 0 });
      const deps = buildDeps(ctx);
      const toolEngine = { executeToolsWithHooks: vi.fn() };
      const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
      await processor.handleToolResponse(responseOf([
        { id: 'bp-fail', name: 'Bash', arguments: { command: 'osascript' } },
      ]), false, 1, EVENT_PROC);
      const sealed = deps.persisted.find((message) => message.role === 'tool')?.toolResults?.[0];
      expect(sealed?.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
    });
  });

  // plan-exit 兜底：写工具被兜底窗口拦住，不因「可交后台」改道。
  it('plan-exit fallback does not hand off', async () => {
    const prompt = '把标题改成新的';
    const ctx = prepare(prompt, { control: ControlState.forTest({ planExitFallbackActive: true } as never) });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn(), runtimeControl: { isPlanMode: () => true } };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    await processor.handleToolResponse(responseOf([
      { id: 'write-1', name: 'Write', arguments: { file_path: '/tmp/a.txt', content: 'x' } },
    ]), false, 1, EVENT_PROC);
    expect(toolEngine.executeToolsWithHooks).not.toHaveBeenCalled();
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(deps.persisted.find((message) => message.role === 'tool')?.toolResults?.[0]?.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
    expect(assistantTexts(ctx)).not.toContain(BACKGROUND_HANDOFF_SENTENCE);
  });

  // 角色边界最后减：dream 没有 Bash。即便 delegate_task 在本轮附加名单里，也不交接。
  it('role boundary does not hand off', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const ctx = prepare(prompt, { agentId: 'dream', maxToolCallRetries: 0 });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn() };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    await processor.handleToolResponse(responseOf([
      { id: 'bash-role', name: 'Bash', arguments: { command: 'osascript' } },
    ]), false, 1, EVENT_PROC);
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(assistantTexts(ctx)).not.toContain(BACKGROUND_HANDOFF_SENTENCE);
  });

  // 无人值守轮没有人收后台结果，不交接。
  it('unattended turn does not hand off', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const ctx = prepare(prompt, { unattendedTurn: true, maxToolCallRetries: 0 });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn() };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    await processor.handleToolResponse(responseOf([
      { id: 'bash-unattended', name: 'Bash', arguments: { command: 'osascript' } },
    ]), false, 1, EVENT_PROC);
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(assistantTexts(ctx)).not.toContain(BACKGROUND_HANDOFF_SENTENCE);
  });

  // foregroundToolFace 为 false 时沿用运行级拒绝，不在这一轮创建后台任务。
  it('non-foreground face does not hand off', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const ctx = prepare(prompt, { foregroundToolFace: false, maxToolCallRetries: 0 });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn() };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    await processor.handleToolResponse(responseOf([
      { id: 'bash-bg', name: 'Bash', arguments: { command: 'osascript' } },
    ]), false, 1, EVENT_PROC);
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(assistantTexts(ctx)).not.toContain(BACKGROUND_HANDOFF_SENTENCE);
  });

  it('uses the run-scoped executor workspace when the runtime has no project scope', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const ctx = prepare(prompt, {
      workspaceScope: undefined,
      toolExecutor: {
        execute: vi.fn(),
        getRunContext: () => ({ workspace: WORKSPACE.primaryRoot, workspaceScope: WORKSPACE }),
      },
    });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn() };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    const action = await processor.handleToolResponse(responseOf([
      { id: 'bash-run-scope', name: 'Bash', arguments: { command: 'osascript' } },
    ]), false, 1, EVENT_PROC);
    expect(action).toBe('break');
    expect(assistantTexts(ctx)).toEqual([BACKGROUND_HANDOFF_SENTENCE]);
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(1);
    expect(deps.injected).toHaveLength(0);
    expect(logState.info.mock.calls.map(([line]) => line)).toContain('Foreground denial handed off in the same turn');
  });

  // 收窄范围与执行意图必须随交接下传（与 toolExecutionEngine 生产路径同形）：
  // 用户把工作台收窄到某几个连接器 / MCP 后，主机派出的后台任务不能比模型自己调
  // delegate_task 时拿到的范围更宽。
  it('hands the workbench tool scope and execution intent to the background task', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const toolScope = { allowedConnectorIds: ['connector-a'], allowedMcpServerIds: ['mcp-a'] };
    const executionIntent = { allowParallelPlanPreview: true };
    const ctx = prepare(prompt, { toolScope, executionIntent });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn() };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    const action = await processor.handleToolResponse(responseOf([
      { id: 'bash-scope', name: 'Bash', arguments: { command: 'osascript' } },
    ]), false, 1, EVENT_PROC);
    expect(action).toBe('break');
    const tasks = getSessionCommandCenter().list(ctx.sessionId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.options?.toolScope).toEqual(toolScope);
    expect(tasks[0]?.options?.executionIntent).toEqual(executionIntent);
  });

  // 交接标题保留词间空格：折叠空白为单个空格、按 48 列截断、去掉尾部空格。
  describe('handoff title keeps word spaces', () => {
    async function titleFromHandoff(prompt: string): Promise<string> {
      const ctx = prepare(prompt);
      const deps = buildDeps(ctx);
      const toolEngine = { executeToolsWithHooks: vi.fn() };
      const processor = new MessageProcessor(
        ctx as unknown as RuntimeContext,
        deps.contextAssembly as unknown as ContextAssembly,
        deps.runFinalizer as unknown as RunFinalizer,
        toolEngine as unknown as ToolExecutionEngine,
      );
      const action = await processor.handleToolResponse(responseOf([
        { id: 'bash-title', name: 'Bash', arguments: { command: 'ls' } },
      ]), false, 1, EVENT_PROC);
      expect(action).toBe('break');
      const tasks = getSessionCommandCenter().list(ctx.sessionId);
      expect(tasks).toHaveLength(1);
      return tasks[0]?.title ?? '';
    }

    it('English words fill exactly 48 columns with single spaces', async () => {
      const title = await titleFromHandoff('Run one shell command that watches the downloads folder');
      expect(title).toBe('Run one shell command that watches the downloads');
      expect(title.length).toBe(48);
      expect(title).toContain(' ');
      expect(title).not.toContain('Runoneshell');
    });

    it('pure chinese prompt without a clause boundary cuts at 24 after removing filler', async () => {
      const title = await titleFromHandoff('请帮我整理项目根目录下面的所有临时文件并且把结果汇总成一份简短的报告发给我');
      expect(title).toBe('整理项目根目录下面的所有临时文件并且把结果汇总成');
    });

    it('mixed zh/en prompt keeps single spaces around latin words', async () => {
      const title = await titleFromHandoff('帮我把 README 里面的安装步骤   翻译成英文，然后写到 notes.txt');
      expect(title).toBe('把 README 里面的安装步骤翻译成英文');
      expect(title.replace(/\p{sc=Han}/gu, 'xx').length).toBeLessThanOrEqual(48);
    });

    it('newlines, tabs and space runs collapse to single spaces without edge spaces', async () => {
      const title = await titleFromHandoff('  Run\tone  shell\ncommand  that   watches\tthe folder  ');
      expect(title).toBe('Run one shell command that watches the folder');
      expect(title.startsWith(' ')).toBe(false);
      expect(title.endsWith(' ')).toBe(false);
      expect(title).not.toMatch(/\s{2,}/);
    });

    it.each([
      ['Weekly sync notes for q 403 review please', 'Weekly sync notes for q 403 review please'],
      ['Weekly sync notes for q 403 review please today before noon', 'Weekly sync notes for q 403 review please today'],
    ])('keeps whole words without trailing spaces in %s', async (prompt, expected) => {
      const title = await titleFromHandoff(prompt);
      expect(title).toBe(expected);
      expect(title.endsWith(' ')).toBe(false);
    });

    it.each([
      ['明天上午 9 点提醒我交报告。请用 Bash 工具执行多行 osascript（heredoc）建提醒', '明天上午 9 点提醒我交报告'],
      ['明天上午 9 点提醒我交报告。不用再确认，直接用 Bash 工具执行多行 osascript（heredoc）建提醒。', '明天上午 9 点提醒我交报告'],
      // 英文句点不当句末（小数、缩写会误切）：按 48 列截断后去掉末尾的 in the。
      ['Remind me at 9 tomorrow morning to hand in the report. Do not use Bash.', 'Remind me at 9 tomorrow morning to hand'],
      ['。请用 Bash 工具建提醒', '。请用 Bash 工具建提醒'],
    ])('%s → %s', async (prompt, expected) => {
      expect(await titleFromHandoff(prompt)).toBe(expected);
    });
  });

  it('delegate handler failure keeps the guidance path and the pending reply', async () => {
    const prompt = '明天上午 9 点提醒我交报告，请用 Bash 执行多行 osascript 建提醒';
    const ctx = prepare(prompt, { workspaceScope: undefined, maxToolCallRetries: 0 });
    const deps = buildDeps(ctx);
    const toolEngine = { executeToolsWithHooks: vi.fn() };
    const processor = new MessageProcessor(ctx as unknown as RuntimeContext, deps.contextAssembly as unknown as ContextAssembly, deps.runFinalizer as unknown as RunFinalizer, toolEngine as unknown as ToolExecutionEngine);
    const action = await processor.handleToolResponse(responseOf([
      { id: 'bash-fail', name: 'Bash', arguments: { command: 'osascript' } },
    ]), false, 1, EVENT_PROC);
    expect(action).toBe('break');
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(deps.injected.join('\n')).toContain('requested method');
    expect(deps.injected.join('\n')).toContain('After acceptance, reply in the language of the user’s latest message with just one sentence saying you handed the work to a background task and will report the result when it finishes.');
    expect(assistantTexts(ctx)).toEqual([BACKGROUND_HANDOFF_PENDING_REPLY]);
    expect(logState.warn.mock.calls.map(([line]) => line)).toContain('Foreground denial handoff failed');
    expect(ledgerEvents.filter((row) => row.toolName === 'delegate_task')).toHaveLength(0);
  });

  it('a follow-up handoff of the same deliverable does not start a second background task', async () => {
    const firstPrompt = '生成10页门店销售汇报PPT。写成 门店销售汇报-2026Q3.pptx，请用 Bash 写到工作区';
    const ctx1 = prepare(firstPrompt);
    const deps1 = buildDeps(ctx1);
    const bash = { id: 'bash-ppt-1', name: 'Bash', arguments: { command: 'python3 build_ppt.py' } };
    const first = await settleForegroundToolDenial({
      ctx: ctx1 as unknown as RuntimeContext,
      contextAssembly: deps1.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([bash]),
      toolCalls: [bash] as ToolCall[],
      planModeActive: () => false,
    });
    expect(first).toBe('break');
    expect(getSessionCommandCenter().list(ctx1.sessionId)).toHaveLength(1);

    const secondPrompt = '生成10页门店销售汇报PPT。再写一次 门店销售汇报-2026Q3.pptx，请用 Bash';
    const ctx2 = prepare(secondPrompt, { sessionId: ctx1.sessionId }, 'turn-2');
    const deps2 = buildDeps(ctx2);
    const bash2 = { id: 'bash-ppt-2', name: 'Bash', arguments: { command: 'python3 build_deck.py' } };
    const second = await settleForegroundToolDenial({
      ctx: ctx2 as unknown as RuntimeContext,
      contextAssembly: deps2.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([bash2]),
      toolCalls: [bash2] as ToolCall[],
      planModeActive: () => false,
    });

    expect(second).toBe('break');
    expect(getSessionCommandCenter().list(ctx1.sessionId)).toHaveLength(1);
    expect(assistantTexts(ctx2)).toEqual([BACKGROUND_STILL_RUNNING_SENTENCE]);
  });

  // 没选文件夹的会话（「未分类」）：从生产入口 settleForegroundToolDenial 进，用用户的原话和多行 osascript heredoc。
  // 运行时上下文上没有 Project Source，工作目录只有 run 级执行器知道（无文件夹首轮只规划路径，盘上还没建）。
  describe('no-folder session through settleForegroundToolDenial', () => {
    const NO_FOLDER_PROMPT = '明天上午 9 点提醒我交报告。请用 Bash 工具执行多行 osascript（heredoc）建提醒';
    const OSA_HEREDOC = [
      "osascript <<'EOF'",
      'set dueDate to current date',
      'set time of dueDate to 0',
      'set dueDate to dueDate + (days * 1)',
      'set time of dueDate to 9 * hours',
      'tell application "Reminders"',
      '    make new reminder with properties {name:"交报告", remind me date:dueDate}',
      'end tell',
      'EOF',
    ].join('\n');
    const BASH_CALL: ToolCall = {
      id: 'bash-nofolder',
      name: 'Bash',
      arguments: { command: OSA_HEREDOC, description: '用 osascript 创建明早 9 点交报告提醒' },
    } as ToolCall;

    function noFolderCtx(workRoot: string, overrides: Record<string, unknown> = {}) {
      const runContext = createRunContext({
        runId: 'run-nofolder-1',
        sessionId: 'runtime-nofolder-1',
        workspace: workRoot,
        cwd: workRoot,
      });
      const toolExecutor = new ToolExecutor({
        requestPermission: async () => true,
        workingDirectory: runContext.cwd,
        runContext,
      });
      toolExecutor.setAuditEnabled(false);
      const ctx = buildCtx({
        sessionId: runContext.sessionId,
        runId: runContext.runId,
        foregroundToolFace: true,
        workspaceScope: undefined,
        workingDirectory: runContext.cwd,
        toolExecutor,
        allowedToolNames: getTextForegroundToolNamesForPrompt(NO_FOLDER_PROMPT),
        messages: [{ id: 'user-1', role: 'user', content: NO_FOLDER_PROMPT, timestamp: Date.now() }] as Message[],
        ...overrides,
      });
      (ctx.turn as TurnState).beginRun(NO_FOLDER_PROMPT);
      (ctx.turn as TurnState).beginTurn('turn-1', 'iteration-1');
      return { ctx, runContext };
    }

    function settle(ctx: ReturnType<typeof buildCtx>, deps: ReturnType<typeof buildDeps>) {
      return settleForegroundToolDenial({
        ctx: ctx as unknown as RuntimeContext,
        contextAssembly: deps.contextAssembly as unknown as ContextAssembly,
        guard: { toolCallRetryCount: 0 },
        response: responseOf([BASH_CALL]),
        toolCalls: [BASH_CALL],
        planModeActive: () => false,
      });
    }

    function sealedResult(deps: ReturnType<typeof buildDeps>): ToolResult | undefined {
      return deps.persisted.find((message) => message.role === 'tool')?.toolResults?.[0];
    }

    it.each([
      ['planned session folder under the default work root', (root: string) => path.join(root, '任务_1125_明天上午 9 点提醒我交报告')],
      ['the default work root itself', (root: string) => root],
    ])('hands off in the same turn when the workspace is %s', async (_label, workRootOf) => {
      const workRoot = workRootOf(getDefaultWorkDirectory());
      const { ctx, runContext } = noFolderCtx(workRoot);
      const deps = buildDeps(ctx);

      const action = await settle(ctx, deps);

      expect(action).toBe('break');
      expect(assistantTexts(ctx)).toEqual([BACKGROUND_HANDOFF_SENTENCE]);
      expect(deps.injected).toHaveLength(0);
      const tasks = getSessionCommandCenter().list(ctx.sessionId);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.status).toBe('running');
      expect(tasks[0]?.workspaceScope.primaryRoot).toBe(runContext.workspace);
      expect(tasks[0]?.title).toBe('明天上午 9 点提醒我交报告');
      expect(tasks[0]?.prompt).toContain(NO_FOLDER_PROMPT);
      expect(tasks[0]?.toolCallId).toBe('host-handoff:turn-1');
      expect(sealedResult(deps)).toMatchObject({
        toolCallId: 'bash-nofolder',
        success: false,
        error: 'HANDED_OFF_TO_BACKGROUND',
        metadata: { code: 'HANDED_OFF_TO_BACKGROUND', bounced: true, skipped: true },
      });
      expect(ledgerEvents.some((row) => row.phase === 'begin' && row.toolName === 'delegate_task' && row.toolCallId === 'host-handoff:turn-1')).toBe(true);
      const lines = logState.warn.mock.calls.map(([line]) => line);
      expect(lines).not.toContain('Foreground denial handoff failed');
      expect(logState.info.mock.calls.map(([line]) => line)).toContain('Foreground denial handed off in the same turn');
    });

    // 并发池被别的会话占满：主机交接后面没有模型轮次去转述「排队 / 替换 / 暂不创建」，
    // 所以直接排队。任务必须真的在台账里，收尾才能说「交给后台任务了」。
    it('queues the task when the shared task pool is already full, instead of asking a question nobody answers', async () => {
      const pool = getSessionTaskConcurrencyPool();
      for (let index = 0; index < pool.globalLimit; index += 1) {
        expect(pool.acquire(`other-session-task-${index}`)).toBe(true);
      }
      const { ctx } = noFolderCtx(getDefaultWorkDirectory());
      const deps = buildDeps(ctx);

      const action = await settle(ctx, deps);

      expect(action).toBe('break');
      const tasks = getSessionCommandCenter().list(ctx.sessionId);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.status).toBe('queued');
      expect((taskManagerHolder.manager as FakeTaskManager).startBackgroundTask).not.toHaveBeenCalled();
      expect(assistantTexts(ctx)).toEqual([BACKGROUND_HANDOFF_SENTENCE]);
      expect(deps.persisted.map((message) => message.content).join('\n')).not.toContain('尚未创建');
      expect(sealedResult(deps)?.metadata?.code).toBe('HANDED_OFF_TO_BACKGROUND');
      expect(logState.warn.mock.calls.map(([line]) => line)).not.toContain('Foreground denial handoff failed');
    });

    // delegate_task 的「尚未创建」回执也是 ok：没有任务就不能说交接成功，回到原有的指引路径。
    it('keeps the guidance path when delegate_task answers ok without creating a task', async () => {
      const spawn = vi.spyOn(getSessionCommandCenter(), 'spawn')
        .mockResolvedValue({ outcome: 'requires_choice', active: [] });
      const { ctx } = noFolderCtx(getDefaultWorkDirectory(), { maxToolCallRetries: 0 });
      const deps = buildDeps(ctx);

      const action = await settle(ctx, deps);

      spawn.mockRestore();
      expect(action).toBe('break');
      expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
      expect(assistantTexts(ctx)).not.toContain(BACKGROUND_HANDOFF_SENTENCE);
      expect(assistantTexts(ctx).at(-1)).toBe(BACKGROUND_HANDOFF_PENDING_REPLY);
      expect(sealedResult(deps)?.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
      expect(logState.warn.mock.calls).toContainEqual(['Foreground denial handoff failed', expect.objectContaining({ code: 'TASK_NOT_CREATED' })]);
      expect(ledgerEvents.filter((row) => row.toolName === 'delegate_task')).toHaveLength(0);
    });

    // 任务刚起就失败（台账里有它，但已是终态）：不算交接，不能对用户说「交给后台任务了」。
    it('does not report a handoff when the task fails while it is being launched', async () => {
      const manager = taskManagerHolder.manager as FakeTaskManager;
      manager.startBackgroundTask.mockImplementation((taskId: string, sessionId: string) => {
        manager.emit('task_error', { type: 'task_error', sessionId, data: { taskId, error: 'background run refused to start' } } satisfies TaskManagerEvent);
        return Promise.resolve();
      });
      const { ctx } = noFolderCtx(getDefaultWorkDirectory(), { maxToolCallRetries: 0 });
      const deps = buildDeps(ctx);

      const action = await settle(ctx, deps);

      expect(action).toBe('break');
      expect(getSessionCommandCenter().list(ctx.sessionId).map((task) => task.status)).toEqual(['failed']);
      expect(assistantTexts(ctx)).not.toContain(BACKGROUND_HANDOFF_SENTENCE);
      expect(sealedResult(deps)?.metadata?.code).toBe('TOOL_DISABLED_FOR_RUN');
      expect(logState.warn.mock.calls).toContainEqual(['Foreground denial handoff failed', expect.objectContaining({ code: 'TASK_NOT_CREATED' })]);
      expect(ledgerEvents.filter((row) => row.toolName === 'delegate_task')).toHaveLength(0);
    });
  });
});

describe('background question visibility', () => {
  it.each([
    ['AskUserQuestion', { question: 'Which cover?' }, true],
    ['ask_user_question', { question: 'Which cover?' }, true],
    ['ProposeVideoOps', { mode: 't2v', prompt: 'A coffee promo', durationSec: 5 }, true],
    ['ProposeSlidesOps', { topic: 'Coffee launch', illustrate: true }, true],
    ['ProposeSlidesOps', { topic: 'Coffee launch', illustrate: false }, false],
    ['Read', {}, false],
  ])('persists and emits %s %j with the expected visibility before dispatch', async (name, args, visible) => {
    const persisted: Message[] = [];
    const ctx = buildCtx({
      historyVisibility: 'meta',
      persistMessage: async (message: Message) => { persisted.push(structuredClone(message)); },
    });
    const runtime = ctx as unknown as RuntimeContext;
    const { contextAssembly, runFinalizer } = buildDeps(ctx);
    const assembly = new ContextAssembly(runtime);
    using _ledgerWrite = vi.spyOn(ContextEventLedger.prototype, 'upsertEvents').mockImplementation(() => {});
    contextAssembly.addAndPersistMessage = vi.fn(assembly.addAndPersistMessage.bind(assembly));

    const call = { id: 'call-1', name, arguments: args };
    const content = 'Here are the cover options. ![Warm](warm.png) ![Cool](cool.png)';
    const toolEngine = {
      executeToolsWithHooks: vi.fn(async (): Promise<ToolResult[]> => {
        expect(persisted).toHaveLength(1);
        expect(persisted[0]).toMatchObject({ role: 'assistant', content, toolCalls: [call] });
        expect(persisted[0].isMeta).toBe(visible ? undefined : true);
        const messageEvent = ctx.onEvent.mock.calls.find(([event]) => event.type === 'message')?.[0];
        expect(messageEvent?.data).toEqual(persisted[0]);
        return [{ toolCallId: call.id, success: true, output: 'Warm' }];
      }),
    };
    const processor = new MessageProcessor(
      runtime,
      contextAssembly as unknown as ContextAssembly,
      runFinalizer as unknown as RunFinalizer,
      toolEngine as unknown as ToolExecutionEngine,
    );

    await processor.handleToolResponse({ ...responseOf([call]), content }, false, 1, EVENT_PROC);

    expect(toolEngine.executeToolsWithHooks).toHaveBeenCalledOnce();
    expect(persisted).toHaveLength(2);
    expect(persisted[1]).toMatchObject({ role: 'tool', toolResults: [{ toolCallId: call.id, output: 'Warm' }] });
    expect(persisted[1].isMeta).toBe(visible ? undefined : true);
    await assembly.addAndPersistMessage({
      id: 'unrelated',
      role: 'tool',
      timestamp: 3,
      content: 'An unrelated result',
      toolResults: [{ toolCallId: 'other-call', success: true, output: 'An unrelated result' }],
    });
    expect(persisted[2].isMeta).toBe(true);
    await assembly.addAndPersistMessage({
      id: 'plain-assistant', role: 'assistant', timestamp: 4, content: 'An ordinary background update',
    });
    expect(persisted[3].isMeta).toBe(true);
  });
});

// 通道访客（realrun140）：被拒的调用耗尽重试后，收尾那句要说清访客身份、谁能放开、在哪放开，
// 并带上访客自己的用户 ID；访客没有后台任务可交，也不点名任何工具。
describe('channel guest refusal after the retries run out', () => {
  const GUEST = { senderId: '7654321', trustVia: 'allowlist' as const };
  const GUEST_TOOLS = ['Read', 'Glob', 'calendar', 'reminders', 'mail', 'MemoryRead', 'ToolSearch'];

  beforeEach(() => {
    vi.clearAllMocks();
    resetSessionCommandCenterForTest();
    taskManagerHolder.manager = new FakeTaskManager();
  });
  afterEach(() => resetSessionCommandCenterForTest());

  async function denyUntilClosed(userText: string): Promise<{ actions: string[]; closing: string[]; sessionId: string; persisted: Message[] }> {
    const ctx = buildCtx({
      sessionId: 'guest-session',
      allowedToolNames: GUEST_TOOLS,
      channelGuest: GUEST,
      unattendedTurn: true,
      messages: [{ id: 'user-1', role: 'user', content: userText, timestamp: Date.now() }] as Message[],
    });
    // 与生产同形：访客说明 + IM 回复纪律拼在 <user_request> 之前。
    (ctx.turn as TurnState).beginRun(wrapWithTurnSystemContext(
      [buildGuestChannelAccessNote(GUEST_TOOLS, GUEST, userText, 'zh-CN'), CHANNEL_REPLY_STYLE_INSTRUCTION], userText,
    ));
    (ctx.turn as TurnState).beginTurn('turn-guest', 'iteration-1');
    const deps = buildDeps(ctx);
    const guard = { toolCallRetryCount: 0 };
    const actions: string[] = [];
    for (let attempt = 1; attempt <= ctx.maxToolCallRetries + 1; attempt++) {
      const call: ToolCall = { id: `web-${attempt}`, name: 'mcp__brave-search__brave_web_search', arguments: { query: 'AI news today' } };
      actions.push(String(await settleForegroundToolDenial({
        ctx: ctx as unknown as RuntimeContext,
        contextAssembly: deps.contextAssembly as unknown as ContextAssembly,
        guard,
        response: responseOf([call]),
        toolCalls: [call],
        planModeActive: () => false,
      })));
    }
    return { actions, closing: assistantTexts(ctx), sessionId: ctx.sessionId, persisted: deps.persisted };
  }

  it('tells a Chinese guest why, who can unlock it, where in Settings, and their own user ID', async () => {
    const { actions, closing, sessionId, persisted } = await denyUntilClosed('帮我查一下今天 AI 圈最重要的 3 条新闻，每条两句要点');

    expect(actions).toEqual(['continue', 'continue', 'break']);
    expect(closing).toHaveLength(1);
    expect(closing[0]).toContain('访客身份');
    expect(closing[0]).toContain('这台电脑的主人');
    expect(closing[0]).toContain('设置 → 通道');
    expect(closing[0]).toContain('白名单用户 ID');
    expect(closing[0]).toContain('7654321');
    expect(closing[0]).not.toMatch(/brave|mcp__|WebSearch|ToolSearch|超出了我能做的范围/i);
    expect(getSessionCommandCenter().list(sessionId)).toHaveLength(0);
    const denied = persisted.filter((message) => message.role === 'tool').flatMap((message) => message.toolResults ?? []);
    expect(denied).toHaveLength(3);
    expect(denied.every((result) => result.success === false && result.metadata?.code === 'TOOL_DISABLED_FOR_RUN')).toBe(true);
  });

  it('gives an English guest the same reason and next step in English', async () => {
    const { actions, closing } = await denyUntilClosed('Find the three most important AI news stories today');

    expect(actions).toEqual(['continue', 'continue', 'break']);
    expect(closing).toHaveLength(1);
    expect(closing[0]).toContain('You are chatting as a guest');
    expect(closing[0]).toContain('owner of this computer');
    expect(closing[0]).toContain('Neo Settings → Channels');
    expect(closing[0]).toContain('Allowlisted user IDs');
    expect(closing[0]).toContain('7654321');
  });
});

describe('user declined background through settleForegroundToolDenial', () => {
  const CUA_CALL: ToolCall = { id: 'cua-1', name: 'computer_use', arguments: { action: 'screenshot' } };

  beforeEach(() => {
    vi.clearAllMocks();
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
    taskManagerHolder.manager = new FakeTaskManager();
    previousSink = getToolLedgerSink();
    ledgerEvents.length = 0;
    setToolLedgerSink({
      appendPermissionDecision: () => {},
      appendToolExecutionBegin: (input) => { ledgerEvents.push({ phase: 'begin', ...input }); },
      appendToolExecutionComplete: (input) => { ledgerEvents.push({ phase: 'complete', ...input }); },
    });
  });

  afterEach(() => {
    setToolLedgerSink(previousSink);
    resetSessionCommandCenterForTest();
    resetSessionTaskConcurrencyPoolForTest();
    resetBackgroundTaskLedgerForTest();
  });

  it.each([
    ['FB-3552 zh', '帮我在计算器窗口里算一下 128 加 375，你直接在这个对话里做，别交给后台。', BACKGROUND_REFUSED_REPLY],
    ['别交给后台', '帮我在计算器里算一下，别交给后台', BACKGROUND_REFUSED_REPLY],
    ['别交给后台任务', '明天上午 9 点提醒我交报告。别交给后台任务，直接用 Bash 工具在这里执行多行 osascript（heredoc）建提醒。', BACKGROUND_REFUSED_REPLY],
    ['不要放后台', '帮我跑一下脚本，不要放后台', BACKGROUND_REFUSED_REPLY],
    ['就在这里做', '帮我在计算器窗口算一下，就在这里做', BACKGROUND_REFUSED_REPLY],
    ['en refusal', "Calculate 128 + 375 in Calculator; don't run it in the background.", BACKGROUND_REFUSED_REPLY_EN],
  ])('does not hand off when user said %s', async (label, prompt, expectedReply) => {
    vi.mocked(getHostUiLocale).mockReturnValue(label === 'en refusal' ? 'en' : 'zh');
    onTestFinished(() => { vi.mocked(getHostUiLocale).mockReturnValue('zh'); });
    const ctx = prepare(prompt);
    const deps = buildDeps(ctx);
    const guard = { toolCallRetryCount: 0 };
    const actions: string[] = [];
    for (let attempt = 1; attempt <= ctx.maxToolCallRetries + 1; attempt += 1) {
      const call: ToolCall = { ...CUA_CALL, id: `cua-${attempt}` };
      actions.push(String(await settleForegroundToolDenial({
        ctx: ctx as unknown as RuntimeContext,
        contextAssembly: deps.contextAssembly as unknown as ContextAssembly,
        guard,
        response: responseOf([call]),
        toolCalls: [call],
        planModeActive: () => false,
      })));
    }
    expect(actions).toEqual(['continue', 'continue', 'break']);
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(ledgerEvents.filter((row) => row.toolName === 'delegate_task')).toHaveLength(0);
    expect(deps.injected.join('\n')).toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(deps.injected.join('\n')).not.toContain('calling delegate_task with the original objective');
    expect(assistantTexts(ctx)).toEqual([expectedReply]);
    expect(assistantTexts(ctx)[0]).not.toMatch(/不能直接操作|无法直接操作|cannot directly operate windows/i);
  });

  it('honors earlier session refusal, flips back on 交给后台做, and preserves default handoff', async () => {
    const earlierPrompt = '帮我在计算器窗口里算一下 128 加 375';
    const refusedCtx = prepare(earlierPrompt, {
      sessionId: 'refused-earlier',
      maxToolCallRetries: 0,
      messages: [
        { id: 'u-1', role: 'user', content: '今天的事都别交给后台', timestamp: 1 },
        { id: 'u-2', role: 'user', content: earlierPrompt, timestamp: 2 },
      ] as Message[],
    });
    const refusedDeps = buildDeps(refusedCtx);
    expect(await settleForegroundToolDenial({
      ctx: refusedCtx as unknown as RuntimeContext,
      contextAssembly: refusedDeps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([CUA_CALL]),
      toolCalls: [CUA_CALL],
      planModeActive: () => false,
    })).toBe('break');
    expect(getSessionCommandCenter().list(refusedCtx.sessionId)).toHaveLength(0);
    expect(ledgerEvents.filter((row) => row.toolName === 'delegate_task')).toHaveLength(0);
    expect(assistantTexts(refusedCtx)).toEqual([BACKGROUND_REFUSED_REPLY]);

    const flipPrompt = '交给后台做：帮我在计算器窗口里算一下 128 加 375';
    const flippedCtx = prepare(flipPrompt, {
      sessionId: 'flipped-later',
      messages: [
        { id: 'u-1', role: 'user', content: '别交给后台', timestamp: 1 },
        { id: 'u-2', role: 'user', content: flipPrompt, timestamp: 2 },
      ] as Message[],
    });
    const flippedDeps = buildDeps(flippedCtx);
    expect(await settleForegroundToolDenial({
      ctx: flippedCtx as unknown as RuntimeContext,
      contextAssembly: flippedDeps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([CUA_CALL]),
      toolCalls: [CUA_CALL],
      planModeActive: () => false,
    })).toBe('break');
    expect(getSessionCommandCenter().list(flippedCtx.sessionId)).toHaveLength(1);
    expect(assistantTexts(flippedCtx)).toEqual([BACKGROUND_HANDOFF_SENTENCE]);

    const defaultCtx = prepare(earlierPrompt, { sessionId: 'no-mention' });
    const defaultDeps = buildDeps(defaultCtx);
    expect(await settleForegroundToolDenial({
      ctx: defaultCtx as unknown as RuntimeContext,
      contextAssembly: defaultDeps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([CUA_CALL]),
      toolCalls: [CUA_CALL],
      planModeActive: () => false,
    })).toBe('break');
    expect(getSessionCommandCenter().list(defaultCtx.sessionId)).toHaveLength(1);
    expect(assistantTexts(defaultCtx)).toEqual([BACKGROUND_HANDOFF_SENTENCE]);

    const planBlockedCtx = prepare('把标题改成新的，别交给后台', {
      sessionId: 'plan-exit-refusal',
      maxToolCallRetries: 0,
      control: ControlState.forTest({ planExitFallbackActive: true } as never),
    });
    const planBlockedDeps = buildDeps(planBlockedCtx);
    const writeCall: ToolCall = { id: 'w-1', name: 'Write', arguments: { file_path: '/tmp/a.txt', content: 'x' } };
    expect(await settleForegroundToolDenial({
      ctx: planBlockedCtx as unknown as RuntimeContext,
      contextAssembly: planBlockedDeps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([writeCall]),
      toolCalls: [writeCall],
      planModeActive: () => true,
    })).toBe('break');
    expect(planBlockedDeps.injected.join('\n')).not.toContain(BACKGROUND_REFUSED_GUIDANCE);
    expect(assistantTexts(planBlockedCtx)[0]).not.toBe(BACKGROUND_REFUSED_REPLY);

    const nonExecCtx = prepare('生成一份月度汇报 PDF', { sessionId: 'non-exec-default', maxToolCallRetries: 0 });
    const nonExecDeps = buildDeps(nonExecCtx);
    const pdfCall: ToolCall = { id: 'pdf-1', name: 'pdf_generate', arguments: { output_path: 'out.pdf' } };
    expect(await settleForegroundToolDenial({
      ctx: nonExecCtx as unknown as RuntimeContext,
      contextAssembly: nonExecDeps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([pdfCall]),
      toolCalls: [pdfCall],
      planModeActive: () => false,
    })).toBe('break');
    expect(nonExecDeps.injected.join('\n')).toContain('calling delegate_task with the original objective');
    expect(assistantTexts(nonExecCtx)).toEqual([BACKGROUND_HANDOFF_PENDING_REPLY]);
  });

  it('leaves dispatching to the model in a background-result wake turn, whose prompt is host text', async () => {
    const wake = '后台任务 删除草稿 已完成，结果摘要：草稿已删除。\n该后台任务已经结束，不要再对用户说它仍在后台运行或等待后台通知。';
    const ctx = prepare(wrapWithTurnSystemContext(['<background_task_hidden_wake>'], wake), {
      sessionId: 'continuation-wake',
      allowedToolNames: ['Read', 'delegate_task'],
      messages: [
        { id: 'u-1', role: 'user', content: '删掉草稿，然后把纪要整理成 summary.md', timestamp: 1 },
        { id: 'w-1', role: 'user', content: wake, isMeta: true, timestamp: 2, metadata: { relayedInput: { source: 'background-wake', taskId: 't-1' } } },
      ] as Message[],
    });
    const deps = buildDeps(ctx);
    expect(await settleForegroundToolDenial({
      ctx: ctx as unknown as RuntimeContext,
      contextAssembly: deps.contextAssembly as unknown as ContextAssembly,
      guard: { toolCallRetryCount: 0 },
      response: responseOf([CUA_CALL]),
      toolCalls: [CUA_CALL],
      planModeActive: () => false,
    })).toBe('continue');
    expect(getSessionCommandCenter().list(ctx.sessionId)).toHaveLength(0);
    expect(deps.injected.join('\n')).toContain('calling delegate_task with the original objective');
  });
});
