import { describe, expect, it } from 'vitest';
import { buildDelegatedTaskPrompt, delegatedPlanText } from '../../../../src/host/services/commandCenter/delegationGuidance';

describe('delegated workbook conversion', () => {
  const request = '把 sales-rr58.xlsx 做成 10 页 PPT，保存到任务文件夹，做完告诉我文件在哪。';

  it.each([
    [request, undefined],
    ['根据数据制作十页幻灯片', request],
    ['Convert report.xls to PowerPoint', 'Use the regional totals'],
  ])('keeps intermediate scripts off disk for %s', (plan, original) => {
    const prompt = buildDelegatedTaskPrompt(plan, original);
    expect(prompt).toContain('unless the user specifies a different method or additional outputs');
    expect(prompt).toContain('write only the final .pptx');
    expect(prompt).toContain('Do not create script files');
    expect(prompt).toContain('standard input');
    expect(prompt).toContain('verify the requested slide count');
    expect(delegatedPlanText(prompt)).toBe(plan);
  });

  it.each([
    ['汇总 sales.xlsx 的数据', request],
    ['生成预算.xlsx', undefined],
    ['把 notes.docx 做成 PPT', undefined],
  ])('leaves unrelated tasks alone for %s', (plan, original) => {
    expect(buildDelegatedTaskPrompt(plan, original)).not.toContain('write only the final .pptx');
  });
});
