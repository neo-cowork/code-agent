import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import sharp from 'sharp';
import { afterEach, expect, it } from 'vitest';
import { tasklistCsv } from './windowsGuiRealrunFixtureBuilders';

const root = path.resolve('scripts/acceptance/windows-realrun');
const scenario = 'stop-and-quit-resume';
const spec = JSON.parse(fs.readFileSync(path.join(root, 'scenario-spec.json'), 'utf8'));
const config = spec.scenarios[scenario];
const sessionId = spec.seededConversation.sessionId;
const dirs: string[] = [];
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-stop-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function fixture() {
  const dir = temp();
  const diag = path.join(dir, 'diagnostics');
  const write = (file: string, data: unknown) => fs.writeFileSync(path.join(diag, file),
    typeof data === 'string' ? data : JSON.stringify(data));
  fs.mkdirSync(path.join(diag, 'app-logs/host'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'screenshots'));
  const dataDir = 'D:\\temp\\notes';
  const runId = 'notes-run';
  const turnId = 'notes-turn';
  const shellPid = 123;
  const hostPid = 456;
  const now = Date.parse('2026-12-01T00:01:00Z');
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const version = '131.0.2903.86';
  const dialog = { pid: shellPid, handle: 37, title: 'Quit Agent Neo?', body: 'Active work',
    buttons: ['Keep Running in Background', 'Stop and Quit', 'Cancel'], clicked: 'Stop and Quit' };
  const screens = [];
  const steps = [];
  for (const [i, step] of config.steps.entries()) {
    const png = await sharp({ create: { width: 1280, height: 800, channels: 3, background: { r: 20 * i, g: 45, b: 50 } } }).png().toBuffer();
    fs.writeFileSync(path.join(dir, step.screenshot), png);
    const hash = createHash('sha256').update(png).digest('hex');
    const dom = { sessionId, active: i < 4 && i !== 1, text: i === 4 ? 'You stopped this task · press Continue to pick it up' : 'MNOTE-4821', labels: ['Weekly product sync meeting notes'],
      composer: i === 1 ? config.steer : '', button: i === 4 ? 'Continue' : '',
      notice: i === 4 ? 'You stopped this task · press Continue to pick it up' : '' };
    screens.push({ id: step.id, hash, dom });
    const window = { name: 'Agent Neo', className: 'Tauri Window', processId: i < 4 ? shellPid : 789,
      controlType: 'ControlType.Window', isPrint: false, handle: 20 };
    const observedWindows = [window];
    if (i === 3) observedWindows.push({ ...window, name: dialog.title, handle: dialog.handle, className: '#32770' });
    steps.push({ ...step, passed: true, screenshotSha256: hash, screenshotDimensions: { width: 1280, height: 800 },
      nativeWindow: { label: step.id, observedWindows, printDialogDetected: false,
        checkedWindowCount: observedWindows.length, capturedAt: iso([-6000,-5000,-1000,-400,14000,18000][i]) } });
  }
  const testedSha = 'a'.repeat(40);
  const installerSha256 = 'b'.repeat(64);
  const checklist = '# Release checklist\n1. MNOTE-4821 keyboard shortcut check\n2. MNOTE-4821 keyboard shortcut check\n';
  const result = {
    schemaVersion: 1, scenario, testedSha, installerSha256, dataDir, steps, key: [testedSha, installerSha256, scenario].join(':'),
    phase: config.phase, status: 'passed', seededConversation: spec.seededConversation,
    versions: { edgeDriver: version, webview2Runtime: version, liveWebview2Runtime: version },
    artifacts: { ...config.requiredArtifacts, screenshots: steps.map(s => s.screenshot), tasklistExitCode: 0, tasklistAfterStopExitCode: 0 },
    shellInvocations: [{ shellPid, dataDir, launchedAt: iso(-12000) }, { shellPid: 789, dataDir, launchedAt: iso(12000) }],
    harnessCleanup: { killedAppProcess: false, killedDaemonProcess: false, removedDaemonPid: false },
    screenHygiene: { checkedStepIds: steps.map(s => s.id), clean: true, findings: [] },
    stopResume: { sessionId, runId, turnId, shellPid, hostPid, shellExited: true, hostExited: true, noSidecars: true,
      growthStopped: true, finalBytes: checklist.length, button: dialog.clicked, continued: true },
  };
  const running = { sessionId, runId, status: 'running' };
  const observations = { prompt: config.prompt, screens, action: screens[4].dom, turnId, dialog, clickedAt: now, continueAt: now + 15000,
    skill: running, active: running, guard: { activeRuns: 1 }, skillRequestId: 'req-1', reopenedHost: 790,
    parked: { sessionId, runId, status: 'waiting', interruptCause: 'user_stop', updatedAt: now + 100 },
    resumed: { sessionId, runId, status: 'completed', updatedAt: now + 16000 } };
  const directory = { dataDir, files: ['code-agent.db', 'checklist-workspace\\progress-checklist.md'], at: now + 11000 };
  const processes = [{ pid: shellPid, image: 'Agent Neo.exe', started: iso(-12000) },
    { pid: hostPid, image: 'node.exe', started: iso(-11000) }];
  const timeline = Array.from({ length: 12 }, (_, i) => ({
    second: i - 1, at: now + (i - 1) * 1000 - (i < 2 ? 100 : 0),
    bytes: i ? checklist.length : 58, processes: i < 2 ? processes : [],
    tasklist: ['"explorer.exe","92","Console"', ...(i < 2 ? processes.map(p => `"${p.image}","${p.pid}","Console"`) : [])],
  }));
  const args = { command: config.command, run_in_background: false };
  const tool = { id: 'call_checklist_4821', name: 'Bash', turnId, arguments: args };
  const events = [{ type: 'task_start', data: { runId, prompt: config.prompt } }, { type: 'turn_start', data: { turnId } },
    { type: 'tool_call_start', data: tool }];
  write('app-logs/host/server.log', 'started');
  write('app-logs/desktop-shell-events.ndjson', [[123,456],[789,790]].map(([pid, webServerPid]) =>
    JSON.stringify({ source: 'tauri-shell', event: 'desktop-shell-process-started', pid, webServerPid })).join('\n'));
  write('scenario.log', `${scenario} liveWebview2Runtime=${version}`);
  write('tasklist.txt', tasklistCsv([['explorer.exe', 92, 'Desktop']]));
  write('tasklist-after-stop.txt', tasklistCsv([['explorer.exe', 92, 'Desktop']]));
  write('progress-checklist.md', checklist);
  write('native-windows.json', { printDialogDetected: false, snapshots: steps.map(s => s.nativeWindow) });
  write('loopback-model-stub.json', { skillRequestId: 'req-1',
    completedRequests: [{ requestId: 'req-1', matchedControlledPrompt: true, startedAt: iso(-7000), endedAt: iso(-4100), outcome: 'client-aborted' }],
    writerCall: { requestId: 'req-2', startedAt: iso(-4000), steer: config.steer,
      call: { id: tool.id, function: { name: 'Bash', arguments: JSON.stringify(args) } } } });
  const check = () => {
    write('writer.ndjson', events.map((e, i) => JSON.stringify({ at: now - 8000 + i * 2500, event: { ...e, sessionId } })).join('\n'));
    write('observations.json', observations);
    write('timeline.json', timeline);
    write('before-reopen.json', directory);
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
    return spawnSync(process.execPath, [path.join(root, 'validate-windows-realrun-evidence.mjs'),
      '--dir', dir, '--expected-scenario', scenario], { encoding: 'utf8' });
  };
  return { check, directory, observations, timeline, result, tool, dir };
}

it('accepts a complete stop-and-quit-resume bundle', async () => {
  const run = (await fixture()).check();
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain('[windows-realrun-evidence] PASS');
});

it('rejects stale sidecars before reopen despite a clean result', async () => {
  const f = await fixture();
  for (const file of ['cache/other.db-wal', 'code-agent.DB-SHM']) {
    f.directory.files[2] = file;
    const run = f.check();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('stale SQLite sidecar before reopen');
  }
});

type Fixture = Awaited<ReturnType<typeof fixture>>;
it.each<[string, (f: Fixture) => void]>([
  ['two buttons', f => { f.observations.dialog.buttons.shift(); }],
  ['four buttons', f => { f.observations.dialog.buttons.push('Extra'); }],
  ['late enumeration', f => { f.directory.at += 5000; }],
  ['live host', f => { f.timeline[11].tasklist.push('"node.exe","456","Console"'); }],
  ['PID reuse', f => { f.timeline[1].processes = f.timeline[1].processes.map(p => ({ ...p, started: new Date().toISOString() })); }],
  ['missing second', f => { f.timeline.splice(6, 1); }],
  ['wrong time', f => { f.timeline[7].at += 900; }],
  ['no growth', f => { f.timeline[0].bytes = f.timeline[1].bytes; }],
  ['late growth', f => { f.timeline[1].bytes--; f.timeline[2].bytes--; }],
  ['wrong interruption', f => { f.observations.parked.interruptCause = 'crash_or_quit'; }],
  ['wrong run', f => { f.observations.resumed.runId = 'new'; }],
  ['wrong chat', f => { f.observations.action.sessionId = 'other'; }],
  ['disabled Continue', f => { f.observations.action.button = ''; }],
  ['visible internals', f => { f.observations.screens[5].dom.labels.push('user_stop'); }],
  ['wrong dialog owner', f => { f.observations.dialog.pid++; }],
  ['background tool', f => { f.tool.arguments.run_in_background = true; }],
  ['missing screenshot', f => fs.unlinkSync(path.join(f.dir, config.steps[4].screenshot))],
  ['exit mismatch', f => { f.result.stopResume.hostExited = false; }],
  ['sidecar verdict mismatch', f => { f.result.stopResume.noSidecars = false; }],
])('rejects %s', async (_, mutate) => {
  const f = await fixture();
  mutate(f);
  expect(f.check().status).toBe(1);
});

it('serves a single foreground writer after a held skill and steer, then answers Continue without another call', async () => {
  const child = spawn(process.execPath, [path.join(root, 'loopback-model-stub.mjs'), '--stop-resume', '--out-dir', temp()]);
  const closed = once(child, 'close');
  try {
    const line = (await createInterface({ input: child.stdout })[Symbol.asyncIterator]().next()).value;
    if (!line) throw new Error('Loopback stub exited before reporting its address');
    const { baseUrl } = JSON.parse(line);
    const request = (content: string, signal?: AbortSignal) => fetch(baseUrl + '/v1/chat/completions', {
      method: 'POST', signal, body: JSON.stringify({ stream: true, messages: [{ role: 'user', content }],
        tools: [{ type: 'function', function: { name: 'Bash' } }] }),
    });
    const controller = new AbortController();
    const held = await request('<required-skill-invocation name="test"> ' + config.prompt, controller.signal);
    expect(held.status).toBe(200);
    controller.abort();
    const response = await (await request(config.steer)).text();
    const call = JSON.parse(response.split('\n')[0].slice(6)).choices[0].delta.tool_calls[0];
    expect(call.function.name).toBe('Bash');
    expect(JSON.parse(call.function.arguments)).toEqual({ command: 'node verify-release-checklist.cjs', run_in_background: false });
    expect(await (await request(config.steer)).text()).not.toContain('tool_calls');
  } finally {
    child.kill();
    await closed;
  }
});

it('binds a writable installed-shell PID and publishes measurements before failure', () => {
  const flow = fs.readFileSync(path.join(root, 'stop-and-quit-resume.ps1'), 'utf8');
  const samples = fs.readFileSync(path.join(root, 'stop-resume-observations.ps1'), 'utf8');
  expect(/\$shellid\b/i.test(flow + samples)).toBe(false);
  expect(flow).toContain('$installedShellPid = $script:appProcess.Id');
  expect(flow).toContain('Get-LatestOwnedHostPidForShell $installedShellPid');
  expect(samples).toContain('ProcessId=$installedShellPid OR ProcessId=$serverId');
  expect(flow).toMatch(/\$script:residentExtraPayload = \[ordered\]@\{[\s\S]*stopResume = \$verdict[\s\S]*Measure-StopExit/);
  expect(samples).toMatch(/Set-StopVerdict 'exit'[\s\S]*throw 'Owned process still active'[\s\S]*Set-StopVerdict 'directory'[\s\S]*throw 'Stale SQLite sidecars/);
});

it.each(['surviving host', 'stale WAL'])('produces and rejects measured failure for %s', async failure => {
  const f = await fixture();
  if (failure === 'surviving host') {
    for (const sample of f.timeline.slice(2)) {
      sample.tasklist.push('"node.exe","456","Console"');
      sample.processes.push(f.timeline[0].processes[1]);
    }
  } else f.directory.files.push('notes.db-wal');
  f.check();
  const run = spawnSync(process.execPath, [path.join(root, 'stop-resume-verdict.mjs'),
    path.join(f.dir, 'diagnostics'), '123', '456', failure === 'surviving host' ? 'exit' : 'directory'], { encoding: 'utf8' });
  expect(run.status).toBe(0);
  const verdict = JSON.parse(run.stdout);
  expect(verdict).toMatchObject({ shellExited: true, hostExited: failure !== 'surviving host',
    growthStopped: true, noSidecars: failure === 'surviving host' ? null : false });
  Object.assign(f.result.stopResume, verdict);
  f.result.status = 'failed';
  const rejected = f.check();
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain(failure === 'surviving host' ? 'owned process survived' : 'stale SQLite sidecar');
});
