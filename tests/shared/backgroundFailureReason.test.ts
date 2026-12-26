import { expect, it } from 'vitest';
import { languages } from '../../src/renderer/i18n';
import { backgroundFailureReason } from '../../src/renderer/utils/backgroundFailureReason';

it.each([
  ['zh', '本次执行超过了任务的 4.2 秒时限'],
  ['en', 'This run exceeded the task time limit of 4.2s'],
] as const)('shows the cron time limit in the %s rail', (language, expected) => {
  const raw = 'Cron job run exceeded its 4.2s time limit.';
  const failure = backgroundFailureReason(raw, language, languages[language]);
  expect(failure.reason).toBe(expected);
  expect(failure.nextStep).toContain(language === 'zh' ? '延长执行时限' : 'Increase the time limit');
});
