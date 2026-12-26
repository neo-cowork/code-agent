import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleDiscoverModels } from '../../../src/host/ipc/provider.ipc';
import type { AppSettings, ModelProvider } from '../../../src/shared/contract';
import { getProviderRuntimeModelsWithLiveCatalog, type LiveCatalogModelSnapshot } from '../../../src/shared/liveModelCatalogMerge';
import { buildProviderInfoFromSettings, buildRuntimeModelOptions } from '../../../src/shared/modelRuntime';
import { relayScaleFixture } from './relayScaleFixture';

const { data, text, selectable, source } = relayScaleFixture();
const vendors = {
  glm: 'z-ai', openai: 'openai', gemini: 'google', deepseek: 'deepseek',
  moonshot: 'moonshotai', grok: 'x-ai', claude: 'anthropic',
};

function compare(label: string, actual: string[], expected: string[]) {
  const missing = expected.filter(id => !actual.includes(id));
  const unexpected = actual.filter(id => !expected.includes(id));
  expect({ label, missing, unexpected, count: actual.length }).toEqual({
    label, missing: [], unexpected: [], count: expected.length,
  });
}

function checkSurfaces(provider: ModelProvider, models: LiveCatalogModelSnapshot[], confirmed: boolean) {
  const config = { enabled: true, apiKeyConfigured: true, model: models[0].id };
  const settings = { models: { providers: { [provider]: config } } } as unknown as AppSettings;
  const overlay = { models, confirmed };
  const expected = models.map(m => m.id);
  const info = buildProviderInfoFromSettings(provider, config);
  const rows = getProviderRuntimeModelsWithLiveCatalog(info, config, overlay);
  compare(provider + ' Settings', rows.filter(m => m.enabled).map(m => m.id), expected);
  const options = buildRuntimeModelOptions(settings, [], { liveModelsByProvider: { [provider]: overlay } });
  compare(provider + ' picker', options.map(m => m.model), expected);
}

describe('relay scale / ' + source, () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'relay-scale-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  const payload = {
    provider: 'custom-neutral', baseUrl: 'https://catalog.test/v1',
    apiKey: 'fixture', liveCatalog: true,
  };

  it('matches output modalities and exceptions on live and expired disk reads', async () => {
    expect(new Set(data.map(row => row.id)).size).toBe(490);
    expect(text).toHaveLength(468);
    const live = await handleDiscoverModels(payload);
    expect(live.source).toBe('live');
    compare('live', live.models.map(m => m.id), selectable);

    const path = join(dir, 'live-model-catalog.json');
    const disk = JSON.parse(readFileSync(path, 'utf8'));
    const entry = disk.entries[payload.provider];
    entry.fetchedAt = 1;
    entry.models = data.map(({ id }) => ({ id, label: id, capabilities: ['general'] }));
    writeFileSync(path, JSON.stringify(disk));
    const stale = await handleDiscoverModels({ ...payload, snapshotOnly: true });
    expect(stale).toMatchObject({ source: 'cache', stale: true });
    compare('stale', stale.models.map(m => m.id), selectable);
    checkSurfaces('custom-neutral', live.models, true);
    checkSurfaces('custom-neutral', stale.models, false);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it.each(Object.entries(vendors))('scopes %s to its own namespace and latest aliases', async (family, vendor) => {
    const expected = selectable.filter(id => id.split('/')[0].replace(/^~/, '') === vendor);
    const aliases = (ids: string[]) => ids.filter(id => id.startsWith('~'));
    expect(aliases(expected).length).toBeGreaterThan(0);
    if (family === 'glm') expect(expected).toHaveLength(26);
    const result = await handleDiscoverModels({ ...payload, provider: 'custom-' + family });
    expect(result.source).toBe('live');
    const ids = result.models.map(m => m.id);
    compare(family + ' aliases', aliases(ids), aliases(expected));
    if (family === 'glm') compare(family, ids, expected);
    else expect(ids.filter(id => !expected.includes(id))).toEqual([]);
    checkSurfaces(`custom-${family}`, result.models, true);
  });
});
