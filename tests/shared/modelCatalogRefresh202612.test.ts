import { describe, expect, it } from 'vitest';
import catalog from '../../src/shared/model-catalog.json';
import {
  CONTEXT_WINDOWS,
  DEFAULT_MODELS,
  MODEL_MAX_OUTPUT_TOKENS,
  MODEL_MIGRATIONS,
  MODEL_PRICING_PER_1M,
  PROVIDER_REGISTRY,
} from '../../src/shared/constants';

describe('2026-12 model catalog refresh invariants', () => {
  it('locks providers.ts defaultModel to model-catalog.json default for every catalog provider', () => {
    for (const provider of catalog.providers) {
      const reg = PROVIDER_REGISTRY[provider.id as keyof typeof PROVIDER_REGISTRY];
      expect(reg, `PROVIDER_REGISTRY missing ${provider.id}`).toBeDefined();
      expect(reg.defaultModel, `${provider.id} defaultModel mismatch`).toBe(provider.default);
      expect(
        provider.models.some((model) => model.id === provider.default),
        `${provider.id} default "${provider.default}" must be listed in its picker models`,
      ).toBe(true);
    }
  });

  it('sets every managed provider default to the 2026-12 owner list', () => {
    const defaultsByProvider = Object.fromEntries(catalog.providers.map((p) => [p.id, p.default]));
    expect(defaultsByProvider).toMatchObject({
      openai: 'gpt-6.2-sol',
      claude: 'claude-opus-5-5',
      gemini: 'gemini-4-hydrogen',
      deepseek: 'deepseek-flash',
      zhipu: 'glm-5.4',
      qwen: 'qwen4-max',
      moonshot: 'kimi-k3.1-pro',
      minimax: 'MiniMax-M4',
      longcat: 'LongCat-2.5',
      xiaomi: 'mimo-v2.6-pro',
      volcengine: 'doubao-seed-2-1-pro-260915',
      grok: 'grok-4.7',
      openrouter: 'anthropic/claude-opus-5.5',
      perplexity: 'sonar-pro',
    });
  });

  it('ensures no DEFAULT_MODELS slot except compact points at a retired or migrated id', () => {
    const activeCatalogIds = new Set(
      catalog.providers
        .filter((p) => p.id !== 'local' && p.id !== 'custom')
        .flatMap((p) => p.models.map((m) => m.id)),
    );

    expect(DEFAULT_MODELS.compact).toBe('kimi-k2.5');
    for (const [slot, modelId] of Object.entries(DEFAULT_MODELS)) {
      if (slot === 'compact') continue;
      expect(Object.hasOwn(MODEL_MIGRATIONS, modelId), `DEFAULT_MODELS.${slot}="${modelId}" is retired`).toBe(false);
      expect(activeCatalogIds.has(modelId), `DEFAULT_MODELS.${slot}="${modelId}" missing from active catalog`).toBe(true);
    }
  });

  it('keeps catalog, MODEL_PRICING_PER_1M, and CONTEXT_WINDOWS covering the exact same ids', () => {
    const managedCatalogIds = new Set(
      catalog.providers
        .filter((p) => p.id !== 'local' && p.id !== 'custom')
        .flatMap((p) => p.models.map((m) => m.id)),
    );
    const pricingIds = new Set(Object.keys(MODEL_PRICING_PER_1M).filter((id) => id !== 'default'));
    const contextWindowIds = new Set(Object.keys(CONTEXT_WINDOWS));
    const maxOutputIds = new Set(Object.keys(MODEL_MAX_OUTPUT_TOKENS));

    // Exact 1:1 parity between CONTEXT_WINDOWS and MODEL_PRICING_PER_1M (excluding 'default')
    expect([...pricingIds].sort()).toEqual([...contextWindowIds].sort());
    expect([...maxOutputIds].sort()).toEqual([...contextWindowIds].sort());

    // Every non-local/non-custom catalog model is covered by both tables
    for (const modelId of managedCatalogIds) {
      expect(pricingIds.has(modelId), `MODEL_PRICING_PER_1M missing catalog id ${modelId}`).toBe(true);
      expect(contextWindowIds.has(modelId), `CONTEXT_WINDOWS missing catalog id ${modelId}`).toBe(true);
    }
  });

  it('corrects glm-5.3-flash window and max output to models.dev values (1M / 131072)', () => {
    expect(CONTEXT_WINDOWS['glm-5.3-flash']).toBe(1_000_000);
    expect(MODEL_MAX_OUTPUT_TOKENS['glm-5.3-flash']).toBe(131_072);
  });
});
