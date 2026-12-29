import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { load as loadYaml } from 'js-yaml';
import { afterEach, describe, expect, it } from 'vitest';
import { isChildGone } from '../../scripts/acceptance/childProcessState';
import {
  ATTACH_SCENARIO,
  BASELINE_SCENARIO,
  createFakeNsisInstaller,
  type MutableFixtureBundle,
  SHORTCUT_SCENARIO,
  tasklistCsv,
  writeAttachFixtureEvidenceBundle,
  writeBaselineFixtureEvidenceBundle,
} from './windowsGuiRealrunFixtureBuilders';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW_REL = '.github/workflows/build-windows-test.yml';
const SPEC_REL = 'scripts/acceptance/windows-realrun/scenario-spec.json';
const RUNNER_REL = 'scripts/acceptance/windows-realrun/run-windows-realrun.mjs';
const VALIDATOR_REL = 'scripts/acceptance/windows-realrun/validate-windows-realrun-evidence.mjs';
const STUB_REL = 'scripts/acceptance/windows-realrun/loopback-model-stub.mjs';
const PS_MAIN_REL = 'scripts/acceptance/windows-realrun/invoke-windows-gui-scenario.ps1';
const PS_HELPERS_REL = 'scripts/acceptance/windows-realrun/invoke-windows-resident-host-helpers.ps1';
const PS_SCENARIOS_REL = 'scripts/acceptance/windows-realrun/invoke-windows-resident-host-scenarios.ps1';
const DOC_REL = 'docs/testing/windows-gui-realrun.md';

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

function runValidatorCli(bundleDir: string, extraArgs: string[] = []) {
  return spawnSync(
    process.execPath,
    [path.join(repoRoot, VALIDATOR_REL), '--dir', bundleDir, ...extraArgs],
    { cwd: repoRoot, encoding: 'utf8' },
  );
}

describe('windows-realrun baseline quit/CIM and attach lifecycle contracts', () => {
  it('static: pins workflow-to-runner scenario wiring, unchanged build-only/shortcut routes, CIM probe parity, and 1,000-line file budgets', () => {
    const workflow = loadYaml(readRepoText(WORKFLOW_REL)) as {
      on?: { workflow_dispatch?: { inputs?: { scenario?: { default?: string; options?: string[] } } } };
      jobs?: { 'build-windows-test'?: { steps?: Array<{ name?: string; if?: string; run?: string }> } };
    };
    const spec = JSON.parse(readRepoText(SPEC_REL));

    expect(spec.defaultScenario).toBe(SHORTCUT_SCENARIO);
    expect(spec.allowedScenarios).toEqual([
      SHORTCUT_SCENARIO,
      BASELINE_SCENARIO,
      ATTACH_SCENARIO,
      'resident-host-nonascii-path',
      'stop-and-quit-resume',
    ]);
    expect(workflow.on?.workflow_dispatch?.inputs?.scenario?.default).toBe('build-only');
    expect(workflow.on?.workflow_dispatch?.inputs?.scenario?.options).toEqual([
      'build-only',
      SHORTCUT_SCENARIO,
      BASELINE_SCENARIO,
      ATTACH_SCENARIO,
      'resident-host-nonascii-path',
      'stop-and-quit-resume',
    ]);

    const expectedGuiCondition =
      "(inputs.scenario == 'ctrl-p-ctrl-f-session-search' || inputs.scenario == 'resident-host-quit-cim-baseline' || inputs.scenario == 'resident-host-attach-lifecycle' || inputs.scenario == 'resident-host-nonascii-path' || inputs.scenario == 'stop-and-quit-resume')";
    const steps = workflow.jobs?.['build-windows-test']?.steps ?? [];
    for (const stepName of [
      'Resolve checkout SHA',
      'Prepare unsigned test-only Windows overlay',
      'Build unsigned x64 NSIS installer',
      'Verify unsigned NSIS artifact (post)',
      'silent install (/S)',
      'Run Windows GUI scenario and validate complete evidence',
    ]) {
      const matched = steps.find((s) => s.name?.includes(stepName));
      expect(matched?.if, stepName).toBe(expectedGuiCondition);
    }

    const psMain = readRepoText(PS_MAIN_REL);
    const psHelpers = readRepoText(PS_HELPERS_REL);
    const psScenarios = readRepoText(PS_SCENARIOS_REL);
    expect(psMain.match(/SendWait\(/g)).toHaveLength(1);
    expect(psHelpers).not.toContain('SendWait(');
    expect(psScenarios).not.toContain('SendWait(');
    expect(psHelpers).toContain("window.__TAURI_INTERNALS__.invoke('plugin:process|exit', { code: 0 })");
    expect(psHelpers).toContain('Get-CimInstance Win32_Process -Filter "ProcessId=');

    expect(readRepoText(RUNNER_REL)).toContain("spawnSync('powershell.exe'");
    expect(psHelpers).not.toContain('.ArgumentList');
    expect(psHelpers).toContain('-NonInteractive -EncodedCommand');
    expect(psHelpers).toContain('::new($picked.Node, $scriptArgument)');
    expect(psHelpers.match(/Start-IsolatedNeoShell -LaunchExePath/g)).toHaveLength(2);
    expect(psHelpers).toContain("$psi.EnvironmentVariables['CODE_AGENT_DATA_DIR'] = $DataDir");
    expect(psHelpers).toContain('$wake.ExitCode -ne 0');
    expect(psScenarios).toContain('Wait-SingleInstanceWake -Handle $shellHandle');
    expect(psScenarios).not.toContain('Focus-AppWindow');
    expect(psScenarios).not.toContain('Start-StandalonePackagedDaemon');
    expect(psScenarios).not.toContain('steps[');
    expect(psScenarios).toContain('$script:appProcess.Kill()');
    expect(psScenarios).toContain('Assert-WorkingDaemonAttachment $attachedShellPid $daemonPid1');
    expect(psHelpers).toContain('[NeoWin32Gui]::IsWindow($Handle)');
    expect(psScenarios).not.toContain("terminalOutcome = 'client-aborted'");

    const doc = readRepoText(DOC_REL);
    expect(doc).toContain(BASELINE_SCENARIO);
    expect(doc).toContain(ATTACH_SCENARIO);
    expect(doc).toContain('cim-probe-stdout.txt');
    expect(doc).toContain('daemon-pid-before-reopen.json');

    for (const rel of [
      WORKFLOW_REL,
      SPEC_REL,
      RUNNER_REL,
      VALIDATOR_REL,
      STUB_REL,
      'scripts/acceptance/windows-realrun/contract.mjs',
      'scripts/acceptance/windows-realrun/resident-host-contract.mjs',
      'scripts/acceptance/windows-realrun/seed-meeting-notes-session.ts',
      PS_MAIN_REL,
      PS_HELPERS_REL,
      PS_SCENARIOS_REL,
      'tests/scripts/windowsGuiRealrunHarness.test.ts',
      'tests/scripts/windowsGuiRealrunOverlay.test.ts',
      'tests/scripts/windowsGuiRealrunFixtureBuilders.ts',
      'tests/scripts/windowsGuiRealrunQuitAttach.test.ts',
    ]) {
      const lines = readRepoText(rel).split('\n').length;
      expect(lines, `${rel} must stay under 1,000 physical lines`).toBeLessThan(1000);
    }
  });

  it.each([BASELINE_SCENARIO, ATTACH_SCENARIO, 'stop-and-quit-resume'])(
    'script: runner CLI wires isolated loopback model config and dummy credentials for %s without leaking secrets',
    (scenarioId) => {
      const tmpDir = makeTempDir('win-realrun-runner-phase-');
      const { installerPath, installerSha256 } = createFakeNsisInstaller(tmpDir, scenarioId);
      const fakeDriver = path.join(tmpDir, 'fake-msedgedriver.sh');
      fs.writeFileSync(fakeDriver, '#!/bin/sh\necho "Microsoft Edge WebDriver 131.0.2903.91"\n', { mode: 0o755 });
      const dataDir = path.join(tmpDir, 'phase-data');
      const outDir = path.join(tmpDir, 'evidence');

      // Inspect the runner's spawn options before Node adds platform defaults.
      // Keep the real stub and seed processes, and never log environment values.
      const probe = path.join(tmpDir, 'observe-spawn.cjs');
      fs.writeFileSync(probe, `
        const cp = require('node:child_process');
        const spawn = cp.spawn;
        cp.spawn = (file, args, options) => {
          if (args[0].endsWith('loopback-model-stub.mjs')) {
            const env = options.env;
            const keys = Object.keys(env).sort();
            const forwarded = keys.filter(key => env[key] === process.env[key]);
            require('node:fs').writeFileSync(__dirname + '/spawn.json', JSON.stringify({ keys, forwarded }));
          }
          return spawn(file, args, options);
        };
        require('node:module').syncBuiltinESMExports();
      `);
      const proc = spawnSync(
        process.execPath,
        [
          '--require', probe,
          path.join(repoRoot, RUNNER_REL),
          '--scenario',
          scenarioId,
          '--sha',
          '4a0b7938be111111111122222222223333333333',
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
        {
          cwd: repoRoot, encoding: 'utf8', timeout: 60_000,
          env: { ...process.env, SystemRoot: 'win-root', ComSpec: 'cmd.exe', PATHEXT: '.EXE;.CMD', PRIVATE_SENTINEL: 'excluded' },
        },
      );

      const allowed = ['ComSpec', 'PATH', 'PATHEXT', 'SystemRoot'];
      expect(JSON.parse(fs.readFileSync(path.join(tmpDir, 'spawn.json'), 'utf8'))).toEqual({ keys: allowed, forwarded: allowed });
      expect(proc.status).toBe(1);
      const result = JSON.parse(fs.readFileSync(path.join(outDir, 'result.json'), 'utf8'));
      expect(result.scenario).toBe(scenarioId);
      expect(result.failureStage).toBe('gui-preflight');
      expect(result.errorCode).toBe('WINDOWS_HOST_REQUIRED');

      if (scenarioId === 'stop-and-quit-resume') {
        expect(fs.readFileSync(path.join(dataDir, 'checklist-workspace', 'verify-release-checklist.cjs'), 'utf8'))
          .toBe(readRepoText('scripts/acceptance/windows-realrun/verify-release-checklist.cjs'));
      }
      const seededConfig = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
      expect(seededConfig.models.defaultProvider).toBe('zhipu');
      expect(seededConfig.models.providers.zhipu.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      expect(seededConfig.models.providers.zhipu.apiKey).toBe('local-windows-realrun-dummy');
      const seededEnv = fs.readFileSync(path.join(dataDir, '.env'), 'utf8');
      expect(seededEnv.trim()).toBe('ZHIPU_API_KEY=local-windows-realrun-dummy');
    },
    90_000,
  );

  it('observes a live stopped row without holding SQLite across the last writer close', () => {
    const dir = makeTempDir('win-stop-snapshot-');
    const file = path.join(dir, 'code-agent.db');
    const db = new DatabaseSync(file);
    try {
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE durable_runs (run_id, session_id, status, attempt, created_at, updated_at, terminal_at, envelope_json);
        INSERT INTO durable_runs VALUES ('r', 's', 'waiting', 1, 1, 2, NULL, '{"interruptCause":"user_stop"}');`);
      const probe = spawnSync(process.execPath, [path.join(repoRoot, STUB_REL), '--read-stop-run', dir, 's'], { encoding: 'utf8' });
      expect(probe.status).toBe(0);
      expect(JSON.parse(probe.stdout).runs).toMatchObject([{ runId: 'r', status: 'waiting', interruptCause: 'user_stop' }]);
      expect(fs.existsSync(file + '-wal')).toBe(true);
    } finally {
      db.close();
    }
    expect(fs.existsSync(file + '-wal')).toBe(false);
    expect(fs.existsSync(file + '-shm')).toBe(false);
  });

  it('script: loopback-model-stub CLI holds active SSE task, snapshots SQLite durable_runs, releases completion, and records client abort', async () => {
    const tmpDir = makeTempDir('win-realrun-stub-cli-');
    const dataDir = path.join(tmpDir, 'data');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(dataDir, { recursive: true });
    const db = new DatabaseSync(path.join(dataDir, 'code-agent.db'));
    db.exec(`
      CREATE TABLE durable_runs (
        run_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        terminal_at INTEGER
      );
      INSERT INTO durable_runs VALUES ('run-live-01', 'win-realrun-meeting-notes-01', 'running', 1, 1000, 1000, NULL);
    `);
    db.close();

    const child = spawn(
      process.execPath,
      [path.join(repoRoot, STUB_REL), '--data-dir', dataDir, '--out-dir', outDir],
      { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    try {
      const startupLine = await new Promise<string>((resolve, reject) => {
        let buf = '';
        child.once('error', reject);
        child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
          buf += chunk;
          const idx = buf.indexOf('\n');
          if (idx !== -1) resolve(buf.slice(0, idx).trim());
        });
      });
      const { baseUrl } = JSON.parse(startupLine) as { baseUrl: string };

      const dbSnap = (await (
        await fetch(`${baseUrl}/__stub/db-snapshot?sessionId=win-realrun-meeting-notes-01`)
      ).json()) as { ok: boolean; runs: Array<{ runId: string; status: string }> };
      expect(dbSnap.ok).toBe(true);
      expect(dbSnap.runs).toEqual([expect.objectContaining({ runId: 'run-live-01', status: 'running' })]);

      const streamPromise = fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stream: true,
          messages: [{ role: 'user', content: '请总结本周周会纪要（TASK-BASELINE-01）' }],
        }),
      }).then((r) => r.text());

      let activeSeen = false;
      for (let i = 0; i < 30; i += 1) {
        const st = (await (await fetch(`${baseUrl}/__stub/status`)).json()) as { activeCount: number };
        if (st.activeCount === 1) {
          activeSeen = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(activeSeen).toBe(true);

      await fetch(`${baseUrl}/__stub/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'release-all' }),
      });
      const sseBody = await streamPromise;
      expect(sseBody).toContain('MNOTE-SUMMARY-DONE');
      expect(sseBody).toContain('data: [DONE]');

      // The installed host generates follow-up suggestions just after a turn ends.
      // It can quote the old controlled prompt before the next hold is armed.
      for (const mode of [{ stream: false }, {}]) {
        const suggestion = await fetch(`${baseUrl}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...mode,
            messages: [{ role: 'user', content: '用户: 请总结本周周会纪要（TASK-BASELINE-01）\n后续建议：' }],
          }),
          signal: AbortSignal.timeout(2500),
        });
        expect(suggestion.ok).toBe(true);
        expect(await suggestion.text()).not.toContain('MNOTE-SUMMARY-DONE');
        expect(await (await fetch(`${baseUrl}/__stub/status`)).json()).toMatchObject({
          activeCount: 0,
          completedRequests: expect.arrayContaining([
            expect.objectContaining({ matchedControlledPrompt: false, outcome: 'completed-immediate' }),
          ]),
        });
      }

      const abortCtrl = new AbortController();
      const abortedFetch = fetch(`${baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stream: true,
          messages: [{ role: 'user', content: '请整理风险项（TASK-ATTACH-STOP-02）' }],
        }),
        signal: abortCtrl.signal,
      })
        .then((r) => r.text())
        .catch(() => 'aborted');

      for (let i = 0; i < 30; i += 1) {
        const st = (await (await fetch(`${baseUrl}/__stub/status`)).json()) as { activeCount: number };
        if (st.activeCount === 1) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      abortCtrl.abort();
      await abortedFetch;

      let abortRecorded = false;
      for (let i = 0; i < 30; i += 1) {
        const st = (await (await fetch(`${baseUrl}/__stub/status`)).json()) as {
          completedRequests: Array<{ outcome: string }>;
        };
        if (st.completedRequests.some((r) => r.outcome === 'client-aborted')) {
          abortRecorded = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(abortRecorded).toBe(true);
    } finally {
      if (!isChildGone(child)) {
        const exited = new Promise<void>((resolve) => {
          child.once('exit', () => resolve());
        });
        child.kill();
        await exited;
      }
    }
  });

  it('script: validates distinct Baseline and Attach fixture bundles through the production validator CLI', () => {
    const baselineDir = makeTempDir('win-realrun-baseline-fixture-');
    const attachDir = makeTempDir('win-realrun-attach-fixture-');
    const attachGracefulDir = makeTempDir('win-realrun-attach-graceful-');

    const baseMeta = writeBaselineFixtureEvidenceBundle(baselineDir);
    const attachMeta = writeAttachFixtureEvidenceBundle(attachDir, 'forced-taskkill-graceful-send-failed');
    writeAttachFixtureEvidenceBundle(attachGracefulDir, 'graceful-taskkill');

    expect(baseMeta.testedSha).not.toBe(attachMeta.testedSha);
    expect(baseMeta.installerSha256).not.toBe(attachMeta.installerSha256);
    expect(baseMeta.result.dataDir).not.toBe(attachMeta.result.dataDir);
    expect(baseMeta.result.baseline?.ownedHostPid).not.toBe(
      attachMeta.result.attach?.reopenIdentity.preReopen.daemonPid,
    );
    expect(baseMeta.result.baseline?.tasks.continuityTask.runId).not.toBe(
      attachMeta.result.attach?.tasks.continuingTask.completedRunId,
    );
    expect(baseMeta.result.steps[0].foreground?.appWindowHandle).not.toBe(
      attachMeta.result.steps[0].foreground?.appWindowHandle,
    );

    const baseCheck = runValidatorCli(baselineDir, [
      '--expected-sha',
      baseMeta.testedSha,
      '--expected-installer-sha256',
      baseMeta.installerSha256,
      '--expected-scenario',
      BASELINE_SCENARIO,
    ]);
    expect(baseCheck.status, baseCheck.stderr).toBe(0);
    expect(baseCheck.stdout).toContain('[windows-realrun-evidence] PASS');

    const attachCheck = runValidatorCli(attachDir, [
      '--expected-sha',
      attachMeta.testedSha,
      '--expected-installer-sha256',
      attachMeta.installerSha256,
      '--expected-scenario',
      ATTACH_SCENARIO,
    ]);
    expect(attachCheck.status, attachCheck.stderr).toBe(0);
    expect(attachCheck.stdout).toContain('[windows-realrun-evidence] PASS');

    const attachGracefulCheck = runValidatorCli(attachGracefulDir, ['--expected-scenario', ATTACH_SCENARIO]);
    expect(attachGracefulCheck.status, attachGracefulCheck.stderr).toBe(0);
  });

  type RejectMutator = (dir: string, res: MutableFixtureBundle) => string[];
  const rejectionCases: Array<[string, 'baseline' | 'attach', RejectMutator, string]> = [
    ['timeline: baseline Enter request ends after observation', 'baseline', (dir, res) => {
      const file = path.join(dir, 'diagnostics/task-request-baseline-enter.json');
      const status = JSON.parse(fs.readFileSync(file, 'utf8'));
      const entered = res.steps.find(step => step.enterAttempt)!;
      status.completedRequests[0].endedAt = new Date(Date.parse(String(entered.observedAt)) + 1).toISOString();
      fs.writeFileSync(file, JSON.stringify(status));
      return [];
    }, 'request must end between action and completion observation'],
    ['timeline: completion before cold attach', 'attach', (_, res) => {
      const cold = res.steps.find(step => step.id === 'attach-cold-start-same-daemon-and-task')!;
      const completion = res.steps.find(step => step.id === 'attach-same-run-completed')!;
      completion.observedAt = new Date(Date.parse(String(cold.observedAt)) - 1).toISOString();
      return [];
    }, 'request must end between action and completion observation'],
    ['timeline: completion before request end', 'attach', (dir, res) => {
      const file = path.join(dir, 'diagnostics/task-request-cold-start.json');
      const end = JSON.parse(fs.readFileSync(file, 'utf8')).completedRequests[0].endedAt;
      const completion = res.steps.find(step => step.id === 'attach-same-run-completed')!;
      completion.observedAt = new Date(Date.parse(end) - 1).toISOString();
      return [];
    }, 'request must end between action and completion observation'],
    ['baseline Enter stops instead of keeping work', 'baseline', (_, res) => {
      res.steps[3].enterAttempt!.appExited = true;
      return [];
    }, 'isolated Enter attempt must verify dialog foreground'],
    ['baseline stale lock before reopening', 'baseline', (_, res) => {
      res.steps[4].reopen!.lockRemovedBeforeReopen = false;
      return [];
    }, 'baseline must remove daemon.pid before reopening'],
    ['baseline reopened lock points elsewhere', 'baseline', (dir) => {
      fs.writeFileSync(path.join(dir, 'diagnostics/baseline-new-lock.json'), '{"pid":6101}');
      return [];
    }, 'baseline must remove daemon.pid before reopening'],
    ['old shell woken', 'attach', (_, res) => {
      res.steps[2].reopen!.shellPid = 8101;
      return [];
    }, 'a new shell PID must own the cold start and completion windows'],
    ['old shell still in tasklist', 'attach', (dir) => {
      fs.appendFileSync(path.join(dir, 'diagnostics/tasklist-shell-lost.txt'), tasklistCsv([['Agent Neo.exe', 8101, 'Agent Neo']]));
      return [];
    }, 'old shell still in tasklist at shell-lost'],
    ['different daemon PID', 'attach', (_, res) => {
      res.steps[2].reopen!.daemonPid = 9111;
      return [];
    }, 'daemon PID and start time must be unchanged'],
    ['different daemon start time', 'attach', (dir) => {
      const lock = path.join(dir, 'diagnostics/daemon-pid-cold-start.json');
      fs.writeFileSync(lock, fs.readFileSync(lock, 'utf8').replace('7654321', '7654322'));
      return [];
    }, 'daemon.pid and CIM identity changed at cold-start'],
    ['attach event naming another daemon', 'attach', (dir) => {
      const events = path.join(dir, 'diagnostics/app-logs/shell-local/desktop-shell-events.ndjson');
      fs.writeFileSync(events, fs.readFileSync(events, 'utf8').replace('"daemonPid":9101', '"daemonPid":9202'));
      return [];
    }, 'new shell attach event must name the working daemon'],
    ['new shell spawned its own host', 'attach', (dir) => {
      fs.appendFileSync(path.join(dir, 'diagnostics/app-logs/shell-local/desktop-shell-events.ndjson'),
        JSON.stringify({ source: 'tauri-shell', event: 'desktop-shell-process-started', pid: 8303, webServerPid: 9202 }));
      return [];
    }, 'new shell spawned its own host'],
    ['different run id', 'attach', (_, res) => {
      res.steps[3].completion!.runId = 'other';
      return [];
    }, 'same run id must complete in the new shell'],
    ['request replaced after shell loss', 'attach', (dir) => {
      const file = path.join(dir, 'diagnostics/task-request-shell-lost-before.json');
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('req-1', 'req-3'));
      return [];
    }, 'missing active request or run at shell-lost'],
    ['stop uses a replacement daemon', 'attach', (_, res) => {
      res.attach!.attachedCleanup.attachedDaemonPid = 9202;
      return [];
    }, 'daemon PID and start time must be unchanged'],
    [
      'cross-phase expected scenario mismatch',
      'baseline',
      () => ['--expected-scenario', ATTACH_SCENARIO],
      'does not match expected "resident-host-attach-lifecycle"',
    ],
    [
      'cross-phase attach payload inside baseline bundle',
      'baseline',
      (_dir, res) => {
        res.attach = {} as MutableFixtureBundle['attach'];
        return [];
      },
      'baseline bundle must not contain attach phase records',
    ],
    [
      'phase dataDir drift across shell reopens',
      'baseline',
      (_dir, res) => {
        res.shellInvocations[1].dataDir = 'D:\\a\\_temp\\different-data-dir';
        return [];
      },
      'shellInvocations must record at least 2 launches reusing the exact phase dataDir',
    ],
    [
      'baseline two-button dialog instead of three-button',
      'baseline',
      (_dir, res) => {
        res.steps[0].dialog!.buttons = ['停止并退出', '取消'];
        return [];
      },
      'step[baseline-three-button-dialog-cancel]: must photograph and observe the native three-button #32770 quit dialog',
    ],
    [
      'baseline Escape foreground ownership mismatch',
      'baseline',
      (_dir, res) => {
        res.steps[1].dialogDismiss!.foregroundBeforeKey = 99999;
        return [];
      },
      'step[baseline-dialog-escape-keeps-task]: Escape must verify dialog foreground',
    ],
    [
      'baseline title-bar X losing active task continuity',
      'baseline',
      (_dir, res) => {
        res.steps[2].dialogDismiss!.taskStillActive = false;
        return [];
      },
      'step[baseline-dialog-titlebar-x-keeps-task]: title-bar X must dismiss dialog and keep continuityTask active',
    ],
    [
      'baseline stale daemon cleanup observed on reopen',
      'baseline',
      (_dir, res) => {
        res.baseline!.noStaleDaemonCleanup = false;
        return [];
      },
      'baseline must prove daemonLockObserved === true and noStaleDaemonCleanup === true',
    ],
    [
      'baseline CIM probe PID mismatch with ownedHostPid',
      'baseline',
      (_dir, res) => {
        res.baseline!.cimProbe.targetPid = 77777;
        return [];
      },
      'cimProbe.targetPid (77777) must match target host/daemon PID (6101)',
    ],
    [
      'baseline CIM probe corrupted non-ASCII path',
      'baseline',
      (dir, res) => {
        const mangled = '2026-12-10T09:15:42.1234567Z "D:\\a\\_temp\\AgentNeo-????-baseline\\node.exe" webServer.cjs\r\n';
        fs.writeFileSync(path.join(dir, 'diagnostics', 'cim-probe-stdout.txt'), mangled, 'utf8');
        res.baseline!.cimProbe.rawStdout = mangled;
        return [];
      },
      'CIM probe stdout must preserve non-ASCII path',
    ],
    [
      'baseline CIM probe timestamp exceeding 7 fractional digits parser contract',
      'baseline',
      (dir, res) => {
        const badTs = `2026-12-10T09:15:42.12345678Z ${res.baseline!.cimProbe.parsedCommand}\r\n`;
        fs.writeFileSync(path.join(dir, 'diagnostics', 'cim-probe-stdout.txt'), badTs, 'utf8');
        res.baseline!.cimProbe.rawStdout = badTs;
        return [];
      },
      'CIM probe stdout failed Rust/TS windows identity parser parity contract',
    ],
    [
      'attach two-button dialog instead of three-button',
      'attach',
      (_dir, res) => {
        res.steps[0].dialog!.buttons = ['停止并退出', '取消'];
        return [];
      },
      'step[attach-three-button-dialog]: must photograph and observe the native three-button #32770 quit dialog',
    ],
    [
      'attach pre/post reopen daemon identity mismatch',
      'attach',
      (dir, res) => {
        fs.writeFileSync(
          path.join(dir, 'diagnostics', 'daemon-pid-after-reopen.json'),
          `${JSON.stringify({ pid: 9999, startTime: '2026-12-10T11:30:59.0000000Z' })}\n`,
          'utf8',
        );
        res.attach!.reopenIdentity.postReopen.daemonPid = 9999;
        return [];
      },
      'daemon.pid before and after Continue-in-Background reopen must reference the exact same daemon pid and startTime',
    ],
    [
      'attach post-reopen CIM stdout inconsistent with its raw capture',
      'attach',
      (_dir, res) => {
        res.attach!.cimAfterReopen.rawStdout += ' ';
        return [];
      },
      'cimProbe.rawStdout must match diagnostics/cim-probe-after-reopen-stdout.txt',
    ],
    [
      'attach missing post-reopen CIM stderr',
      'attach',
      (dir) => {
        fs.rmSync(path.join(dir, 'diagnostics', 'cim-probe-after-reopen-stderr.txt'));
        return [];
      },
      'missing CIM capture artifact: diagnostics/cim-probe-after-reopen-stderr.txt',
    ],
    [
      'attach nonzero raw post-reopen CIM exit',
      'attach',
      (dir) => {
        fs.writeFileSync(path.join(dir, 'diagnostics', 'cim-probe-after-reopen-exit.txt'), '1');
        return [];
      },
      'cimProbe.exitCode must match diagnostics/cim-probe-after-reopen-exit.txt',
    ],
    [
      'attach failed single-instance wake process',
      'attach',
      (_dir, res) => {
        const wake = res.steps[1].reopen!.relaunch as { exitCode: number };
        wake.exitCode = 1;
        return [];
      },
      'step[attach-reopen-same-daemon-and-task]: reopened shell must observe',
    ],
    [
      'baseline X still present in the after-action HWND snapshot',
      'baseline',
      (dir, res) => {
        const file = path.join(dir, 'diagnostics', 'native-windows.json');
        const native = JSON.parse(fs.readFileSync(file, 'utf8'));
        const label = res.steps[2].id;
        const before = native.snapshots.find((s: { label: string }) => s.label === `${label}-before`);
        const after = native.snapshots.find((s: { label: string }) => s.label === label);
        after.observedWindows = before.observedWindows;
        after.checkedWindowCount = before.checkedWindowCount;
        res.steps[2].nativeWindow = after;
        fs.writeFileSync(file, JSON.stringify(native));
        return [];
      },
      'step[baseline-dialog-titlebar-x-keeps-task]: title-bar X must dismiss dialog',
    ],
    [
      'baseline Enter reported completed despite aborted raw request',
      'baseline',
      (dir) => {
        const file = path.join(dir, 'diagnostics', 'task-request-baseline-enter.json');
        const status = JSON.parse(fs.readFileSync(file, 'utf8'));
        status.completedRequests[0].outcome = 'client-aborted';
        fs.writeFileSync(file, JSON.stringify(status));
        return [];
      },
      'step[baseline-default-enter-isolated-attempt]: raw task request captures must show',
    ],
    [
      'attach stopped run missing raw active run snapshot',
      'attach',
      (dir) => {
        fs.rmSync(path.join(dir, 'diagnostics', 'task-request-attached-stop-run-before.json'));
        return [];
      },
      'step[attach-stop-and-exit-dialog]: missing or invalid raw task request captures',
    ],
    [
      'attach continuing task runId changed across reopen',
      'attach',
      (_dir, res) => {
        res.attach!.tasks.continuingTask.completedRunId = 'run-different-after-reopen';
        return [];
      },
      'attach.tasks.continuingTask must prove pre/post reopen runId identity and same-run completed outcome',
    ],
    [
      'attach missing terminate_attached_daemon_windows / resident-daemon cleanup in shell log',
      'attach',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'diagnostics', 'app-logs', 'shell-local', 'desktop-shell-events.ndjson'),
          `${JSON.stringify({
            schemaVersion: 1,
            source: 'tauri-shell',
            generatedAt: '1765366330000',
            level: 'info',
            event: 'desktop-shell-attached-daemon',
            pid: 8303,
            details: { daemonPid: 9101 },
          })}\n`,
          'utf8',
        );
        return [];
      },
      'desktop-shell-events.ndjson must record desktop-shell-attached-daemon and resident-daemon desktop-shell-process-cleanup',
    ],
    [
      'attach daemon still alive in post-stop tasklist',
      'attach',
      (dir) => {
        fs.writeFileSync(
          path.join(dir, 'diagnostics', 'tasklist-after-stop.txt'),
          tasklistCsv([['node.exe', 9101, 'N/A']]),
          'utf8',
        );
        return [];
      },
      'diagnostics/tasklist-after-stop.txt must confirm attachedDaemonPid and attachedShellPid exited before harness teardown',
    ],
    [
      'attach uncleaned daemon.pid after product cleanup',
      'attach',
      (_dir, res) => {
        res.attach!.daemonPidCleanup.existsAfterProductCleanup = true;
        return [];
      },
      'attach.daemonPidCleanup must prove daemon.pid was cleaned by product before harness teardown',
    ],
    [
      'attach harness cleanup masquerading as product cleanup',
      'attach',
      (_dir, res) => {
        res.harnessCleanup.killedDaemonProcess = true;
        return [];
      },
      'harnessCleanup must prove product cleanup completed before harness teardown (all flags false)',
    ],
    [
      'user-screen internal text leak recorded in screenHygiene',
      'attach',
      (_dir, res) => {
        res.screenHygiene.clean = false;
        res.screenHygiene.findings = [
          {
            stepId: 'attach-three-button-dialog',
            surface: 'renderer-dom',
            category: 'internal-state',
            excerpt: 'WINDOWS_ATTACH_ENABLED',
          },
        ];
        return [];
      },
      'screenHygiene must audit all scenario steps and report clean === true with zero user-screen leaks',
    ],
  ];

  it.each(rejectionCases)(
    'script: validator CLI fail-closes on %s',
    (_caseName, phase, mutate, expectedError) => {
      const dir = makeTempDir(`win-realrun-reject-${phase}-`);
      if (phase === 'baseline') {
        writeBaselineFixtureEvidenceBundle(dir);
      } else {
        writeAttachFixtureEvidenceBundle(dir, 'graceful-taskkill');
      }
      const resultPath = path.join(dir, 'result.json');
      const result = JSON.parse(fs.readFileSync(resultPath, 'utf8')) as MutableFixtureBundle;
      const extraCliArgs = mutate(dir, result);
      fs.writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');

      const check = runValidatorCli(dir, extraCliArgs);
      expect(check.status).toBe(1);
      expect(check.stderr).toContain('[windows-realrun-evidence] FAILED');
      expect(check.stderr).toContain(expectedError);
    },
  );
});
