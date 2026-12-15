import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelConfig, ToolDefinition } from '../../../src/shared/contract';
import type { ModelMessage } from '../../../src/host/model/types';

const electronFetch = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/model/providers/providerHttp', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/model/providers/providerHttp')>();
  return { ...actual, electronFetch };
});
vi.mock('../../../src/host/model/providers/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/model/providers/shared')>();
  return { ...actual, electronFetch };
});

const aiSdkFetchMock = vi.hoisted(() => vi.fn());
vi.mock('../../../src/host/model/adapters/aiSdkFetch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/host/model/adapters/aiSdkFetch')>();
  return { ...actual, makeAiSdkFetch: () => aiSdkFetchMock };
});

import { OpenAIProvider } from '../../../src/host/model/providers/openaiProvider';
import { OpenRouterProvider } from '../../../src/host/model/providers/openrouterProvider';
import { MoonshotProvider } from '../../../src/host/model/providers/moonshotProvider';
import { LongCatProvider } from '../../../src/host/model/providers/longcatProvider';
import { ZhipuProvider } from '../../../src/host/model/providers/zhipuProvider';
import { ClaudeProvider } from '../../../src/host/model/providers/claudeProvider';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import { buildVendorCompatSettings, resolveAiSdkRequestTemperature } from '../../../src/host/model/adapters/aiSdkVendorCompat';

class InspectableOpenAIProvider extends OpenAIProvider {
  inspect(messages: ModelMessage[], tools: ToolDefinition[], config: ModelConfig): Record<string, unknown> {
    return this.buildRequestBody(messages, tools, config);
  }
}

class InspectableOpenRouterProvider extends OpenRouterProvider {
  inspect(messages: ModelMessage[], tools: ToolDefinition[], config: ModelConfig): Record<string, unknown> {
    return this.buildRequestBody(messages, tools, config);
  }
}

class InspectableMoonshotProvider extends MoonshotProvider {
  inspect(messages: ModelMessage[], tools: ToolDefinition[], config: ModelConfig): Record<string, unknown> {
    return this.buildRequestBody(messages, tools, config);
  }
}

class InspectableLongCatProvider extends LongCatProvider {
  inspect(messages: ModelMessage[], tools: ToolDefinition[], config: ModelConfig): Record<string, unknown> {
    return this.buildRequestBody(messages, tools, config);
  }
}

class InspectableZhipuProvider extends ZhipuProvider {
  inspect(messages: ModelMessage[], tools: ToolDefinition[], config: ModelConfig): Record<string, unknown> {
    return this.buildRequestBody(messages, tools, config);
  }
}

function makeAnthropicJsonResponse(model: string): Response {
  return new Response(JSON.stringify({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text: 'ok' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 5, output_tokens: 2 },
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('catalog-driven temperature omission through provider request builders', () => {
  const sampleMessages: ModelMessage[] = [{ role: 'user', content: 'hi' }];

  beforeEach(() => {
    electronFetch.mockReset();
    aiSdkFetchMock.mockReset();
  });

  it('omits temperature for gpt-6.2-sol via OpenAIProvider request builder', () => {
    const body = new InspectableOpenAIProvider().inspect(
      sampleMessages,
      [],
      { provider: 'openai', model: 'gpt-6.2-sol', apiKey: 'test-key', temperature: 0.7 } as ModelConfig,
    );
    expect(body.model).toBe('gpt-6.2-sol');
    expect(body).not.toHaveProperty('temperature');
  });

  it('omits temperature for kimi-k3.1-pro via MoonshotProvider and AI SDK vendor compat', () => {
    const body = new InspectableMoonshotProvider().inspect(
      sampleMessages,
      [],
      { provider: 'moonshot', model: 'kimi-k3.1-pro', apiKey: 'test-key', temperature: 0.8 } as ModelConfig,
    );
    expect(body.model).toBe('kimi-k3.1-pro');
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('top_p');

    const compat = buildVendorCompatSettings({ provider: 'moonshot', model: 'kimi-k3.1-pro', apiKey: 'test-key' } as ModelConfig);
    const transformed = compat.transformRequestBody!({ model: 'kimi-k3.1-pro', messages: [], temperature: 0.8 });
    expect(transformed).not.toHaveProperty('temperature');
    expect(transformed).not.toHaveProperty('top_p');
  });

  it('omits temperature for LongCat-2.5 via LongCatProvider (BaseOpenAIProvider) request builder', () => {
    const body = new InspectableLongCatProvider().inspect(
      sampleMessages,
      [],
      { provider: 'longcat', model: 'LongCat-2.5', apiKey: 'test-key', temperature: 0.7 } as ModelConfig,
    );
    expect(body.model).toBe('LongCat-2.5');
    expect(body).not.toHaveProperty('temperature');
  });

  it('omits temperature for claude-opus-5-5 via AiSdkAdapter and ClaudeProvider', async () => {
    aiSdkFetchMock.mockResolvedValue(makeAnthropicJsonResponse('claude-opus-5-5'));
    await inferenceViaAiSdk(
      sampleMessages,
      [],
      { provider: 'claude', model: 'claude-opus-5-5', apiKey: 'test-key', temperature: 0.7 } as ModelConfig,
    );
    const aiSdkSent = JSON.parse(aiSdkFetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
    expect(aiSdkSent.model).toBe('claude-opus-5-5');
    expect(aiSdkSent).not.toHaveProperty('temperature');

    electronFetch.mockResolvedValue(makeAnthropicJsonResponse('claude-opus-5-5'));
    const legacy = new ClaudeProvider();
    await legacy.inference(
      sampleMessages,
      [],
      { provider: 'claude', model: 'claude-opus-5-5', apiKey: 'test-key', temperature: 0.7 } as ModelConfig,
    );
    const legacySent = JSON.parse(electronFetch.mock.calls[0][1].body as string) as Record<string, unknown>;
    expect(legacySent.model).toBe('claude-opus-5-5');
    expect(legacySent).not.toHaveProperty('temperature');
  });

  it('still sends temperature for models that support it (gpt-5.4-mini, glm-5.4, claude-sonnet-4-6)', async () => {
    const openAiBody = new InspectableOpenAIProvider().inspect(
      sampleMessages,
      [],
      { provider: 'openai', model: 'gpt-5.4-mini', apiKey: 'test-key', temperature: 0.3 } as ModelConfig,
    );
    expect(openAiBody.temperature).toBe(0.3);

    const zhipuBody = new InspectableZhipuProvider().inspect(
      sampleMessages,
      [],
      { provider: 'zhipu', model: 'glm-5.4', apiKey: 'test-key', temperature: 0.4 } as ModelConfig,
    );
    expect(zhipuBody.temperature).toBe(0.4);

    aiSdkFetchMock.mockResolvedValue(makeAnthropicJsonResponse('claude-sonnet-4-6'));
    await inferenceViaAiSdk(
      sampleMessages,
      [],
      { provider: 'claude', model: 'claude-sonnet-4-6', apiKey: 'test-key', temperature: 0.6 } as ModelConfig,
    );
    const claudeSent = JSON.parse(aiSdkFetchMock.mock.calls[0][1].body as string) as Record<string, unknown>;
    expect(claudeSent.temperature).toBe(0.6);
  });

  it('omits temperature on OpenRouter for openai/gpt-5.4, openai/gpt-5.4-mini, openai/gpt-5.5 while preserving direct OpenAI controls', () => {
    const openRouter = new InspectableOpenRouterProvider();
    for (const model of ['openai/gpt-5.4', 'openai/gpt-5.4-mini', 'openai/gpt-5.5', 'anthropic/claude-opus-5.5']) {
      const body = openRouter.inspect(
        sampleMessages,
        [],
        { provider: 'openrouter', model, apiKey: 'test-key', temperature: 0.7 } as ModelConfig,
      );
      expect(body.model).toBe(model);
      expect(body).not.toHaveProperty('temperature');
      expect(
        resolveAiSdkRequestTemperature({ provider: 'openrouter', model, apiKey: 'test-key', temperature: 0.7 } as ModelConfig),
      ).toBeUndefined();
    }

    // Direct OpenAI controls remain intact
    const directOpenAi = new InspectableOpenAIProvider();
    expect(
      directOpenAi.inspect(
        sampleMessages,
        [],
        { provider: 'openai', model: 'gpt-5.4', apiKey: 'test-key', temperature: 0.4 } as ModelConfig,
      ).temperature,
    ).toBe(0.4);
    expect(
      directOpenAi.inspect(
        sampleMessages,
        [],
        { provider: 'openai', model: 'gpt-5.4-mini', apiKey: 'test-key', temperature: 0.3 } as ModelConfig,
      ).temperature,
    ).toBe(0.3);
    expect(
      directOpenAi.inspect(
        sampleMessages,
        [],
        { provider: 'openai', model: 'gpt-5.5', apiKey: 'test-key', temperature: 0.7 } as ModelConfig,
      ).temperature,
    ).toBe(1);
  });
});
