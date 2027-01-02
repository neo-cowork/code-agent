import { Readable } from 'node:stream';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { applyEffortControls } from '../../../src/host/agent/runtime/contextAssembly/effortControls';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import { PROVIDER_REGISTRY } from '../../../src/host/model/providerRegistry';
import {
  CONTEXT_WINDOWS,
  MODEL_FEATURES,
  MODEL_MAX_OUTPUT_TOKENS,
  QUICK_LANE_THINKING_OFF_MODELS,
} from '../../../src/shared/constants';
import type { ModelConfig } from '../../../src/shared/contract/model';

vi.mock('axios', () => ({ default: vi.fn() }));

const neo: ModelConfig = { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview', apiKey: 'test-key' };

async function serialize(
  config: ModelConfig,
  messages: Parameters<typeof inferenceViaAiSdk>[0] = [{ role: 'user', content: 'hello' }],
) {
  vi.mocked(axios).mockResolvedValueOnce({
    status: 200,
    headers: { 'content-type': 'application/json' },
    data: Readable.from([JSON.stringify({
      id: 'test', object: 'chat.completion', created: 1, model: config.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    })]),
  });
  await inferenceViaAiSdk(messages, [], config);
  const request = vi.mocked(axios).mock.calls.at(-1)?.[0] as unknown as { data: string };
  return JSON.parse(request.data) as Record<string, unknown>;
}

describe('Xiaomi thinking on the AI SDK wire', () => {
  it('gives explicit Off precedence over preseeded and subsequently inferred effort', async () => {
    const seeded = { ...neo, reasoningEffort: 'high', thinkingBudget: 8192 } as const;
    const off = applyEffortControls(seeded, 'high', { thinkingEnabled: false });
    expect(await serialize(off)).toMatchObject({ reasoning_effort: 'none', thinking: { type: 'disabled' } });
    expect(await serialize({ ...off, reasoningEffort: 'high' })).toMatchObject({
      reasoning_effort: 'none', thinking: { type: 'disabled' },
    });
    const high = await serialize(applyEffortControls(off, 'high', { thinkingEnabled: true }));
    expect(high.thinking).toEqual({ type: 'enabled' });
    expect(high).not.toHaveProperty('reasoning_effort');
  });

  it('distinguishes absent effort and preserves MiMo Off', async () => {
    const mimo = { ...neo, model: 'mimo-v2.6-flash' };
    for (const config of [neo, applyEffortControls(mimo, 'high', { thinkingEnabled: false })]) {
      const body = await serialize(config);
      expect(body.thinking).toEqual({ type: 'disabled' });
      expect(body).not.toHaveProperty('reasoning_effort');
    }
  });
});

describe('neohorse-1.6-flash on the AI SDK wire', () => {
  const neo16: ModelConfig = { ...neo, model: 'neohorse-1.6-flash' };

  it('is registered as a pay-per-use vision, tool and reasoning model with the probed limits', () => {
    const entry = PROVIDER_REGISTRY.xiaomi.models.find((model) => model.id === 'neohorse-1.6-flash');
    expect(entry).toMatchObject({
      name: 'NeoHorse 1.6 Flash',
      costType: 'payg',
      maxTokens: 131_072,
      supportsTool: true,
      supportsVision: true,
    });
    expect(entry?.capabilities).not.toContain('unlimited');
    expect(CONTEXT_WINDOWS['neohorse-1.6-flash']).toBe(1_048_576);
    expect(MODEL_MAX_OUTPUT_TOKENS['neohorse-1.6-flash']).toBe(131_072);
    expect(MODEL_FEATURES['neohorse-1.6-flash']).toEqual(['tool', 'vision', 'reasoning']);
    // 中继忽略单独的 thinking:disabled，挂进这张名单不起任何作用。
    expect(QUICK_LANE_THINKING_OFF_MODELS).not.toContain('neohorse-1.6-flash');
  });

  it('sends reasoning_effort none only for an explicit Off', async () => {
    const off = await serialize(applyEffortControls(neo16, 'high', { thinkingEnabled: false }));
    expect(off).toMatchObject({ reasoning_effort: 'none', thinking: { type: 'disabled' } });

    const unset = await serialize(neo16);
    expect(unset.thinking).toEqual({ type: 'disabled' });
    expect(unset).not.toHaveProperty('reasoning_effort');
  });

  it.each(['low', 'medium', 'high', 'max'] as const)(
    'never forwards the %s effort level as reasoning_effort (the relay rejects high and max)',
    async (effort) => {
      const body = await serialize(applyEffortControls(neo16, effort, { thinkingEnabled: true }));
      expect(body).not.toHaveProperty('reasoning_effort');
    },
  );

  it('drops a preset high effort on a user-added custom endpoint', async () => {
    const body = await serialize({
      ...neo16, provider: 'custom', baseUrl: 'https://relay.invalid/v1', reasoningEffort: 'high',
    });
    expect(body).not.toHaveProperty('reasoning_effort');
  });

  it('keeps two system messages and adds no think-tag guidance', async () => {
    const body = await serialize(neo16, [
      { role: 'system', content: 'root system prompt' },
      { role: 'system', content: 'surface state update' },
      { role: 'user', content: 'What does </think> mean?' },
    ]);
    const messages = body.messages as Array<{ role: string; content: unknown }>;
    expect(messages.map((message) => message.role)).toEqual(['system', 'system', 'user']);
    expect(JSON.stringify(messages)).not.toContain('closing thinking tag');
  });
});
