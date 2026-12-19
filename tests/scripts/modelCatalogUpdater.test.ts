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
      visionReleaseDates: Record<string, Record<string, string>>;
    };
    mutatedTables.visionReleaseDates = { openai: { stale: '2026-10-10' } };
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
    expect(report.staleRows).toContain('openai/stale: visionReleaseDates stale');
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

describe('vision capability', () => {
  it('selects the newest active image model even above $2, with stable ties and missing dates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'catalog-release-'));
    const configPath = join(dir, 'config.json');
    const catalogPath = join(dir, 'catalog.json');
    const tablesPath = join(dir, 'tables.json');
    const model = (release_date?: string, input = 1, status = 'active') => ({
      release_date, status, modalities: { input: ['image'] },
      limit: { context: 4096, output: 512 }, cost: { input, output: 10 },
    });
    const models = {
      missing: model(), old: model('2026-01-01'), z: model('2026-06-01'),
      newer: model('2026-06-01', 9), beta: model('2026-07-01', 1, 'beta'),
      alpha: model('2026-07-02', 1, 'alpha'), retired: model('2026-08-01', 1, 'deprecated'),
    };
    const ids = Object.keys(models);
    for (const order of [ids, [...ids].reverse(), ['missing']]) {
      await writeFile(configPath, JSON.stringify({ providers: [{
        id: 'sample', modelsDevProvider: 'sample', default: 'missing',
        models: order.map((id) => ({ id, label: id, uncertainReason: id === 'retired' ? 'history' : undefined })),
      }] }));
      const { tables } = await runCatalogUpdate({
        configPath, catalogPath, tablesPath, logger: { log: () => undefined },
        fetchImpl: async () => Response.json({ sample: { models } }),
      });
      expect(tables.visionDefaults).toEqual({ sample: order.length === 1 ? 'missing' : 'newer' });
      expect(tables.visionReleaseDates).toEqual({ sample: order.length === 1 ? { missing: '' } : {
        missing: '', old: '2026-01-01', newer: '2026-06-01', z: '2026-06-01',
      } });
    }
  });

  type Spec = { id: string; uncertainReason?: string; noVisionReason?: string; featuresOverride?: string[] };
  type Config = { providers: Array<{ id: string; modelsDevProvider: string | null; pricingModelsDevProvider?: string; models: Spec[] }> };

  async function check(mutate: (config: Config) => void, stale = false) {
    const dir = await mkdtemp(join(tmpdir(), 'code-agent-catalog-vision-'));
    const config = JSON.parse(await readFile('scripts/catalog/catalog-config.json', 'utf8')) as Config;
    mutate(config);
    const configPath = join(dir, 'catalog-config.json');
    await writeFile(configPath, JSON.stringify(config));
    const upstream: Record<string, { models: Record<string, unknown> }> = {};
    for (const provider of config.providers) {
      for (const key of [provider.modelsDevProvider, provider.pricingModelsDevProvider]) {
        if (!key) continue;
        upstream[key] = { models: Object.fromEntries(provider.models.filter((m) => m.id !== 'glm-4-flash').map((m) => [m.id, {
          id: m.id, tool_call: true, reasoning: true, temperature: true, release_date: '2026-01-01',
          ...(m.uncertainReason ? { status: 'deprecated' } : {}),
          modalities: { input: ['text', 'image'] }, limit: { context: 1_000_000, output: 131_072 }, cost: { input: 1, output: 3 },
        }])) };
      }
    }
    const tablesPath = join(dir, 'tables.json');
    const options = {
      configPath, tablesPath, catalogPath: join(dir, 'catalog.json'),
      fetchImpl: async () => Response.json(upstream),
      logger: { log: () => undefined },
    };
    const { tables } = await runCatalogUpdate(options);
    if (stale) {
      (tables.features as Record<string, string[]>)['glm-5.3-flash'] = ['tool'];
      await writeFile(tablesPath, JSON.stringify(tables));
    }
    return runCatalogCheck(options);
  }

  it('reports a model that accepts images upstream but is marked text-only without a reason', async () => {
    const flash = (config: Config) => config.providers.find((p) => p.id === 'zhipu')!.models.find((m) => m.id === 'glm-5.3-flash')!;
    const stale = await check(() => undefined, true);
    expect(stale.visionMismatches).toEqual([expect.stringContaining('zhipu/glm-5.3-flash')]);
    const silent = await check((config) => { Object.assign(flash(config), { featuresOverride: ['tool'], noVisionReason: 'known' }); });
    expect(silent.visionMismatches).toEqual([]);
    const loud = await check((config) => { Object.assign(flash(config), { featuresOverride: ['tool'] }); delete flash(config).noVisionReason; });
    const blank = await check((config) => { Object.assign(flash(config), { featuresOverride: ['tool'], noVisionReason: '  ' }); });
    expect(blank.visionMismatches).toEqual([expect.stringContaining('zhipu/glm-5.3-flash')]);
    expect(loud.ok).toBe(false);
    expect(loud.visionMismatches).toEqual([expect.stringContaining('zhipu/glm-5.3-flash')]);
  });
});
