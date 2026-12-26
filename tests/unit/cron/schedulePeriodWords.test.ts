import { describe, expect, it } from 'vitest';
import { parseSchedulePeriodWords } from '../../../src/renderer/components/features/cron/schedulePeriodWords';

describe('spoken Chinese schedule times', () => {
  it.each([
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

  it('ignores enumerated suggestions', () => {
    expect(parseSchedulePeriodWords('总结 3点 建议')).toBeNull();
  });
});
