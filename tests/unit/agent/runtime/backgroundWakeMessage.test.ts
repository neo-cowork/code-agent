import { describe, expect, it } from 'vitest';
import { backgroundWakeReplyLanguageRule } from '../../../../src/host/agent/runtime/backgroundWakeMessage';

describe('backgroundWakeReplyLanguageRule', () => {
  it('pairs Chinese reporting with natural task names on the first wake', () => {
    const rule = backgroundWakeReplyLanguageRule('zh');
    expect(rule).toContain('只用中文回复一次');
    expect(rule).toContain('沿用用户自己的说法，或用回复所用语言里的常用词组');
    expect(rule).toContain('不要照搬内部短名，也不要生造简称');
    expect(rule).not.toContain('Reply only in English');
  });

  it('keeps the naming guidance in English for English wakes', () => {
    const rule = backgroundWakeReplyLanguageRule('en');
    expect(rule).toContain('Reply only in English');
    expect(rule).toContain('a familiar phrase in the reply language');
    expect(rule).toContain('Avoid invented abbreviations and internal task labels');
  });
});
