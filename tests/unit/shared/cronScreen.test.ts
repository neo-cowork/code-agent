import { expect, it } from 'vitest';
import { readableCronRunText, splitCronRunMessage } from '../../../src/shared/cronRunMessage';

it('hides receipt tiers in prose, alerts and summaries', () => {
  const raw = 'urgency: fyi\r\nReport ready; **urgency: can_wait**.\n<cron_alert>URGEncy: MUST_TODAY\nReview</cron_alert><cron_summary>Checked\nurgency: fyi</cron_summary>';
  expect(splitCronRunMessage(raw).map(s => s.text)).toEqual(['Report ready.', 'Review', 'Checked']);
  expect(readableCronRunText(raw)).toContain('Report ready; **urgency: can_wait**.');
});

it('drops empty tier segments and preserves unrelated prose and artifacts', () => {
  expect(splitCronRunMessage('urgency: fyi\n<cron_summary>artifact: notes.md</cron_summary>Discuss urgency: tomorrow')).toEqual([
    { kind: 'summary', text: '', artifacts: ['notes.md'] },
    { kind: 'text', text: 'Discuss urgency: tomorrow', artifacts: [] },
  ]);
});

it('removes a separate final tier sentence without dropping conclusion punctuation', () => {
  expect(splitCronRunMessage('Check today. Urgency: must_today.')[0]?.text).toBe('Check today.');
});
