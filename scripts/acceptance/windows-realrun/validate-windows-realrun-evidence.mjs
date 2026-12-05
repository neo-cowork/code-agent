#!/usr/bin/env node
import path from 'node:path';
import { validateEvidenceBundle } from './contract.mjs';

function requireArgValue(flag, value) {
  if (typeof value !== 'string' || !value.trim() || value.startsWith('--')) {
    throw new Error(`${flag} requires a non-empty value`);
  }
  return value;
}

function parseArgs(argv) {
  let dir = '';
  let expectedSha = '';
  let expectedInstallerSha256 = '';
  let expectedScenario = '';
  let allowDiagnosticFailure = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dir') {
      dir = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else if (arg === '--expected-sha') {
      expectedSha = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else if (arg === '--expected-installer-sha256') {
      expectedInstallerSha256 = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else if (arg === '--expected-scenario') {
      expectedScenario = requireArgValue(arg, argv[i + 1]);
      i += 1;
    } else if (arg === '--allow-diagnostic-failure') {
      allowDiagnosticFailure = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!dir.trim()) {
    throw new Error(
      'Usage: validate-windows-realrun-evidence.mjs --dir <evidenceDir> [--expected-sha <sha>] [--expected-installer-sha256 <sha256>] [--expected-scenario <id>] [--allow-diagnostic-failure]',
    );
  }
  return {
    dir: path.resolve(dir),
    expectedSha: expectedSha || undefined,
    expectedInstallerSha256: expectedInstallerSha256 || undefined,
    expectedScenario: expectedScenario || undefined,
    allowDiagnosticFailure,
  };
}

try {
  const opts = parseArgs(process.argv.slice(2));
  const check = await validateEvidenceBundle(opts.dir, opts);
  if (!check.ok) {
    console.error('[windows-realrun-evidence] FAILED');
    for (const err of check.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log('[windows-realrun-evidence] PASS');
  console.log(JSON.stringify({
    ok: true,
    key: check.result.key,
    status: check.result.status,
    scenario: check.result.scenario,
    steps: Array.isArray(check.result.steps) ? check.result.steps.map((s) => s.id) : [],
  }, null, 2));
} catch (error) {
  console.error(`[windows-realrun-evidence] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
