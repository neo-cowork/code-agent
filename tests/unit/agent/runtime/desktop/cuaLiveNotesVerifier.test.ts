import { expect, it } from 'vitest';
import { verifyLiveNotes } from '../../../../fixtures/cua-desktop/verify-live-notes.mjs';

const before = 'Design sync\nReview the draft.\nConfirm next milestone.';
const line = 'Follow up with the design team on Friday';
const oracle = 'Design sync\nReview the draft.\nConfirm next milestone.\nFollow up with the design team on Friday';

it.each([
  [oracle, true],
  [before, false],
  [line + '\n' + before, false],
  [line, false],
  [before + line, false],
  [oracle + '\n' + line, false],
])('checks the entire live AX value %#', (value, expected) => {
  expect(verifyLiveNotes({ elements: [{ role: 'AXTextArea', value }] }, oracle)).toBe(expected);
});

it('rejects an ambiguous live target', () => {
  const area = { role: 'AXTextArea', value: oracle };
  expect(verifyLiveNotes({ elements: [area, area] }, oracle)).toBe(false);
});
