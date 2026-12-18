import { Readable } from 'node:stream';
import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { applyEffortControls } from '../../../src/host/agent/runtime/contextAssembly/effortControls';
import { inferenceViaAiSdk } from '../../../src/host/model/adapters/aiSdkAdapter';
import type { ModelConfig } from '../../../src/shared/contract/model';

vi.mock('axios', () => ({ default: vi.fn() }));

const neo: ModelConfig = { provider: 'xiaomi', model: 'neohorse-1.5-flash-preview', apiKey: 'test-key' };

async function serialize(config: ModelConfig) {
  vi.mocked(axios).mockResolvedValueOnce({
    status: 200,
    headers: { 'content-type': 'application/json' },
    data: Readable.from([JSON.stringify({
      id: 'test', object: 'chat.completion', created: 1, model: config.model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    })]),
  });
  await inferenceViaAiSdk([{ role: 'user', content: 'hello' }], [], config);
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
