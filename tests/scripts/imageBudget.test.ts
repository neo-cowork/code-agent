import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reserve } from '../../scripts/acceptance/image-budget';

const grant = { batch: 'one', maxFen: 1000, maxImages: 5, model: 'image', unitFen: 50 };
test('fail closed on unpriced requests, changed grant, and both limits independently', t => {
  const dir = mkdtempSync(join(tmpdir(), 'neo-reserve-'));
  t.onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const next = (g = grant, price = 0.5) => reserve(dir, g, 'image', price);
  for (const price of [NaN, Infinity, 0, 0.51]) assert.throws(() => next(grant, price));
  for (const override of [{ maxFen: 0 }, { maxImages: 0 }, { batch: '..' }, { model: 'x' }]) {
    assert.throws(() => next({ ...grant, ...override }));
  }
  for (let n = 1; n <= 5; n++) assert.equal(next().reservedFen, 50 * n);
  assert.throws(() => next(), /exhausted/);
  assert.throws(() => next({ ...grant, maxImages: 6 }), /mismatch/);
  const small = { ...grant, batch: 'two', maxFen: 99 };
  assert.equal(next(small).index, 1);
  assert.throws(() => next(small), /exhausted/);
});
