import { describe, expect, it } from 'vitest';
import '../../../src/host/prompts/promptIndex';
import '../../../src/host/prompts/communication';
import { listPrompts } from '../../../src/host/prompts/registry';
import { promptCatalogEn } from '../../../src/renderer/i18n/promptCatalog';

const registered: ReadonlyArray<{ id: string }> = listPrompts();

describe('prompt manager metadata', () => {
  it('covers the real host prompt registry', () => {
    expect(registered.length).toBeGreaterThan(0);
    expect(Object.keys(promptCatalogEn).sort()).toEqual(registered.map(({ id }) => id).sort());
  });

  it.each(registered)('has English metadata for $id', ({ id }) => {
    expect(promptCatalogEn[id]).toBeDefined();
    for (const value of Object.values(promptCatalogEn[id] ?? {})) {
      expect(value.trim()).not.toBe('');
      expect(value).not.toMatch(/\p{Script=Han}/u);
    }
  });
});
