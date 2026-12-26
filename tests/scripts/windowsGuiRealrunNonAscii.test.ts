// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createFakeNsisInstaller, writeAttachFixtureEvidenceBundle } from './windowsGuiRealrunFixtureBuilders';

const scripts = 'scripts/acceptance/windows-realrun';
const scenario = 'resident-host-nonascii-path';
const installDir = String.raw`C:\测试 目录\Agent Neo`;
const dataDir = String.raw`D:\a\_temp\agent-neo-realrun-data-202-1\用户 数据`;
const prompt = 'Please summarize the release action items from our weekly product sync in the background';
const dirs: string[] = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unicode-nsis-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function bundle(nodeRoot = installDir) {
  const dir = temp();
  const { testedSha, installerSha256 } = writeAttachFixtureEvidenceBundle(dir);
  const read = (file: string) => fs.readFileSync(path.join(dir, file), 'utf8');
  const write = (file: string, value: string | Buffer) => fs.writeFileSync(path.join(dir, file), value);
  const json = (file: string, value: unknown) => write(file, JSON.stringify(value));
  const result = JSON.parse(read('result.json'));
  const files = result.artifacts;
  const installedExe = path.win32.join(installDir, 'Agent Neo.exe');
  result.scenario = scenario;
  result.key = `${testedSha}:${installerSha256}:${scenario}`;
  result.dataDir = dataDir;
  result.lockPath = path.win32.join(dataDir, 'daemon.pid');
  result.installation = { arguments: `/S /D=${installDir}`, installDir, installedExe, dataDir, installerSha256, exitCode: 0 };
  files.installation = 'diagnostics/installation.json';
  json(files.installation, result.installation);
  result.steps.length = files.screenshots.length = result.screenHygiene.checkedStepIds.length = 3;
  const native = JSON.parse(read(files.nativeWindows));
  native.snapshots.length = 3;
  json(files.nativeWindows, native);
  const attach = result.attach;
  delete attach.tasks.attachedStopTask;
  delete attach.attachedCleanup;
  delete attach.daemonPidCleanup;
  const task = attach.tasks.continuingTask;
  task.prompt = prompt;
  task.requestId = 'req-1';
  const { targetPid: pid, parsedTimestamp: startedAt } = attach.cimBeforeReopen;
  const rows = [{ imageName: 'Agent Neo.exe', pid: 8101 }, { imageName: 'node.exe', pid }];
  files.tasklistBeforeReopen = 'diagnostics/tasklist-before-reopen.txt';
  write(files.tasklistBeforeReopen, read(files.tasklist));
  result.tasklistComparison = { before: rows, after: structuredClone(rows) };
  let log = read(files.scenarioLog).replace('resident-host-attach-lifecycle', scenario);
  result.shellInvocations.length = 2;
  for (const launch of result.shellInvocations) {
    launch.exePath = installedExe;
    launch.dataDir = dataDir;
    log += `Launched Agent Neo pid=${launch.shellPid} exe=${installedExe} dataDir=${dataDir} debugPort=9339\n`;
  }
  const cmd = String.raw`"${nodeRoot}\dist\bundled-node\node.exe" "${installDir}\dist\web\webServer.cjs"`;
  for (const moment of ['before', 'after']) {
    const key = moment === 'before' ? 'cimBeforeReopen' : 'cimAfterReopen';
    const stdout = `${startedAt} ${cmd}\r\n`;
    Object.assign(attach[key], { nonAsciiPath: installDir, parsedCommand: cmd, rawStdout: stdout, nonAsciiPreserved: true });
    write(files[key + 'Stdout'], stdout);
    log += `cim-probe-${moment}-reopen pid=${pid} stdout:\n${stdout}`;
    const base = `diagnostics/task-request-${moment === 'before' ? 'pre' : 'post'}-reopen`;
    json(base + '-before.json', { holdSubstring: prompt, activeRequests: [{ requestId: 'req-1', matchedControlledPrompt: true }] });
    json(base + '-run-before.json', { runs: [{ sessionId: task.sessionId, runId: task.preReopenRunId, status: 'running' }] });
  }
  write(files.scenarioLog, log);
  const events = 'diagnostics/app-logs/shell-local/desktop-shell-events.ndjson';
  const shell = { source: 'tauri-shell', pid: 8101 };
  write(events, [
    { ...shell, event: 'desktop-shell-attached-daemon', details: { daemonPid: pid } },
    { ...shell, event: 'desktop-shell-process-cleanup', process: { owner: 'resident-daemon', pid, startedAt } },
  ].map(event => JSON.stringify(event)).join('\n'));
  function validate() {
    json('result.json', result);
    return spawnSync(process.execPath, [path.join(scripts, 'validate-windows-realrun-evidence.mjs'),
      '--dir', dir, '--expected-sha', testedSha, '--expected-installer-sha256', installerSha256,
      '--expected-scenario', scenario], { encoding: 'utf8' });
  }
  return { result, read, write, files, events, validate };
}

it('accepts installed Unicode host through the public evidence validator', () => {
  const check = bundle().validate();
  expect(check.status, check.stderr).toBe(0);
  expect(check.stdout).toContain('[windows-realrun-evidence] PASS');
});

it('rejects garbled Unicode probe stdout even when success is claimed', () => {
  // The script argument still contains the exact marker. Only argv[0] is corrupted.
  const check = bundle(installDir.replace('测试', 'æµ‹è¯•')).validate();
  expect(check.status, check.stdout).toBe(1);
  expect(check.stderr).toContain('CIM stdout must preserve the exact Unicode NSIS');
});

it.each([
  ['tasklistBeforeReopen', '9101', '9199', 'before: tasklist rows'],
  ['tasklist', 'Agent Neo.exe', 'other.exe', 'after: tasklist rows'],
  ['scenarioLog', 'cim-probe-after-reopen', 'removed', 'missing verbatim'],
  ['daemonLockBeforeReopen', '9101', '9111', 'same daemon pid'],
  ['installation', '/D=', '/D="', 'Invalid Unicode install'],
  ['cimAfterReopenStdout', '目录', '目錄', 'rawStdout must match'],
])('rejects contradictory %s', (key, original, replacement, error) => {
  const { files, read, write, validate } = bundle();
  write(files[key], read(files[key]).replace(original, replacement));
  expect(validate().stderr).toContain(error);
});

it.each([
  ['attach log', 'daemonPid":9101', 'daemonPid":9199', 'missing shell attach'],
  ['creation time', '7654321Z', '7654322Z', 'same attached daemon'],
])('rejects unrelated %s', (_, original, replacement, error) => {
  const { events, read, write, validate } = bundle();
  write(events, read(events).replace(original, replacement));
  expect(validate().stderr).toContain(error);
});

it('rejects changed result claims independently of raw evidence', () => {
  const { result, validate } = bundle();
  result.tasklistComparison.after[1].pid++;
  result.shellInvocations[1].exePath = 'D:\\copy.exe';
  result.attach.tasks.continuingTask.requestId = 'req-2';
  const { stderr } = validate();
  expect(stderr).toContain('after: tasklist rows');
  expect(stderr).toContain('receipt, launch and lock paths');
  expect(stderr).toContain('missing active controlled request');
});

it('rejects a missing installed exe before seeding the Unicode profile', () => {
  const dir = temp();
  const { installerPath, installerSha256 } = createFakeNsisInstaller(dir, 'unicode');
  const profile = path.join(dir, '用户 数据');
  const run = spawnSync(process.execPath, [path.join(scripts, 'run-windows-realrun.mjs'),
    '--scenario', scenario, '--sha', 'a'.repeat(40), '--installer', installerPath,
    '--installer-sha256', installerSha256, '--out-dir', dir, '--data-dir', profile]);
  expect(run.status).toBe(1);
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')).errorCode).toBe('INVALID_INSTALL_LAYOUT');
  expect(fs.existsSync(profile)).toBe(false);
});

it('rejects invalid UTF-8 bytes in the probe artifact', () => {
  const { files, write, read, validate } = bundle();
  const file = files.cimBeforeReopenStdout;
  const bytes = Buffer.from(read(file));
  bytes[bytes.indexOf('测')] = 0xff;
  write(file, bytes);
  expect(validate().stderr).toContain('Invalid Unicode install evidence');
});

it('pins the raw NSIS argument tail and explicit installed launch in the workflow', () => {
  const workflow = fs.readFileSync('.github/workflows/build-windows-test.yml', 'utf8');
  expect(workflow).toContain(`$installDir = '${installDir}'`);
  expect(workflow).toContain('$start.Arguments = "/S /D=$installDir"');
  expect(workflow).toContain('$proc = [Diagnostics.Process]::Start($start)');
  expect(workflow).toContain('launch=(--installed-exe "${REALRUN_INSTALLED_EXE}")');
  expect(workflow).toContain('${GITHUB_RUN_ATTEMPT}/用户 数据');
});
