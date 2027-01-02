import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import policy from '../../scripts/lib/gates-fast-policy.json';

const root = path.resolve(__dirname, '../..');
const tinyPackage = 'fixture-tiny';
const tinyLockVersion = '1.0.0';
const tinyHiddenRewriteVersion = '2.0.0';

type SharedDependencyOptions = {
  rewriteHiddenBeforeRun?: boolean;
  rewriteHiddenDuringRun?: boolean;
  installedVersion?: string;
};

function hiddenLockSource(version: string) {
  return `${JSON.stringify({
    name: 'fixture-worktree', version: '0.0.0', lockfileVersion: 3, requires: true,
    packages: {
      [`node_modules/${tinyPackage}`]: {
        version,
        resolved: `https://example.invalid/${tinyPackage}/-/${tinyPackage}-${version}.tgz`,
        integrity: 'sha512-fixture',
      },
    },
  }, null, 2)}\n`;
}

function gitLockSource() {
  return `${JSON.stringify({
    name: 'fixture-worktree', version: '0.0.0', lockfileVersion: 3, requires: true,
    packages: {
      '': { name: 'fixture-worktree', version: '0.0.0', dependencies: { [tinyPackage]: tinyLockVersion } },
      [`node_modules/${tinyPackage}`]: {
        version: tinyLockVersion,
        resolved: `https://example.invalid/${tinyPackage}/-/${tinyPackage}-${tinyLockVersion}.tgz`,
        integrity: 'sha512-fixture',
      },
    },
  }, null, 2)}\n`;
}

function writeHiddenLock(sharedNodeModules: string, version: string) {
  fs.writeFileSync(path.join(sharedNodeModules, '.package-lock.json'), hiddenLockSource(version));
}

function writeInstalledTinyPackage(sharedNodeModules: string, version: string) {
  const directory = path.join(sharedNodeModules, tinyPackage);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'package.json'), `${JSON.stringify({ name: tinyPackage, version }, null, 2)}\n`);
  fs.writeFileSync(path.join(directory, 'index.js'), 'module.exports = true;\n');
}

function createSharedNodeModules(sharedNodeModules: string, installedVersion: string) {
  fs.mkdirSync(sharedNodeModules, { recursive: true });
  const sourceNodeModules = fs.realpathSync(path.join(root, 'node_modules'));
  for (const item of fs.readdirSync(sourceNodeModules)) {
    if (item !== '.package-lock.json') fs.symlinkSync(path.join(sourceNodeModules, item), path.join(sharedNodeModules, item));
  }
  writeInstalledTinyPackage(sharedNodeModules, installedVersion);
  writeHiddenLock(sharedNodeModules, tinyLockVersion);
}

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

type FixtureOptions = {
  src?: string;
  srcBudgetMs?: number;
  ratchet?: string;
  ttBudgetMs?: number;
  env?: Record<string, string>;
  sharedDependency?: SharedDependencyOptions;
  holdMs?: number;
  waitMs?: number;
  slotContent?: string;
};

// Run the unchanged production runner in a committed fixture repository. The
// other gates are tiny passing commands; Git, selection, receipts and Vitest
// (including its manifest/config/report checks) execute for real.
function runFixture(count: number, failing = false, dirOf: (index: number) => string = () => 'tests/unit', opts: FixtureOptions = {}) {
  const baseDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fast-runner-contract-')));
  const slots = path.join(baseDir, 'slots');
  const slot = path.join(slots, 'slot-0.json');
  let holder: ReturnType<typeof spawn> | undefined;
  const dir = path.join(baseDir, 'worktree-a');
  fs.mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (name: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  };
  try {
    for (const name of [
      'scripts/gates-fast.mjs', 'scripts/lib/gates-fast-contract.mjs',
      'scripts/lib/casebank-private-cache.mjs', 'scripts/lib/tmp-sandbox.mjs',
      'src/host/testing/answerSide.ts', 'vitest.fast.config.ts',
    ]) write(name, fs.readFileSync(path.join(root, name), 'utf8'));
    const sharedDependency = opts.sharedDependency;
    const sharedNodeModules = path.join(baseDir, 'shared-node_modules');
    if (sharedDependency) {
      createSharedNodeModules(sharedNodeModules, sharedDependency.installedVersion ?? tinyLockVersion);
      fs.symlinkSync(sharedNodeModules, path.join(dir, 'node_modules'), 'dir');
    } else {
      fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    }
    write('.gitignore', 'node_modules\n.reports/\n');
    const manifest = {
      type: 'module',
      scripts: { typecheck: 'node -e "process.exit(0)"' },
      ...(sharedDependency ? { dependencies: { [tinyPackage]: tinyLockVersion } } : {}),
    };
    if (opts.src) write('src-check.mjs', opts.src);
    write('package.json', JSON.stringify(opts.src ? { ...manifest, scripts: { typecheck: 'node src-check.mjs' } } : manifest));
    write('packages/fixture/package.json', JSON.stringify(manifest));
    write('package-lock.json', sharedDependency ? gitLockSource() : `${JSON.stringify({ packages: {} })}\n`);
    write('private/input.json', '{}');
    write('vitest.config.ts', "export default { test: { environment: 'node' } };\n");
    for (const name of ['check-provider-symmetry.sh', 'check-prompt-version-bump.sh', 'check-hardcoded-models.sh']) {
      write(`scripts/${name}`, 'exit 0\n');
    }
    if (sharedDependency?.rewriteHiddenDuringRun) {
      write('scripts/check-provider-symmetry.sh', `cat > ${shellQuote(path.join(sharedNodeModules, '.package-lock.json'))} <<'EOF'\n${hiddenLockSource(tinyHiddenRewriteVersion)}EOF\necho hidden-lock-rewritten-during-run\nexit 0\n`);
    }
    for (const name of ['shell-fail-loud-lint.mjs', 'tsc-tests-ratchet.mjs', 'ci/check-casebank-answers.mjs', 'ci/shared-host-boundary.mjs', 'ci/user-visible-leak.mjs', 'ci/check-no-direct-app-exec.mjs', 'ci/gitleaks-gate.mjs', 'ci/check-e2e-spec-routing.mjs']) {
      write(`scripts/${name}`, name === 'tsc-tests-ratchet.mjs' && opts.ratchet ? opts.ratchet : 'process.exit(0);\n');
    }
    // Start the short hold at the last command before src, independent of Git/npm startup.
    if (opts.holdMs === 1500) {
      write('scripts/ci/check-casebank-answers.mjs', "import fs from 'node:fs'; fs.writeFileSync(process.env.GATES_FAST_SLOT_DIR + '/ready', '');");
    }
    // commit-checks runs ESLint too, using a fixture config without repo rules.
    write('eslint.config.js', 'export default [{ files: ["tests/**/*.ts"] }];\n');
    const files = Array.from({ length: count }, (_, index) => `${dirOf(index)}/selected${String(index).padStart(3, '0')}.test.ts`);
    for (const file of files) write(file, "import { test, expect } from 'vitest'; test('selected test', () => expect(1).toBe(1));\n");
    write('scripts/lib/gates-fast-policy.json', JSON.stringify({
      ...policy, heavySlotWaitMaxMs: opts.waitMs ?? policy.heavySlotWaitMaxMs,
      budgetsMs: { ...policy.budgetsMs, ...(opts.srcBudgetMs ? { 'src-typecheck': opts.srcBudgetMs } : {}), ...(opts.ttBudgetMs ? { 'tests-typecheck': opts.ttBudgetMs } : {}) }, baseline: files, rules: [], packages: ['packages/fixture'],
      sharedPackageInputs: ['tests/**'], testsTypecheckInputs: ['tests/**'],
    }));
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'core.hooksPath', '/dev/null'); git('remote', 'add', 'origin', 'https://example.invalid/fixture.git');
    git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
    write(files[0], `import { test, expect } from 'vitest'; test('selected test', () => expect(1).toBe(${failing ? 2 : 1}));\n// changed\n`);
    git('add', '.'); git('commit', '-qm', 'selected change');
    if (sharedDependency) {
      const worktreeB = path.join(baseDir, 'worktree-b');
      git('worktree', 'add', '--detach', worktreeB, 'HEAD');
      fs.rmSync(path.join(worktreeB, 'node_modules'), { recursive: true, force: true });
      fs.symlinkSync(sharedNodeModules, path.join(worktreeB, 'node_modules'), 'dir');
      if (sharedDependency.rewriteHiddenBeforeRun) writeHiddenLock(sharedNodeModules, tinyHiddenRewriteVersion);
    }
    fs.mkdirSync(slots);
    if (opts.holdMs) {
      const timer = opts.holdMs === 1500 ? `
        const fs = require('node:fs');
        const poll = setInterval(() => {
          if (!fs.existsSync(process.argv[1] + '/ready')) return;
          clearInterval(poll);
          setTimeout(() => fs.unlinkSync(process.argv[1] + '/slot-0.json'), 1500);
        }, 10);
      ` : 'setTimeout(() => {}, 60000)';
      holder = spawn(process.execPath, ['-e', timer, slots], { stdio: 'ignore' });
      fs.writeFileSync(slot, JSON.stringify({ pid: holder.pid }));
    }
    if (opts.slotContent) fs.writeFileSync(slot, opts.slotContent);
    const result = spawnSync(process.execPath, ['scripts/gates-fast.mjs', '--base', base, '--receipt', '.reports/gates-fast/result.json'], {
      cwd: dir, encoding: 'utf8', timeout: 60000,
      env: { ...process.env, NEO_EVAL_ANSWERS_DIR: path.join(dir, 'private'), GATES_FAST_CACHE_DIR: path.join(dir, '.reports/cache'), GATES_FAST_BUDGET_SCALE: '1', SHIP_FASTGATE_TIMEOUT_S: '180', CI: '', GATES_FAST_HEAVY_SLOTS: '1', ...opts.env, GATES_FAST_SLOT_DIR: slots },
    });
    expect(result.error).toBeUndefined();
    const receipt = JSON.parse(fs.readFileSync(path.join(dir, '.reports/gates-fast/result.json'), 'utf8'));
    expect(receipt.headSha).toBe(git('rev-parse', 'HEAD'));
    expect(receipt.treeSha).toBe(git('rev-parse', 'HEAD^{tree}'));
    expect(git('status', '--porcelain')).toBe('');
    const srcGate = receipt.gates.find((g: { id: string }) => g.id === 'src-typecheck');
    const slotContent = fs.existsSync(slot) ? fs.readFileSync(slot, 'utf8') : undefined;
    return { result, receipt, files, sharedNodeModules, srcGate, slotContent, slotFiles: fs.readdirSync(slots), holderPid: holder?.pid };
  } finally {
    holder?.kill('SIGKILL');
    fs.rmSync(baseDir, { recursive: true, force: true });
  }
}

describe('heavy gate slots', () => {
  const observe = `
    import fs from 'node:fs';
    const file = process.env.GATES_FAST_SLOT_DIR + '/slot-0.json';
    const owner = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (owner.cwd !== process.cwd() || !owner.startedAt) process.exit(2);
    console.log('observed slot', owner.gate, owner.pid);
  `;

  it('① waits outside the src budget', () => {
    const { result, receipt, srcGate } = runFixture(17, false, undefined, {
      holdMs: 1500, srcBudgetMs: 1500, src: 'setTimeout(() => {}, 300);',
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.heavySlotLimit).toBe(1);
    expect(srcGate.slotWaitMs).toBeGreaterThanOrEqual(1000);
    expect(srcGate.durationMs).toBeLessThan(1500);
    expect(srcGate).toMatchObject({ status: 'passed', overBudget: false });
    expect(receipt.gates.find((g: { id: string }) => g.id === 'vitest').slotWaitMs).toBe(0);
  });

  it('② replaces a SIGKILLed holder immediately with the runner pid', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    expect(await exited).toEqual([null, 'SIGKILL']);
    const { result, srcGate, slotFiles } = runFixture(17, false, undefined, {
      slotContent: JSON.stringify({ pid: child.pid }), src: observe,
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(srcGate.slotWaitMs).toBeLessThan(1000);
    expect(result.stdout).toContain(`observed slot src-typecheck ${result.pid}`);
    expect(slotFiles).not.toContain('slot-0.json');
  });

  it('reclaims malformed slots and preserves a replacement owner on release', () => {
    const replacement = JSON.stringify({ pid: process.pid });
    const { result, slotContent } = runFixture(1, false, undefined, {
      slotContent: '{', src: observe + `fs.writeFileSync(file, '${replacement}'); process.exit(1);`,
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`observed slot src-typecheck ${result.pid}`);
    expect(slotContent).toBe(replacement);
  });

  it('③ reports slot wait timeout with live holder', () => {
    const { result, receipt, srcGate, holderPid } = runFixture(17, false, undefined, {
      holdMs: 60000, waitMs: 1000,
    });
    expect(result.status).toBe(1);
    expect(srcGate).toMatchObject({ status: 'slot-wait-timeout', durationMs: 0, overBudget: false });
    expect(srcGate.slotWaitMs).toBeGreaterThanOrEqual(1000);
    expect(receipt.error).toBe(`FAIL: heavy-gate slot wait timeout: src-typecheck, slots=1, waited=${srcGate.slotWaitMs}ms, holder pids=${holderPid}`);
    expect(result.stdout).toContain(receipt.error);
    expect(receipt.srcTypecheckDeferred).toBeUndefined();
  });

  it('④ bypasses all slot files on CI with a live holder', () => {
    const { result, receipt, srcGate, holderPid, slotContent, slotFiles } = runFixture(1, false, undefined, {
      holdMs: 60000, waitMs: 1000, env: { CI: 'true' },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.heavySlotLimit).toBeNull();
    expect(srcGate.slotWaitMs).toBe(0);
    expect(slotFiles).toEqual(['slot-0.json']);
    expect(slotContent).toBe(JSON.stringify({ pid: holderPid }));
  });

  it.each(['0', 'abc'])('⑤ rejects invalid slot count %s', (value) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-slot-invalid-'));
    try {
      const result = spawnSync(process.execPath, ['scripts/gates-fast.mjs', '--receipt', path.join(dir, 'receipt.json')], {
        cwd: root, encoding: 'utf8',
        env: { ...process.env, CI: '', GATES_FAST_SLOT_DIR: dir, GATES_FAST_HEAVY_SLOTS: value, GATES_FAST_BUDGET_SCALE: '1', SHIP_FASTGATE_TIMEOUT_S: '180' },
      });
      expect(result.status).toBe(1);
      expect(result.stdout).toContain(`FAIL: GATES_FAST_HEAVY_SLOTS must be a positive integer, got "${value}"`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('fast gate runner deferral', () => {
  it('17 files: inputs passes, only vitest defers, full receipt persists and exit is zero', () => {
    const { result, receipt, files } = runFixture(17);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.status).toBe('passed');
    expect(receipt.selectedFiles).toEqual(files);
    expect(receipt.vitestDeferred).toEqual({ reason: 'over-cap', selected: 17, maxFiles: 16, files, localFiles: [] });
    expect(receipt.gates).toHaveLength(Object.keys(policy.budgetsMs).length);
    for (const gate of receipt.gates) expect(gate.status, gate.id).toBe(gate.id === 'vitest' ? 'deferred-to-ci' : 'passed');
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'vitest').durationMs).toBe(0);
    expect(receipt.commands.some((command: { argv: string[] }) => command.argv.includes('node_modules/vitest/vitest.mjs'))).toBe(false);
    expect(receipt.report).toBeNull();
    expect(result.stdout).toContain('gates:fast vitest deferred to PR CI: selected 17 files > 16');
    expect(receipt.ci.status).toBe('pending');
  }, 30000);

  const hang = "setTimeout(() => {}, 60000);\n";
  const over = "console.error('[tsc-tests-ratchet] ✗ 超基线 3 处'); process.exit(1);\n";
  it('⑥ src local timeout defers with the scaled gate budget', () => {
    const { result, receipt } = runFixture(17, false, undefined, {
      src: hang, srcBudgetMs: 750, env: { GATES_FAST_BUDGET_SCALE: '2', SHIP_FASTGATE_TIMEOUT_S: '360' },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.gates.find((g: { id: string }) => g.id === 'src-typecheck').status).toBe('deferred-to-ci');
    expect(receipt.srcTypecheckDeferred).toEqual({ reason: 'local-over-budget', budgetMs: 1500 });
    expect(result.stdout).toContain('gates:fast src-typecheck 本机超预算（1500ms），交 PR CI');
  }, 30000);

  it('⑥ src error count fails locally', () => {
    const { result, receipt } = runFixture(1, false, undefined, { src: "console.error('Found 3 errors'); process.exit(1);" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Found 3 errors');
    expect(receipt.gates.find((g: { id: string }) => g.id === 'src-typecheck').status).toBe('failed');
    expect(receipt.srcTypecheckDeferred).toBeUndefined();
  }, 30000);

  it.each([
    ['stderr error count', 'stderr', "console.error('Found 3 errors');", 'Found 3 errors'],
    ['split stdout error count', 'stdout', "process.stdout.write('Found 1 '); setTimeout(() => process.stdout.write('error.'), 50);", 'Found 1 error.'],
    ['stdout compiler diagnostic', 'stdout', "console.log('src/a.ts(1,1): error TS2322: incompatible');", 'error TS2322'],
  ])('⑥ src timeout after diagnostic on %s fails locally', (_label, stream, script, diagnostic) => {
    const { result, receipt, srcGate } = runFixture(1, false, undefined, { src: script + hang, srcBudgetMs: 1500 });
    expect(stream === 'stdout' ? result.stdout : result.stderr).toContain(diagnostic);
    expect(srcGate.status).toBe('failed');
    expect(result.status).toBe(1);
    expect(receipt.error).toContain('gate budget 1500ms exceeded');
    expect(receipt.srcTypecheckDeferred).toBeUndefined();
  }, 30000);

  it('⑥ src CI timeout fails', () => {
    const { result, receipt } = runFixture(1, false, undefined, { src: hang, srcBudgetMs: 1500, env: { CI: 'true' } });
    expect(result.status).toBe(1);
    expect(receipt.error).toContain('gate budget');
    expect(receipt.gates.find((g: { id: string }) => g.id === 'src-typecheck').status).toBe('failed');
    expect(receipt.srcTypecheckDeferred).toBeUndefined();
  }, 30000);

  it('tests-typecheck over local budget with no error count: deferred-to-ci, exit zero, receipt says so', () => {
    const { result, receipt } = runFixture(1, false, () => 'tests/unit', { ratchet: hang, ttBudgetMs: 1500 });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.status).toBe('passed');
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'tests-typecheck')).toMatchObject({ status: 'deferred-to-ci' });
    expect(receipt.testsTypecheckDeferred).toMatchObject({ reason: 'local-over-budget', budgetMs: 1500 });
    expect(result.stdout).toContain('交 PR CI');
  }, 30000);

  it('tests-typecheck with new errors over baseline: failed, not deferred', () => {
    const { result, receipt } = runFixture(1, false, () => 'tests/unit', { ratchet: over, ttBudgetMs: 1500 });
    expect(result.status).toBe(1);
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'tests-typecheck').status).toBe('failed');
    expect(receipt.testsTypecheckDeferred).toBeUndefined();
  }, 30000);

  it('tests-typecheck over budget under CI=true: failed, deferral not allowed', () => {
    const { result, receipt } = runFixture(1, false, () => 'tests/unit', { ratchet: hang, ttBudgetMs: 1500, env: { CI: 'true' } });
    expect(result.status).toBe(1);
    expect(receipt.error).toContain('gate budget 1500ms exceeded');
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'tests-typecheck').status).toBe('failed');
  }, 30000);

  it('18 mixed files: only the 3 tests/wrappers files run locally, the 15 CI-covered ones defer', () => {
    const { result, receipt, files } = runFixture(18, false, (index) => (index < 3 ? 'tests/wrappers' : 'tests/unit'));
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.vitestDeferred).toEqual({ reason: 'over-cap', selected: 18, maxFiles: 16, files: files.slice(3), localFiles: files.slice(0, 3) });
    expect(receipt.vitestDeferred.files.length + receipt.vitestDeferred.localFiles.length).toBe(receipt.vitestDeferred.selected);
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'vitest').status).toBe('passed');
    expect(receipt.report).toMatchObject({ files: 3, tests: 3, passed: 3 });
    expect(result.stdout).toContain('gates:fast vitest deferred to PR CI: selected 18 files > 16');
  }, 30000);

  it('17 files that PR CI does not run (tests/wrappers): rejected, never deferred', () => {
    const { result, receipt } = runFixture(17, false, () => 'tests/wrappers');
    expect(result.status).toBe(1);
    expect(receipt.error).toContain('FAIL: selected 17 files; allowed 1..16/200');
    expect(receipt.gates[0]).toMatchObject({ id: 'inputs', status: 'failed' });
    expect(receipt.vitestDeferred).toBeUndefined();
    expect(receipt.commands).toEqual([]);
  }, 30000);

  it('16 files: executes the exact full selection through real Vitest', () => {
    const { result, receipt, files } = runFixture(16);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.vitestDeferred).toBeUndefined();
    expect(receipt.selectedFiles).toEqual(files);
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'vitest').status).toBe('passed');
    expect(receipt.report).toMatchObject({ files: 16, tests: 16, passed: 16 });
    expect(result.stdout).not.toContain('vitest deferred');
  }, 30000);

  it('201 files: inputs fails with the existing hard-limit message', () => {
    const { result, receipt } = runFixture(201);
    expect(result.status).toBe(1);
    expect(receipt.error).toBe('FAIL: selected 201 files; allowed 1..200; never truncate');
    expect(receipt.gates[0]).toMatchObject({ id: 'inputs', status: 'failed' });
    expect(receipt.vitestDeferred).toBeUndefined();
    expect(receipt.commands).toEqual([]);
  }, 30000);

  it('a real failing test in a 16-file selection still fails vitest and the process', () => {
    const { result, receipt } = runFixture(16, true);
    expect(result.status).toBe(1);
    expect(receipt.status).toBe('failed');
    expect(receipt.vitestDeferred).toBeUndefined();
    expect(receipt.gates.find((gate: { id: string }) => gate.id === 'vitest').status).toBe('failed');
    expect(receipt.error).toContain('FAIL: exit 1');
    expect(receipt.error).toContain('selected000.test.ts::selected test: AssertionError: expected 1 to be 2');
  }, 30000);

  it('shared hidden lock rewritten before the run: fixture worktree stays green and prints the rewrite note', () => {
    const { result, receipt } = runFixture(1, false, () => 'tests/unit', { sharedDependency: { rewriteHiddenBeforeRun: true } });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.status).toBe('passed');
    expect(result.stdout).toContain('note: shared node_modules hidden lock was rewritten by another npm run');
    expect(result.stdout.match(/note: shared node_modules hidden lock/g)).toHaveLength(1);
    expect(result.stdout).toContain('✓ gates:fast passed required local preflight');
  }, 30000);

  it('shared hidden lock rewritten during the run: fixture worktree stays green without inputs drift', () => {
    const { result, receipt } = runFixture(1, false, () => 'tests/unit', { sharedDependency: { rewriteHiddenDuringRun: true } });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(receipt.status).toBe('passed');
    expect(result.stdout).toContain('hidden-lock-rewritten-during-run');
    expect(result.stdout).not.toContain('inputs changed during gates:fast');
  }, 30000);

  it('installed package version differs from the lock: fixture worktree fails with package, versions and npm ci hint', () => {
    const installedVersion = '0.9.0';
    const { result, receipt, sharedNodeModules } = runFixture(1, false, () => 'tests/unit', { sharedDependency: { installedVersion } });
    expect(result.status).toBe(1);
    expect(receipt.status).toBe('failed');
    expect(receipt.error).toContain('FAIL: installed dependency differs from lock: fixture-tiny');
    expect(receipt.error).toContain(`lock version ${tinyLockVersion}`);
    expect(receipt.error).toContain(`installed version ${installedVersion}`);
    expect(receipt.error).toContain(`shared node_modules at ${sharedNodeModules} needs a fresh npm ci in the main tree`);
    expect(result.stdout).toContain('✗ gates:fast FAILED: FAIL: installed dependency differs from lock: fixture-tiny');
  }, 30000);
});
