import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import { toolModelCallback } from '../../../src/host/agent/runtime/toolModelCallback';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import type { Provider } from '../../../src/host/model/types';
import type { ModelConfig } from '../../../src/shared/contract';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: vi.fn().mockReturnValue('test-api-key'),
    getSettings: vi.fn().mockReturnValue({}),
  }),
}));

vi.mock('../../../src/host/model/adaptiveRouter', async (importActual) => {
  const actual = await importActual<typeof import('../../../src/host/model/adaptiveRouter')>();
  return {
    ...actual,
    getAdaptiveRouter: () => ({
      estimateComplexity: vi.fn().mockReturnValue({ level: 'moderate', score: 50, signals: [] }),
      estimateComplexityWithJev: vi.fn(async () => ({ level: 'moderate', score: 50, signals: [] })),
      selectModel: vi.fn(),
      recordOutcome: vi.fn(),
      disableFreeModel: vi.fn(),
    }),
  };
});

describe('toolModelCallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects with original 402 quota error without calling second provider even when ctx.modelConfig is adaptive', async () => {
    const router = new ModelRouter();
    const quota402 = Object.assign(
      new Error('Xiaomi API error: 402 Payment Required - insufficient balance'),
      { statusCode: 402 },
    );
    const primaryInference = vi.fn().mockRejectedValue(quota402);
    const fallbackInference = vi.fn().mockResolvedValue({
      type: 'text',
      content: 'fallback provider output',
      finishReason: 'stop',
    });

    const providers = (router as unknown as { providers: Map<string, Provider> }).providers;
    providers.set('xiaomi', { name: 'xiaomi', inference: primaryInference });
    providers.set('zhipu', { name: 'zhipu', inference: fallbackInference });

    const modelConfig: ModelConfig = {
      provider: 'xiaomi',
      model: 'mimo-v2.5-pro',
      apiKey: 'test-api-key',
      maxTokens: 1024,
      adaptive: true,
    };

    const ctx = {
      modelRouter: router,
      modelConfig,
    } as unknown as RuntimeContext;

    const callModel = toolModelCallback(ctx);

    await expect(callModel('Summarize notes.txt')).rejects.toBe(quota402);
    expect(primaryInference).toHaveBeenCalledTimes(1);
    expect(fallbackInference).toHaveBeenCalledTimes(0);
  });
});
