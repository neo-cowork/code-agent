#!/usr/bin/env node
// --check [--allow-stale] | --tighten | --migrate --kind KIND --baseline PATH
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { migrateShards } from './lib/cjk-baseline-shards.mjs';

const scripts = ['host-user-copy-cjk-ratchet.mjs', 'renderer-cjk-expanded-ratchet.mjs', '../check-copy.mjs'];

function runAll(repoRoot, flags) {
  let failed = false;
  for (const script of scripts) {
    const result = spawnSync(process.execPath, [
      path.resolve(import.meta.dirname, script), '--repo-root', repoRoot, ...flags,
    ], { stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) failed = true;
  }
  if (failed) throw new Error('CJK baseline checks failed');
}

function main() {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' }, tighten: { type: 'boolean' }, migrate: { type: 'boolean' },
      'allow-stale': { type: 'boolean' }, 'repo-root': { type: 'string' },
      kind: { type: 'string' }, baseline: { type: 'string' },
    },
  });
  if ([values.check, values.tighten, values.migrate].filter(Boolean).length !== 1 ||
      (values['allow-stale'] && !values.check) || (!values.migrate && (values.kind || values.baseline))) {
    throw new Error('Use --check [--allow-stale], --tighten or --migrate --kind KIND --baseline PATH');
  }
  if (values.migrate) {
    if (!values.kind || !values.baseline) throw new Error('--migrate requires --kind and --baseline');
    return migrateShards(values.kind, path.resolve(values['repo-root'] ?? '.', values.baseline));
  }

  const repoRoot = path.resolve(values['repo-root'] ?? path.join(import.meta.dirname, '../..'));
  // Preflight all domains before the first write. Each updater checks again
  // against its own scan and the Git base before pruning any entries.
  runAll(repoRoot, values.tighten || values['allow-stale'] ? ['--allow-stale'] : []);
  if (values.tighten) runAll(repoRoot, ['--update-baseline']);
}

try {
  main();
} catch (error) {
  console.error('[cjk-baselines] ' + error.message);
  process.exitCode = 1;
}
