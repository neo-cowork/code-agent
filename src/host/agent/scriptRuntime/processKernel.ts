import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { SCRIPT_RUNTIME } from '../../../shared/constants/scriptRuntime';
// eslint-disable-next-line no-restricted-imports -- process sandbox requires OS process-tree cleanup
import { killProcessTree } from '../../tools/shell/platformShell';

export function terminateSandbox(child: ChildProcessWithoutNullStreams) {
  return killProcessTree(child, {
    posixGroupKill: process.platform !== 'win32',
    graceMs: SCRIPT_RUNTIME.PROCESS_KILL_GRACE_MS,
  });
}

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { NODE_NO_WARNINGS: '1' };
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TMPDIR']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function parseProcessCpuTimeMs(value: string): number | null {
  const match = value.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const [, days = '0', hours = '0', minutes, seconds] = match;
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

export function sampleProcessGroup(processGroupId: number): Promise<{ cpuMs: number; rssBytes: number }> {
  return new Promise((resolve, reject) => {
    execFile('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,time=,rss='], {
      encoding: 'utf8', timeout: SCRIPT_RUNTIME.PROCESS_SAMPLE_TIMEOUT_MS,
    }, (error, stdout) => {
      if (error) {
        reject(error);
        return;
      }
      let totalMs = 0;
      let matched = 0;
      let rssBytes = 0;
      // bwrap --new-session may move the Node payload out of the
      // launcher's group. Follow the wrapper's descendants as well.
      const rows = stdout.trim().split('\n').map(row => row.trim().split(/\s+/));
      const members = new Set([processGroupId]);
      let previous = 0;
      while (previous !== members.size) {
        previous = members.size;
        for (const [pid, parent, group] of rows) {
          if (Number(group) === processGroupId || members.has(Number(parent))) members.add(Number(pid));
        }
      }
      for (const [pid, , , time, rss] of rows) {
        if (!members.has(Number(pid))) continue;
        const cpuMs = parseProcessCpuTimeMs(time ?? '');
        if (cpuMs === null || !Number.isFinite(Number(rss))) {
          reject(new Error('Invalid sandbox resource sample'));
          return;
        }
        rssBytes += Number(rss) * 1024;
        totalMs += cpuMs;
        matched += 1;
      }
      if (matched === 0) {
        reject(new Error(`process group ${processGroupId} not found in ps CPU sample`));
        return;
      }
      resolve({ cpuMs: totalMs, rssBytes });
    });
  });
}

export function spawnSandboxProcess(
  cwd: string,
  useOsSandbox: boolean,
  maxOldGenMb: number,
  source: string,
): ChildProcessWithoutNullStreams {
  if (!process.allowedNodeEnvironmentFlags.has('--permission')) {
    throw new Error('Node permission model unavailable; process sandbox refuses to run');
  }
  const nodeArgs = [
    '--permission',
    `--max-old-space-size=${maxOldGenMb}`,
    '--input-type=commonjs',
    '--eval',
    source,
  ];
  if (useOsSandbox && process.platform !== 'darwin' && process.platform !== 'linux') {
    throw new Error('Unsupported OS process sandbox adapter unavailable; refusing unsandboxed orchestration');
  }
  const useSeatbelt = useOsSandbox && process.platform === 'darwin';
  const useBubblewrap = useOsSandbox && process.platform === 'linux';
  const command = useSeatbelt
    ? '/usr/bin/sandbox-exec'
    : useBubblewrap
      ? 'bwrap'
      : process.execPath;
  const args = useSeatbelt
    ? ['-p', '(version 1)\n(allow default)\n(deny network*)\n(deny file-write*)\n(allow file-write* (subpath "/dev"))', process.execPath, ...nodeArgs]
    : useBubblewrap
      ? [
          '--unshare-all', '--die-with-parent', '--new-session',
          '--ro-bind', '/', '/',
          '--chdir', cwd, '--', process.execPath, ...nodeArgs,
        ]
      : nodeArgs;
  return spawn(command, args, {
    cwd,
    env: childEnv(),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
    windowsHide: true,
  });
}
