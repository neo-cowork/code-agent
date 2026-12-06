import { describe, expect, it } from 'vitest';
import { UI } from '../../../src/shared/constants/ui';

describe('UI toast duration constants', () => {
  it('preserves archive-undo toast duration and defines no zero or negative duration constants', () => {
    expect(UI.ARCHIVE_UNDO_TOAST_DURATION).toBe(10_000);

    const durationEntries = Object.entries(UI).filter(([key]) => key.endsWith('_DURATION'));
    expect(durationEntries.length).toBeGreaterThan(0);
    for (const [key, value] of durationEntries) {
      expect(Number.isFinite(value), `${key} must be finite`).toBe(true);
      expect(value, `${key} must be > 0`).toBeGreaterThan(0);
    }
  });
});
