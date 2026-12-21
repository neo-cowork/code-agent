// 海报/通知照排稿不写用户没给的事实（N-FIX-POSTER-UNCONFIRMED-EVENT-RULES）。
// 常驻规则在 identity 的 <copy_format>；按设计意图注入的 designClarification 那句
// 「Tell the user which placeholders you used.」会让模型把自己补的落款、须知叫成「占位」
// 再声明可删，所以紧跟着限定占位只指视觉元素。真跑评测是 .claude/test-cases/21-unconfirmed-facts-tests.yaml。

import { describe, expect, it } from 'vitest';
import '../../../src/host/prompts/promptIndex';
import { getPromptDetail } from '../../../src/host/prompts/registry';

describe('unconfirmed facts in copy-ready previews', () => {
  it('keeps the always-on copy rule verbatim-first and venue-bound', () => {
    const prompt = getPromptDetail('identity.taskGuidelines')?.defaultText ?? '';
    const block = prompt.slice(prompt.indexOf('<copy_format>'), prompt.indexOf('</copy_format>'));
    expect(block).toContain('start with the copy: the exact title on one line');
    expect(block).toContain('each user detail verbatim per line, never extended or reworded unless asked');
    expect(block).toContain('Layouts add no other lines (headers, footers, notes, tips, blanks)');
    expect(block).toContain('Never add any part of the venue name elsewhere.');
    expect(block).toContain("omit weekdays the user didn't write");
    expect(block).toContain('even if disclosed');
  });

  it('limits design placeholders to visuals right after the placeholder sentence', () => {
    const prompt = getPromptDetail('designClarification')?.defaultText ?? '';
    expect(prompt).toContain('Tell the user which placeholders you used.\nPlaceholders are for visuals only.');
    expect(prompt).toContain('or add any part of the venue name to a title, label or signature the user did not write; leave it out and name it after the draft.');
    expect(prompt).toContain('Unless the user asks to translate or reword, the copy keeps the exact title on one line and every user phrase character for character');
    expect(prompt).toContain('Copy and layout hold only the title and the details the user gave or confirmed, one per line: no eyebrow, header, footer or signature lines, and the venue only in its location line.');
  });
});
