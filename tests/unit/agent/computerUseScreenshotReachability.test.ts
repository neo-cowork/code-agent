// ============================================================================
// 装了 Computer Use 后，screenshot / ocr_search 能被加载、能进工具表
// （N-FIX-CU-SCREENSHOT-UNAVAILABLE-IN-TASK）
// ----------------------------------------------------------------------------
// 插件走真激活入口 PluginRegistry.installBuiltinCapability（插件页确认安装调的同一个），
// 不手搭工具注册。模型直接调用未加载工具时走 handleUnavailableToolCalls
// （MessageProcessor 唯一的调用点）。整轮执行（主链 + delegate_task 后台任务）见
// computerUseScreenshotRuns.test.ts。
// ============================================================================

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../src/host/services/cloud', () => ({
  getCloudConfigService: () => ({ getAllToolMeta: () => ({}) }),
}));
vi.mock('../../../src/host/mcp', () => ({
  getMCPClient: () => ({ getToolDefinitions: () => [] }),
}));

import type { Message, ToolCall } from '../../../src/shared/contract';
import type { ModelResponse } from '../../../src/host/agent/loopTypes';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { PluginRegistry } from '../../../src/host/plugins/pluginRegistry';
import { COMPUTER_USE_CAPABILITY_ID } from '../../../src/host/plugins/builtin/builtinCapabilityIds';
import { BUILTIN_PLUGIN_CATALOG } from '../../../src/host/plugins/builtin/catalog';
import { writeBuiltinCapabilityState } from '../../../src/host/plugins/builtin/computerUse/installState';
import { resetProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { getToolSearchService, resetToolSearchService } from '../../../src/host/services/toolSearch/toolSearchService';
import { getCoreToolDefinitions, getLoadedDeferredToolDefinitions } from '../../../src/host/tools/dispatch/toolDefinitions';
import { handleUnavailableToolCalls } from '../../../src/host/agent/runtime/messageProcessorUnavailableTools';
import { getDeferredToolsToPreloadForTurn, preloadDeferredToolsForTurn } from '../../../src/host/agent/runtime/contextAssembly/deferredToolPreload';
import { filterToolsByRunPolicy } from '../../../src/host/agent/runtime/toolRunPolicy';
import { backgroundTaskRunOptions } from '../../../src/host/task/backgroundTaskRunOptions';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';

const SCREEN_PROMPT = '帮我截一下现在的屏幕，看看开着哪些应用';

function buildCtx(prompt: string, overrides: Partial<RuntimeContext> = {}): RuntimeContext {
  const turn = TurnState.forTest({ effortLevel: 'medium', currentTurnId: 'turn-1', currentIterationSpanId: 'iteration-1' } as never);
  turn.beginRun(prompt);
  return {
    sessionId: 'session-cu',
    runId: 'run-cu',
    workingDirectory: '/tmp/cu-reachability',
    enableToolDeferredLoading: true,
    messages: [{ id: 'user-1', role: 'user', content: prompt, timestamp: 1 }] as Message[],
    artifact: ArtifactState.forTest(),
    modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash', maxTokens: 16384 },
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'hash-1' } as never),
    turn,
    turnQualityState: {},
    control: ControlState.forTest({} as never),
    stats: RunStatsState.forTest({ traceId: 'trace-1', totalToolCallCount: 0 } as never),
    turnTrace: { setTurn: vi.fn(), record: vi.fn(), flush: vi.fn(), getEvents: vi.fn().mockReturnValue([]) },
    onEvent: vi.fn(),
    ...overrides,
  } as unknown as RuntimeContext;
}

function buildContextAssembly(ctx: RuntimeContext) {
  const persisted: Message[] = [];
  const injected: string[] = [];
  const contextAssembly = {
    generateId: () => `msg-${persisted.length + 1}`,
    addAndPersistMessage: async (message: Message) => { persisted.push(message); ctx.messages.push(message); },
    injectSystemMessage: (message: string) => { injected.push(message); },
    pushPersistentSystemContext: () => undefined,
  };
  return { contextAssembly, persisted, injected };
}

describe('Computer Use 插件工具在装好后可加载（真插件激活入口）', () => {
  let dataDir: string;
  let registry: PluginRegistry;

  async function installComputerUse(): Promise<void> {
    // 插件页确认安装 = 先落安装状态，再走 PluginRegistry.installBuiltinCapability 激活
    await writeBuiltinCapabilityState(COMPUTER_USE_CAPABILITY_ID, 'installed', { dataDir });
    registry = new PluginRegistry();
    expect(await registry.installBuiltinCapability(COMPUTER_USE_CAPABILITY_ID)).toBe(true);
  }

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neo-cu-reachability-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', '');
    resetProtocolRegistry();
    resetToolSearchService();
  });

  afterEach(async () => {
    for (const { manifest } of BUILTIN_PLUGIN_CATALOG) await registry?.removeBuiltinCapability(manifest.id);
    vi.unstubAllEnvs();
    resetProtocolRegistry();
    resetToolSearchService();
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it.each(['screenshot', 'ocr_search'])(
    '%s：模型直接调用还没加载的它 → 当轮加载并交回普通执行链（proceed），不合成「当前修复步骤不可用」',
    async (toolName) => {
      await installComputerUse();
      const ctx = buildCtx(SCREEN_PROMPT);
      const { contextAssembly, persisted, injected } = buildContextAssembly(ctx);
      const call: ToolCall = { id: `call-${toolName}`, name: toolName, arguments: {} };
      const response = { type: 'tool_use', content: '', toolCalls: [call] } as unknown as ModelResponse;

      const outcome = await handleUnavailableToolCalls(
        { ctx, contextAssembly: contextAssembly as never, emitArtifactRepairStopError: () => undefined },
        response,
        [call],
        [call],
        new Set(['Read', 'ToolSearch']),
      );

      // 失败时这里会打出合成结果：error 含 "is not available in the current repair step"、narrowedBy: 'unavailable'
      expect(persisted.flatMap((message) => message.toolResults ?? [])).toEqual([]);
      expect(injected).toEqual([]);
      expect(outcome).toBe('proceed');
      expect(getToolSearchService().isToolLoaded(toolName)).toBe(true);
      // 下一轮请求的工具表真的带上它（不是只在已加载集合里挂个名字）
      expect(getLoadedDeferredToolDefinitions().map((definition) => definition.name)).toContain(toolName);
    },
  );

  it('同类：每个内置插件注册的工具被模型直接调用时都当轮加载并放行，没有一个落到「当前修复步骤不可用」', async () => {
    await installComputerUse();
    for (const { manifest } of BUILTIN_PLUGIN_CATALOG) {
      expect(await registry.installBuiltinCapability(manifest.id)).toBe(true);
    }
    const toolNames = BUILTIN_PLUGIN_CATALOG.flatMap(({ manifest }) => registry.getPlugin(manifest.id)?.registeredTools ?? []);
    expect(toolNames).toEqual(expect.arrayContaining(['screenshot', 'ocr_search', 'Browser', 'browser_action', 'browser_navigate']));

    const blocked: Array<{ tool: string; outcome: string; results: unknown[] }> = [];
    for (const toolName of toolNames) {
      const ctx = buildCtx(SCREEN_PROMPT);
      const { contextAssembly, persisted } = buildContextAssembly(ctx);
      const call: ToolCall = { id: `call-${toolName}`, name: toolName, arguments: {} };
      const outcome = await handleUnavailableToolCalls(
        { ctx, contextAssembly: contextAssembly as never, emitArtifactRepairStopError: () => undefined },
        { type: 'tool_use', content: '', toolCalls: [call] } as unknown as ModelResponse,
        [call],
        [call],
        new Set(['Read', 'ToolSearch']),
      );
      if (outcome !== 'proceed') {
        blocked.push({ tool: toolName, outcome, results: persisted.flatMap((message) => message.toolResults ?? []) });
      }
    }

    expect(blocked).toEqual([]);
  });

  it('ToolSearch 的 select:screenshot 加载的是 screenshot 本身，不再改写成没注册的 computer_use', async () => {
    await installComputerUse();

    const result = await getToolSearchService().searchTools('select:screenshot', { sessionId: 'session-cu' });

    expect(result.tools.map((tool) => ({ name: tool.name, loadable: tool.loadable }))).toEqual([
      { name: 'screenshot', loadable: true },
    ]);
    expect(result.loadedTools).toEqual(['screenshot']);
  });

  it('截屏意图预载：默认安装只注册 screenshot，就预载 screenshot', async () => {
    await installComputerUse();

    const loaded = preloadDeferredToolsForTurn(buildCtx(SCREEN_PROMPT));

    expect(loaded).toEqual(['screenshot']);
    expect(getLoadedDeferredToolDefinitions().map((definition) => definition.name)).toContain('screenshot');
  });

  it('文字前台上截屏意图不预载 screenshot：和 computer_use 一样留给后台任务（前台工具面不变）', async () => {
    await installComputerUse();

    expect(getDeferredToolsToPreloadForTurn(buildCtx(SCREEN_PROMPT, { foregroundToolFace: true }))).toEqual([]);
  });

  it('截屏意图预载：CUA state V2 打开、computer_use 真注册时仍预载 computer_use（对照）', async () => {
    vi.stubEnv('CODE_AGENT_CUA_STATE_V2', '1');
    await installComputerUse();

    expect(preloadDeferredToolsForTurn(buildCtx(SCREEN_PROMPT))).toEqual(['computer_use']);
  });

  it('后台任务那一轮的工具表（backgroundTaskRunOptions 的禁用表生效）留得住已加载的 screenshot / ocr_search', async () => {
    await installComputerUse();
    const service = getToolSearchService();
    service.selectTool('screenshot', 'session-cu');
    service.selectTool('ocr_search', 'session-cu');
    // TaskManager.startBackgroundTask 交给后台 run 的就是这份 options（含多 agent / 指挥台工具禁用表）
    const options = backgroundTaskRunOptions({ mode: 'normal' }, undefined, 'task-1');
    const ctx = buildCtx(SCREEN_PROMPT, { deniedToolNames: options.deniedToolNames } as Partial<RuntimeContext>);
    const tools = [...getCoreToolDefinitions(), ...getLoadedDeferredToolDefinitions()];
    expect(tools.map((tool) => tool.name)).toEqual(expect.arrayContaining(['screenshot', 'ocr_search']));

    const visible = filterToolsByRunPolicy(tools, ctx).map((tool) => tool.name);

    expect(options.deniedToolNames?.length).toBeGreaterThan(0);
    expect(visible).toEqual(expect.arrayContaining(['screenshot', 'ocr_search']));
  });
});
