#!/usr/bin/env node
import fs from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import { performance } from 'node:perf_hooks';
import { setTimeout, clearTimeout } from 'node:timers';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { tsImport } from 'tsx/esm/api';
import { digest, selectTests, planVitest, validateReport, summarizeVitestFailures, renderReceipt, extractGateIds, validateGateBudgetCoverage, scaleBudgetPolicy, commandDeadline, budgetFailure, changedInputs, isCi, heavySlotLimit, acquireHeavySlot } from './lib/gates-fast-contract.mjs';
import { runPrivateCheckCached } from './lib/casebank-private-cache.mjs';
import { createOwnedTmp } from './lib/tmp-sandbox.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const started = performance.now();
const policyPath = 'scripts/lib/gates-fast-policy.json';
const { policy, scale: budgetScale, outerMs: shipOuterMs } = scaleBudgetPolicy(JSON.parse(fs.readFileSync(policyPath, 'utf8')), process.env);
const receipt = {
  schemaVersion: 2, receiptId: randomUUID(), repo: null, workorder: null,
  status: 'failed', startedAt: new Date().toISOString(), finishedAt: null,
  headSha: null, treeSha: null, baseSha: null, mergeBaseSha: null,
  policyVersion: policy.version, budgetScale, policyHash: null, lockHash: null, privateInputsHash: null,
  nodeVersion: process.version, packageManager: null,
  signer: { kind: 'unsigned-local', identity: null }, prNumber: null, ci: { status: 'pending', runs: [] },
  queueDurationMs: 0, slot: { kind: 'independent-process', pid: process.pid },
  gates: [], commands: [], selectedFiles: [], report: null,
};
let output = path.join(root, '.reports/gates-fast', `${receipt.receiptId}.json`);
// N-GATES-TMP-SELFCLEAN：登记进 tmp-sandbox，SIGTERM/退出钩子兜底清理，不再只靠脚本末尾的 finally。
const temp = createOwnedTmp('gates-fast-');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 5000 }).trim();
let privateRoot;
let initial;
let activeGate = null;
let hiddenLockNotePrinted = false;

function hashFiles(files) {
  return digest(JSON.stringify(files.sort().map((file) => [file, digest(fs.readFileSync(path.join(root, file)))])));
}
function hashPrivate() {
  const values = [];
  function visit(directory, relative = '') {
    for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = path.posix.join(relative, item.name);
      const full = path.join(directory, item.name);
      if (item.isDirectory()) visit(full, name);
      else if (item.isFile()) values.push([name, digest(fs.readFileSync(full))]);
      else throw new Error(`FAIL: private input is not a regular file/directory: ${name}`);
    }
  }
  visit(privateRoot);
  return digest(JSON.stringify(values));
}
function packageNameFromEntry(entry) {
  const marker = 'node_modules/';
  const index = entry.lastIndexOf(marker);
  return index === -1 ? entry : entry.slice(index + marker.length);
}
function skippableAbsentDependency(info) {
  return Boolean(info.optional || info.os?.length || info.cpu?.length || info.libc?.length);
}
function scanInstalledDependencies(prefix = '') {
  const lock = JSON.parse(fs.readFileSync(path.join(root, prefix, 'package-lock.json'), 'utf8'));
  const nodeModules = path.join(root, prefix, 'node_modules');
  const sharedNodeModules = fs.realpathSync(nodeModules);
  const hiddenLock = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(nodeModules, '.package-lock.json'), 'utf8')); }
    catch { return null; }
  })();
  const pairs = [];
  const missing = [];
  const mismatches = [];
  let hiddenDiffers = false;
  for (const [entry, info] of Object.entries(lock.packages)) {
    if (!entry) continue;
    const hiddenVersion = hiddenLock?.packages?.[entry]?.version;
    if (hiddenLock && hiddenVersion !== info.version && (hiddenVersion !== undefined || !skippableAbsentDependency(info))) hiddenDiffers = true;
    const packageJson = path.join(root, prefix, entry, 'package.json');
    if (!fs.existsSync(packageJson)) {
      if (!skippableAbsentDependency(info)) missing.push({ entry, lockVersion: info.version });
      continue;
    }
    const installedVersion = JSON.parse(fs.readFileSync(packageJson, 'utf8')).version;
    pairs.push(`${prefix ? `${prefix}/` : ''}${packageNameFromEntry(entry)}@${installedVersion}`);
    if (info.version !== installedVersion) mismatches.push({ entry, lockVersion: info.version, installedVersion });
  }
  if (hiddenLock) {
    for (const entry of Object.keys(hiddenLock.packages ?? {})) {
      if (entry && !lock.packages[entry]) hiddenDiffers = true;
    }
  }
  return { pairs: pairs.sort(), missing, mismatches, hiddenDiffers, sharedNodeModules };
}
function dependencyDetail(prefix, state, entry, lockVersion, installedVersion) {
  const location = `${prefix ? `${prefix}/` : ''}${entry}`;
  return `${packageNameFromEntry(entry)} (${location}): lock version ${lockVersion}, installed version ${installedVersion}; shared node_modules at ${state.sharedNodeModules} needs a fresh npm ci in the main tree`;
}
function installedDependencyPairs() {
  const prefixes = ['', ...(receipt.packageChecks?.includes('vercel-api') ? ['vercel-api'] : [])];
  return prefixes.flatMap((prefix) => scanInstalledDependencies(prefix).pairs).sort();
}
function snapshot(frozenBaseSha) {
  if (git('status', '--porcelain', '--untracked-files=all')) throw new Error('FAIL: clean committed HEAD required');
  return {
    headSha: git('rev-parse', 'HEAD'), treeSha: git('rev-parse', 'HEAD^{tree}'),
    // Base carries the run-start SHA in frozen form: the shared ref (origin/main)
    // is never re-resolved here, so a concurrent fetch cannot fail this run.
    baseSha: frozenBaseSha,
    policyHash: hashFiles([policyPath, 'vitest.fast.config.ts', 'vitest.config.ts', 'scripts/gates-fast.mjs', 'scripts/lib/gates-fast-contract.mjs']),
    lockHash: hashFiles(git('ls-files').split('\n').filter((file) => /(^|\/)package-lock\.json$/.test(file))),
    privateInputsHash: hashPrivate(),
    installedHash: digest(JSON.stringify(installedDependencyPairs())),
    regressionsHash: digest(options.regressions ? fs.readFileSync(options.regressions) : JSON.stringify(regressions)),
  };
}
function checkDependencies(prefix = '') {
  const state = scanInstalledDependencies(prefix);
  if (state.missing.length) {
    const missing = state.missing[0];
    throw new Error(`FAIL: installed dependency missing: ${dependencyDetail(prefix, state, missing.entry, missing.lockVersion, 'absent')}`);
  }
  if (state.mismatches.length) {
    const mismatch = state.mismatches[0];
    throw new Error(`FAIL: installed dependency differs from lock: ${dependencyDetail(prefix, state, mismatch.entry, mismatch.lockVersion, mismatch.installedVersion)}`);
  }
  const lock = JSON.parse(fs.readFileSync(path.join(root, prefix, 'package-lock.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, prefix, 'package.json'), 'utf8'));
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const expected = lock.packages[`node_modules/${name}`]?.version;
    const actual = JSON.parse(fs.readFileSync(path.join(root, prefix, 'node_modules', name, 'package.json'), 'utf8')).version;
    if (!expected || expected !== actual) throw new Error(`FAIL: missing/incorrect installed dependency: ${prefix}/${name}`);
  }
  if (state.hiddenDiffers && !hiddenLockNotePrinted) {
    hiddenLockNotePrinted = true;
    console.log(`note: shared node_modules hidden lock was rewritten by another npm run (${state.sharedNodeModules}); gates:fast checks installed package.json versions`);
  }
}
async function command(argv, env = {}) {
  const began = performance.now();
  const record = { argv, startedAt: new Date().toISOString(), exit: null, durationMs: 0 };
  receipt.commands.push(record);
  const now = performance.now();
  const deadline = commandDeadline(policy, activeGate?.id, now - started, activeGate ? now - activeGate.began : 0);
  const watchSrc = activeGate?.id === 'src-typecheck';
  let hasDiagnostic = false;
  const overBudget = () => Object.assign(new Error(budgetFailure(deadline, argv)), { budgetTimeout: true, budgetLimit: deadline.limit, hasDiagnostic });
  if (deadline.remainingMs <= 0) throw overBudget();
  await new Promise((resolve, reject) => {
    const stdio = watchSrc ? ['inherit', 'pipe', 'pipe'] : 'inherit';
    const child = spawn(argv[0], argv.slice(1), { cwd: root, detached: true, stdio, env: { ...process.env, npm_config_offline: 'true', ...env } });
    if (watchSrc) {
      // Non-pretty tsc can emit individual diagnostics without a final count.
      // Keep a bounded overlap per stream for split messages, forwarding bytes unchanged.
      for (const [input, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        let tail = '';
        input.on('data', (chunk) => {
          if (hasDiagnostic) return;
          const text = tail + chunk.toString();
          hasDiagnostic = /\bFound\s+\d+\s+errors?\b|\berror TS\d+:/.test(stripVTControlCharacters(text));
          tail = text.slice(-256);
        });
        input.pipe(output, { end: false });
      }
    }
    let timedOut = false;
    let signalled = false;
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, deadline.remainingMs);
    const interrupted = () => { signalled = true; kill(); };
    // N-GATES-TMP-SELFCLEAN r2：prepend 让本命令的击杀先于 tmp-sandbox 的信号钩子（它在模块
    // 加载时 createOwnedTmp 就注册了，普通 once 只会排在它后面，变成「先删 temp 后杀子进程」）。
    // 必须用非 once 版本：once 包装器触发即自摘，tmp-sandbox 的 handler 会看到 listenerCount<=1
    // 而抢先 process.exit(130)，挤掉 catch/finally 里的 receipt 落盘。无信号的正常路径不受影响。
    process.prependListener('SIGINT', interrupted);
    process.prependListener('SIGTERM', interrupted);
    const cleanup = () => { clearTimeout(timer); process.removeListener('SIGINT', interrupted); process.removeListener('SIGTERM', interrupted); record.durationMs = Math.round(performance.now() - began); };
    child.once('error', (error) => { cleanup(); reject(error); });
    child.once('close', (code, signal) => {
      cleanup(); record.exit = code; record.signal = signal;
      if (signalled) reject(new Error(`FAIL: interrupted by signal in ${argv.join(' ')}`));
      else if (timedOut && (code === 0 || signal === 'SIGKILL')) reject(overBudget());
      else if (code !== 0) reject(new Error(`FAIL: exit ${code} in ${argv.join(' ')}`));
      else resolve();
    });
  });
}
async function typecheck(id, argv, field) {
  try { await command(argv); }
  catch (error) {
    // Only a local gate timeout without a result can hand off to CI.
    if (!(error?.budgetTimeout && error.budgetLimit === 'gate') || error.hasDiagnostic || isCi(process.env)) throw error;
    receipt[field] = { reason: 'local-over-budget', budgetMs: policy.budgetsMs[id] };
    console.log(`gates:fast ${id} 本机超预算，未拿到 error 计数，交 PR CI 全量验证`);
    return 'deferred-to-ci';
  }
}
const heavyGates = new Set(['src-typecheck', 'tests-typecheck', 'package-typechecks', 'vitest']);
async function gate(id, applicable, run) {
  const record = { id, budgetMs: policy.budgetsMs[id], status: applicable ? 'running' : 'not-applicable', reason: applicable ? 'required by policy/PR paths' : 'no matching PR paths', durationMs: 0 };
  receipt.gates.push(record);
  if (!applicable) return;
  if (id === 'vitest' && receipt.vitestDeferred && !receipt.vitestDeferred.localFiles.length) {
    record.status = 'deferred-to-ci';
    record.reason = 'over-cap; full selected test set deferred to PR CI';
    return;
  }
  let release;
  try {
    if (heavyGates.has(id) && receipt.heavySlotLimit !== null) {
      const waiting = performance.now();
      const deadline = Math.min(started + policy.budgetMs, waiting + policy.heavySlotWaitMaxMs);
      const slot = await acquireHeavySlot(id, receipt.heavySlotLimit, deadline);
      record.slotWaitMs = Math.round(performance.now() - waiting);
      if (!slot.release) {
        record.status = 'slot-wait-timeout';
        record.reason = `FAIL: heavy-gate slot wait timeout: ${id}, slots=${receipt.heavySlotLimit}, waited=${record.slotWaitMs}ms, holder pids=${slot.holders.join(',')}`;
        throw new Error(record.reason);
      }
      release = slot.release;
    }
    activeGate = { id, began: performance.now() };
    console.log(`▶ gates:fast ${id}`);
    const outcome = await run();
    record.status = outcome === 'deferred-to-ci' ? 'deferred-to-ci' : 'passed';
    if (outcome === 'deferred-to-ci') record.reason = 'local budget exceeded without an error count; deferred to PR CI';
  }
  catch (error) {
    if (record.status === 'running') record.status = 'failed';
    throw error;
  } finally {
    if (activeGate) record.durationMs = Math.round(performance.now() - activeGate.began);
    activeGate = null;
    record.overBudget = record.durationMs > record.budgetMs;
    release?.();
  }
}
const options = { base: 'origin/main' };
let regressions = [];
try {
  for (let i = 2; i < process.argv.length; i += 2) {
    const key = process.argv[i]; const value = process.argv[i + 1];
    if (!['--base', '--workorder', '--receipt', '--regressions'].includes(key) || !value || value.startsWith('--')) throw new Error(`FAIL: unknown/missing argument ${key}`);
    options[key.slice(2)] = value;
  }
  if (options.receipt) output = path.resolve(options.receipt);
  if (output.startsWith(`${root}${path.sep}`) && !output.startsWith(`${path.join(root, '.reports/gates-fast')}${path.sep}`)) {
    output = path.join(root, '.reports/gates-fast', `${receipt.receiptId}.json`);
    throw new Error('FAIL: receipt must be outside source or under .reports/gates-fast');
  }
  receipt.heavySlotLimit = heavySlotLimit(process.env);
  if (policy.maxFiles !== 16) throw new Error('FAIL: policy requires 16-file maximum');
  if (policy.deferMaxFiles !== 200) throw new Error('FAIL: policy requires 200-file deferral ceiling');
  validateGateBudgetCoverage(policy, extractGateIds(fs.readFileSync(path.join(root, 'scripts/gates-fast.mjs'), 'utf8')), shipOuterMs);
  if (options.regressions) regressions = JSON.parse(fs.readFileSync(options.regressions, 'utf8'));
  await gate('inputs', true, async () => {
    const { resolveAnswerSideRoot } = await tsImport(path.join(root, 'src/host/testing/answerSide.ts'), import.meta.url);
    privateRoot = resolveAnswerSideRoot(root);
    if (!privateRoot) throw new Error('FAIL: private inputs missing');
    // Freeze head/base before anything reads the diff: a commit landing between diff and
    // snapshot must fail the run, never get a receipt bound to a HEAD it was not selected for.
    receipt.headSha = git('rev-parse', 'HEAD^{commit}'); receipt.treeSha = git('rev-parse', 'HEAD^{tree}');
    receipt.baseSha = git('rev-parse', `${options.base}^{commit}`);
    receipt.mergeBaseSha = git('merge-base', receipt.headSha, receipt.baseSha);
    if (receipt.baseSha !== receipt.mergeBaseSha) throw new Error('FAIL: HEAD is behind base; rebase before fast gates');
    // Disabling rename detection deliberately exposes old AND new names.
    const diff = git('diff', '--no-renames', '--name-status', '-z', receipt.baseSha, receipt.headSha).split('\0').filter(Boolean);
    receipt.changedFiles = diff.filter((_value, index) => index % 2 === 1);
    receipt.deletedFiles = receipt.changedFiles.filter((_file, index) => diff[index * 2] === 'D');
    const selected = selectTests(policy, receipt.changedFiles, regressions, receipt.deletedFiles);
    const plan = planVitest(root, selected.files, policy);
    if (plan.mode === 'deferred') {
      receipt.vitestDeferred = { reason: 'over-cap', selected: plan.selected, maxFiles: plan.cap, files: plan.deferredFiles, localFiles: plan.localFiles };
    }
    receipt.selectedFiles = selected.files;
    receipt.matchedRules = selected.matchedRules;
    receipt.manualRegressions = regressions;
    receipt.packageChecks = selected.packages;
    receipt.testsTypecheck = selected.testsTypecheck;
    checkDependencies();
    if (selected.packages.includes('vercel-api')) checkDependencies('vercel-api');
    initial = snapshot(receipt.baseSha);
    if (initial.headSha !== receipt.headSha || initial.treeSha !== receipt.treeSha) throw new Error('FAIL: HEAD moved during test selection; receipt invalid');
    Object.assign(receipt, initial);
    receipt.repo = git('config', '--get', 'remote.origin.url');
    receipt.workorder = options.workorder ?? null;
    receipt.packageManager = { name: 'npm', version: execFileSync('npm', ['--version'], { encoding: 'utf8', timeout: 5000 }).trim() };
  });
  await gate('provider', true, () => command(['bash', 'scripts/check-provider-symmetry.sh', '--quiet']));
  await gate('private', true, async () => {
    try {
      receipt.privateCheck = await runPrivateCheckCached({ root, privateRoot,
        run: () => command([process.execPath, 'scripts/ci/check-casebank-answers.mjs', '--require-private']) });
    } catch (error) {
      receipt.privateCheck = error.privateCheck;
      throw error;
    } finally {
      console.log(`private check: ${receipt.privateCheck.mode} inputHash=${receipt.privateCheck.inputHash.slice(0, 16)}`);
    }
  });
  await gate('src-typecheck', true, () => typecheck('src-typecheck', ['npm', 'run', 'typecheck'], 'srcTypecheckDeferred'));
  await gate('shell', true, () => command([process.execPath, 'scripts/shell-fail-loud-lint.mjs']));
  await gate('no-direct-app-exec', true, () => command([process.execPath, 'scripts/ci/check-no-direct-app-exec.mjs']));
  await gate('shared-host-boundary', true, () => command([process.execPath, 'scripts/ci/shared-host-boundary.mjs']));
  await gate('user-visible-leak', true, () => command([process.execPath, 'scripts/ci/user-visible-leak.mjs']));
  await gate('e2e-spec-routing', true, () => command([process.execPath, 'scripts/ci/check-e2e-spec-routing.mjs']));
  await gate('commit-checks', true, async () => {
    await command(['bash', 'scripts/check-prompt-version-bump.sh', '--base', receipt.baseSha, '--head', receipt.headSha]);
    await command([process.execPath, 'scripts/ci/gitleaks-gate.mjs', '--base', receipt.baseSha, '--head', receipt.headSha, '--trusted-ref', receipt.baseSha]);
    const tsFiles = receipt.changedFiles.filter((file) => /\.tsx?$/.test(file) && fs.existsSync(file));
    for (const file of tsFiles) await command(['bash', 'scripts/check-hardcoded-models.sh', '--file', file]);
    const lintFiles = tsFiles.filter((file) => !file.startsWith('docs/'));
    if (lintFiles.length) await command([process.execPath, 'node_modules/eslint/bin/eslint.js', ...lintFiles]);
  });
  await gate('vitest', true, async () => {
    const localFiles = receipt.vitestDeferred?.localFiles ?? receipt.selectedFiles;
    const manifest = path.join(temp, 'selection.json'); const report = path.join(temp, 'vitest.json');
    fs.writeFileSync(manifest, JSON.stringify({ files: localFiles, maxFiles: policy.maxFiles }));
    try {
      await command([process.execPath, 'node_modules/vitest/vitest.mjs', 'run', '--config', 'vitest.fast.config.ts'], { GATES_FAST_MANIFEST: manifest, GATES_FAST_REPORT: report });
    } catch (error) {
      let failures = [];
      try { failures = summarizeVitestFailures(JSON.parse(fs.readFileSync(report, 'utf8')), root); } catch { /* 报告没写出来时保留原始失败 */ }
      if (!failures.length) throw error;
      throw new Error(`${error instanceof Error ? error.message : String(error)}; failed: ${failures.join(' | ')}`, { cause: error });
    }
    receipt.report = validateReport(localFiles, JSON.parse(fs.readFileSync(report, 'utf8')), root);
  });
  await gate('package-typechecks', receipt.packageChecks.length > 0, async () => {
    for (const pkg of receipt.packageChecks) await command(['npm', '--prefix', pkg, 'run', 'typecheck']);
  });
  await gate('tests-typecheck', receipt.testsTypecheck, () =>
    typecheck('tests-typecheck', [process.execPath, 'scripts/tsc-tests-ratchet.mjs'], 'testsTypecheckDeferred'));
  const drift = changedInputs(initial, snapshot(receipt.baseSha));
  if (drift.length) throw new Error(`FAIL: inputs changed during gates:fast; receipt invalid (${drift.join(', ')})`);
  if (performance.now() - started > policy.budgetMs) throw new Error(`FAIL: total budget ${policy.budgetMs}ms exhausted`);
  receipt.status = 'passed';
} catch (error) {
  receipt.error = error instanceof Error ? error.message : String(error);
  process.exitCode = 1;
} finally {
  for (const id of Object.keys(policy.budgetsMs)) {
    if (!receipt.gates.some((gate) => gate.id === id)) receipt.gates.push({ id, status: 'not-run', reason: 'earlier gate failed', durationMs: 0, budgetMs: policy.budgetsMs[id] });
  }
  for (const record of receipt.gates) {
    if (heavyGates.has(record.id)) record.slotWaitMs ??= 0;
  }
  receipt.finishedAt = new Date().toISOString();
  receipt.durationMs = Math.round(performance.now() - started);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(receipt, null, 2)}\n`);
  // Render only from the persisted receipt, including failures. No success grep contract.
  for (const line of renderReceipt(JSON.parse(fs.readFileSync(output, 'utf8')))) console.log(line);
  console.log(`Receipt: ${output}`);
  fs.rmSync(temp, { recursive: true, force: true });
}
