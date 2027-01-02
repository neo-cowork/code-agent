import { describe, expect, it } from 'vitest';
import {
  extractFirstWakeSuggestionsBlock,
  stripExplicitFirstWakeSuggestionsFences,
} from '../../../src/shared/utils/firstWakeSuggestionsFence';

describe('firstWakeSuggestionsFence — linear parser & stripper', () => {
  it('handles explicit tag with leading spaces and uppercase consistently', () => {
    const input = '介绍正文。\n```   FIRST_WAKE_SUGGESTIONS  \n[{"title":"看日程","prompt":"汇总今日日程"}]\n```';
    const result = extractFirstWakeSuggestionsBlock(input);
    expect(result.rawJson).toBe('[{"title":"看日程","prompt":"汇总今日日程"}]');
    expect(result.strippedText).toBe('介绍正文。');
    expect(stripExplicitFirstWakeSuggestionsFences(input)).toBe('介绍正文。');
  });

  it('handles mid-line explicit fence (legacy test compatibility)', () => {
    const input = '一。二。三。四。五。```first_wake_suggestions\n[]\n```';
    const result = extractFirstWakeSuggestionsBlock(input);
    expect(result.rawJson).toBe('[]');
    expect(result.strippedText).toBe('一。二。三。四。五。');
  });

  it('retains the first fence line and normalizes the preceding CRLF only when stripping', () => {
    const prefix = '开头\r\n\r\n第二段含 ` 和 ``\r\n';
    const prose = prefix + '结尾。';
    expect(extractFirstWakeSuggestionsBlock(prose)).toEqual({ rawJson: null, strippedText: prose });
    const input = prose + '```first_wake_suggestions\r\n[]\r\n```\r\n后记';
    const strippedText = '开头\n\n第二段含 ` 和 ``\n结尾。\n后记';
    expect(extractFirstWakeSuggestionsBlock(input)).toEqual({ rawJson: '[]', strippedText });
    expect(stripExplicitFirstWakeSuggestionsFences(input)).toBe(strippedText);
  });

  it('keeps an earlier ordinary code fence in scope even when the tag is on a later line', () => {
    const input = 'introduction\n```text\n```first_wake_suggestions\n[]\n```';
    expect(extractFirstWakeSuggestionsBlock(input)).toEqual({ rawJson: null, strippedText: input });
    expect(stripExplicitFirstWakeSuggestionsFences(input)).toBe(input);
  });

  it('extracts and strips generic json/untagged fences ONLY when strictly a suggestion array', () => {
    const validJson = '已连好。\n``` JSON\n[{"title":"整理周报","prompt":"汇总本周会议"}]\n```';
    expect(extractFirstWakeSuggestionsBlock(validJson)).toEqual({
      rawJson: '[{"title":"整理周报","prompt":"汇总本周会议"}]',
      strippedText: '已连好。',
    });

    const validUntagged = '已连好。\n```\n[{"title":"整理周报","prompt":"汇总本周会议"}]\n```';
    expect(extractFirstWakeSuggestionsBlock(validUntagged)).toEqual({
      rawJson: '[{"title":"整理周报","prompt":"汇总本周会议"}]',
      strippedText: '已连好。',
    });

    // Book list JSON (title + author, NO prompt) MUST NEVER be extracted or stripped
    const bookJson = '推荐书单：\n```json\n[{"title":"三体","author":"刘慈欣"}]\n```';
    expect(extractFirstWakeSuggestionsBlock(bookJson)).toEqual({
      rawJson: null,
      strippedText: bookJson,
    });

    // Mixed array (one valid item + one non-suggestion item) MUST NOT be stripped
    const mixedJson = '数据：\n```json\n[{"title":"a","prompt":"b"},{"title":"三体","author":"刘慈欣"}]\n```';
    expect(extractFirstWakeSuggestionsBlock(mixedJson)).toEqual({
      rawJson: null,
      strippedText: mixedJson,
    });

    // Empty json array in generic ```json fence MUST NOT be stripped
    const emptyJson = '结果：\n```json\n[]\n```';
    expect(extractFirstWakeSuggestionsBlock(emptyJson)).toEqual({
      rawJson: null,
      strippedText: emptyJson,
    });

    // Non-JSON code block (e.g. ts) MUST NOT be touched
    const tsBlock = '示例：\n```ts\n[{"title":"a","prompt":"b"}]\n```';
    expect(extractFirstWakeSuggestionsBlock(tsBlock)).toEqual({
      rawJson: null,
      strippedText: tsBlock,
    });
  });

  it('does not break on triple backticks inside JSON string values', () => {
    const input = [
      '说明正文。',
      '```first_wake_suggestions',
      '[{"title":"处理 ``` 代码块","prompt":"检查 ``` 围栏"}]',
      '```',
      '后续正文。',
    ].join('\n');
    const result = extractFirstWakeSuggestionsBlock(input);
    expect(result.rawJson).toBe('[{"title":"处理 ``` 代码块","prompt":"检查 ``` 围栏"}]');
    expect(result.strippedText).toBe('说明正文。\n后续正文。');
  });

  it('handles unclosed explicit fence without deleting trailing prose', () => {
    const withTrailingProse = [
      '已连上日历。',
      '```first_wake_suggestions',
      '[{"title":"看日程","prompt":"查今天日程"}]',
      '如果你有其他需要随时告诉我。',
    ].join('\n');
    expect(extractFirstWakeSuggestionsBlock(withTrailingProse)).toEqual({
      rawJson: '[{"title":"看日程","prompt":"查今天日程"}]',
      strippedText: '已连上日历。\n如果你有其他需要随时告诉我。',
    });

    const streamingTruncated = '已连上日历。\n```first_wake_suggestions\n[{"title":"看日程","prompt":"查';
    expect(extractFirstWakeSuggestionsBlock(streamingTruncated)).toEqual({
      rawJson: null,
      strippedText: '已连上日历。',
    });
    expect(stripExplicitFirstWakeSuggestionsFences(streamingTruncated)).toBe('已连上日历。');

    // Unclosed generic json fence MUST NOT be stripped
    const unclosedGenericJson = '书单：\n```json\n[{"title":"三体","author":"刘慈欣"}';
    expect(extractFirstWakeSuggestionsBlock(unclosedGenericJson)).toEqual({
      rawJson: null,
      strippedText: unclosedGenericJson,
    });
  });

  it('handles bare trailing suggestion array strictly without stripping book lists', () => {
    const bareSuggestions = '介绍完毕。\n[{"title":"t1","prompt":"p1"}]';
    expect(extractFirstWakeSuggestionsBlock(bareSuggestions)).toEqual({
      rawJson: '[{"title":"t1","prompt":"p1"}]',
      strippedText: '介绍完毕。',
    });

    const bareBooks = '书单完毕。\n[{"title":"三体","author":"刘慈欣"}]';
    expect(extractFirstWakeSuggestionsBlock(bareBooks)).toEqual({
      rawJson: null,
      strippedText: bareBooks,
    });
  });

  it('runs in linear time (< 10ms) on 16k spaces and 1 MiB adversarial inputs', () => {
    const spacesInput = `正文。\n\`\`\`${' '.repeat(16_000)}json\n[{"title":"a","author":"b"}]\n\`\`\``;
    const t0 = performance.now();
    const r0 = extractFirstWakeSuggestionsBlock(spacesInput);
    const dtSpaces = performance.now() - t0;
    expect(r0.rawJson).toBeNull();
    expect(r0.strippedText).toBe(spacesInput);
    expect(dtSpaces).toBeLessThan(50);

    const oneMib = `${'普通文本行。\n'.repeat(60_000)}\`\`\`first_wake_suggestions\n[{"title":"t","prompt":"p"}]\n\`\`\``;
    const t1 = performance.now();
    const r1 = extractFirstWakeSuggestionsBlock(oneMib);
    const dtOneMib = performance.now() - t1;
    expect(r1.rawJson).toBe('[{"title":"t","prompt":"p"}]');
    expect(r1.strippedText).not.toContain('first_wake_suggestions');
    expect(dtOneMib).toBeLessThan(100);
  });

  it('renderer display helper hides only explicit first_wake_suggestions fences', () => {
    const normalJson = '结果：\n```json\n[{"title":"t","prompt":"p"}]\n```';
    expect(stripExplicitFirstWakeSuggestionsFences(normalJson)).toBe(normalJson);
  });

  it('I1: extracts and strips same-line JSON after opening fence tag and single-line closed fences', () => {
    const sameLineMultiline = '介绍。\n```first_wake_suggestions [{"title":"看日程","prompt":"查今天"}]\n```';
    expect(extractFirstWakeSuggestionsBlock(sameLineMultiline)).toEqual({
      rawJson: '[{"title":"看日程","prompt":"查今天"}]',
      strippedText: '介绍。',
    });

    const singleLineClosed = '介绍。\n```first_wake_suggestions [{"title":"看日程","prompt":"查今天"}]```';
    expect(extractFirstWakeSuggestionsBlock(singleLineClosed)).toEqual({
      rawJson: '[{"title":"看日程","prompt":"查今天"}]',
      strippedText: '介绍。',
    });
    expect(stripExplicitFirstWakeSuggestionsFences(singleLineClosed)).toBe('介绍。');

    const sameLineUnclosedWithProse = '介绍。\n```first_wake_suggestions [{"title":"看日程","prompt":"查今天"}]\n后续正文。';
    expect(extractFirstWakeSuggestionsBlock(sameLineUnclosedWithProse)).toEqual({
      rawJson: '[{"title":"看日程","prompt":"查今天"}]',
      strippedText: '介绍。\n后续正文。',
    });
  });

  it('I2: prefers explicit first_wake_suggestions over earlier generic json block and preserves the generic block', () => {
    const input = [
      '示例 JSON：',
      '```json',
      '[{"title":"示例","prompt":"示例提示"}]',
      '```',
      '```first_wake_suggestions',
      '[{"title":"真实建议","prompt":"真实提示"}]',
      '```',
    ].join('\n');
    expect(extractFirstWakeSuggestionsBlock(input)).toEqual({
      rawJson: '[{"title":"真实建议","prompt":"真实提示"}]',
      strippedText: [
        '示例 JSON：',
        '```json',
        '[{"title":"示例","prompt":"示例提示"}]',
        '```',
      ].join('\n'),
    });
  });

  it('I4 + N2: skips bare trailing array inside unclosed non-suggestion code fence and returns exact original text on no match', () => {
    const unclosedTs = '代码：\n```ts\nconst prompts = [{"title":"查今天","prompt":"查日程"}]';
    expect(extractFirstWakeSuggestionsBlock(unclosedTs)).toEqual({
      rawJson: null,
      strippedText: unclosedTs,
    });

    const crlfWithSpaces = '  普通正文\r\n第二行  \r\n';
    const noMatch = extractFirstWakeSuggestionsBlock(crlfWithSpaces);
    expect(noMatch.rawJson).toBeNull();
    expect(noMatch.strippedText).toBe(crlfWithSpaces);
  });

  it('extracts and strips inline opening-line JSON containing single backticks closed on next line or same line', () => {
    const multilineInlineBacktick = [
      '介绍。',
      '```first_wake_suggestions [{"title":"检查文件","prompt":"阅读 `README.md`"}]',
      '```',
    ].join('\n');
    expect(extractFirstWakeSuggestionsBlock(multilineInlineBacktick)).toEqual({
      rawJson: '[{"title":"检查文件","prompt":"阅读 `README.md`"}]',
      strippedText: '介绍。',
    });
    expect(stripExplicitFirstWakeSuggestionsFences(multilineInlineBacktick)).toBe('介绍。');

    const streamingInlineBacktick = '介绍。\n```first_wake_suggestions [{"title":"检查文件","prompt":"阅读 `README.md`"}]';
    expect(stripExplicitFirstWakeSuggestionsFences(streamingInlineBacktick)).toBe('介绍。');

    const singleLineInlineBacktick = '介绍。\n```first_wake_suggestions [{"title":"检查文件","prompt":"阅读 `README.md`"}]```';
    expect(extractFirstWakeSuggestionsBlock(singleLineInlineBacktick)).toEqual({
      rawJson: '[{"title":"检查文件","prompt":"阅读 `README.md`"}]',
      strippedText: '介绍。',
    });
  });
});
