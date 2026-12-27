import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

function windows(snapshot) {
  return Array.isArray(snapshot?.observedWindows) ? snapshot.observedWindows : [];
}

function dialogWindow(snapshot, handle) {
  return windows(snapshot).find((win) => win?.handle === handle && win.className === '#32770');
}

export function matchesDismissal(record, task, gesture, before, after) {
  const dialog = dialogWindow(before, record?.dialogHandle);
  return Number.isSafeInteger(record?.dialogHandle) && record.dialogHandle > 0
    && record.gesture === gesture && record.dialogClosed === true
    && record.taskStillActive === true && record.activeRunId === task?.runId
    && dialog && Array.isArray(after?.observedWindows)
    && windows(after).some((win) => win?.processId === dialog.processId)
    && windows(after).every((win) => win?.handle !== record.dialogHandle)
    && Date.parse(before.capturedAt) <= Date.parse(after.capturedAt);
}

export function validateStoppedRequest(step, task, action, before, evidenceDir, errors, shellPid) {
  const record = step.stoppedRequest;
  const requestId = task?.requestId;
  const dialog = dialogWindow(before, record?.dialogHandle);
  const actionAt = Date.parse(record?.actionAt);
  if (!task || !record || !dialog || (shellPid !== undefined && dialog.processId !== shellPid)
    || record.action !== action || record.runId !== task.runId || !/^req-[1-9]\d*$/.test(requestId)
    || record.requestId !== requestId || record.terminalOutcome !== task.terminalOutcome
    || record.terminalOutcome !== 'client-aborted'
    || !(Date.parse(before.capturedAt) <= actionAt && actionAt <= Date.parse(step.observedAt))) {
    errors.push(`step[${step.id}]: missing or contradictory stopped request observation`);
    return;
  }

  try {
    const read = (suffix) => JSON.parse(fs.readFileSync(path.join(evidenceDir, 'diagnostics', `task-request-${action}${suffix}.json`), 'utf8'));
    const active = read('-before');
    const terminal = read('');
    const db = read('-run-before');
    const runs = db.runs.filter((run) => run?.runId === task.runId && run.sessionId === task.sessionId);
    const beforeRequests = active.activeRequests.filter((req) => req?.requestId === requestId);
    const afterRequests = terminal.completedRequests.filter((req) => req?.requestId === requestId);
    const [started] = beforeRequests;
    const [ended] = afterRequests;
    if (runs.length !== 1 || runs[0].status !== 'running' || !isDeepStrictEqual(runs[0], record.activeRun)
      || beforeRequests.length !== 1 || afterRequests.length !== 1
      || active.holdSubstring !== task.prompt || started.matchedControlledPrompt !== true
      || active.completedRequests.some((req) => req?.requestId === requestId)
      || terminal.activeRequests.some((req) => req?.requestId === requestId)
      || ended.matchedControlledPrompt !== true || ended.startedAt !== started.startedAt
      || ended.promptPreview !== started.promptPreview || ended.outcome !== record.terminalOutcome
      || !(Date.parse(started.startedAt) <= actionAt && actionAt <= Date.parse(ended.endedAt)
        && Date.parse(ended.endedAt) <= Date.parse(step.observedAt))) {
      errors.push(`step[${step.id}]: raw task request captures must show the same active request aborting after the quit action`);
    }
  } catch {
    errors.push(`step[${step.id}]: missing or invalid raw task request captures for ${action}`);
  }
}

export function matchesReopenLaunch(invocations, beforeStep, afterStep) {
  const launch = afterStep.reopen?.relaunch;
  const initialPid = beforeStep?.foreground?.appProcessId;
  if (!Array.isArray(invocations) || !launch || !initialPid || launch.launchPid === initialPid) return false;
  const initialIndex = invocations.findIndex((entry) => entry?.shellPid === initialPid);
  const launchIndex = invocations.findIndex((entry) => entry?.shellPid === launch.launchPid);
  if (initialIndex < 0 || launchIndex <= initialIndex) return false;

  if (launch.mode === 'new-shell') {
    return launch.shellPid === launch.launchPid
      && windows(afterStep.nativeWindow).some((win) => win?.processId === launch.shellPid);
  }
  const before = launch.beforeWindow;
  const after = launch.afterWindow;
  return launch.mode === 'single-instance' && launch.exitCode === 0 && launch.shellPid === initialPid
    && before?.exists === true && typeof before.visible === 'boolean' && typeof before.minimized === 'boolean'
    && (!before.visible || before.minimized)
    && after?.exists === true && after.visible === true && after.minimized === false
    && Number.isSafeInteger(after.handle) && after.handle > 0 && before.handle === after.handle
    && [beforeStep, afterStep].every((step) => windows(step.nativeWindow).some(
      (win) => win?.handle === after.handle && win.processId === initialPid && win.className !== '#32770',
    ));
}

function captures(dir) {
  return name => fs.readFileSync(path.join(dir, 'diagnostics', name), 'utf8');
}

export function validateHeldRun(dir, step, task, stages, terminal, errors, completion = step) {
  const read = captures(dir);
  const json = suffix => JSON.parse(read(`task-request-${suffix}.json`));
  try {
    const { requestId, prompt, runId, sessionId } = task;
    const sameRun = r => r.runId === runId && r.sessionId === sessionId;
    const sameRequest = r => r.requestId === requestId;
    const held = stages.map(stage => {
      const status = json(stage + '-before');
      const requests = status.activeRequests.filter(sameRequest);
      const rows = json(stage + '-run-before').runs.filter(sameRun);
      if (!/^req-[1-9]\d*$/.test(requestId) || !prompt || status.holdSubstring !== prompt
        || rows.length !== 1 || rows[0].status !== 'running' || requests.length !== 1
        || requests[0].matchedControlledPrompt !== true || status.completedRequests.some(sameRequest)) {
        throw new Error('missing active request or run at ' + stage);
      }
      return requests[0];
    });
    const status = json(terminal);
    const finished = status.completedRequests.filter(sameRequest);
    const rows = json(terminal + '-run').runs.filter(sameRun);
    const actionAt = Date.parse(completion === step ? step.enterAttempt?.actionAt : step.observedAt);
    const end = Date.parse(finished[0]?.endedAt);
    const observed = Date.parse(completion.observedAt);
    if (!(Date.parse(held[0].startedAt) <= actionAt && actionAt <= end && end <= observed)) {
      throw new Error('request must end between action and completion observation');
    }
    if (completion !== step) {
      const rendered = Date.parse(completion.nativeWindow?.capturedAt);
      if (!(Date.parse(step.nativeWindow?.capturedAt) <= actionAt && end <= rendered && rendered <= observed)) {
        throw new Error('result window must be captured after request completion');
      }
    }
    if (held.some(req => !isDeepStrictEqual(held[0], req))
      || rows.length !== 1 || rows[0].status !== 'completed' || status.activeRequests.some(sameRequest)
      || finished.length !== 1 || finished[0].outcome !== 'completed' || finished[0].matchedControlledPrompt !== true
      || finished[0].startedAt !== held[0].startedAt || finished[0].promptPreview !== held[0].promptPreview) {
      throw new Error('held request changed or did not complete');
    }
  } catch (err) {
    errors.push(`step[${step.id}]: raw task request captures must show the same held request through completion (${err.message})`);
  }
}

export function validateBaselineReopen(dir, baseline, first, reopen, common, errors) {
  const read = captures(dir);
  try {
    const stop = baseline.tasks.explicitStopTask;
    const initial = JSON.parse(read('baseline-initial-lock.json'));
    const next = JSON.parse(read('baseline-new-lock.json'));
    const spawned = (shell, host) => common.shellEvents.some(e => e.source === 'tauri-shell'
      && e.event === 'desktop-shell-process-started' && e.pid === shell && e.webServerPid === host);
    if (initial.pid !== baseline.ownedHostPid || initial.startTime !== baseline.cimProbe.parsedTimestamp
      || first.foreground.appProcessId !== stop.explicitStopAppPid || initial.pid !== stop.explicitStopHostPid
      || !spawned(stop.explicitStopAppPid, initial.pid) || reopen.lockRemovedBeforeReopen !== true
      || !read('scenario.log').includes(`before-reopen shell=${stop.explicitStopAppPid} host=${initial.pid} daemon.pid=absent`)
      || next.pid !== reopen.reopenedHostPid || !spawned(reopen.reopenedAppPid, next.pid)
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(next.startTime) || next.startTime === initial.startTime
      || read('baseline-new-stdout.txt').trim() !== next.startTime + ' ' + baseline.cimProbe.parsedCommand
      || read('baseline-new-exit.txt') !== '0' || read('baseline-new-stderr.txt') !== ''
      || common.mainTasklistRows.some(r => r.pid === initial.pid || r.pid === stop.explicitStopAppPid)) {
      throw new Error('stale or mismatched lock');
    }
  } catch (err) {
    errors.push(`baseline must remove daemon.pid before reopening and prove new lock ownership (${err.message})`);
  }
}

export function validateColdStart(result, steps, common, dir, lock, parseRows, errors) {
  const id = 'attach-cold-start-same-daemon-and-task';
  const cold = steps.get(id);
  const wake = steps.get('attach-reopen-same-daemon-and-task');
  const complete = steps.get('attach-same-run-completed');
  const old = steps.get('attach-three-button-dialog')?.foreground?.appProcessId;
  const state = cold?.reopen;
  const pid = state?.shellPid;
  const { tasks, attachedCleanup: cleanup, cimBeforeReopen: probe } = result.attach;
  const task = tasks?.continuingTask;
  const fail = msg => errors.push(`step[${id}]: ${msg}`);
  if (!cold || !complete || !state || !lock || !task || !cleanup || !probe || !Array.isArray(result.shellInvocations)) {
    fail('missing cold-start evidence');
    return;
  }
  const launches = result.shellInvocations.map(x => x?.shellPid);
  const launchIndex = launches.indexOf(pid);
  const wakeIndex = launches.indexOf(wake?.reopen?.relaunch?.launchPid);
  const ownsWindow = step => windows(step?.nativeWindow).some(win => win.processId === pid && win.className !== '#32770');
  if (wake?.reopen?.relaunch?.mode !== 'single-instance' || state.oldShellPid !== old
    || !Number.isSafeInteger(pid) || pid <= 0 || pid === old || launchIndex <= wakeIndex || wakeIndex < 1
    || cleanup.attachedShellPid !== pid || !ownsWindow(cold) || !ownsWindow(complete)
    || result.steps.indexOf(wake) + 1 !== result.steps.indexOf(cold)
    || result.steps.indexOf(cold) + 1 !== result.steps.indexOf(complete)) fail('a new shell PID must own the cold start and completion windows after wake');
  if (state.daemonPid !== lock.pid || cleanup.attachedDaemonPid !== lock.pid
    || state.startTime !== lock.startTime || cleanup.attachedDaemonStartTime !== lock.startTime) fail('daemon PID and start time must be unchanged');
  const events = common.shellEvents.filter(e => e.pid === pid);
  if (!common.shellEvents.some(e => e.source === 'tauri-shell' && e.pid === old
    && e.event === 'desktop-shell-process-started' && e.webServerPid === lock.pid)) fail('old shell must own the working daemon');
  const attached = events.filter(e => e.event === 'desktop-shell-attached-daemon');
  if (attached.length !== 1 || attached[0].source !== 'tauri-shell' || attached[0].details?.daemonPid !== lock.pid) {
    fail('new shell attach event must name the working daemon');
  }
  if (events.some(e => e.event === 'desktop-shell-process-started')) fail('new shell spawned its own host');
  if (state.activeRunId !== task.preReopenRunId || state.requestId !== task.requestId
    || cold.dom?.activeSessionId !== task.sessionId || cold.dom?.taskStillRunning !== true
    || complete?.completion?.runId !== state.activeRunId || complete?.completion?.terminalStatus !== 'completed') {
    fail('same run id must complete in the new shell');
  }
  const read = captures(dir);
  for (const stage of ['shell-lost', 'cold-start']) {
    try {
      const rows = parseRows(read(`tasklist-${stage}.txt`));
      if (rows.some(r => r.pid === old)) fail(`old shell still in tasklist at ${stage}`);
      if (rows.some(r => r.pid === pid) !== (stage === 'cold-start')
        || !rows.some(r => r.pid === lock.pid && r.imageName.toLowerCase() === 'node.exe')) {
        fail(`tasklist must show surviving daemon and correct shell at ${stage}`);
      }
      const observed = JSON.parse(read(`daemon-pid-${stage}.json`));
      if (observed.pid !== lock.pid || observed.startTime !== lock.startTime
        || read(stage + '-stdout.txt') !== probe.rawStdout || read(stage + '-stderr.txt') !== ''
        || read(stage + '-exit.txt') !== '0') fail(`daemon.pid and CIM identity changed at ${stage}`);
    } catch {
      fail(`missing or invalid process observations at ${stage}`);
    }
  }
  validateHeldRun(dir, cold, { ...task, runId: state.activeRunId }, ['pre-loss', 'shell-lost', 'cold-start'], 'cold-start', errors, complete);
}
