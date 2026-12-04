import { describe, expect, it } from 'vitest';
import leakPatterns from '../../src/shared/internalTextLeakPatterns.json';

const USER_PATH_FIXTURES = [
  '~/work/tmp/旧导出/报告.xlsx',
  '~/projects/var/tmp/x',
  '/Users/someone/var/folders/notes.txt',
  './build/tmp/out.txt',
];

const regexEntries = Object.entries(leakPatterns).flatMap(([key, value]) => {
  if (key === 'internalToolNames') return [];
  if (typeof value === 'string') return [{ key, source: value }];
  if (Array.isArray(value)) {
    return value.map((source, index) => ({ key: `${key}[${index}]`, source }));
  }
  return [];
});

describe('internalTextLeakPatterns user-path anchoring gate', () => {
  it.each(regexEntries)('$key does not match a tmp/var directory inside a user path', ({ source }) => {
    const regex = new RegExp(source, 'g');
    for (const fixture of USER_PATH_FIXTURES) {
      regex.lastIndex = 0;
      expect(regex.test(fixture), `${fixture} must not match ${source}`).toBe(false);
    }
  });
});
