import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, TextDecoder } from 'node:util';

function matchesInstalledCommand(stdout, installDir, startTime) {
  return [installDir, path.win32.join(installDir, '_up_')].some(root => {
    const node = path.win32.join(root, 'dist', 'bundled-node', 'node.exe');
    const script = path.win32.join(root, 'dist', 'web', 'webServer.cjs');
    return stdout === `${startTime} "${node}" "${script}"\r\n`;
  });
}

export function validateUnicodeInstall(result, config, common, dir, lock, parseRows, errors) {
  const { installDir, dataLeaf, requiredArtifacts: files } = config;
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const read = file => decoder.decode(fs.readFileSync(path.join(dir, file)));
  const json = file => JSON.parse(read(file));
  try {
    const receipt = json(files.installation);
    const { dataDir, installedExe } = receipt;
    const image = path.win32.basename(installedExe);
    const launches = result.shellInvocations;
    const [quit, reopen, completion] = result.steps;
    const firstPid = quit.foreground.appProcessId;
    const { shellPid, launchPid } = reopen.reopen.relaunch;
    const log = read(files.scenarioLog);
    if (!isDeepStrictEqual(receipt, result.installation)
      || receipt.installDir !== installDir || receipt.arguments !== `/S /D=${installDir}`
      || receipt.exitCode !== 0 || receipt.installerSha256 !== result.installerSha256
      || !['code-agent-tauri.exe', 'Agent Neo.exe'].includes(image)
      || installedExe !== path.win32.join(installDir, image)
      || dataDir !== result.dataDir || path.win32.normalize(dataDir) !== dataDir
      || !path.win32.isAbsolute(dataDir) || path.win32.basename(dataDir) !== dataLeaf
      || !/^agent-neo-realrun-data-\d+-\d+$/.test(path.win32.basename(path.win32.dirname(dataDir)))
      || result.lockPath !== path.win32.join(dataDir, 'daemon.pid')
      || launches.length !== 2 || launches[0].shellPid !== firstPid || launches[1].shellPid !== launchPid
      || launches.some(inv => inv.exePath !== installedExe
        || !log.includes(`Launched Agent Neo pid=${inv.shellPid} exe=${installedExe} dataDir=${dataDir} debugPort=`))) {
      errors.push('Unicode NSIS receipt, launch and lock paths must match the isolated run');
    }
    for (const [key, file] of Object.entries(files)) {
      if (key !== 'resultJson' && result.artifacts[key] !== file) errors.push(`Incorrect artifact path: ${key}`);
    }

    const task = result.attach.tasks.continuingTask;
    for (const moment of ['before', 'after']) {
      const before = moment === 'before';
      const prefix = before ? 'cimBeforeReopen' : 'cimAfterReopen';
      const stdout = read(files[prefix + 'Stdout']);
      if (!matchesInstalledCommand(stdout, installDir, lock.startTime)) {
        errors.push(`${moment}: CIM stdout must preserve the exact Unicode NSIS executable and script paths`);
      }
      if (result.attach[prefix].nonAsciiPath !== installDir
        || !log.includes(`cim-probe-${moment}-reopen pid=${lock.pid} stdout:\n${stdout}`)) {
        errors.push(`${moment}: missing verbatim CIM stdout or wrong install marker`);
      }
      const pid = before ? firstPid : shellPid;
      const rows = before ? parseRows(read(files.tasklistBeforeReopen)) : common.mainTasklistRows;
      const observed = rows.filter(row => row.pid === lock.pid || row.pid === pid);
      if (observed.length !== 2 || !observed.some(row => row.pid === pid && row.imageName === image)
        || !observed.some(row => row.pid === lock.pid && row.imageName === 'node.exe')
        || !isDeepStrictEqual(observed, result.tasklistComparison?.[moment])) {
        errors.push(`${moment}: tasklist rows must match shell and daemon PID/image claims`);
      }
      const base = `diagnostics/task-request-${before ? 'pre' : 'post'}-reopen`;
      const status = json(base + '-before.json');
      const db = json(base + '-run-before.json');
      if (task.prompt !== config.prompt || status.holdSubstring !== config.prompt
        || !/^req-[1-9]\d*$/.test(task.requestId)
        || !status.activeRequests.some(req => req.requestId === task.requestId && req.matchedControlledPrompt === true)
        || !db.runs.some(run => run.sessionId === task.sessionId && run.runId === task.preReopenRunId && run.status === 'running')) {
        errors.push(`${moment}: missing active controlled request and running meeting-notes task`);
      }
      if (!common.shellEvents.some(ev => ev.source === 'tauri-shell' && ev.event === 'desktop-shell-attached-daemon'
        && ev.pid === pid && ev.details?.daemonPid === lock.pid)) {
        errors.push(`${moment}: missing shell attach event for the continuing daemon`);
      }
    }
    if (!completion.nativeWindow.observedWindows.some(win => win.processId === shellPid)
      || !common.shellEvents.some(ev => ev.source === 'tauri-shell' && ev.event === 'desktop-shell-process-cleanup'
        && ev.pid === shellPid && ev.process?.owner === 'resident-daemon'
        && ev.process.pid === lock.pid && ev.process.startedAt === lock.startTime)
      || common.postStopTasklistRows.some(row => [lock.pid, firstPid, launchPid].includes(row.pid))) {
      errors.push('Reopened shell must complete and clean up the same attached daemon identity');
    }
  } catch (err) {
    errors.push(`Invalid Unicode install evidence: ${err.message}`);
  }
}
