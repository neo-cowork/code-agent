import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUILTIN_SKILLS } from '../../../../src/host/services/skills/builtinSkills';
import { resolveSkillInvocationFromSkills } from '../../../../src/host/services/skills/skillInvocationResolver';
import { describe, expect, it } from 'vitest';
import { buildDelegatedTaskPrompt, delegatedPlanText } from '../../../../src/host/services/commandCenter/delegationGuidance';

describe('delegated workbook conversion', () => {
  const request = '把 sales-rr58.xlsx 做成 10 页 PPT，保存到任务文件夹，做完告诉我文件在哪。';

  it('introduces no built-in skill alias in the interpreter instructions', () => {
    const prompt = buildDelegatedTaskPrompt(request);
    const instructions = prompt.match(/For Python, run .*?takes precedence\./)?.[0];
    expect(instructions).toBeTruthy();
    expect(BUILTIN_SKILLS.filter(skill => resolveSkillInvocationFromSkills(instructions ?? '', [skill]))).toEqual([]);
  });

  it.each([
    ['delegate_task', 'Use python3 and pip install to convert sales-rr58.xlsx to PPT', undefined],
    ['host handoff', 'Use python3 and pip install to create a PPT', '把 sales-rr58.xlsx 做成 10 页 PPT'],
  ])('%s overrides a drafted system interpreter for a workbook deck', (entry, plan, original) => {
    const caller = entry === 'delegate_task'
      ? 'tools/modules/commandCenter/sessionCommandCenter.ts'
      : 'agent/runtime/foregroundDenialHandoff.ts';
    expect(readFileSync(resolve(__dirname, '../../../../src/host', caller), 'utf8'))
      .toMatch(/prompt:.*buildDelegatedTaskPrompt\(plan,/);
    const prompt = buildDelegatedTaskPrompt(plan, original);
    expect(prompt).toContain('run "$NEO_PYTHON" with openpyxl and python-pptx already included');
    expect(prompt).toContain('The command waits automatically');
    expect(prompt).toContain('Do not use system Python, run pip, search for interpreters or packages, or probe folders');
    expect(prompt).toContain('Write nothing outside the task folder, including /tmp');
    expect(prompt).toContain('overrides python3 or pip in the drafted plan');
    expect(prompt).toContain('A method specified by the user takes precedence');
    expect(prompt).toContain('use openpyxl and python-pptx in memory');
    expect(prompt).toContain('verify the requested slide count');
    expect(delegatedPlanText(prompt)).toBe(plan);
  });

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
    expect(buildDelegatedTaskPrompt(plan, original)).not.toContain('NEO_PYTHON');
    expect(buildDelegatedTaskPrompt(plan, original)).not.toContain('write only the final .pptx');
  });
});
