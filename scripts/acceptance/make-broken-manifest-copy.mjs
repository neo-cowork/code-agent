#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const MANIFEST_PATH = 'dist/native/manifest.json';
const STATES = new Set(['absent', 'invalid', 'declared-missing']);

function isInside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function prepareOutputDir(directory, source) {
  let resolved;
  try {
    resolved = fs.realpathSync.native(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = prepareOutputDir(path.dirname(directory), source);
    resolved = path.join(parent, path.basename(directory));
    fs.mkdirSync(resolved);
  }
  if (isInside(source, resolved)) throw new Error('Output directory must be outside the source app.');
  return resolved;
}

function breakManifest(copy, state) {
  const resources = path.join(copy, 'Contents', 'Resources');
  // Prefer the same packaged root as resolve_server_script when both layouts exist.
  const roots = [path.join(resources, '_up_'), resources];
  const root = roots.find((candidate) => fs.existsSync(path.join(candidate, 'dist/web/webServer.cjs')))
    ?? roots.find((candidate) => fs.existsSync(path.join(candidate, MANIFEST_PATH)));
  const manifestPath = root && path.join(root, MANIFEST_PATH);
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    throw new Error(`Native manifest not found in ${root ?? copy}.`);
  }
  // Verbatim symlinks may point back to the source app or outside the copy.
  if (!isInside(copy, fs.realpathSync.native(manifestPath)) || !fs.lstatSync(manifestPath).isFile()) {
    throw new Error('Native manifest must be a regular file inside the copied app.');
  }

  if (state === 'absent') {
    fs.unlinkSync(manifestPath);
  } else if (state === 'invalid') {
    fs.writeFileSync(manifestPath, '{"kind":"something-else","schemaVersion":9,"modules":{}}');
  } else {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const sqlite = manifest.modules?.['better-sqlite3'];
    if (typeof sqlite?.native !== 'string' || !sqlite.native) {
      throw new Error('Source manifest must declare a better-sqlite3 native file.');
    }
    const missingNative = `dist/native/missing-${randomUUID()}.node`;
    if (fs.existsSync(path.join(root, missingNative))) {
      throw new Error('Generated missing native path already exists in the copy.');
    }
    sqlite.native = missingNative;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  }
}

function main() {
  const { values: { app, state, out } } = parseArgs({
    options: {
      app: { type: 'string' },
      state: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (!app || path.extname(path.resolve(app)) !== '.app' || !STATES.has(state) || out === '') {
    throw new Error('Usage: make-broken-manifest-copy.mjs --app <path.app> --state absent|invalid|declared-missing [--out <dir>]');
  }

  const source = fs.realpathSync.native(app);
  if (!fs.statSync(source).isDirectory()) throw new Error('Source app must be a directory.');
  const outDir = out === undefined
    ? fs.mkdtempSync(path.join(prepareOutputDir(os.tmpdir(), source), 'broken-native-manifest-'))
    : prepareOutputDir(path.resolve(out), source);
  const copy = path.join(outDir, path.basename(path.resolve(app)));
  // Reserve a fresh destination; an existing copy or destination symlink must fail.
  fs.mkdirSync(copy);
  try {
    fs.cpSync(source, copy, { recursive: true, verbatimSymlinks: true });
    breakManifest(copy, state);
  } catch (error) {
    fs.rmSync(out === undefined ? outDir : copy, { recursive: true, force: true });
    throw error;
  }
  console.log(copy);
  console.log("The copied app's code signature is no longer valid.");
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
