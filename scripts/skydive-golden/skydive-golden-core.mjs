import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  assertSafeRepoRelativePath,
  redactCredentialsInText,
  sha256File,
  toPortablePath,
  validatePngBuffer,
  validateVideoBuffer,
} from '../visual-review/visual-review-core.mjs';

export const VALID_STEP_STATUSES = Object.freeze(['pending', 'pass', 'fail', 'skip']);
export const VALID_RUN_MODES = Object.freeze(['dry-run', 'web-e2e', 'packaged-acceptance']);
export const VALID_LOCALES = Object.freeze(['zh', 'en', 'all']);
export const ACCEPTED_EVIDENCE_EXTENSIONS = Object.freeze(['.png', '.webm', '.mp4']);

const VALID_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const EXPECTED_FAILURE_SCENARIO_COUNT = 6;
const EXPECTED_MATRIX_COUNT = 6;
const EXPECTED_PACKAGED_STEP_COUNT = 9;
const HOURS_48_MS = 48 * 60 * 60 * 1000;

async function assertExistingContainedFile(rootDir, relPath, label) {
  const safeRel = assertSafeRepoRelativePath(rootDir, relPath, label);
  const fullPath = path.resolve(rootDir, safeRel);
  let stat;
  try {
    stat = await fs.lstat(fullPath);
  } catch (error) {
    throw new Error(
      `Referenced file missing for ${label}: "${safeRel}"`,
      { cause: error },
    );
  }
  if (stat.isSymbolicLink()) {
    throw new Error(`Referenced file must not be a symlink (${label}): "${safeRel}"`);
  }
  if (!stat.isFile()) {
    throw new Error(`Referenced path is not a regular file (${label}): "${safeRel}"`);
  }
  const realRoot = await fs.realpath(rootDir);
  const realFile = await fs.realpath(fullPath);
  const relBack = path.relative(realRoot, realFile);
  if (!relBack || relBack === '..' || relBack.startsWith(`..${path.sep}`) || path.isAbsolute(relBack)) {
    throw new Error(`Referenced file escapes repository root (${label}): "${safeRel}"`);
  }
  return safeRel;
}

function assertValidUniqueId(id, seen, label) {
  if (typeof id !== 'string' || !VALID_ID_PATTERN.test(id) || id.includes('..')) {
    throw new Error(`Invalid ${label} id: "${String(id)}"`);
  }
  if (seen.has(id)) {
    throw new Error(`Duplicate ${label} id: "${id}"`);
  }
  seen.add(id);
}

function assertBilingualLocales(locales, label) {
  if (!Array.isArray(locales) || !locales.includes('zh') || !locales.includes('en')) {
    throw new Error(`${label} must cover both "zh" and "en" locales`);
  }
}

function assertWebE2eLocales(webE2eLocales, label) {
  if (!Array.isArray(webE2eLocales)) {
    throw new Error(`${label} must declare webE2eLocales array`);
  }
  for (const loc of webE2eLocales) {
    if (loc !== 'zh' && loc !== 'en') {
      throw new Error(`${label} has invalid webE2eLocales entry: "${String(loc)}"`);
    }
  }
}

export async function loadGoldenSuite(suitePath, repoRoot = process.cwd()) {
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedSuite = path.resolve(suitePath);
  const suite = JSON.parse(await fs.readFile(resolvedSuite, 'utf8'));

  if (!suite || typeof suite !== 'object' || Array.isArray(suite)) {
    throw new Error('Golden suite manifest must be a JSON object');
  }
  assertBilingualLocales(suite.locales, 'golden-suite.locales');

  const scenarios = Array.isArray(suite.failureScenarios) ? suite.failureScenarios : [];
  const matrices = Array.isArray(suite.multiStateMatrices) ? suite.multiStateMatrices : [];
  if (scenarios.length !== EXPECTED_FAILURE_SCENARIO_COUNT) {
    throw new Error(
      `Expected exactly ${EXPECTED_FAILURE_SCENARIO_COUNT} failureScenarios, got ${scenarios.length}`,
    );
  }
  if (matrices.length !== EXPECTED_MATRIX_COUNT) {
    throw new Error(
      `Expected exactly ${EXPECTED_MATRIX_COUNT} multiStateMatrices, got ${matrices.length}`,
    );
  }

  const specConfigs = suite.specConfigs ?? {};
  if (typeof specConfigs.defaultConfig === 'string') {
    await assertExistingContainedFile(resolvedRoot, specConfigs.defaultConfig, 'specConfigs.defaultConfig');
  }
  if (specConfigs.overrides && typeof specConfigs.overrides === 'object') {
    for (const [specRel, override] of Object.entries(specConfigs.overrides)) {
      await assertExistingContainedFile(resolvedRoot, specRel, `specConfigs.overrides[${specRel}]`);
      if (typeof override?.config === 'string') {
        await assertExistingContainedFile(
          resolvedRoot,
          override.config,
          `specConfigs.overrides[${specRel}].config`,
        );
      }
    }
  }

  const vlmGate = suite.gates?.vlm ?? {};
  await assertExistingContainedFile(resolvedRoot, vlmGate.evaluatorScript, 'gates.vlm.evaluatorScript');
  await assertExistingContainedFile(resolvedRoot, vlmGate.calibrationRunner, 'gates.vlm.calibrationRunner');
  await assertExistingContainedFile(resolvedRoot, vlmGate.calibrationManifest, 'gates.vlm.calibrationManifest');

  const seenScenarioIds = new Set();
  for (const scenario of scenarios) {
    assertValidUniqueId(scenario.id, seenScenarioIds, 'failureScenario');
    assertBilingualLocales(scenario.locales, `failureScenario:${scenario.id}`);
    assertWebE2eLocales(scenario.webE2eLocales, `failureScenario:${scenario.id}`);
    for (const spec of scenario.specs ?? []) {
      await assertExistingContainedFile(resolvedRoot, spec, `failureScenario:${scenario.id}.specs`);
    }
    for (const unitTest of scenario.unitTests ?? []) {
      await assertExistingContainedFile(resolvedRoot, unitTest, `failureScenario:${scenario.id}.unitTests`);
    }
  }

  const seenMatrixIds = new Set();
  for (const matrix of matrices) {
    assertValidUniqueId(matrix.id, seenMatrixIds, 'multiStateMatrix');
    assertBilingualLocales(matrix.locales, `multiStateMatrix:${matrix.id}`);
    assertWebE2eLocales(matrix.webE2eLocales, `multiStateMatrix:${matrix.id}`);
    for (const spec of matrix.specs ?? []) {
      await assertExistingContainedFile(resolvedRoot, spec, `multiStateMatrix:${matrix.id}.specs`);
    }
    if (typeof matrix.calibrationManifest === 'string' && matrix.calibrationManifest) {
      await assertExistingContainedFile(
        resolvedRoot,
        matrix.calibrationManifest,
        `multiStateMatrix:${matrix.id}.calibrationManifest`,
      );
    }
  }

  const pkgRef = suite.packagedAcceptanceTask;
  if (!pkgRef || typeof pkgRef.manifestFile !== 'string') {
    throw new Error('golden-suite.json missing packagedAcceptanceTask.manifestFile');
  }
  const suiteDir = path.dirname(resolvedSuite);
  const packagedTaskRelToRepo = path.relative(resolvedRoot, path.resolve(suiteDir, pkgRef.manifestFile))
    .split(path.sep)
    .join('/');
  await assertExistingContainedFile(resolvedRoot, packagedTaskRelToRepo, 'packagedAcceptanceTask.manifestFile');
  const packagedTask = JSON.parse(
    await fs.readFile(path.resolve(suiteDir, pkgRef.manifestFile), 'utf8'),
  );

  const steps = Array.isArray(packagedTask.steps) ? packagedTask.steps : [];
  if (steps.length !== EXPECTED_PACKAGED_STEP_COUNT) {
    throw new Error(
      `Expected exactly ${EXPECTED_PACKAGED_STEP_COUNT} packaged acceptance steps, got ${steps.length}`,
    );
  }
  if (pkgRef.requiredSteps !== steps.length) {
    throw new Error(
      `packagedAcceptanceTask.requiredSteps (${pkgRef.requiredSteps}) does not match steps.length (${steps.length})`,
    );
  }
  const seenStepIds = new Set();
  for (const step of steps) {
    assertValidUniqueId(step.id, seenStepIds, 'packagedAcceptanceStep');
    assertBilingualLocales(step.locales, `packagedAcceptanceStep:${step.id}`);
  }

  for (const scenario of scenarios) {
    for (const stepId of scenario.packagedStepIds ?? []) {
      if (!seenStepIds.has(stepId)) {
        throw new Error(
          `failureScenario:${scenario.id} references unknown packagedStepId "${stepId}"`,
        );
      }
    }
  }

  return {
    suite,
    packagedTask,
    suitePortablePath: toPortablePath(resolvedSuite, resolvedRoot),
    packagedTaskPortablePath: toPortablePath(path.resolve(suiteDir, pkgRef.manifestFile), resolvedRoot),
  };
}

export async function verifyEvidenceFile(
  filePath,
  repoRoot = process.cwd(),
  { acceptedExtensions = ACCEPTED_EVIDENCE_EXTENSIONS } = {},
) {
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.includes('\0')) {
    throw new Error('Evidence path must be a non-empty file path');
  }
  const resolved = path.resolve(filePath);
  const stat = await fs.lstat(resolved);
  if (stat.isSymbolicLink()) {
    throw new Error(`Evidence file must not be a symbolic link: ${path.basename(resolved)}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Evidence path is not a regular file: ${path.basename(resolved)}`);
  }
  const ext = path.extname(resolved).toLowerCase();
  const normalizedAllowed = acceptedExtensions.map((item) => String(item).toLowerCase());
  if (!normalizedAllowed.includes(ext)) {
    throw new Error(
      `Unsupported evidence file extension "${ext || '(none)'}" for ${path.basename(resolved)}: allowed extensions are ${normalizedAllowed.join(', ')}`,
    );
  }
  const buffer = await fs.readFile(resolved);
  if (buffer.byteLength === 0) {
    throw new Error(`Evidence file is empty: ${path.basename(resolved)}`);
  }
  let kind;
  let dimensions = null;
  if (ext === '.png') {
    dimensions = validatePngBuffer(buffer, path.basename(resolved));
    kind = 'screenshot';
  } else if (ext === '.webm' || ext === '.mp4') {
    validateVideoBuffer(buffer, ext, path.basename(resolved));
    kind = 'video';
  } else {
    throw new Error(`Unsupported evidence type for extension "${ext}": ${path.basename(resolved)}`);
  }
  const digest = await sha256File(resolved, { baseDir: repoRoot });
  return {
    kind,
    ext,
    path: digest.path,
    basename: digest.basename,
    sha256: digest.sha256,
    bytes: digest.bytes,
    ...(dimensions ? { width: dimensions.width, height: dimensions.height } : {}),
  };
}

export async function computeAppBundleIdentity(
  appPath,
  repoRoot = process.cwd(),
  explicitBuildVersion = null,
) {
  if (typeof appPath !== 'string' || !appPath.trim() || appPath.includes('\0')) {
    throw new Error('--app-path must be a non-empty path');
  }
  const resolved = path.resolve(appPath);
  const stat = await fs.lstat(resolved);
  if (stat.isSymbolicLink()) {
    throw new Error(`--app-path must not be a symbolic link: ${path.basename(resolved)}`);
  }
  const realResolved = await fs.realpath(resolved);
  const pathFingerprint = crypto.createHash('sha256').update(realResolved, 'utf8').digest('hex');
  const portablePath = toPortablePath(resolved, repoRoot);

  let detectedVersion = explicitBuildVersion ? String(explicitBuildVersion).trim() : null;
  let bundleFingerprint = null;
  let fingerprintSource = 'path-and-version';

  if (stat.isDirectory()) {
    const plistPath = path.join(resolved, 'Contents', 'Info.plist');
    let plistBuf = null;
    try {
      const plistStat = await fs.lstat(plistPath);
      if (plistStat.isFile() && !plistStat.isSymbolicLink()) {
        plistBuf = await fs.readFile(plistPath);
      }
    } catch {
      // Directory without Contents/Info.plist falls back to path-and-version binding.
    }
    if (plistBuf) {
      if (!detectedVersion) {
        const match = plistBuf
          .toString('utf8')
          .match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/i);
        if (match) detectedVersion = match[1].trim();
      }
      const hash = crypto.createHash('sha256');
      hash.update('Contents/Info.plist\0');
      hash.update(plistBuf);
      const macosDir = path.join(resolved, 'Contents', 'MacOS');
      try {
        const entries = (await fs.readdir(macosDir, { withFileTypes: true }))
          .filter((e) => e.isFile() && !e.isSymbolicLink())
          .sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          const binBuf = await fs.readFile(path.join(macosDir, entry.name));
          hash.update(`Contents/MacOS/${entry.name}\0`);
          hash.update(binBuf);
        }
      } catch {
        // Optional Contents/MacOS directory.
      }
      bundleFingerprint = hash.digest('hex');
      fingerprintSource = 'macos-app-bundle';
    }
  } else if (stat.isFile()) {
    const fileBuf = await fs.readFile(resolved);
    bundleFingerprint = crypto.createHash('sha256').update(fileBuf).digest('hex');
    fingerprintSource = 'file-sha256';
  }

  return {
    portablePath,
    buildVersion: detectedVersion,
    pathFingerprint,
    bundleFingerprint,
    fingerprintSource,
  };
}

export function parseKeyValueBindings(rawItems, validKeys, optionName) {
  const result = new Map();
  for (const raw of rawItems) {
    const eqIndex = raw.indexOf('=');
    if (eqIndex <= 0 || eqIndex === raw.length - 1) {
      throw new Error(`Invalid ${optionName} format "${raw}": expected <stepId>=<value>`);
    }
    const key = raw.slice(0, eqIndex).trim();
    const value = raw.slice(eqIndex + 1).trim();
    if (!validKeys.has(key)) {
      throw new Error(`Unknown step id "${key}" in ${optionName}`);
    }
    if (!result.has(key)) result.set(key, []);
    result.get(key).push(value);
  }
  return result;
}

export function parseStepStatusUpdates(rawRecords, validStepIds) {
  const grouped = parseKeyValueBindings(rawRecords, validStepIds, '--record-step');
  const allowed = new Set(['pass', 'fail', 'skip']);
  const updates = new Map();
  for (const [stepId, values] of grouped.entries()) {
    if (values.length > 1) {
      throw new Error(`Duplicate --record-step for "${stepId}"`);
    }
    const status = values[0].toLowerCase();
    if (!allowed.has(status)) {
      throw new Error(
        `Invalid status "${values[0]}" for step "${stepId}": must be pass, fail, or skip`,
      );
    }
    updates.set(stepId, status);
  }
  return updates;
}

export function buildPackagedAcceptanceReceipt({
  commitSha,
  branch,
  appPath = null,
  appBuildVersion = null,
  appIdentity = null,
  suiteVersion,
  packagedTask,
  existingReceipt = null,
  stepUpdates = new Map(),
  evidenceByStep = new Map(),
  notesByStep = new Map(),
  repoRoot = process.cwd(),
  recordedAt = new Date().toISOString(),
}) {
  if (typeof commitSha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(commitSha.trim())) {
    throw new Error(`Invalid commit SHA: "${String(commitSha)}"`);
  }
  const normalizedSha = commitSha.trim();
  const acceptedExts = Array.isArray(packagedTask?.evidenceRequirements?.acceptedExtensions)
    ? packagedTask.evidenceRequirements.acceptedExtensions.map((e) => String(e).toLowerCase())
    : [...ACCEPTED_EVIDENCE_EXTENSIONS];

  const incomingApp = appIdentity
    ? {
      portablePath: appIdentity.portablePath ?? null,
      buildVersion: appIdentity.buildVersion ?? appBuildVersion ?? null,
      pathFingerprint: appIdentity.pathFingerprint ?? null,
      bundleFingerprint: appIdentity.bundleFingerprint ?? null,
      fingerprintSource: appIdentity.fingerprintSource ?? null,
    }
    : (appPath || appBuildVersion
      ? {
        portablePath: appPath ? toPortablePath(appPath, repoRoot) : null,
        buildVersion: appBuildVersion ?? null,
        pathFingerprint: null,
        bundleFingerprint: null,
        fingerprintSource: 'path-and-version',
      }
      : null);

  if (existingReceipt) {
    if (existingReceipt.mode !== 'packaged-acceptance') {
      throw new Error('Cannot resume receipt with mismatched mode');
    }
    if (existingReceipt.commitSha !== normalizedSha) {
      throw new Error(
        `Cannot resume receipt across different commits: existing=${existingReceipt.commitSha}, current=${normalizedSha}`,
      );
    }
    const prevApp = existingReceipt.app ?? {};
    if (incomingApp) {
      if (prevApp.portablePath && incomingApp.portablePath && prevApp.portablePath !== incomingApp.portablePath) {
        throw new Error(
          `Cannot resume receipt across different app targets: existing="${prevApp.portablePath}", current="${incomingApp.portablePath}"`,
        );
      }
      if (prevApp.pathFingerprint && incomingApp.pathFingerprint && prevApp.pathFingerprint !== incomingApp.pathFingerprint) {
        throw new Error('Cannot resume receipt across different app paths (pathFingerprint mismatch)');
      }
      if (prevApp.buildVersion && incomingApp.buildVersion && prevApp.buildVersion !== incomingApp.buildVersion) {
        throw new Error(
          `Cannot resume receipt across different app build versions: existing="${prevApp.buildVersion}", current="${incomingApp.buildVersion}"`,
        );
      }
      if (prevApp.bundleFingerprint && incomingApp.bundleFingerprint && prevApp.bundleFingerprint !== incomingApp.bundleFingerprint) {
        throw new Error('Cannot resume receipt across different packaged app binaries (bundleFingerprint mismatch)');
      }
    }
  }

  const existingById = new Map(
    (Array.isArray(existingReceipt?.steps) ? existingReceipt.steps : []).map((s) => [s.id, s]),
  );

  const steps = [];
  for (const stepDef of packagedTask.steps) {
    const prev = existingById.get(stepDef.id);
    const updatedStatus = stepUpdates.get(stepDef.id);
    const status = updatedStatus ?? prev?.status ?? 'pending';
    if (!VALID_STEP_STATUSES.includes(status)) {
      throw new Error(`Invalid step status "${status}" for ${stepDef.id}`);
    }

    const prevEvidence = Array.isArray(prev?.evidence) ? prev.evidence : [];
    const addedEvidence = evidenceByStep.get(stepDef.id) ?? [];
    const evidenceByHash = new Map();
    for (const entry of [...prevEvidence, ...addedEvidence]) {
      const ext = typeof entry?.ext === 'string'
        ? entry.ext.toLowerCase()
        : path.extname(String(entry?.basename ?? '')).toLowerCase();
      const validKind = (entry?.kind === 'screenshot' && ext === '.png')
        || (entry?.kind === 'video' && (ext === '.webm' || ext === '.mp4'));
      if (
        !entry
        || !validKind
        || !acceptedExts.includes(ext)
        || typeof entry.sha256 !== 'string'
        || !/^[a-f0-9]{64}$/i.test(entry.sha256)
        || !(typeof entry.bytes === 'number' && entry.bytes > 0)
        || typeof entry.basename !== 'string'
        || !entry.basename.trim()
      ) {
        throw new Error(`Invalid or unsupported evidence entry for step "${stepDef.id}"`);
      }
      evidenceByHash.set(`${entry.sha256}:${entry.basename}`, entry);
    }
    const mergedEvidence = [...evidenceByHash.values()];

    if (status === 'pass') {
      if (mergedEvidence.length === 0) {
        throw new Error(
          `Step "${stepDef.id}" cannot be marked "pass" without at least one verified screenshot/video evidence file`,
        );
      }
      const requiredTypes = Array.isArray(stepDef.requiredEvidenceTypes)
        ? stepDef.requiredEvidenceTypes
        : [];
      const presentKinds = new Set(mergedEvidence.map((e) => e.kind));
      const missingTypes = requiredTypes.filter((reqType) => !presentKinds.has(reqType));
      if (missingTypes.length > 0) {
        throw new Error(
          `Step "${stepDef.id}" cannot be marked "pass": missing required evidence type(s): ${missingTypes.join(', ')}`,
        );
      }
    }

    const updatedNote = notesByStep.get(stepDef.id);
    const note = updatedNote ?? prev?.note ?? null;
    const stepRecordedAt = updatedStatus || addedEvidence.length > 0 || updatedNote
      ? recordedAt
      : (prev?.recordedAt ?? null);

    steps.push({
      id: stepDef.id,
      order: stepDef.order,
      title: stepDef.title,
      defectFamily: stepDef.defectFamily,
      status,
      recordedAt: stepRecordedAt,
      note,
      evidence: mergedEvidence,
    });
  }

  const counts = {
    total: steps.length,
    pass: steps.filter((s) => s.status === 'pass').length,
    fail: steps.filter((s) => s.status === 'fail').length,
    skip: steps.filter((s) => s.status === 'skip').length,
    pending: steps.filter((s) => s.status === 'pending').length,
  };

  let overallStatus;
  if (counts.fail > 0) {
    overallStatus = 'FAIL';
  } else if (counts.pass === counts.total) {
    overallStatus = 'PASS';
  } else {
    overallStatus = 'INCOMPLETE';
  }

  const prevApp = existingReceipt?.app ?? {};
  const resolvedApp = {
    portablePath: incomingApp?.portablePath ?? prevApp.portablePath ?? null,
    buildVersion: incomingApp?.buildVersion ?? prevApp.buildVersion ?? null,
    pathFingerprint: incomingApp?.pathFingerprint ?? prevApp.pathFingerprint ?? null,
    bundleFingerprint: incomingApp?.bundleFingerprint ?? prevApp.bundleFingerprint ?? null,
    fingerprintSource: incomingApp?.fingerprintSource ?? prevApp.fingerprintSource ?? null,
  };

  return {
    schemaVersion: 1,
    mode: 'packaged-acceptance',
    taskId: packagedTask.taskId,
    suiteVersion,
    generatedAt: recordedAt,
    platform: process.platform,
    commitSha: normalizedSha,
    branch: branch ?? existingReceipt?.branch ?? null,
    app: resolvedApp,
    overallStatus,
    passed: overallStatus === 'PASS',
    counts,
    steps,
  };
}

function normalizeSpecMatchKey(specPath) {
  return String(specPath ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
}

function testMatchesSpec(testCase, expectedSpec) {
  const normExpected = normalizeSpecMatchKey(expectedSpec);
  const baseExpected = path.posix.basename(normExpected);
  const withoutE2ePrefix = normExpected.startsWith('tests/e2e/')
    ? normExpected.slice('tests/e2e/'.length)
    : normExpected;
  let tuple = [];
  try {
    const parsed = JSON.parse(testCase.id);
    if (Array.isArray(parsed)) tuple = parsed.map((v) => normalizeSpecMatchKey(v));
  } catch {
    tuple = [normalizeSpecMatchKey(testCase.id)];
  }
  const candidates = [tuple[0], tuple[2]].filter(Boolean);
  return candidates.some((cand) => (
    cand === normExpected
    || cand === withoutE2ePrefix
    || cand.endsWith(`/${normExpected}`)
    || cand.endsWith(`/${withoutE2ePrefix}`)
    || cand === baseExpected
  ));
}

export function evaluateWebE2eSpecCoverage(expectedSpecs, parsedReports) {
  const allTests = [];
  let topLevelErrors = 0;
  let flakyTotal = 0;
  for (const report of parsedReports) {
    if (!report) continue;
    topLevelErrors += Number(report.topLevelErrors ?? 0);
    flakyTotal += Number(report.flaky ?? 0);
    if (Array.isArray(report.tests)) allTests.push(...report.tests);
  }

  const perSpec = [];
  const missingSpecs = [];
  const skippedSpecs = [];
  const failedSpecs = [];
  const flakySpecs = [];

  for (const spec of expectedSpecs) {
    const matched = allTests.filter((t) => testMatchesSpec(t, spec));
    const passedCount = matched.filter((t) => t.isPassed && !t.isSkipped).length;
    const failedCount = matched.filter((t) => t.status === 'unexpected').length;
    const skippedCount = matched.filter((t) => t.isSkipped).length;
    const flakyCount = matched.filter((t) => t.status === 'flaky').length;

    if (matched.length === 0 || passedCount === 0) {
      if (failedCount === 0 && skippedCount === 0) missingSpecs.push(spec);
    }
    if (skippedCount > 0) skippedSpecs.push(spec);
    if (failedCount > 0) failedSpecs.push(spec);
    if (flakyCount > 0) flakySpecs.push(spec);

    perSpec.push({
      spec,
      executed: matched.length,
      passed: passedCount,
      failed: failedCount,
      skipped: skippedCount,
      flaky: flakyCount,
    });
  }

  const complete = topLevelErrors === 0
    && flakyTotal === 0
    && failedSpecs.length === 0
    && missingSpecs.length === 0
    && skippedSpecs.length === 0
    && flakySpecs.length === 0;

  return {
    topLevelErrors,
    flakyTotal,
    missingSpecs,
    skippedSpecs,
    failedSpecs,
    flakySpecs,
    perSpec,
    complete,
  };
}

export function toIsoWeekKey(isoTimestamp) {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ISO timestamp: "${String(isoTimestamp)}"`);
  }
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((utc.getTime() - yearStart.getTime()) / 86_400_000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function parseDefectsJsonl(rawText, sourceLabel = 'defects.jsonl') {
  const defects = [];
  const seenIds = new Set();
  const lines = String(rawText ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (error) {
      throw new Error(
        `Malformed JSON on line ${i + 1} of ${sourceLabel}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Expected JSON object on line ${i + 1} of ${sourceLabel}`);
    }
    const id = String(parsed.id ?? '').trim();
    if (!id) throw new Error(`Missing defect id on line ${i + 1} of ${sourceLabel}`);
    if (seenIds.has(id)) throw new Error(`Duplicate defect id "${id}" in ${sourceLabel}`);
    seenIds.add(id);

    const severity = String(parsed.severity ?? '').trim().toUpperCase();
    if (!['P0', 'P1', 'P2', 'P3'].includes(severity)) {
      throw new Error(`Invalid severity "${String(parsed.severity)}" for defect "${id}"`);
    }
    const owner = String(parsed.owner ?? '').trim();
    if (!owner) throw new Error(`Missing owner for defect "${id}"`);
    const reportedMs = Date.parse(String(parsed.reportedAt ?? ''));
    if (!Number.isFinite(reportedMs)) {
      throw new Error(`Invalid reportedAt timestamp for defect "${id}"`);
    }
    let resolvedMs = null;
    if (parsed.resolvedAt !== undefined && parsed.resolvedAt !== null && parsed.resolvedAt !== '') {
      resolvedMs = Date.parse(String(parsed.resolvedAt));
      if (!Number.isFinite(resolvedMs)) {
        throw new Error(`Invalid resolvedAt timestamp for defect "${id}"`);
      }
      if (resolvedMs < reportedMs) {
        throw new Error(`resolvedAt precedes reportedAt for defect "${id}"`);
      }
    }
    const status = String(parsed.status ?? (resolvedMs !== null ? 'resolved' : 'open')).trim().toLowerCase();
    const familyKey = String(parsed.defectFamily ?? parsed.calibrationId ?? '').trim() || null;

    defects.push({
      id,
      owner,
      severity,
      status,
      reportedAt: new Date(reportedMs).toISOString(),
      reportedMs,
      resolvedAt: resolvedMs !== null ? new Date(resolvedMs).toISOString() : null,
      resolvedMs,
      defectFamily: familyKey,
      reopened: parsed.reopened === true || parsed.isRecurrence === true,
    });
  }
  return defects;
}

export function computeUxMetrics({
  receipts = [],
  defects = [],
  nowIso = new Date().toISOString(),
}) {
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) {
    throw new Error(`Invalid --now timestamp: "${String(nowIso)}"`);
  }

  // 1. Weekly real-device defects by owner & severity
  const weeklyMap = new Map();
  for (const defect of defects) {
    const isoWeek = toIsoWeekKey(defect.reportedAt);
    const bucketKey = `${isoWeek}::${defect.owner}`;
    if (!weeklyMap.has(bucketKey)) {
      weeklyMap.set(bucketKey, {
        isoWeek,
        owner: defect.owner,
        P0: 0,
        P1: 0,
        P2: 0,
        P3: 0,
        total: 0,
      });
    }
    const bucket = weeklyMap.get(bucketKey);
    bucket[defect.severity] += 1;
    bucket.total += 1;
  }
  const weeklyByOwner = [...weeklyMap.values()].sort((a, b) => (
    a.isoWeek.localeCompare(b.isoWeek) || a.owner.localeCompare(b.owner)
  ));

  // 2. High-priority (P0/P1) 48h clearance rate
  const highPriority = defects.filter((d) => d.severity === 'P0' || d.severity === 'P1');
  let resolvedWithin48h = 0;
  let resolvedOver48h = 0;
  let openWithin48h = 0;
  let openOver48h = 0;
  for (const d of highPriority) {
    const isResolved = d.status === 'resolved' && d.resolvedMs !== null;
    if (isResolved) {
      if (d.resolvedMs - d.reportedMs <= HOURS_48_MS) resolvedWithin48h += 1;
      else resolvedOver48h += 1;
    } else if (nowMs - d.reportedMs <= HOURS_48_MS) {
      openWithin48h += 1;
    } else {
      openOver48h += 1;
    }
  }
  const maturedHighPriority = highPriority.length - openWithin48h;

  // 3. Recurrence rate (same defectFamily/calibrationId re-appearing after an earlier resolution, or flagged reopened)
  const byFamily = new Map();
  for (const d of defects) {
    if (!d.defectFamily) continue;
    if (!byFamily.has(d.defectFamily)) byFamily.set(d.defectFamily, []);
    byFamily.get(d.defectFamily).push(d);
  }

  const recurredDefectIds = new Set();
  const closedFamilies = new Set();
  const recurredFamilies = new Set();

  for (const [family, list] of byFamily.entries()) {
    const sorted = [...list].sort((a, b) => a.reportedMs - b.reportedMs);
    let earliestResolvedMs = null;
    for (const item of sorted) {
      if (item.reopened || (earliestResolvedMs !== null && item.reportedMs >= earliestResolvedMs)) {
        recurredDefectIds.add(item.id);
        recurredFamilies.add(family);
        if (item.reopened) {
          // A reopened defect proves the family was previously closed before reopening.
          closedFamilies.add(family);
        }
      }
      if (item.status === 'resolved' && item.resolvedMs !== null) {
        closedFamilies.add(family);
        if (earliestResolvedMs === null || item.resolvedMs < earliestResolvedMs) {
          earliestResolvedMs = item.resolvedMs;
        }
      }
    }
  }
  for (const d of defects) {
    if (d.reopened) recurredDefectIds.add(d.id);
  }

  // 4. Receipts overview
  const receiptsByStatus = { PASS: 0, INCOMPLETE: 0, FAIL: 0 };
  const receiptsByMode = {};
  let latestReceipt = null;
  for (const receipt of receipts) {
    const st = String(receipt?.overallStatus ?? 'INCOMPLETE').toUpperCase();
    if (st in receiptsByStatus) receiptsByStatus[st] += 1;
    const mode = String(receipt?.mode ?? 'unknown');
    receiptsByMode[mode] = (receiptsByMode[mode] ?? 0) + 1;
    if (
      !latestReceipt
      || Date.parse(String(receipt?.generatedAt ?? '')) > Date.parse(String(latestReceipt?.generatedAt ?? ''))
    ) {
      latestReceipt = receipt;
    }
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date(nowMs).toISOString(),
    hasData: receipts.length > 0 || defects.length > 0,
    receiptsSummary: {
      total: receipts.length,
      byStatus: receiptsByStatus,
      byMode: receiptsByMode,
      latest: latestReceipt
        ? {
          mode: latestReceipt.mode ?? null,
          commitSha: latestReceipt.commitSha ?? null,
          overallStatus: latestReceipt.overallStatus ?? null,
          generatedAt: latestReceipt.generatedAt ?? null,
          counts: latestReceipt.counts ?? null,
        }
        : null,
    },
    defectsSummary: {
      total: defects.length,
      weeklyByOwner,
      highPriority48hClearance: {
        total: highPriority.length,
        maturedTotal: maturedHighPriority,
        resolvedWithin48h,
        resolvedOver48h,
        openWithin48h,
        openOver48h,
        rate: highPriority.length === 0 ? null : resolvedWithin48h / highPriority.length,
        maturedRate: maturedHighPriority === 0 ? null : resolvedWithin48h / maturedHighPriority,
      },
      recurrence: {
        totalDefects: defects.length,
        recurredDefects: recurredDefectIds.size,
        recurredDefectIds: [...recurredDefectIds].sort(),
        recurrenceRate: defects.length === 0 ? null : recurredDefectIds.size / defects.length,
        closedFamilies: closedFamilies.size,
        recurredFamilies: recurredFamilies.size,
        familyRecurrenceRate: closedFamilies.size === 0 ? null : recurredFamilies.size / closedFamilies.size,
      },
    },
  };
}

function formatPercent(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/A (no data)';
  return `${(value * 100).toFixed(1)}%`;
}

export function renderUxMetricsMarkdown(metrics) {
  const lines = [
    '# Skydive Golden Real-Device UX Metrics Dashboard',
    '',
    `- Generated At: \`${metrics.generatedAt}\``,
    `- Data Status: ${metrics.hasData ? 'real receipts/defects loaded' : 'no data'}`,
    '',
    '## 1. Golden & Packaged Acceptance Receipts',
    '',
  ];

  if (metrics.receiptsSummary.total === 0) {
    lines.push('_no data — no `skydive-golden-receipt*.json` files found in `--receipts-dir`._', '');
  } else {
    const r = metrics.receiptsSummary;
    lines.push(
      `- Total Receipts: **${r.total}** (PASS: ${r.byStatus.PASS}, INCOMPLETE: ${r.byStatus.INCOMPLETE}, FAIL: ${r.byStatus.FAIL})`,
      r.latest
        ? `- Latest Receipt: mode=\`${r.latest.mode}\`, sha=\`${r.latest.commitSha}\`, status=\`${r.latest.overallStatus}\`, at=\`${r.latest.generatedAt}\``
        : '- Latest Receipt: N/A',
      '',
    );
  }

  lines.push('## 2. Weekly Real-Device Defects by Owner', '');
  const weekly = metrics.defectsSummary.weeklyByOwner;
  if (weekly.length === 0) {
    lines.push('_no data — no defect records found._', '');
  } else {
    lines.push('| ISO Week | Owner | P0 | P1 | P2 | P3 | Total |');
    lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: |');
    for (const row of weekly) {
      lines.push(`| ${row.isoWeek} | ${row.owner} | ${row.P0} | ${row.P1} | ${row.P2} | ${row.P3} | ${row.total} |`);
    }
    lines.push('');
  }

  const hp = metrics.defectsSummary.highPriority48hClearance;
  lines.push(
    '## 3. High-Priority (P0/P1) 48h Clearance Rate',
    '',
    `- Total P0/P1: **${hp.total}** (Matured: **${hp.maturedTotal}**)`,
    `- Resolved <= 48h: **${hp.resolvedWithin48h}** | Resolved > 48h: **${hp.resolvedOver48h}** | Open <= 48h: **${hp.openWithin48h}** | Open > 48h (SLA Breached): **${hp.openOver48h}**`,
    `- Clearance Rate (All P0/P1): **${formatPercent(hp.rate)}**`,
    `- Clearance Rate (Matured P0/P1): **${formatPercent(hp.maturedRate)}**`,
    '',
  );

  const rec = metrics.defectsSummary.recurrence;
  lines.push(
    '## 4. Defect Recurrence Rate',
    '',
    `- Recurred Defects: **${rec.recurredDefects}/${rec.totalDefects}** (${formatPercent(rec.recurrenceRate)})`,
    `- Recurred Closed Families: **${rec.recurredFamilies}/${rec.closedFamilies}** (${formatPercent(rec.familyRecurrenceRate)})`,
    '',
  );

  return `${lines.join('\n')}\n`;
}

export function sanitizeErrorMessage(error) {
  const msg = error instanceof Error ? error.message : String(error);
  return redactCredentialsInText(msg);
}
