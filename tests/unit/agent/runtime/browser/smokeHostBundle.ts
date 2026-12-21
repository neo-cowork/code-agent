import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, vi } from 'vitest';

// Vitest loads the client from source. Point only its bundle path at a fresh real fork target.
vi.mock('../../../../../src/host/runtime/browserHost/protocol', async (importOriginal) => {
  const protocol = await importOriginal<typeof import('../../../../../src/host/runtime/browserHost/protocol')>();
  const dir = mkdtempSync(path.join(tmpdir(), 'smoke-host-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const host = path.resolve('src/host/runtime/browserHost');
  const outfile = path.join(dir, protocol.BROWSER_HOST_BUNDLE);
  buildSync({
    entryPoints: [path.join(host, 'child.ts')],
    outfile, platform: 'node', format: 'cjs', bundle: true, logLevel: 'error',
    external: ['playwright', 'playwright-core', '../services/cloud/updateService'],
  });
  return { ...protocol, BROWSER_HOST_BUNDLE: path.relative(host, outfile) };
});
