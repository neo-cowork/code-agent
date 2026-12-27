import { validateUnicodeInstall } from './nonascii-path-contract.mjs';
import { validateStopResume } from './stop-resume-contract.mjs';
import { matchesDismissal, validateStoppedRequest, matchesReopenLaunch, validateColdStart, validateBaselineReopen, validateHeldRun } from './resident-host-observations.mjs';
import { Buffer } from 'node:buffer';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const SHA256_RE = /^[0-9a-f]{64}$/i;
// Mirrors src/host/services/daemon/daemonLock.ts:100 WINDOWS_IDENTITY_PATTERN
const TS_WINDOWS_IDENTITY_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z)\s+(\S.*)$/;

const QUIT_DIALOG_TITLES = new Set([
  '确定要退出 Agent Neo 吗？',
  'Quit Agent Neo?',
]);
const THREE_BUTTON_SETS = [
  ['后台继续', '停止并退出', '取消'],
  ['Keep Running in Background', 'Stop and Quit', 'Cancel'],
];
const ATTACHED_DAEMON_EXIT_REASONS = new Set([
  'graceful-taskkill',
  'forced-taskkill-graceful-send-failed',
  'forced-taskkill-timeout',
  'graceful-self-exit',
]);
function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasNonAsciiChars(value) {
  return typeof value === 'string' && [...value].some((ch) => ch.charCodeAt(0) > 0x7f);
}

function expectedWindowsIdentityProbeScript(pid) {
  return `if ([Console]::IsOutputRedirected) { $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false)); $writer.AutoFlush = $true } else { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $writer = [Console]::Out }; $ProgressPreference='SilentlyContinue'; $p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $writer.WriteLine($p.CreationDate.ToUniversalTime().ToString('o') + ' ' + $p.CommandLine) }`;
}

// Character-for-character port of src-tauri/src/resident_host_windows.rs:parse_windows_identity
function parseWindowsIdentityRustCompat(output) {
  if (typeof output !== 'string') return null;
  const text = output.trim();
  const bytes = Buffer.from(text, 'utf8');
  let pos = 0;

  const isDigit = (b) => b !== undefined && b >= 0x30 && b <= 0x39;
  const takeDigits = (count) => {
    for (let i = 0; i < count; i += 1) {
      if (!isDigit(bytes[pos])) return false;
      pos += 1;
    }
    return true;
  };
  const takeByte = (expected) => {
    if (bytes[pos] === expected) {
      pos += 1;
      return true;
    }
    return false;
  };
  const skipWs = () => {
    const start = pos;
    while (
      bytes[pos] === 0x20
      || bytes[pos] === 0x09
      || bytes[pos] === 0x0d
      || bytes[pos] === 0x0a
    ) {
      pos += 1;
    }
    return pos > start;
  };

  if (!takeDigits(4) || !takeByte(0x2d)) return null;
  if (!takeDigits(2) || !takeByte(0x2d)) return null;
  if (!takeDigits(2) || !takeByte(0x54)) return null;
  for (let i = 0; i < 2; i += 1) {
    if (!takeDigits(2) || !takeByte(0x3a)) return null;
  }
  if (!takeDigits(2)) return null;
  if (takeByte(0x2e)) {
    const start = pos;
    while (isDigit(bytes[pos])) pos += 1;
    if (pos === start || pos - start > 7) return null;
  }
  if (!takeByte(0x5a)) return null;
  const startTimeEnd = pos;
  if (!skipWs()) return null;
  if (pos >= bytes.length) return null;

  return {
    startTime: bytes.subarray(0, startTimeEnd).toString('utf8'),
    command: bytes.subarray(pos).toString('utf8'),
  };
}

function parseWindowsIdentityTsCompat(output) {
  if (typeof output !== 'string') return null;
  const match = TS_WINDOWS_IDENTITY_RE.exec(output.trim());
  return match ? { startTime: match[1], command: match[2] } : null;
}

function parseTasklistCsvRows(rawText) {
  const rows = [];
  for (const line of rawText.split(/\r?\n/)) {
    const trimmed = line.trim();
    const match = /^"([^"]+\.exe)","(\d+)"(?:,"(?:[^"]|"")*"){7}$/i.exec(trimmed);
    if (match) {
      rows.push({ imageName: match[1], pid: Number(match[2]) });
    }
  }
  return rows;
}

function readShellEventsFromLogs(appLogsDir, appLogFiles, readUtf8StripBom, errors) {
  const ndjsonFiles = appLogFiles.filter((rel) => rel.endsWith('desktop-shell-events.ndjson'));
  if (ndjsonFiles.length === 0) {
    errors.push('diagnostics/app-logs must include desktop-shell-events.ndjson from the packaged Tauri shell');
    return [];
  }
  const events = [];
  for (const rel of ndjsonFiles) {
    const fullPath = path.join(appLogsDir, rel);
    const raw = readUtf8StripBom(fullPath);
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object') {
          events.push(parsed);
        }
      } catch (err) {
        errors.push(`invalid NDJSON line in ${rel}: ${err.message}`);
      }
    }
  }
  if (!events.some((ev) => ev.source === 'tauri-shell')) {
    errors.push('desktop-shell-events.ndjson must contain tauri-shell events');
  }
  return events;
}

function matchesButtonSet(actualButtons, candidateSets) {
  if (!Array.isArray(actualButtons)) return false;
  return candidateSets.some(
    (expected) => expected.length === actualButtons.length
      && expected.every((label, idx) => actualButtons[idx] === label),
  );
}

async function validateResidentHostStepCommon(
  stepSpec,
  stepActual,
  snapshots,
  evidenceDir,
  inspectPngFile,
  errors,
) {
  const prefix = `step[${stepSpec.id}]`;
  if (!stepActual || typeof stepActual !== 'object') {
    errors.push(`${prefix}: missing step result entry`);
    return false;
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
  if (
    pngCheck.ok
    && (stepActual.screenshotDimensions?.width !== pngCheck.width
      || stepActual.screenshotDimensions?.height !== pngCheck.height)
  ) {
    errors.push(`${prefix}: screenshotDimensions do not match decoded PNG`);
  }

  const nativeWindow = stepActual.nativeWindow;
  const windows = nativeWindow?.observedWindows;
  if (nativeWindow?.printDialogDetected !== false) {
    errors.push(`${prefix}: nativeWindow.printDialogDetected must be false`);
  }
  if (
    !Array.isArray(windows)
    || windows.length === 0
    || windows.length !== nativeWindow.checkedWindowCount
    || windows.some(
      (win) => !isPositiveInteger(win?.processId)
        || typeof win.name !== 'string'
        || typeof win.className !== 'string'
        || !win.controlType
        || win.isPrint !== false,
    )
  ) {
    errors.push(`${prefix}: nativeWindow must list a non-empty set of inspected windows`);
  }
  const matchingSnapshots = snapshots.filter((snapshot) => snapshot?.label === stepSpec.id);
  if (
    nativeWindow?.label !== stepSpec.id
    || !Number.isFinite(Date.parse(nativeWindow?.capturedAt))
    || matchingSnapshots.length !== 1
    || !isDeepStrictEqual(matchingSnapshots[0], nativeWindow)
  ) {
    errors.push(`${prefix}: missing or inconsistent labeled native-window snapshot`);
  }
  return true;
}

function validateCimProbeContract(cimProbe, expectedPid, evidenceDir, requiredArtifacts, artifactPrefix, errors) {
  if (!cimProbe || typeof cimProbe !== 'object') {
    errors.push('missing cimProbe observation payload');
    return null;
  }
  if (cimProbe.targetPid !== expectedPid) {
    errors.push(`cimProbe.targetPid (${String(cimProbe.targetPid)}) must match target host/daemon PID (${String(expectedPid)})`);
  }
  const expectedScript = expectedWindowsIdentityProbeScript(expectedPid);
  if (cimProbe.probeScript !== expectedScript) {
    errors.push('cimProbe.probeScript must match production windows_identity_probe_script');
  }
  if (cimProbe.exitCode !== 0) {
    errors.push(`cimProbe.exitCode must be 0 (got ${String(cimProbe.exitCode)})`);
  }

  const files = ['Stdout', 'Stderr', 'Exit'].map((suffix) => requiredArtifacts[artifactPrefix + suffix]);
  const [stdoutPath, stderrPath, exitPath] = files.map((file) => path.join(evidenceDir, file));
  const missing = files.filter((file) => !fs.existsSync(path.join(evidenceDir, file)));
  if (missing.length) {
    errors.push(`missing CIM capture artifact: ${missing.join(', ')}`);
    return null;
  }
  const diskStdout = fs.readFileSync(stdoutPath, 'utf8');
  if (cimProbe.rawStdout !== diskStdout) {
    errors.push(`cimProbe.rawStdout must match ${files[0]}`);
  }
  const diskStderr = fs.readFileSync(stderrPath, 'utf8');
  if (diskStderr !== '' || cimProbe.rawStderr !== diskStderr) {
    errors.push(`cimProbe.rawStderr must match empty ${files[1]}`);
  }
  if (fs.readFileSync(exitPath, 'utf8') !== String(cimProbe.exitCode)) {
    errors.push(`cimProbe.exitCode must match ${files[2]}`);
  }
  if (!isNonEmptyString(cimProbe.nonAsciiPath) || !hasNonAsciiChars(cimProbe.nonAsciiPath)) {
    errors.push('cimProbe.nonAsciiPath must record a non-ASCII test path');
  } else if (!diskStdout.includes(cimProbe.nonAsciiPath)) {
    errors.push(`CIM probe stdout must preserve non-ASCII path "${cimProbe.nonAsciiPath}"`);
  }
  if (!hasNonAsciiChars(diskStdout) || diskStdout.includes('\uFFFD')) {
    errors.push('CIM probe stdout must contain uncorrupted non-ASCII characters without U+FFFD');
  }

  const rustParsed = parseWindowsIdentityRustCompat(diskStdout);
  const tsParsed = parseWindowsIdentityTsCompat(diskStdout);
  if (!rustParsed || !tsParsed || !isDeepStrictEqual(rustParsed, tsParsed)) {
    errors.push('CIM probe stdout failed Rust/TS windows identity parser parity contract');
    return null;
  }
  if (!rustParsed.command.toLowerCase().includes('node')) {
    errors.push('CIM probe parsed command must reference node executable');
  }
  if (
    cimProbe.parsedTimestamp !== rustParsed.startTime
    || cimProbe.parsedCommand !== rustParsed.command
  ) {
    errors.push('cimProbe parsedTimestamp/parsedCommand must match parser output');
  }
  return rustParsed;
}

function validateCommonResidentHostEnvelope(
  result,
  scenarioConfig,
  evidenceDir,
  helpers,
  errors,
) {
  const { readUtf8StripBom, listNonEmptyFilesRecursive } = helpers;
  if (result.phase !== scenarioConfig.phase) {
    errors.push(`result.phase must equal "${scenarioConfig.phase}" (got "${result.phase ?? ''}")`);
  }
  if (!isNonEmptyString(result.dataDir)) {
    errors.push('result.dataDir must record the isolated phase data directory');
  }
  if (
    !Array.isArray(result.shellInvocations)
    || result.shellInvocations.length < 2
    || result.shellInvocations.some(
      (inv) => !isPositiveInteger(inv?.shellPid)
        || !isNonEmptyString(inv?.dataDir)
        || inv.dataDir !== result.dataDir,
    )
  ) {
    errors.push('shellInvocations must record at least 2 launches reusing the exact phase dataDir');
  }

  const hc = result.harnessCleanup;
  if (
    !hc
    || typeof hc !== 'object'
    || hc.killedAppProcess !== false
    || hc.killedDaemonProcess !== false
    || hc.removedDaemonPid !== false
  ) {
    errors.push('harnessCleanup must prove product cleanup completed before harness teardown (all flags false)');
  }

  const hygiene = result.screenHygiene;
  const expectedStepIds = scenarioConfig.steps.map((s) => s.id);
  if (
    !hygiene
    || typeof hygiene !== 'object'
    || !isDeepStrictEqual(hygiene.checkedStepIds, expectedStepIds)
    || !Array.isArray(hygiene.findings)
    || hygiene.clean !== (hygiene.findings.length === 0)
    || hygiene.clean !== true
  ) {
    errors.push('screenHygiene must audit all scenario steps and report clean === true with zero user-screen leaks');
  }

  const requiredArtifacts = scenarioConfig.requiredArtifacts;
  if (result.artifacts?.tasklistExitCode !== 0) {
    errors.push('tasklist capture must exit successfully (tasklistExitCode === 0)');
  }
  if (result.artifacts?.tasklistAfterStopExitCode !== 0) {
    errors.push('post-stop tasklist capture must exit successfully (tasklistAfterStopExitCode === 0)');
  }

  let mainTasklistRows = [];
  const tasklistPath = path.join(evidenceDir, requiredArtifacts.tasklist);
  if (!fs.existsSync(tasklistPath) || fs.statSync(tasklistPath).size === 0) {
    errors.push(`missing or empty tasklist artifact: ${requiredArtifacts.tasklist}`);
  } else {
    mainTasklistRows = parseTasklistCsvRows(readUtf8StripBom(tasklistPath));
    if (mainTasklistRows.length === 0) {
      errors.push('diagnostics/tasklist.txt must contain valid tasklist CSV process rows');
    }
  }

  let postStopTasklistRows = [];
  const postStopPath = path.join(evidenceDir, requiredArtifacts.tasklistAfterStop);
  if (!fs.existsSync(postStopPath) || fs.statSync(postStopPath).size === 0) {
    errors.push(`missing or empty post-stop tasklist artifact: ${requiredArtifacts.tasklistAfterStop}`);
  } else {
    postStopTasklistRows = parseTasklistCsvRows(readUtf8StripBom(postStopPath));
    if (postStopTasklistRows.length === 0) {
      errors.push('diagnostics/tasklist-after-stop.txt must contain valid tasklist CSV process rows');
    }
  }

  let snapshots = [];
  const nativeWindowsPath = path.join(evidenceDir, requiredArtifacts.nativeWindows);
  if (!fs.existsSync(nativeWindowsPath) || fs.statSync(nativeWindowsPath).size === 0) {
    errors.push(`missing or empty native-window observation artifact: ${requiredArtifacts.nativeWindows}`);
  } else {
    try {
      const nativeObs = JSON.parse(readUtf8StripBom(nativeWindowsPath));
      if (Array.isArray(nativeObs?.snapshots)) snapshots = nativeObs.snapshots;
      const expectedLabels = [...scenarioConfig.steps.map((step) => step.id), ...(scenarioConfig.extraWindowSnapshots ?? [])];
      if (nativeObs?.printDialogDetected !== false
        || snapshots.length !== expectedLabels.length
        || expectedLabels.some((label) => snapshots.filter((entry) => entry?.label === label && entry.printDialogDetected === false).length !== 1)) {
        errors.push('diagnostics/native-windows.json must record each expected snapshot once with printDialogDetected === false');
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
  const hasHostLog = appLogFiles.some((rel) => rel.startsWith('host/'));
  if (!hasHostLog) {
    errors.push('diagnostics/app-logs must include non-empty host logs under host/');
  }
  const shellEvents = appLogFiles.length > 0
    ? readShellEventsFromLogs(appLogsDir, appLogFiles, readUtf8StripBom, errors)
    : [];

  return {
    mainTasklistRows,
    postStopTasklistRows,
    snapshots,
    shellEvents,
  };
}

function validateBaselinePhase(
  result,
  scenarioConfig,
  stepMap,
  common,
  evidenceDir,
  readUtf8StripBom,
  errors,
) {
  if (result.attach !== undefined) {
    errors.push('baseline bundle must not contain attach phase records');
  }
  if (
    fs.existsSync(path.join(evidenceDir, 'diagnostics', 'daemon-pid-before-reopen.json'))
    || fs.existsSync(path.join(evidenceDir, 'diagnostics', 'daemon-pid-after-reopen.json'))
  ) {
    errors.push('baseline bundle must not contain attach daemon.pid lock artifacts');
  }
  const baseline = result.baseline;
  if (!baseline || typeof baseline !== 'object') {
    errors.push('missing result.baseline payload');
    return;
  }
  if (!isPositiveInteger(baseline.ownedHostPid)) {
    errors.push('baseline.ownedHostPid must be a positive integer');
  }
  if (baseline.daemonLockObserved !== true || baseline.noStaleDaemonCleanup !== true) {
    errors.push('baseline must prove daemonLockObserved === true and noStaleDaemonCleanup === true');
  }
  if (common.shellEvents.some((ev) => ev.event === 'desktop-shell-attached-daemon')) {
    errors.push('baseline shell events must not record desktop-shell-attached-daemon');
  }
  const startedOwned = common.shellEvents.some(
    (ev) => ev.event === 'desktop-shell-process-started' && ev.webServerPid === baseline.ownedHostPid,
  );
  const cleanedOwned = common.shellEvents.some(
    (ev) => ev.event === 'desktop-shell-process-cleanup'
      && ev.process?.owner === 'tauri-shell'
      && ev.process?.pid === baseline.ownedHostPid
      && ev.process?.stdinEofCleanup === true,
  );
  if (!startedOwned || !cleanedOwned) {
    errors.push('baseline shell events must record owned webServer spawn and stdinEofCleanup for ownedHostPid');
  }

  validateCimProbeContract(
    baseline.cimProbe,
    baseline.ownedHostPid,
    evidenceDir,
    scenarioConfig.requiredArtifacts,
    'cimProbe',
    errors,
  );

  const continuity = baseline.tasks?.continuityTask;
  const enterTask = baseline.tasks?.enterAttemptTask;
  const stopTask = baseline.tasks?.explicitStopTask;
  if (
    !continuity
    || continuity.sessionId !== 'win-realrun-meeting-notes-01'
    || !isNonEmptyString(continuity.runId)
    || continuity.activeAtQuitDecision !== true
    || !isPositiveInteger(continuity.quitGuardActiveRuns)
    || !isPositiveInteger(continuity.loopbackActiveRequests)
    || continuity.activeAfterCancel !== true
    || continuity.activeAfterEscape !== true
    || continuity.activeAfterTitleBarX !== true
    || continuity.terminalStatus !== 'completed'
    || continuity.completionMarkerObserved !== true
  ) {
    errors.push('baseline.tasks.continuityTask must prove active task continuity across Cancel, Esc, and X to completed terminal status');
  }

  if (
    !enterTask
    || !isNonEmptyString(enterTask.runId)
    || enterTask.runId === continuity?.runId
    || enterTask.activeAtQuitDecision !== true
    || !isPositiveInteger(enterTask.quitGuardActiveRuns)
    || enterTask.defaultEnterAction !== 'continue-in-background'
    || enterTask.appExitedOnEnter !== false
    || enterTask.hostExitedOnEnter !== false
    || enterTask.activeAfterEnter !== true
    || enterTask.terminalOutcome !== 'completed'
  ) {
    errors.push('baseline.tasks.enterAttemptTask must record an isolated active run kept active by default Enter then completed');
  }

  if (
    !stopTask
    || !isNonEmptyString(stopTask.runId)
    || stopTask.runId === continuity?.runId
    || stopTask.runId === enterTask?.runId
    || stopTask.activeAtQuitDecision !== true
    || !isPositiveInteger(stopTask.quitGuardActiveRuns)
    || !isPositiveInteger(stopTask.explicitStopAppPid)
    || !isPositiveInteger(stopTask.explicitStopHostPid)
    || stopTask.appExitedOnStop !== true
    || stopTask.hostExitedOnStop !== true
    || stopTask.terminalOutcome !== 'client-aborted'
  ) {
    errors.push('baseline.tasks.explicitStopTask must record explicit Stop and Exit on a distinct active run');
  } else if (
    common.postStopTasklistRows.some(
      (row) => row.pid === stopTask.explicitStopAppPid || row.pid === stopTask.explicitStopHostPid,
    )
  ) {
    errors.push('diagnostics/tasklist-after-stop.txt must confirm explicitStopAppPid and explicitStopHostPid exited');
  }

  const s1 = stepMap.get('baseline-three-button-dialog-cancel');
  if (s1) {
    const dlg = s1.dialog;
    const hasOwnedDialogWin = Array.isArray(s1.nativeWindow?.observedWindows)
      && s1.nativeWindow.observedWindows.some(
        (w) => w.className === '#32770'
          && w.processId === s1.foreground?.appProcessId
          && QUIT_DIALOG_TITLES.has(w.name),
      );
    if (
      !dlg
      || dlg.detected !== true
      || dlg.className !== '#32770'
      || dlg.processId !== s1.foreground?.appProcessId
      || !QUIT_DIALOG_TITLES.has(dlg.title)
      || !matchesButtonSet(dlg.buttons, THREE_BUTTON_SETS)
      || dlg.action !== 'cancel-button'
      || !hasOwnedDialogWin
      || s1.dialogDismiss?.dialogHandle !== s1.foreground?.appWindowHandle
      || !matchesDismissal(s1.dialogDismiss, continuity, 'cancel-button', s1.nativeWindow,
        common.snapshots.find((obs) => obs?.label === `${s1.id}-after`))
    ) {
      errors.push('step[baseline-three-button-dialog-cancel]: must photograph and observe the native three-button #32770 quit dialog and invoke Cancel');
    }
  }

  const s2 = stepMap.get('baseline-dialog-escape-keeps-task');
  if (s2) {
    const before = common.snapshots.find((obs) => obs?.label === `${s2.id}-before`);
    if (s2.dialogDismiss?.foregroundBeforeKey !== s2.dialogDismiss?.dialogHandle
      || !matchesDismissal(s2.dialogDismiss, continuity, 'escape', before, s2.nativeWindow)) {
      errors.push('step[baseline-dialog-escape-keeps-task]: Escape must verify dialog foreground, dismiss dialog, and keep continuityTask active');
    }
  }

  const s3 = stepMap.get('baseline-dialog-titlebar-x-keeps-task');
  if (s3) {
    const before = common.snapshots.find((obs) => obs?.label === `${s3.id}-before`);
    if (!matchesDismissal(s3.dialogDismiss, continuity, 'titlebar-close-x', before, s3.nativeWindow)) {
      errors.push('step[baseline-dialog-titlebar-x-keeps-task]: title-bar X must dismiss dialog and keep continuityTask active');
    }
  }

  const s4 = stepMap.get('baseline-default-enter-isolated-attempt');
  if (s4) {
    const ent = s4.enterAttempt;
    const before = common.snapshots.find((obs) => obs?.label === `${s4.id}-before`);
    validateHeldRun(evidenceDir, s4, enterTask, ['baseline-enter', 'baseline-after-enter'], 'baseline-enter', errors);

    if (
      !ent
      || ent.gesture !== 'default-enter'
      || !isPositiveInteger(ent.dialogHandle)
      || ent.foregroundBeforeKey !== ent.dialogHandle
      || !matchesDismissal(ent, enterTask, 'default-enter', before, s4.nativeWindow)
      || !(Date.parse(before.capturedAt) <= Date.parse(ent.actionAt) && Date.parse(ent.actionAt) <= Date.parse(s4.observedAt))
      || s4.reopen?.relaunch?.mode !== 'single-instance'
      || !matchesReopenLaunch(result.shellInvocations, s1, s4)
      || ent.activeRunId !== enterTask?.runId
      || ent.resolvedAction !== 'continue-in-background'
      || ent.appExited !== false
      || ent.hostExited !== false
    ) {
      errors.push('step[baseline-default-enter-isolated-attempt]: isolated Enter attempt must verify dialog foreground and record background wake');
    }
  }

  const s5 = stepMap.get('baseline-explicit-stop-and-clean-reopen');
  if (s5) {
    const before = common.snapshots.find((obs) => obs?.label === `${s5.id}-before`);
    validateStoppedRequest(s5, stopTask, 'baseline-stop', before, evidenceDir, errors, stopTask?.explicitStopAppPid);
    const reopen = s5.reopen;
    validateBaselineReopen(evidenceDir, baseline, s1, reopen, common, errors);
    const hasAppInTasklist = common.mainTasklistRows.some((row) => row.pid === reopen?.reopenedAppPid);
    const hasHostInTasklist = common.mainTasklistRows.some(
      (row) => row.pid === reopen?.reopenedHostPid && row.imageName.toLowerCase() === 'node.exe',
    );
    if (
      !reopen
      || reopen.dataDir !== result.dataDir
      || !isPositiveInteger(reopen.reopenedAppPid)
      || !isPositiveInteger(reopen.reopenedHostPid)
      || reopen.reopenedAppPid === stopTask?.explicitStopAppPid
      || reopen.reopenedHostPid === stopTask?.explicitStopHostPid
      || reopen.activeSessionId !== 'win-realrun-meeting-notes-01'
      || reopen.daemonLockObserved !== true
      || reopen.noStaleDaemonCleanup !== true
      || !hasAppInTasklist
      || !hasHostInTasklist
    ) {
      errors.push('step[baseline-explicit-stop-and-clean-reopen]: must prove clean reopen on same dataDir with live app/node rows in tasklist and no stale daemon cleanup');
    }
  }
}

function readDaemonLockArtifact(filePath, label, readUtf8StripBom, errors) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size === 0) {
    errors.push(`missing or empty ${label}`);
    return null;
  }
  try {
    const parsed = JSON.parse(readUtf8StripBom(filePath));
    if (
      !parsed
      || typeof parsed !== 'object'
      || !isPositiveInteger(parsed.pid)
      || !isNonEmptyString(parsed.startTime)
      || !TS_WINDOWS_IDENTITY_RE.test(`${parsed.startTime} node.exe`)
    ) {
      errors.push(`${label} must contain valid { pid, startTime } record`);
      return null;
    }
    return parsed;
  } catch (err) {
    errors.push(`invalid JSON in ${label}: ${err.message}`);
    return null;
  }
}

function validateAttachPhase(
  result,
  scenarioConfig,
  stepMap,
  common,
  evidenceDir,
  readUtf8StripBom,
  errors,
) {
  if (result.baseline !== undefined) {
    errors.push('attach bundle must not contain baseline phase records');
  }
  const attach = result.attach;
  if (!attach || typeof attach !== 'object') {
    errors.push('missing result.attach payload');
    return;
  }

  const requiredArtifacts = scenarioConfig.requiredArtifacts;
  const lockBefore = readDaemonLockArtifact(
    path.join(evidenceDir, requiredArtifacts.daemonLockBeforeReopen),
    requiredArtifacts.daemonLockBeforeReopen,
    readUtf8StripBom,
    errors,
  );
  const lockAfter = readDaemonLockArtifact(
    path.join(evidenceDir, requiredArtifacts.daemonLockAfterReopen),
    requiredArtifacts.daemonLockAfterReopen,
    readUtf8StripBom,
    errors,
  );
  if (lockBefore && lockAfter) {
    if (lockBefore.pid !== lockAfter.pid || lockBefore.startTime !== lockAfter.startTime) {
      errors.push('daemon.pid before and after Continue-in-Background reopen must reference the exact same daemon pid and startTime');
    }
  }

  const preId = attach.reopenIdentity?.preReopen;
  const postId = attach.reopenIdentity?.postReopen;
  if (
    !lockBefore
    || !preId
    || !postId
    || preId.daemonPid !== lockBefore.pid
    || postId.daemonPid !== lockBefore.pid
    || preId.lockStartTime !== lockBefore.startTime
    || postId.lockStartTime !== lockBefore.startTime
    || preId.cimStartTime !== lockBefore.startTime
    || postId.cimStartTime !== lockBefore.startTime
  ) {
    errors.push('attach.reopenIdentity must prove identical pre/post reopen daemon PID, lock startTime, and CIM startTime');
  }

  if (lockBefore) {
    const hasDaemonInTasklist = common.mainTasklistRows.some(
      (row) => row.pid === lockBefore.pid && row.imageName.toLowerCase() === 'node.exe',
    );
    if (!hasDaemonInTasklist) {
      errors.push('diagnostics/tasklist.txt must include a node.exe row for the continuing resident daemon PID');
    }
  }

  const preProbe = validateCimProbeContract(
    attach.cimBeforeReopen, lockBefore?.pid, evidenceDir, requiredArtifacts, 'cimBeforeReopen', errors,
  );
  const postProbe = validateCimProbeContract(
    attach.cimAfterReopen, lockAfter?.pid, evidenceDir, requiredArtifacts, 'cimAfterReopen', errors,
  );
  if (!preProbe || !postProbe || preProbe.startTime !== lockBefore?.startTime
    || postProbe.startTime !== lockAfter?.startTime || preProbe.command !== postProbe.command) {
    errors.push('attach CIM captures must independently match their daemon.pid identity and preserve the same command');
  }

  const continuing = attach.tasks?.continuingTask;
  const attachedStop = attach.tasks?.attachedStopTask;
  if (
    !continuing
    || continuing.sessionId !== 'win-realrun-meeting-notes-01'
    || continuing.activeAtQuitDecision !== true
    || !isPositiveInteger(continuing.quitGuardActiveRunsBeforeQuit)
    || !isPositiveInteger(continuing.loopbackActiveRequestsBeforeQuit)
    || continuing.activeAfterReopen !== true
    || !isPositiveInteger(continuing.quitGuardActiveRunsAfterReopen)
    || !isNonEmptyString(continuing.preReopenRunId)
    || continuing.preReopenRunId !== continuing.postReopenRunId
    || continuing.postReopenRunId !== continuing.completedRunId
    || continuing.terminalStatus !== 'completed'
    || continuing.completionMarkerObserved !== true
  ) {
    errors.push('attach.tasks.continuingTask must prove pre/post reopen runId identity and same-run completed outcome');
  }

  const s1 = stepMap.get('attach-three-button-dialog');
  if (s1) {
    const dlg = s1.dialog;
    const hasOwnedDialogWin = Array.isArray(s1.nativeWindow?.observedWindows)
      && s1.nativeWindow.observedWindows.some(
        (w) => w.className === '#32770'
          && w.processId === s1.foreground?.appProcessId
          && QUIT_DIALOG_TITLES.has(w.name),
      );
    if (
      !dlg
      || dlg.detected !== true
      || dlg.className !== '#32770'
      || dlg.processId !== s1.foreground?.appProcessId
      || !QUIT_DIALOG_TITLES.has(dlg.title)
      || !matchesButtonSet(dlg.buttons, THREE_BUTTON_SETS)
      || dlg.action !== 'continue-in-background'
      || !hasOwnedDialogWin
    ) {
      errors.push('step[attach-three-button-dialog]: must photograph and observe the native three-button #32770 quit dialog and choose Continue in Background');
    }
  }

  const s2 = stepMap.get('attach-reopen-same-daemon-and-task');
  if (
    s2
    && (s2.dom?.activeSessionId !== 'win-realrun-meeting-notes-01'
      || s2.dom?.taskStillRunning !== true
      || s2.reopen?.daemonPid !== lockBefore?.pid
      || s2.reopen?.activeRunId !== continuing?.preReopenRunId
      || !matchesReopenLaunch(result.shellInvocations, s1, s2))
  ) {
    errors.push('step[attach-reopen-same-daemon-and-task]: reopened shell must observe the same daemonPid and continuing activeRunId');
  }

  const s3 = stepMap.get('attach-same-run-completed');
  if (
    s3
    && (s3.dom?.activeSessionId !== 'win-realrun-meeting-notes-01'
      || s3.dom?.completionMarkerVisible !== true
      || s3.completion?.runId !== continuing?.completedRunId
      || s3.completion?.terminalStatus !== 'completed')
  ) {
    errors.push('step[attach-same-run-completed]: must prove same-run completion rendered in the reopened shell');
  }

  if (scenarioConfig.installDir) {
    validateUnicodeInstall(result, scenarioConfig, common, evidenceDir, lockBefore, parseTasklistCsvRows, errors);
    return;
  }

  if (
    !attachedStop
    || !isNonEmptyString(attachedStop.runId)
    || attachedStop.runId === continuing?.completedRunId
    || attachedStop.activeAtQuitDecision !== true
    || !isPositiveInteger(attachedStop.quitGuardActiveRuns)
    || attachedStop.terminalOutcome !== 'client-aborted'
  ) {
    errors.push('attach.tasks.attachedStopTask must record an active task stopped via Stop and Exit from the attached shell');
  }

  validateColdStart(result, stepMap, common, evidenceDir, lockBefore, parseTasklistCsvRows, errors);
  const cleanup = attach.attachedCleanup;
  if (
    !cleanup
    || !isPositiveInteger(cleanup.attachedShellPid)
    || !isPositiveInteger(cleanup.attachedDaemonPid)
    || !isNonEmptyString(cleanup.attachedDaemonStartTime)
    || !ATTACHED_DAEMON_EXIT_REASONS.has(cleanup.exitReason)
    || cleanup.daemonExitedByProduct !== true
    || cleanup.usedTaskkill !== cleanup.exitReason.includes('taskkill')
  ) {
    errors.push('attach.attachedCleanup must record attachedShellPid, attachedDaemonPid, and valid Windows attached daemon exitReason');
  } else {
    const s4 = stepMap.get('attach-stop-and-exit-dialog');
    if (s4) {
      validateStoppedRequest(s4, attachedStop, 'attached-stop', s4.nativeWindow, evidenceDir, errors, cleanup.attachedShellPid);
      const dlg = s4.dialog;
      const hasOwnedDialogWin = Array.isArray(s4.nativeWindow?.observedWindows)
        && s4.nativeWindow.observedWindows.some(
          (w) => w.className === '#32770'
            && w.processId === cleanup.attachedShellPid
            && QUIT_DIALOG_TITLES.has(w.name),
        );
      if (
        !dlg
        || dlg.detected !== true
        || dlg.className !== '#32770'
        || dlg.processId !== cleanup.attachedShellPid
        || !QUIT_DIALOG_TITLES.has(dlg.title)
        || !matchesButtonSet(dlg.buttons, THREE_BUTTON_SETS)
        || dlg.action !== 'stop-and-quit'
        || !hasOwnedDialogWin
      ) {
        errors.push('step[attach-stop-and-exit-dialog]: attached shell must observe three-button #32770 quit dialog and choose Stop and Exit');
      }
    }

    const attachedEvent = common.shellEvents.some(
      (ev) => ev.event === 'desktop-shell-attached-daemon'
        && ev.pid === cleanup.attachedShellPid
        && ev.details?.daemonPid === cleanup.attachedDaemonPid,
    );
    const cleanupEvent = common.shellEvents.some(
      (ev) => ev.event === 'desktop-shell-process-cleanup'
        && ev.pid === cleanup.attachedShellPid
        && ev.process?.owner === 'resident-daemon'
        && ev.process?.pid === cleanup.attachedDaemonPid
        && ev.process?.stdinEofCleanup === false
        && ev.process?.exitReason === cleanup.exitReason,
    );
    if (!attachedEvent || !cleanupEvent) {
      errors.push('desktop-shell-events.ndjson must record desktop-shell-attached-daemon and resident-daemon desktop-shell-process-cleanup (terminate_attached_daemon_windows / attached cleanup)');
    }

    if (
      common.postStopTasklistRows.some(
        (row) => row.pid === cleanup.attachedDaemonPid || row.pid === cleanup.attachedShellPid,
      )
    ) {
      errors.push('diagnostics/tasklist-after-stop.txt must confirm attachedDaemonPid and attachedShellPid exited before harness teardown');
    }
  }

  const lockCleanup = attach.daemonPidCleanup;
  if (
    !lockCleanup
    || !isNonEmptyString(lockCleanup.lockPath)
    || !lockCleanup.lockPath.endsWith('daemon.pid')
    || lockCleanup.cleanedByProduct !== true
    || lockCleanup.existsAfterProductCleanup !== false
  ) {
    errors.push('attach.daemonPidCleanup must prove daemon.pid was cleaned by product before harness teardown');
  }
}

export async function validateResidentHostEvidence(
  result,
  scenarioConfig,
  evidenceDir,
  helpers,
  errors,
) {
  const common = validateCommonResidentHostEnvelope(result, scenarioConfig, evidenceDir, helpers, errors);
  const actualSteps = Array.isArray(result.steps) ? result.steps : [];
  if (actualSteps.length !== scenarioConfig.steps.length) {
    errors.push(`expected ${scenarioConfig.steps.length} steps, got ${actualSteps.length}`);
  }
  const stepMap = new Map();
  for (const stepSpec of scenarioConfig.steps) {
    const stepActual = actualSteps.find((candidate) => candidate?.id === stepSpec.id);
    const ok = await validateResidentHostStepCommon(
      stepSpec,
      stepActual,
      common.snapshots,
      evidenceDir,
      helpers.inspectPngFile,
      errors,
    );
    if (ok) stepMap.set(stepSpec.id, stepActual);
  }

  if (scenarioConfig.phase === 'stop-resume') {
    await validateStopResume(result, scenarioConfig, evidenceDir, helpers, common, errors);
  } else if (scenarioConfig.phase === 'baseline') {
    validateBaselinePhase(
      result,
      scenarioConfig,
      stepMap,
      common,
      evidenceDir,
      helpers.readUtf8StripBom,
      errors,
    );
  } else if (scenarioConfig.phase === 'attach') {
    validateAttachPhase(
      result,
      scenarioConfig,
      stepMap,
      common,
      evidenceDir,
      helpers.readUtf8StripBom,
      errors,
    );
  } else {
    errors.push(`unsupported resident-host phase "${String(scenarioConfig.phase)}"`);
  }
}
