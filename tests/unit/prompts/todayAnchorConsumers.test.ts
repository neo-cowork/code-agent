import { afterEach, describe, expect, it, vi } from 'vitest';

describe('today anchor consumers', () => {
  afterEach(() => {
    vi.doUnmock('../../../src/shared/todayAnchor');
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    ['America/Los_Angeles', '2026-12-13T08:00:00.001Z', '2026-12-13 (Sunday)'],
    ['Asia/Shanghai', '2026-12-12T16:00:00.001Z', '2026-12-12 (Saturday)'],
  ])('pins the scheduled date just after midnight in %s across async prompt builds', async (zone, instant, hostDate) => {
    const { buildPrompt } = await import('../../../src/host/prompts/builder');
    const { buildCronAgentPrompt } = await import('../../../src/host/cron/cronAgentPrompt');
    const { withScheduledPromptClock } = await import('../../../src/host/prompts/promptClock');
    const { injectWorkingDirectoryContext } = await import('../../../src/host/agent/messageHandling/contextBuilder');
    vi.stubEnv('TZ', 'America/Los_Angeles');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(instant));
    const run = withScheduledPromptClock(zone, async ({ now, timeZone }) => {
      const cron = buildCronAgentPrompt('简报', null, false, now, undefined, undefined, timeZone);
      expect(cron).toContain('当地时间 2026-12-13 00:00，今天本地日期是 2026-12-13（星期日）。');
      await Promise.resolve();
      const system = injectWorkingDirectoryContext(buildPrompt(), '.', true);
      expect(system).toContain('今天的日期：2026-12-13（星期日）。');
      expect(system).toContain(`Today's date: ${hostDate}\nLocal timezone: America/Los_Angeles (UTC-08:00)`);
      expect(system.includes('Host clock for local tool inputs')).toBe(zone !== 'America/Los_Angeles');
    });
    vi.setSystemTime(new Date('2026-12-14T08:00:00Z'));
    expect(buildPrompt()).toContain('今天的日期：2026-12-14（星期一）。');
    await run;
  });

  it('drives builder, web search, and cron dates from one mocked source', async () => {
    const anchor = {
      prompt: "Today's date: 2099-12-31 (Thursday).\nThe current year is 2099, not 2098 — treat this date as authoritative.",
      isoDate: '2099-12-31',
      weekday: '星期四',
      year: 2099,
      month: 12,
      day: 31,
    };
    const formatTodayAnchor = vi.fn(() => anchor);
    vi.doMock('../../../src/shared/todayAnchor', () => ({ formatTodayAnchor }));

    const [{ buildPrompt }, { webSearchSchema }, { buildCronAgentPrompt }] = await Promise.all([
      import('../../../src/host/prompts/builder'),
      import('../../../src/host/tools/modules/network/webSearch.schema'),
      import('../../../src/host/cron/cronAgentPrompt'),
    ]);

    expect(buildPrompt()).toContain(anchor.prompt);
    expect(webSearchSchema.dynamicDescription?.()).toContain('2099年12月31日');
    expect(buildCronAgentPrompt('check', null, false, new Date('2026-08-25T00:00:00.000Z')))
      .toContain('今天本地日期是 2099-12-31');
    expect(formatTodayAnchor).toHaveBeenCalledTimes(3);
  });
});
