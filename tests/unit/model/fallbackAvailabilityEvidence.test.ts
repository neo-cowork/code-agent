// ============================================================================
// Hermetic regression coverage for structured availability fallback evidence:
// - src/host/agent/runtime/contextAssembly/inference.ts (resolveMainChatModelDecision)
// - src/host/model/modelDecision.ts (resolveModelDecision)
// ============================================================================

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContextAssemblyCtx } from '../../../src/host/agent/runtime/contextAssembly/shared';
import type { ModelConfig, TaskModelStrategySettings } from '../../../src/shared/contract';
import type { ModelMessage } from '../../../src/host/agent/loopTypes';
import { DEFAULT_MODELS } from '../../../src/shared/constants';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';

const { mockGetApiKey, mockGetProviderHealth, mockGetSettings } = vi.hoisted(() => ({
  mockGetApiKey: vi.fn<(provider: string) => string | null>(() => 'mock-key'),
  mockGetProviderHealth: vi.fn((_provider: string) => null),
  mockGetSettings: vi.fn(() => ({} as Record<string, unknown>)),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../../../src/host/services', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: mockGetApiKey, getSettings: mockGetSettings }),
  getAuthService: () => ({ getCurrentUser: vi.fn().mockReturnValue({ isAdmin: false }) }),
  getLangfuseService: () => ({
    startGenerationInSpan: vi.fn(),
    endGeneration: vi.fn(),
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ onSettingsUpdated: vi.fn(), getApiKey: mockGetApiKey, getSettings: mockGetSettings }),
}));

vi.mock('../../../src/host/mcp/logCollector.js', () => ({
  logCollector: {
    agent: vi.fn(),
    browser: vi.fn(),
  },
}));

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getCoreToolDefinitions: vi.fn().mockReturnValue([]),
  getLoadedDeferredToolDefinitions: vi.fn().mockReturnValue([]),
  getAllToolDefinitions: vi.fn().mockReturnValue([]),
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

vi.mock('../../../src/host/model/adapters/aiSdkAdapter', () => ({
  aiSdkSupportsProvider: vi.fn(() => true),
  inferenceViaAiSdk: vi.fn(),
}));

vi.mock('../../../src/host/model/providerHealthMonitor', () => ({
  getProviderHealthMonitor: () => ({
    getHealth: mockGetProviderHealth,
    recordSuccess: vi.fn(),
    recordFailure: vi.fn(),
  }),
}));

vi.mock('../../../src/host/prompts/builder', () => ({
  needsArtifactTaskBrief: vi.fn(() => false),
}));

import { resolveMainChatModelDecision } from '../../../src/host/agent/runtime/contextAssembly/inference';
import { resolveModelDecision } from '../../../src/host/model/modelDecision';

const SIMPLE_MESSAGES: ModelMessage[] = [{ role: 'user', content: '你好' }];

const IMAGE_MESSAGES = [{
  role: 'user' as const,
  content: [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'aGVsbG8=' } }],
}];

const AUTO_VISION_STRATEGY: TaskModelStrategySettings = {
  mode: 'auto',
  defaultProfile: 'main',
  profiles: {
    fast: { provider: 'zhipu', model: DEFAULT_MODELS.quick, reasoningEffort: 'low', maxTokens: 4096 },
    main: { provider: 'longcat', model: DEFAULT_MODELS.chat, reasoningEffort: 'medium', maxTokens: 16384 },
    deep: { provider: 'deepseek', model: DEFAULT_MODELS.reasoning, reasoningEffort: 'high', maxTokens: 32768 },
    vision: { provider: 'xiaomi', model: DEFAULT_MODELS.vision, reasoningEffort: 'medium', maxTokens: 4096 },
  },
  fallback: {
    enabled: true,
    preferSameProvider: true,
    allowCrossProvider: true,
  },
  rules: [
    { id: 'simple-chat-fast', label: '短问答', intent: 'simple_chat', enabled: true, profile: 'fast', reason: '短输入使用快速模型' },
    { id: 'vision-route', label: '视觉任务', intent: 'vision', enabled: true, profile: 'vision', reason: '图片使用视觉模型' },
  ],
};

function makeConfig(overrides: Partial<ModelConfig> = {}): ModelConfig {
  return {
    provider: 'moonshot',
    model: 'kimi-k2.5',
    apiKey: 'main-key',
    temperature: 0.7,
    maxTokens: 8192,
    ...overrides,
  } as ModelConfig;
}

function makeCtx(modelConfig: ModelConfig = makeConfig()): ContextAssemblyCtx {
  const onEvent = vi.fn();
  return {
    runtime: {
      onEvent,
      turn: TurnState.forTest({ currentTurnId: 'turn-availability-1' }),
      stats: RunStatsState.forTest(),
      sessionId: 'session-availability-1',
      modelConfig,
    },
    compressionRecovery: { _autoCompactPaused: false, _summaryFailureStreak: 0, _summaryCooldownUntil: 0 },
    inferenceRecovery: {
      _artifactNonStreamingRetried: false,
      _artifactRepairCompactWriteRetried: false,
      _networkRetried: false,
    },
  } as unknown as ContextAssemblyCtx;
}

function getDecisionEvents(ctx: ContextAssemblyCtx) {
  return (ctx.runtime.onEvent as ReturnType<typeof vi.fn>).mock.calls
    .map(([event]) => event)
    .filter((event) => event.type === 'model_decision');
}

beforeEach(() => {
  mockGetApiKey.mockReset();
  mockGetApiKey.mockReturnValue('mock-key');
  mockGetProviderHealth.mockReset();
  mockGetProviderHealth.mockReturnValue(null);
  mockGetSettings.mockReset();
  mockGetSettings.mockReturnValue({});
});

describe('src/host/agent/runtime/contextAssembly/inference.ts — resolveMainChatModelDecision availability evidence', () => {
  it('attaches fallbackKind: availability when the manual task-strategy target lacks an API key', () => {
    mockGetApiKey.mockImplementation((provider: string) => (provider === 'openai' ? null : 'main-key'));
    mockGetSettings.mockReturnValue({
      models: {
        taskStrategy: {
          mode: 'manual',
          defaultProfile: 'fast',
          profiles: {
            fast: { provider: 'openai', model: 'gpt-4o' },
            main: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
            deep: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
            vision: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
          },
          fallback: { enabled: true, preferSameProvider: true, allowCrossProvider: true },
          rules: [],
        },
      },
    });
    const currentConfig = makeConfig({ provider: 'xiaomi', model: 'mimo-v2.5-pro', adaptive: true });
    const ctx = makeCtx(currentConfig);

    const adapted = resolveMainChatModelDecision(ctx, SIMPLE_MESSAGES, currentConfig);

    expect(adapted).toBeNull();
    const events = getDecisionEvents(ctx);
    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({
      resolvedProvider: 'xiaomi',
      resolvedModel: 'mimo-v2.5-pro',
      reason: 'fallback-availability',
      fallbackKind: 'availability',
      fallbackFrom: 'openai/gpt-4o',
    });
    expect(ctx.inferenceRecovery.currentModelDecision).toMatchObject({
      reason: 'fallback-availability',
      fallbackKind: 'availability',
      fallbackFrom: 'openai/gpt-4o',
    });
  });

  it('attaches fallbackKind: availability when the simple-task free target lacks an API key', () => {
    mockGetApiKey.mockImplementation((provider: string) => (provider === 'zhipu' ? null : 'main-key'));
    const currentConfig = makeConfig({ adaptive: true });
    const ctx = makeCtx(currentConfig);

    const adapted = resolveMainChatModelDecision(ctx, SIMPLE_MESSAGES, currentConfig);

    expect(adapted).toBeNull();
    const events = getDecisionEvents(ctx);
    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({
      resolvedProvider: 'moonshot',
      resolvedModel: 'kimi-k2.5',
      reason: 'fallback-availability',
      fallbackKind: 'availability',
      fallbackFrom: `zhipu/${DEFAULT_MODELS.quick}`,
    });
  });

  it('switches to the strategy target without fallbackKind when the target API key is configured', () => {
    mockGetApiKey.mockImplementation((provider: string) => (provider === 'openai' ? 'openai-key' : 'main-key'));
    mockGetSettings.mockReturnValue({
      models: {
        taskStrategy: {
          mode: 'manual',
          defaultProfile: 'fast',
          profiles: {
            fast: { provider: 'openai', model: 'gpt-4o' },
            main: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
            deep: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
            vision: { provider: 'xiaomi', model: 'mimo-v2.5-pro' },
          },
          fallback: { enabled: true, preferSameProvider: true, allowCrossProvider: true },
          rules: [],
        },
      },
    });
    const currentConfig = makeConfig({ provider: 'xiaomi', model: 'mimo-v2.5-pro', adaptive: true });
    const ctx = makeCtx(currentConfig);

    const adapted = resolveMainChatModelDecision(ctx, SIMPLE_MESSAGES, currentConfig);

    expect(adapted).toMatchObject({ provider: 'openai', model: 'gpt-4o', apiKey: 'openai-key' });
    const events = getDecisionEvents(ctx);
    expect(events).toHaveLength(1);
    expect(events[0].data.reason).toBe('strategy-fast');
    expect(events[0].data.fallbackKind).toBeUndefined();
  });
});

describe('src/host/model/modelDecision.ts — resolveModelDecision vision route availability evidence', () => {
  it.each([
    ['provider disabled', { enabled: false, apiKeyConfigured: true }],
    ['provider key missing', { enabled: true, apiKeyConfigured: false }],
    ['vision model disabled', { enabled: true, apiKeyConfigured: true, models: { [DEFAULT_MODELS.vision]: { enabled: false } } }],
  ])('emits fallbackKind: availability when the saved vision route is unavailable (%s)', (_label, xiaomi) => {
    const requestedConfig = makeConfig({ adaptive: true });
    const result = resolveModelDecision({
      requestedConfig,
      messages: IMAGE_MESSAGES,
      context: 'main-chat',
      taskStrategy: AUTO_VISION_STRATEGY,
      providerSettings: { xiaomi },
    });

    expect(result.config).toEqual(requestedConfig);
    expect(result.decision).toMatchObject({
      resolvedProvider: requestedConfig.provider,
      resolvedModel: requestedConfig.model,
      reason: 'fallback-availability',
      fallbackKind: 'availability',
      fallbackFrom: `xiaomi/${DEFAULT_MODELS.vision}`,
    });
  });

  it('routes to the saved vision model without fallbackKind when available', () => {
    const requestedConfig = makeConfig({ adaptive: true });
    const result = resolveModelDecision({
      requestedConfig,
      messages: IMAGE_MESSAGES,
      context: 'main-chat',
      taskStrategy: AUTO_VISION_STRATEGY,
      providerSettings: { xiaomi: { enabled: true, apiKeyConfigured: true } },
    });

    expect(result.config).toMatchObject({ provider: 'xiaomi', model: DEFAULT_MODELS.vision });
    expect(result.decision.reason).toBe('strategy-vision');
    expect(result.decision.fallbackKind).toBeUndefined();
  });

  it('propagates fallbackKind: availability from resolveModelDecision through resolveMainChatModelDecision', () => {
    mockGetSettings.mockReturnValue({
      models: {
        providers: {
          xiaomi: { enabled: false, apiKeyConfigured: true },
        },
        taskStrategy: AUTO_VISION_STRATEGY,
      },
    });
    const currentConfig = makeConfig({ adaptive: true });
    const ctx = makeCtx(currentConfig);

    const adapted = resolveMainChatModelDecision(
      ctx,
      IMAGE_MESSAGES as unknown as ModelMessage[],
      currentConfig,
    );

    expect(adapted).toBeNull();
    const events = getDecisionEvents(ctx);
    expect(events).toHaveLength(1);
    expect(events[0].data).toMatchObject({
      resolvedProvider: currentConfig.provider,
      resolvedModel: currentConfig.model,
      reason: 'fallback-availability',
      fallbackKind: 'availability',
      fallbackFrom: `xiaomi/${DEFAULT_MODELS.vision}`,
    });
  });
});
