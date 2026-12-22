import { isDeepStrictEqual } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateResidentHostEvidence } from './resident-host-contract.mjs';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const SPEC_PATH = path.join(moduleDir, 'scenario-spec.json');
export const SCENARIO_SPEC = JSON.parse(fs.readFileSync(SPEC_PATH, 'utf8'));

const AUTH_TITLES = new Set(['注册', '登录', 'Sign up', 'Sign in']);
const PNG_MAGIC_HEX = '89504e470d0a1a0a';
const PNG_END_HEX = '0000000049454e44ae426082';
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
    build: `${match[1]}.${match[2]}.${match[3]}`,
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
  if (runtime.build !== driver.build) {
    return {
      compatible: false,
      errorCode: 'WEBVIEW2_DRIVER_MISMATCH',
      reason: `WebView2 runtime ${runtime.full} does not match EdgeDriver ${driver.full}`,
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

async function inspectPngFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { ok: false, error: `missing PNG file: ${filePath}` };
  }
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.subarray(0, 8).toString('hex') !== PNG_MAGIC_HEX
        || buf.subarray(-12).toString('hex') !== PNG_END_HEX) {
      throw new Error('missing PNG signature or IEND');
    }
    const { default: sharp } = await import('sharp');
    // Decode pixels as well as reading the header. A valid IHDR alone proves no screenshot.
    const { info: { width, height } } = await sharp(buf, { failOn: 'warning', limitInputPixels: 40_000_000 })
      .raw().toBuffer({ resolveWithObject: true });
    if (width < MIN_FULLSCREEN_WIDTH || height < MIN_FULLSCREEN_HEIGHT) {
      throw new Error(`dimensions ${width}x${height} are below full-screen minimum ${MIN_FULLSCREEN_WIDTH}x${MIN_FULLSCREEN_HEIGHT}`);
    }
    return { ok: true, width, height, sha256: crypto.createHash('sha256').update(buf).digest('hex') };
  } catch (err) {
    return { ok: false, error: `invalid full-screen PNG: ${filePath}: ${err.message}` };
  }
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

async function validateStepContract(stepSpec, stepActual, snapshots, evidenceDir, errors) {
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
  const pngCheck = await inspectPngFile(pngPath);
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
  if (pngCheck.ok && (stepActual.screenshotDimensions?.width !== pngCheck.width
      || stepActual.screenshotDimensions?.height !== pngCheck.height)) {
    errors.push(`${prefix}: screenshotDimensions do not match decoded PNG`);
  }

  const nativeWindow = stepActual.nativeWindow;
  const windows = nativeWindow?.observedWindows;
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
    if (dom.activeSessionId !== SCENARIO_SPEC.seededConversation.sessionId) {
      errors.push(`${prefix}: dom.activeSessionId must match "${SCENARIO_SPEC.seededConversation.sessionId}"`);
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
    if (dom.findBarCenterHitsInput !== true) {
      errors.push(`${prefix}: dom.findBarCenterHitsInput must be true`);
    }
    if (dom.otherDialogCount !== 0) {
      errors.push(`${prefix}: dom.otherDialogCount must be 0`);
    }
    for (const win of Array.isArray(windows) ? windows : []) {
      if (AUTH_TITLES.has(win?.name)) {
        errors.push(`${prefix}: auth dialog "${win.name}" still open`);
      }
    }
    if (dom.searchQuery !== SCENARIO_SPEC.seededConversation.knownPhrase) {
      errors.push(`${prefix}: dom.searchQuery must match "${SCENARIO_SPEC.seededConversation.knownPhrase}"`);
    }
    if (typeof dom.matchCount !== 'number' || dom.matchCount < 1) {
      errors.push(`${prefix}: dom.matchCount must be >= 1`);
    }
  }

  const foreground = stepActual.foreground;
  if (!isPositiveInteger(foreground?.appProcessId) || !isPositiveInteger(foreground?.appWindowHandle)
      || foreground.foregroundWindowHandle !== foreground.appWindowHandle) {
    errors.push(`${prefix}: accelerator requires the launched Neo window in the foreground`);
  }

  if (nativeWindow?.printDialogDetected !== false) {
    errors.push(`${prefix}: nativeWindow.printDialogDetected must be false`);
  }
  if (!Array.isArray(windows) || windows.length === 0 || windows.length !== nativeWindow.checkedWindowCount
      || windows.some((win) => !isPositiveInteger(win?.processId) || typeof win.name !== 'string'
        || typeof win.className !== 'string' || !win.controlType || win.isPrint !== false)
      || !windows.some((win) => win.processId === foreground?.appProcessId && win.handle === foreground?.appWindowHandle)) {
    errors.push(`${prefix}: nativeWindow must list a non-empty set of inspected windows including the launched Neo window`);
  }
  const matchingSnapshots = snapshots.filter((snapshot) => snapshot?.label === stepSpec.id);
  if (nativeWindow?.label !== stepSpec.id || !Number.isFinite(Date.parse(nativeWindow?.capturedAt))
      || matchingSnapshots.length !== 1 || !isDeepStrictEqual(matchingSnapshots[0], nativeWindow)) {
    errors.push(`${prefix}: missing or inconsistent labeled native-window snapshot`);
  }
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

export async function validateEvidenceBundle(evidenceDir, options = {}) {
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

  if (!result || typeof result !== 'object') {
    return { ok: false, errors: ['result.json must contain an object'], result: null };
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

  const liveCompat = checkDriverRuntimeCompatibility(result.versions?.liveWebview2Runtime, result.versions?.edgeDriver);
  if (!liveCompat.compatible) {
    errors.push(`live WebView2 version missing or mismatched: ${liveCompat.reason}`);
  }

  if (scenarioConfig && SCENARIO_SPEC.allowedScenarios.includes(scenario)) {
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
        || (liveCompat.runtimeVersion && !logText.includes(`liveWebview2Runtime=${liveCompat.runtimeVersion}`))
      ) {
        errors.push('diagnostics/scenario.log must record selected scenario and runtime/driver versions');
      }
    }

    if (['baseline', 'attach', 'stop-resume'].includes(scenarioConfig.phase)) {
      await validateResidentHostEvidence(
        result,
        scenarioConfig,
        evidenceDir,
        {
          seed: SCENARIO_SPEC.seededConversation, inspectPngFile,
          readUtf8StripBom,
          listNonEmptyFilesRecursive,
        },
        errors,
      );
    } else {
      const actualSteps = Array.isArray(result.steps) ? result.steps : [];
      const appPid = actualSteps[0]?.foreground?.appProcessId;
      if (!isPositiveInteger(appPid) || actualSteps.some((step) => step?.foreground?.appProcessId !== appPid
        || step?.foreground?.appWindowHandle !== actualSteps[0].foreground.appWindowHandle)) {
        errors.push('all shortcut steps must use the same launched Neo window');
      }
      if (result.artifacts?.tasklistExitCode !== 0) {
        errors.push('tasklist capture must exit successfully (tasklistExitCode === 0)');
      }
      const tasklistPath = path.join(evidenceDir, requiredArtifacts.tasklist);
      if (!fs.existsSync(tasklistPath) || fs.statSync(tasklistPath).size === 0) {
        errors.push(`missing or empty tasklist artifact: ${requiredArtifacts.tasklist}`);
      } else {
        const hasAppRow = readUtf8StripBom(tasklistPath).split(/\r?\n/).some((line) => {
          const row = /^"[^"]+\.exe","(\d+)"(?:,"(?:[^"]|"")*"){7}$/i.exec(line.trim());
          return row && Number(row[1]) === appPid;
        });
        if (!hasAppRow) errors.push('tasklist CSV must include a process row for the launched Neo PID');
      }

      let snapshots = [];
      const nativeWindowsPath = path.join(evidenceDir, requiredArtifacts.nativeWindows);
      if (!fs.existsSync(nativeWindowsPath) || fs.statSync(nativeWindowsPath).size === 0) {
        errors.push(`missing or empty native-window observation artifact: ${requiredArtifacts.nativeWindows}`);
      } else {
        try {
          const nativeObs = JSON.parse(readUtf8StripBom(nativeWindowsPath));
          if (Array.isArray(nativeObs?.snapshots)) snapshots = nativeObs.snapshots;
          if (nativeObs?.printDialogDetected !== false || snapshots.length !== scenarioConfig.steps.length) {
            errors.push('diagnostics/native-windows.json must record one snapshot per step with printDialogDetected === false');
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

      if (actualSteps.length !== scenarioConfig.steps.length) {
        errors.push(`expected ${scenarioConfig.steps.length} steps, got ${actualSteps.length}`);
      }
      for (let index = 0; index < scenarioConfig.steps.length; index += 1) {
        const stepSpec = scenarioConfig.steps[index];
        const stepActual = actualSteps.find((candidate) => candidate?.id === stepSpec.id);
        await validateStepContract(stepSpec, stepActual, snapshots, evidenceDir, errors);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    result,
  };
}
