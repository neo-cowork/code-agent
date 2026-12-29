import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const BASELINE_SCENARIO = 'resident-host-quit-cim-baseline';
export const ATTACH_SCENARIO = 'resident-host-attach-lifecycle';
export const SHORTCUT_SCENARIO = 'ctrl-p-ctrl-f-session-search';

export interface MutableFixtureBundle {
  phase: string;
  dataDir: string;
  shellInvocations: Array<{ shellPid: number; dataDir: string; launchedAt: string }>;
  screenHygiene: {
    checkedStepIds: string[];
    clean: boolean;
    findings: Array<{ stepId: string; surface: string; category: string; excerpt: string }>;
  };
  harnessCleanup: {
    killedAppProcess: boolean;
    killedDaemonProcess: boolean;
    removedDaemonPid: boolean;
  };
  baseline?: {
    ownedHostPid: number;
    daemonLockObserved: boolean;
    noStaleDaemonCleanup: boolean;
    cimProbe: {
      targetPid: number;
      probeScript: string;
      exitCode: number;
      rawStdout: string;
      rawStderr: string;
      nonAsciiPath: string;
      parsedTimestamp: string;
      parsedCommand: string;
    };
    tasks: {
      continuityTask: Record<string, unknown> & { runId: string };
      enterAttemptTask: Record<string, unknown> & { runId: string };
      explicitStopTask: Record<string, unknown> & { runId: string };
    };
  };
  attach?: {
    cimBeforeReopen: NonNullable<MutableFixtureBundle['baseline']>['cimProbe'];
    cimAfterReopen: NonNullable<MutableFixtureBundle['baseline']>['cimProbe'];
    reopenIdentity: {
      preReopen: { daemonPid: number; lockStartTime: string; cimStartTime: string };
      postReopen: { daemonPid: number; lockStartTime: string; cimStartTime: string };
    };
    tasks: {
      continuingTask: Record<string, unknown> & {
        preReopenRunId: string;
        postReopenRunId: string;
        completedRunId: string;
      };
      attachedStopTask: Record<string, unknown> & { runId: string };
    };
    attachedCleanup: {
      attachedShellPid: number;
      attachedDaemonPid: number;
      attachedDaemonStartTime: string;
      exitReason: string;
      usedTaskkill: boolean;
      daemonExitedByProduct: boolean;
    };
    daemonPidCleanup: {
      lockPath: string;
      cleanupMechanism: string;
      cleanedByProduct: boolean;
      existsAfterProductCleanup: boolean;
    };
  };
  steps: Array<{
    id: string;
    foreground?: { appProcessId: number; appWindowHandle: number; foregroundWindowHandle: number };
    dialog?: {
      detected: boolean;
      className: string;
      processId: number;
      title: string;
      buttons: string[];
      action: string;
    };
    dialogDismiss?: {
      gesture: string;
      dialogHandle: number;
      foregroundBeforeKey?: number;
      dialogClosed: boolean;
      taskStillActive: boolean;
      activeRunId: string;
    };
    enterAttempt?: {
      actionAt: string;
      taskStillActive: boolean;
      dialogClosed: boolean;
      gesture: string;
      dialogHandle: number;
      foregroundBeforeKey: number;
      activeRunId: string;
      resolvedAction: string;
      appExited: boolean;
      hostExited: boolean;
    };
    reopen?: Record<string, unknown>;
    dom?: Record<string, unknown>;
    completion?: Record<string, unknown>;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function createFullScreenPng(width = 1280, height = 800, tint = 32): Buffer {
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rowStride = 1 + width * 3;
  const rawScanlines = Buffer.alloc(rowStride * height, tint);
  for (let y = 0; y < height; y += 1) {
    rawScanlines[y * rowStride] = 0;
  }
  const compressed = zlib.deflateSync(rawScanlines, { level: 1 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function createFakeNsisInstaller(
  dir: string,
  tag: string,
): { installerPath: string; installerSha256: string } {
  const installerPath = path.join(dir, `Agent Neo_0.34.2_${tag}_x64-setup.exe`);
  const content = Buffer.from(`MZ-windows-realrun-fixture-${tag}`);
  fs.writeFileSync(installerPath, content);
  return {
    installerPath,
    installerSha256: crypto.createHash('sha256').update(content).digest('hex'),
  };
}

export function tasklistCsv(rows: Array<[string, number, string]>): string {
  const header =
    '"Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time","Window Title"';
  const body = rows.map(
    ([img, pid, title]) =>
      `"${img}","${pid}","Console","1","84,200 K","Running","runner","0:00:02","${title}"`,
  );
  return `${[header, ...body].join('\n')}\n`;
}

function probeScriptFor(pid: number): string {
  return `if ([Console]::IsOutputRedirected) { $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false)); $writer.AutoFlush = $true } else { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $writer = [Console]::Out }; $ProgressPreference='SilentlyContinue'; $p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $writer.WriteLine($p.CreationDate.ToUniversalTime().ToString('o') + ' ' + $p.CommandLine) }`;
}

function makeStepPngAndNative(
  bundleDir: string,
  stepId: string,
  assertedScreen: string,
  screenshotRel: string,
  tint: number,
  appPid: number,
  appHwnd: number,
  withQuitDialogHwnd?: number,
) {
  const pngBuf = createFullScreenPng(1280, 800, tint);
  fs.mkdirSync(path.join(bundleDir, path.dirname(screenshotRel)), { recursive: true });
  fs.writeFileSync(path.join(bundleDir, screenshotRel), pngBuf);
  const sha256 = crypto.createHash('sha256').update(pngBuf).digest('hex');

  const observedWindows: Array<Record<string, unknown>> = [
    {
      name: 'Agent Neo',
      className: 'Tauri Window',
      processId: appPid,
      handle: appHwnd,
      controlType: 'ControlType.Window',
      isPrint: false,
    },
  ];
  if (withQuitDialogHwnd) {
    observedWindows.push({
      name: '确定要退出 Agent Neo 吗？',
      className: '#32770',
      processId: appPid,
      handle: withQuitDialogHwnd,
      controlType: 'ControlType.Window(Owned)',
      isPrint: false,
    });
  }
  const capturedAt = stepId.startsWith('attach-') ? '2026-12-10T11:30:50Z' : '2026-12-10T09:15:55Z';
  const nativeWindow = {
    label: stepId,
    capturedAt,
    printDialogDetected: false,
    checkedWindowCount: observedWindows.length,
    observedWindows,
  };
  return {
    baseStep: {
      id: stepId,
      assertedScreen,
      passed: true,
      screenshot: screenshotRel,
      screenshotSha256: sha256,
      screenshotDimensions: { width: 1280, height: 800 },
      nativeWindow,
      observedAt: capturedAt,
    },
    nativeWindow,
  };
}

function beforeDialog(
  after: ReturnType<typeof makeStepPngAndNative>['nativeWindow'],
  template: Record<string, unknown>,
  handle: number,
  processId: number,
) {
  const observedWindows = [...after.observedWindows, { ...template, handle, processId }];
  return { ...after, label: `${after.label}-before`, observedWindows, checkedWindowCount: observedWindows.length };
}

function writeStoppedRequest(
  bundleDir: string,
  action: string,
  runId: string,
  requestId: string,
  prompt: string,
  dialogHandle: number,
) {
  const sessionId = 'win-realrun-meeting-notes-01';
  const minute = action === 'baseline-stop' ? '2026-12-10T09:17:' : '2026-12-10T11:33:';
  const activeRun = { runId, sessionId, status: 'running' };
  const started = { requestId, startedAt: minute + '01Z', matchedControlledPrompt: true, promptPreview: prompt };
  const terminalOutcome = 'client-aborted';
  const actionAt = minute + '02Z';
  const terminal = { ...started, endedAt: minute + '03Z', outcome: terminalOutcome };
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', `task-request-${action}-before.json`),
    JSON.stringify({ holdSubstring: prompt, activeRequests: [started], completedRequests: [] }));
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', `task-request-${action}-run-before.json`),
    JSON.stringify({ runs: [activeRun] }));
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', `task-request-${action}.json`),
    JSON.stringify({ activeRequests: [], completedRequests: [terminal] }));
  return {
    observedAt: minute + '04Z',
    stoppedRequest: { action, actionAt, dialogHandle, runId, activeRun, requestId, terminalOutcome },
  };
}

function writeHeldRequest(dir: string, stages: string[], terminal: string, runId: string, requestId: string, prompt: string) {
  const write = (key: string, data: unknown) =>
    fs.writeFileSync(path.join(dir, 'diagnostics', `task-request-${key}.json`), JSON.stringify(data));
  const run = { runId, sessionId: 'win-realrun-meeting-notes-01' };
  const baseline = terminal === 'baseline-enter';
  const startedAt = baseline ? '2026-12-10T09:16:01Z' : '2026-12-10T11:30:40Z';
  const endedAt = baseline ? '2026-12-10T09:16:32Z' : '2026-12-10T11:32:32Z';
  const req = { requestId, matchedControlledPrompt: true, startedAt, promptPreview: prompt };
  for (const stage of stages) {
    write(stage + '-before', { holdSubstring: prompt, activeRequests: [req], completedRequests: [] });
    write(stage + '-run-before', { runs: [{ ...run, status: 'running' }] });
  }
  write(terminal, { activeRequests: [], completedRequests: [{ ...req, outcome: 'completed', endedAt }] });
  write(terminal + '-run', { runs: [{ ...run, status: 'completed' }] });
}

export function writeBaselineFixtureEvidenceBundle(bundleDir: string): {
  testedSha: string;
  installerSha256: string;
  scenario: string;
  result: MutableFixtureBundle;
} {
  const testedSha = '4a0b7938be111111111122222222223333333333';
  const installerSha256 = 'b'.repeat(64);
  const runtimeVer = '131.0.2903.86';
  const driverVer = '131.0.2903.51';
  const dataDir = 'D:\\a\\_temp\\agent-neo-realrun-data-baseline-101';
  const nonAsciiMarker = 'AgentNeo-中文路径-baseline';
  const shellPid1 = 5101;
  const ownedHostPid1 = 6101;
  const stopShellPid = shellPid1;
  const stopHostPid = ownedHostPid1;
  const reopenedShellPid = 5303;
  const reopenedHostPid = 6303;

  const cimTs = '2026-12-10T09:15:42.1234567Z';
  const cimCmd = `"D:\\a\\_temp\\${nonAsciiMarker}\\dist\\bundled-node\\node.exe" "D:\\a\\_temp\\${nonAsciiMarker}\\dist\\web\\webServer.cjs"`;
  const cimRaw = `${cimTs} ${cimCmd}\r\n`;

  fs.mkdirSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'host'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'shell-local'), { recursive: true });

  const s1 = makeStepPngAndNative(bundleDir, 'baseline-three-button-dialog-cancel', 'three-button-quit-dialog-active-task', 'screenshots/01-baseline-three-button-dialog.png', 21, shellPid1, 7100, 7101);
  const s2 = makeStepPngAndNative(bundleDir, 'baseline-dialog-escape-keeps-task', 'active-task-after-dialog-escape', 'screenshots/02-baseline-after-escape-active.png', 25, shellPid1, 7100);
  const s3 = makeStepPngAndNative(bundleDir, 'baseline-dialog-titlebar-x-keeps-task', 'active-task-after-dialog-close-x', 'screenshots/03-baseline-after-close-x-active.png', 29, shellPid1, 7100);
  const s4 = makeStepPngAndNative(bundleDir, 'baseline-default-enter-isolated-attempt', 'post-default-enter-isolated-attempt', 'screenshots/04-baseline-after-enter-attempt.png', 33, shellPid1, 7100);
  const s5 = makeStepPngAndNative(bundleDir, 'baseline-explicit-stop-and-clean-reopen', 'clean-reopen-after-explicit-stop-and-exit', 'screenshots/05-baseline-clean-reopen.png', 37, reopenedShellPid, 7303);

  s4.nativeWindow.capturedAt = '2026-12-10T09:16:03Z';
  s5.nativeWindow.capturedAt = '2026-12-10T09:17:25Z';
  const cancelAfter = {
    ...s1.nativeWindow, label: `${s1.baseStep.id}-after`,
    observedWindows: s1.nativeWindow.observedWindows.slice(0, 1), checkedWindowCount: 1,
  };
  const dialog = s1.nativeWindow.observedWindows[1];
  const enterPrompt = '请提取发布阻塞项（TASK-BASELINE-02）';
  const stopPrompt = '请整理回归清单（TASK-BASELINE-03）';
  writeHeldRequest(bundleDir, ['baseline-enter', 'baseline-after-enter'], 'baseline-enter', 'run-baseline-enter-02', 'req-2', enterPrompt);
  const stopRequest = writeStoppedRequest(bundleDir, 'baseline-stop', 'run-baseline-stop-03', 'req-3', stopPrompt, 7201);

  const steps: MutableFixtureBundle['steps'] = [
    {
      ...s1.baseStep,
      dialogDismiss: { gesture: 'cancel-button', dialogHandle: 7101, dialogClosed: true, taskStillActive: true, activeRunId: 'run-baseline-continuity-01' },
      foreground: { appProcessId: shellPid1, appWindowHandle: 7101, foregroundWindowHandle: 7101 },
      dialog: { detected: true, className: '#32770', processId: shellPid1, title: '确定要退出 Agent Neo 吗？', buttons: ['后台继续', '停止并退出', '取消'], action: 'cancel-button' },
    },
    {
      ...s2.baseStep,
      dialogDismiss: { gesture: 'escape', dialogHandle: 7102, foregroundBeforeKey: 7102, dialogClosed: true, taskStillActive: true, activeRunId: 'run-baseline-continuity-01' },
    },
    {
      ...s3.baseStep,
      dialogDismiss: { gesture: 'titlebar-close-x', dialogHandle: 7103, dialogClosed: true, taskStillActive: true, activeRunId: 'run-baseline-continuity-01' },
    },
    {
      ...s4.baseStep,
      observedAt: '2026-12-10T09:16:35Z',
      reopen: { relaunch: {
        mode: 'single-instance', shellPid: shellPid1, launchPid: 5202, exitCode: 0,
        beforeWindow: { handle: 7100, exists: true, visible: true, minimized: true },
        afterWindow: { handle: 7100, exists: true, visible: true, minimized: false },
      } },
      enterAttempt: { gesture: 'default-enter', dialogHandle: 7104, foregroundBeforeKey: 7104, activeRunId: 'run-baseline-enter-02', resolvedAction: 'continue-in-background', actionAt: '2026-12-10T09:16:02Z', appExited: false, hostExited: false, dialogClosed: true, taskStillActive: true },
    },
    {
      ...s5.baseStep,
      ...stopRequest, observedAt: '2026-12-10T09:17:26Z',
      reopen: { lockRemovedBeforeReopen: true, dataDir, reopenedAppPid: reopenedShellPid, reopenedHostPid, activeSessionId: 'win-realrun-meeting-notes-01', daemonLockObserved: true, noStaleDaemonCleanup: true },
    },
  ];

  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'scenario.log'),
    `[2026-12-10T09:15:40.000Z] scenario=${BASELINE_SCENARIO} webview2Runtime=${runtimeVer} edgeDriver=${driverVer}\n[2026-12-10T09:15:45.000Z] liveWebview2Runtime=${runtimeVer} edgeDriver=${driverVer}\n`,
    'utf8',
  );
  const nextStart = '2026-12-10T09:17:20.1234567Z';
  const diagnostics = path.join(bundleDir, 'diagnostics');
  fs.appendFileSync(path.join(diagnostics, 'scenario.log'), `before-reopen shell=${stopShellPid} host=${stopHostPid} daemon.pid=absent\n`);
  fs.writeFileSync(path.join(diagnostics, 'baseline-initial-lock.json'), JSON.stringify({ pid: ownedHostPid1, startTime: cimTs }));
  fs.writeFileSync(path.join(diagnostics, 'baseline-new-lock.json'), JSON.stringify({ pid: reopenedHostPid, startTime: nextStart }));
  fs.writeFileSync(path.join(diagnostics, 'baseline-new-stdout.txt'), `${nextStart} ${cimCmd}\r\n`);
  fs.writeFileSync(path.join(diagnostics, 'baseline-new-stderr.txt'), '');
  fs.writeFileSync(path.join(diagnostics, 'baseline-new-exit.txt'), '0');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'cim-probe-stdout.txt'), cimRaw, 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'cim-probe-stderr.txt'), '', 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'cim-probe-exit.txt'), '0', 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'tasklist-after-stop.txt'), tasklistCsv([['explorer.exe', 1200, 'Desktop']]), 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'tasklist.txt'), tasklistCsv([['Agent Neo.exe', reopenedShellPid, 'Agent Neo'], ['node.exe', reopenedHostPid, 'N/A']]), 'utf8');
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'native-windows.json'),
    `${JSON.stringify({ capturedAt: '2026-12-10T09:18:00.000Z', printDialogDetected: false, snapshots: [
      s1.nativeWindow, cancelAfter, beforeDialog(s2.nativeWindow, dialog, 7102, shellPid1), s2.nativeWindow,
      beforeDialog(s3.nativeWindow, dialog, 7103, shellPid1), s3.nativeWindow,
      { ...beforeDialog(s4.nativeWindow, dialog, 7104, shellPid1), capturedAt: '2026-12-10T09:16:01Z' }, s4.nativeWindow,
      { ...beforeDialog(s5.nativeWindow, dialog, 7201, stopShellPid), capturedAt: '2026-12-10T09:17:01Z' }, s5.nativeWindow,
    ] }, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'host', 'webserver.log'), '[webServer] listening on http://127.0.0.1:8180\n', 'utf8');
  const shellEvents = [
    { schemaVersion: 1, source: 'tauri-shell', generatedAt: '1765358142000', level: 'info', event: 'desktop-shell-process-started', pid: shellPid1, webServerPid: ownedHostPid1, message: 'webServer child process spawned' },
    { source: 'tauri-shell', event: 'desktop-shell-process-started', pid: reopenedShellPid, webServerPid: reopenedHostPid },
    { schemaVersion: 1, source: 'tauri-shell', generatedAt: '1765358200000', level: 'info', event: 'desktop-shell-process-cleanup', pid: shellPid1, message: 'webServer child cleaned up during Tauri exit', process: { owner: 'tauri-shell', role: 'webServer', pid: ownedHostPid1, exitReason: 'stdin-eof-graceful', stdinEofCleanup: true } },
  ];
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'shell-local', 'desktop-shell-events.ndjson'), `${shellEvents.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');

  const result: MutableFixtureBundle = {
    schemaVersion: 1,
    key: `${testedSha}:${installerSha256}:${BASELINE_SCENARIO}`,
    testedSha,
    installerSha256,
    scenario: BASELINE_SCENARIO,
    phase: 'baseline',
    status: 'passed',
    failureStage: null,
    errorCode: null,
    errorMessage: null,
    dataDir,
    shellInvocations: [
      { shellPid: shellPid1, dataDir, launchedAt: '2026-12-10T09:15:42.000Z' },
      { shellPid: 5202, dataDir, launchedAt: '2026-12-10T09:16:30.000Z' },
      { shellPid: reopenedShellPid, dataDir, launchedAt: '2026-12-10T09:17:20.000Z' },
    ],
    versions: { webview2Runtime: runtimeVer, liveWebview2Runtime: runtimeVer, edgeDriver: driverVer, appVersion: '0.34.2', osVersion: 'Microsoft Windows NT 10.0.20348.0' },
    seededConversation: { sessionId: 'win-realrun-meeting-notes-01', title: 'Weekly product sync meeting notes', knownPhrase: 'MNOTE-4821' },
    screenHygiene: { checkedStepIds: steps.map((s) => s.id), clean: true, findings: [] },
    harnessCleanup: { killedAppProcess: false, killedDaemonProcess: false, removedDaemonPid: false },
    baseline: {
      ownedHostPid: ownedHostPid1,
      daemonLockObserved: true,
      noStaleDaemonCleanup: true,
      cimProbe: { targetPid: ownedHostPid1, probeScript: probeScriptFor(ownedHostPid1), exitCode: 0, rawStdout: cimRaw, rawStderr: '', nonAsciiPath: nonAsciiMarker, parsedTimestamp: cimTs, parsedCommand: cimCmd },
      tasks: {
        continuityTask: { sessionId: 'win-realrun-meeting-notes-01', runId: 'run-baseline-continuity-01', prompt: '请总结本周周会纪要（TASK-BASELINE-01）', activeAtQuitDecision: true, quitGuardActiveRuns: 1, loopbackActiveRequests: 1, activeAfterCancel: true, activeAfterEscape: true, activeAfterTitleBarX: true, terminalStatus: 'completed', completionMarkerObserved: true },
        enterAttemptTask: { sessionId: 'win-realrun-meeting-notes-01', runId: 'run-baseline-enter-02', prompt: enterPrompt, requestId: 'req-2', activeAtQuitDecision: true, quitGuardActiveRuns: 1, defaultEnterAction: 'continue-in-background', activeAfterEnter: true, appExitedOnEnter: false, hostExitedOnEnter: false, terminalOutcome: 'completed' },
        explicitStopTask: { sessionId: 'win-realrun-meeting-notes-01', runId: 'run-baseline-stop-03', prompt: stopPrompt, requestId: 'req-3', activeAtQuitDecision: true, quitGuardActiveRuns: 1, explicitStopAppPid: stopShellPid, explicitStopHostPid: stopHostPid, appExitedOnStop: true, hostExitedOnStop: true, terminalOutcome: 'client-aborted' },
      },
    },
    steps,
    artifacts: {
      screenshots: steps.map((s) => s.screenshot),
      scenarioLog: 'diagnostics/scenario.log',
      tasklist: 'diagnostics/tasklist.txt',
      tasklistExitCode: 0,
      tasklistAfterStop: 'diagnostics/tasklist-after-stop.txt',
      tasklistAfterStopExitCode: 0,
      nativeWindows: 'diagnostics/native-windows.json',
      cimProbeStdout: 'diagnostics/cim-probe-stdout.txt',
      cimProbeStderr: 'diagnostics/cim-probe-stderr.txt',
      cimProbeExit: 'diagnostics/cim-probe-exit.txt',
      appLogsDir: 'diagnostics/app-logs',
      appLogFiles: ['diagnostics/app-logs/host/webserver.log', 'diagnostics/app-logs/shell-local/desktop-shell-events.ndjson'],
    },
    completedAt: '2026-12-10T09:18:05.000Z',
  };

  fs.writeFileSync(path.join(bundleDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return { testedSha, installerSha256, scenario: BASELINE_SCENARIO, result };
}

export function writeAttachFixtureEvidenceBundle(
  bundleDir: string,
  // The Unicode install fixture shares only wake and completion, with no attached stop.
  exitReason?: 'forced-taskkill-graceful-send-failed' | 'graceful-taskkill',
): {
  testedSha: string;
  installerSha256: string;
  scenario: string;
  result: MutableFixtureBundle;
} {
  const testedSha = '4a0b7938be444444444455555555556666666666';
  const installerSha256 = 'c'.repeat(64);
  const runtimeVer = '131.0.2903.86';
  const driverVer = '131.0.2903.51';
  const dataDir = 'D:\\a\\_temp\\agent-neo-realrun-data-attach-202';
  const nonAsciiMarker = 'AgentNeo-中文路径-attach';
  const shellPid1 = 8101;
  const reopenTriggerPid = 8202;
  const attachedShellPid = 8303;
  const continuingDaemonPid = 9101;
  const continuingDaemonStart = '2026-12-10T11:30:18.7654321Z';
  const attachedDaemonPid = continuingDaemonPid;
  const attachedDaemonStart = continuingDaemonStart;
  const coldStart = exitReason !== undefined;
  const prompt = '请总结周会（TASK-ATTACH-01）';

  const cimCmd = `"D:\\a\\_temp\\${nonAsciiMarker}\\dist\\bundled-node\\node.exe" "D:\\a\\_temp\\${nonAsciiMarker}\\dist\\web\\webServer.cjs"`;
  const cimRaw = `${continuingDaemonStart} ${cimCmd}\r\n`;

  fs.mkdirSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'host'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'shell-local'), { recursive: true });

  const s1 = makeStepPngAndNative(bundleDir, 'attach-three-button-dialog', 'three-button-quit-dialog-active-task', 'screenshots/01-attach-three-button-dialog.png', 41, shellPid1, 17100, 17101);
  const s2 = makeStepPngAndNative(bundleDir, 'attach-reopen-same-daemon-and-task', 'reopened-shell-same-daemon-continuing-task', 'screenshots/02-attach-reopen-continuing-task.png', 45, shellPid1, 17100);
  const cold = makeStepPngAndNative(bundleDir, 'attach-cold-start-same-daemon-and-task', 'cold-start-attached-to-running-task', 'screenshots/03-attach-cold-start.png', 47, attachedShellPid, 18300);
  const s3 = makeStepPngAndNative(bundleDir, 'attach-same-run-completed', 'reopened-shell-same-run-completed', coldStart ? 'screenshots/04-attach-same-run-completed.png' : 'screenshots/03-attach-same-run-completed.png', 49, coldStart ? attachedShellPid : shellPid1, coldStart ? 18300 : 17100);
  const s4 = makeStepPngAndNative(bundleDir, 'attach-stop-and-exit-dialog', 'attached-shell-three-button-stop-dialog', 'screenshots/05-attach-stop-and-exit-dialog.png', 53, attachedShellPid, 18300, 18301);
  const s5 = makeStepPngAndNative(bundleDir, 'attach-post-cleanup-desktop', 'desktop-after-attached-stop-and-cleanup', 'screenshots/06-attach-post-cleanup-desktop.png', 57, 1200, 19000);

  const stopPrompt = '请整理会后跟进事项（TASK-ATTACH-02）';
  s2.nativeWindow.capturedAt = s2.baseStep.observedAt = '2026-12-10T11:31:05Z';
  cold.nativeWindow.capturedAt = '2026-12-10T11:32:11Z';
  s3.nativeWindow.capturedAt = '2026-12-10T11:32:33Z';
  s3.baseStep.observedAt = '2026-12-10T11:32:34Z';
  s4.nativeWindow.capturedAt = '2026-12-10T11:33:01Z';
  s5.nativeWindow.capturedAt = s5.baseStep.observedAt = '2026-12-10T11:33:05Z';
  const attachedStopRequest = writeStoppedRequest(bundleDir, 'attached-stop', 'run-attach-stop-202', 'req-2', stopPrompt, 18301);
  const cim = { targetPid: continuingDaemonPid, probeScript: probeScriptFor(continuingDaemonPid), exitCode: 0, rawStdout: cimRaw, rawStderr: '', nonAsciiPath: nonAsciiMarker, parsedTimestamp: continuingDaemonStart, parsedCommand: cimCmd };

  const steps: MutableFixtureBundle['steps'] = [
    {
      ...s1.baseStep,
      foreground: { appProcessId: shellPid1, appWindowHandle: 17101, foregroundWindowHandle: 17101 },
      dialog: { detected: true, className: '#32770', processId: shellPid1, title: '确定要退出 Agent Neo 吗？', buttons: ['后台继续', '停止并退出', '取消'], action: 'continue-in-background' },
    },
    {
      ...s2.baseStep,
      dom: { activeSessionId: 'win-realrun-meeting-notes-01', taskStillRunning: true },
      reopen: {
        daemonPid: continuingDaemonPid, activeRunId: 'run-attach-continue-101',
        relaunch: {
          mode: 'single-instance', shellPid: shellPid1, launchPid: reopenTriggerPid, exitCode: 0,
          beforeWindow: { handle: 17100, exists: true, visible: true, minimized: true },
          afterWindow: { handle: 17100, exists: true, visible: true, minimized: false },
        },
      },
    },
    {
      ...s3.baseStep,
      dom: { activeSessionId: 'win-realrun-meeting-notes-01', completionMarkerVisible: true },
      completion: { runId: 'run-attach-continue-101', terminalStatus: 'completed' },
    },
    {
      ...s4.baseStep,
      ...attachedStopRequest,
      foreground: { appProcessId: attachedShellPid, appWindowHandle: 18301, foregroundWindowHandle: 18301 },
      dialog: { detected: true, className: '#32770', processId: attachedShellPid, title: '确定要退出 Agent Neo 吗？', buttons: ['后台继续', '停止并退出', '取消'], action: 'stop-and-quit' },
    },
    { ...s5.baseStep },
  ];

  const snapshots = [s1.nativeWindow, s2.nativeWindow, s3.nativeWindow, s4.nativeWindow, s5.nativeWindow];
  if (coldStart) {
    snapshots.splice(2, 0, cold.nativeWindow);
    steps.splice(2, 0, {
      ...cold.baseStep, observedAt: '2026-12-10T11:32:12Z',
      dom: { activeSessionId: 'win-realrun-meeting-notes-01', taskStillRunning: true },
      reopen: { oldShellPid: shellPid1, shellPid: attachedShellPid, daemonPid: continuingDaemonPid,
        startTime: continuingDaemonStart, activeRunId: 'run-attach-continue-101', requestId: 'req-1' },
    });
    writeHeldRequest(bundleDir, ['pre-loss', 'shell-lost', 'cold-start'], 'cold-start', 'run-attach-continue-101', 'req-1', prompt);
  }
  const lockJson = `${JSON.stringify({ pid: continuingDaemonPid, startTime: continuingDaemonStart })}\n`;
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'daemon-pid-before-reopen.json'), lockJson, 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'daemon-pid-after-reopen.json'), lockJson, 'utf8');
  for (const stage of ['shell-lost', 'cold-start']) {
    const write = (file: string, data: string) => fs.writeFileSync(path.join(bundleDir, 'diagnostics', file), data);
    write(`daemon-pid-${stage}.json`, lockJson);
    const rows: Array<[string, number, string]> = [['node.exe', continuingDaemonPid, 'N/A']];
    if (stage === 'cold-start') rows.push(['Agent Neo.exe', attachedShellPid, 'Agent Neo']);
    write(`tasklist-${stage}.txt`, tasklistCsv(rows));
    write(stage + '-stdout.txt', cimRaw);
    write(stage + '-stderr.txt', '');
    write(stage + '-exit.txt', '0');
  }
  for (const capture of ['before-reopen', 'after-reopen']) {
    fs.writeFileSync(path.join(bundleDir, 'diagnostics', `cim-probe-${capture}-stdout.txt`), cimRaw, 'utf8');
    fs.writeFileSync(path.join(bundleDir, 'diagnostics', `cim-probe-${capture}-stderr.txt`), '', 'utf8');
    fs.writeFileSync(path.join(bundleDir, 'diagnostics', `cim-probe-${capture}-exit.txt`), '0', 'utf8');
  }
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'scenario.log'),
    `[2026-12-10T11:30:10.000Z] scenario=${ATTACH_SCENARIO} webview2Runtime=${runtimeVer} edgeDriver=${driverVer}\n[2026-12-10T11:30:19.000Z] liveWebview2Runtime=${runtimeVer} edgeDriver=${driverVer}\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'tasklist.txt'), tasklistCsv([['Agent Neo.exe', shellPid1, 'Agent Neo'], ['node.exe', continuingDaemonPid, 'N/A']]), 'utf8');
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'tasklist-after-stop.txt'), tasklistCsv([['explorer.exe', 1200, 'Desktop']]), 'utf8');
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'native-windows.json'),
    `${JSON.stringify({ capturedAt: '2026-12-10T11:35:00.000Z', printDialogDetected: false, snapshots }, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'host', 'webserver.log'), '[webServer] resident daemon lock acquired\n', 'utf8');
  const shellEvents = [
    { source: 'tauri-shell', event: 'desktop-shell-process-started', pid: shellPid1, webServerPid: continuingDaemonPid },
    { schemaVersion: 1, source: 'tauri-shell', generatedAt: '1765366330000', level: 'info', event: 'desktop-shell-attached-daemon', pid: attachedShellPid, message: 'attached to resident daemon webServer, skipping spawn', details: { daemonPid: attachedDaemonPid } },
    { schemaVersion: 1, source: 'tauri-shell', generatedAt: '1765366400000', level: 'info', event: 'desktop-shell-process-cleanup', pid: attachedShellPid, message: 'webServer child cleaned up during Tauri exit', process: { owner: 'resident-daemon', role: 'webServer', pid: attachedDaemonPid, startedAt: attachedDaemonStart, exitReason, waitStatus: null, stdinEofCleanup: false } },
  ];
  fs.writeFileSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'shell-local', 'desktop-shell-events.ndjson'), `${shellEvents.map((e) => JSON.stringify(e)).join('\n')}\n`, 'utf8');

  const result: MutableFixtureBundle = {
    schemaVersion: 1,
    key: `${testedSha}:${installerSha256}:${ATTACH_SCENARIO}`,
    testedSha,
    installerSha256,
    scenario: ATTACH_SCENARIO,
    phase: 'attach',
    status: 'passed',
    failureStage: null,
    errorCode: null,
    errorMessage: null,
    dataDir,
    shellInvocations: [
      { shellPid: shellPid1, dataDir, launchedAt: '2026-12-10T11:30:18.000Z' },
      { shellPid: reopenTriggerPid, dataDir, launchedAt: '2026-12-10T11:31:00.000Z' },
      { shellPid: attachedShellPid, dataDir, launchedAt: '2026-12-10T11:32:10.000Z' },
    ],
    versions: { webview2Runtime: runtimeVer, liveWebview2Runtime: runtimeVer, edgeDriver: driverVer, appVersion: '0.34.2', osVersion: 'Microsoft Windows NT 10.0.20348.0' },
    seededConversation: { sessionId: 'win-realrun-meeting-notes-01', title: 'Weekly product sync meeting notes', knownPhrase: 'MNOTE-4821' },
    screenHygiene: { checkedStepIds: steps.map((s) => s.id), clean: true, findings: [] },
    harnessCleanup: { killedAppProcess: false, killedDaemonProcess: false, removedDaemonPid: false },
    attach: {
      cimBeforeReopen: { ...cim },
      cimAfterReopen: { ...cim },
      reopenIdentity: {
        preReopen: { daemonPid: continuingDaemonPid, lockStartTime: continuingDaemonStart, cimStartTime: continuingDaemonStart },
        postReopen: { daemonPid: continuingDaemonPid, lockStartTime: continuingDaemonStart, cimStartTime: continuingDaemonStart },
      },
      tasks: {
        continuingTask: { requestId: 'req-1', prompt, sessionId: 'win-realrun-meeting-notes-01', preReopenRunId: 'run-attach-continue-101', postReopenRunId: 'run-attach-continue-101', completedRunId: 'run-attach-continue-101', activeAtQuitDecision: true, quitGuardActiveRunsBeforeQuit: 1, loopbackActiveRequestsBeforeQuit: 1, activeAfterReopen: true, quitGuardActiveRunsAfterReopen: 1, terminalStatus: 'completed', completionMarkerObserved: true },
        attachedStopTask: { sessionId: 'win-realrun-meeting-notes-01', runId: 'run-attach-stop-202', prompt: stopPrompt, requestId: 'req-2', activeAtQuitDecision: true, quitGuardActiveRuns: 1, terminalOutcome: 'client-aborted' },
      },
      attachedCleanup: { attachedShellPid, attachedDaemonPid, attachedDaemonStartTime: attachedDaemonStart, exitReason: exitReason ?? 'graceful-self-exit', usedTaskkill: Boolean(exitReason), daemonExitedByProduct: true },
      daemonPidCleanup: { lockPath: `${dataDir}\\daemon.pid`, cleanupMechanism: 'product-reopen-takeover-and-release', cleanedByProduct: true, existsAfterProductCleanup: false },
    },
    steps,
    artifacts: {
      screenshots: steps.map((s) => s.screenshot),
      scenarioLog: 'diagnostics/scenario.log',
      tasklist: 'diagnostics/tasklist.txt',
      tasklistExitCode: 0,
      tasklistAfterStop: 'diagnostics/tasklist-after-stop.txt',
      tasklistAfterStopExitCode: 0,
      nativeWindows: 'diagnostics/native-windows.json',
      cimBeforeReopenStdout: 'diagnostics/cim-probe-before-reopen-stdout.txt',
      cimBeforeReopenStderr: 'diagnostics/cim-probe-before-reopen-stderr.txt',
      cimBeforeReopenExit: 'diagnostics/cim-probe-before-reopen-exit.txt',
      cimAfterReopenStdout: 'diagnostics/cim-probe-after-reopen-stdout.txt',
      cimAfterReopenStderr: 'diagnostics/cim-probe-after-reopen-stderr.txt',
      cimAfterReopenExit: 'diagnostics/cim-probe-after-reopen-exit.txt',
      daemonLockBeforeReopen: 'diagnostics/daemon-pid-before-reopen.json',
      daemonLockAfterReopen: 'diagnostics/daemon-pid-after-reopen.json',
      appLogsDir: 'diagnostics/app-logs',
      appLogFiles: ['diagnostics/app-logs/host/webserver.log', 'diagnostics/app-logs/shell-local/desktop-shell-events.ndjson'],
    },
    completedAt: '2026-12-10T11:35:05.000Z',
  };

  fs.writeFileSync(path.join(bundleDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  return { testedSha, installerSha256, scenario: ATTACH_SCENARIO, result };
}

export function writeCompleteFixtureEvidenceBundle(bundleDir: string): {
  testedSha: string;
  installerSha256: string;
  scenario: string;
} {
  const testedSha = '921c30b190abcdef1234567890abcdef12345678';
  const installerSha256 = 'a'.repeat(64);
  const scenario = SHORTCUT_SCENARIO;
  const runtimeVer = '131.0.2903.86';
  const driverVer = '131.0.2903.51';

  fs.mkdirSync(path.join(bundleDir, 'screenshots'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'diagnostics', 'app-logs', 'host'), { recursive: true });

  const shotSpecs = [
    {
      id: 'ctrl-p-expanded-sidebar',
      assertedScreen: 'session-search-modal-with-expanded-sidebar',
      rel: 'screenshots/01-ctrl-p-expanded-sidebar.png',
      tint: 20,
      dom: {
        sidebarCollapsed: false,
        sessionSearchDialogOpen: true,
        inputFocused: true,
        activeElementAriaLabel: '搜索会话标题与消息内容',
        seededConversationListed: true,
      },
    },
    {
      id: 'ctrl-p-collapsed-sidebar',
      assertedScreen: 'session-search-modal-with-collapsed-sidebar',
      rel: 'screenshots/02-ctrl-p-collapsed-sidebar.png',
      tint: 28,
      dom: {
        sidebarCollapsed: true,
        sessionSearchDialogOpen: true,
        inputFocused: true,
        activeElementAriaLabel: '搜索会话标题与消息内容',
        seededConversationListed: true,
      },
    },
    {
      id: 'ctrl-f-in-session-find',
      assertedScreen: 'in-session-find-bar-on-meeting-notes',
      rel: 'screenshots/03-ctrl-f-in-session-find.png',
      tint: 36,
      dom: {
        activeSessionId: 'win-realrun-meeting-notes-01',
        conversationContainsKnownMessage: true,
        findBarOpen: true,
        findBarCenterHitsInput: true,
        otherDialogCount: 0,
        inputFocused: true,
        searchQuery: 'MNOTE-4821',
        matchCount: 1,
        matchSummaryText: '1/1',
      },
    },
  ];

  // Match the launched window in the run 49334996790 overlay regression fixture.
  const steps = shotSpecs.map((shot) => {
    const pngBuf = createFullScreenPng(1280, 800, shot.tint);
    const fullPngPath = path.join(bundleDir, shot.rel);
    fs.writeFileSync(fullPngPath, pngBuf);
    const sha256 = crypto.createHash('sha256').update(pngBuf).digest('hex');
    return {
      id: shot.id,
      assertedScreen: shot.assertedScreen,
      passed: true,
      screenshot: shot.rel,
      screenshotSha256: sha256,
      screenshotDimensions: { width: 1280, height: 800 },
      dom: shot.dom,
      foreground: { appProcessId: 9272, appWindowHandle: 262252, foregroundWindowHandle: 262252 },
      nativeWindow: {
        label: shot.id,
        capturedAt: '2026-12-04T10:00:00.000Z',
        printDialogDetected: false,
        checkedWindowCount: 1,
        observedWindows: [
          {
            name: 'Agent Neo',
            className: 'Tauri Window',
            processId: 9272,
            handle: 262252,
            controlType: 'ControlType.Window',
            isPrint: false,
          },
        ],
      },
      observedAt: '2026-12-04T10:00:00.000Z',
    };
  });

  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'scenario.log'),
    [
      `[2026-12-04T09:59:50.000Z] scenario=${scenario} testedSha=${testedSha} installerSha256=${installerSha256}`,
      `[2026-12-04T09:59:51.000Z] webview2Runtime=${runtimeVer} edgeDriver=${driverVer}`,
      `[2026-12-04T09:59:59.000Z] liveWebview2Runtime=${runtimeVer} edgeDriver=${driverVer}`,
      '[2026-12-04T10:00:01.000Z] All three Ctrl+P / Ctrl+F Windows GUI assertions passed.',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'tasklist.txt'),
    '"Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time","Window Title"\n"Agent Neo.exe","9272","Console","1","92,100 K","Running","runner","0:00:03","Agent Neo"\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'native-windows.json'),
    JSON.stringify({
      capturedAt: '2026-12-04T10:00:01.000Z',
      printDialogDetected: false,
      snapshots: steps.map((step) => step.nativeWindow),
    }, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'app-logs', 'host', 'webserver.log'),
    '[webServer] listening on http://127.0.0.1:8180\n',
    'utf8',
  );

  fs.writeFileSync(
    path.join(bundleDir, 'result.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      key: `${testedSha}:${installerSha256}:${scenario}`,
      testedSha,
      installerSha256,
      scenario,
      status: 'passed',
      failureStage: null,
      errorCode: null,
      errorMessage: null,
      versions: {
        webview2Runtime: runtimeVer,
        liveWebview2Runtime: runtimeVer,
        edgeDriver: driverVer,
        appVersion: '0.34.2',
        osVersion: 'Microsoft Windows NT 10.0.20348.0',
      },
      seededConversation: {
        sessionId: 'win-realrun-meeting-notes-01',
        title: 'Weekly product sync meeting notes',
        knownPhrase: 'MNOTE-4821',
      },
      steps,
      artifacts: {
        screenshots: steps.map((step) => step.screenshot),
        scenarioLog: 'diagnostics/scenario.log',
        tasklist: 'diagnostics/tasklist.txt',
        tasklistExitCode: 0,
        nativeWindows: 'diagnostics/native-windows.json',
        appLogsDir: 'diagnostics/app-logs',
        appLogFiles: ['diagnostics/app-logs/host/webserver.log'],
      },
      completedAt: '2026-12-04T10:00:02.000Z',
    }, null, 2)}\n`,
    'utf8',
  );

  return { testedSha, installerSha256, scenario };
}
