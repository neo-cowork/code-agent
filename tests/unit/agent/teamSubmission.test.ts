import { afterEach, describe, expect, it, vi } from 'vitest';
import * as hostUiLocale from '../../../src/host/config/hostUiLocale';
import { hiddenRoles, publishedFindings } from '../../../src/host/agent/teamSubmission';

const hidden = ['explore', 'reviewer'];
const publish = (text: string, source = 'rules.md') => publishedFindings(text, source, hidden);

afterEach(() => vi.restoreAllMocks());

describe('published findings', () => {
  it.each([
    ['list and emphasis marks', '- **rules.md**: "Trial sites excluded." — 排除试验站点。', 'rules.md: "Trial sites excluded." — 排除试验站点。'],
    ['a whole line in bold', '**rules.md: "Trial sites excluded."**', 'rules.md: "Trial sites excluded."'],
    ['a numbered line', '1. `rules.md`："Trial sites excluded."', 'rules.md: "Trial sites excluded."'],
    ['text around the findings', '# 简报\n\nrules.md: "A."\n\n以上由父级合并。', 'rules.md: "A."'],
    ['a quotation over two lines', 'rules.md: "Trial sites\nexcluded." — 含义\n过程说明', 'rules.md: "Trial sites excluded." — 含义'],
    ['a repeated finding', 'rules.md: "A."\nrules.md: "A."', 'rules.md: "A."'],
    ['one passage inside another', 'rules.md: Sites\nrules.md: Sites excluded', 'rules.md: Sites\nrules.md: Sites excluded'],
  ])('keeps %s', (_name, sent, expected) => expect(publish(sent)).toBe(expected));

  it.each([
    ['the sentence only', 'rules.md: "A." — 排除站点。与上游 explore 一致；口径未定义。', 'rules.md: "A." — 排除站点。口径未定义。'],
    ['a quoted or formatted name', 'rules.md: "A." — 与 `explore` 和 "Explore" 的结果一致。', 'rules.md: "A."'],
    ['a note right after the passage', 'rules.md: "A."（与 explore_1 一致）', 'rules.md: "A."'],
    ['an unquoted passage', 'rules.md: Trial sites excluded. — 与 reviewer 一致', 'rules.md: Trial sites excluded.'],
    ['a line that is only about members', 'rules.md: "A."\nrules.md: 与上游 explore 一致 — 无冲突', 'rules.md: "A."\nrules.md: 无冲突'],
    ['a bare repeat', 'rules.md: "A." — 说明。\nrules.md: "A." — 与 explore 一致。', 'rules.md: "A." — 说明。'],
  ])('withholds %s', (_name, sent, expected) => expect(publish(sent)).toBe(expected));

  it('leaves text without a label or a file whole for the reviewer', () => {
    const draft = '# 标题\n\n- 第一条\n- 第二条';
    expect(publish(draft)).toBe(draft);
    expect(publish('事实与依据: 一\n补充说明', '事实与依据')).toBe('事实与依据: 一\n补充说明');
    expect(publish('- 第一条\n- 与上游 explore 一致')).toBe('- 第一条\n');
    expect(publish('与上游 explore 一致')).toBe('');
  });

  it('does not touch longer words', () => {
    const text = 'rules.md: "Unexplored sites are listed." — Explored and explorer are ordinary words.';
    expect(publish(text)).toBe(text);
  });

  it.each([
    ['zh', ['explore', 'reviewer', '竞品分析'], '核对 rules.md', ['explore', 'reviewer']],
    ['en', ['explore', 'reviewer', 'explore'], 'check rules.md', ['explore']],
    ['zh', ['explore', 'reviewer'], 'Do not explore trial sites.', ['reviewer']],
  ] as const)('hides only ids that neither the user nor the material uses: %s', (lang, roles, material, expected) => {
    vi.spyOn(hostUiLocale, 'getHostUiLocale').mockReturnValue(lang);
    expect(hiddenRoles([...roles], material)).toEqual(expected);
  });
});
