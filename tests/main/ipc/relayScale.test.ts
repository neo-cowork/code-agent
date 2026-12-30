import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleDiscoverModels, type DiscoverModelsPayload } from '../../../src/host/ipc/provider.ipc';
import type { AppSettings, ModelProvider } from '../../../src/shared/contract';
import { getProviderRuntimeModelsWithLiveCatalog, type LiveCatalogModelSnapshot } from '../../../src/shared/liveModelCatalogMerge';
import { buildProviderInfoFromSettings, buildRuntimeModelOptions, inferModelCapabilities } from '../../../src/shared/modelRuntime';
import { relayScaleFixture } from './relayScaleFixture';

const { data, text, selectable, source, path: sourcePath } = relayScaleFixture();
const vendors = {
  glm: 'z-ai', openai: 'openai', gemini: 'google', deepseek: 'deepseek',
  moonshot: 'moonshotai', grok: 'x-ai', claude: 'anthropic',
};
const routers = ['openrouter/auto', 'openrouter/auto-code', 'openrouter/auto-beta'];
const qwenOmni = 'qwen/qwen3.8-omni-flash';
const forbidden = (id: string) => /^~?google\/(?:lyria-|gemini-nano-banana-|gemini-omni-1\.[12]-flash(?::|$))/.test(id)
  || /-image(?:[-:]|$)/.test(id);
const stripSuffix = (id: string) => id.replace(/:[^/:]+$/, '');
const vendorOf = (id: string) => id.split('/')[0].replace(/^~/, '');

function report(label: string, value: unknown) {
  console.log(`[relay-scale] ${label} ${JSON.stringify(value)}`);
}

function compare(label: string, actual: string[], expected: string[]) {
  const missing = expected.filter(id => !actual.includes(id));
  const unexpected = actual.filter(id => !expected.includes(id));
  report(label, { count: actual.length, expected: expected.length, missing, unexpected });
  expect({ label, missing, unexpected, count: actual.length }).toEqual({
    label, missing: [], unexpected: [], count: expected.length,
  });
}

function checkSurfaces(provider: ModelProvider, models: LiveCatalogModelSnapshot[], confirmed: boolean, tag: string) {
  const config = { enabled: true, apiKeyConfigured: true, model: models[0].id };
  const settings = { models: { providers: { [provider]: config } } } as unknown as AppSettings;
  const overlay = { models, confirmed };
  const expected = models.map(m => m.id);
  const info = buildProviderInfoFromSettings(provider, config);
  const rows = getProviderRuntimeModelsWithLiveCatalog(info, config, overlay);
  const settingsIds = rows.filter(m => m.enabled).map(m => m.id);
  compare(`${provider} ${tag} Settings`, settingsIds, expected);
  const options = buildRuntimeModelOptions(settings, [], { liveModelsByProvider: { [provider]: overlay } });
  const pickerIds = options.map(m => m.model);
  compare(`${provider} ${tag} picker`, pickerIds, expected);
  return { settingsIds, pickerIds };
}

describe('relay scale / ' + source, () => {
  let dir: string;
  let listing: Array<{ id: string }> = data;
  beforeEach(() => {
    listing = data;
    dir = mkdtempSync(join(tmpdir(), 'relay-scale-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: listing }));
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

  async function liveThenStale(ids: string[], request: DiscoverModelsPayload = payload) {
    listing = ids.map(id => ({ id }));
    const live = await handleDiscoverModels(request);
    expect(live.source).toBe('live');
    const file = join(dir, 'live-model-catalog.json');
    const disk = JSON.parse(readFileSync(file, 'utf8'));
    const entry = disk.entries[request.provider];
    entry.fetchedAt = 1;
    entry.models = ids.map(id => ({ id, label: id, capabilities: ['general'] }));
    writeFileSync(file, JSON.stringify(disk));
    const stale = await handleDiscoverModels({ ...request, snapshotOnly: true });
    expect(stale).toMatchObject({ source: 'cache', stale: true });
    return { live: live.models, stale: stale.models };
  }

  it.each([
    ['custom-claude', undefined],
    ['custom-relay', 'claude'],
  ] as const)('rejects foreign latest aliases from old disk entries for %s', async (provider, protocol) => {
    const expected = ['~anthropic/latest', 'bedrock/claude-latest'];
    const ids = [...expected, '~other/claude-latest'];
    const { live, stale } = await liveThenStale(ids, { ...payload, provider, protocol });
    expect(live.map(m => m.id)).toEqual(expected);
    expect(stale.map(m => m.id)).toEqual(expected);
    checkSurfaces(provider, stale, false, 'stale aliases');
    listing = [{ id: expected[0] }];
    const union = await handleDiscoverModels({ ...payload, provider, protocol, forceRefresh: true });
    expect(union.pendingRecheck).toBe(true);
    expect(union.models.map(m => m.id)).toEqual(expected);
    listing = ids.map(id => ({ id }));
    const all = await handleDiscoverModels({ ...payload, provider, protocol, includeAllModels: true });
    expect(all.models.map(m => m.id)).toEqual(ids);
    const allCached = await handleDiscoverModels({ ...payload, provider, protocol, includeAllModels: true, snapshotOnly: true });
    expect(allCached.models.map(m => m.id)).toEqual(ids);
  });

  it.each([
    ['custom-claude', undefined, '~anthropic/latest', '~other/claude-latest'],
    ['custom-relay', 'claude', '~anthropic/latest', '~other/claude-latest'],
    ['custom-glm', undefined, '~z-ai/latest', '~other/glm-latest'],
    ['custom-grok', undefined, '~x-ai/latest', '~other/grok-latest'],
    ['custom-openai', undefined, '~openai/latest', '~other/gpt-latest'],
    ['custom-gemini', undefined, '~google/latest', '~other/gemini-latest'],
    ['custom-deepseek', undefined, '~deepseek/latest', '~other/deepseek-latest'],
    ['custom-moonshot', undefined, '~moonshotai/latest', '~other/kimi-latest'],
  ] as const)('scopes saved picker aliases for %s', (provider, protocol, own, foreign) => {
    const models = { [own]: { enabled: true }, [foreign]: { enabled: true } };
    const config = { enabled: true, apiKeyConfigured: true, protocol, model: own, models };
    const settings = { models: { providers: { [provider]: config } } } as unknown as AppSettings;
    expect(buildRuntimeModelOptions(settings, []).map(option => option.model)).toEqual([own]);
  });

  it('matches output modalities and exceptions on live and expired disk reads', async () => {
    report('source', { source, path: sourcePath ?? null, models: data.length });
    expect(new Set(data.map(row => row.id)).size).toBe(490);
    const textMissingSelectable = text.filter(id => !selectable.includes(id));
    report('expected text-only', { count: text.length, notSelectable: textMissingSelectable });
    expect(text).toHaveLength(468);
    const { live, stale } = await liveThenStale(data.map(row => row.id));
    const liveIds = live.map(m => m.id);
    const staleIds = stale.map(m => m.id);
    compare('live discovery', liveIds, selectable);
    compare('stale cache', staleIds, selectable);
    const liveSurfaces = checkSurfaces('custom-neutral', live, true, 'live');
    const staleSurfaces = checkSurfaces('custom-neutral', stale, false, 'stale');
    const surfaceDiff = {
      picker: liveSurfaces.pickerIds.filter(id => !staleSurfaces.pickerIds.includes(id))
        .concat(staleSurfaces.pickerIds.filter(id => !liveSurfaces.pickerIds.includes(id))),
      settings: liveSurfaces.settingsIds.filter(id => !staleSurfaces.settingsIds.includes(id))
        .concat(staleSurfaces.settingsIds.filter(id => !liveSurfaces.settingsIds.includes(id))),
    };
    report('live vs stale difference', surfaceDiff);
    expect(surfaceDiff).toEqual({ picker: [], settings: [] });
    const blocked = data.map(row => row.id).filter(forbidden);
    const leaked = [...liveIds, ...staleIds, ...liveSurfaces.pickerIds, ...staleSurfaces.settingsIds].filter(forbidden);
    report('named non-chat IDs in input', blocked);
    report('named non-chat IDs leaked', leaked);
    expect(leaked).toEqual([]);
    const textMissing = text.filter(id => !liveIds.includes(id) || !staleIds.includes(id));
    const keep = [...routers, qwenOmni].map(id => ({ id, live: liveIds.includes(id), stale: staleIds.includes(id) }));
    report('text-only missing', textMissing);
    report('routers and Qwen Omni', keep);
    expect(textMissing).toEqual([]);
    expect(keep.every(row => row.live && row.stale)).toBe(true);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('classifies every ID identically with and without colon suffixes on live and cached reads', async () => {
    const bases = [...new Set(data.map(row => stripSuffix(row.id)))];
    const suffixes = ['', ':batch', ':free', ':tee', ':priority', ':free:region-west'];
    const variants = bases.flatMap(base => suffixes.map(suffix => base + suffix));
    for (const base of bases) {
      const capabilities = inferModelCapabilities(base);
      for (const suffix of suffixes.slice(1)) {
        expect(inferModelCapabilities(base + suffix), base + suffix).toEqual(capabilities);
      }
    }
    const { live, stale } = await liveThenStale(variants);
    for (const [label, models] of [['live', live], ['stale', stale]] as const) {
      const kept = new Set(models.map(m => m.id));
      const mismatched = bases.filter(base => new Set(suffixes.map(s => kept.has(base + s))).size !== 1);
      report(`colon-suffix ${label}`, { bases: bases.length, variants: variants.length, kept: kept.size, mismatched });
      expect(mismatched).toEqual([]);
    }
  });

  it('preserves inferred capabilities across routing tags and vendor prefixes', () => {
    for (const base of ['qwen-image', 'google/veo', 'music', qwenOmni, 'openai:gpt-4o']) {
      for (const suffix of [':priority', ':free:region-west', ':fast-lane:batch']) {
        const id = base + suffix;
        expect(inferModelCapabilities(id), id).toEqual(inferModelCapabilities(base));
      }
    }
    expect(inferModelCapabilities('vendor:qwen-image:priority')).toEqual(['imageGen']);
    expect(inferModelCapabilities('openai:gpt-4o:priority')).toContain('vision');
  });

  it('hides unqualified image IDs with and without variant tags on both surfaces', async () => {
    const hidden = [
      ...['', ':batch', ':free', ':tee', ':priority', ':priority:free'].map(suffix => 'qwen-image' + suffix),
      'vendor:qwen-image:priority', 'vendor:tts-1:priority', 'qwen3:embedding:priority',
      'vendor/model:whisper:priority', 'vendor:veo:priority', 'music:code-route',
    ];
    const chat = [
      qwenOmni, 'qwen3.8-omni-flash', 'qwen3.8-omni-flash:free', 'openai:gpt-5.5',
      'qwen3.8-omni-flash:priority', 'openai:gpt-5.5:priority', 'qwen3:8b:priority:free',
    ];
    const { live, stale } = await liveThenStale([...hidden, ...chat]);
    const surfaces = [
      ...Object.values(checkSurfaces('custom-neutral', live, true, 'qwen-image live')),
      ...Object.values(checkSurfaces('custom-neutral', stale, false, 'qwen-image stale')),
    ];
    const results = [live.map(m => m.id), stale.map(m => m.id), ...surfaces];
    report('qwen-image pair', { hidden, chat, leaked: results.flat().filter(id => hidden.includes(id)) });
    expect(results.map(ids => [...ids].sort())).toEqual(Array(6).fill([...chat].sort()));
  });

  it.each(Object.entries(vendors))('scopes %s to its own namespace and latest aliases', async (family, vendor) => {
    const expected = selectable.filter(id => vendorOf(id) === vendor);
    const aliases = (ids: string[]) => ids.filter(id => id.startsWith('~'));
    expect(aliases(expected).length).toBeGreaterThan(0);
    if (family === 'glm') expect(expected).toHaveLength(26);
    const result = await handleDiscoverModels({ ...payload, provider: 'custom-' + family });
    expect(result.source).toBe('live');
    const ids = result.models.map(m => m.id);
    const foreign = ids.filter(id => vendorOf(id) !== vendor);
    report(`${family} expected aliases`, aliases(expected));
    report(`${family} foreign IDs`, foreign);
    compare(family + ' aliases', aliases(ids), aliases(expected));
    if (family === 'glm') compare(family + ' full family', ids, expected);
    else expect(ids.filter(id => !expected.includes(id))).toEqual([]);
    expect(foreign).toEqual([]);
    checkSurfaces(`custom-${family}`, result.models, true, 'live');
  });

  it('keeps bytedance-seed outside Volcengine and Doubao relays but selectable on neutral relays', async () => {
    const seed = data.map(row => row.id).filter(id => id.startsWith('bytedance-seed/'));
    expect(seed).toHaveLength(3);
    const neutral = (await handleDiscoverModels(payload)).models.map(m => m.id);
    const byRelay: Record<string, string[]> = {};
    for (const relay of ['custom-volcengine', 'custom-doubao']) {
      byRelay[relay] = (await handleDiscoverModels({ ...payload, provider: relay })).models.map(m => m.id);
    }
    report('bytedance-seed', { seed, neutral: seed.filter(id => neutral.includes(id)), byRelay });
    expect(seed.every(id => neutral.includes(id))).toBe(true);
    expect(Object.values(byRelay).flat().filter(id => id.startsWith('bytedance-seed/'))).toEqual([]);
  });
});
