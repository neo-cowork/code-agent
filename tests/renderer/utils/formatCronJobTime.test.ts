import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatCronScheduleLabelWithZone } from '../../../src/renderer/utils/formatCronJobTime';

describe('formatCronScheduleLabelWithZone', () => {
  beforeEach(() => {
    const localOptions = Intl.DateTimeFormat().resolvedOptions();
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      ...localOptions,
      timeZone: 'America/Los_Angeles',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      name: 'complex cross-zone',
      expression: '15 9 * * 1,3',
      zone: 'Asia/Shanghai',
      zh: '自定义时间 · 15 9 * * 1,3 · Asia/Shanghai',
      en: 'Custom schedule · 15 9 * * 1,3 · Asia/Shanghai',
    },
    {
      name: 'daily cross-zone',
      expression: '0 9 * * *',
      zone: 'Asia/Shanghai',
      zh: '每天 09:00（中国标准时间）',
      en: 'Daily at 09:00 (China Standard Time)',
    },
    {
      name: 'complex same-zone',
      expression: '15 9 * * 1,3',
      zone: 'America/Los_Angeles',
      zh: '自定义时间 · 15 9 * * 1,3 · America/Los_Angeles',
      en: 'Custom schedule · 15 9 * * 1,3 · America/Los_Angeles',
    },
    {
      name: 'daily same-zone',
      expression: '0 9 * * *',
      zone: 'America/Los_Angeles',
      zh: '每天 09:00',
      en: 'Daily at 09:00',
    },
  ])('formats $name in Chinese and English', ({ expression, zone, zh, en }) => {
    expect(formatCronScheduleLabelWithZone(expression, zone, 'zh')).toBe(zh);
    expect(formatCronScheduleLabelWithZone(expression, zone, 'en')).toBe(en);
  });
});
