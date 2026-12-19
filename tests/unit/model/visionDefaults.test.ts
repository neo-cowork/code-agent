import { describe, expect, it } from 'vitest';
import { PROVIDER_REGISTRY } from '../../../src/host/model/providerRegistry';
import config from '../../../scripts/catalog/catalog-config.json';
import catalog from '../../../src/shared/model-catalog.json';
import tables from '../../../src/shared/model-catalog-tables.json';

// 已标停用、只为老会话留着的型号不管。
const keptForHistory = new Set(config.providers.flatMap((p) => p.models).filter((m) => 'uncertainReason' in m).map((m) => m.id));
const features = tables.features as Record<string, string[]>;

describe('看图能力标记', () => {
  it('每个在售型号有对应目录项，默认取日期最新且同日 ID 最小的一款', () => {
    expect(Object.keys(tables.visionDefaults).sort()).toEqual(Object.keys(tables.visionReleaseDates).sort());
    for (const [provider, releases] of Object.entries(tables.visionReleaseDates)) {
      const dates: Record<string, string> = releases;
      const ids = Object.keys(dates);
      for (const source of [catalog, config]) {
        const models = source.providers.find((p) => p.id === provider)?.models.map((m) => m.id);
        expect(models).toEqual(expect.arrayContaining(ids));
      }
      const latest = Object.values(dates).sort().at(-1);
      expect(tables.visionDefaults).toHaveProperty(provider, ids.filter((id) => dates[id] === latest).sort()[0]);
    }
  });

  it('每家的看图默认都在运行时注册表里，并且标成能看图', () => {
    for (const [provider, model] of Object.entries(tables.visionDefaults)) {
      const entry = PROVIDER_REGISTRY[provider]?.models.find((m) => m.id === model);
      expect(entry?.supportsVision, `${provider}/${model}`).toBe(true);
    }
  });

  it('目录标了能看图的型号，运行时注册表不能标成不能', () => {
    const mismatched = catalog.providers.flatMap((provider) => provider.models
      .filter((model) => features[model.id]?.includes('vision') && !keptForHistory.has(model.id))
      .filter((model) => PROVIDER_REGISTRY[provider.id]?.models.find((m) => m.id === model.id)?.supportsVision === false)
      .map((model) => `${provider.id}/${model.id}`));
    expect(mismatched).toEqual([]);
  });
});
