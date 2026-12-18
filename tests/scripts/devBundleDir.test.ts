import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const resolver = join(root, 'scripts/lib/dev-bundle-dir.mjs');
const external = resolve(tmpdir(), 'cargo target');

function bundleDir(target?: string) {
  const env = { ...process.env };
  if (target === undefined) delete env.CARGO_TARGET_DIR;
  else env.CARGO_TARGET_DIR = target;
  return execFileSync(process.execPath, [resolver], { env, encoding: 'utf8' }).trimEnd();
}

describe('Dev bundle directory', () => {
  it('unset CARGO_TARGET_DIR uses src-tauri/target/release/bundle/macos for apps', () => {
    expect(join(bundleDir(), 'macos')).toBe(join(root, 'src-tauri/target/release/bundle/macos'));
  });

  it('empty CARGO_TARGET_DIR uses the default target', () => {
    expect(bundleDir('')).toBe(join(root, 'src-tauri/target/release/bundle'));
  });

  it('absolute CARGO_TARGET_DIR preserves an external path with spaces', () => {
    expect(bundleDir(external)).toBe(join(external, 'release/bundle'));
  });

  it('relative CARGO_TARGET_DIR resolves ../x from src-tauri', () => {
    expect(bundleDir('../x')).toBe(join(root, 'x/release/bundle'));
  });

  it.each(['tauri-finalize-dev-bundle.mjs', 'tauri-install-dev.sh'])(
    '%s uses the shared resolver without a hardcoded bundle path',
    (name) => {
      const script = readFileSync(join(root, 'scripts', name), 'utf8');
      expect(script).not.toContain('src-tauri/target/release');
      expect(script).not.toContain('target/release/bundle');
      expect(script).toContain('lib/dev-bundle-dir.mjs');
    },
  );
});
