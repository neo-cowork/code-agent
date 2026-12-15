// ============================================================================
// N-FIX-COMPUTERUSE-TARGET-APP-LEASE-FU1：cua-driver 步骤行说出「正在操作哪个应用」。
//
// 经生产链路：MessageProcessor.handleToolResponse（派发前解析应用身份）→ 真
// ToolExecutionEngine（executeSingleTool 发 tool_call_start）→ 公开 ToolExecutor.execute
// （按应用授权）。应用反查与动作派发走至 MCP client，应用包本地化走至 OS plutil 边界。
//
// 现场缺陷：审批卡点名「备忘录」，直播行却是通用的「正在操作电脑」。
// 反向变异锚点：把 guiTakeoverDisclosure 里写 targetContext 的那一行去掉，或让
// observedCuaAppContext 不给 label，named 两条必须翻红。
// ============================================================================
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { AgentEvent, Message, ToolCall } from '../../../src/shared/contract';
import {
  DESKTOP_SCREENSHOT,
  NOTES_CLICK,
  NOTES_LIST_APPS,
  NOTES_LIST_WINDOWS,
  NOTES_PLISTS,
  NOTES_PID,
  NOTES_TYPE_TEXT,
  RAW_TOOL_CALL_START,
  RAW_TYPE_TEXT_START,
} from '../../fixtures/cuaRunningAppEvents';

const driver = vi.hoisted(() => ({ callTool: vi.fn(), getToolDefinitions: vi.fn() }));
const execFileMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  execFile: execFileMock,
}));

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

vi.mock('../../../src/host/mcp/mcpClient', () => ({
  getMCPClient: () => ({
    callTool: driver.callTool,
    getToolAnnotationsMap: () => new Map(),
    getToolDefinitions: driver.getToolDefinitions,
    parseMCPToolName: registry.parseMCPToolName.bind(registry),
  }),
}));

import { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';
import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { AntiPatternDetector } from '../../../src/host/agent/antiPattern/detector';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import { getConfigService } from '../../../src/host/services/core/configService';
import { ToolExecutor } from '../../../src/host/tools/toolExecutor';
import { resetCuaNarrationCacheForTest } from '../../../src/host/mcp/cuaNarration';
import { resetDecisionHistory } from '../../../src/host/security/decisionHistory';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';

import { MCPToolRegistry } from '../../../src/host/mcp/mcpToolRegistry';

const registry = new MCPToolRegistry();
const ROOT = '/tmp/cua-running-app-test';
const SESSION_ID = 'cua-running-app-session';

function setUiLanguage(language: 'zh' | 'en') {
  const config = getConfigService();
  const settings = config.getSettings();
  vi.spyOn(config, 'getSettings').mockReturnValue({ ...settings, ui: { ...settings.ui, language } });
}

/** plutil -convert json -o - <file> 的输出，按文件路径给。 */
function mockBundlePlists(plists: Record<string, unknown>) {
  execFileMock.mockImplementation((
    _file: string,
    args: string[],
    _options: unknown,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    const plist = plists[args[4]];
    if (plist === undefined) callback(new Error('Unreadable plist'), '', '');
    else callback(null, JSON.stringify(plist), '');
  });
}

function makeRuntimeContext(
  toolExecutor: ToolExecutor,
  persistMessage: RuntimeContext['persistMessage'],
  onEvent: RuntimeContext['onEvent'],
): RuntimeContext {
  return {
    systemPrompt: '',
    modelConfig: { provider: 'openai', model: 'gpt-test' } as never,
    toolExecutor,
    messages: [{ id: 'user-1', role: 'user', content: '核对我会议记录里的合计', timestamp: Date.now() }],
    onEvent,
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

interface Run {
  events: AgentEvent[];
  persisted: Message[];
  requestPermission: ReturnType<typeof vi.fn>;
}

type DriverLookups = Partial<Record<'list_apps' | 'list_windows', unknown>>;

/**
 * 走一遍生产链路：模型回了这批工具调用 → 落库 → tool_call_start → ToolExecutor 派发。
 * lookups 是驱动对只读反查（list_apps / list_windows）的应答。
 */
async function run(
  language: 'zh' | 'en',
  toolCalls: ToolCall[],
  lookups: DriverLookups = { list_apps: NOTES_LIST_APPS },
): Promise<Run> {
  setUiLanguage(language);
  mockBundlePlists(NOTES_PLISTS);
  driver.getToolDefinitions.mockReturnValue(toolCalls.map(({ name }) => ({
    name,
    description: `cua ${name}`,
    inputSchema: { type: 'object', properties: {}, required: [] },
    requiresPermission: true,
    permissionLevel: 'execute',
    readOnly: false,
  })));
  driver.callTool.mockImplementation(async (id: string, _server: string, toolName: string) =>
    id.startsWith('cua-app-target:')
      ? lookups[toolName as keyof DriverLookups] ?? { success: false, output: '' }
      : { success: true, output: 'ok' });
  const requestPermission = vi.fn().mockResolvedValue(true);
  const executor = new ToolExecutor({ requestPermission, workingDirectory: ROOT });
  const persisted: Message[] = [];
  const events: AgentEvent[] = [];
  const ctx = makeRuntimeContext(
    executor,
    async (message) => { persisted.push(message); },
    (event) => { events.push(event); },
  );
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
  const processor = new MessageProcessor(ctx, assembly, finalizer, engine);
  await processor.handleToolResponse({
    type: 'tool_use',
    content: '',
    toolCalls,
    runtimeDiagnostics: { visibleToolNames: toolCalls.map((toolCall) => toolCall.name) },
  } as unknown as ModelResponse, false, 1, { endSpan: vi.fn() } as never);
  return { events, persisted, requestPermission };
}

type ToolCallStartEvent = Extract<AgentEvent, { type: 'tool_call_start' }>;

const startEvents = (events: AgentEvent[]): ToolCallStartEvent[] =>
  events.filter((event): event is ToolCallStartEvent => event.type === 'tool_call_start');
const assistantWithCalls = (persisted: Message[]) =>
  persisted.find((message) => message.role === 'assistant' && message.toolCalls?.length);

describe('cua-driver 步骤行应用名（生产链路）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getProtocolRegistry();
    resetPermissionModeManager();
    resetDecisionHistory();
    resetCuaNarrationCacheForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each(['zh', 'en'] as const)('host 界面语言 %s', (language) => {
    it('type_text 的 tool_call_start 带上 host 解析的本地化应用名', async () => {
      const { events } = await run(language, [{ ...NOTES_TYPE_TEXT, arguments: { ...NOTES_TYPE_TEXT.arguments } }]);
      expect(startEvents(events)).toEqual([RAW_TYPE_TEXT_START[language]]);
    });

    it('tool_call_start 带上 host 解析出的应用，与落库消息、授权卡、派发参数各归各位', async () => {
      const { events, persisted, requestPermission } = await run(language, [{ ...NOTES_CLICK }]);
      const [start, ...extraStarts] = startEvents(events);
      process.stdout.write(`CUA_TOOL_CALL_START ${language} ${JSON.stringify(start)}\n`);

      // ① 引擎 executeSingleTool 发出的原始事件：cua-driver 工具名、调用 id、解析出的应用。
      expect(start).toEqual(RAW_TOOL_CALL_START[language]);
      expect(extraStarts).toEqual([]);

      // 落库的 assistant 消息与 message 事件带同一份应用身份（历史重放同渲染）。
      const expectedContext = { kind: 'app', label: language === 'zh' ? '备忘录' : 'Notes', iconHint: 'com.apple.Notes' };
      expect(assistantWithCalls(persisted)?.toolCalls?.[0]).toMatchObject({
        id: NOTES_CLICK.id,
        targetContext: expectedContext,
      });
      const messageEvent = events.find((event): event is Extract<AgentEvent, { type: 'message' }> => event.type === 'message');
      expect(messageEvent?.data?.toolCalls?.[0]).toMatchObject({ id: NOTES_CLICK.id, targetContext: expectedContext });

      // ② 应用名不上屏的三样：label 不是 pid、不是 bundle id。
      expect(String(start?.data?.targetContext?.label)).not.toMatch(/^\d+$/);
      expect(start?.data?.targetContext?.label).not.toContain('com.apple');

      // 观察数据不进授权判定与派发参数：授权卡拿到的应用、驱动收到的参数都未被改写。
      const appName = language === 'zh' ? '备忘录' : 'Notes';
      expect(requestPermission).toHaveBeenCalledTimes(1);
      expect(requestPermission.mock.calls[0][0].details.targetApp).toEqual({ name: appName, bundleId: 'com.apple.Notes' });
      const writes = driver.callTool.mock.calls.filter(([, , name]) => name === 'click');
      expect(writes).toHaveLength(1);
      expect(writes[0].slice(0, 4)).toEqual([NOTES_CLICK.id, 'cua-driver', 'click', { pid: NOTES_PID, window_id: 7, element_index: 5 }]);
    });
  });

  it('没有应用身份的步骤（整桌面截图）：事件不带 targetContext', async () => {
    const { events } = await run('zh', [{ ...DESKTOP_SCREENSHOT }]);
    const [start] = startEvents(events);
    process.stdout.write(`CUA_TOOL_CALL_START noContext ${JSON.stringify(start)}\n`);
    expect(start).toEqual(RAW_TOOL_CALL_START.noContext);
    expect(start?.data).not.toHaveProperty('targetContext');
  });

  it.each([
    ['元数据工具 list_apps', { id: 'list', name: 'mcp__cua-driver__list_apps', arguments: {} }],
    ['没带 pid 的点击（输入闸会拒）', { id: 'no-pid', name: 'mcp__cua-driver__click', arguments: { x: 10, y: 20 } }],
    ['pid 对不上运行中的应用', { id: 'gone', name: 'mcp__cua-driver__click', arguments: { pid: 99999, x: 10, y: 20 } }],
  ])('%s：host 没观察到应用，事件不带应用身份', async (_shape, toolCall) => {
    const { events } = await run('zh', [toolCall]);
    const [start] = startEvents(events);
    expect(start?.data).toMatchObject({ id: toolCall.id, name: toolCall.name });
    expect(start?.data).not.toHaveProperty('targetContext');
  });

  it('launch_app 只带模型给的 name：那个名字不上屏，流式期按入参写的 targetContext 被清掉', async () => {
    const { events } = await run('zh', [{
      id: 'launch-by-name',
      name: 'mcp__cua-driver__launch_app',
      arguments: { name: 'Notes' },
      // 流式期 narrateCuaToolCall 按入参推出来的那份（模型给的 name 成了 label）。
      targetContext: { kind: 'app', label: 'Notes' },
    }]);
    const [start] = startEvents(events);
    expect(start?.data).not.toHaveProperty('targetContext');
  });

  it('launch_app 带 bundle_id 但驱动里查不到应用：解析回落成裸 bundle id，只留图标提示、不出 label', async () => {
    const bundleId = 'example.not-installed';
    const { events } = await run('zh', [{
      id: 'launch-missing',
      name: 'mcp__cua-driver__launch_app',
      arguments: { bundle_id: bundleId },
    }], { list_apps: { success: true, output: '✅ Found 0 app(s): 0 running, 0 installed-not-running.', metadata: { mcpStructuredContent: { apps: [] } } } });
    const [start] = startEvents(events);
    expect(start?.data?.targetContext).toEqual({ kind: 'app', iconHint: bundleId });
  });

  it('launch_app 带 bundle_id 且驱动列出了应用：与点击同一份本地化应用名', async () => {
    const { events } = await run('zh', [{
      id: 'launch-bundle',
      name: 'mcp__cua-driver__launch_app',
      arguments: { bundle_id: 'com.apple.Notes' },
    }]);
    const [start] = startEvents(events);
    expect(start?.data?.targetContext).toEqual({ kind: 'app', label: '备忘录', iconHint: 'com.apple.Notes' });
  });

  it('只带 window_id 的调用：驱动 list_windows 报的应用名可直接上屏', async () => {
    const { events } = await run('zh', [{ id: 'win-click', name: 'mcp__cua-driver__click', arguments: { window_id: 77, x: 10, y: 20 } }], {
      list_windows: NOTES_LIST_WINDOWS,
    });
    const [start] = startEvents(events);
    expect(start?.data).toMatchObject({ id: 'win-click' });
    expect(start?.data?.targetContext).toEqual({ kind: 'app', label: 'Notes' });
  });
});
