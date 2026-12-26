import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly';
import type { AgentEvent } from '../../../src/shared/contract/agent';
import type { ModelConfig } from '../../../src/shared/contract';
import { inference, buildAiSdkAdaptiveFallbackInfo } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { handleImagePayloadExceededError } from '../../../src/host/agent/runtime/contextAssembly/inferenceImagePayloadError';
import { ContextLengthExceededError } from '../../../src/host/model/modelRouter';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { trackNode } from '../../../src/host/observability/posthogNode';
import { POSTHOG_EVENTS } from '../../../src/shared/observability/posthog-events';

const { mockGetApiKey, mockGetSettings, mockWarn } = vi.hoisted(() => ({
  mockGetApiKey: vi.fn(() => 'mock-key'),
  mockGetSettings: vi.fn((): {
    ui?: { language?: string };
    models: { providers: Record<string, { enabled?: boolean; displayName?: string; protocol?: string; baseUrl?: string }> };
  } => ({ models: { providers: {} } })),
  mockWarn: vi.fn(),
}));

vi.mock('../../../src/host/observability/posthogNode', () => ({ trackNode: vi.fn() }));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: mockWarn,
    error: vi.fn(),
    debug: vi.fn(),
  }),
  logger: {
    info: vi.fn(),
    warn: mockWarn,
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// readPreviewHealthLocale 直接 import configService，不走上面的 services barrel。
// 两条入口共用 mockGetSettings：没有 ui.language 时 locale 读失败回落 zh。
vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: mockGetApiKey, getSettings: mockGetSettings }),
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: mockGetApiKey, getSettings: mockGetSettings }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({
    startGenerationInSpan: vi.fn(),
    endGeneration: vi.fn(),
  }),
  // fixture 声明了 sessionId（= 打算落库），就必须给出能落库的 sessionManager。
  // 缺它时 addAndPersistMessage 的降级路径会抛，而它现在是 fail-closed 的（T-016）——
  // 补救说明写不进记录，这一轮就该中断，不该继续跑。
  getSessionManager: () => ({ addMessageToSession: vi.fn().mockResolvedValue(undefined) }),
}));

vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: {
    agent: vi.fn(),
    browser: vi.fn(),
  },
}));

// 只列 toolStrategy 诊断实际读取的字段（name/description/inputSchema +
// 后面用例追加的 source/mcpServer），不是完整 ToolDefinition（那还要求
// requiresPermission/permissionLevel 等这里用不到的字段）。
type MockToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  source?: string;
  mcpServer?: string;
};

const { mockToolDefinitions } = vi.hoisted(() => ({
  mockToolDefinitions: [
    { name: 'Read', description: 'read file', inputSchema: {} },
    { name: 'Edit', description: 'edit file', inputSchema: {} },
    { name: 'Write', description: 'write file', inputSchema: {} },
    { name: 'Append', description: 'append file', inputSchema: {} },
    { name: 'Bash', description: 'run command', inputSchema: {} },
    { name: 'Task', description: 'delegate task', inputSchema: {} },
  ] as MockToolDefinition[],
}));

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getCoreToolDefinitions: vi.fn().mockReturnValue(mockToolDefinitions),
  getLoadedDeferredToolDefinitions: vi.fn().mockReturnValue([]),
  getAllToolDefinitions: vi.fn().mockReturnValue(mockToolDefinitions),
  withDesignCanvasTools: vi.fn((tools) => tools),
  withoutGenericMediaToolsInDesign: vi.fn((tools) => tools),
  withEventReplyTools: vi.fn((tools) => tools),
}));

vi.mock('../../../src/host/tools/workbenchToolScope', () => ({
  filterToolDefinitionsByWorkbenchScope: vi.fn((tools) => tools),
}));

vi.mock('../../../src/host/session/streamSnapshot', () => ({
  createSnapshotHandler: vi.fn().mockReturnValue(vi.fn()),
}));

vi.mock('../../../src/host/context/tokenOptimizer', () => ({
  estimateModelMessageTokens: vi.fn().mockReturnValue(12),
  estimateTokens: vi.fn().mockReturnValue(5),
}));

vi.mock('../../../src/host/model/modelRouter', () => ({
  ContextLengthExceededError: class ContextLengthExceededError extends Error {
    requestedTokens = 0;
    maxTokens = 0;
    provider = 'mock';
  },
}));

vi.mock('../../../src/host/prompts/builder', () => ({
  needsArtifactTaskBrief: vi.fn((message: string) => /生成|html|game|write|create|build/i.test(message)),
}));

const { mockBroadcastToRenderer } = vi.hoisted(() => ({
  mockBroadcastToRenderer: vi.fn(),
}));

// T7：识图预处理全失败时的用户 toast 走 provider:fallback 广播（ProviderStatusNotice 订阅）。
vi.mock('../../../src/host/platform/windowBridge', () => ({
  broadcastToRenderer: mockBroadcastToRenderer,
}));

function buildCtx(overrides: Partial<ContextAssemblyCtx['runtime']> = {}): ContextAssemblyCtx {
  const onEvent = vi.fn();
  const inferenceMock = overrides.artifact?.repairGuard
    ? vi.fn().mockResolvedValue({ type: 'text', content: 'recovered', finishReason: 'stop' })
    : vi.fn()
      .mockRejectedValueOnce(new Error('[Xiaomi] stream ended before [DONE] with tool calls; refusing to execute incomplete tool arguments'))
      .mockResolvedValueOnce({ type: 'text', content: 'recovered', finishReason: 'stop' });
  const modelRouter = {
    inference: inferenceMock,
    detectRequiredCapabilities: vi.fn().mockReturnValue([]),
    getModelInfo: vi.fn().mockReturnValue({ supportsVision: true, supportsTool: true, capabilities: ['general'] }),
    getFallbackConfig: vi.fn().mockReturnValue(null),
    getVisionPreflightCandidates: vi.fn().mockReturnValue([]),
  };

  const runtime = {
    enableToolDeferredLoading: false,
    toolScope: undefined,
    stats: RunStatsState.forTest({ traceId: 'trace-1' } as never),
    turn: TurnState.forTest({ currentIterationSpanId: 'span-1', currentTurnId: 'turn-1', effortLevel: 'medium' }),
    sessionId: 'session-1',
    workingDirectory: '/tmp',
    modelConfig: {
      provider: 'mock',
      model: 'test-model',
      apiKey: 'mock-key',
      temperature: 0,
      maxTokens: 4096,
    },
    modelRouter,
    onEvent,
    control: ControlState.forTest(),
    contextHealth: ContextHealthState.forTest(),
    messages: [],
    artifact: ArtifactState.forTest(),
    ...overrides,
  } as any;

  return {
    runtime,
    compressionRecovery: { _autoCompactPaused: false, _summaryFailureStreak: 0, _summaryCooldownUntil: 0 },
    inferenceRecovery: {
      _artifactNonStreamingRetried: false,
      _artifactRepairCompactWriteRetried: false,
      _networkRetried: false,
    },
    taskProgress: {
      emitTaskProgress: vi.fn(),
    } as any,
    recordTokenUsage: vi.fn(),
    inference: vi.fn(),
    buildModelMessages: vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: '生成一个单文件 HTML game' },
    ]),
    checkAndAutoCompress: vi.fn(),
    // 乙类落点（2026-08-08 notification 事件零消费者工单）：writeAgentRecoveryNotice
    // 需要这两个来落一条 role:'system' 消息到 ctx.runtime.messages。
    generateId: vi.fn(() => 'recovery-notice-id'),
    recordContextEventsForMessage: vi.fn(),
  } as any;
}

describe('contextAssembly inference artifact retry', () => {
  // 这些用例通过 mock 掉的 modelRouter.inference 验证 inference.ts 的【引擎无关】编排逻辑
  // （artifact 重试 / repair-guard 注入 / vision fallback / 网络重试），断言也打在 modelRouter.inference 上。
  // 主 loop 默认引擎已翻成 aisdk（commit 65a61bab）后，runEngineInference 会绕过 modelRouter.inference
  // 走真实 inferenceViaAiSdk —— 'mock' 是测试夹具 provider，AI SDK 适配器解析不出 baseURL 直接崩，
  // 18 个用例齐挂。强制 legacy 引擎让 mock 重新生效；aisdk 派发本身由 aiSdkAdapter*.test.ts 覆盖。
  const prevEngine = process.env.CODE_AGENT_MODEL_ENGINE;
	  beforeEach(() => {
	    vi.clearAllMocks();
	    mockGetApiKey.mockReturnValue('mock-key');
	    mockGetSettings.mockReturnValue({ models: { providers: {} } });
	    process.env.CODE_AGENT_MODEL_ENGINE = 'legacy';
	  });
  afterEach(() => {
    if (prevEngine === undefined) delete process.env.CODE_AGENT_MODEL_ENGINE;
    else process.env.CODE_AGENT_MODEL_ENGINE = prevEngine;
  });

  it('forceFinalResponsePrompt 以 transient 尾巴形式追加（不打前缀缓存、legacy claude 不丢失）', async () => {
    const ctx = buildCtx();
    ctx.runtime.control.forceFinalResponse('forced', '<force-final-response>wrap up now</force-final-response>');
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'final',
      finishReason: 'stop',
    });

    await inference(ctx);

    const [sentMessages] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const last = sentMessages[sentMessages.length - 1];
    expect(last.role).toBe('system');
    expect(last.content).toContain('wrap up now');
    expect(last.transient).toBe(true);
  });

  it('emits user-visible progress while waiting for artifact model output', async () => {
    const ctx = buildCtx();
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.taskProgress.emitTaskProgress).toHaveBeenCalledWith(
      'generating',
      '正在整理结果…',
    );
  });

  it('attaches tool strategy diagnostics with MCP selection to the model decision', async () => {
    const originalLength = mockToolDefinitions.length;
    mockToolDefinitions.push({
      name: 'mcp__github__search_code',
      description: 'search GitHub code',
      inputSchema: {},
      source: 'mcp',
      mcpServer: 'github',
    });
    try {
      const ctx = buildCtx();
      ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
        type: 'text',
        content: 'ok',
        finishReason: 'stop',
        usage: { inputTokens: 90, outputTokens: 12 },
      });

      const response = await inference(ctx);

      expect(response.runtimeDiagnostics?.toolStrategy).toMatchObject({
        visibleToolCount: 7,
        mcpToolCount: 1,
        mcpServerIds: ['github'],
        programmaticToolCalling: 'unavailable',
        programmaticToolCount: 0,
        programmaticEvidence: { workflowExperiment: false },
        tokenSavings: {
          status: 'estimated',
          savedTokens: 35,
          detail: expect.stringContaining('真实账单以服务商用量为准'),
          measurement: {
            savingsSource: 'tool-spec-local-estimate',
            usageSource: 'model-response-usage',
            providerReportedSavings: false,
          },
          basis: {
            source: 'tool-spec-local-estimate',
            toolCount: 7,
            previewToolCount: 7,
            fields: ['name', 'description', 'inputSchema'],
          },
          providerUsage: {
            source: 'model-response-usage',
            inputTokens: 90,
            outputTokens: 12,
            totalTokens: 102,
          },
        },
      });
      expect(response.runtimeDiagnostics?.modelDecision?.toolStrategy).toMatchObject({
        visibleToolCount: 7,
        mcpToolCount: 1,
        mcpServerIds: ['github'],
        tokenSavings: {
          status: 'estimated',
          savedTokens: 35,
          measurement: {
            savingsSource: 'tool-spec-local-estimate',
            usageSource: 'model-response-usage',
            providerReportedSavings: false,
          },
          basis: {
            source: 'tool-spec-local-estimate',
            toolCount: 7,
            previewToolCount: 7,
            fields: ['name', 'description', 'inputSchema'],
          },
          providerUsage: {
            source: 'model-response-usage',
            inputTokens: 90,
            outputTokens: 12,
            totalTokens: 102,
          },
        },
      });
    } finally {
      mockToolDefinitions.splice(originalLength);
    }
  });

  it('upgrades tool token savings when provider usage reports saved tokens', async () => {
    const ctx = buildCtx();
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
      usage: {
        inputTokens: 90,
        outputTokens: 12,
        providerReportedSavedTokens: 17,
      },
    });

    const response = await inference(ctx);

    expect(response.runtimeDiagnostics?.toolStrategy?.tokenSavings).toMatchObject({
      status: 'provider-reported',
      savedTokens: 17,
      detail: expect.stringContaining('服务商已回传工具节省量'),
      measurement: {
        savingsSource: 'provider-reported',
        usageSource: 'model-response-usage',
        providerReportedSavings: true,
      },
      providerReport: {
        source: 'provider-reported',
        savedTokens: 17,
      },
      providerUsage: {
        source: 'model-response-usage',
        inputTokens: 90,
        outputTokens: 12,
        totalTokens: 102,
      },
    });
    expect(response.runtimeDiagnostics?.toolStrategy?.tokenSavings?.basis).toBeUndefined();
    expect(response.runtimeDiagnostics?.modelDecision?.toolStrategy?.tokenSavings).toMatchObject({
      status: 'provider-reported',
      savedTokens: 17,
      measurement: {
        savingsSource: 'provider-reported',
        usageSource: 'model-response-usage',
        providerReportedSavings: true,
      },
      providerReport: {
        source: 'provider-reported',
        savedTokens: 17,
      },
    });
  });

  it('records provider usage when the whole prompt was written to the cache', async () => {
    const ctx = buildCtx();
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text', content: 'ok', finishReason: 'stop',
      usage: { inputTokens: 0, outputTokens: 12, cacheCreationTokens: 12_000 },
    });
    await inference(ctx);
    expect(ctx.recordTokenUsage).toHaveBeenCalledTimes(1);
    expect(ctx.recordTokenUsage).toHaveBeenCalledWith(0, 12, expect.objectContaining({ cacheCreationTokens: 12_000 }), 'provider');
  });

  it('aligns the final message model decision with the selected provider fallback', async () => {
    const ctx = buildCtx({
      modelConfig: {
        provider: 'moonshot',
        model: 'kimi-k2.5',
        apiKey: 'main-key',
        temperature: 0,
        maxTokens: 4096,
        adaptive: true,
      },
    });
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'fallback ok',
      finishReason: 'stop',
      actualProvider: 'deepseek',
      actualModel: 'deepseek-v4-flash',
      fallback: {
        from: { provider: 'moonshot', model: 'kimi-k2.5' },
        to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      reason: 'Moonshot API error: 503 service unavailable',
      category: 'provider_unavailable',
      strategy: 'adaptive-provider-fallback',
      tried: [
          {
            provider: 'moonshot',
            model: 'kimi-k2.5',
            status: 'tried',
            reason: 'primary_failed',
            category: 'provider_unavailable',
          },
          {
            provider: 'deepseek',
            model: 'deepseek-v4-flash',
            status: 'selected',
            reason: 'fallback_selected',
            category: 'provider_unavailable',
          },
        ],
      },
    });

    const response = await inference(ctx);

    expect(response.runtimeDiagnostics?.modelDecision).toMatchObject({
      requestedProvider: 'moonshot',
      requestedModel: 'kimi-k2.5',
      resolvedProvider: 'deepseek',
      resolvedModel: 'deepseek-v4-flash',
      reason: 'fallback-availability',
      fallbackFrom: 'moonshot/kimi-k2.5',
      fallbackKind: 'availability',
      fallbackRoute: {
        from: { provider: 'moonshot', model: 'kimi-k2.5' },
        to: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      },
      speedPolicy: 'fallback-recovery',
      providerHealthSnapshot: {
        provider: 'deepseek',
        status: 'unknown',
      },
    });
    // 可用性回落不带能力 code，renderer 按「不可用」组句。
    expect(response.runtimeDiagnostics?.modelDecision).not.toHaveProperty('fallbackCapability');
    expect(response.runtimeDiagnostics?.modelDecision?.strategySummary ?? '').not.toContain('原模型 moonshot');
  });

	  it('emits tool policy when capability fallback disables tools', async () => {
	    mockGetSettings.mockReturnValue({
	      models: {
	        providers: {
	          zhipu: {
	            enabled: true,
	            displayName: 'Zhipu Relay',
	            protocol: 'openai',
	            baseUrl: 'https://relay.example.com/zhipu/v1',
	          },
	        },
	      },
	    });
	    const ctx = buildCtx({
      modelConfig: {
        provider: 'mock',
        model: 'text-only',
        apiKey: 'mock-key',
        temperature: 0,
        maxTokens: 4096,
        adaptive: true,
      },
    });
    vi.mocked(ctx.runtime.modelRouter.detectRequiredCapabilities).mockReturnValue(['vision']);
    vi.mocked(ctx.runtime.modelRouter.getFallbackConfig).mockReturnValue({
      provider: 'zhipu',
      model: 'glm-4.5v',
      apiKey: 'fallback-key',
      maxTokens: 2048,
    });
    vi.mocked(ctx.runtime.modelRouter.getModelInfo).mockImplementation((provider: string, modelId: string) => {
      if (provider === 'zhipu') {
        return {
          id: modelId, name: modelId, maxTokens: 4096, supportsStreaming: true,
          supportsVision: true, supportsTool: false, capabilities: ['vision'],
        };
      }
      return {
        id: modelId, name: modelId, maxTokens: 4096, supportsStreaming: true,
        supportsVision: false, supportsTool: true, capabilities: [],
      };
    });
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'vision answer',
      finishReason: 'stop',
    });
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: '请分析这张图片里的内容' },
    ]);

    const response = await inference(ctx);

    const fallbackEvents = vi.mocked(ctx.runtime.onEvent).mock.calls
      .map(([event]: [AgentEvent]) => event)
      .filter((event) => event.type === 'model_fallback');
    expect(fallbackEvents).toHaveLength(1);
    const fallbackEvent = fallbackEvents[fallbackEvents.length - 1];
    expect(fallbackEvent?.data).toMatchObject({
      reason: 'vision',
      from: 'mock/text-only',
      to: 'zhipu/glm-4.5v',
	      strategy: 'adaptive-capability-fallback',
	      toIdentity: {
	        provider: 'zhipu',
	        displayName: 'Zhipu Relay',
	        protocol: 'openai',
	        transportLabel: 'OpenAI-compatible',
	        endpoint: 'https://relay.example.com/zhipu/v1',
	      },
	      toolPolicy: {
        status: 'disabled',
        reason: 'fallback_model_without_tool_support',
        originalToolCount: 6,
        effectiveToolCount: 0,
        disabledToolNames: ['Append', 'Bash', 'Edit', 'Read', 'Task', 'Write'],
      },
    });
    // N-FIX-FALLBACK-BANNER-TO-FIELD-ZH-LITERAL：非耗尽事件不带 exhausted 标记
    expect(fallbackEvent?.data).not.toHaveProperty('exhausted');
    const [, effectiveTools] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(effectiveTools).toEqual([]);
    expect(response).toMatchObject({
      actualProvider: 'zhipu',
      actualModel: 'glm-4.5v',
      fallback: {
        from: { provider: 'mock', model: 'text-only' },
        to: { provider: 'zhipu', model: 'glm-4.5v' },
        category: 'capability',
        strategy: 'adaptive-capability-fallback',
      },
    });
    expect(response.runtimeDiagnostics?.modelDecision).toMatchObject({
      requestedProvider: 'mock',
      requestedModel: 'text-only',
      resolvedProvider: 'zhipu',
      resolvedModel: 'glm-4.5v',
      reason: 'capability-vision',
      fallbackFrom: 'mock/text-only',
      fallbackKind: 'capability',
      fallbackCapability: 'vision',
      fallbackRoute: {
        from: { provider: 'mock', model: 'text-only' },
        to: { provider: 'zhipu', model: 'glm-4.5v' },
      },
      providerHealthSnapshot: {
        provider: 'zhipu',
        status: 'unknown',
      },
      toolPolicy: 'disabled-by-model',
    });
    expect(response.runtimeDiagnostics?.modelDecision?.strategySummary ?? '').not.toContain('原模型 mock');
  });

  const MODEL_ID_LEAK = /glm-|mimo-|deepseek-|omni|flash/i;
  const VISION_TOOL_UNSUPPORTED_COPY = {
    zh: '识图模型不能调用工具，这次回答只用文字完成。',
    en: "The image-reading model can't use tools, so this reply will be text only.",
  } as const;

  async function runVisionToolUnsupportedFallback(
    language: 'zh' | 'en' | undefined,
    options?: {
      userContent?: string | Array<{ type: 'text'; text: string } | { type: 'image'; source: { type: 'base64'; media_type: 'image/png'; data: string } }>;
      messages?: Array<{ role: string; content: string; isMeta?: boolean }>;
      settingsError?: Error;
    },
  ) {
    mockWarn.mockClear();
    if (options?.settingsError) {
      mockGetSettings.mockImplementation(() => {
        throw options.settingsError;
      });
    } else {
      mockGetSettings.mockReturnValue({
        ...(language !== undefined ? { ui: { language } } : {}),
        models: {
          providers: {
            zhipu: {
              enabled: true,
              displayName: 'Zhipu Relay',
              protocol: 'openai',
              baseUrl: 'https://relay.example.com/zhipu/v1',
            },
          },
        },
      });
    }
    const persistMessage = vi.fn().mockResolvedValue(undefined);
    const ctx = buildCtx({
      persistMessage,
      ...(options?.messages ? { messages: options.messages as any } : {}),
      modelConfig: {
        provider: 'mock',
        model: 'text-only',
        apiKey: 'mock-key',
        temperature: 0,
        maxTokens: 4096,
        adaptive: true,
      },
    });
    vi.mocked(ctx.runtime.modelRouter.detectRequiredCapabilities).mockReturnValue(['vision']);
    vi.mocked(ctx.runtime.modelRouter.getFallbackConfig).mockReturnValue({
      provider: 'zhipu',
      model: 'glm-4.5v',
      apiKey: 'fallback-key',
      maxTokens: 2048,
    });
    vi.mocked(ctx.runtime.modelRouter.getModelInfo).mockImplementation((provider: string, modelId: string) => {
      if (provider === 'zhipu') {
        return {
          id: modelId, name: modelId, maxTokens: 4096, supportsStreaming: true,
          supportsVision: true, supportsTool: false, capabilities: ['vision'],
        };
      }
      return {
        id: modelId, name: modelId, maxTokens: 4096, supportsStreaming: true,
        supportsVision: false, supportsTool: true, capabilities: [],
      };
    });
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'vision answer',
      finishReason: 'stop',
    });
    const defaultUserContent = options?.userContent ?? (language === 'en'
      ? 'Please analyze the contents of this image'
      : '请分析这张图片里的内容');
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: defaultUserContent },
    ]);

    const response = await inference(ctx);
    const fallbackEvents = vi.mocked(ctx.runtime.onEvent).mock.calls
      .map(([event]: [AgentEvent]) => event)
      .filter((event) => event.type === 'model_fallback');
    const notice = (ctx.runtime.messages as Array<{
      role: string;
      content: string;
      metadata?: { agentRecoveryNotice?: { kind?: string } };
    }>).find((message) => message.metadata?.agentRecoveryNotice?.kind === 'vision_tool_unsupported');
    return { ctx, response, persistMessage, fallbackEvents, notice };
  }

  it.each(['zh', 'en'] as const)('persists the vision_tool_unsupported notice for UI language %s without the fallback model id', async (language) => {
    const { persistMessage, fallbackEvents, notice } = await runVisionToolUnsupportedFallback(language);

    expect(fallbackEvents).toHaveLength(1);
    expect(fallbackEvents[0]?.data).toMatchObject({
      to: 'zhipu/glm-4.5v',
      toolPolicy: { reason: 'fallback_model_without_tool_support' },
    });
    expect(notice).toBeDefined();
    expect(notice!.role).toBe('system');
    expect(notice!.content).toBe(VISION_TOOL_UNSUPPORTED_COPY[language]);
    expect(notice!.content).not.toMatch(MODEL_ID_LEAK);
    expect(notice).toHaveProperty('metadata.agentRecoveryNotice.kind', 'vision_tool_unsupported');
    expect(persistMessage).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'system', content: notice!.content }),
    );
  });

  it('matches vision_tool_unsupported notice to English conversation even when UI language is zh, and follows UI language on image-only turns', async () => {
    const enUnderZhUi = await runVisionToolUnsupportedFallback('zh', {
      userContent: [
        { type: 'text', text: 'What error code is shown in this dialog screenshot?' },
        { type: 'text', text: '🖼️ 用户上传了图片: dialog.png\n路径: /tmp/dialog.png\n如果当前模型不能直接看图，先调用 image_analyze 读取这个路径，再回答用户问题。' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      ],
    });
    expect(enUnderZhUi.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.en);

    const enWithExcelBeforeImage = await runVisionToolUnsupportedFallback('en', {
      userContent: [
        { type: 'text', text: 'Check total' },
        { type: 'text', text: '📊 **Excel 文件: report.xlsx** (2 个工作表, 50 行数据)\n\n⚠️ 以下是已解析的表格数据（CSV 格式），无需调用工具读取：\n\n```csv\n项目,金额\n差旅,1234\n```' },
        { type: 'text', text: '🖼️ 用户上传了图片: receipt.png\n路径: /tmp/receipt.png\n如果当前模型不能直接看图，先调用 image_analyze 读取这个路径，再回答用户问题。' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      ],
    });
    expect(enWithExcelBeforeImage.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.en);

    const imageOnlyUnderEnUi = await runVisionToolUnsupportedFallback('en', {
      userContent: [
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
      ],
    });
    expect(imageOnlyUnderEnUi.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.en);

    const imageOnlyFollowUp = await runVisionToolUnsupportedFallback('zh', {
      userContent: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
      messages: [
        { role: 'user', content: 'Please help me read this screenshot.' },
        { role: 'user', content: '隐藏中文 meta', isMeta: true },
        { role: 'user', content: '' },
      ],
    });
    expect(imageOnlyFollowUp.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.en);
  });

  it('logs distinguishable warn when configService throws or ui.language is missing on vision_tool_unsupported fallback', async () => {
    const enThrowing = await runVisionToolUnsupportedFallback('zh', {
      userContent: 'What error code is shown in this dialog screenshot?',
      settingsError: new Error('settings store failed'),
    });
    expect(enThrowing.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.en);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: 'config_read_failed', error: 'settings store failed' }),
    );

    const neutralThrowing = await runVisionToolUnsupportedFallback('zh', {
      userContent: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
      settingsError: new Error('settings store failed'),
    });
    expect(neutralThrowing.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.zh);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: 'config_read_failed', error: 'settings store failed' }),
    );

    const missingLang = await runVisionToolUnsupportedFallback(undefined, {
      userContent: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
    });
    expect(missingLang.notice?.content).toBe(VISION_TOOL_UNSUPPORTED_COPY.zh);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ reason: 'missing_or_invalid_ui_language', language: undefined }),
    );
  });

  it('caps main inference output tokens with per-run inferenceOptions', async () => {
    const ctx = buildCtx({
      inferenceOptions: {
        maxOutputTokens: 128,
      },
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    const [, , config, , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(config.maxTokens).toBe(128);
    expect(options).toMatchObject({ maxOutputTokens: 128 });
  });

  it('fails before provider inference when the per-run input token budget is exceeded', async () => {
    const ctx = buildCtx({
      inferenceOptions: {
        maxInputTokens: 1,
      },
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'should not run',
      finishReason: 'stop',
    });

    await expect(inference(ctx)).rejects.toThrow(/input token budget exceeded before provider request/i);

    expect(ctx.runtime.modelRouter.inference).not.toHaveBeenCalled();
  });

  it('does not runtime-retry network failures when the per-run paid-smoke guard disables retries', async () => {
    const ctx = buildCtx({
      inferenceOptions: {
        disableRuntimeNetworkRetry: true,
      },
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 2,
        phase: 'targeted_repair',
      },
      }),
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn()
      .mockRejectedValueOnce(new Error('Network request failed: socket hang up'))
      .mockResolvedValueOnce({ type: 'text', content: 'should not retry', finishReason: 'stop' });
    ctx.inference = vi.fn(() => inference(ctx));

    await expect(inference(ctx)).rejects.toThrow(/socket hang up/);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    expect(ctx.inference).not.toHaveBeenCalled();
    expect(ctx.inferenceRecovery._networkRetried).toBe(false);
  });

  it('emits repair-specific progress while waiting for artifact repair output', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 1,
        phase: 'targeted_repair',
      },
      }),
    });

    await inference(ctx);

    expect(ctx.taskProgress.emitTaskProgress).toHaveBeenCalledWith(
      'generating',
      '正在写入修正内容…',
    );
  });

  it.each(['zh', 'en'] as const)('persists artifact_stream_retry for UI language %s and retries once without streaming', async (language) => {
    mockGetSettings.mockReturnValue({ ui: { language }, models: { providers: {} } });
    const persistMessage = vi.fn().mockResolvedValue(undefined);
    const ctx = buildCtx({ persistMessage });

    const result = await inference(ctx);

    expect(result).toMatchObject({ type: 'text', content: 'recovered', finishReason: 'stop' });
    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(2);
    expect(ctx.runtime.modelRouter.inference).toHaveBeenNthCalledWith(
      2,
      expect.any(Array),
      expect.any(Array),
      expect.objectContaining(ctx.runtime.modelConfig),
      undefined,
      undefined,
      { forceNonStreaming: true, disableProviderTransientRetry: true },
    );
    // 乙类落点：不再走零消费者的 notification 事件，改成登记制 system 消息（回看对话可见）。
    const notice = expect.objectContaining({
      role: 'system',
      content: language === 'zh'
        ? '生成文件时模型流中断，正在切换到更稳的非流式方式重试。'
        : 'The connection dropped while the file was being generated. Retrying a more reliable way.',
      metadata: expect.objectContaining({
        agentRecoveryNotice: { kind: 'artifact_stream_retry' },
      }),
    });
    expect(ctx.runtime.messages).toContainEqual(notice);
    expect(persistMessage).toHaveBeenCalledWith(notice);
    expect(ctx.taskProgress.emitTaskProgress).toHaveBeenCalledWith(
      'generating',
      language === 'zh'
        ? '模型连接中断，正在换一种方式重新生成产物…'
        : 'Connection to the model dropped. Regenerating the file another way',
    );
    expect(ctx.inferenceRecovery._artifactNonStreamingRetried).toBe(false);
  });

  it('uses same-provider vision fallback as preflight, then keeps the main model for answering', async () => {
    mockGetApiKey.mockReturnValue('');
    const ctx = buildCtx({
      modelConfig: {
        provider: 'xiaomi',
        model: 'mimo-v2.5-pro',
        apiKey: 'current-xiaomi-key',
        temperature: 0,
        maxTokens: 131072,
        // adaptive=true 才会启用 capability fallback（含 vision 预处理）。
        // 自 fabfd751(2026-05-22) 起，显式模型不再自动 fallback；本用例测的就是预处理
        // 路径，必须显式开 adaptive，否则 preflight 被跳过、只剩 1 次主模型调用。
        adaptive: true,
      },
    } as any);
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张图' },
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'base64data',
            },
          },
        ],
      },
    ]);
    ctx.runtime.modelRouter.inference = vi.fn()
      .mockResolvedValueOnce({
        type: 'text',
        content: '图片里是一个应用截图。',
        finishReason: 'stop',
      })
      .mockResolvedValueOnce({
        type: 'text',
        content: 'ok',
        finishReason: 'stop',
      });
    ctx.runtime.modelRouter.detectRequiredCapabilities = vi.fn().mockReturnValue(['vision']);
    ctx.runtime.modelRouter.getModelInfo = vi.fn()
      .mockReturnValueOnce({ supportsVision: false, supportsTool: true, capabilities: ['general'] })
      .mockReturnValueOnce({ supportsVision: true, supportsTool: true, capabilities: ['general', 'vision'] });
    ctx.runtime.modelRouter.getFallbackConfig = vi.fn().mockReturnValue({
      provider: 'xiaomi',
      model: 'mimo-v2-omni',
      apiKey: 'current-xiaomi-key',
      maxTokens: 131072,
    });
    ctx.runtime.modelRouter.getVisionPreflightCandidates = vi.fn().mockReturnValue([{
      provider: 'xiaomi',
      model: 'mimo-v2-omni',
      apiKey: 'current-xiaomi-key',
      maxTokens: 131072,
    }]);

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(2);
    const [preflightMessages, preflightTools, preflightConfig] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(preflightTools).toEqual([]);
    expect(preflightConfig).toMatchObject({
      provider: 'xiaomi',
      model: 'mimo-v2-omni',
      apiKey: 'current-xiaomi-key',
    });
    expect(JSON.stringify(preflightMessages)).toContain('请把图片内容整理成给主模型使用的事实摘要');

    const [mainMessages, , mainConfig] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[1];
    expect(mainConfig).toMatchObject({
      provider: 'xiaomi',
      model: 'mimo-v2.5-pro',
      apiKey: 'current-xiaomi-key',
    });
    expect(JSON.stringify(mainMessages)).toContain('[视觉预处理结果]');
    expect(JSON.stringify(mainMessages)).toContain('图片里是一个应用截图。');
    expect(JSON.stringify(mainMessages)).not.toContain('"type":"image"');
    // 乙类落点：不再走零消费者的 notification 事件，改成登记制 system 消息（回看对话可见）。
    expect(ctx.runtime.messages).toContainEqual(
      expect.objectContaining({
        role: 'system',
        content: '已先读取图片内容，再继续回答。',
        metadata: expect.objectContaining({
          agentRecoveryNotice: { kind: 'vision_preflight_used' },
        }),
      }),
    );
  });

  // T7：识图预处理链路全失败——两条真机复现路径。区分"零候选"（一个已配 Key 的识图
  // 模型都没有，真机 2026-08-07 那次的实际根因）和"候选都配了但调用报错"（网络/额度/超时）。
  it('reports zero vision candidates as vision_no_key, not a generic "all failed" toast', async () => {
    const ctx = buildCtx({
      modelConfig: {
        provider: 'longcat',
        model: 'LongCat-2.0',
        apiKey: 'longcat-key',
        temperature: 0.7,
        maxTokens: 131072,
        // adaptive 缺省（显式模型），复现真机日志「不启用 vision 整轮模型切换」那一支
      },
    } as any);
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张截图' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'base64data' } },
        ],
      },
    ]);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValueOnce({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });
    ctx.runtime.modelRouter.detectRequiredCapabilities = vi.fn().mockReturnValue(['vision']);
    ctx.runtime.modelRouter.getModelInfo = vi.fn().mockReturnValue({
      supportsVision: false,
      supportsTool: true,
      capabilities: ['general'],
    });
    // 零候选：没有一个视觉模型配了 Key（真机 2026-08-07 的实际根因——routing.vision 选了
    // xiaomi/mimo-v2-omni，但从没填过 Key，zhipu/其它 provider 同样零 Key）
    ctx.runtime.modelRouter.getVisionPreflightCandidates = vi.fn().mockReturnValue([]);

    await inference(ctx);
    // broadcastVisionPreflightUnavailable 是 fire-and-forget（void，内含一次动态 import），
    // 给它一个宏任务把动态 import 的 promise 链走完，再断言。
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockBroadcastToRenderer).toHaveBeenCalledWith('provider:fallback', expect.objectContaining({
      from: { provider: 'longcat', model: 'LongCat-2.0' },
      to: { provider: 'longcat', model: 'LongCat-2.0' },
      category: 'vision_no_key',
      tried: [],
    }));
    const [mainMessages] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(JSON.stringify(mainMessages)).not.toContain('"type":"image"');
  });

  it('reports all-candidates-failed as vision_unavailable with per-provider error categories', async () => {
    const ctx = buildCtx({
      modelConfig: {
        provider: 'longcat',
        model: 'LongCat-2.0',
        apiKey: 'longcat-key',
        temperature: 0.7,
        maxTokens: 131072,
      },
    } as any);
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张截图' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'base64data' } },
        ],
      },
    ]);
    // 第一次调用是识图预处理候选（会失败），第二次是主模型最终作答
    ctx.runtime.modelRouter.inference = vi.fn()
      .mockRejectedValueOnce(new Error('401 Unauthorized: invalid api key'))
      .mockResolvedValueOnce({ type: 'text', content: 'ok', finishReason: 'stop' });
    ctx.runtime.modelRouter.detectRequiredCapabilities = vi.fn().mockReturnValue(['vision']);
    ctx.runtime.modelRouter.getModelInfo = vi.fn().mockReturnValue({
      supportsVision: false,
      supportsTool: true,
      capabilities: ['general'],
    });
    ctx.runtime.modelRouter.getVisionPreflightCandidates = vi.fn().mockReturnValue([{
      provider: 'zhipu',
      model: 'glm-4.6v-flash',
      apiKey: 'zhipu-key',
      maxTokens: 8192,
    }]);

    await inference(ctx);
    // broadcastVisionPreflightUnavailable 是 fire-and-forget（void，内含一次动态 import），
    // 给它一个宏任务把动态 import 的 promise 链走完，再断言。
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mockBroadcastToRenderer).toHaveBeenCalledWith('provider:fallback', expect.objectContaining({
      from: { provider: 'longcat', model: 'LongCat-2.0' },
      to: { provider: 'longcat', model: 'LongCat-2.0' },
      category: 'vision_unavailable',
      tried: [
        expect.objectContaining({
          provider: 'zhipu',
          model: 'glm-4.6v-flash',
          category: 'auth',
        }),
      ],
    }));
    const [mainMessages] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[1];
    expect(JSON.stringify(mainMessages)).not.toContain('"type":"image"');
  });

  it('T3b: narrows tools by allowedToolNames (run policy) and reports observability like strict_skill/artifact_repair', async () => {
    const ctx = buildCtx({
      allowedToolNames: ['Read', 'Task'],
    });
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    const [, tools] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual(['Read', 'Task']);
    expect(vi.mocked(trackNode)).toHaveBeenCalledWith(
      POSTHOG_EVENTS.TOOL_SCOPE_NARROWED,
      expect.objectContaining({
        sessionId: 'session-1',
        narrowedBy: 'run_policy',
        before: mockToolDefinitions.length,
        after: 2,
      }),
    );
  });

  it('narrows visible tools during artifact repair mode before a patch exists', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 2,
        phase: 'targeted_repair',
      },
      }),
    });

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    const [, tools, , , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
    // Route A: repair mode is always write-priority — the goal is to patch.
    expect(options).toMatchObject({ artifactRepairActive: true, artifactRepairWritePriority: true });
  });

  it('allows validation Bash during artifact repair after a patch exists', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 2,
        phase: 'targeted_repair',
        patched: true,
      },
      }),
    });

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    const [, tools] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    // Route A: post-patch keeps Read alongside the mutation tools and adds Bash.
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
  });

  it('does not seed artifact repair guard from a user repair request without validator output', async () => {
    const ctx = buildCtx({
      messages: [
        {
          id: 'user-repair',
          role: 'user',
          content: '修复 /tmp/game.html 这个 HTML 游戏，当前 validator failed: runSmokeTest reachability progressPlan 未通过。',
          timestamp: Date.now(),
        },
      ],
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.runtime.artifact.repairGuard).toBeUndefined();
    const [, tools] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Task', 'Write']);
  });

  it('seeds artifact repair guard before the first inference from a validator envelope', async () => {
    const ctx = buildCtx({
      messages: [
        {
          id: 'validator-failed',
          role: 'system',
          content: [
            '<artifact-validation-failed kind="interactive_artifact">',
            'attempts: 1',
            'repair phase: baseline_repair',
            'target file: /tmp/game.html',
            'runSmokeTest reachability progressPlan 未通过。',
            '</artifact-validation-failed>',
          ].join('\n'),
          timestamp: Date.now(),
        },
      ],
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.runtime.artifact.repairGuard).toMatchObject({
      targetFile: '/tmp/game.html',
      phase: 'initial_repair',
      patched: false,
    });
    const [, tools] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
  });

  it('does not seed artifact repair guard for fresh generation requests that mention the test contract', async () => {
    const ctx = buildCtx({
      messages: [
        {
          id: 'user-create',
          role: 'user',
          content: 'Create a single-file browser game at corgi-platformer.html. Include window.__GAME_TEST__ with reset(), step(), getState(), and runSmokeTest().',
          timestamp: Date.now(),
        },
      ],
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.runtime.artifact.repairGuard).toBeUndefined();
    const [, tools, , , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Task', 'Write']);
    expect(options).toMatchObject({ artifactRepairActive: false });
    expect(ctx.taskProgress.emitTaskProgress).toHaveBeenCalledWith(
      'generating',
      '正在整理结果…',
    );
  });

  it('does not seed artifact repair guard from stale persistent context during fresh generation', async () => {
    const ctx = buildCtx({
      messages: [
        {
          id: 'user-create-stale-context',
          role: 'user',
          content: [
            'Create a complete single-file browser platformer game at /private/tmp/new-game.html.',
            'Include machine-checkable game validation with window.__GAME_TEST__.',
            'Do not use test-only direct state grants or existence-only coverage.',
          ].join(' '),
          timestamp: Date.now(),
        },
      ],
      contextHealth: ContextHealthState.forTest({ persistentSystemContext: [
        '修复 /private/tmp/code-agent-hard-fail-game.html 这个已经存在的单文件 HTML 互动游戏。当前 validator 失败摘要：runSmokeTest 把对象存在、机制注册或覆盖声明当成通过证据。',
      ] } as never),
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.runtime.artifact.repairGuard).toBeUndefined();
    const [, tools, , , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Task', 'Write']);
    expect(options).toMatchObject({ artifactRepairActive: false });
  });

  it('seeds active repair issue codes before the first inference from validator failure text', async () => {
    const ctx = buildCtx({
      messages: [
        {
          id: 'validator-repair-coverage',
          role: 'system',
          content: [
            '<artifact-validation-failed kind="interactive_artifact">',
            'attempts: 1',
            'repair phase: baseline_repair',
            'target file: /tmp/game.html',
            'runSmokeTest 把对象存在、机制注册或覆盖声明当成通过证据；这不能证明玩家实际触发了奖励、风险或机制。',
            '</artifact-validation-failed>',
          ].join('\n'),
          timestamp: Date.now(),
        },
      ],
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.runtime.artifact.repairGuard).toMatchObject({
      targetFile: '/tmp/game.html',
      phase: 'initial_repair',
      activeIssueCodes: ['coverage_without_runtime_evidence'],
    });
    const [, tools, config, , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
    expect(config.maxTokens).toBe(4096);
    expect(options?.artifactRepairActive).toBe(true);
    // Route A: repair mode is always write-priority.
    expect(options?.artifactRepairWritePriority).toBe(true);
  });

  it('seeds playability repair mode from user-visible interaction failures', async () => {
    const ctx = buildCtx({
      messages: [
        {
          id: 'validator-playability-repair',
          role: 'system',
          content: [
            '<artifact-playability-failed>',
            'target file: /tmp/game.html',
            '现在台阶没法上去，能力道具拿不到，交互玩不通。',
            '</artifact-playability-failed>',
          ].join('\n'),
          timestamp: Date.now(),
        },
      ],
    } as any);
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
    });

    await inference(ctx);

    expect(ctx.runtime.artifact.repairGuard).toMatchObject({
      targetFile: '/tmp/game.html',
      phase: 'playability_repair',
      patched: false,
    });
  });

  it('removes Bash after the first repair-guard block', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 2,
        phase: 'targeted_repair',
      },
      }),
    });

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    const [, tools] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
  });

  it('keeps the full repair tool set available regardless of attempt count (Route A)', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 3,
        phase: 'targeted_repair',
      },
      }),
    });

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    const [, tools, , , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
    expect(options).toMatchObject({
      artifactRepairActive: true,
      artifactRepairWritePriority: true,
      artifactRepairFullRewritePriority: true,
    });
  });

  it('caps artifact repair max tokens to the full-rewrite ceiling (Route A)', async () => {
    const ctx = buildCtx({
      modelConfig: {
        provider: 'mock',
        model: 'test-model',
        apiKey: 'mock-key',
        temperature: 0,
        maxTokens: 131072,
      },
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 0,
        phase: 'playability_repair',
      },
      }),
    } as any);

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    const [, , config, , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    // Route A: repair is always write-priority, so an oversized maxTokens is capped
    // to the full-rewrite ceiling (the model may need to Write a whole HTML file).
    expect(config.maxTokens).toBe(65536);
    expect(options).toMatchObject({ artifactRepairActive: true, artifactRepairWritePriority: true });
  });

  it('keeps Read visible after soft-blocks when the target file has not been read successfully', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 1,
        phase: 'initial_repair',
        activeIssueCodes: ['coverage_without_runtime_evidence'],
      },
      }),
    });

    await inference(ctx);

    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(1);
    const [, tools, , , , options] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[0];
    const toolNames = tools.map((tool: { name: string }) => tool.name);
    expect(toolNames).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
    expect(options).toMatchObject({
      artifactRepairActive: true,
      artifactRepairWritePriority: true,
      artifactRepairFullRewritePriority: true,
    });
  });

  it('allows one network retry during artifact repair before giving up', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 2,
        phase: 'targeted_repair',
      },
      }),
    });
    ctx.runtime.modelRouter.inference = vi.fn()
      .mockRejectedValueOnce(new Error('Network request failed: socket hang up'))
      .mockResolvedValueOnce({ type: 'text', content: 'recovered', finishReason: 'stop' });
    ctx.inference = vi.fn(() => inference(ctx));

    const result = await inference(ctx);

    expect(result).toMatchObject({ type: 'text', content: 'recovered', finishReason: 'stop' });
    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(2);
    expect(ctx.inference).toHaveBeenCalledTimes(1);
    expect(ctx.inferenceRecovery._networkRetried).toBe(false);
    expect(ctx.runtime.contextHealth.networkRetryCount).toBe(0);
  });

  it('retries artifact repair write-priority timeout once with compact repair context', async () => {
    const ctx = buildCtx({
      modelConfig: {
        provider: 'mock',
        model: 'test-model',
        apiKey: 'mock-key',
        temperature: 0,
        maxTokens: 131072,
      },
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 2,
        phase: 'initial_repair',
        activeIssueCodes: ['coverage_without_runtime_evidence'],
      },
      }),
    } as any);
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: '<artifact-validation-failed>coverage_without_runtime_evidence</artifact-validation-failed>' },
      { role: 'user', content: 'fix /tmp/game.html' },
      {
        role: 'tool',
        content: [
          '<artifact-repair-file-read>',
          'window.__GAME_TEST__ = {',
          '  runSmokeTest() { mechanics.add("enemy"); }',
          '};',
          'function update() { Player.update(1, platforms); }',
          '</artifact-repair-file-read>',
        ].join('\n'),
      },
    ]);
    ctx.runtime.modelRouter.inference = vi.fn()
      .mockRejectedValueOnce(new Error('xiaomi request timeout after 180000ms'))
      .mockResolvedValueOnce({
        type: 'tool_use',
        content: '',
        toolCalls: [
          { id: 'edit-1', name: 'Edit', arguments: { file_path: '/tmp/game.html', edits: [] } },
        ],
        finishReason: 'tool_calls',
      });

    const result = await inference(ctx);

    expect(result).toMatchObject({
      type: 'tool_use',
      runtimeDiagnostics: expect.objectContaining({ artifactRepairCompactWriteRetry: true }),
    });
    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(2);
    const [, retryTools, retryConfig, retryStream, , retryOptions] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[1];
    // Route A: the repair tool set stays full (Read/Edit/Write/Append) on the retry too.
    expect(retryTools.map((tool: { name: string }) => tool.name)).toEqual(['Append', 'Bash', 'Edit', 'Read', 'Write']);
    expect(retryConfig.maxTokens).toBe(8192);
    expect(retryStream).toBeUndefined();
    expect(retryOptions).toMatchObject({
      artifactRepairActive: true,
      artifactRepairWritePriority: true,
      forceNonStreaming: true,
      requestTimeoutMs: 90000,
    });
    const [retryMessages] = vi.mocked(ctx.runtime.modelRouter.inference).mock.calls[1];
    expect(retryMessages[0].content).toContain('<artifact-repair-compact-write-retry>');
    expect(retryMessages[0].content).toContain('direct plain object literal');
    expect(retryMessages[0].content).toContain('390px mobile viewport');
    expect(retryMessages.map((message: any) => message.content).join('\n')).toContain('window.__GAME_TEST__');
    expect(ctx.inferenceRecovery._artifactRepairCompactWriteRetried).toBe(false);
  });

  it('allows a second artifact repair retry for fast TLS connection failures', async () => {
    const ctx = buildCtx({
      artifact: ArtifactState.forTest({
        repairGuard: {
        targetFile: '/tmp/game.html',
        attempts: 1,
        phase: 'initial_repair',
      },
      }),
    });
    ctx.runtime.modelRouter.inference = vi.fn()
      .mockRejectedValueOnce(new Error('Network request failed: Client network socket disconnected before secure TLS connection was established'))
      .mockRejectedValueOnce(new Error('Network request failed: Client network socket disconnected before secure TLS connection was established'))
      .mockResolvedValueOnce({ type: 'text', content: 'recovered', finishReason: 'stop' });
    ctx.inference = vi.fn(() => inference(ctx));

    const result = await inference(ctx);

    expect(result).toMatchObject({ type: 'text', content: 'recovered', finishReason: 'stop' });
    expect(ctx.runtime.modelRouter.inference).toHaveBeenCalledTimes(3);
    expect(ctx.inference).toHaveBeenCalledTimes(2);
    expect(ctx.inferenceRecovery._networkRetried).toBe(false);
    expect(ctx.runtime.contextHealth.networkRetryCount).toBe(0);
  });

  it('marks an image payload rejection as recoverable before background terminal accounting', () => {
    const ctx = buildCtx();
    const langfuse = { endGeneration: vi.fn() } as any;
    const handled = handleImagePayloadExceededError({
      ctx,
      error: Object.assign(new Error('request too large'), { status: 413, provider: 'mock', model: 'test-model' }),
      llmCallId: 'llm-image-1',
      langfuse,
    });

    expect(handled).toBe(true);
    expect(ctx.runtime.onEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error',
      data: expect.objectContaining({
        code: 'IMAGE_PAYLOAD_EXCEEDED',
        terminal: false,
      }),
    }));
  });

  it('propagates a different failure from the overflow retry without reporting ladder exhaustion', async () => {
    const ctx = buildCtx();
    const overflow = new ContextLengthExceededError(200, 100, 'mock');
    ctx.runtime.modelRouter.inference = vi.fn().mockRejectedValue(overflow);
    ctx.inference = vi.fn().mockRejectedValue(new Error('retry connection failed'));

    await expect(inference(ctx)).rejects.toThrow('retry connection failed');

    expect(ctx.inference).toHaveBeenCalledTimes(1);
    expect(ctx.inferenceRecovery.contextOverflow).toBeUndefined();
    expect(ctx.runtime.onEvent).not.toHaveBeenCalledWith(expect.objectContaining({
      type: 'context_compression_signal',
      data: expect.objectContaining({ kind: 'paused' }),
    }));
  });

  // N-FIX-FALLBACK-BANNER-TO-FIELD-ZH-LITERAL ①：链耗尽的 model_fallback 事件必须
  // 无 `to` 键、带 exhausted: true，且整个 payload JSON 不含任何 CJK 字符。
  // ModelFallbackInfo 用生产构造器 buildAiSdkAdaptiveFallbackInfo（inference() 构造
  // 主任务恢复 trace 的同一函数）搭建，事件经 inference() 的生产发射点发出。
  it('exhausted chain emits model_fallback without `to`, with `exhausted: true`, and no CJK in the payload', async () => {
    const ctx = buildCtx();
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: 'hello' },
    ]);
    const exhaustedInfo = buildAiSdkAdaptiveFallbackInfo(
      { provider: 'zhipu', model: 'glm-4.7-flash', apiKey: 'zhipu-key' } as ModelConfig,
      { provider: 'moonshot', model: 'kimi-k2.5', apiKey: 'main-key' } as ModelConfig,
      new Error('Zhipu API error: 429 rate limit exceeded'),
      'exhausted',
      new Error('Moonshot API error: 503 service unavailable'),
    );
    ctx.runtime.modelRouter.inference = vi.fn().mockRejectedValue(
      Object.assign(new Error('Moonshot API error: 503 service unavailable'), { modelFallback: exhaustedInfo }),
    );

    await expect(inference(ctx)).rejects.toThrow('Moonshot API error: 503');

    const fallbackEvents = vi.mocked(ctx.runtime.onEvent).mock.calls
      .map(([event]: [AgentEvent]) => event)
      .filter((event) => event.type === 'model_fallback');
    expect(fallbackEvents).toHaveLength(1);
    const data = fallbackEvents[fallbackEvents.length - 1].data as Record<string, unknown>;
    expect(data).not.toHaveProperty('to');
    expect(data.exhausted).toBe(true);
    expect(/[一-龥]/.test(JSON.stringify(data))).toBe(false);
  });

  // N-FIX-FALLBACK-BANNER-TO-FIELD-ZH-LITERAL ①（selected 分支）：主任务恢复"已选回主模型"
  // 的 trace payload（原 tried[1].detail 是中文串）现在整包不含 CJK。
  it('selected main-task recovery payload contains no CJK anywhere in the event JSON', async () => {
    const ctx = buildCtx();
    ctx.buildModelMessages = vi.fn().mockResolvedValue([
      { role: 'system', content: 'system' },
      { role: 'user', content: 'hello' },
    ]);
    const selectedInfo = buildAiSdkAdaptiveFallbackInfo(
      { provider: 'zhipu', model: 'glm-4.7-flash', apiKey: 'zhipu-key' } as ModelConfig,
      { provider: 'moonshot', model: 'kimi-k2.5', apiKey: 'main-key' } as ModelConfig,
      new Error('Zhipu API error: 429 rate limit exceeded'),
      'selected',
    );
    ctx.runtime.modelRouter.inference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'ok',
      finishReason: 'stop',
      actualProvider: 'moonshot',
      actualModel: 'kimi-k2.5',
      fallback: selectedInfo,
    });

    await inference(ctx);

    const fallbackEvents = vi.mocked(ctx.runtime.onEvent).mock.calls
      .map(([event]: [AgentEvent]) => event)
      .filter((event) => event.type === 'model_fallback');
    expect(fallbackEvents).toHaveLength(1);
    const data = fallbackEvents[fallbackEvents.length - 1].data as Record<string, unknown>;
    expect(data.to).toBe('moonshot/kimi-k2.5');
    expect(data.exhausted).toBeUndefined();
    expect(/[一-龥]/.test(JSON.stringify(data))).toBe(false);
  });
});
