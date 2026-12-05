// 出云掩码回执：mask 模块能产出的每一种 kind，中英文都必须有人话标签，缺一个就红。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { secretPatternRegistry } from '../../../src/shared/security/secretPatterns';
import { zhSettingsPrivacyReceipt } from '../../../src/renderer/i18n/zhSettingsPrivacyReceipt';
import { enSettingsPrivacyReceipt } from '../../../src/renderer/i18n/enSettingsPrivacyReceipt';

function collectMaskKinds(): { all: Set<string>; scraped: string[] } {
  const source = readFileSync(resolve(__dirname, '../../../src/host/security/outboundSecretMask.ts'), 'utf8');
  const scraped = [...source.matchAll(/placeholderFor\(\{ type: '([a-z_]+)' \}/g)].map((m) => m[1].toUpperCase());
  const registry = secretPatternRegistry.filter((e) => e.confidence === 'high').map((e) => e.type.toUpperCase());
  return { all: new Set([...registry, ...scraped]), scraped };
}

describe('outboundMaskReceipt.kindLabels 覆盖 mask 模块的全部 kind', () => {
  const { all, scraped } = collectMaskKinds();
  const zhLabels: Record<string, string> = zhSettingsPrivacyReceipt.outboundMaskReceipt.kindLabels;
  const enLabels: Record<string, string> = enSettingsPrivacyReceipt.outboundMaskReceipt.kindLabels;

  it('抓取没有变瞎：私有规则至少抓到 4 种', () => {
    expect(scraped.length).toBeGreaterThanOrEqual(4);
  });

  it('每个 kind 在中英文里都有非空标签', () => {
    for (const kind of all) {
      expect(zhLabels[kind]?.trim(), `zh 缺 ${kind}`).toBeTruthy();
      expect(enLabels[kind]?.trim(), `en 缺 ${kind}`).toBeTruthy();
    }
  });

  it('中英文键集一致，兜底文案非空', () => {
    expect(Object.keys(zhLabels).sort()).toEqual(Object.keys(enLabels).sort());
    expect(zhSettingsPrivacyReceipt.outboundMaskReceipt.otherKind.trim()).toBeTruthy();
    expect(enSettingsPrivacyReceipt.outboundMaskReceipt.otherKind.trim()).toBeTruthy();
  });
});
