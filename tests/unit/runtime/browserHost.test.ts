import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('built browser host', () => {
  for (const scenario of [
    'runtime-smoke', 'playability-smoke', 'visual-smoke', 'validator-smoke',
    'mixed-steps-smoke', 'playability-prepare-missing', 'playability-bad-provider',
    'playability-kill', 'playability-hang', 'playability-missing', 'visual-missing', 'visual-invalid']) {
    it(scenario, () => {
      const output = execFileSync(process.execPath, [
        path.resolve('tests/unit/runtime/browserHostProbe.mjs'), scenario, '--functional',
      ], { encoding: 'utf8', timeout: 25_000 });
      expect(output).toContain(`${scenario} passed`);
    }, 30_000);
  }
});
