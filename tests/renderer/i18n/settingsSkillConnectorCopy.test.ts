import { describe, expect, it } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';

// 中文设置里的技能 / 连接器 / 授权文案不许再混进这些英文词。
// 只扫字符串值：noMatchingSkill 这类 key 是代码标识符，不是用户看到的文案。
const FORBIDDEN = /\bSkills?\b|\bConnector\b|Canonical URL|\bScope\b|(?<![\w@/-])[Ss]ervers?(?![\w-])/;

function collectForbidden(node: unknown, keyPath: string, hits: string[]): void {
  if (typeof node === 'string') {
    if (FORBIDDEN.test(node)) hits.push(`${keyPath}: ${JSON.stringify(node)}`);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) => collectForbidden(item, `${keyPath}[${index}]`, hits));
    return;
  }
  if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      collectForbidden(value, `${keyPath}.${key}`, hits);
    }
  }
}

describe('zh settings skills / mcp / plugins copy', () => {
  it('string values do not mix Skill, Connector, Canonical URL, Scope, or server into Chinese', () => {
    const hits: string[] = [];
    collectForbidden(zh.settings.skills, 'settings.skills', hits);
    collectForbidden(zh.settings.mcp, 'settings.mcp', hits);
    collectForbidden(zh.settings.plugins, 'settings.plugins', hits);
    expect(hits, hits.join('\n')).toEqual([]);
  });
});
