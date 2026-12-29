import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import policy from '../../scripts/lib/gates-fast-policy.json';
import {
  assertExactFiles, selectTests, validateFiles, planVitest, validateReport, renderReceipt, digest,
  validateBudgetPolicy, validateGateBudgetCoverage, scaleBudgetPolicy, extractGateIds, commandDeadline, budgetFailure,
  changedInputs, summarizeVitestFailures, heavySlotLimit,
} from '../../scripts/lib/gates-fast-contract.mjs';

const root = path.resolve(__dirname, '../..');
describe('fast gate fail-closed contracts', () => {
  it('pins the fast-gate cap at 16 files and defers overflow without truncation', () => {
    expect(policy.maxFiles).toBe(16);
    expect(policy.deferMaxFiles).toBe(200);
    const list16 = [
      ...policy.baseline,
      'tests/wrappers/openaiWrapper.test.ts',
      'tests/wrappers/responsesWrapper.test.ts',
      'tests/wrappers/toolCallMeta.test.ts',
      'tests/wrappers/parserUsagePassthrough.test.ts',
      'tests/wrappers/usageNormalization.test.ts',
      'tests/wrappers/geminiWrapper.test.ts',
      'tests/wrappers/anthropicWrapper.test.ts',
      'tests/channels/channelMessageReply.test.ts',
      'tests/channels/messageFiltering.test.ts',
      'tests/channels/outboundSenderAttribution.test.ts',
      'tests/teammate.test.ts',
      'tests/services/rendererBundleRolloutPolicy.test.ts',
      'tests/services/rendererBundlePolicy.test.ts',
    ];
    expect(list16).toHaveLength(16);
    validateFiles(root, list16, policy.maxFiles);
    const list17 = [...list16, 'tests/services/cloudConfigService.test.ts'];
    expect(list17).toHaveLength(17);
    expect(planVitest(root, list16, policy)).toEqual({ mode: 'all-local', selected: 16, cap: 16, localFiles: list16, deferredFiles: [] });
    // list17 = 3 CI-covered baseline files + 14 uncovered: 3 defer, 14 run locally.
    expect(planVitest(root, list17, policy)).toMatchObject({ mode: 'deferred', selected: 17, deferredFiles: policy.baseline });
    // The all-uncovered >16 rejection runs end to end in gatesFastRuntime.test.ts (17 tests/wrappers files).
    // The execution manifest still has the strict cap.
    expect(() => validateFiles(root, list17, policy.maxFiles)).toThrow('never truncate');
  });
  it('plans over-cap selections: only PR-CI-covered files defer, the rest stay local', () => {
    const covered = Array.from({ length: 15 }, (_, i) => `tests/unit/planned${i}.test.ts`);
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fast-plan-contract-')));
    try {
      const make = (file: string) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), ''); return file; };
      const wrappers = ['tests/wrappers/a.test.ts', 'tests/wrappers/b.test.ts', 'tests/wrappers/c.test.ts'].map(make);
      covered.forEach(make);
      const notRun = make(policy.ciNotRunExact[0]);
      const all = [...wrappers, ...covered, notRun];
      expect(planVitest(dir, all, policy)).toEqual({ mode: 'deferred', selected: 19, cap: 16, localFiles: [...wrappers, notRun], deferredFiles: covered });
      const onlyCovered = [...covered, make('tests/scripts/p.test.ts'), make('tests/security/p.test.ts')];
      expect(planVitest(dir, onlyCovered, policy)).toMatchObject({ mode: 'deferred', selected: 17, localFiles: [], deferredFiles: onlyCovered });
      const many = Array.from({ length: 201 }, (_, i) => make(`tests/unit/many${i}.test.ts`));
      expect(() => planVitest(dir, many, policy)).toThrow('FAIL: selected 201 files; allowed 1..200; never truncate');
      expect(planVitest(dir, many.slice(0, 200), policy).deferredFiles).toHaveLength(200);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('policy CI-coverage lists match what swarm-ci.yml really runs', () => {
    const yml = fs.readFileSync(path.join(root, '.github/workflows/swarm-ci.yml'), 'utf8');
    const runLines = yml.split('\n').filter((line) => line.includes('vitest run'));
    for (const prefix of policy.ciCoveredPrefixes) {
      expect(runLines.some((line) => line.includes(prefix.replace(/\/$/, ''))), prefix).toBe(true);
    }
    for (const file of policy.ciNotRunExact) expect(yml, file).toContain(`--exclude '${file}'`);
  });
  it('swarm-ci paths cover every testsTypecheckInputs glob (local tests-typecheck can defer to CI)', () => {
    const yml = fs.readFileSync(path.join(root, '.github/workflows/swarm-ci.yml'), 'utf8');
    const paths = yml.slice(yml.indexOf('paths:'), yml.indexOf('jobs:')).split('\n').filter((l) => l.trim().startsWith('- ')).map((l) => l.trim().slice(2).replace(/'/g, ''));
    for (const glob of policy.testsTypecheckInputs) expect(paths, glob).toContain(glob);
  });
  it('keeps zero, invalid, missing, excluded and escaping paths red even with deferral enabled', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fast-path-contract-')));
    try {
      fs.mkdirSync(path.join(dir, 'tests'));
      fs.writeFileSync(path.join(dir, 'tests/good.test.ts'), '');
      fs.symlinkSync(path.join(root, policy.baseline[0]), path.join(dir, 'tests/escape.test.ts'));
      const prefix = Array.from({ length: 16 }, () => 'tests/good.test.ts');
      expect(() => validateFiles(dir, [], policy.deferMaxFiles))
        .toThrow('FAIL: selected 0 files; allowed 1..200; never truncate');
      for (const [file, error] of [
        ['tests/*.test.ts', 'not an exact repository test path'],
        ['tests/../escape.test.ts', 'not an exact repository test path'],
        ['tests/missing.test.ts', 'selected test missing or unreadable'],
        ['tests/smoke/excluded.test.ts', 'test path is excluded from fast execution'],
        ['tests/escape.test.ts', 'test outside repository'],
      ]) expect(() => validateFiles(dir, [...prefix, file], policy.deferMaxFiles)).toThrow(error);
      validateFiles(dir, Array(200).fill(prefix[0]), policy.deferMaxFiles);
      expect(() => selectTests(policy, ['src/unregistered.ts'], [])).toThrow('unregistered PR paths');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('rejects missing, extra, duplicate and empty actual selections before execution', () => {
    for (const actual of [[], ['a'], ['a', 'b', 'c'], ['a', 'a', 'b']]) {
      expect(() => assertExactFiles(['a', 'b'], actual, 'before execution')).toThrow('file set != policy list');
    }
    expect(() => assertExactFiles(['a', 'b'], ['b', 'a'], 'before execution')).not.toThrow();
    expect(() => assertExactFiles([], [], 'before execution')).toThrow();
  });
  it('rejects wildcard, missing, out-of-root and oversized exact lists', () => {
    for (const files of [[], ['tests/unit/*.test.ts'], ['tests/../escape.test.ts'], ['tests/absent.test.ts'], Array(policy.maxFiles + 1).fill(policy.baseline[0])]) {
      expect(() => validateFiles(root, files, policy.maxFiles)).toThrow();
    }
    validateFiles(root, policy.baseline, policy.maxFiles);
  });
  it('requires semantic manual registration for unmapped business paths', () => {
    const changed = ['src/host/agent/newBehavior.ts'];
    expect(() => selectTests(policy, changed)).toThrow('unregistered PR paths');
    expect(() => selectTests(policy, ['packages/eval-harness/src/graders/ForbiddenPatterns.ts'])).toThrow('unregistered PR paths');
    expect(() => selectTests(policy, ['src/host/testing/gaiaScorer.ts'])).toThrow('unregistered PR paths');
    const selected = selectTests(policy, changed, [{ paths: changed, files: [policy.baseline[0]], reason: 'Validates emitted event contract' }]);
    expect(selected.files).toEqual([...policy.baseline].sort());
    expect(() => selectTests(policy, changed, [{ paths: changed, files: [policy.baseline[0]], reason: '' }])).toThrow();
  });
  it('rejects desktop smoke, broken fixtures and native tests before execution', () => {
    for (const file of [
      'tests/smoke/multiAgentBrowserIsolation.smoke.test.ts',
      'tests/e2e/claude-e2e/fixtures/bug-logic-array/src/utils/array.test.ts',
      'tests/unit/graphStore.test.ts',
      'tests/node_modules/example/example.test.ts',
    ]) {
      const selected = selectTests(policy, [file]);
      expect(() => validateFiles(root, selected.files, policy.maxFiles)).toThrow(`FAIL: test path is excluded from fast execution: ${file}`);
    }
  });
  it('unions explicit rules, both rename paths and changed tests', () => {
    const changed = ['src/host/prompts/old.ts', 'src/renderer/slots/new.ts', 'tests/unit/newBehavior.test.ts'];
    const selected = selectTests(policy, changed);
    expect(selected.files).toContain('tests/scripts/promptGateEvidence.test.ts');
    expect(selected.files).toContain('tests/renderer/slots/slotRegistry.test.tsx');
    expect(selected.files).toContain('tests/unit/newBehavior.test.ts');
    expect(selected.testsTypecheck).toBe(true);
    expect(selectTests(policy, ['package.json']).packages).toEqual(policy.packages);
  });
  it('native Tauri command surfaces select the command-ACL reconciliation test, unrelated paths do not', () => {
    const aclTest = 'tests/scripts/tauriCommandAcl.test.ts';
    const triggers = [
      'src-tauri/src/main.rs',
      'src-tauri/permissions/app-commands.toml',
      'src-tauri/src/native_notification.rs',
      'src/renderer/services/nativeCommandFacade.ts',
    ];
    for (const file of triggers) {
      const selected = selectTests(policy, [file]);
      expect(selected.matchedRules, file).toContain('tauri-native-command-acl');
      expect(selected.files, file).toContain(aclTest);
    }
    for (const file of ['README.md', 'src/renderer/App.tsx']) {
      const selected = selectTests(policy, [file]);
      expect(selected.matchedRules, file).not.toContain('tauri-native-command-acl');
      expect(selected.files, file).not.toContain(aclTest);
    }
  });
  it('matches deleted/renamed paths but only executes surviving test files', () => {
    const oldFile = 'tests/unit/oldBehavior.test.ts';
    const newFile = 'tests/unit/newBehavior.test.ts';
    const renamed = selectTests(policy, [oldFile, newFile], [], [oldFile]);
    expect(renamed.files).not.toContain(oldFile);
    expect(renamed.files).toContain(newFile);
    expect(selectTests(policy, [oldFile], [], [oldFile]).files).toEqual([...policy.baseline].sort());
    const oldPromptTest = 'src/host/prompts/old.test.ts';
    expect(selectTests(policy, [oldPromptTest], [], [oldPromptTest]).files).toContain('tests/scripts/promptGateEvidence.test.ts');
    // Missing files without a Git deletion must never silently fall out of selection.
    const missing = selectTests(policy, [oldFile]);
    expect(() => validateFiles(root, missing.files, policy.maxFiles)).toThrow('FAIL: selected test missing or unreadable');
  });
  it('distinguishes fast-policy changes from full-lock changes', () => {
    expect(selectTests(policy, ['scripts/gates-fast.mjs']).files).not.toContain('tests/scripts/gatesLocalLock.test.ts');
    expect(selectTests(policy, ['scripts/lib/gates-local-lock.mjs']).files).toContain('tests/scripts/gatesLocalLock.test.ts');
  });
  it('a new e2e spec selects the axe wiring ratchet and routing gate within the 16-file cap', () => {
    const selected = selectTests(policy, ['tests/e2e/x.spec.ts']);
    expect(selected.matchedRules).toContain('axe-e2e-wiring');
    expect(selected.matchedRules).toContain('e2e-spec-routing');
    expect(selected.files).toContain('tests/scripts/a11yAxeRatchet.test.ts');
    expect(selected.files).toContain('tests/scripts/checkE2eSpecRouting.test.ts');
    expect(selected.files).toHaveLength(policy.baseline.length + 2);
    validateFiles(root, selected.files, policy.maxFiles);
  });
  it('journey probes occupy one file slot each and stay off unrelated host paths', () => {
    const journeyIds = [
      'perf-journey-cold-start',
      'perf-journey-first-token',
      'perf-journey-long-session',
      'perf-journey-long-session-scroll',
      'perf-journey-session-switch',
    ];
    for (const id of journeyIds) {
      const rule = policy.rules.find((entry) => entry.id === id);
      expect(rule, id).toBeTruthy();
      expect(rule?.files, id).toHaveLength(1);
    }
    const unrelated = selectTests(policy, ['src/host/prompts/old.ts']);
    expect(unrelated.matchedRules).not.toEqual(expect.arrayContaining(journeyIds));
  });
  it('keeps MessageBubble in one probe and selects both trace entry/scroll probes', () => {
    const bubble = selectTests(policy, ['src/renderer/components/features/chat/MessageBubble/MessageContent.tsx']);
    expect(bubble.matchedRules.filter((id) => id.startsWith('perf-journey-'))).toEqual(['perf-journey-first-token']);
    expect(bubble.files).toContain('tests/scripts/perfJourneyFirstToken.test.ts');
    expect(bubble.files).not.toContain('tests/scripts/perfJourneyLongSession.test.ts');
    expect(bubble.files).not.toContain('tests/scripts/perfJourneySessionSwitch.test.ts');

    const trace = selectTests(policy, ['src/renderer/components/features/chat/TurnBasedTraceView.tsx']);
    expect(trace.matchedRules.filter((id) => id.startsWith('perf-journey-'))).toEqual([
      'perf-journey-long-session',
      'perf-journey-long-session-scroll',
    ]);
    expect(trace.files).toContain('tests/scripts/perfJourneyLongSession.test.ts');
    expect(trace.files).toContain('tests/scripts/perfJourneyLongSessionScroll.test.ts');
    expect(trace.files).not.toContain('tests/scripts/perfJourneySessionSwitch.test.ts');
    expect(trace.files).not.toContain('tests/scripts/perfJourneyFirstToken.test.ts');
  });
  it('rejects misleading successful reports: wrong files, zero tests, skipped tests and runtime errors', () => {
    const good = { success: true, numTotalTests: 1, numPassedTests: 1, testResults: [{ name: path.join(root, policy.baseline[0]), status: 'passed', assertionResults: [{ status: 'passed' }] }] };
    expect(validateReport([policy.baseline[0]], good, root).tests).toBe(1);
    for (const bad of [
      { ...good, testResults: [] }, { ...good, numTotalTests: 0 },
      { ...good, numRuntimeErrorTestSuites: 1 }, { ...good, unhandledErrors: [{ message: 'orphan rejection' }] },
      { ...good, testResults: [{ ...good.testResults[0], assertionResults: [] }] },
      { ...good, testResults: [{ ...good.testResults[0], assertionResults: [{ status: 'pending' }] }] },
    ]) expect(() => validateReport([policy.baseline[0]], bad, root)).toThrow();
  });
  it('summarizes failed tests from a vitest report so a red fast gate names the culprit (FB-409)', () => {
    const file = path.join(root, 'tests/unit/a.test.ts');
    const report = { testResults: [
      { name: file, status: 'failed', assertionResults: [
        { status: 'passed', fullName: 'ok' },
        { status: 'failed', fullName: 'suite > breaks', failureMessages: ['\nAssertionError: expected 1 to be 2\n    at x'] },
      ] },
      { name: path.join(root, 'tests/unit/b.test.ts'), status: 'failed', message: 'Cannot find module ./gone', assertionResults: [] },
    ], unhandledErrors: [{ message: 'orphan rejection' }] };
    expect(summarizeVitestFailures(report, root)).toEqual([
      'tests/unit/a.test.ts::suite > breaks: AssertionError: expected 1 to be 2',
      'tests/unit/b.test.ts: Cannot find module ./gone',
      'unhandled: orphan rejection',
    ]);
    expect(summarizeVitestFailures(report, root, 1)).toEqual(['tests/unit/a.test.ts::suite > breaks: AssertionError: expected 1 to be 2', '…+2 more']);
    expect(summarizeVitestFailures(undefined, root)).toEqual([]);
  });
  it('limits heavy gates locally, bypasses CI, and validates wait caps', () => {
    expect(heavySlotLimit({})).toBe(Math.max(1, Math.floor(os.availableParallelism() / 4)));
    expect(heavySlotLimit({ CI: 'true' })).toBeNull();
    expect(heavySlotLimit({ GATES_FAST_HEAVY_SLOTS: '3' })).toBe(3);
    for (const value of ['', '0', 'abc', '-1', '1.5', '1e2']) {
      expect(() => heavySlotLimit({ GATES_FAST_HEAVY_SLOTS: value })).toThrow(`got "${value}"`);
    }
    for (const heavySlotWaitMaxMs of [0, -1, 1.5, policy.budgetMs + 1]) {
      expect(() => validateBudgetPolicy({ ...policy, heavySlotWaitMaxMs })).toThrow('heavySlotWaitMaxMs');
    }
  });
  it('budgets: per-gate cap and total ceiling are separate limits with separate failure wording', () => {
    expect(() => validateBudgetPolicy(policy)).not.toThrow();
    expect(() => validateBudgetPolicy({ ...policy, budgetMs: 180000 })).toThrow('ship outer timeout');
    expect(() => validateBudgetPolicy({ ...policy, budgetsMs: {} })).toThrow('per-gate budgets');
    expect(() => validateBudgetPolicy({ ...policy, budgetsMs: { ...policy.budgetsMs, vitest: policy.budgetMs + 1 } })).toThrow('budgetsMs.vitest');
    const p = { budgetMs: 100, budgetsMs: { a: 30 } };
    expect(commandDeadline(p, 'a', 10, 5)).toEqual({ limit: 'gate', limitMs: 30, remainingMs: 25, gateId: 'a' });
    expect(commandDeadline(p, 'a', 90, 5)).toEqual({ limit: 'total', limitMs: 100, remainingMs: 10, gateId: 'a' });
    expect(commandDeadline(p, undefined, 40, 0)).toEqual({ limit: 'total', limitMs: 100, remainingMs: 60, gateId: null });
    expect(budgetFailure(commandDeadline(p, 'a', 10, 40), ['node', 'x'])).toBe('FAIL: gate budget 30ms exceeded (gate a) in node x');
    expect(budgetFailure(commandDeadline(p, 'a', 120, 0), ['node', 'x'])).toBe('FAIL: total budget 100ms exhausted (gate a) in node x');
  });
  it('budget scale: default leaves policy untouched; mini scale 2 needs the matching ship outer timeout', () => {
    expect(scaleBudgetPolicy(policy, {})).toEqual({ policy, scale: 1, outerMs: 180000 });
    const scaled = scaleBudgetPolicy(policy, { GATES_FAST_BUDGET_SCALE: '2', SHIP_FASTGATE_TIMEOUT_S: '360' });
    expect(scaled.policy.heavySlotWaitMaxMs).toBe(120000);
    expect(scaled.policy.budgetMs).toBe(policy.budgetMs * 2);
    expect(scaled.policy.budgetsMs['tests-typecheck']).toBe(policy.budgetsMs['tests-typecheck'] * 2);
    expect(() => validateBudgetPolicy(scaled.policy, scaled.outerMs)).not.toThrow();
    const noOuter = scaleBudgetPolicy(policy, { GATES_FAST_BUDGET_SCALE: '2' });
    expect(() => validateBudgetPolicy(noOuter.policy, noOuter.outerMs)).toThrow('ship outer timeout');
    expect(() => scaleBudgetPolicy(policy, { GATES_FAST_BUDGET_SCALE: '5' })).toThrow('1..3');
    expect(() => scaleBudgetPolicy(policy, { GATES_FAST_BUDGET_SCALE: '0.5' })).toThrow('1..3');
    expect(() => scaleBudgetPolicy(policy, { SHIP_FASTGATE_TIMEOUT_S: '60' })).toThrow('>= 180');
  });
  it('对账 gates-fast.mjs 的 gate() 注册与 budgetsMs，缺项和多余项都 fail-closed', () => {
    const source = `await gate('inputs', true, run);\nawait gate("vitest", true, run);`;
    expect(extractGateIds(source)).toEqual(['inputs', 'vitest']);
    expect(() => validateGateBudgetCoverage({ ...policy, budgetsMs: { inputs: 100 } }, ['inputs', 'vitest']))
      .toThrow('missing budgetsMs key(s): vitest');
    expect(() => validateGateBudgetCoverage({ ...policy, budgetsMs: { inputs: 100, vitest: 100, retired: 100 } }, extractGateIds(source)))
      .toThrow('unknown budgetsMs key(s): retired');
    expect(() => validateGateBudgetCoverage({ ...policy, budgetsMs: { inputs: 100, vitest: 100 } }, ['inputs', 'vitest']))
      .not.toThrow();
    expect(() => extractGateIds("await gate('inputs', true, run); await gate('inputs', false, run);"))
      .toThrow('duplicate gate registration: inputs');
    const live = fs.readFileSync(path.join(root, 'scripts/gates-fast.mjs'), 'utf8');
    expect(extractGateIds(live)).toContain('shared-host-boundary');
    expect(extractGateIds(live)).toContain('user-visible-leak');
    expect(() => validateGateBudgetCoverage(policy, extractGateIds(live))).not.toThrow();
  });
  it('policy leaves 2x headroom over the measured agent-core PR under load (09-15 route-domains TASK run, 3 receipts)', () => {
    // 09-15 负载 ~10 下 TASK 刀逐格实测最大值（tests-typecheck 取单跑 16.7s，vitest 取工单记录的 agentOrchestrator 选中 22.6s）
    const measured: Record<string, number> = {
      inputs: 600, provider: 100, private: 9300, 'src-typecheck': 8800, shell: 100,
      'commit-checks': 11700, vitest: 22600, 'package-typechecks': 7400, 'tests-typecheck': 16700,
    };
    const budgets = policy.budgetsMs as Record<string, number>;
    for (const [id, ms] of Object.entries(measured)) expect(budgets[id], id).toBeGreaterThanOrEqual(ms * 2);
    expect(Object.values(measured).reduce((a, b) => a + b, 0) * 2).toBeLessThanOrEqual(policy.budgetMs);
  });
  it('renders the persisted receipt values and never renders success for a failure', () => {
    const receipt = JSON.parse(JSON.stringify({ schemaVersion: 2, status: 'passed', headSha: 'head', baseSha: 'base', receiptId: 'id', ci: { status: 'pending' }, prNumber: null }));
    expect(renderReceipt(receipt)).toEqual([
      '✓ gates:fast passed required local preflight. schema=2 head=head base=base receipt=id',
      'CI: pending (PR not created; authoritative CI evidence will be bound after creation).',
    ]);
    expect(renderReceipt({ ...receipt, status: 'failed', error: 'budget exceeded' })[0]).toContain('FAILED: budget exceeded');
    const deferred = JSON.parse(JSON.stringify({ ...receipt, vitestDeferred: {
      reason: 'over-cap', selected: 17, maxFiles: 16, files: ['tests/example.test.ts'], localFiles: [],
    } }));
    expect(renderReceipt(deferred)).toContain('gates:fast vitest deferred to PR CI: selected 17 files > 16');
    expect(renderReceipt(deferred)).toContain('CI: pending (PR not created; authoritative CI evidence will be bound after creation).');
    expect(digest('private-v1')).not.toBe(digest('private-v2'));
    for (const mode of ['ran', 'reused']) {
      const privateCheck = { mode, inputHash: digest('private-inputs') };
      const persisted = JSON.parse(JSON.stringify({ ...receipt, privateCheck }));
      expect(persisted.privateCheck).toEqual(privateCheck);
      expect(renderReceipt(persisted)).toContain(`private check: ${mode} inputHash=${privateCheck.inputHash.slice(0, 16)}`);
      expect(renderReceipt({ ...persisted, status: 'failed', error: 'check failed' })).toContain(`private check: ${mode} inputHash=${privateCheck.inputHash.slice(0, 16)}`);
    }
  });
  it('records private check metadata and logs it on success and failure in the actual gate body', async () => {
    const source = fs.readFileSync(path.join(root, 'scripts/gates-fast.mjs'), 'utf8');
    const body = source.slice(source.indexOf("  await gate('private',"), source.indexOf("  await gate('src-typecheck',"));
    const execute = new Function('gate', 'runPrivateCheckCached', 'command', 'receipt', 'root', 'privateRoot', 'process', 'console', `return (async () => { ${body} })();`);
    for (const failing of [false, true]) {
      const receipt: { privateCheck?: { mode: string; inputHash: string } } = {};
      const privateCheck = { mode: 'ran', inputHash: digest('real-inputs') };
      const logs: string[] = [];
      const commands: string[][] = [];
      const invocation = execute(async (_id: string, _required: boolean, callback: () => Promise<void>) => callback(),
        async ({ run }: { run: () => Promise<void> }) => {
          await run();
          if (failing) throw Object.assign(new Error('check failed'), { privateCheck });
          return privateCheck;
        }, async (argv: string[]) => { commands.push(argv); }, receipt, root, 'private-fixture', process,
        { log: (line: string) => logs.push(line) });
      if (failing) await expect(invocation).rejects.toThrow('check failed');
      else await invocation;
      expect(receipt.privateCheck).toEqual(privateCheck);
      expect(commands).toEqual([[process.execPath, 'scripts/ci/check-casebank-answers.mjs', '--require-private']]);
      expect(logs).toEqual([`private check: ran inputHash=${privateCheck.inputHash.slice(0, 16)}`]);
    }
  });
  it('checks committed prompt changes with an empty index using base/head', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-prompt-contract-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      git('config', 'core.hooksPath', '/dev/null');
      fs.mkdirSync(path.join(dir, 'src/host/prompts'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'src/shared/constants'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src/host/prompts/test.ts'), 'export const prompt = "before";\n');
      fs.writeFileSync(path.join(dir, 'src/shared/constants/agent.ts'), "export const PROMPT_VERSION = 'sys-v1';\n");
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      fs.writeFileSync(path.join(dir, 'src/host/prompts/test.ts'), 'export const prompt = "after";\n');
      git('add', '.'); git('commit', '-qm', 'head');
      const script = path.join(root, 'scripts/check-prompt-version-bump.sh');
      expect(() => execFileSync('bash', [script, '--base', base, '--head', 'HEAD'], { cwd: dir, stdio: 'pipe' })).toThrow();
      expect(() => execFileSync('bash', [script], { cwd: dir, stdio: 'pipe' })).not.toThrow();
      fs.writeFileSync(path.join(dir, 'src/shared/constants/agent.ts'), "export const PROMPT_VERSION = 'sys-v2';\n");
      git('add', '.'); git('commit', '-qm', 'bump');
      expect(() => execFileSync('bash', [script, '--base', base, '--head', 'HEAD'], { cwd: dir, stdio: 'pipe' })).toThrow();
      fs.mkdirSync(path.join(dir, 'docs/prompt-changes'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'docs/prompt-changes/change.md'), 'Replace before with after');
      git('add', '.'); git('commit', '-qm', 'explain change');
      expect(() => execFileSync('bash', [script, '--base', base, '--head', 'HEAD'], { cwd: dir, stdio: 'pipe' })).not.toThrow();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('并发 fetch 快进 origin/main 不再误判 inputs changed（base 冻结为开跑解析一次的 SHA）', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-fast-base-race-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      git('config', 'core.hooksPath', '/dev/null');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
      git('add', '.'); git('commit', '-qm', 'base'); const base = git('rev-parse', 'HEAD');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
      git('add', '.'); git('commit', '-qm', 'head'); const fetched = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/remotes/origin/main', base);
      // 开跑：base 解析成 SHA 恰好一次（receipt.baseSha），此后只用这个冻结值。
      const frozenBase = git('rev-parse', 'refs/remotes/origin/main^{commit}');
      expect(frozenBase).toBe(base);
      const initial = { headSha: git('rev-parse', 'HEAD'), treeSha: git('rev-parse', 'HEAD^{tree}'), baseSha: frozenBase,
        policyHash: 'p1', lockHash: 'l1', privateInputsHash: 'pr1', installedHash: 'i1', regressionsHash: 'r1' };
      // 跑门期间：别的会话 git fetch 把共享 ref origin/main 快进到 head。
      git('update-ref', 'refs/remotes/origin/main', fetched);
      // 收尾 snapshot 复用冻结 baseSha，只重读 HEAD/tree —— ref 移动不进比对。
      const current = { ...initial, headSha: git('rev-parse', 'HEAD'), treeSha: git('rev-parse', 'HEAD^{tree}') };
      expect(changedInputs(initial, current)).toEqual([]);
      // 反面钉住：旧实现收尾重新解析 ref，同一场快进立刻误判 inputs changed。
      expect(changedInputs(initial, { ...current, baseSha: git('rev-parse', 'refs/remotes/origin/main^{commit}') })).toEqual(['baseSha']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    // 源码契约：gates-fast.mjs 的 snapshot() 必须接收冻结 SHA、不得在体内重新解析共享 ref。
    const source = fs.readFileSync(path.join(root, 'scripts/gates-fast.mjs'), 'utf8');
    const start = source.indexOf('function snapshot(');
    const snapshotSource = source.slice(start, source.indexOf('\nfunction ', start + 1));
    expect(snapshotSource).toMatch(/baseSha:\s*frozenBaseSha/);
    expect(snapshotSource).not.toContain('options.base');
    expect(source.match(/snapshot\(receipt\.baseSha\)/g)).toHaveLength(2);
  });
  it('真实的 HEAD/tree 移动与私档/依赖各 hash 变化仍判 inputs changed', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-fast-real-drift-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim();
    try {
      git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
      git('config', 'core.hooksPath', '/dev/null');
      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
      git('add', '.'); git('commit', '-qm', 'first');
      const initial = { headSha: git('rev-parse', 'HEAD'), treeSha: git('rev-parse', 'HEAD^{tree}'), baseSha: 'b1',
        policyHash: 'p1', lockHash: 'l1', privateInputsHash: 'pr1', installedHash: 'i1', regressionsHash: 'r1' };
      // 跑门期间落了一个新提交：HEAD sha 与 tree sha 同时变，必须判变。
      fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
      git('add', '.'); git('commit', '-qm', 'second');
      expect(changedInputs(initial, { ...initial, headSha: git('rev-parse', 'HEAD'), treeSha: git('rev-parse', 'HEAD^{tree}') })).toEqual(['headSha', 'treeSha']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    // 私档/策略/lock/安装态/regressions 任一 hash 单独变、或快照多出字段，都仍判变。
    const same = { headSha: 'h1', treeSha: 't1', baseSha: 'b1', policyHash: 'p1', lockHash: 'l1', privateInputsHash: 'pr1', installedHash: 'i1', regressionsHash: 'r1' };
    for (const [field, value] of [['privateInputsHash', 'pr2'], ['policyHash', 'p2'], ['lockHash', 'l2'], ['installedHash', 'i2'], ['regressionsHash', 'r2']] as const) {
      expect(changedInputs(same, { ...same, [field]: value })).toEqual([field]);
    }
    expect(changedInputs(same, { ...same, extraHash: 'x1' })).toEqual(['extraHash']);
  });
});
