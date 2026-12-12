import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { minimatch } from 'minimatch';

// These tests need explicit native/desktop execution or are deliberately broken
// benchmark fixtures. Keep the main Vitest exclusion boundary in the fast gate.
const excludedTests = ['**/node_modules/**', '**/graphStore.test.ts', '**/e2e/claude-e2e/fixtures/**', '**/tests/smoke/**'];
function assertFastExecutable(file) {
  if (excludedTests.some((pattern) => minimatch(file, pattern, { dot: true }))) {
    throw new Error(`FAIL: test path is excluded from fast execution: ${file}`);
  }
}

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function assertExactFiles(expected, actual, phase) {
  const sorted = (files) => [...files].sort();
  if (!expected.length || !actual.length || new Set(actual).size !== actual.length
      || JSON.stringify(sorted(expected)) !== JSON.stringify(sorted(actual))) {
    throw new Error(`FAIL: ${phase} file set != policy list; expected=${JSON.stringify(sorted(expected))} actual=${JSON.stringify(sorted(actual))}`);
  }
}

export function validateFiles(root, files, maxFiles) {
  if (!files.length || files.length > maxFiles) throw new Error(`FAIL: selected ${files.length} files; allowed 1..${maxFiles}; never truncate`);
  for (const file of files) {
    if (typeof file !== 'string' || !/^(tests|src)\/.*\.test\.tsx?$/.test(file)
        || /[\\*?[\]{}!\n\r]/.test(file) || file.split('/').includes('..')) {
      throw new Error(`FAIL: not an exact repository test path: ${file}`);
    }
    assertFastExecutable(file);
    let target;
    try { target = fs.realpathSync(path.join(root, file)); }
    catch (error) { throw new Error(`FAIL: selected test missing or unreadable: ${file}`, { cause: error }); }
    if (!target.startsWith(`${fs.realpathSync(root)}${path.sep}`) || !fs.statSync(target).isFile()) {
      throw new Error(`FAIL: test outside repository: ${file}`);
    }
    assertFastExecutable(path.relative(fs.realpathSync(root), target).split(path.sep).join('/'));
  }
}

// Plans the vitest gate. <= maxFiles: everything runs locally. Above that, only files PR CI
// really runs (covered prefix, not in the exclude list) may be deferred; the rest stay local.
export function planVitest(root, files, policy) {
  const { maxFiles, deferMaxFiles } = policy;
  if (files.length <= maxFiles) {
    validateFiles(root, files, maxFiles);
    return { mode: 'all-local', selected: files.length, cap: maxFiles, localFiles: [...files], deferredFiles: [] };
  }
  validateFiles(root, files, deferMaxFiles);
  const deferred = (file) => policy.ciCoveredPrefixes.some((prefix) => file.startsWith(prefix)) && !policy.ciNotRunExact.includes(file);
  const deferredFiles = files.filter(deferred);
  const localFiles = files.filter((file) => !deferred(file));
  if (localFiles.length > maxFiles) {
    throw new Error(`FAIL: selected ${files.length} files; allowed 1..${maxFiles}/${deferMaxFiles}; ${localFiles.length} not covered by PR CI must run locally; never truncate`);
  }
  return { mode: 'deferred', selected: files.length, cap: maxFiles, localFiles, deferredFiles };
}

export function selectTests(policy, changed, regressions = [], deletedFiles = []) {
  const deleted = new Set(deletedFiles);
  const files = new Set(policy.baseline);
  const covered = new Set();
  const matchedRules = [];
  const matches = (file, patterns) => patterns.some((pattern) => minimatch(file, pattern, { dot: true }));
  for (const rule of policy.rules) {
    const hits = changed.filter((file) => matches(file, rule.paths));
    if (hits.length) {
      matchedRules.push(rule.id);
      hits.forEach((file) => covered.add(file));
      rule.files.forEach((file) => files.add(file));
    }
  }
  for (const entry of regressions) {
    if (!entry.reason?.trim() || !entry.files?.length || entry.files.length > 3 || !entry.paths?.length) {
      throw new Error('FAIL: manual regression needs reason, 1..3 exact files and changed paths');
    }
    for (const file of entry.paths) {
      if (!changed.includes(file)) throw new Error(`FAIL: manual regression path absent from PR: ${file}`);
      covered.add(file);
    }
    entry.files.forEach((file) => files.add(file));
  }
  for (const file of changed) {
    if (/\.test\.tsx?$/.test(file)) {
      // Keep old names above for policy matching; only Git-confirmed deletions
      // are omitted. An unexpectedly missing added/modified test still fails.
      if (!deleted.has(file)) files.add(file);
      covered.add(file);
    }
    // Documentation is the sole explicit non-code classification.
    if (/\.md$/.test(file)) covered.add(file);
  }
  const unknown = changed.filter((file) => !covered.has(file));
  if (unknown.length) throw new Error(`FAIL: unregistered PR paths need --regressions <json> with semantic reason: ${unknown.join(', ')}`);
  return {
    files: [...files].sort(), matchedRules,
    packages: policy.packages.filter((pkg) => changed.some((file) => file.startsWith(`${pkg}/`) || matches(file, policy.sharedPackageInputs))),
    testsTypecheck: changed.some((file) => matches(file, policy.testsTypecheckInputs)),
  };
}

export function validateReport(expected, report, root) {
  assertExactFiles(expected, report.testResults.map((result) => path.relative(root, result.name).split(path.sep).join('/')), 'reported');
  if (!report.success || report.numFailedTests || report.numFailedTestSuites || report.numRuntimeErrorTestSuites
      || report.unhandledErrors?.length || !report.numTotalTests
      || report.testResults.some((result) => result.status !== 'passed' || !result.assertionResults.length
        || result.assertionResults.some((test) => test.status !== 'passed'))) {
    throw new Error('FAIL: Vitest report has failed, skipped, empty tests or unhandled errors');
  }
  return { files: expected.length, tests: report.numTotalTests, passed: report.numPassedTests, hash: digest(JSON.stringify(report)) };
}

/**
 * FB-409：vitest 红时从 json 报告摘出失败用例（文件::用例: 首行信息），供 FAIL 行与回执 error 直接定位。
 * 报告缺失或读不了返回 []，不掩盖原始失败。
 */
export function summarizeVitestFailures(report, root, limit = 3) {
  const lines = [];
  for (const result of report?.testResults ?? []) {
    const file = path.relative(root, result.name ?? '').split(path.sep).join('/');
    const failed = (result.assertionResults ?? []).filter((test) => test.status === 'failed');
    for (const test of failed) {
      const first = String(test.failureMessages?.[0] ?? '').split('\n').find((line) => line.trim()) ?? '';
      lines.push(`${file}::${test.fullName ?? test.title}: ${first.trim().slice(0, 200)}`);
    }
    if (!failed.length && result.status === 'failed') lines.push(`${file}: ${String(result.message ?? 'suite failed').split('\n')[0].trim().slice(0, 200)}`);
  }
  for (const error of report?.unhandledErrors ?? []) lines.push(`unhandled: ${String(error?.message ?? error).slice(0, 200)}`);
  return lines.length > limit ? [...lines.slice(0, limit), `…+${lines.length - limit} more`] : lines;
}

/**
 * Run-start vs run-end snapshot comparison. baseSha in both snapshots is the
 * SHA resolved once at start-up and then frozen — the base ref is never
 * re-resolved — so a concurrent `git fetch` fast-forwarding the shared
 * origin/main ref cannot invalidate an in-flight receipt. Every other field
 * (HEAD/tree/policy/lock/private/installed/regressions) still fails the run
 * on any real change. Returns the sorted differing field names; [] = unchanged.
 */
export function changedInputs(initial, current) {
  if (!initial || typeof initial !== 'object' || !current || typeof current !== 'object') return ['snapshot'];
  return [...new Set([...Object.keys(initial), ...Object.keys(current)])]
    .filter((field) => initial[field] !== current[field])
    .sort();
}

export function renderReceipt(receipt) {
  const local = receipt.status === 'passed'
    ? `✓ gates:fast passed required local preflight. schema=${receipt.schemaVersion} head=${receipt.headSha} base=${receipt.baseSha} receipt=${receipt.receiptId}`
    : `✗ gates:fast FAILED: ${receipt.error}. receipt=${receipt.receiptId}`;
  const ci = receipt.ci.status === 'pending' && receipt.prNumber === null
    ? 'CI: pending (PR not created; authoritative CI evidence will be bound after creation).'
    : `CI: ${receipt.ci.status}`;
  const deferred = receipt.vitestDeferred;
  const src = receipt.srcTypecheckDeferred;
  const tt = receipt.testsTypecheckDeferred;
  return [local,
    ...(src ? [`gates:fast src-typecheck 本机超预算（${src.budgetMs}ms），交 PR CI`] : []),
    ...(tt ? [`gates:fast tests-typecheck 本机超预算（${tt.budgetMs}ms），交 PR CI`] : []), ...(deferred ? [`gates:fast vitest deferred to PR CI: selected ${deferred.selected} files > ${deferred.maxFiles}`] : []),
    ci, ...(receipt.privateCheck ? [`private check: ${receipt.privateCheck.mode} inputHash=${receipt.privateCheck.inputHash.slice(0, 16)}`] : [])];
}

// ship pr 外层给 gates:fast 180s（~/.local/bin/ship），总上限必须留 10s 给回执落盘与核验。
const SHIP_OUTER_TIMEOUT_MS = 180000;

/**
 * 预算两层（N-GATESFAST-TOTAL-BUDGET）：budgetsMs 是每格硬上限，budgetMs 是整跑硬上限。
 * 原 60s 累计预算在负载 ~10 时被 9 格常态耗时（合计 60s+）必然耗尽、截在最后一格，与该格自身快慢无关。
 */
export function validateBudgetPolicy(policy, outerMs = SHIP_OUTER_TIMEOUT_MS) {
  const total = policy.budgetMs;
  const ceiling = outerMs - 10000;
  if (!Number.isInteger(total) || total <= 0 || total > ceiling) {
    throw new Error(`FAIL: policy.budgetMs must be a positive integer <= ${ceiling}ms (ship outer timeout ${outerMs}ms)`);
  }
  if (!Number.isInteger(policy.heavySlotWaitMaxMs) || policy.heavySlotWaitMaxMs <= 0 || policy.heavySlotWaitMaxMs > total) {
    throw new Error('FAIL: policy.heavySlotWaitMaxMs must be a positive integer <= budgetMs');
  }
  const gates = Object.entries(policy.budgetsMs ?? {});
  if (!gates.length) throw new Error('FAIL: policy.budgetsMs must declare per-gate budgets');
  for (const [id, ms] of gates) {
    if (!Number.isInteger(ms) || ms <= 0 || ms > total) throw new Error(`FAIL: policy.budgetsMs.${id} must be a positive integer <= budgetMs`);
  }
}

/**
 * Read the literal gate registrations from gates-fast.mjs so a new gate cannot
 * silently fall back to the total-run budget, and a retired gate cannot leave
 * a stale budget entry behind.
 *
 * Only single- or double-quoted string literals are recognized
 * (`gate('inputs', ...)` / `gate("vitest", ...)`). Template strings and
 * variable ids fail-closed as unknown — safe, but callers must keep
 * registrations as quoted literals.
 */
export function extractGateIds(source) {
  if (typeof source !== 'string') throw new Error('FAIL: gates-fast source must be a string');
  const ids = [];
  const seen = new Set();
  const pattern = /\bgate\(\s*(['"])([^'"\n]+)\1/g;
  for (const match of source.matchAll(pattern)) {
    const id = match[2];
    if (seen.has(id)) throw new Error(`FAIL: duplicate gate registration: ${id}`);
    seen.add(id);
    ids.push(id);
  }
  if (!ids.length) throw new Error('FAIL: gates-fast source has no literal gate registrations');
  return ids;
}

/**
 * 高负载工人机放宽预算（11-08：mini 收活 tests-typecheck/private 一晚超时 77 次，全是负载不是代码）。
 * GATES_FAST_BUDGET_SCALE=1..3 同比放大每格与整跑预算；外层 ship 超时同步用 SHIP_FASTGATE_TIMEOUT_S 传进来校验。
 * 不设 = 原预算原外层，笔记本与 CI 行为不变；回执记 budgetScale 供核验。
 */
export function scaleBudgetPolicy(policy, env = {}) {
  const raw = env.GATES_FAST_BUDGET_SCALE;
  const scale = raw === undefined || raw === '' ? 1 : Number(raw);
  if (!(scale >= 1 && scale <= 3)) throw new Error(`FAIL: GATES_FAST_BUDGET_SCALE must be within 1..3, got ${raw}`);
  const outerRaw = env.SHIP_FASTGATE_TIMEOUT_S;
  const outerMs = outerRaw === undefined || outerRaw === '' ? SHIP_OUTER_TIMEOUT_MS : Number(outerRaw) * 1000;
  if (!Number.isInteger(outerMs) || outerMs < SHIP_OUTER_TIMEOUT_MS) throw new Error(`FAIL: SHIP_FASTGATE_TIMEOUT_S must be an integer >= ${SHIP_OUTER_TIMEOUT_MS / 1000}, got ${outerRaw}`);
  if (scale === 1) return { policy, scale, outerMs };
  const budgetsMs = Object.fromEntries(Object.entries(policy.budgetsMs ?? {}).map(([id, ms]) => [id, Math.round(ms * scale)]));
  const heavySlotWaitMaxMs = Math.round(policy.heavySlotWaitMaxMs * scale);
  return { policy: { ...policy, heavySlotWaitMaxMs, budgetMs: Math.round(policy.budgetMs * scale), budgetsMs }, scale, outerMs };
}

export function validateGateBudgetCoverage(policy, gateIds, outerMs = SHIP_OUTER_TIMEOUT_MS) {
  validateBudgetPolicy(policy, outerMs);
  if (!Array.isArray(gateIds) || gateIds.length === 0) {
    throw new Error('FAIL: gateIds must contain the literal gates-fast registrations');
  }
  const registered = new Set(gateIds);
  const configured = new Set(Object.keys(policy.budgetsMs ?? {}));
  const missing = gateIds.filter((id) => !configured.has(id));
  const extra = [...configured].filter((id) => !registered.has(id));
  if (missing.length || extra.length) {
    const details = [
      ...(missing.length ? [`missing budgetsMs key(s): ${missing.join(', ')}`] : []),
      ...(extra.length ? [`unknown budgetsMs key(s): ${extra.join(', ')}`] : []),
    ];
    throw new Error(`FAIL: gate/budget coverage mismatch; ${details.join('; ')}`);
  }
}

/** 当前命令还能跑多久：取「本格剩余」与「整跑剩余」中更紧的那个，并记下是哪一层在约束 */
export function commandDeadline(policy, gateId, runElapsedMs, gateElapsedMs) {
  const total = { limit: 'total', limitMs: policy.budgetMs, remainingMs: policy.budgetMs - runElapsedMs };
  const gateMs = gateId ? policy.budgetsMs?.[gateId] : undefined;
  if (gateMs === undefined) return { ...total, gateId: gateId ?? null };
  const gate = { limit: 'gate', limitMs: gateMs, remainingMs: gateMs - gateElapsedMs };
  return { ...(gate.remainingMs < total.remainingMs ? gate : total), gateId };
}

/** 超时报错：单格超时与整跑预算耗尽分开措辞，判因不再需要逐格求和 */
export function budgetFailure(deadline, argv) {
  const where = `${deadline.gateId ? ` (gate ${deadline.gateId})` : ''} in ${argv.join(' ')}`;
  return deadline.limit === 'gate'
    ? `FAIL: gate budget ${deadline.limitMs}ms exceeded${where}`
    : `FAIL: total budget ${deadline.limitMs}ms exhausted${where}`;
}

/** CI 环境（GitHub Actions 等设 CI=true）：typecheck 不允许 deferred，必须全量跑完 */
export function isCi(env = {}) {
  const v = env.CI;
  return v !== undefined && v !== '' && v !== '0' && String(v).toLowerCase() !== 'false';
}

export function heavySlotLimit(env) {
  const raw = env.GATES_FAST_HEAVY_SLOTS;
  if (raw !== undefined && (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1)) {
    throw new Error(`FAIL: GATES_FAST_HEAVY_SLOTS must be a positive integer, got "${raw}"`);
  }
  if (isCi(env)) return null;
  return raw === undefined ? Math.max(1, Math.floor(os.availableParallelism() / 4)) : Number(raw);
}

function slotPid(file) {
  try {
    const pid = JSON.parse(fs.readFileSync(file, 'utf8'))?.pid;
    return Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff ? pid : null;
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return null;
    throw error;
  }
}

function livePid(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

// Serialize only the scan/create section. wx alone exposes a partially written
// file and two reclaimers could unlink each other's replacement. SQLite supplies
// a crash-released OS lock on an empty guard file, with no data or transaction
// held while waiting or running commands.
function trySlot(dir, limit, gate, holders, deadline) {
  const guard = new DatabaseSync(path.join(dir, '.guard'));
  try {
    try { guard.exec('BEGIN IMMEDIATE'); }
    catch (error) { if (error.errcode === 5) return null; throw error; }
    // Keep the last observation per slot if the deadline interrupts a scan.
    for (let i = 0; i < limit && performance.now() < deadline; i++) {
      const file = path.join(dir, `slot-${i}.json`);
      const pid = slotPid(file);
      if (livePid(pid)) { holders.set(i, pid); continue; }
      fs.rmSync(file, { force: true });
      const owner = { pid: process.pid, gate, cwd: process.cwd(), startedAt: new Date().toISOString() };
      fs.writeFileSync(file, JSON.stringify(owner), { flag: 'wx' });
      return () => { if (slotPid(file) === process.pid) fs.unlinkSync(file); };
    }
    return null;
  } finally { guard.close(); }
}

export async function acquireHeavySlot(gate, limit, deadline) {
  const dir = process.env.GATES_FAST_SLOT_DIR || path.join(os.homedir(), '.cache', 'gates-fast-heavy-slots');
  fs.mkdirSync(dir, { recursive: true });
  const holders = new Map();
  while (performance.now() < deadline) {
    const release = trySlot(dir, limit, gate, holders, deadline);
    if (release) return { release };
    await sleep(Math.min(200, Math.max(0, deadline - performance.now())));
  }
  return { holders: [...holders.values()] };
}
