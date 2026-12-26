import { describe, expect, it } from 'vitest';
import { describeSubagentStopReason } from '../../../src/host/agent/subagentFailureReason';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { formatSessionCommandTaskIdleFailure, formatSessionTaskApprovalWaitFailure } from '../../../src/shared/i18n/sessionTaskSlot';

describe('describeSubagentStopReason', () => {
  it.each([AgentFailureCode.Timeout, AgentFailureCode.ModelError, AgentFailureCode.Unknown])(
    'suggests retrying only for recoverable cause %s', (code) => {
      expect(describeSubagentStopReason('upstream failed', code)).toContain('回复「继续」');
    });

  it.each([AgentFailureCode.ToolUnavailable, AgentFailureCode.PermissionDenied, AgentFailureCode.BudgetExhausted, AgentFailureCode.StepCapReached, AgentFailureCode.ParentGone])(
    'does not tell the user to retry a deterministic failure (%s)', (code) => {
      const text = describeSubagentStopReason('Durable Run persistence is unavailable', code);
      expect(text).not.toContain('继续');
      expect(text).not.toMatch(/Durable|persistence/);
    });

  it('keeps the retry sentence word for word when nothing was sent', () => {
    expect(describeSubagentStopReason('first-byte timeout', AgentFailureCode.Timeout))
      .toBe('后台任务中途停止了：运行时间太长，被自动停止了。你可以回复「继续」让它重试，已经看过的内容不会丢。');
    expect(describeSubagentStopReason('denied', AgentFailureCode.PermissionDenied))
      .toBe('后台任务中途停止了：需要的操作没有获得许可。');
  });

  it.each([
    ['zh', ['按下 Return 键'], '后台任务中途停止了：运行时间太长，被自动停止了。', '结果还没有确认', '请先看一下目标窗口或页面', '回复「继续」'],
    ['en', ['pressed Return'], 'The background task stopped partway: it ran too long and was stopped automatically.', 'result is unconfirmed', 'check the target window or page first', 'reply "continue"'],
  ] as const)('asks to check the window before offering to continue once an action was sent (%s)', (locale, labels, head, unconfirmed, check, next) => {
    const text = describeSubagentStopReason('first-byte timeout', AgentFailureCode.Timeout, { labels, locale });
    const order = [head, labels[0], unconfirmed, check, next].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text).not.toContain('让它重试');
    if (locale === 'en') expect(text).not.toMatch(/\p{Script=Han}/u);
  });

  it.each([
    [formatSessionCommandTaskIdleFailure({ idleMs: 120_000, locale: 'zh' }), '后台任务失败：命令已 2 分钟没有响应。'],
    [formatSessionCommandTaskIdleFailure({ idleMs: 120_000, locale: 'zh', mayAwaitSystemPrompt: true }), '后台任务失败：命令已 2 分钟没有响应。系统授权框可能还在屏幕上，请手动点掉或点「不允许」。'],
    [formatSessionTaskApprovalWaitFailure({ waitMs: 7_200_000, locale: 'zh' }), '后台任务失败：等待你的批准已超过 2 小时，已取消并释放任务位。'],
    ['应用没有及时响应。请确认应用已打开，然后重试。', '应用没有及时响应。请确认应用已打开。'],
    ['模型服务已重试 3 次仍然失败', '模型服务已重试 3 次仍然失败。'],
    ['请稍后重试。', '后台任务中途停止了：运行中遇到了意外错误。'],
  ])('drops retry advice already inside the reason, so the check still comes first (%s)', (raw, head) => {
    const text = describeSubagentStopReason(raw, AgentFailureCode.Unknown, { labels: ['点击'], locale: 'zh' });
    expect(text.startsWith(`${head}停下前已经执行了：点击`)).toBe(true);
    expect(describeSubagentStopReason(raw, AgentFailureCode.Unknown)).toBe(raw);
  });

  it('reports a sent action without offering to continue when a retry cannot help', () => {
    const text = describeSubagentStopReason('denied', AgentFailureCode.PermissionDenied, { labels: ['点击'], locale: 'zh' });
    expect(text.startsWith('后台任务中途停止了：需要的操作没有获得许可。')).toBe(true);
    expect(text).toContain('请先看一下目标窗口或页面');
    expect(text).not.toContain('继续');
    const en = describeSubagentStopReason('执行超时 (300秒)', AgentFailureCode.PermissionDenied, { labels: ['click'], locale: 'en' });
    expect(en).toContain('a step it needed was not approved');
    expect(en).not.toMatch(/continue|\p{Script=Han}/u);
  });
});
