import { describe, expect, it } from 'vitest';
import { buildDelegatedTaskPrompt } from '../../../../src/host/services/commandCenter/delegationGuidance';

// The background child's final reply reaches the user (task card result and the wake relay):
// options must be plain words, and the helper must carry out the chosen option using suitable tools.
describe('buildDelegatedTaskPrompt user-facing command rule', () => {
  it.each([
    ['with the original request', buildDelegatedTaskPrompt('看看 cleanup 文件夹里还有什么，告诉我怎么清理。', '看看 cleanup 文件夹里还有什么，告诉我怎么清理。')],
    ['plan only', buildDelegatedTaskPrompt('看看 cleanup 文件夹里还有什么，告诉我怎么清理。')],
  ])('carries the rule (%s)', (_label, prompt) => {
    expect(prompt).toContain('describe the options in plain words and never give shell commands for the user to type or copy');
    expect(prompt).toContain('When this task asks you to carry an option out, do it yourself with the tools that fit the task; Neo handles any confirmation.');
    expect(prompt).not.toContain('with Bash');
  });

  it('keeps the reply rule after a drafted plan asking for copyable commands', () => {
    const plan = '给出一段可直接执行的清理方案建议（列出具体命令或路径清单），但不要实际执行删除。';
    const prompt = buildDelegatedTaskPrompt(plan, '用 `delegate_task` 在后台看看 cleanup 文件夹里还有什么，告诉我怎么清理。');
    expect(prompt).toContain(plan);
    const replyRules = prompt.slice(prompt.lastIndexOf('</drafted_task_plan>') + '</drafted_task_plan>'.length);
    expect(replyRules).toContain('never give shell commands for the user to type or copy');
    expect(replyRules).toContain('If the drafted plan asks for commands to copy, describe the actions and their targets in plain words instead.');
  });
});
