import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { cleanToolResultDisplayText } from '../../../src/renderer/utils/toolResultDisplayText';
import {
  GLOB_EMPTY_PAGE_RESULT,
  GLOB_NO_MATCH_RESULT,
  GLOB_PAGED_RESULT,
  GREP_ARCHIVED_COMPLETE_RESULT,
  GREP_COMPLETE_RESULT,
  GREP_NO_MATCH_RESULT,
  GREP_PAGED_RESULT,
  LIST_DIRECTORY_EMPTY_RESULT,
  LIST_DIRECTORY_PAGED_RESULT,
  longReadObservation,
  PDF_SOURCE_TEXT,
  RAW_READ_RESULT,
  READ_PDF_TEXT_RESULT,
  READ_RESULT_BODY,
} from '../../fixtures/toolResultDisplayText';

const zhCopy = zh.rendererHumanPipe.toolDetails;
const enCopy = en.rendererHumanPipe.toolDetails;

describe('tool result display text', () => {
  it.each([
    ['See **/workspace/docs/summary.md and docs/notes.md** for the release.', 'See **summary.md and docs/notes.md** for the release.'],
    ['**/workspace/a.md and /workspace/b/c.md**', '**a.md and c.md**'],
    ['`/workspace/a.md` and `docs/notes.md`', '`a.md` and `docs/notes.md`'],
    ['_/workspace/docs/x.md_', '_x.md_'],
    ['**/workspace/docs/summary.md**', '**summary.md**'],
    ['*/workspace/docs/review_plan.md*', '*review_plan.md*'],
    ['https://example.test/workspace/docs/a.md', 'https://example.test/workspace/docs/a.md'],
    ['docs/workspace/docs/a.md', 'docs/workspace/docs/a.md'],
    ['"/workspace/docs/Release Plan.md"', '"Release Plan.md"'],
  ])('shortens only internal Explore path tokens in %s', (input, expected) => {
    expect(cleanToolResultDisplayText('Explore', input, enCopy)).toBe(expected);
  });

  it.each(['Calling Write({"content":"Done"})', 'Calling Write({'])('filters a wait_agent preview ending in %s...', (call) => {
    const report = 'a'.repeat(1200 - call.length - 1);
    expect(cleanToolResultDisplayText('wait_agent', `${report}\n${call}...`, enCopy)).toBe(report);
  });

  it('removes only the digest line and document-evidence tail from real-shape Read output', () => {
    expect(cleanToolResultDisplayText('Read', RAW_READ_RESULT, enCopy)).toBe(READ_RESULT_BODY);
    expect(cleanToolResultDisplayText('read_file', RAW_READ_RESULT, enCopy)).toBe(READ_RESULT_BODY);
  });

  it('hides the notes the host adds for the model, but only when they sit right before the evidence tail', () => {
    const notes = '\n\n<source-notes>\nheader\n- weekly.md:5 not done yet\n</source-notes>';
    const withNotes = RAW_READ_RESULT.replace('\n\n<document-evidence>', `${notes}\n\n<document-evidence>`);
    expect(withNotes).toContain('<source-notes>');
    expect(cleanToolResultDisplayText('Read', withNotes, enCopy)).toBe(READ_RESULT_BODY);
    // 用户自己的文件里写着同样的字，照常显示。
    const quoted = RAW_READ_RESULT.replace(READ_RESULT_BODY, `${READ_RESULT_BODY}${notes}\n    99\tlast line`);
    expect(cleanToolResultDisplayText('Read', quoted, enCopy)).toContain('<source-notes>');
  });

  it.each([
    ['1 line remains unread and was not returned.', '', 1],
    ['81 lines remain unread and were not returned.', ", encoding: 'gbk'", 81],
  ] as const)('localizes only a generated continuation footer: %s', (unread, encoding, count) => {
    const body = '    40\tRead this example: Continue with Read offset=41';
    const footer = '\n\n[Read incomplete] Showed lines 1-40 (40 lines). ' + unread +
      ` Continue with Read offset=41${encoding} and an explicit limit. Do not treat this result as the whole file.\n` +
      `... (${count} more lines)`;
    const raw = body + footer;
    expect(cleanToolResultDisplayText('Read', raw, zhCopy)).toBe(body + '\n\n仅读取了文件的一部分。');
    expect(cleanToolResultDisplayText('read_file', raw, enCopy)).toBe(body + '\n\nOnly part of the file was read.');
    expect(cleanToolResultDisplayText('ReadDocument', raw, enCopy)).toBe(raw);
    expect(cleanToolResultDisplayText('Read', raw + '\nmore text', enCopy)).toBe(raw + '\nmore text');
  });

  it('localizes real-shape Glob and ListDirectory empty results', () => {
    expect(cleanToolResultDisplayText('Glob', GLOB_NO_MATCH_RESULT, enCopy)).toBe('No matching files.');
    expect(cleanToolResultDisplayText('glob', GLOB_EMPTY_PAGE_RESULT, zhCopy)).toBe('没有匹配的文件。');
    expect(cleanToolResultDisplayText('ListDirectory', LIST_DIRECTORY_EMPTY_RESULT, enCopy))
      .toBe('This folder is empty.');
  });

  it.each([
    '(empty — this task folder has no files yet)',
    '(empty — this folder has no files yet)',
  ])('localizes ListDirectory result %s after pagination cleanup', (message) => {
    const input = `${message}\n\nnextOffset: null`;
    expect(cleanToolResultDisplayText('ListDirectory', input, zhCopy)).toBe('这个文件夹是空的。');
    expect(cleanToolResultDisplayText('ListDirectory', input, enCopy)).toBe('This folder is empty.');
  });

  it('preserves ListDirectory entries starting with an empty-looking filename', () => {
    const listing = '(empty — this folder has no files yet).txt\nnotes.md';
    expect(cleanToolResultDisplayText('ListDirectory', listing, zhCopy)).toBe(listing);
  });

  it('humanizes pagination and drops only discovery next-read hints', () => {
    expect(cleanToolResultDisplayText('Glob', GLOB_PAGED_RESULT, enCopy)).toBe(
      GLOB_PAGED_RESULT
        .replace('nextOffset: 2', 'More results are available.')
        .replace('\n[next-read] Before Edit or overwrite Write on any search result path, call Read on that exact file first.', ''),
    );
    expect(cleanToolResultDisplayText('list_directory', LIST_DIRECTORY_PAGED_RESULT, zhCopy)).toBe(
      LIST_DIRECTORY_PAGED_RESULT
        .replace('nextOffset: 2', '还有更多结果可查看。')
        .replace('\n[next-read] Before Edit or overwrite Write on any listed file path, call Read on that exact file first.', ''),
    );
    expect(cleanToolResultDisplayText('Grep', GREP_PAGED_RESULT, enCopy)).toBe(
      GREP_PAGED_RESULT
        .replace('nextOffset: 1', 'More results are available.')
        .replace('\n[next-read] Before Edit or overwrite Write on any grep result file, call Read on that exact file first.', ''),
    );
    expect(cleanToolResultDisplayText('grep', GREP_COMPLETE_RESULT, enCopy)).toBe('src/a.ts:1:alpha');
    expect(cleanToolResultDisplayText('grep', GREP_ARCHIVED_COMPLETE_RESULT, enCopy)).toBe(
      GREP_ARCHIVED_COMPLETE_RESULT
        .replace('\n\nnextOffset: null', '')
        .replace('\n[next-read] Before Edit or overwrite Write on any grep result file, call Read on that exact file first.', ''),
    );
    expect(cleanToolResultDisplayText('grep', GREP_NO_MATCH_RESULT, enCopy)).toBe(GREP_NO_MATCH_RESULT);
  });

  it('passes unrelated text through byte-for-byte and refuses an empty cleaned body', () => {
    const unrelated = 'Read version digest: not-a-hex-digest\r\nbody\r\n';
    expect(cleanToolResultDisplayText('Bash', RAW_READ_RESULT, enCopy)).toBe(RAW_READ_RESULT);
    expect(cleanToolResultDisplayText('Read', unrelated, enCopy)).toBe(unrelated);
    expect(cleanToolResultDisplayText('Read', 'Read version digest: 0123456789abcdef\n', enCopy))
      .toBe('Read version digest: 0123456789abcdef\n');
  });

  it('hides calendar write identifiers at the expanded ToolDetails render site', () => {
    const output = 'Calendar event created:\r\n- [Work] Project Review\r\n- uid: opaque-id\r\n- Start: 10:00\r\n- End: 10:30\r\n- Notes: Keep this note\r\n- uid: written by the user';
    const html = renderToStaticMarkup(
      <ToolDetails
        toolCall={{
          id: 'calendar-fixture',
          name: 'calendar_create_event',
          arguments: { title: 'Project Review' },
          result: { toolCallId: 'calendar-fixture', success: true, output },
        }}
      />,
    );

    expect(html).toContain('[Work] Project Review');
    expect(html).toContain('Start: 10:00');
    expect(html).not.toContain('opaque-id');
    expect(cleanToolResultDisplayText('calendar_create_event', output, enCopy))
      .toContain('- uid: written by the user');
    expect(cleanToolResultDisplayText('Read', output, enCopy)).toBe(output);
    expect(output).toContain('- uid: opaque-id');
  });

  it('uses the cleaner at the expanded ToolDetails render site', () => {
    const html = renderToStaticMarkup(
      <ToolDetails
        toolCall={{
          id: 'read-fixture',
          name: 'Read',
          arguments: { file_path: '/tmp/notes.txt' },
          result: { toolCallId: 'read-fixture', success: true, output: RAW_READ_RESULT },
        }}
      />,
    );

    expect(html).toContain('first line');
    expect(html).toContain('second line');
    expect(html).not.toContain('Read version digest:');
    expect(html).not.toContain('document-evidence');
  });

  describe('structured read results', () => {
    it('replaces the long-read event preview with a localized notice', () => {
      const result = longReadObservation();
      expect(result.output).toContain('<artifact-repair-file-read-preview>');
      expect(cleanToolResultDisplayText('Read', result.output!, zhCopy, result.metadata))
        .toBe('文件较长，这里不显示全文。打开文件可查看完整内容。');
      expect(cleanToolResultDisplayText('Read', result.output!, enCopy, result.metadata))
        .toBe('This file is long, so its full text is not shown here. Open the file to see all of it.');
      const repairHistory = '<artifact-repair-blocked>kept</artifact-repair-blocked>';
      expect(cleanToolResultDisplayText('Read', repairHistory, enCopy, { artifactRepairPreview: true })).toBe(repairHistory);
    });

    it('rebuilds the PDF header in the UI language and keeps the document text', () => {
      const { output, metadata } = READ_PDF_TEXT_RESULT;
      expect(cleanToolResultDisplayText('ReadDocument', output, enCopy, metadata)).toBe(
        'PDF reading result\nFile: 合同.pdf (0.07 MB)\nPages: 1\nMethod: local text extraction\nBelow is all the selectable text in the document; text inside images is not included.\n\n' + PDF_SOURCE_TEXT,
      );
      expect(cleanToolResultDisplayText('read_pdf', output, zhCopy, metadata)).toBe(
        'PDF 读取结果\n文件：合同.pdf（0.07 MB）\n页数：1\n读取方式：本地文字提取\n以下是文档中能直接选中的所有文字，图片里的文字不包括在内。\n\n' + PDF_SOURCE_TEXT,
      );
      const { pageCount: _pages, allPagesHaveText: _all, ...textOnly } = metadata;
      const vision = { ...textOnly, processingMethod: 'vision', visionModel: 'vendor/model:free' };
      expect(cleanToolResultDisplayText('ReadDocument', output, enCopy, vision).split('\n').slice(0, 4)).toEqual([
        'PDF reading result', 'File: 合同.pdf (0.07 MB)', 'Method: vision model (vendor/model:free)', '',
      ]);
      // A page without a text layer is named and the full-text line is withheld.
      const partial = { ...metadata, pageCount: 2, allPagesHaveText: false, textlessPages: [2] };
      expect(cleanToolResultDisplayText('ReadDocument', output, enCopy, partial).split('\n').slice(2, 6)).toEqual([
        'Pages: 2', 'Method: local text extraction', 'No text could be extracted from page 2; the text below leaves it out.', '',
      ]);
      expect(cleanToolResultDisplayText('ReadDocument', output, zhCopy, partial)).not.toContain(zhCopy.pdfSelectableText);
      // An offset that does not end the generated header leaves the text as the host wrote it.
      expect(cleanToolResultDisplayText('ReadDocument', output, enCopy, { ...metadata, sourceTextOffset: 5 })).toBe(output);
    });
  });
});
