// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ToolCall } from '../../../src/shared/contract';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { summarizeTool } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/summarizers';

let language: 'zh' | 'en' = 'zh';

vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: language === 'zh' ? zh : en, language }) };
});

import { ResultSummary } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ResultSummary';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { getToolStatusLabel } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/statusLabels';

afterEach(() => {
  cleanup();
  language = 'zh';
});

function writeCall(arguments_: Record<string, unknown>): ToolCall {
  return {
    id: 'write-1',
    name: 'Write',
    arguments: { file_path: 'notes.md', ...arguments_ },
    result: { toolCallId: 'write-1', success: true, output: 'Created file: notes.md' },
  } as ToolCall;
}

function resultCall(name: string, arguments_: Record<string, unknown>, output: string): ToolCall {
  return {
    id: `${name}-1`,
    name,
    arguments: arguments_,
    result: { toolCallId: `${name}-1`, success: true, output },
  } as ToolCall;
}

describe('ResultSummary Write line counts', () => {
  it.each([
    ['content_lines', { content_lines: 42 }, '42 行', '42 lines'],
    ['content', { content: 'one\ntwo\nthree' }, '3 行', '3 lines'],
  ] as const)('renders the %s branch in zh and en', (branch, arguments_, expectedZh, expectedEn) => {
    language = 'zh';
    render(<ResultSummary toolCall={writeCall(arguments_)} />);
    const zhText = document.body.textContent ?? '';
    console.log(`[zh] ${branch} ResultSummary DOM text:`, zhText);
    expect(zhText).toBe(expectedZh);
    expect(zhText).not.toContain('lines');

    cleanup();
    language = 'en';
    render(<ResultSummary toolCall={writeCall(arguments_)} />);
    const enText = document.body.textContent ?? '';
    console.log(`[en] ${branch} ResultSummary DOM text:`, enText);
    expect(enText).toBe(expectedEn);
  });
});

describe('summarizeTool line count translations', () => {
  it.each([
    ['Edit added', resultCall('Edit', { file_path: 'notes.md', edits: [{ old_text: 'a', new_text: 'a\nb' }] }, 'Edited'), '+1 行', '+1 line'],
    ['Edit removed', resultCall('Edit', { file_path: 'notes.md', edits: [{ old_text: 'a\nb\nc', new_text: 'a' }] }, 'Edited'), '-2 行', '-2 lines'],
    ['Read', resultCall('Read', {}, 'one\ntwo'), '已读取 2 行', 'Read 2 lines'],
    ['Read with KB', resultCall('Read', {}, 'x'.repeat(10001)), '已读取 1 行（约 10KB）', 'Read 1 line (~10KB)'],
    ['Bash', resultCall('Bash', { command: 'printf output' }, 'one\ntwo'), '2 行', '2 lines'],
    ['web_fetch', resultCall('web_fetch', {}, 'one\ntwo'), '2 行', '2 lines'],
  ] as const)('keeps the English string and localizes %s', (_label, toolCall, expectedZh, expectedEn) => {
    expect(summarizeTool(toolCall, zh)).toBe(expectedZh);
    expect(summarizeTool(toolCall, en)).toBe(expectedEn);
  });
});

// ---------------------------------------------------------------------------
// N-FIX-UI-ENGLISH-JARGON-SWEEP-CHAT-MISC：Glob / Grep 文件搜索摘要
// 场景是「找本周交接笔记」：Glob 按文件名找笔记，Grep 在笔记里找待跟进事项。
// ---------------------------------------------------------------------------

/** Glob / Grep 的落库调用。旧形状的 output 有数组和 { files } 对象，契约标的是 string，按运行时形状喂。 */
function searchCall(
  name: 'Glob' | 'Grep',
  arguments_: Record<string, unknown>,
  output: unknown,
  metadata?: Record<string, unknown>,
): ToolCall {
  const id = `handoff-${name.toLowerCase()}`;
  return {
    id,
    name,
    arguments: arguments_,
    result: { toolCallId: id, success: true, output, ...(metadata ? { metadata } : {}) },
  } as ToolCall;
}

/** 生产入口 ToolCallDisplay 的折叠完成行：状态词 + 动作 + 摘要。 */
function completedRowText(toolCall: ToolCall): string {
  const { container } = render(<ToolCallDisplay toolCall={toolCall} index={0} total={1} />);
  return container.querySelector(`[data-testid="tool-call-row-${toolCall.name}"]`)?.textContent ?? '';
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

describe('Glob 文件搜索摘要', () => {
  const glob = (output: unknown, metadata?: Record<string, unknown>) =>
    searchCall('Glob', { pattern: '**/*交接*.md' }, output, metadata);
  const ONE = '交接/周一交接.md\n\nnextOffset: null';
  const THREE = ['交接/周一交接.md', '交接/周三交接.md', '交接/周五交接.md'].join('\n') + '\n\nnextOffset: null';

  it.each([
    ['一条结果', ONE, { totalMatches: 1, returned: 1, nextOffset: null }, '找到 1 个文件：交接/周一交接.md', 'Found 1 file: 交接/周一交接.md'],
    ['多条结果', THREE, { totalMatches: 3, returned: 3, nextOffset: null }, '找到 3 个文件', 'Found 3 files'],
    ['名字像空结果标记的文件', 'docs/No matches.md\n\nnextOffset: null', { totalMatches: 1 }, '找到 1 个文件：docs/No matches.md', 'Found 1 file: docs/No matches.md'],
    ['很深的路径', '工作区/项目/周报/归档/2026/第50周/周一交接.md\n\nnextOffset: null', { totalMatches: 1 }, '找到 1 个文件：.../第50周/周一交接.md', 'Found 1 file: .../第50周/周一交接.md'],
  ] as const)('%s：摘要随界面语言，保留缩短后的文件名', (_label, output, metadata, expectedZh, expectedEn) => {
    const toolCall = glob(output, metadata);
    expect(summarizeTool(toolCall, zh)).toBe(expectedZh);
    expect(summarizeTool(toolCall, en)).toBe(expectedEn);

    language = 'zh';
    const row = completedRowText(toolCall);
    expect(row).toContain(expectedZh);
    expect(row).not.toMatch(/Found \d/);
  });

  it('分页游标、落盘提示、读前提示都不算文件：计数以 totalMatches 为准', () => {
    const page = [
      '交接/周一交接.md',
      '交接/周三交接.md',
      '',
      'nextOffset: 2',
      '[Full output saved to: /data/tmp/tool-results/glob-full.md — archive=arc_1; sha256=abcdef123456; bytes=900; use Read/Grep on this file to inspect the full output.]',
      '[next-read] Before Edit or overwrite Write on any grep result file, call Read on that exact file first.',
    ].join('\n');
    const toolCall = glob(page, { totalMatches: 7, returned: 2, nextOffset: 2, truncated: true });
    expect(summarizeTool(toolCall, zh)).toBe('找到 7 个文件');
    expect(summarizeTool(toolCall, en)).toBe('Found 7 files');

    // 没有计数的旧文本结果只数结果行
    expect(summarizeTool(glob(page), zh)).toBe('找到 2 个文件');
    expect(summarizeTool(glob(page), en)).toBe('Found 2 files');
  });

  it('没有计数的旧文本结果：nextOffset 那一行不再被数成第二个文件', () => {
    expect(summarizeTool(glob(ONE), zh)).toBe('找到 1 个文件：交接/周一交接.md');
    expect(summarizeTool(glob(ONE), en)).toBe('Found 1 file: 交接/周一交接.md');
    expect(summarizeTool(glob('(empty page)\n\nnextOffset: null'), zh)).toBe('无匹配');
  });

  it.each([
    [['交接/周一交接.md'], '找到 1 个文件：交接/周一交接.md', 'Found 1 file: 交接/周一交接.md'],
    [['交接/周一交接.md', '交接/周三交接.md'], '找到 2 个文件', 'Found 2 files'],
  ] as const)('旧数组形状的结果（%j）按文件计数', (output, expectedZh, expectedEn) => {
    const toolCall = glob(output);
    expect(summarizeTool(toolCall, zh)).toBe(expectedZh);
    expect(summarizeTool(toolCall, en)).toBe(expectedEn);
  });
});

describe('Grep 内容搜索摘要', () => {
  const grep = (output: unknown, metadata?: Record<string, unknown>) =>
    searchCall('Grep', { pattern: '待跟进' }, output, metadata);
  const ONE = '交接/周一交接.md:12:待跟进：合同盖章\n\nnextOffset: null';
  const THREE = [
    '交接/周一交接.md:12:待跟进：合同盖章',
    '交接/周三交接.md:40:待跟进：发票抬头',
    '交接/周五交接.md:7:待跟进：客户回访',
  ].join('\n') + '\n\nnextOffset: null';

  it.each([
    ['一条匹配', ONE, { totalMatches: 1, shown: 1, nextOffset: null }, '找到 1 处匹配：交接/周一交接.md:12', '1 match in 交接/周一交接.md:12'],
    ['多条匹配', THREE, { totalMatches: 3, shown: 3, nextOffset: null }, '找到 3 处匹配', 'Found 3 matches'],
  ] as const)('%s：摘要随界面语言，保留路径与行号', (_label, output, metadata, expectedZh, expectedEn) => {
    const toolCall = grep(output, metadata);
    expect(summarizeTool(toolCall, zh)).toBe(expectedZh);
    expect(summarizeTool(toolCall, en)).toBe(expectedEn);

    language = 'zh';
    const row = completedRowText(toolCall);
    expect(row).toContain(expectedZh);
    expect(row).not.toMatch(/Found \d|No matches/);
  });

  it('带上下文行时位置取匹配行；没有计数时上下文行和 -- 分隔符不算匹配', () => {
    const withContext = '交接/周一交接.md-11-上午：和客户过了需求\n交接/周一交接.md:12:待跟进：合同盖章\n\nnextOffset: null';
    expect(summarizeTool(grep(withContext, { totalMatches: 1 }), zh)).toBe('找到 1 处匹配：交接/周一交接.md:12');

    const groups = [
      '交接/周一交接.md-11-上午：和客户过了需求',
      '交接/周一交接.md:12:待跟进：合同盖章',
      '--',
      '交接/周三交接.md:40:待跟进：发票抬头',
      '',
      'nextOffset: null',
    ].join('\n');
    expect(summarizeTool(grep(groups), zh)).toBe('找到 2 处匹配');
    expect(summarizeTool(grep(groups), en)).toBe('Found 2 matches');
  });

  it('分页结果：总数来自 totalMatches，完成行里同一个计数只说一次', () => {
    const page = [
      '交接/周一交接.md:12:待跟进：合同盖章',
      '交接/周三交接.md:40:待跟进：发票抬头',
      '',
      '(showing 1-2 of 5 matches)',
      'nextOffset: 2',
    ].join('\n');
    const toolCall = grep(page, { totalMatches: 5, shown: 2, offset: 0, limit: 2, nextOffset: 2, truncated: true });
    expect(summarizeTool(toolCall, zh)).toBe('找到 5 处匹配');

    language = 'zh';
    expect(occurrences(completedRowText(toolCall), '找到 5 处匹配')).toBe(1);
    cleanup();
    language = 'en';
    expect(occurrences(completedRowText(toolCall), 'Found 5 matches')).toBe(1);
  });

  it('默认截断的结果：截断提示行不算匹配，也拦不住总数', () => {
    const truncated = [
      '交接/周一交接.md:12:待跟进：合同盖章',
      '交接/周三交接.md:40:待跟进：发票抬头',
      '交接/周五交接.md:7:待跟进：客户回访',
      '',
      '... (2 more matches)',
      'nextOffset: 3',
    ].join('\n');
    const toolCall = grep(truncated, { totalMatches: 5, shown: 3, truncated: true, nextOffset: 3 });
    expect(summarizeTool(toolCall, zh)).toBe('找到 5 处匹配');
    expect(summarizeTool(toolCall, en)).toBe('Found 5 matches');
    language = 'zh';
    expect(completedRowText(toolCall)).toContain('找到 5 处匹配');

    // 没有计数的旧文本结果：两行提示都不是匹配
    expect(summarizeTool(grep(truncated), zh)).toBe('找到 3 处匹配');
  });

  it('没有计数的旧文本结果：分页游标不算匹配，位置保留路径与行号', () => {
    expect(summarizeTool(grep(ONE), zh)).toBe('找到 1 处匹配：交接/周一交接.md:12');
    expect(summarizeTool(grep(ONE), en)).toBe('1 match in 交接/周一交接.md:12');
    expect(summarizeTool(grep(THREE), zh)).toBe('找到 3 处匹配');
    expect(summarizeTool(grep(THREE), en)).toBe('Found 3 matches');
  });

  it.each([
    [[], '无匹配', 'No matches'],
    [['交接/周一交接.md'], '找到 1 个文件：交接/周一交接.md', 'Found 1 file: 交接/周一交接.md'],
    [['交接/周一交接.md', '交接/周三交接.md'], '找到 2 个文件', 'Found 2 files'],
  ] as const)('旧的文件列表形状（%j）：按文件计数，不说成匹配', (files, expectedZh, expectedEn) => {
    const toolCall = grep({ files });
    expect(summarizeTool(toolCall, zh)).toBe(expectedZh);
    expect(summarizeTool(toolCall, en)).toBe(expectedEn);
  });
});

describe('完成行里的「无匹配」只说一次，也不会丢', () => {
  it.each([
    ['Grep', 'No matches found'],
    ['Grep', 'No matches'],
    ['Glob', 'No files matched the pattern'],
  ] as const)('%s 返回 %s：状态行已经说了，摘要不再重复', (name, output) => {
    language = 'zh';
    // 带计数的现行结果，和没有计数的旧结果，都要正好一句中文
    for (const toolCall of [searchCall(name, {}, output, { totalMatches: 0 }), searchCall(name, {}, output)]) {
      const row = completedRowText(toolCall);
      expect(occurrences(row, '无匹配')).toBe(1);
      expect(row).not.toMatch(/No matches|No files matched/);
      cleanup();
    }

    language = 'en';
    expect(occurrences(completedRowText(searchCall(name, {}, output, { totalMatches: 0 })), 'No matches')).toBe(1);
  });

  // 摘要不要，看状态行实际显示什么：状态行说了「无匹配」才让位。
  it('文本结果没匹配时状态行接管，ResultSummary 自己不再渲染这一句', () => {
    language = 'zh';
    render(<ResultSummary toolCall={searchCall('Grep', {}, 'No matches found', { totalMatches: 0 })} />);
    expect(document.body.textContent).toBe('');

    cleanup();
    render(<ResultSummary toolCall={searchCall('Glob', {}, 'No files matched the pattern')} />);
    expect(document.body.textContent).toBe('');
  });

  it.each([
    ['Glob', []],
    ['Grep', { files: [] }],
  ] as const)('%s 的旧形状空结果：状态行说不出「无匹配」，摘要要留住这一句', (name, output) => {
    const toolCall = searchCall(name, {}, output);
    expect(getToolStatusLabel(toolCall, 'success', zh)).toBeNull();

    language = 'zh';
    render(<ResultSummary toolCall={toolCall} />);
    expect(document.body.textContent).toBe('无匹配');
  });
});


describe('completed search rows with count-like result data', () => {
  it.each([
    ['Grep', 'docs/handoff.md:12:Found 4 matches yesterday', '找到 1 处匹配：docs/handoff.md:12', '1 match in docs/handoff.md:12'],
    ['Glob', 'docs/4 files for handoff.md', '找到 1 个文件：docs/4 files for handoff.md', 'Found 1 file: docs/4 files for handoff.md'],
  ] as const)('%s ignores count-like content with and without metadata in both locales', (name, output, expectedZh, expectedEn) => {
    for (const locale of ['zh', 'en'] as const) {
      language = locale;
      for (const metadata of [{ totalMatches: 1 }, undefined]) {
        const row = completedRowText(searchCall(name, { pattern: '交接' }, output, metadata));
        expect(row).toContain(locale === 'zh' ? expectedZh : expectedEn);
        expect(row).not.toMatch(/找到 4 (?:处匹配|个文件)|Found 4 (?:matches|files)/);
        cleanup();
      }
    }
  });

  // 旧会话里 Glob 唯一的文件就叫「4 files」，后面跟分页游标、没有 totalMatches（返工 r2 的原样输入）。
  // 整行像计数也只有格式说了算：带宿主尾行的是结果页，Glob 从来不打计数行，Grep 的结果行都带行号。
  it.each([
    ['Glob', '4 files\n\nnextOffset: null', '找到 1 个文件：4 files', 'Found 1 file: 4 files'],
    ['Glob', '4 files', '找到 1 个文件：4 files', 'Found 1 file: 4 files'],
    ['Glob', 'No matches\n\nnextOffset: null', '找到 1 个文件：No matches', 'Found 1 file: No matches'],
    ['Grep', 'Found 3 matches', '找到 3 处匹配', 'Found 3 matches'],
  ] as const)('%s %j without metadata: one localized count on the completed row in both locales', (name, output, expectedZh, expectedEn) => {
    const toolCall = searchCall(name, { pattern: '*' }, output);
    for (const [locale, expected, countPhrase] of [
      ['zh', expectedZh, /找到 \d+ (?:个文件|处匹配)/g],
      ['en', expectedEn, /Found \d+ (?:files?|match(?:es)?)/g],
    ] as const) {
      language = locale;
      const row = completedRowText(toolCall);
      expect(row).toContain(expected);
      expect(occurrences(row, expected)).toBe(1);
      expect(row.match(countPhrase)).toEqual([expected.match(countPhrase)?.[0]]);
      if (locale === 'zh') expect(row).not.toContain('无匹配');
      cleanup();
    }
  });

  it.each([
    ['Glob', '**/交接/**', 'Find files matching **/交接/**', '查看了文件夹里的文件'],
    ['Grep', '合同盖章', 'Search for "合同盖章"', '搜索了 合同盖章'],
  ] as const)('localizes the stored %s default description in the row and enclosing group', (name, pattern, shortDescription, label) => {
    const output = name === 'Glob' ? 'docs/handoff.md' : 'docs/handoff.md:12:合同盖章';
    const { container } = render(<ToolStepGroup defaultExpanded nodes={[{
      id: 'search-node', type: 'tool_call', timestamp: 1, content: '', toolCall: {
        id: 'search-call', name, args: { pattern }, shortDescription, result: output, success: true,
        metadata: { totalMatches: 1 },
      },
    }]} />);
    const row = container.querySelector(`[data-testid="tool-call-row-${name}"]`);
    expect(row?.textContent).toContain(label);
    expect(occurrences(container.textContent ?? '', label)).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toContain(shortDescription);
  });
});
