import { expect, it } from 'vitest';
import { zh, en } from '../../../src/renderer/i18n';

it('keeps internal format names out of Memory import copy in both languages', () => {
  function checkCopy(value: unknown, path: string): void {
    if (typeof value === 'string') {
      expect(value, path).not.toMatch(/bundle|memory export|\bv2\b|mirror/i);
    } else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        checkCopy(child, `${path}.${key}`);
      }
    }
  }

  for (const [locale, translations] of Object.entries({ zh, en })) {
    checkCopy(translations.settings.memory.import, `${locale}.settings.memory.import`);
  }
});
