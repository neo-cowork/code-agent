import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { load as loadYaml } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tsxLoader = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');

const WORKFLOW_REL = '.github/workflows/windows-realrun.yml';
const SPEC_REL = 'scripts/acceptance/windows-realrun/scenario-spec.json';
const OVERLAY_SCRIPT_REL = 'scripts/acceptance/windows-realrun/build-unsigned-tauri-overlay.mjs';
const SEED_SCRIPT_REL = 'scripts/acceptance/windows-realrun/seed-meeting-notes-session.ts';
const RUNNER_SCRIPT_REL = 'scripts/acceptance/windows-realrun/run-windows-realrun.mjs';
const VALIDATOR_SCRIPT_REL = 'scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs';
const PS_SCRIPT_REL = 'scripts/acceptance/windows-realrun/invoke-windows-gui-scenario.ps1';
const DOC_REL = 'docs/testing/windows-gui-realrun.md';

type WorkflowStep = {
  name?: string;
  if?: string;
  shell?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};

type WorkflowDoc = {
  name?: string;
  on?: Record<string, {
    inputs?: Record<string, {
      default?: string;
      type?: string;
      options?: string[];
      required?: boolean;
    }>;
  }>;
  permissions?: Record<string, string>;
  jobs?: Record<string, {
    'runs-on'?: string;
    'timeout-minutes'?: number;
    steps?: WorkflowStep[];
  }>;
};

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function readRepoText(relPath: string): string {
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

function parseWorkflow(): WorkflowDoc {
  return loadYaml(readRepoText(WORKFLOW_REL)) as WorkflowDoc;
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

function createFullScreenFixturePng(width = 1280, height = 800, tint = 24): Buffer {
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB truecolor
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowStride = 1 + width * 3;
  const rawScanlines = Buffer.alloc(rowStride * height, tint);
  for (let y = 0; y < height; y += 1) {
    rawScanlines[y * rowStride] = 0; // filter type None
  }
  const compressed = zlib.deflateSync(rawScanlines, { level: 1 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createFakeNsisInstaller(dir: string): { installerPath: string; installerSha256: string } {
  const installerPath = path.join(dir, 'Agent Neo_0.34.2_x64-setup.exe');
  const content = Buffer.from('MZ-windows-realrun-fixture-nsis-installer');
  fs.writeFileSync(installerPath, content);
  const installerSha256 = crypto.createHash('sha256').update(content).digest('hex');
  return { installerPath, installerSha256 };
}

function writeCompleteFixtureEvidenceBundle(bundleDir: string): {
  testedSha: string;
  installerSha256: string;
  scenario: string;
} {
  const testedSha = '921c30b190abcdef1234567890abcdef12345678';
  const installerSha256 = 'a'.repeat(64);
  const scenario = 'ctrl-p-ctrl-f-session-search';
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
        activeConversationTitle: 'Weekly product sync meeting notes',
        conversationContainsKnownMessage: true,
        findBarOpen: true,
        inputFocused: true,
        searchQuery: 'MNOTE-4821',
        matchCount: 1,
        matchSummaryText: '1/1',
      },
    },
  ];

  const steps = shotSpecs.map((shot) => {
    const pngBuf = createFullScreenFixturePng(1280, 800, shot.tint);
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
      nativeWindow: {
        printDialogDetected: false,
        checkedWindowCount: 2,
        observedWindows: [
          {
            name: 'Agent Neo',
            className: 'Tauri Window',
            processId: 4242,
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
      '[2026-12-04T10:00:01.000Z] All three Ctrl+P / Ctrl+F Windows GUI assertions passed.',
      '',
    ].join('\n'),
    'utf8',
  );
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'tasklist.txt'),
    '"Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time","Window Title"\n"Agent Neo.exe","4242","Console","1","92,100 K","Running","runner","0:00:03","Agent Neo"\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(bundleDir, 'diagnostics', 'native-windows.json'),
    JSON.stringify({
      capturedAt: '2026-12-04T10:00:01.000Z',
      printDialogDetected: false,
      snapshots: steps.map((step) => ({
        label: step.id,
        printDialogDetected: false,
        checkedWindowCount: step.nativeWindow.checkedWindowCount,
        observedWindows: step.nativeWindow.observedWindows,
      })),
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

describe('windows-realrun workflow static and wiring contracts', () => {
  it('static: workflow_dispatch-only trigger on windows-latest with fixed allowlisted scenario input', () => {
    const workflow = parseWorkflow();
    expect(Object.keys(workflow.on ?? {})).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });

    const scenarioInput = workflow.on?.workflow_dispatch?.inputs?.scenario;
    expect(scenarioInput).toBeDefined();
    expect(scenarioInput?.default).toBe('ctrl-p-ctrl-f-session-search');
    expect(scenarioInput?.type).toBe('choice');
    expect(scenarioInput?.options).toEqual(['ctrl-p-ctrl-f-session-search']);

    const job = workflow.jobs?.['windows-realrun'];
    expect(job).toBeDefined();
    expect(job?.['runs-on']).toBe('windows-latest');
  });

  it('static: same-commit checkout SHA, unsigned overlay without updater signing, verified local x64 NSIS hash, and silent /S install check', () => {
    const workflow = parseWorkflow();
    const steps = workflow.jobs?.['windows-realrun']?.steps ?? [];

    const checkoutStep = steps.find((step) => step.uses === 'actions/checkout@v5');
    expect(checkoutStep?.with?.ref).toBe('${{ github.sha }}');

    const resolveShaStep = steps.find((step) => step.name?.includes('Resolve checkout SHA'));
    expect(resolveShaStep?.run).toContain('TESTED_SHA="$(git rev-parse HEAD)"');
    expect(resolveShaStep?.run).toContain('"${TESTED_SHA}" != "${GITHUB_SHA}"');
    expect(resolveShaStep?.run).toContain('RUNNER_TEMP');

    const allRunText = steps.map((step) => step.run ?? '').join('\n');
    expect(allRunText).toContain('bash scripts/fetch-rtk.sh');
    expect(allRunText).toContain('bash scripts/fetch-uv.sh');
    expect(allRunText).toContain('node scripts/prepare-bundled-node.mjs');
    expect(allRunText).toContain('node scripts/tauri-platform-config.mjs win32-x64');
    expect(allRunText).toContain('node scripts/acceptance/windows-realrun/build-unsigned-tauri-overlay.mjs');
    expect(allRunText).toContain('node scripts/gen-native-dep-manifest.mjs win32-x64');
    expect(allRunText).toContain('node scripts/verify-windows-release.mjs --stage pre');
    expect(allRunText).toContain('node scripts/verify-windows-release.mjs --stage post');
    expect(allRunText).not.toContain('ossutil');

    const tauriBuildStep = steps.find((step) => step.run?.includes('cargo tauri build'));
    expect(tauriBuildStep).toBeDefined();
    expect(tauriBuildStep?.env?.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();

    const installStep = steps.find((step) => step.name?.includes('silent install (/S)'));
    expect(installStep?.shell).toBe('pwsh');
    expect(installStep?.run).toContain('src-tauri/target/release/bundle/nsis/*.exe');
    expect(installStep?.run).toContain('Get-FileHash -Algorithm SHA256');
    expect(installStep?.run).toContain("Start-Process -FilePath $installer -ArgumentList @('/S') -Wait -PassThru");
    expect(installStep?.run).toContain('if ($proc.ExitCode -ne 0)');

    // Execute the real unsigned overlay generator and verify updater signing is disabled.
    const tmpDir = makeTempDir('win-realrun-overlay-');
    const outPath = path.join(tmpDir, 'tauri.unsigned.json');
    const pubkeyPath = path.join(tmpDir, 'tauri.pubkey');
    const overlayRun = spawnSync(
      process.execPath,
      [path.join(repoRoot, OVERLAY_SCRIPT_REL), '--out', outPath, '--pubkey-out', pubkeyPath],
      { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, TAURI_UPDATER_PUBKEY: '' } },
    );
    expect(overlayRun.status).toBe(0);
    const overlay = JSON.parse(fs.readFileSync(outPath, 'utf8'));
    expect(overlay.bundle.targets).toEqual(['nsis']);
    expect(overlay.bundle.createUpdaterArtifacts).toBe(false);
    expect(overlay.bundle.windows.nsis.installMode).toBe('currentUser');
    expect(overlay.plugins.updater.pubkey).not.toBe('DISABLED_LOCAL_BUILD_USE_TAURI_RELEASE_BUNDLE');
  });

  it('static: workflow always collects fallback diagnostics and always uploads evidence artifact', () => {
    const workflow = parseWorkflow();
    const steps = workflow.jobs?.['windows-realrun']?.steps ?? [];

    const fallbackDiagStep = steps.find((step) => step.name?.includes('Collect fallback diagnostics'));
    expect(fallbackDiagStep?.if).toBe('always()');
    expect(fallbackDiagStep?.run).toContain('tasklist.exe');

    const uploadStep = steps.find((step) => step.uses === 'actions/upload-artifact@v4');
    expect(uploadStep).toBeDefined();
    expect(uploadStep?.if).toBe('always()');
    expect(uploadStep?.with?.name).toBe('windows-gui-realrun-evidence');
    expect(uploadStep?.with?.['if-no-files-found']).toBe('error');
  });

  it('static: PowerShell scenario wires UIAutomation, SendKeys, loopback WebView2 EdgeDriver attach, and three Ctrl+P/Ctrl+F assertions', () => {
    const psText = readRepoText(PS_SCRIPT_REL);
    const spec = JSON.parse(readRepoText(SPEC_REL));

    expect(psText).toContain('Add-Type -AssemblyName UIAutomationClient');
    expect(psText).toContain('Add-Type -AssemblyName UIAutomationTypes');
    expect(psText).toContain("[System.Windows.Forms.SendKeys]::SendWait('^p')");
    expect(psText).toContain("[System.Windows.Forms.SendKeys]::SendWait('^f')");
    expect(psText).toContain("browserName      = 'webview2'");
    expect(psText).toContain('debuggerAddress = "127.0.0.1:$debugPort"');
    expect(psText).toContain("$psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir");
    expect(psText).toContain("$psi.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] = \"--remote-debugging-port=$debugPort\"");
    expect(psText).toContain('CopyFromScreen');
    expect(psText).toContain('tasklist.exe /v /fo csv');
    expect(psText).toContain('taskkill.exe /PID $appProcess.Id /T /F');

    const logIndex = psText.indexOf('Write-ScenarioLog "installedExe=');
    const launchIndex = psText.indexOf('[System.Diagnostics.Process]::Start($psi)');
    expect(logIndex).toBeGreaterThan(0);
    expect(launchIndex).toBeGreaterThan(logIndex);

    expect(spec.scenarios['ctrl-p-ctrl-f-session-search'].steps.map((s: { id: string }) => s.id)).toEqual([
      'ctrl-p-expanded-sidebar',
      'ctrl-p-collapsed-sidebar',
      'ctrl-f-in-session-find',
    ]);
  });

  it('static: operator documentation records scenario input, artifact layout, and nominal vs failure checks', () => {
    const doc = readRepoText(DOC_REL);
    expect(doc).toContain('ctrl-p-ctrl-f-session-search');
    expect(doc).toContain('windows-gui-realrun-evidence');
    expect(doc).toContain('01-ctrl-p-expanded-sidebar.png');
    expect(doc).toContain('02-ctrl-p-collapsed-sidebar.png');
    expect(doc).toContain('03-ctrl-f-in-session-find.png');
    expect(doc).toContain('validate-windows-realrun-evidence.mjs');
    expect(doc).toContain('--allow-diagnostic-failure');
    expect(readRepoText('.github/README.md')).toContain('windows-realrun.yml');
    expect(readRepoText('scripts/README.md')).toContain('windows-gui-realrun.md');
  });
});

describe('windows-realrun scenario entry point and evidence validator contracts', () => {
  it('script: scenario entry point rejects unknown scenarios and writes a diagnostic result', () => {
    const tmpDir = makeTempDir('win-realrun-unknown-');
    const { installerPath, installerSha256 } = createFakeNsisInstaller(tmpDir);
    const outDir = path.join(tmpDir, 'evidence');

    const proc = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, RUNNER_SCRIPT_REL),
        '--scenario',
        'not-an-allowed-scenario',
        '--sha',
        '921c30b190abcdef1234567890abcdef12345678',
        '--installer',
        installerPath,
        '--installer-sha256',
        installerSha256,
        '--data-dir',
        path.join(tmpDir, 'data'),
        '--out-dir',
        outDir,
      ],
      { cwd: repoRoot, encoding: 'utf8', timeout: 15_000 },
    );

    expect(proc.status).toBe(1);
    const result = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
    expect(result.status).toBe('failed');
    expect(result.failureStage).toBe('scenario-validation');
    expect(result.errorCode).toBe('UNKNOWN_SCENARIO');

    const diagCheck = spawnSync(
      process.execPath,
      [path.join(repoRoot, VALIDATOR_SCRIPT_REL), '--dir', outDir, '--allow-diagnostic-failure'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(diagCheck.status).toBe(0);
  });

  it('script: scenario entry point rejects WebView2 and EdgeDriver version mismatch and records versions in diagnostic result', () => {
    const tmpDir = makeTempDir('win-realrun-mismatch-');
    const { installerPath, installerSha256 } = createFakeNsisInstaller(tmpDir);
    const fakeDriver = path.join(tmpDir, 'fake-msedgedriver.sh');
    fs.writeFileSync(
      fakeDriver,
      '#!/bin/sh\necho "Microsoft Edge WebDriver 120.0.2210.91 (f469d579f138ffc82b54354de66117c1cb1bb923)"\n',
      { mode: 0o755 },
    );
    const outDir = path.join(tmpDir, 'evidence');

    const proc = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, RUNNER_SCRIPT_REL),
        '--scenario',
        'ctrl-p-ctrl-f-session-search',
        '--sha',
        '921c30b190abcdef1234567890abcdef12345678',
        '--installer',
        installerPath,
        '--installer-sha256',
        installerSha256,
        '--edgedriver',
        fakeDriver,
        '--webview2-version',
        '131.0.2903.86',
        '--data-dir',
        path.join(tmpDir, 'data'),
        '--out-dir',
        outDir,
      ],
      { cwd: repoRoot, encoding: 'utf8', timeout: 15_000 },
    );

    expect(proc.status).toBe(1);
    const result = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
    expect(result.status).toBe('failed');
    expect(result.failureStage).toBe('driver-preflight');
    expect(result.errorCode).toBe('WEBVIEW2_DRIVER_MISMATCH');
    expect(result.versions.webview2Runtime).toBe('131.0.2903.86');
    expect(result.versions.edgeDriver).toBe('120.0.2210.91');
    const logText = fs.readFileSync(path.join(outDir, 'diagnostics', 'scenario.log'), 'utf8');
    expect(logText).toContain('131.0.2903.86');
    expect(logText).toContain('120.0.2210.91');
  });

  it('script: seeds isolated meeting-notes conversation via production DatabaseService session shape', async () => {
    const dataDir = makeTempDir('win-realrun-seed-');
    const seedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      CODE_AGENT_DATA_DIR: dataDir,
      CODE_AGENT_WEB_MODE: 'true',
      TSX_TSCONFIG_PATH: path.join(repoRoot, 'tsconfig.json'),
    };
    delete seedEnv.CODE_AGENT_CLI_MODE;
    delete seedEnv.NODE_OPTIONS;
    const seedProc = spawnSync(
      process.execPath,
      ['--import', tsxLoader, path.join(repoRoot, SEED_SCRIPT_REL), '--data-dir', dataDir],
      { cwd: repoRoot, encoding: 'utf8', env: seedEnv, timeout: 30_000 },
    );
    expect(seedProc.status, seedProc.stderr || seedProc.stdout).toBe(0);

    process.env.CODE_AGENT_WEB_MODE = 'true';
    const { DatabaseService } = await import('../../src/host/services/core/databaseService');
    const db = new DatabaseService(dataDir);
    try {
      await db.initialize();
      const sessions = db.listSessions(10, 0, false, null);
      expect(sessions).toHaveLength(1);
      expect(sessions[0].id).toBe('win-realrun-meeting-notes-01');
      expect(sessions[0].title).toBe('Weekly product sync meeting notes');
      expect(sessions[0].userId ?? null).toBeNull();

      const messages = db.getMessages('win-realrun-meeting-notes-01');
      expect(messages).toHaveLength(2);
      expect(messages.some((m) => m.content.includes('MNOTE-4821'))).toBe(true);
    } finally {
      db.close();
    }
  });

  it('script: validates a complete fixture bundle through the real evidence validator CLI', () => {
    const bundleDir = makeTempDir('win-realrun-valid-bundle-');
    const { testedSha, installerSha256, scenario } = writeCompleteFixtureEvidenceBundle(bundleDir);

    const proc = spawnSync(
      process.execPath,
      [
        path.join(repoRoot, VALIDATOR_SCRIPT_REL),
        '--dir',
        bundleDir,
        '--expected-sha',
        testedSha,
        '--expected-installer-sha256',
        installerSha256,
        '--expected-scenario',
        scenario,
      ],
      { cwd: repoRoot, encoding: 'utf8' },
    );

    expect(proc.status).toBe(0);
    expect(proc.stdout).toContain('[windows-realrun-evidence] PASS');
  });

  it('script: rejects an evidence bundle missing the Ctrl+F full-screen PNG or print-absence proof', () => {
    const bundleDir = makeTempDir('win-realrun-missing-ctrlf-');
    writeCompleteFixtureEvidenceBundle(bundleDir);
    fs.unlinkSync(path.join(bundleDir, 'screenshots', '03-ctrl-f-in-session-find.png'));

    const missingPngRun = spawnSync(
      process.execPath,
      [path.join(repoRoot, VALIDATOR_SCRIPT_REL), '--dir', bundleDir],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(missingPngRun.status).toBe(1);
    expect(missingPngRun.stderr).toContain('03-ctrl-f-in-session-find.png');

    // Restore PNG, then flip native printDialogDetected to true and verify rejection.
    const bundleDir2 = makeTempDir('win-realrun-print-detected-');
    writeCompleteFixtureEvidenceBundle(bundleDir2);
    const resultPath = path.join(bundleDir2, 'result.json');
    const mutated = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    mutated.steps[0].nativeWindow.printDialogDetected = true;
    fs.writeFileSync(resultPath, `${JSON.stringify(mutated, null, 2)}\n`, 'utf8');

    const printRun = spawnSync(
      process.execPath,
      [path.join(repoRoot, VALIDATOR_SCRIPT_REL), '--dir', bundleDir2],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(printRun.status).toBe(1);
    expect(printRun.stderr).toContain('nativeWindow.printDialogDetected must be false');
  });

  it('script: accepts UTF-8 BOM-prefixed Windows JSON files and rejects missing CLI option values', () => {
    const bundleDir = makeTempDir('win-realrun-bom-');
    writeCompleteFixtureEvidenceBundle(bundleDir);
    for (const rel of ['result.json', 'diagnostics/native-windows.json', 'diagnostics/scenario.log']) {
      const fullPath = path.join(bundleDir, rel);
      const raw = fs.readFileSync(fullPath, 'utf8');
      fs.writeFileSync(fullPath, `\uFEFF${raw}`, 'utf8');
    }

    const bomRun = spawnSync(
      process.execPath,
      [path.join(repoRoot, VALIDATOR_SCRIPT_REL), '--dir', bundleDir],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(bomRun.status).toBe(0);

    const missingValRun = spawnSync(
      process.execPath,
      [path.join(repoRoot, OVERLAY_SCRIPT_REL), '--out'],
      { cwd: repoRoot, encoding: 'utf8' },
    );
    expect(missingValRun.status).not.toBe(0);
    expect(missingValRun.stderr).toContain('--out requires a non-empty file path');
  });
});
