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
