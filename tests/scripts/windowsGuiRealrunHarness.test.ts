// @vitest-environment jsdom

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import { load as loadYaml } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { assembleTsxChildArgv } from '../../scripts/acceptance/tsxChildArgv';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tsxPreflight = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'preflight.cjs');
const tsxLoader = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs');

const WORKFLOW_REL = '.github/workflows/build-windows-test.yml';
const BUILD_ONLY = "inputs.scenario == 'build-only'";
const GUI_ONLY = "(inputs.scenario == 'ctrl-p-ctrl-f-session-search' || inputs.scenario == 'resident-host-quit-cim-baseline' || inputs.scenario == 'resident-host-attach-lifecycle')";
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
        activeSessionId: 'win-realrun-meeting-notes-01',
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
      foreground: { appProcessId: 4242, appWindowHandle: 1234, foregroundWindowHandle: 1234 },
      nativeWindow: {
        label: shot.id,
        capturedAt: '2026-12-04T10:00:00.000Z',
        printDialogDetected: false,
        checkedWindowCount: 1,
        observedWindows: [
          {
            name: 'Agent Neo',
            className: 'Tauri Window',
            processId: 4242,
            handle: 1234,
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
    '"Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time","Window Title"\n"Agent Neo.exe","4242","Console","1","92,100 K","Running","runner","0:00:03","Agent Neo"\n',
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

describe('windows-realrun workflow static and wiring contracts', () => {
  it('static: workflow_dispatch-only trigger on windows-latest with fixed allowlisted scenario input', () => {
    const workflow = parseWorkflow();
    expect(Object.keys(workflow.on ?? {})).toEqual(['workflow_dispatch']);
    expect(workflow.permissions).toEqual({ contents: 'read' });

    const scenarioInput = workflow.on?.workflow_dispatch?.inputs?.scenario;
    expect(scenarioInput).toBeDefined();
    expect(scenarioInput?.default).toBe('build-only');
    expect(scenarioInput?.required).toBe(false);
    expect(scenarioInput?.type).toBe('choice');
    expect(scenarioInput?.options).toEqual([
      'build-only',
      'ctrl-p-ctrl-f-session-search',
      'resident-host-quit-cim-baseline',
      'resident-host-attach-lifecycle',
    ]);

    const job = workflow.jobs?.['build-windows-test'];
    expect(job).toBeDefined();
    expect(job?.['runs-on']).toBe('windows-latest');
  });

  it('static: same-commit checkout SHA, unsigned overlay without updater signing, verified local x64 NSIS hash, and silent /S install check', () => {
    const workflow = parseWorkflow();
    const steps = workflow.jobs?.['build-windows-test']?.steps ?? [];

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

    const variantSteps = steps.filter((step) => step.if === GUI_ONLY);
    const overlayIndex = variantSteps.findIndex((step) => step.run?.includes(OVERLAY_SCRIPT_REL));
    const buildIndex = variantSteps.findIndex((step) => step.run?.includes('cargo tauri build'));
    const verifyIndex = variantSteps.findIndex((step) => step.run?.includes('--stage post'));
    expect(overlayIndex).toBeGreaterThanOrEqual(0);
    expect(buildIndex).toBeGreaterThan(overlayIndex);
    expect(verifyIndex).toBeGreaterThan(buildIndex);
    expect(variantSteps[buildIndex].run).toContain('tauri.win32.realrun-unsigned.json');
    expect(variantSteps[buildIndex].env?.TAURI_SIGNING_PRIVATE_KEY).toBeUndefined();

    const installStep = steps.find((step) => step.name?.includes('silent install (/S)'));
    expect(installStep?.if).toBe(GUI_ONLY);
    expect(variantSteps.indexOf(installStep!)).toBeGreaterThan(verifyIndex);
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

  it('passes the WebView2 port only through the unsigned overlay and keeps both launchers in sync', () => {
    const config = readRepoText('src-tauri/tauri.conf.json');
    const platform = spawnSync(process.execPath, ['scripts/tauri-platform-config.mjs', 'win32-x64'],
      { cwd: repoRoot, encoding: 'utf8' });
    expect(platform.status).toBe(0);
    for (const production of [config, platform.stdout]) {
      expect(production).not.toMatch(/additionalBrowserArgs|remote-debugging-port/);
    }

    const base = path.join(makeTempDir('win-realrun-platform-'), 'base.json');
    fs.writeFileSync(base, platform.stdout);
    const run = spawnSync(process.execPath, [OVERLAY_SCRIPT_REL, '--base', base],
      { cwd: repoRoot, encoding: 'utf8' });
    expect(run.status).toBe(0);
    const windows = JSON.parse(run.stdout).app?.windows;
    const expected = JSON.parse(config).app.windows;
    const mainIndex = expected.findIndex((win: { label: string }) => win.label === 'main');
    expect(mainIndex).toBeGreaterThanOrEqual(0);
    const args = windows?.[mainIndex]?.additionalBrowserArgs;
    const port = args?.match(/--remote-debugging-port=(\d+)/)?.[1];
    expect.soft(port).toBe('9339');
    expected[mainIndex].additionalBrowserArgs =
      '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=9339';
    expect.soft(windows).toEqual(expected);

    for (const script of [PS_SCRIPT_REL, 'scripts/acceptance/windows-realrun/invoke-windows-resident-host-helpers.ps1']) {
      const ps = readRepoText(script);
      expect.soft(ps.match(/^\s*\$debugPort = (\d+)\s*$/m)?.[1] ?? null, script).toBe(port);
      expect(ps).toMatch(/\$psi\.EnvironmentVariables\['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'\] = "--remote-debugging-port=\$debugPort"/i);
      expect(ps).toContain("$_.type -eq 'page' -and $_.url -like 'http://localhost:8180*'");
      expect(ps).toContain('$windowDeadline = [DateTime]::UtcNow.AddSeconds(75)');
    }
  });

  it('static: default build keeps its signed updater build and test publishing separate from GUI evidence', () => {
    const steps = parseWorkflow().jobs?.['build-windows-test']?.steps ?? [];
    const onlyBuild = steps.filter((step) => step.if === BUILD_ONLY);
    const onlyGui = steps.filter((step) => step.if === GUI_ONLY);
    expect(onlyBuild.find((step) => step.run?.includes('cargo tauri build'))?.env)
      .toHaveProperty('TAURI_SIGNING_PRIVATE_KEY');
    for (const step of steps.filter((step) => step.run?.includes('ossutil') ||
      step.with?.name === 'agent-neo-win-x64-test-setup')) {
      expect(step.if).toBe(BUILD_ONLY);
    }
    expect(onlyBuild.some((step) => step.run?.includes('ossutil'))).toBe(true);
    expect(onlyBuild.some((step) => step.with?.name === 'agent-neo-win-x64-test-setup')).toBe(true);

    const run = onlyGui.find((step) => step.run?.includes(RUNNER_SCRIPT_REL));
    expect(run?.env?.REALRUN_SCENARIO).toBe('${{ inputs.scenario }}');
    expect(run?.run).toContain('--scenario "${REALRUN_SCENARIO}"');
    expect(run?.run).toContain('--installer "${INSTALLER_PATH}"');
    expect(run?.run).toContain('--installer-sha256 "${INSTALLER_SHA256}"');
    expect(run?.run).toContain(VALIDATOR_SCRIPT_REL);
  });

  it('static: workflow always collects fallback diagnostics and always uploads evidence artifact', () => {
    const workflow = parseWorkflow();
    const steps = workflow.jobs?.['build-windows-test']?.steps ?? [];

    const fallbackDiagStep = steps.find((step) => step.name?.includes('Collect fallback diagnostics'));
    expect(fallbackDiagStep?.if).toBe(`always() && ${GUI_ONLY}`);
    expect(fallbackDiagStep?.run).toContain('tasklist.exe');

    const uploadStep = steps.find((step) => step.with?.name === 'windows-gui-realrun-evidence');
    expect(uploadStep).toBeDefined();
    expect(uploadStep?.if).toBe(`always() && ${GUI_ONLY}`);
    expect(uploadStep?.uses).toBe('actions/upload-artifact@v4');
    expect(uploadStep?.with?.path).toBe('${{ runner.temp }}/windows-realrun-evidence');
    expect(uploadStep?.with?.['if-no-files-found']).toBe('error');
  });

  it('static: PowerShell scenario wires UIAutomation, SendKeys, loopback WebView2 EdgeDriver attach, and three Ctrl+P/Ctrl+F assertions', () => {
    const psText = readRepoText(PS_SCRIPT_REL);
    const spec = JSON.parse(readRepoText(SPEC_REL));

    expect(psText).toContain('Add-Type -AssemblyName UIAutomationClient');
    expect(psText).toContain('Add-Type -AssemblyName UIAutomationTypes');
    expect(psText.match(/SendWait\(/g)).toHaveLength(1);
    for (const number of [1, 2, 3]) {
      expect(psText).toContain(`$foreground${number} = Send-AppKeys -Keys $step${number}Spec.accelerator`);
    }
    expect(psText).toContain("browserName      = 'webview2'");
    expect(psText).toContain('debuggerAddress = "127.0.0.1:$debugPort"');
    expect(psText).toContain("$psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir");
    expect(psText).toContain('$parsed.Build -eq $RuntimeVersion.Build');
    expect(psText).toContain('$fallback.Build -ne $RuntimeVersion.Build');
    expect(psText).toContain('$parsedRuntime.Build -ne $driverInfo.Version.Build');
    expect(psText).toContain('$liveVer.Build -ne $driverInfo.Version.Build');
    expect(psText).toContain('CopyFromScreen');
    expect(psText).toContain('tasklist.exe /v /fo csv');
    expect(psText).toContain('taskkill.exe /PID $appProcess.Id /T /F');

    const logIndex = psText.indexOf('Write-ScenarioLog "installedExe=');
    const launchIndex = psText.indexOf('[System.Diagnostics.Process]::Start($psi)');
    expect(logIndex).toBeGreaterThan(0);
    expect(launchIndex).toBeGreaterThan(logIndex);

    expect(spec.scenarios['ctrl-p-ctrl-f-session-search'].steps.map((s: { id: string; accelerator: string }) => [s.id, s.accelerator])).toEqual([
      ['ctrl-p-expanded-sidebar', '^p'],
      ['ctrl-p-collapsed-sidebar', '^p'],
      ['ctrl-f-in-session-find', '^f'],
    ]);
  });

  it('static: every native SendKeys call checks foreground ownership immediately before sending', () => {
    const psText = readRepoText(PS_SCRIPT_REL);
    const sender = psText.match(/function Send-AppKeys \{[\s\S]*?^\}/m)?.[0];
    expect(sender).toMatch(/\$actual = \[NeoWin32Gui\]::GetForegroundWindow\(\)\s+if \(\$expected -eq \[IntPtr\]::Zero -or \$actual -ne \$expected\) \{\s+throw [^\r\n]+\s+\}\s+\[System.Windows.Forms.SendKeys\]::SendWait\(\$Keys\)/);
  });

  it('script: reads Ctrl+F proof from the production chat scope even with lookalikes outside it', () => {
    const snippet = readRepoText(PS_SCRIPT_REL).match(/\$dom3 = Invoke-DomScript[^\n]+@"\r?\n([\s\S]+?)^"@/m)?.[1];
    expect(snippet).toBeDefined();
    document.body.innerHTML = `
      <aside>Weekly product sync meeting notes
        <div data-virtuoso-first-item-index>MNOTE-4821</div>
        <div><input placeholder="Search this session…" value="MNOTE-4821"><span>1/1</span></div>
      </aside>
      <div data-current-session-id="wrong-session">
        <div data-virtuoso-first-item-index>Unrelated conversation</div>
        <div><input placeholder="Search this session…" value="MNOTE-4821"></div>
      </div>
    `;
    try {
      // jsdom has no layout engine to compute visible text.
      for (const el of document.querySelectorAll<HTMLElement>('body, [data-virtuoso-first-item-index]')) {
        el.innerText = el.textContent ?? '';
      }
      // WebDriver executes the here-string as a function body with arguments.
      const observe = new Function('document', 'phrase', 'return (function () {' + snippet + '}).call(null, phrase);');
      const input = document.querySelector<HTMLInputElement>('[data-current-session-id] input')!;
      input.focus();
      expect(observe(document, 'MNOTE-4821')).toMatchObject({
        activeSessionId: 'wrong-session', conversationContainsKnownMessage: false, matchCount: 0, inputFocused: true,
      });
      const chat = input.closest('[data-current-session-id]')!;
      chat.setAttribute('data-current-session-id', 'win-realrun-meeting-notes-01');
      chat.querySelector<HTMLElement>('[data-virtuoso-first-item-index]')!.innerText = 'Meeting notes: MNOTE-4821';
      input.parentElement!.insertAdjacentHTML('beforeend', '<span>1/1</span>');
      expect(observe(document, 'MNOTE-4821')).toMatchObject({
        activeSessionId: 'win-realrun-meeting-notes-01', conversationContainsKnownMessage: true, matchCount: 1, inputFocused: true,
      });
    } finally {
      document.body.replaceChildren();
    }
  });

  it('static: repository structure rejects an unrelated 23rd workflow', () => {
    const dir = makeTempDir('win-realrun-structure-');
    const gate = 'scripts/ci/check-repository-structure.mjs';
    function fixture(rel: string, content = '') {
      const fullPath = path.join(dir, rel);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content);
    }
    expect(spawnSync('git', ['init', '--quiet', dir]).status).toBe(0);
    fixture(gate, readRepoText(gate));
    for (const rel of [
      ...['', 'src/host/', 'tests/', 'scripts/', '.github/'].map((prefix) => prefix + 'README.md'),
      ...['repo-map', 'source-map', 'overview'].map((name) => `docs/architecture/${name}.md`),
      '.github/workflows/repository-structure.yml',
    ]) fixture(rel);
    fixture('docs/ARCHITECTURE.md', '### 目录结构\n### 工具体系\n');
    for (let index = 1; index < 21; index++) fixture(`.github/workflows/existing-${index}.yml`);
    const workflow = readRepoText(WORKFLOW_REL);
    fixture(WORKFLOW_REL, workflow);
    const check = () => spawnSync(process.execPath, [path.join(dir, gate)], { encoding: 'utf8' });
    const atCeiling = check();
    expect(atCeiling.status).toBe(0);
    expect(atCeiling.stdout).toContain('"workflows": 22');
    fixture('.github/workflows/extra.yml', 'name: Unrelated workflow\non: workflow_dispatch\n');
    const overCeiling = check();
    expect(overCeiling.status).toBe(1);
    expect(overCeiling.stderr).toContain('GitHub workflows: 23 exceeds ratchet 22');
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
    expect(doc).toContain('gh workflow run build-windows-test.yml');
    expect(readRepoText('.github/README.md')).toContain('build-windows-test.yml');
    expect(readRepoText('scripts/README.md')).toContain('windows-gui-realrun.md');
  });

  it('static: scenario entry point wires tsx child spawn through assembleTsxChildArgv file URL helper', () => {
    const runnerText = readRepoText(RUNNER_SCRIPT_REL);
    expect(runnerText).toContain("import { assembleTsxChildArgv } from '../tsxChildArgv.ts';");
    expect(runnerText).toContain('assembleTsxChildArgv(');
    expect(runnerText).toContain("process.platform === 'win32'");
    expect(runnerText).not.toContain("'--import'");
    expect(runnerText).not.toContain('"--import"');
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

  it.each([
    { driverVersion: '131.0.2904.91', stage: 'driver-preflight', error: 'WEBVIEW2_DRIVER_MISMATCH' },
    { driverVersion: '131.0.2903.91', stage: 'gui-preflight', error: 'WINDOWS_HOST_REQUIRED' },
  ])('script: scenario entry point handles EdgeDriver $driverVersion with diagnostic $error', ({ driverVersion, stage, error }) => {
    const tmpDir = makeTempDir('win-realrun-mismatch-');
    const { installerPath, installerSha256 } = createFakeNsisInstaller(tmpDir);
    const fakeDriver = path.join(tmpDir, 'fake-msedgedriver.sh');
    fs.writeFileSync(
      fakeDriver,
      `#!/bin/sh\necho "Microsoft Edge WebDriver ${driverVersion}"\n`,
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
      { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 },
    );

    expect(proc.status).toBe(1);
    const result = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
    expect(result.status).toBe('failed');
    expect(result.failureStage).toBe(stage);
    expect(result.errorCode).toBe(error);
    expect(result.versions.webview2Runtime).toBe('131.0.2903.86');
    expect(result.versions.edgeDriver).toBe(driverVersion);
    const logText = fs.readFileSync(path.join(outDir, 'diagnostics', 'scenario.log'), 'utf8');
    expect(logText).toContain('131.0.2903.86');
    expect(logText).toContain(driverVersion);
  }, 60_000);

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
      assembleTsxChildArgv(
        {
          preflightPath: tsxPreflight,
          loaderPath: tsxLoader,
          childEntry: path.join(repoRoot, SEED_SCRIPT_REL),
        },
        ['--data-dir', dataDir],
        process.platform === 'win32',
      ),
      { cwd: repoRoot, encoding: 'utf8', env: seedEnv, timeout: 60_000 },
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
  }, 90_000);

  it('script: scenario entry point spawns session seed via file:// tsx loader URL and avoids Node 24 ERR_UNSUPPORTED_ESM_URL_SCHEME on Windows drive paths', () => {
    const tmpDir = makeTempDir('win-realrun-esm-url-');
    const { installerPath, installerSha256 } = createFakeNsisInstaller(tmpDir);
    const fakeDriver = path.join(tmpDir, 'fake-msedgedriver.sh');
    fs.writeFileSync(
      fakeDriver,
      '#!/bin/sh\necho "Microsoft Edge WebDriver 131.0.2903.91"\n',
      { mode: 0o755 },
    );
    const dataDir = path.join(tmpDir, 'data');
    const outDir = path.join(tmpDir, 'evidence');
    const recordedSpawnsPath = path.join(tmpDir, 'recorded-spawns.json');
    const observerPreloadPath = path.join(tmpDir, 'observe-spawn.cjs');
    fs.writeFileSync(
      observerPreloadPath,
      [
        "const cp = require('node:child_process');",
        "const fs = require('node:fs');",
        "const mod = require('node:module');",
        'const orig = cp.spawnSync;',
        'const calls = [];',
        'cp.spawnSync = function patchedSpawnSync(cmd, args) {',
        '  calls.push({ cmd: String(cmd), args: Array.isArray(args) ? args.map(String) : [] });',
        `  fs.writeFileSync(${JSON.stringify(recordedSpawnsPath)}, JSON.stringify(calls), 'utf8');`,
        '  return orig.apply(this, arguments);',
        '};',
        'mod.syncBuiltinESMExports();',
        '',
      ].join('\n'),
      'utf8',
    );

    const proc = spawnSync(
      process.execPath,
      [
        '--require',
        observerPreloadPath,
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
        dataDir,
        '--out-dir',
        outDir,
      ],
      { cwd: repoRoot, encoding: 'utf8', timeout: 60_000 },
    );

    const result = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
    expect(result.failureStage).not.toBe('seed-session');
    expect(result.errorCode).not.toBe('SEED_SESSION_FAILED');
    expect(proc.status).toBe(1);
    expect(result.failureStage).toBe('gui-preflight');
    expect(result.errorCode).toBe('WINDOWS_HOST_REQUIRED');
    expect(fs.existsSync(path.join(dataDir, 'code-agent.db'))).toBe(true);

    const recordedCalls = JSON.parse(fs.readFileSync(recordedSpawnsPath, 'utf8')) as Array<{
      cmd: string;
      args: string[];
    }>;
    const nodeSeedCall = recordedCalls.find((call) => call.cmd === process.execPath);
    expect(nodeSeedCall).toBeDefined();
    const importIdx = nodeSeedCall!.args.indexOf('--import');
    expect(importIdx).toBeGreaterThanOrEqual(0);
    const importedLoaderSpecifier = nodeSeedCall!.args[importIdx + 1];
    expect(importedLoaderSpecifier.startsWith('file:///')).toBe(true);
    expect(importedLoaderSpecifier.includes('\\')).toBe(false);
    expect(importedLoaderSpecifier).toBe(
      pathToFileURL(tsxLoader, { windows: process.platform === 'win32' }).href,
    );
    const requireIdx = nodeSeedCall!.args.indexOf('--require');
    expect(requireIdx).toBeGreaterThanOrEqual(0);
    expect(nodeSeedCall!.args[requireIdx + 1]).toBe(tsxPreflight);

    // Verify Windows drive-letter checkout paths accepted by Node 24's ESM --import URL parser.
    const winCheckout = 'D:\\a\\code-agent\\code-agent';
    const winSeedArgv = assembleTsxChildArgv(
      {
        preflightPath: `${winCheckout}\\node_modules\\tsx\\dist\\preflight.cjs`,
        loaderPath: `${winCheckout}\\node_modules\\tsx\\dist\\loader.mjs`,
        childEntry: `${winCheckout}\\scripts\\acceptance\\windows-realrun\\seed-meeting-notes-session.ts`,
      },
      ['--data-dir', 'D:\\a\\_temp\\agent-neo-realrun-data'],
      true,
    );
    const winImportSpecifier = winSeedArgv[winSeedArgv.indexOf('--import') + 1];
    expect(winImportSpecifier).toBe(
      'file:///D:/a/code-agent/code-agent/node_modules/tsx/dist/loader.mjs',
    );
    const nodeSchemeCheck = spawnSync(
      process.execPath,
      ['--import', winImportSpecifier, '-e', 'process.exit(0)'],
      { encoding: 'utf8', timeout: 10_000 },
    );
    expect(nodeSchemeCheck.stderr).not.toContain('ERR_UNSUPPORTED_ESM_URL_SCHEME');
  }, 60_000);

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

  it.each([
    ['IHDR/IEND-only PNG', 'invalid full-screen PNG:'],
    ['wrong PNG dimensions', 'screenshotDimensions do not match decoded PNG'],
    ['wrong PNG digest', 'screenshotSha256 does not match actual PNG'],
    ['failed tasklist', 'tasklist capture must exit successfully'],
    ['tasklist error text', 'tasklist CSV must include a process row'],
    ['missing native step', 'missing or inconsistent labeled native-window snapshot'],
    ['empty window set', 'nativeWindow must list a non-empty set of inspected windows'],
    ['foreground mismatch', 'accelerator requires the launched Neo window in the foreground'],
    ['wrong active session', 'dom.activeSessionId must match'],
    ['missing live runtime', 'live WebView2 version missing or mismatched'],
    ['live runtime on same major but different build', 'live WebView2 version missing or mismatched'],
    ['installed runtime on same major but different build', 'versions invalid or mismatched'],
  ] as const)('script: validator CLI rejects %s', (condition, message) => {
    const dir = makeTempDir('win-realrun-invalid-');
    writeCompleteFixtureEvidenceBundle(dir);
    const resultPath = path.join(dir, 'result.json');
    const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    const nativePath = path.join(dir, 'diagnostics/native-windows.json');
    const native = JSON.parse(fs.readFileSync(nativePath, 'utf8'));
    const step = result.steps[2];
    switch (condition) {
      case 'IHDR/IEND-only PNG': {
        const imagePath = path.join(dir, step.screenshot);
        const image = fs.readFileSync(imagePath);
        const emptyPng = Buffer.concat([image.subarray(0, 33), pngChunk('IEND', Buffer.alloc(0))]);
        fs.writeFileSync(imagePath, emptyPng);
        step.screenshotSha256 = crypto.createHash('sha256').update(emptyPng).digest('hex');
        break;
      }
      case 'wrong PNG dimensions': step.screenshotDimensions.width--; break;
      case 'wrong PNG digest': step.screenshotSha256 = 'f'.repeat(64); break;
      case 'failed tasklist': result.artifacts.tasklistExitCode = 1; break;
      case 'tasklist error text':
        fs.writeFileSync(path.join(dir, 'diagnostics/tasklist.txt'), 'ERROR: Access is denied.\n');
        break;
      case 'missing native step': native.snapshots.pop(); break;
      case 'empty window set':
        step.nativeWindow.observedWindows = [];
        step.nativeWindow.checkedWindowCount = 0;
        native.snapshots[2] = step.nativeWindow;
        break;
      case 'foreground mismatch': step.foreground.foregroundWindowHandle = 5678; break;
      case 'wrong active session': step.dom.activeSessionId = 'wrong-session'; break;
      case 'missing live runtime': delete result.versions.liveWebview2Runtime; break;
      case 'live runtime on same major but different build': result.versions.liveWebview2Runtime = '131.0.2904.86'; break;
      case 'installed runtime on same major but different build': result.versions.webview2Runtime = '131.0.2904.86'; break;
    }
    fs.writeFileSync(resultPath, JSON.stringify(result));
    fs.writeFileSync(nativePath, JSON.stringify(native));
    const run = spawnSync(process.execPath, [path.join(repoRoot, VALIDATOR_SCRIPT_REL), '--dir', dir], { encoding: 'utf8' });
    expect(run.stderr).toContain(message);
    expect(run.status).toBe(1);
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
