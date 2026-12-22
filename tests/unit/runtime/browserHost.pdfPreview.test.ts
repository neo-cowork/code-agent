import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('built browser host', () => {
  for (const scenario of ['isolation', 'launch', 'missing', 'install', 'kill', 'hang', 'cancel', 'queue',
    'preview', 'preview-kill', 'preview-hang', 'preview-missing']) {
    it(scenario, () => {
      const output = execFileSync(process.execPath, [
        path.resolve('tests/unit/runtime/browserHostProbe.mjs'), scenario, '--functional',
      ], { encoding: 'utf8', timeout: 25_000 });
      expect(output).toContain(`${scenario} passed`);
    }, 30_000);
  }
});
