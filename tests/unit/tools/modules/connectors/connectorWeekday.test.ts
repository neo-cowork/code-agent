import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHostUiLocale } from '../../../../../src/host/config/hostUiLocale';
import type { ToolContext } from '../../../../../src/host/protocol/tools';
import { calendarModule } from '../../../../../src/host/tools/modules/connectors/calendar';
import { formatConnectorNow, formatConnectorTime } from '../../../../../src/host/tools/modules/connectors/connectorTime';
import { remindersModule } from '../../../../../src/host/tools/modules/connectors/reminders';

const execute = vi.fn();
vi.mock('../../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => ({ execute }) }),
}));
vi.mock('../../../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: vi.fn() }));

const cases = [
  ['Etc/GMT+11', '2026-12-16', '22:56', '-11:00', 'Wed', '周三'],
  ['Etc/GMT+11', '2026-12-17', '14:00', '-11:00', 'Thu', '周四'],
  ['Etc/GMT+11', '2026-12-18', '14:00', '-11:00', 'Fri', '周五'],
  ['Etc/GMT+11', '2026-12-19', '11:00', '-11:00', 'Sat', '周六'],
  ['Asia/Shanghai', '2026-11-30', '23:59', '+08:00', 'Mon', '周一'],
  ['Asia/Shanghai', '2026-12-01', '00:01', '+08:00', 'Tue', '周二'],
  ['Asia/Shanghai', '2026-12-31', '23:59', '+08:00', 'Thu', '周四'],
  ['Asia/Shanghai', '2027-01-01', '00:01', '+08:00', 'Fri', '周五'],
  ['America/New_York', '2026-03-08', '01:59', '-05:00', 'Sun', '周日'],
  ['America/New_York', '2026-03-08', '03:00', '-04:00', 'Sun', '周日'],
] as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  execute.mockReset();
});

describe.each(['en', 'zh'] as const)('connector weekdays in %s', (locale) => {
  it.each(cases)('%s %s %s matches both read receipts', async (zone, date, time, offset, en, zh) => {
    const instant = Date.parse(`${date}T${time}${offset}`);
    const hours = offset[0] + Number(offset.slice(1, 3));
    const expected = `${date} ${locale === 'en' ? en : zh} ${time} (UTC${hours})`;
    const header = locale === 'en'
      ? `Now: ${expected}. Time zone: ${zone}. Times below use this time zone.`
      : `现在：${expected}；时区：${zone}。以下时间均按该时区显示。`;
    vi.mocked(getHostUiLocale).mockReturnValue(locale === 'en' ? 'zh' : 'en');
    expect(formatConnectorTime(instant, zone, locale)).toBe(expected);
    expect(formatConnectorNow(instant, zone, locale)).toBe(header);

    vi.stubEnv('TZ', zone);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(instant);
    vi.mocked(getHostUiLocale).mockReturnValue(locale);
    const ctx: ToolContext = {
      sessionId: 'weekday', workingDir: process.cwd(), abortSignal: new AbortController().signal,
      logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, emit: vi.fn(),
    };
    const allow = async () => ({ allow: true as const });
    execute.mockResolvedValueOnce({ data: [{ calendar: 'Work', title: 'Review', startAtMs: instant, endAtMs: instant + 1800000 }] });
    const calendar = await (await calendarModule.createHandler()).execute({ action: 'list_events' }, ctx, allow);
    execute.mockResolvedValueOnce({ data: [{ id: '1', list: 'Work', title: 'Book', completed: false, remindAtMs: instant }] });
    const reminders = await (await remindersModule.createHandler()).execute({ action: 'list_reminders' }, ctx, allow);
    for (const result of [calendar, reminders]) {
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.error);
      const [now, ...body] = result.output.split('\n');
      expect(now).toBe(header);
      expect(body.join('\n')).toContain(expected);
    }
  });
});
