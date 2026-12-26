import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleDiscoverModels } from '../../../src/host/ipc/provider.ipc';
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
  });
});
