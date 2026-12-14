import { describe, expect, it } from 'vitest';
import { describeBackgroundFailure, describeTaskBlockedReason } from '../../src/shared/taskReasonLanguage';

// FB-746：V8 运行时异常文案（不一定带 "TypeError:" 前缀）不许作为人话透出，
// 一律判成机器噪音（reason 清空，由 UI 用 category 文案兜底）。
describe('describeTaskBlockedReason — JS 运行时异常识别为机器噪音', () => {
  const machineSamples = [
    "TypeError: Cannot read properties of undefined (reading 'x')",
    'Cannot read properties of null (reading \'className\')',
    'Cannot read property \'map\' of undefined',
    'ValidationError is not a function',
    'renderSidebar is not defined',
    'Unexpected token < in JSON at position 0',
    'Durable Run task-abc123 has no live owner lease',
  ];

  for (const sample of machineSamples) {
    it(`清洗为空：${sample}`, () => {
      const described = describeTaskBlockedReason(sample);
      expect(described.reason).toBe('');
    });
  }

  it('owner lease 文案归到 unknown 类别，交给 i18n 类别文案兜底', () => {
    const described = describeTaskBlockedReason('Durable Run task-abc123 has no live owner lease');
    expect(described.reason).toBe('');
    expect(described.category).toBe('unknown');
  });

  it('人类写的散文不受新 pattern 误伤，保留原文', () => {
    const prose = '子任务在等上一个阶段产出数据，拿到后会自动继续。';
    expect(describeTaskBlockedReason(prose)).toEqual({ reason: prose, category: 'unknown' });
    const englishProse = 'Waiting for the build to finish before starting the next step.';
    expect(describeTaskBlockedReason(englishProse).reason).toBe(englishProse);
  });
});

describe('background failure details', () => {
  it.each(['HTTP 503', '503 Service Unavailable', 'Service Unavailable', 'overloaded', 'Bad Gateway', 'status code 502'])('classifies %s as model', raw => {
    expect(describeBackgroundFailure(raw, 'zh').category).toBe('model');
  });

  it.each(['cat: /notes/wed.md: No such file or directory', 'not found: /notes/wed.md.', "ENOENT: no such file or directory, open '/notes/wed.md'", 'File "wed.md" not found', 'not found: C:\\notes\\wed.md', 'no such file /notes/wed.md', 'Page not found: https://example.com/notes/wed.md?q=1'])('extracts only wed.md from %s', raw => {
    expect(describeBackgroundFailure(raw, 'en')).toEqual({ category: 'resource', resourceName: 'wed.md', reason: '', detail: raw });
  });

  it.each([
    ['File not found: /notes/weekly.pptx. Check the path and retry.', 'weekly.pptx'],
    ['File not found: "/notes/weekly notes/wed.md"', 'wed.md'],
    ["File not found: '/notes/Mr. Smith - Q1 (2).pptx'. Check the path and retry.", 'Mr. Smith - Q1 (2).pptx'],
    ['File not found: “/notes/Team’s notes.md”', 'Team’s notes.md'],
    ['File not found: /notes/Part #2（草稿）', 'Part #2（草稿）'],
    ['File not found: "https://example.com/files/wed.md?q=1#notes"', 'wed.md'],
  ])('extracts the standalone basename from %s', (raw, resourceName) => {
    expect(describeBackgroundFailure(raw, 'zh')).toEqual({ category: 'resource', resourceName, reason: '', detail: raw });
  });

  it.each([
    ['File not found: /notes/weekly notes/wed.md', 'wed.md'],
    ['File not found: /notes/wed notes.md', 'wed notes.md'],
    ['Read failed: File not found: /notes/weekly notes/wed notes.md. Check the path.', 'wed notes.md'],
    ['cat: /notes/weekly notes/wed.md: No such file or directory', 'wed.md'],
    ['File not found: /notes/weekly (draft)/wed.md', 'wed.md'],
    ['File not found: /notes/Team - Weekly/wed.md', 'wed.md'],
    ['File not found: /notes/wed (1).md', 'wed (1).md'],
    ['File not found: /notes/Mr. Smith, Q1/wed.md', 'wed.md'],
    ['cat: /notes/weekly (draft)/wed.md: No such file or directory', 'wed.md'],
    ['no such file /notes/Team - Weekly/wed.md (exit 1)', 'wed.md'],
    ['File not found: /uploads/wed notes.md（该文件是聊天上传的副本，已失效——请直接告诉用户：附件已失效，请重新拖入）', 'wed notes.md'],
  ])('keeps spaces in the unquoted path of %s', (raw, name) => {
    expect(describeBackgroundFailure(raw, 'en')).toEqual({ category: 'resource', resourceName: name, reason: '', detail: raw });
  });
});
