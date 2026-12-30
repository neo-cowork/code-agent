#!/usr/bin/env node

import { Buffer } from 'node:buffer';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  asStringList,
  assertAllowedArgs,
  assertSafeRepoRelativePath,
  escapePlaywrightSpecFilter,
  getBooleanFlag,
  getSingleStringArg,
  parsePlaywrightJsonReport,
  parseRepeatedArgs,
  toPortablePath,
} from '../visual-review/visual-review-core.mjs';
import {
  VALID_LOCALES,
  VALID_RUN_MODES,
  buildPackagedAcceptanceReceipt,
  computeAppBundleIdentity,
  evaluateWebE2eSpecCoverage,
  loadGoldenSuite,
  parseKeyValueBindings,
  parseStepStatusUpdates,
  sanitizeErrorMessage,
  verifyEvidenceFile,
} from './skydive-golden-core.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultSuitePath = path.join(scriptDir, 'golden-suite.json');
const defaultPlaywrightConfig = 'tests/e2e/playwright.e2e.config.ts';
const defaultProject = 'chromium';

const ALLOWED_ARGS = Object.freeze([
  'help',
  'mode',
  'suite',
  'out',
  'out-dir',
  'resume',
  'app-path',
  'app-build-version',
  'record-step',
  'evidence',
  'note',
  'interactive',
  'locale',
  'strict-pass',
  'playwright-bin',
  'calibration-bin',
  'model',
  'author-family',
  'config',
  'project',
]);

function usage() {
  console.log(`Skydive Golden UI/UX Regression & macOS Packaged Acceptance Runner

Usage:
  # 1. Offline suite & manifest integrity verification (default):
  node scripts/skydive-golden/run-skydive-golden.mjs --mode dry-run

  # 2. Local macOS packaged real-device acceptance checklist (owner launchable):
  node scripts/skydive-golden/run-skydive-golden.mjs --mode packaged-acceptance \\
    --app-path "/Applications/Agent Neo.app" \\
    --out ./skydive-golden-receipt.json [--interactive]

  # 2b. Record steps non-interactively / resume an in-progress receipt:
  node scripts/skydive-golden/run-skydive-golden.mjs --mode packaged-acceptance \\
    --resume ./skydive-golden-receipt.json \\
    --record-step pkg-01-tauri-min-window-960x640=pass \\
    --evidence pkg-01-tauri-min-window-960x640=./evidence/pkg01.webm \\
    --out ./skydive-golden-receipt.json [--strict-pass]

  # 3. Headless web E2E + optional 11-image VLM calibration gate:
  node scripts/skydive-golden/run-skydive-golden.mjs --mode web-e2e \\
    --locale all --out-dir /tmp/skydive-web-run \\
    [--model gpt-5.4 --author-family google]

Options:
  --mode <dry-run|web-e2e|packaged-acceptance>  Default: dry-run.
  --suite <path>                                Default: scripts/skydive-golden/golden-suite.json.
  --out <path>                                  Receipt JSON output path (skydive-golden-receipt.json).
  --out-dir <path>                              Artifact directory for web-e2e mode.
  --resume <path>                               Existing packaged-acceptance receipt JSON to resume.
  --app-path <path>                             Local packaged .app bundle path (existence verified; never auto-launched).
  --app-build-version <str>                     Optional packaged app version string.
  --record-step <stepId>=<pass|fail|skip>       Repeatable step verdict update.
  --evidence [<stepId>=]<path>                  Repeatable PNG/WebM/MP4 evidence file (SHA-256 verified).
  --note <stepId>=<text>                        Repeatable per-step note.
  --interactive                                 Interactive readline checklist prompt for packaged-acceptance.
  --locale <zh|en|all>                          Locale filter for dry-run / web-e2e. Default: all.
  --strict-pass                                 Exit non-zero unless overallStatus === "PASS".
  --config <path>                               Playwright config for web-e2e. Default: ${defaultPlaywrightConfig}.
  --project <name>                              Playwright project. Default: ${defaultProject}.
  --playwright-bin <path>                       Optional Playwright binary override.
  --calibration-bin <path>                      Optional Codex binary override for 11-image calibration.
  --model <name>                                Optional cross-family VLM model for calibration run.
  --author-family <google|openai|anthropic>     Author model family for calibration cross-family check.
  --help                                        Show help.`);
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? process.cwd(),
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      });
    });
  });
}

async function resolveGitMeta(cwd) {
  const rootRes = await runCommand('git', ['rev-parse', '--show-toplevel'], { cwd });
  const repoRoot = rootRes.code === 0 ? rootRes.stdout.trim() : path.resolve(cwd);
  const shaRes = await runCommand('git', ['rev-parse', 'HEAD'], { cwd: repoRoot });
  if (shaRes.code !== 0) {
    throw new Error(`Unable to resolve git HEAD SHA: ${sanitizeErrorMessage(shaRes.stderr)}`);
  }
  const branchRes = await runCommand('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot });
  return {
    repoRoot,
    commitSha: shaRes.stdout.trim(),
    branch: branchRes.code === 0 ? branchRes.stdout.trim() : null,
  };
}

async function resolveEvidenceInputs(rawEvidenceList, validStepIds, stepUpdates, repoRoot, acceptedExtensions) {
  const evidenceByStep = new Map();
  const singleTargetStep = stepUpdates.size === 1 ? [...stepUpdates.keys()][0] : null;
  for (const raw of rawEvidenceList) {
    const eqIndex = raw.indexOf('=');
    let stepId;
    let filePath;
    if (eqIndex > 0 && validStepIds.has(raw.slice(0, eqIndex).trim())) {
      stepId = raw.slice(0, eqIndex).trim();
      filePath = raw.slice(eqIndex + 1).trim();
    } else if (singleTargetStep) {
      stepId = singleTargetStep;
      filePath = raw.trim();
    } else {
      throw new Error(
        `Ambiguous --evidence "${path.basename(raw)}": specify --evidence <stepId>=<path> when recording 0 or multiple steps`,
      );
    }
    const verified = await verifyEvidenceFile(filePath, repoRoot, { acceptedExtensions });
    if (!evidenceByStep.has(stepId)) evidenceByStep.set(stepId, []);
    evidenceByStep.get(stepId).push(verified);
  }
  return evidenceByStep;
}

async function runInteractiveChecklist({
  packagedTask,
  existingReceipt,
  stepUpdates,
  evidenceByStep,
  notesByStep,
  repoRoot,
}) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const existingById = new Map(
    (Array.isArray(existingReceipt?.steps) ? existingReceipt.steps : []).map((s) => [s.id, s]),
  );
  try {
    console.log('\n=== macOS 打包真机验收清单（交互模式，按 Enter 保留待验）===\n');
    for (const step of packagedTask.steps) {
      const currentStatus = stepUpdates.get(step.id) ?? existingById.get(step.id)?.status ?? 'pending';
      if (currentStatus === 'pass') {
        console.log(`[✓] #${step.order} ${step.id} — 已通过`);
        continue;
      }
      console.log(`[${step.order}/9] ${step.id}: ${step.title}`);
      console.log(`  核验方法: ${step.howToVerify}`);
      console.log(`  通过标准: ${step.passCriteria}`);
      const answer = (await rl.question('  结果 (pass / fail / skip / 回车暂留 pending): ')).trim().toLowerCase();
      if (!answer) continue;
      if (!['pass', 'fail', 'skip'].includes(answer)) {
        throw new Error(`Invalid interactive status "${answer}" for ${step.id}`);
      }
      stepUpdates.set(step.id, answer);
      const evInput = (await rl.question('  证据文件路径（截图 PNG 或录屏 WebM/MP4，可逗号分隔，pass 必填）: ')).trim();
      if (evInput) {
        for (const piece of evInput.split(',').map((s) => s.trim()).filter(Boolean)) {
          const verified = await verifyEvidenceFile(piece, repoRoot);
          if (!evidenceByStep.has(step.id)) evidenceByStep.set(step.id, []);
          evidenceByStep.get(step.id).push(verified);
        }
      }
      const noteInput = (await rl.question('  备注（可选，直接回车跳过）: ')).trim();
      if (noteInput) notesByStep.set(step.id, noteInput);
    }
  } finally {
    rl.close();
  }
}

function printPackagedChecklistSummary(receipt, packagedTask) {
  console.log(`\nSkydive Packaged Acceptance [${receipt.taskId}] @ ${receipt.commitSha.slice(0, 10)}`);
  console.log(
    `Overall: ${receipt.overallStatus} | pass=${receipt.counts.pass}/${receipt.counts.total}`
    + ` fail=${receipt.counts.fail} skip=${receipt.counts.skip} pending=${receipt.counts.pending}`,
  );
  const defById = new Map(packagedTask.steps.map((s) => [s.id, s]));
  for (const step of receipt.steps) {
    const marker = step.status === 'pass'
      ? 'PASS'
      : step.status === 'fail'
        ? 'FAIL'
        : step.status === 'skip'
          ? 'SKIP'
          : 'PENDING';
    console.log(
      `  [${marker.padEnd(7)}] #${step.order} ${step.id} — ${step.title} (evidence=${step.evidence.length})`,
    );
    if (step.status === 'pending') {
      const def = defById.get(step.id);
      if (def) console.log(`            -> ${def.passCriteria}`);
    }
  }
}

function groupSpecsByConfig(specs, suite, defaultConfigRel, defaultProj) {
  const overrides = suite.specConfigs?.overrides ?? {};
  const groups = new Map();
  for (const spec of specs) {
    const override = overrides[spec];
    const config = override?.config ?? defaultConfigRel;
    const project = override && 'project' in override ? override.project : defaultProj;
    const key = `${config}::${project ?? ''}`;
    if (!groups.has(key)) {
      groups.set(key, { config, project, specs: [] });
    }
    groups.get(key).specs.push(spec);
  }
  return [...groups.values()];
}

async function runWebE2eMode({
  loaded,
  repoRoot,
  commitSha,
  branch,
  localeArg,
  outDirArg,
  outPathArg,
  configRel,
  project,
  playwrightBin,
  calibrationBin,
  modelArg,
  authorFamilyArg,
  strictPass,
}) {
  const outDir = path.resolve(
    outDirArg ?? (outPathArg ? path.dirname(path.resolve(outPathArg)) : await fs.mkdtemp(path.join(os.tmpdir(), 'skydive-web-'))),
  );
  await fs.mkdir(outDir, { recursive: true });
  const locales = localeArg === 'all' ? ['zh', 'en'] : [localeArg];
  const allSpecItems = [
    ...loaded.suite.failureScenarios.filter((s) => (s.specs ?? []).length > 0),
    ...loaded.suite.multiStateMatrices.filter((m) => (m.specs ?? []).length > 0),
  ];
  const allUniqueSpecs = [...new Set(allSpecItems.flatMap((item) => item.specs))].sort();

  const pwBin = playwrightBin
    ? path.resolve(playwrightBin)
    : path.join(repoRoot, 'node_modules', '.bin', 'playwright');

  const unverifiedLocales = [];
  const localeRuns = [];
  for (const locale of locales) {
    const coveredItems = allSpecItems.filter((item) => (item.webE2eLocales ?? []).includes(locale));
    const uncoveredItems = allSpecItems.filter((item) => !(item.webE2eLocales ?? []).includes(locale));
    for (const item of uncoveredItems) {
      unverifiedLocales.push({
        itemId: item.id,
        locale,
        specs: item.specs,
        reason: `Automated Web E2E spec does not declare "${locale}" assertions; requires packaged/manual or VLM verification`,
      });
    }

    const localeSpecs = [...new Set(coveredItems.flatMap((item) => item.specs))].sort();
    const localeDir = path.join(outDir, `locale-${locale}`);
    const e2eDataDir = path.join(localeDir, 'e2e-data');
    await fs.mkdir(e2eDataDir, { recursive: true });
    await fs.writeFile(
      path.join(e2eDataDir, 'config.json'),
      `${JSON.stringify({ ui: { language: locale } }, null, 2)}\n`,
      'utf8',
    );

    const configGroups = groupSpecsByConfig(localeSpecs, loaded.suite, configRel, project);
    const parsedReports = [];
    const groupRuns = [];
    let anyExitNonZero = false;

    for (let groupIdx = 0; groupIdx < configGroups.length; groupIdx += 1) {
      const group = configGroups[groupIdx];
      const reportPath = path.join(localeDir, `playwright-report-${groupIdx}.json`);
      const artifactsDir = path.join(localeDir, `artifacts-${groupIdx}`);
      await fs.mkdir(artifactsDir, { recursive: true });

      const specFilters = group.specs.map((spec) => escapePlaywrightSpecFilter(spec));
      const pwArgs = [
        'test',
        '--config',
        group.config,
        ...(group.project ? [`--project=${group.project}`] : []),
        ...specFilters,
        '--workers=1',
        '--retries=0',
        '--reporter=line,json',
        '--output',
        artifactsDir,
      ];
      const res = await runCommand(pwBin, pwArgs, {
        cwd: repoRoot,
        env: {
          ...process.env,
          CI: '1',
          E2E_RECORD_VIDEO: '1',
          E2E_DISABLE_VIDEO: '0',
          E2E_LOCALE: locale,
          CODE_AGENT_E2E_LOCAL_AGENT_MODEL: '1',
          CODE_AGENT_E2E_DATA_DIR: e2eDataDir,
          CODE_AGENT_DATA_DIR: e2eDataDir,
          PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath,
          PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
        },
      });
      await fs.writeFile(
        path.join(localeDir, `playwright-${groupIdx}.log`),
        `${res.stdout}${res.stderr}`,
        'utf8',
      );
      if (res.code !== 0) anyExitNonZero = true;

      let stats = null;
      try {
        const rawReport = JSON.parse(await fs.readFile(reportPath, 'utf8'));
        stats = parsePlaywrightJsonReport(rawReport);
      } catch {
        // Missing or invalid report leaves stats null.
      }
      parsedReports.push(stats);
      groupRuns.push({
        config: group.config,
        project: group.project,
        specs: group.specs,
        exitCode: res.code,
      });
    }

    const coverage = evaluateWebE2eSpecCoverage(localeSpecs, parsedReports);
    const hasFailure = anyExitNonZero || coverage.topLevelErrors > 0 || coverage.failedSpecs.length > 0;
    const isCompleteForLocale = !hasFailure
      && coverage.complete
      && uncoveredItems.length === 0
      && localeSpecs.length > 0;

    localeRuns.push({
      locale,
      status: hasFailure ? 'FAIL' : (isCompleteForLocale ? 'PASS' : 'INCOMPLETE'),
      passed: isCompleteForLocale,
      expectedSpecCount: localeSpecs.length,
      uncoveredItemCount: uncoveredItems.length,
      groupRuns,
      coverage,
    });
  }

  let calibrationResult = { status: 'skipped', reason: 'No --model / --author-family provided for live VLM calibration' };
  if (modelArg || authorFamilyArg || calibrationBin) {
    const calibOutDir = path.join(outDir, 'calibration-11');
    const calibScript = path.resolve(repoRoot, loaded.suite.gates.vlm.calibrationRunner);
    const calibManifest = path.resolve(repoRoot, loaded.suite.gates.vlm.calibrationManifest);
    const calibArgs = [
      calibScript,
      '--manifest',
      calibManifest,
      '--out-dir',
      calibOutDir,
      ...(modelArg ? ['--model', modelArg] : []),
      ...(authorFamilyArg ? ['--author-family', authorFamilyArg] : []),
      ...(calibrationBin ? ['--binary', path.resolve(calibrationBin)] : []),
    ];
    const calibRun = await runCommand(process.execPath, calibArgs, { cwd: repoRoot });
    let summary = null;
    try {
      summary = JSON.parse(await fs.readFile(path.join(calibOutDir, 'calibration-summary.json'), 'utf8'));
    } catch {
      // Missing or invalid calibration summary leaves summary null.
    }
    calibrationResult = {
      status: calibRun.code === 0 && summary?.passed === true ? 'pass' : 'fail',
      exitCode: calibRun.code,
      summary: summary
        ? {
          passed: summary.passed,
          zeroFalsePositivePassed: summary.zeroFalsePositivePassed,
          requiredExtensionPassed: summary.requiredExtensionPassed,
          antiExamples: summary.antiExamples,
          positiveControls: summary.positiveControls,
        }
        : null,
    };
  }

  const anyFailed = localeRuns.some((r) => r.status === 'FAIL') || calibrationResult.status === 'fail';
  const allComplete = localeRuns.length === 2
    && localeRuns.every((r) => r.status === 'PASS')
    && unverifiedLocales.length === 0
    && calibrationResult.status === 'pass';

  const overallStatus = anyFailed ? 'FAIL' : (allComplete ? 'PASS' : 'INCOMPLETE');
  const receipt = {
    schemaVersion: 1,
    mode: 'web-e2e',
    suiteVersion: loaded.suite.suiteVersion,
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    commitSha,
    branch,
    project,
    localesExecuted: locales,
    specs: allUniqueSpecs,
    unverifiedLocales,
    overallStatus,
    passed: overallStatus === 'PASS',
    localeRuns,
    calibration: calibrationResult,
  };

  const receiptPath = path.resolve(outPathArg ?? path.join(outDir, 'skydive-golden-receipt.json'));
  await fs.mkdir(path.dirname(receiptPath), { recursive: true });
  await fs.writeFile(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  console.log(`Web E2E Golden Receipt: ${toPortablePath(receiptPath, repoRoot)}`);
  console.log(`Overall: ${overallStatus}`);

  if (overallStatus === 'FAIL' || (strictPass && overallStatus !== 'PASS')) {
    process.exitCode = 1;
  }
}

async function main() {
  const args = parseRepeatedArgs(process.argv.slice(2));
  assertAllowedArgs(args, ALLOWED_ARGS);
  if (getBooleanFlag(args, 'help', false)) {
    usage();
    return;
  }

  const mode = getSingleStringArg(args, 'mode') ?? 'dry-run';
  if (!VALID_RUN_MODES.includes(mode)) {
    throw new Error(`--mode must be one of: ${VALID_RUN_MODES.join(', ')}`);
  }

  const localeArg = (getSingleStringArg(args, 'locale') ?? 'all').toLowerCase();
  if (!VALID_LOCALES.includes(localeArg)) {
    throw new Error(`--locale must be one of: ${VALID_LOCALES.join(', ')}`);
  }

  const strictPass = getBooleanFlag(args, 'strict-pass', false);
  const interactive = getBooleanFlag(args, 'interactive', false);
  const suitePath = path.resolve(getSingleStringArg(args, 'suite') ?? defaultSuitePath);

  const { repoRoot, commitSha, branch } = await resolveGitMeta(process.cwd());
  const loaded = await loadGoldenSuite(suitePath, repoRoot);

  if (mode === 'dry-run') {
    const uniqueSpecs = [...new Set([
      ...loaded.suite.failureScenarios.flatMap((s) => s.specs ?? []),
      ...loaded.suite.multiStateMatrices.flatMap((m) => m.specs ?? []),
    ])].sort();
    const dryReport = {
      dryRun: true,
      mode: 'dry-run',
      commitSha,
      branch,
      suitePath: loaded.suitePortablePath,
      packagedTaskPath: loaded.packagedTaskPortablePath,
      suiteVersion: loaded.suite.suiteVersion,
      locales: loaded.suite.locales,
      failureScenarioCount: loaded.suite.failureScenarios.length,
      multiStateMatrixCount: loaded.suite.multiStateMatrices.length,
      packagedAcceptanceStepCount: loaded.packagedTask.steps.length,
      uniqueE2eSpecs: uniqueSpecs,
      vlmCalibrationManifest: loaded.suite.gates.vlm.calibrationManifest,
      packagedSteps: loaded.packagedTask.steps.map((s) => ({
        order: s.order,
        id: s.id,
        title: s.title,
        relatedPrs: s.relatedPrs,
      })),
    };
    const outArg = getSingleStringArg(args, 'out');
    if (outArg) {
      const outPath = path.resolve(outArg);
      await fs.mkdir(path.dirname(outPath), { recursive: true });
      await fs.writeFile(outPath, `${JSON.stringify(dryReport, null, 2)}\n`, 'utf8');
    }
    console.log(JSON.stringify(dryReport, null, 2));
    return;
  }

  if (mode === 'web-e2e') {
    await runWebE2eMode({
      loaded,
      repoRoot,
      commitSha,
      branch,
      localeArg,
      outDirArg: getSingleStringArg(args, 'out-dir'),
      outPathArg: getSingleStringArg(args, 'out'),
      configRel: assertSafeRepoRelativePath(
        repoRoot,
        getSingleStringArg(args, 'config') ?? defaultPlaywrightConfig,
        '--config',
      ),
      project: (getSingleStringArg(args, 'project') ?? defaultProject).toLowerCase(),
      playwrightBin: getSingleStringArg(args, 'playwright-bin'),
      calibrationBin: getSingleStringArg(args, 'calibration-bin'),
      modelArg: getSingleStringArg(args, 'model'),
      authorFamilyArg: getSingleStringArg(args, 'author-family'),
      strictPass,
    });
    return;
  }

  // mode === 'packaged-acceptance'
  const validStepIds = new Set(loaded.packagedTask.steps.map((s) => s.id));
  const resumeArg = getSingleStringArg(args, 'resume');
  let existingReceipt = null;
  if (resumeArg) {
    existingReceipt = JSON.parse(await fs.readFile(path.resolve(resumeArg), 'utf8'));
  }

  const appPathArg = getSingleStringArg(args, 'app-path');
  const explicitAppVersion = getSingleStringArg(args, 'app-build-version');
  const appIdentity = appPathArg
    ? await computeAppBundleIdentity(appPathArg, repoRoot, explicitAppVersion)
    : null;

  const acceptedExtensions = loaded.packagedTask?.evidenceRequirements?.acceptedExtensions;
  const stepUpdates = parseStepStatusUpdates(asStringList(args['record-step']), validStepIds);
  const evidenceByStep = await resolveEvidenceInputs(
    asStringList(args.evidence),
    validStepIds,
    stepUpdates,
    repoRoot,
    acceptedExtensions,
  );
  const rawNotesMap = parseKeyValueBindings(asStringList(args.note), validStepIds, '--note');
  const notesByStep = new Map(
    [...rawNotesMap.entries()].map(([k, vals]) => [k, vals.join('; ')]),
  );

  if (interactive) {
    await runInteractiveChecklist({
      packagedTask: loaded.packagedTask,
      existingReceipt,
      stepUpdates,
      evidenceByStep,
      notesByStep,
      repoRoot,
    });
  }

  const receipt = buildPackagedAcceptanceReceipt({
    commitSha,
    branch,
    appPath: appPathArg ? path.resolve(appPathArg) : null,
    appBuildVersion: explicitAppVersion,
    appIdentity,
    suiteVersion: loaded.suite.suiteVersion,
    packagedTask: loaded.packagedTask,
    existingReceipt,
    stepUpdates,
    evidenceByStep,
    notesByStep,
    repoRoot,
  });

  const outArg = getSingleStringArg(args, 'out') ?? resumeArg;
  if (outArg) {
    const outPath = path.resolve(outArg);
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await fs.writeFile(outPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
    console.log(`Packaged Acceptance Receipt: ${toPortablePath(outPath, repoRoot)}`);
  }

  printPackagedChecklistSummary(receipt, loaded.packagedTask);

  if (receipt.overallStatus === 'FAIL') {
    console.error('[PACKAGED-ACCEPTANCE] FAIL: one or more acceptance steps failed.');
    process.exitCode = 1;
    return;
  }
  if (receipt.overallStatus === 'INCOMPLETE') {
    console.log(
      `[PACKAGED-ACCEPTANCE] INCOMPLETE: ${receipt.counts.pass}/${receipt.counts.total} steps passed (never falsely marked PASS).`,
    );
    if (strictPass) {
      console.error('[PACKAGED-ACCEPTANCE] Rejected under --strict-pass because checklist is INCOMPLETE.');
      process.exitCode = 1;
    }
    return;
  }
  console.log('[PACKAGED-ACCEPTANCE] PASS: all 9 packaged acceptance steps passed with verified SHA-256 evidence.');
}

main().catch((error) => {
  console.error(sanitizeErrorMessage(error));
  process.exitCode = 1;
});
