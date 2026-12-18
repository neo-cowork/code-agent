import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';
import { Buffer } from 'node:buffer';

function requireProof(condition, message) {
  if (!condition) throw new Error(message);
}

function verifyTimeline(samples, obs, result, common, checklist) {
  const r = result.stopResume;
  const pids = [r.shellPid, r.hostPid];
  requireProof(samples.length === 12 && Number.isSafeInteger(obs.clickedAt), 'missing one-second samples');
  const first = samples[0];
  const last = samples.at(-1);
  requireProof(first.at < samples[1].at && samples[1].at <= obs.clickedAt && obs.clickedAt - samples[1].at < 2000 &&
    first.bytes > 0 && first.bytes < samples[1].bytes, 'no active growth immediately before quit');
  const lines = checklist.split('\n');
  requireProof(lines.shift() === '# Release checklist' && lines.pop() === '' && lines.length > 0 && lines.length < 60 &&
    lines.every((s, i) => s === `${i + 1}. MNOTE-4821 keyboard shortcut check`) &&
    Buffer.byteLength(checklist) === last.bytes && last.bytes === r.finalBytes, 'wrong or naturally completed checklist');
  const gone = new Set();
  let stable;
  for (const [index, sample] of samples.entries()) {
    const { second, at, bytes, processes, tasklist } = sample;
    requireProof(second === index - 1 && Number.isSafeInteger(at) && Number.isSafeInteger(bytes) &&
      (index === 0 || bytes >= samples[index - 1].bytes) &&
      (second <= 0 || Math.abs(at - obs.clickedAt - second * 1000) < 400), 'invalid timeline cadence or byte count');
    const rows = tasklist.map(line => /^"([^"]+)","(\d+)","/.exec(line)).filter(Boolean);
    requireProof(rows.length && Array.isArray(processes) && processes.every(p => pids.includes(p.pid)), 'invalid tasklist or CIM');
    for (const pid of pids) {
      const identity = first.processes.find(p => p.pid === pid);
      const row = rows.find(m => Number(m[2]) === pid);
      const proc = processes.find(p => p.pid === pid);
      requireProof(identity && Number.isFinite(Date.parse(identity.started)) &&
        (pid === r.hostPid ? /^node\.exe$/i : /^(Agent Neo|code-agent-tauri)\.exe$/i).test(identity.image),
      'invalid owned identity');
      if (row || proc) {
        requireProof(!gone.has(pid) && row?.[1] === identity.image &&
          (equal(proc, identity) || (second > 0 && !proc)), 'tasklist and PID identity disagree');
      } else {
        requireProof(second > 0, 'missing pre-quit PID');
        gone.add(pid);
      }
    }
    if (gone.size === 2) {
      stable ??= bytes;
      requireProof(stable === bytes, 'file grew after exit');
    }
    if (second >= 9) requireProof(gone.size === 2, 'owned process survived');
  }
  requireProof(!common.postStopTasklistRows.some(row => pids.includes(row.pid)) &&
    r.shellExited === true && r.hostExited === true && r.growthStopped === true, 'exit verdict mismatch');
}

function verifyReceipts(obs, config, events, model, r, samples) {
  const ofType = type => events.filter(e => e.event.type === type);
  const tasks = ofType('task_start');
  const starts = ofType('tool_call_start');
  const start = starts[0];
  const tool = start.event.data;
  const writer = model.writerCall;
  const args = { command: config.command, run_in_background: false };
  requireProof(tasks.length === 1 && tasks[0].event.data.runId === r.runId && tasks[0].at <= start.at &&
    tasks[0].event.data.prompt.includes(config.prompt.slice(6)) &&
    events.every(e => e.event.sessionId === r.sessionId) &&
    starts.length === 1 && start.at <= samples[0].at &&
    ofType('turn_start').some(e => e.event.data.turnId === tool.turnId && e.at <= start.at) &&
    !ofType('tool_call_end').some(e => e.at < obs.clickedAt) &&
    tool.turnId && tool.turnId === r.turnId && tool.turnId === obs.turnId &&
    tool.name === 'Bash' && equal(tool.arguments, args) && tool.id === writer.call.id &&
    writer.call.function.name === 'Bash' && equal(JSON.parse(writer.call.function.arguments), args) &&
    writer.requestId && writer.requestId !== obs.skillRequestId && writer.steer === config.steer && model.skillRequestId === obs.skillRequestId &&
    model.completedRequests.some(row => row.requestId === obs.skillRequestId && row.matchedControlledPrompt &&
      row.outcome === 'client-aborted' && Date.parse(row.endedAt) <= obs.clickedAt && Date.parse(row.startedAt) < Date.parse(writer.startedAt)) &&
    Date.parse(writer.startedAt) <= start.at, 'unmatched foreground Bash or skill request');
  const approvals = ofType('permission_request');
  if (approvals.length || obs.approval) {
    const request = approvals[0].event.data;
    requireProof(approvals.length === 1 && request.type === 'command' && request.tool === 'Bash' &&
      request.details.command === config.command && request.id && request.id === obs.approval.requestId && obs.approval.toolId === tool.id &&
      ['允许', 'Allow'].includes(obs.approval.card.allow), 'unmatched one-time approval');
  }
}

function verifyUi(obs, config, result, seed, common) {
  const r = result.stopResume;
  const [before, after] = result.shellInvocations;
  const d = obs.dialog;
  const stop = result.steps[3].nativeWindow.observedWindows;
  requireProof(result.shellInvocations.length === 2 && before.shellPid === r.shellPid &&
    new Set([r.shellPid, r.hostPid, after.shellPid, obs.reopenedHost]).size === 4 &&
    [[before.shellPid, r.hostPid], [after.shellPid, obs.reopenedHost]].every(([pid, server]) =>
      common.shellEvents.some(e => e.source === 'tauri-shell' && e.event === 'desktop-shell-process-started' &&
        e.pid === pid && e.webServerPid === server)), 'owned shell/host launch mismatch');
  requireProof(d.pid === r.shellPid && d.clicked === r.button &&
    [['Stop and Quit', 'Cancel'], ['停止并退出', '取消']].some(([button, cancel]) =>
      d.clicked === button && d.buttons.length === 2 && d.buttons.includes(button) && d.buttons.includes(cancel)) &&
    stop.some(w => w.className === '#32770' && w.processId === d.pid && w.handle === d.handle && w.name === d.title),
  'wrong native Stop and Quit owner or button');
  requireProof(obs.screens.length === config.steps.length && config.steps.every((step, i) =>
    obs.screens[i].id === step.id && result.steps[i].id === step.id &&
    result.steps[i].screenshotSha256 === obs.screens[i].hash &&
    result.steps[i].nativeWindow.observedWindows.some(w => w.processId === (i < 4 ? before : after).shellPid)),
  'screen observation mismatch');
  const views = obs.screens.map(s => s.dom);
  const stopped = view => view.composer === '' && !view.active &&
    ((view.notice === '你停止了这次任务 · 点「继续」可接着做' && view.button === '继续') ||
     (view.notice === 'You stopped this task · press Continue to pick it up' && view.button === 'Continue'));
  requireProof(obs.prompt === config.prompt && views[4].text.includes(views[4].notice) &&
    views[4].text.includes(views[4].button) && views[0].active && views[1].composer === config.steer &&
    views[2].active && stopped(views[4]) && stopped(obs.action) &&
    !views[5].notice && !views[5].button && !views[5].active, 'missing stopped notice or actionable Continue');
  const times = result.steps.map(step => Date.parse(step.nativeWindow.capturedAt));
  requireProof(times.every((t, i) => !i || times[i - 1] < t) && times[3] <= obs.clickedAt &&
    Date.parse(after.launchedAt) <= times[4] && times[4] < obs.continueAt && obs.continueAt <= times[5],
    'screens out of order');
  const surfaces = [...views, obs.action, ...(obs.approval ? [obs.approval.card] : [])];
  requireProof(surfaces.every(v => v.sessionId === seed.sessionId && v.text.trim() && Array.isArray(v.labels)),
    'missing seeded chat UI');
  const titles = result.steps.flatMap((s, i) => s.nativeWindow.observedWindows
    .filter(w => w.processId === (i < 4 ? before : after).shellPid).map(w => w.name));
  const text = [d.title, d.body, ...d.buttons, ...titles, ...surfaces.flatMap(v => [v.text, ...v.labels])]
    .join('\n').replaceAll(config.prompt, '').replaceAll(config.steer, '');
  requireProof(!/\bBash\b|\bnode(?:\.exe)?\s+verify-|\/test\b|[a-z]:[\\/](?!\/)|webServer\.cjs|taskkill|Get-CimInstance|mcp__|read_file|write_file|tool_call_|user_stop|durable_runs|run_in_background|interruptCause|daemon\.pid/i.test(text),
    'visible internal text');
}

export async function validateStopResume(result, config, dir, helpers, common, errors) {
  try {
    const { seed, readUtf8StripBom, inspectPngFile } = helpers;
    const read = name => readUtf8StripBom(join(dir, 'diagnostics', name));
    const json = name => JSON.parse(read(name));
    const obs = json('observations.json');
    const samples = json('timeline.json');
    const directory = json('before-reopen.json');
    const r = result.stopResume;
    requireProof(Object.entries(config.requiredArtifacts).every(([key, rel]) =>
      key === 'resultJson' || result.artifacts[key] === rel) &&
      equal(result.artifacts.screenshots, config.steps.map(s => s.screenshot)), 'artifact manifest mismatch');
    requireProof(r.sessionId === seed.sessionId && result.seededConversation.sessionId === r.sessionId &&
      r.runId && [obs.skill, obs.active, obs.parked, obs.resumed].every((row, i) =>
        row.sessionId === seed.sessionId && row.runId === r.runId &&
        row.status === ['running', 'running', 'waiting', 'completed'][i]) &&
      obs.parked.interruptCause === 'user_stop' && obs.guard.activeRuns > 0 && r.continued === true && obs.resumed.updatedAt >= obs.continueAt &&
      obs.parked.updatedAt <= obs.continueAt, 'same-session resume not proved');
    verifyTimeline(samples, obs, result, common, read('progress-checklist.md'));
    const [first, reopened] = result.shellInvocations;
    requireProof(Date.parse(first.launchedAt) <= samples[0].at && samples.at(-1).at <= directory.at &&
      directory.at < Date.parse(reopened.launchedAt) && Date.parse(reopened.launchedAt) < obs.continueAt &&
      directory.dataDir === result.dataDir && directory.files.includes('code-agent.db') &&
      directory.files.includes('checklist-workspace\\progress-checklist.md') &&
      directory.files.every(file => typeof file === 'string' && file.length), 'missing pre-reopen directory enumeration');
    requireProof(!directory.files.some(file => /\.db-(wal|shm)$/i.test(file)) && r.noSidecars === true, 'stale SQLite sidecar before reopen');
    verifyReceipts(obs, config, read('writer.ndjson').trim().split(/\r?\n/).map(line => JSON.parse(line)),
      json('loopback-model-stub.json'), r, samples);
    if (obs.approval) {
      const png = await inspectPngFile(join(dir, 'screenshots/approval.png'));
      requireProof(equal(json('approval.json'), obs.approval) && png.ok && png.sha256 === obs.approval.hash, 'missing approval evidence');
    }
    verifyUi(obs, config, result, seed, common);
  } catch (error) {
    errors.push('stop-and-quit-resume: ' + error.message);
  }
}
