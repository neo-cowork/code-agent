// ============================================================================
// isDangerousCommand rm flag 变体单测（N-FIX-IS-DANGEROUS-COMMAND-RM-FLAG-VARIANTS-MISSED）
// 旧正则按固定词表 `(-r|-rf|-f)` 匹配，漏掉 -rfv / -R / --recursive / -fr / -r -f
// 这些等价写法；这里钉住 token 文法在两个分支（singleFileDelete false/true）的行为。
// ============================================================================

import { describe, expect, it } from 'vitest';
import { isDangerousCommand } from '../../../src/host/tools/toolExecutorHelpers';

const RM_FLAG_VARIANTS = [
  'rm -rfv /tmp/data',
  'rm -Rf /tmp/data',
  'rm -R /tmp/data',
  'rm --recursive /tmp/data',
  'rm -fr /tmp/data',
  'rm -r -f /tmp/data',
  'rm -rfv ~/old-drafts',
  'rm -Rf ~/old-drafts',
  'rm -R ~/old-drafts',
  'rm --recursive ~/old-drafts',
  'rm -fr ~/old-drafts',
  'rm -r -f ~/old-drafts',
];

describe('isDangerousCommand rm flag 变体', () => {
  it.each(RM_FLAG_VARIANTS)('默认档判危险: %s', (command) => {
    expect(isDangerousCommand(command)).toBe(true);
  });

  it.each(RM_FLAG_VARIANTS)('singleFileDelete 档判危险: %s', (command) => {
    expect(isDangerousCommand(command, true)).toBe(true);
  });

  it.each([
    'rm /Users/u/a.txt',
    'rm -v /Users/u/a.txt',
    'rm --verbose /Users/u/a.txt',
  ])('singleFileDelete 档下普通单文件删除仍不判危险: %s', (command) => {
    expect(isDangerousCommand(command, true)).toBe(false);
  });

  it('默认档下裸 rm 绝对路径仍判危险（N-FIX-RM-SINGLE-FILE 既有口径不回退）', () => {
    expect(isDangerousCommand('rm /Users/u/a.txt')).toBe(true);
  });

  it('相对路径 rm -rf ./build 保持今日结果：两个分支都不判危险', () => {
    expect(isDangerousCommand('rm -rf ./build')).toBe(false);
    expect(isDangerousCommand('rm -rf ./build', true)).toBe(false);
  });
});
