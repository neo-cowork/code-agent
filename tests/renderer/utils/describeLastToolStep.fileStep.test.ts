import { describe, expect, it } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { describeLastToolStep, resolveAgentActivityStepStatus } from '../../../src/renderer/utils/agentActivity';
import type { LastToolStep } from '../../../src/shared/contract/backgroundTask';

describe.each([
  ['zh', 'Write', zh, '请求写入', '正在写入', '写入了', '写入 weekly.md 未成功'],
  ['zh', 'Edit', zh, '请求编辑', '正在编辑', '编辑了', '编辑 weekly.md 未成功'],
  ['en', 'Write', en, 'Request to write', 'Writing', 'Wrote', 'Could not write weekly.md'],
  ['en', 'Edit', en, 'Request to edit', 'Editing', 'Edited', 'Could not edit weekly.md'],
] as const)('%s %s file activity', (_lang, tool, t, request, running, done, failure) => {
  function label(flags: Partial<LastToolStep>, working = true, endedWithoutCompletion = false) {
    const step = { tool, target: 'weekly.md', at: 1, ...flags };
    const status = resolveAgentActivityStepStatus({ step, working, endedWithoutCompletion, activityIds: [] });
    return describeLastToolStep(step, t, status);
  }

  it('declined never reads as done', () => {
    expect(label({ notRun: true })).toBe(`${t.toolStepHumanize.notRunPrefix} · ${request} weekly.md`);
  });
  it('waits for a successful result', () => {
    expect(label({})).toBe(`${running} weekly.md`);
    expect(label({ succeeded: true })).toBe(`${done} weekly.md`);
    expect(label({ failed: true })).toBe(failure);
  });
  it('preserves completed history but avoids claiming an interrupted call finished', () => {
    expect(label({}, false)).toBe(`${done} weekly.md`);
    expect(label({}, false, true)).toBe(`${request} weekly.md`);
    expect(label({ succeeded: true }, false, true)).toBe(`${done} weekly.md`);
  });
});
