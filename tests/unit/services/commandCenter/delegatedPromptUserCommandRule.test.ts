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
});
