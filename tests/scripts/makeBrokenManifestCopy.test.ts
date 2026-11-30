import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/acceptance/make-broken-manifest-copy.mjs', import.meta.url));
const manifestPath = 'dist/native/manifest.json';
const nativePath = 'dist/native/better-sqlite3/original.node';
const manifest = {
  kind: 'agent_neo_native_dep_manifest',
  schemaVersion: 1,
  modules: {
    'better-sqlite3': { kind: 'node-module', entry: 'dist/native/better-sqlite3', native: nativePath },
  },
};

function snapshotTree(root: string): Array<[string, Buffer | string | null]> {
  return fs.readdirSync(root, { encoding: 'utf8', recursive: true }).sort().map((relative) => {
    const file = path.join(root, relative);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return [relative, fs.readlinkSync(file)];
    return [relative, stat.isDirectory() ? null : fs.readFileSync(file)];
  });
}

describe('make-broken-manifest-copy', () => {
  let fixture: string;
  let app: string;
  let tempDir: string;

  beforeEach(() => {
    fixture = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'broken-manifest-fixture-')));
    tempDir = fs.mkdtempSync(path.join(fixture, 'temp-'));
    app = path.join(fixture, 'Agent Neo.app');
  });

  afterEach(() => {
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  function writeBundle(layout: string) {
    const root = path.join(app, layout);
    fs.mkdirSync(path.dirname(path.join(root, nativePath)), { recursive: true });
    fs.writeFileSync(path.join(root, nativePath), Buffer.from([0, 128, 255]));
    fs.writeFileSync(path.join(root, manifestPath), JSON.stringify(manifest));
    fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), 'fixture');
    fs.symlinkSync('Info.plist', path.join(app, 'Contents', 'info-link'));
    return root;
  }

  function writeWebServer(root: string) {
    const server = path.join(root, 'dist/web/webServer.cjs');
    fs.mkdirSync(path.dirname(server), { recursive: true });
    fs.writeFileSync(server, 'fixture');
  }

  it.each([
    ['absent', 'Contents/Resources'],
    ['invalid', 'Contents/Resources/_up_'],
    ['declared-missing', 'Contents/Resources/_up_'],
  ])('creates a separate bundle copy for the %s manifest state', (state, layout) => {
    const resourceRoot = writeBundle(layout);
    const inactiveManifest = path.join('Contents/Resources/_up_', manifestPath);
    if (state === 'absent') {
      // A leftover _up_ manifest must not take precedence over the active flat layout.
      writeWebServer(resourceRoot);
      fs.mkdirSync(path.dirname(path.join(app, inactiveManifest)), { recursive: true });
      fs.writeFileSync(path.join(app, inactiveManifest), JSON.stringify(manifest));
    }
    const original = snapshotTree(app);
    const args = [script, '--app', app, '--state', state];
    const out = state === 'declared-missing' ? path.join(fixture, 'output', 'explicit') : undefined;
    if (out) args.push('--out', out);
    const output = execFileSync(process.execPath, args, {
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir },
    });

    expect(snapshotTree(app)).toEqual(original);
    const [copy, note] = output.trim().split(/\r?\n/);
    expect(note).toBe("The copied app's code signature is no longer valid.");
    expect(path.basename(copy)).toBe(path.basename(app));
    if (out) {
      expect(path.dirname(copy)).toBe(out);
    } else {
      expect(path.dirname(path.dirname(copy))).toBe(tempDir);
    }
    expect(fs.readlinkSync(path.join(copy, 'Contents', 'info-link'))).toBe('Info.plist');
    const copiedRoot = path.join(copy, layout);
    const copiedManifest = path.join(copiedRoot, manifestPath);
    expect(fs.readFileSync(path.join(copiedRoot, nativePath))).toEqual(Buffer.from([0, 128, 255]));
    if (state === 'absent') {
      expect(fs.existsSync(copiedManifest)).toBe(false);
      expect(fs.readFileSync(path.join(copy, inactiveManifest), 'utf8')).toBe(JSON.stringify(manifest));
    } else if (state === 'invalid') {
      expect(fs.readFileSync(copiedManifest, 'utf8')).toBe('{"kind":"something-else","schemaVersion":9,"modules":{}}');
    } else {
      const broken = JSON.parse(fs.readFileSync(copiedManifest, 'utf8'));
      const declared = broken.modules['better-sqlite3'].native;
      expect(declared).toMatch(/^dist\/native\/missing-.+\.node$/);
      expect(fs.existsSync(path.join(copiedRoot, declared))).toBe(false);
      broken.modules['better-sqlite3'].native = nativePath;
      expect(broken).toEqual(manifest);
    }
  });

  it('reports a missing manifest in the active layout even when another layout has one', () => {
    writeBundle('Contents/Resources/_up_');
    writeWebServer(path.join(app, 'Contents/Resources'));
    const original = snapshotTree(app);
    const result = spawnSync(process.execPath, [
      script, '--app', app, '--state', 'invalid', '--out', tempDir,
    ], { encoding: 'utf8' });
    const copiedResources = path.join(tempDir, path.basename(app), 'Contents/Resources');
    expect(result.status).toBe(1);
    expect(result.stderr.trim()).toBe(`Native manifest not found in ${copiedResources}.`);
    expect(snapshotTree(app)).toEqual(original);
    expect(fs.readdirSync(tempDir)).toEqual([]);
  });

  it('rejects an output directory inside the source, including a symlink alias', () => {
    writeBundle('Contents/Resources');
    const alias = path.join(fixture, 'source-alias');
    fs.symlinkSync(app, alias, 'dir');
    const original = snapshotTree(app);

    for (const parent of [app, alias]) {
      const result = spawnSync(process.execPath, [
        script, '--app', app, '--state', 'absent', '--out', path.join(parent, 'new', 'directory'),
      ], { encoding: 'utf8' });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('Output directory must be outside the source app.');
      expect(snapshotTree(app)).toEqual(original);
    }
  });

  it('rejects a copied manifest that resolves back to the source through a symlinked parent', () => {
    const root = writeBundle('Contents/Resources');
    const nativeDir = path.join(root, 'dist', 'native');
    const targets = path.join(app, 'native-targets');
    fs.renameSync(nativeDir, targets);
    fs.symlinkSync(targets, nativeDir, 'dir');
    const original = snapshotTree(app);
    const result = spawnSync(process.execPath, [
      script, '--app', app, '--state', 'invalid', '--out', tempDir,
    ], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Native manifest must be a regular file inside the copied app.');
    expect(snapshotTree(app)).toEqual(original);
    expect(fs.readdirSync(tempDir)).toEqual([]);
  });
});
