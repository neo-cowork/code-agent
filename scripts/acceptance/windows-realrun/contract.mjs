import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const SPEC_PATH = path.join(moduleDir, 'scenario-spec.json');
export const SCENARIO_SPEC = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));

const PNG_MAGIC_HEX = '89504e470d0a1a0a';
const MIN_FULLSCREEN_WIDTH = 800;
const MIN_FULLSCREEN_HEIGHT = 600;
const SHA1_RE = /^[0-9a-f]{40}$/i;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const VERSION_TOKEN_RE = /(\d+)\.(\d+)\.(\d+)\.(\d+)/;

export function buildEvidenceKey(testedSha, installerSha256, scenario) {
  return `${String(testedSha).toLowerCase()}:${String(installerSha256).toLowerCase()}:${scenario}`;
}

export function readUtf8StripBom(filePath) {
  return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function parseBrowserBuildVersion(rawText) {
  if (typeof rawText !== 'string') return null;
  const match = VERSION_TOKEN_RE.exec(rawText);
  if (!match) return null;
  return {
    full: `${match[1]}.${match[2]}.${match[3]}.${match[4]}`,
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    build: Number.parseInt(match[3], 10),
    patch: Number.parseInt(match[4], 10),
  };
}

export function checkDriverRuntimeCompatibility(webview2RuntimeRaw, edgeDriverRaw) {
  const runtime = parseBrowserBuildVersion(webview2RuntimeRaw);
  const driver = parseBrowserBuildVersion(edgeDriverRaw);
  if (!runtime) {
    return {
      compatible: false,
      errorCode: 'WEBVIEW2_RUNTIME_VERSION_INVALID',
      reason: `Unable to parse WebView2 runtime version from "${webview2RuntimeRaw ?? ''}"`,
      runtimeVersion: null,
      driverVersion: driver?.full ?? null,
    };
  }
  if (!driver) {
    return {
      compatible: false,
      errorCode: 'EDGEDRIVER_VERSION_INVALID',
      reason: `Unable to parse EdgeDriver version from "${edgeDriverRaw ?? ''}"`,
      runtimeVersion: runtime.full,
      driverVersion: null,
    };
  }
  if (runtime.major !== driver.major) {
    return {
      compatible: false,
      errorCode: 'WEBVIEW2_DRIVER_MISMATCH',
      reason: `WebView2 runtime ${runtime.full} (major ${runtime.major}) does not match EdgeDriver ${driver.full} (major ${driver.major})`,
      runtimeVersion: runtime.full,
      driverVersion: driver.full,
    };
  }
  return {
    compatible: true,
    errorCode: null,
    reason: null,
    runtimeVersion: runtime.full,
    driverVersion: driver.full,
  };
}

export function inspectPngFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, error: `missing PNG file: ${filePath}` };
  }
  const buf = fs.readFileSync(filePath);
  if (buf.length < 33 || buf.subarray(0, 8).toString('hex') !== PNG_MAGIC_HEX) {
    return { ok: false, error: `invalid PNG header: ${filePath}` };
  }
  const chunks = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const chunkEnd = offset + 12 + length;
    if (chunkEnd > buf.length) {
      return { ok: false, error: `truncated PNG chunk at offset ${offset}: ${filePath}` };
    }
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    offset = chunkEnd;
    if (type === 'IEND') break;
  }
  if (chunks[0]?.type !== 'IHDR' || chunks.at(-1)?.type !== 'IEND' || chunks[0].data.length < 8) {
    return { ok: false, error: `incomplete PNG structure (expected IHDR..IEND): ${filePath}` };
  }
  const width = chunks[0].data.readUInt32BE(0);
  const height = chunks[0].data.readUInt32BE(4);
  if (width < MIN_FULLSCREEN_WIDTH || height < MIN_FULLSCREEN_HEIGHT) {
    return {
      ok: false,
      error: `PNG dimensions ${width}x${height} are below full-screen minimum ${MIN_FULLSCREEN_WIDTH}x${MIN_FULLSCREEN_HEIGHT}: ${filePath}`,
    };
  }
  return {
    ok: true,
    width,
    height,
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

function listNonEmptyFilesRecursive(dirPath, rootDir = dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listNonEmptyFilesRecursive(full, rootDir));
    } else if (entry.isFile() && fs.statSync(full).size > 0) {
      results.push(path.relative(rootDir, full).split(path.sep).join('/'));
    }
  }
  return results.sort();
}

function validateStepContract(stepSpec, stepActual, evidenceDir, errors) {
  const prefix = `step[${stepSpec.id}]`;
  if (!stepActual || typeof stepActual !== 'object') {
    errors.push(`${prefix}: missing step result entry`);
    return;
  }
  if (stepActual.passed !== true) {
    errors.push(`${prefix}: step passed must be true (got ${String(stepActual.passed)})`);
  }
  if (stepActual.assertedScreen !== stepSpec.assertedScreen) {
    errors.push(`${prefix}: assertedScreen mismatch (expected "${stepSpec.assertedScreen}", got "${stepActual.assertedScreen ?? ''}")`);
  }
  if (stepActual.screenshot !== stepSpec.screenshot) {
    errors.push(`${prefix}: screenshot path mismatch (expected "${stepSpec.screenshot}", got "${stepActual.screenshot ?? ''}")`);
  }

  const pngPath = path.join(evidenceDir, stepSpec.screenshot);
  const pngCheck = inspectPngFile(pngPath);
  if (!pngCheck.ok) {
    errors.push(`${prefix}: ${pngCheck.error}`);
  } else if (
    typeof stepActual.screenshotSha256 === 'string'
    && stepActual.screenshotSha256.toLowerCase() !== pngCheck.sha256
  ) {
    errors.push(`${prefix}: screenshotSha256 does not match actual PNG on disk (${stepSpec.screenshot})`);
  } else if (typeof stepActual.screenshotSha256 !== 'string' || !SHA256_RE.test(stepActual.screenshotSha256)) {
    errors.push(`${prefix}: missing valid screenshotSha256`);
  }

  const dom = stepActual.dom;
  if (!dom || typeof dom !== 'object') {
    errors.push(`${prefix}: missing observed dom assertion payload`);
  } else if (stepSpec.id === 'ctrl-p-expanded-sidebar' || stepSpec.id === 'ctrl-p-collapsed-sidebar') {
    if (dom.sidebarCollapsed !== stepSpec.expectedSidebarCollapsed) {
      errors.push(`${prefix}: dom.sidebarCollapsed expected ${stepSpec.expectedSidebarCollapsed}, got ${String(dom.sidebarCollapsed)}`);
    }
    if (dom.sessionSearchDialogOpen !== true) {
      errors.push(`${prefix}: dom.sessionSearchDialogOpen must be true`);
    }
    if (dom.inputFocused !== true) {
      errors.push(`${prefix}: dom.inputFocused must be true`);
    }
    if (dom.seededConversationListed !== true) {
      errors.push(`${prefix}: dom.seededConversationListed must be true`);
    }
  } else if (stepSpec.id === 'ctrl-f-in-session-find') {
    if (dom.activeConversationTitle !== SCENARIO_SPEC.seededConversation.title) {
      errors.push(`${prefix}: dom.activeConversationTitle must match "${SCENARIO_SPEC.seededConversation.title}"`);
    }
    if (dom.conversationContainsKnownMessage !== true) {
      errors.push(`${prefix}: dom.conversationContainsKnownMessage must be true`);
    }
    if (dom.findBarOpen !== true) {
      errors.push(`${prefix}: dom.findBarOpen must be true`);
    }
    if (dom.inputFocused !== true) {
      errors.push(`${prefix}: dom.inputFocused must be true`);
    }
    if (dom.searchQuery !== SCENARIO_SPEC.seededConversation.knownPhrase) {
      errors.push(`${prefix}: dom.searchQuery must match "${SCENARIO_SPEC.seededConversation.knownPhrase}"`);
    }
    if (typeof dom.matchCount !== 'number' || dom.matchCount < 1) {
      errors.push(`${prefix}: dom.matchCount must be >= 1`);
    }
  }

  const nativeWindow = stepActual.nativeWindow;
  if (!nativeWindow || typeof nativeWindow !== 'object') {
    errors.push(`${prefix}: missing nativeWindow print-absence observation`);
  } else {
    if (nativeWindow.printDialogDetected !== false) {
      errors.push(`${prefix}: nativeWindow.printDialogDetected must be false`);
    }
    if (typeof nativeWindow.checkedWindowCount !== 'number' || nativeWindow.checkedWindowCount < 1) {
      errors.push(`${prefix}: nativeWindow.checkedWindowCount must be >= 1`);
    }
    if (!Array.isArray(nativeWindow.observedWindows)) {
      errors.push(`${prefix}: nativeWindow.observedWindows must be an array`);
    }
  }
}

export function validateEvidenceBundle(evidenceDir, options = {}) {
  const errors = [];
  const allowDiagnosticFailure = options.allowDiagnosticFailure === true;
  const resultPath = path.join(evidenceDir, 'result.json');
  if (!fs.existsSync(resultPath)) {
    return { ok: false, errors: [`missing result.json in ${evidenceDir}`], result: null };
  }

  let result;
  try {
    result = JSON.parse(readUtf8StripBom(resultPath));
  } catch (err) {
    return { ok: false, errors: [`invalid JSON in result.json: ${err.message}`], result: null };
  }

  if (result.schemaVersion !== 1) {
    errors.push(`result.schemaVersion must be 1 (got ${String(result.schemaVersion)})`);
  }

  const scenario = result.scenario;
  const scenarioConfig = SCENARIO_SPEC.scenarios[scenario];

  if (allowDiagnosticFailure && result.status === 'failed') {
    if (typeof result.failureStage !== 'string' || !result.failureStage.trim()) {
      errors.push('diagnostic result requires non-empty failureStage');
    }
    if (typeof result.errorCode !== 'string' || !result.errorCode.trim()) {
      errors.push('diagnostic result requires non-empty errorCode');
    }
    const scenarioLogPath = path.join(evidenceDir, 'diagnostics', 'scenario.log');
    if (!fs.existsSync(scenarioLogPath) || fs.statSync(scenarioLogPath).size === 0) {
      errors.push('diagnostic result requires non-empty diagnostics/scenario.log');
    }
    return { ok: errors.length === 0, errors, result };
  }

  if (!SCENARIO_SPEC.allowedScenarios.includes(scenario) || !scenarioConfig) {
    errors.push(`scenario "${scenario ?? ''}" is not in allowedScenarios`);
  }
  if (options.expectedScenario && scenario !== options.expectedScenario) {
    errors.push(`scenario "${scenario ?? ''}" does not match expected "${options.expectedScenario}"`);
  }
  if (typeof result.testedSha !== 'string' || !SHA1_RE.test(result.testedSha)) {
    errors.push(`testedSha must be a 40-char git SHA (got "${result.testedSha ?? ''}")`);
  }
  if (options.expectedSha && String(result.testedSha).toLowerCase() !== String(options.expectedSha).toLowerCase()) {
    errors.push(`testedSha "${result.testedSha}" does not match expected "${options.expectedSha}"`);
  }
  if (typeof result.installerSha256 !== 'string' || !SHA256_RE.test(result.installerSha256)) {
    errors.push(`installerSha256 must be a 64-char SHA-256 hex digest (got "${result.installerSha256 ?? ''}")`);
  }
  if (
    options.expectedInstallerSha256
    && String(result.installerSha256).toLowerCase() !== String(options.expectedInstallerSha256).toLowerCase()
  ) {
    errors.push(`installerSha256 "${result.installerSha256}" does not match expected "${options.expectedInstallerSha256}"`);
  }

  const expectedKey = buildEvidenceKey(result.testedSha ?? '', result.installerSha256 ?? '', scenario ?? '');
  if (result.key !== expectedKey) {
    errors.push(`result.key must equal "${expectedKey}" (got "${result.key ?? ''}")`);
  }
  if (result.status !== 'passed') {
    errors.push(`passing evidence bundle requires status === "passed" (got "${result.status ?? ''}")`);
  }

  const compat = checkDriverRuntimeCompatibility(result.versions?.webview2Runtime, result.versions?.edgeDriver);
  if (!compat.compatible) {
    errors.push(`versions invalid or mismatched: ${compat.reason}`);
  }

  if (scenarioConfig) {
    const requiredArtifacts = scenarioConfig.requiredArtifacts;
    const scenarioLogPath = path.join(evidenceDir, requiredArtifacts.scenarioLog);
    if (!fs.existsSync(scenarioLogPath) || fs.statSync(scenarioLogPath).size === 0) {
      errors.push(`missing or empty scenario log: ${requiredArtifacts.scenarioLog}`);
    } else {
      const logText = readUtf8StripBom(scenarioLogPath);
      if (
        !logText.includes(scenario)
        || (compat.runtimeVersion && !logText.includes(compat.runtimeVersion))
        || (compat.driverVersion && !logText.includes(compat.driverVersion))
      ) {
        errors.push('diagnostics/scenario.log must record selected scenario and runtime/driver versions');
      }
    }

    const tasklistPath = path.join(evidenceDir, requiredArtifacts.tasklist);
    if (!fs.existsSync(tasklistPath) || fs.statSync(tasklistPath).size === 0) {
      errors.push(`missing or empty tasklist artifact: ${requiredArtifacts.tasklist}`);
    }

    const nativeWindowsPath = path.join(evidenceDir, requiredArtifacts.nativeWindows);
    if (!fs.existsSync(nativeWindowsPath) || fs.statSync(nativeWindowsPath).size === 0) {
      errors.push(`missing or empty native-window observation artifact: ${requiredArtifacts.nativeWindows}`);
    } else {
      try {
        const nativeObs = JSON.parse(readUtf8StripBom(nativeWindowsPath));
        if (nativeObs?.printDialogDetected !== false || !Array.isArray(nativeObs?.snapshots) || nativeObs.snapshots.length === 0) {
          errors.push('diagnostics/native-windows.json must record non-empty snapshots with printDialogDetected === false');
        }
      } catch (err) {
        errors.push(`invalid JSON in ${requiredArtifacts.nativeWindows}: ${err.message}`);
      }
    }

    const appLogsDir = path.join(evidenceDir, requiredArtifacts.appLogsDir);
    const appLogFiles = listNonEmptyFilesRecursive(appLogsDir);
    if (appLogFiles.length === 0) {
      errors.push(`missing Neo application logs under ${requiredArtifacts.appLogsDir}`);
    }

    const actualSteps = Array.isArray(result.steps) ? result.steps : [];
    if (actualSteps.length !== scenarioConfig.steps.length) {
      errors.push(`expected ${scenarioConfig.steps.length} steps, got ${actualSteps.length}`);
    }
    for (let index = 0; index < scenarioConfig.steps.length; index += 1) {
      const stepSpec = scenarioConfig.steps[index];
      const stepActual = actualSteps.find((candidate) => candidate?.id === stepSpec.id);
      validateStepContract(stepSpec, stepActual, evidenceDir, errors);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    result,
  };
}
