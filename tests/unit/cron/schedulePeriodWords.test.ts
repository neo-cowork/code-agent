import { describe, expect, it } from 'vitest';
import { parseSchedulePeriodWords } from '../../../src/renderer/components/features/cron/schedulePeriodWords';

describe('spoken Chinese schedule times', () => {
  it.each([
    ['每周五晚8点半', 'weekly', '5', '20:30'],
    ['每周五晚8点', 'weekly', '5', '20:00'],
    ['每周五早8点', 'weekly', '5', '08:00'],
    ['每周五凌晨3点', 'weekly', '5', '03:00'],
    ['周一至五 10点', 'weekdays', undefined, '10:00'],
    ['每周五 十点十五分', 'weekly', '5', '10:15'],
    ['每周五 10点一刻', 'weekly', '5', '10:15'],
    ['每周五午后3点三刻', 'weekly', '5', '15:45'],
    ['工作日夜里九点四十五分', 'weekdays', undefined, '21:45'],
    ['每周五 10点半', 'weekly', '5', '10:30'],
    ['工作日 10点半', 'weekdays', undefined, '10:30'],
    ['每周五 10:30', 'weekly', '5', '10:30'],
    ['每周五下午3点', 'weekly', '5', '15:00'],
    ['每周五上午10点', 'weekly', '5', '10:00'],
    ['每周五，的早上 10点', 'weekly', '5', '10:00'],
    ['每周五整理 3点建议', 'weekly', '5', undefined],
    ['每周五整理3点建议，10点半发我', 'weekly', '5', '10:30'],
    ['每周五整理3点建议，10点15分发我', 'weekly', '5', '10:15'],
  ])('reads %s', (text, freq, weekday, time) => {
    const result = parseSchedulePeriodWords(text);
    expect(result?.freq).toBe(freq);
    expect(result?.weekday).toBe(weekday);
    expect(result?.time).toBe(time);
  });

  it.each(['总结 3点半 建议', '整理3点半会议的纪要', '整理3点15分会议的纪要'])('ignores unscheduled %s', (text) => {
    expect(parseSchedulePeriodWords(text)).toBeNull();
  });

  it('ignores enumerated suggestions', () => {
    expect(parseSchedulePeriodWords('总结 3点 建议')).toBeNull();
  });
});
