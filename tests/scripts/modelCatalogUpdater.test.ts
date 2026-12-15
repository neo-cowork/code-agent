import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCatalogCheck, runCatalogUpdate } from '../../scripts/catalog/update-model-catalog.mjs';

describe('model catalog updater (models.dev-first, fail-closed)', () => {
  it('keeps existing catalog and tables byte-identical on HTTP 500, network error, and malformed JSON', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'code-agent-catalog-fail-'));
    const catalogPath = join(dir, 'model-catalog.json');
    const tablesPath = join(dir, 'model-catalog-tables.json');
    const originalCatalog = Buffer.from('{"updated":"2026-10-04","providers":[{"id":"openai","default":"gpt-5.5","models":[]}]}\n');
    const originalTables = Buffer.from('{"updated":"2026-10-04","contextWindows":{"gpt-5.5":1000000}}\n');
    await writeFile(catalogPath, originalCatalog);
    await writeFile(tablesPath, originalTables);

    const failureFetchers = [
      // HTTP 500
      async () => ({ ok: false, status: 500, text: async () => 'upstream error' }),
      // Network failure
      async () => { throw new Error('ECONNRESET'); },
      // Malformed JSON
      async () => ({ ok: true, status: 200, text: async () => '{not-valid-json' }),
      // Missing required providers
      async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ openai: { models: {} } }) }),
    ];

    for (const fetchImpl of failureFetchers) {
      await expect(runCatalogUpdate({
        catalogPath,
        tablesPath,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      })).rejects.toThrow();

      expect(Buffer.compare(await readFile(catalogPath), originalCatalog)).toBe(0);
      expect(Buffer.compare(await readFile(tablesPath), originalTables)).toBe(0);
    }
  });

  it('reports stale rows and retired/mismatched defaults in --check mode without mutating files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'code-agent-catalog-check-'));
    const catalogPath = join(dir, 'model-catalog.json');
    const tablesPath = join(dir, 'model-catalog-tables.json');
    const staleCatalog = Buffer.from(JSON.stringify({
      updated: '2026-10-04',
      providers: [
        {
          id: 'moonshot',
          name: 'Kimi',
          description: 'Moonshot AI models',
          apiUrl: 'https://cn.haioi.net/v1',
          default: 'kimi-k2.5',
          models: [{ id: 'kimi-k2.5', label: 'Kimi K2.5' }],
        },
      ],
    }, null, 2));
    await writeFile(catalogPath, staleCatalog);

    // Load real catalog-config.json to synthesize minimal valid models.dev fixture for --check
    const config = JSON.parse(await readFile('scripts/catalog/catalog-config.json', 'utf8')) as {
      providers: Array<{
        id: string;
        modelsDevProvider: string | null;
        pricingModelsDevProvider?: string;
        models: Array<{ id: string; uncertainReason?: string }>;
      }>;
    };
    const mockModelsDev: Record<string, { models: Record<string, unknown> }> = {};
    for (const provider of config.providers) {
      if (!provider.modelsDevProvider) continue;
      const entries: Record<string, unknown> = {};
      for (const m of provider.models) {
        if (m.uncertainReason && m.id === 'glm-4-flash') continue;
        entries[m.id] = {
          id: m.id,
          status: m.uncertainReason ? 'deprecated' : 'active',
          temperature: true,
          reasoning: true,
          tool_call: true,
          modalities: { input: ['text'] },
          limit: { context: 1_000_000, output: 131_072 },
          cost: { input: 1, output: 3 },
        };
      }
      mockModelsDev[provider.modelsDevProvider] = { models: entries };
      if (provider.pricingModelsDevProvider) {
        mockModelsDev[provider.pricingModelsDevProvider] = { models: entries };
      }
    }

    const silentLogger = { log: () => undefined };
    const report = await runCatalogCheck({
      catalogPath,
      tablesPath,
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(mockModelsDev),
      })) as unknown as typeof fetch,
      logger: silentLogger,
    });

    expect(report.ok).toBe(false);
    expect(report.retiredDefaults.some((line) => line.includes('moonshot') && line.includes('kimi-k2.5'))).toBe(true);
    expect(report.deprecatedOrMissing.some((line) => line.includes('moonshot/kimi-k2.5'))).toBe(true);
    expect(Buffer.compare(await readFile(catalogPath), staleCatalog)).toBe(0);
  });

  it('names exact stale provider/model ids for mutated pricing and context window without touching files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'code-agent-catalog-stale-'));
    const catalogPath = join(dir, 'model-catalog.json');
    const tablesPath = join(dir, 'model-catalog-tables.json');

    const config = JSON.parse(await readFile('scripts/catalog/catalog-config.json', 'utf8')) as {
      providers: Array<{
        id: string;
        modelsDevProvider: string | null;
        pricingModelsDevProvider?: string;
        models: Array<{ id: string; uncertainReason?: string }>;
      }>;
    };
    const mockModelsDev: Record<string, { models: Record<string, unknown> }> = {};
    for (const provider of config.providers) {
      if (!provider.modelsDevProvider) continue;
      const entries: Record<string, unknown> = {};
      for (const m of provider.models) {
        if (m.uncertainReason && m.id === 'glm-4-flash') continue;
        entries[m.id] = {
          id: m.id,
          status: m.uncertainReason ? 'deprecated' : 'active',
          temperature: true,
          reasoning: true,
          tool_call: true,
          modalities: { input: ['text'] },
          limit: { context: 1_000_000, output: 131_072 },
          cost: { input: 1, output: 3 },
        };
      }
      mockModelsDev[provider.modelsDevProvider] = { models: entries };
      if (provider.pricingModelsDevProvider) {
        mockModelsDev[provider.pricingModelsDevProvider] = { models: entries };
      }
    }

    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(mockModelsDev),
    })) as unknown as typeof fetch;

    const silentLogger = { log: () => undefined };
    await runCatalogUpdate({
      catalogPath,
      tablesPath,
      updatedDate: '2026-12-15',
      fetchImpl,
      logger: silentLogger,
    });

    // Mutate one price (openai/gpt-6.2-sol) and one context window (zhipu/glm-5.3-flash)
    const mutatedTables = JSON.parse(await readFile(tablesPath, 'utf8')) as {
      pricingPer1M: Record<string, { input: number; output: number }>;
      contextWindows: Record<string, number>;
    };
    mutatedTables.pricingPer1M['gpt-6.2-sol'] = { input: 99, output: 199 };
    mutatedTables.contextWindows['glm-5.3-flash'] = 128_000;
    const mutatedBytes = Buffer.from(`${JSON.stringify(mutatedTables, null, 2)}\n`);
    await writeFile(tablesPath, mutatedBytes);

    const report = await runCatalogCheck({
      catalogPath,
      tablesPath,
      fetchImpl,
      logger: silentLogger,
    });

    expect(report.ok).toBe(false);
    expect(report.staleRows.some((line) => line.includes('openai/gpt-6.2-sol') && line.includes('pricingPer1M'))).toBe(true);
    expect(report.staleRows.some((line) => line.includes('zhipu/glm-5.3-flash') && line.includes('contextWindows'))).toBe(true);
    expect(report.deprecatedKeptDefaults.some((line) => line.includes('perplexity/sonar-pro'))).toBe(true);
    expect(Buffer.compare(await readFile(tablesPath), mutatedBytes)).toBe(0);
  });

  it('fails closed when a configured pricingModelsDevProvider is missing from models.dev', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'code-agent-catalog-pricing-prov-'));
    const catalogPath = join(dir, 'model-catalog.json');
    const tablesPath = join(dir, 'model-catalog-tables.json');
    const config = JSON.parse(await readFile('scripts/catalog/catalog-config.json', 'utf8')) as {
      providers: Array<{ id: string; modelsDevProvider: string | null }>;
    };
    const partialModelsDev: Record<string, { models: Record<string, unknown> }> = {};
    for (const provider of config.providers) {
      if (provider.modelsDevProvider) {
        partialModelsDev[provider.modelsDevProvider] = { models: {} };
      }
    }
    // Intentionally omit pricingModelsDevProvider (e.g. zhipuai)
    await expect(runCatalogUpdate({
      catalogPath,
      tablesPath,
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(partialModelsDev),
      })) as unknown as typeof fetch,
      logger: { log: () => undefined },
    })).rejects.toThrow(/\(pricing\)/);
  });
});
