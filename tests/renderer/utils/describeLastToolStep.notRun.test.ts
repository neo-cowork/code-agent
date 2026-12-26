import { describe, expect, it } from 'vitest';
import type { LastToolStep } from '../../../src/shared/contract/backgroundTask';
import { describeLastToolStep, resolveAgentActivityStepStatus } from '../../../src/renderer/utils/agentActivity';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

describe('describeLastToolStep: notRun is read from the step, same wording as the foreground', () => {
  const denied = { tool: 'Bash', target: 'ls ~/Downloads', description: '看看下载文件夹里有什么', callId: 'c1', notRun: true, at: 1 };
  it('skipped Bash activity uses the neutral sentence in both languages, without a raw command', () => {
    expect(describeLastToolStep(denied, zh)).toBe('有一条命令没有执行');
    const enText = describeLastToolStep({ ...denied, description: 'List what is in Downloads' }, en);
    expect(enText).toBe('A command did not run');
    expect(describeLastToolStep(denied, zh)).not.toContain('~/Downloads');
  });
  it('same step without notRun is unchanged (plain description)', () => {
    const { notRun: _omit, ...ran } = denied;
    expect(describeLastToolStep(ran, zh)).toBe('看看下载文件夹里有什么');
  });
  it('notRun with an unusable description falls back to the generic not-run sentence', () => {
    expect(describeLastToolStep({ ...denied, description: undefined }, zh)).toBe(zh.toolStepHumanize.skippedCommands.one);
  });
});

// 描述里带命令首词（python3）会被过滤，退回通用文案：真跑里谎称「运行了一条命令」的就是这种步骤。
// 描述可用时（发票那两行）：描述本身不带时态，结果没到必须带「正在运行命令」，不能只剩一句描述。
describe.each([
  { lang: 'zh', t: zh, description: '运行用户指定的 python3 计算命令', noResult: '正在运行命令', declined: '有一条命令没有执行', succeeded: '运行了一条命令', failed: '运行命令未成功' },
  { lang: 'en', t: en, description: 'Run the python3 calculation once', noResult: 'Running a command', declined: 'A command did not run', succeeded: 'Ran a command', failed: 'Could not run a command' },
  { lang: 'zh, usable description', t: zh, description: '计算三张发票金额合计', noResult: '正在运行命令 · 计算三张发票金额合计', declined: '有一条命令没有执行', succeeded: '计算三张发票金额合计', failed: '运行命令未成功 · 计算三张发票金额合计' },
  { lang: 'en, usable description', t: en, description: 'Add up the three invoice amounts', noResult: 'Running a command · Add up the three invoice amounts', declined: 'A command did not run', succeeded: 'Add up the three invoice amounts', failed: 'Could not run a command · Add up the three invoice amounts' },
])('describeLastToolStep: four Bash states while the task is still working ($lang)', ({ t, description, noResult, declined, succeeded, failed }) => {
  const line = (marks: Partial<LastToolStep>) => {
    const step: LastToolStep = { tool: 'Bash', target: 'python3 -c "print(23+56)"', description, callId: 'c1', at: 1, ...marks };
    return describeLastToolStep(step, t, resolveAgentActivityStepStatus({ step, working: true, activityIds: ['task-1'] }));
  };
  it('user denied: the command did not run', () => {
    expect(line({ notRun: true })).toBe(declined);
  });
  it('no result yet: running, never the past tense', () => {
    expect(line({})).toBe(noResult);
  });
  it('succeeded: only now the past tense', () => {
    expect(line({ succeeded: true })).toBe(succeeded);
  });
  it('ran and failed: not worded as a success', () => {
    expect(line({ failed: true })).toBe(failed);
  });
});
