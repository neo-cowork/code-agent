import { describe, expect, it } from 'vitest';
import { describeBackgroundFailure, describeTaskBlockedReason } from '../../src/shared/taskReasonLanguage';
import { languages, type Language } from '../../src/renderer/i18n';
import { backgroundFailureReason } from '../../src/renderer/utils/backgroundFailureReason';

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

// 折叠行上的那句话：和面板一样，原因为空时用类别文案兜底
function rowText(raw: string, language: Language, toolName?: string): string {
  const { reason, category } = backgroundFailureReason(raw, language, languages[language], toolName);
  return reason || languages[language].taskPanel.taskBlockedReason[category];
}

// 只有模型失败和模型调用链上的限流才给「打开设置」（BackgroundFailureActions 的同一条规则）
function opensModelSettings(raw: string, toolName?: string): boolean {
  const { category, modelRateLimit } = describeBackgroundFailure(raw, 'en', toolName);
  return category === 'model' || (category === 'rate_limit' && modelRateLimit === true);
}

describe('only file tools count as a missing file', () => {
  it.each(['Text not found: "Submit"', 'Agent not found: org/team', 'Element not found: #file-input', 'Invalid DOCX: word/document.xml not found', 'Sheet "Q1" not found'])('%s is a tool error, never a file', raw => {
    const failure = describeBackgroundFailure(raw, 'zh');
    expect(failure.category).toBe('tool');
    expect(failure.resourceName).toBeUndefined();
    expect(failure.detail).toBe(raw);
    expect(rowText(raw, 'zh')).toBe(languages.zh.taskPanel.taskBlockedReason.tool);
    expect(rowText(raw, 'zh')).not.toContain('文件');
    expect(rowText(raw, 'en')).not.toContain('Could not find the file');
  });

  it.each(['Text not found: "Submit"', 'Agent not found: org/team'])('the English row for %s never mentions a file either', raw => {
    expect(rowText(raw, 'en')).not.toMatch(/\bfile\b/i);
  });

  it.each([
    ["ENOENT: no such file or directory, open '/notes/wed.md'", 'wed.md'],
    ['File not found: /notes/weekly notes/wed.md', 'wed.md'],
    ['File not found: /notes/wed notes.md', 'wed notes.md'],
    ['Read failed: File not found: /notes/weekly notes/wed notes.md. Check the path.', 'wed notes.md'],
    ['File not found: /notes/weekly.pptx. Check the path and retry.', 'weekly.pptx'],
    ['File not found: "/notes/weekly notes/wed.md"', 'wed.md'],
    ['Path not found: /notes/wed.md', 'wed.md'],
    ['Directory not found: /notes/weekly', 'weekly'],
    ['Notebook file not found: /notes/wed.ipynb', 'wed.ipynb'],
    ['Data source not found: /notes/weekly.xlsx', 'weekly.xlsx'],
  ])('%s still names %s', (raw, resourceName) => {
    expect(describeBackgroundFailure(raw, 'zh')).toEqual({ category: 'resource', resourceName, reason: '', detail: raw });
  });
});

describe('only the model call path counts as a model service error', () => {
  it.each([
    ['Share service unavailable: HTTP 503', undefined],
    ['Upload server returned HTTP 502 Bad Gateway', undefined],
    ['HTTP 503 Service Unavailable', 'WebFetch'],
  ] as const)('%s (tool %s) is the outside service failing, with retry and no model settings', (raw, toolName) => {
    const failure = describeBackgroundFailure(raw, 'zh', toolName);
    expect(failure.category).toBe('tool');
    expect(opensModelSettings(raw, toolName)).toBe(false);
    const status = /50\d/.exec(raw)?.[0] ?? '';
    for (const language of ['zh', 'en'] as const) {
      expect(rowText(raw, language, toolName)).toContain(languages[language].backgroundPanel.serviceFailed.replace('{status}', status));
      expect(rowText(raw, language, toolName)).not.toMatch(/模型|model/i);
    }
  });

  it.each(['HTTP 503 Service Unavailable', 'Model provider returned HTTP 503', 'LLM request failed: status 502', '模型服务返回 HTTP 503'])('%s stays a model service error with model settings', raw => {
    const failure = describeBackgroundFailure(raw, 'zh');
    expect(failure.category).toBe('model');
    expect(failure.serviceStatus).toBe(Number(/50\d/.exec(raw)?.[0]));
    expect(opensModelSettings(raw)).toBe(true);
    expect(rowText(raw, 'zh')).toContain(languages.zh.agentError.categories.generic.serviceTitle.replace('{status}', String(failure.serviceStatus)));
  });

  it('an AI SDK call error without a status is still the model side', () => {
    const raw = 'AI_APICallError: Service Unavailable';
    expect(describeBackgroundFailure(raw, 'zh').category).toBe('model');
    expect(opensModelSettings(raw)).toBe(true);
    expect(rowText(raw, 'zh')).toBe(languages.zh.taskPanel.taskBlockedReason.model);
  });

  it('rate limits follow the same source rule; timeouts and refused connections never claim the model', () => {
    expect(opensModelSettings('HTTP 429 Too Many Requests')).toBe(true);
    expect(opensModelSettings('Request failed with status code 429')).toBe(true);
    expect(opensModelSettings('Provider rate limit exceeded')).toBe(true);
    expect(opensModelSettings('Search API rate limit exceeded (HTTP 429)')).toBe(false);
    expect(opensModelSettings('HTTP 429 Too Many Requests', 'WebSearch')).toBe(false);
    expect(describeBackgroundFailure('Search API rate limit exceeded (HTTP 429)', 'en').category).toBe('rate_limit');
    for (const raw of ['Share service: connect ECONNREFUSED 10.0.0.2:443', 'Share service timed out after 30s']) {
      expect(describeBackgroundFailure(raw, 'en').category).toBe('network');
      expect(opensModelSettings(raw)).toBe(false);
    }
  });
});
