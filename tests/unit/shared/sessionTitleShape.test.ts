import { describe, expect, it, vi } from 'vitest';
import { resolveSessionTitle } from '../../../src/shared/sessionTitlePlaceholder';

const source = "Use the `reminders_create` tool to add a reminder titled 'Send weekly report' due tomorrow at 10:00 in the list 'Neo E2E 专属提醒列表'. Do not use any other list.";
const reasoning = "Today's date is 2026-05-21 and the local timezone ...";
const valid = 'Weekly report reminder';

describe('session title shape', () => {
  it('retries a cut reasoning sentence with strict instructions', async () => {
    const ask = vi.fn(async (strict: boolean) => ({ title: strict ? valid : reasoning }));
    const warn = vi.fn();
    expect(await resolveSessionTitle(source, 'en', ask, { info: vi.fn(), warn })).toBe(valid);
    expect(ask.mock.calls).toEqual([[false], [true]]);
    expect(warn).toHaveBeenCalledWith('title not title-shaped -> retry', { title: reasoning });
  });

  it('summarizes the task without a tool identifier after two reasoning replies', async () => {
    const warn = vi.fn();
    const ask = vi.fn(async () => ({ title: reasoning }));
    const result = await resolveSessionTitle(source, 'en', ask, { info: vi.fn(), warn });
    expect(result).not.toMatch(/Today's date|2026-05-21|reminders_create/);
    expect(result).toBe('add a reminder');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith('title not title-shaped -> rule summary', { title: reasoning });
  });

  it.each([
    '2026-5-21', '2026-05-2', '2026/5/2', '2026/05/2',
    '05/21/2026', 'Dec 15', '5/2/2026', '12-15-2026', 'Sept. 3', '15 Dec', 'Dec 15th, 2026',
  ])('retries and falls back unless the source supplies %s', async date => {
    const title = `Report reminder ${date}`;
    const log = { info: vi.fn(), warn: vi.fn() };
    const ask = vi.fn(async (strict: boolean) => ({ title: strict ? valid : title }));
    expect(await resolveSessionTitle(source, 'en', ask, log)).toBe(valid);
    expect(ask.mock.calls).toEqual([[false], [true]]);
    const repeat = vi.fn(async () => ({ title }));
    expect(await resolveSessionTitle(source, 'en', repeat, log)).toBe('add a reminder');
    expect(repeat).toHaveBeenCalledTimes(2);
    repeat.mockClear();
    expect(await resolveSessionTitle(`Send a report on ${date}.`, 'en', repeat, log)).toBe(title);
    expect(repeat).toHaveBeenCalledTimes(1);
  });

  it.each([
    "Today's date", 'Today is Friday', 'The user asks', 'User wants reports', 'I need reports',
    'I will check', 'Let me check', 'Okay, reports', '好的，周报', '用户想看周报', '今天是周五',
    'Weekly report...', 'Weekly report…', 'one two three four five six seven eight nine ten eleven',
    '周'.repeat(31), 'Report 2026-05-21', 'Report 2026/05/21', '周报2026年5月21日', 'Report May 21',
  ])('rejects %s independently', async (title) => {
    const result = await resolveSessionTitle(source, 'en', async strict => ({ title: strict ? valid : title }),
      { info: vi.fn(), warn: vi.fn() });
    expect(result).toBe(valid);
  });

  it.each([
    '2026-12-24 party plan', 'May 21 report', '2026/05/21 report', '2026年5月21日周报',
    'one two three four five six seven eight nine ten', '周'.repeat(30), 'The username field',
  ])('keeps grounded dates and valid boundaries in %s', async title => {
    const ask = vi.fn(async () => ({ title }));
    expect(await resolveSessionTitle(`Please organize the following: ${title}`, 'en', ask,
      { info: vi.fn(), warn: vi.fn() })).toBe(title);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
