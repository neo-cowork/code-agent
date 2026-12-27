import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MCP_TIMEOUTS } from '../../shared/constants';

const run = promisify(execFile);

// Launch Services can list multiple instances. Resolve each application serial
// number separately so an instance that just exited cannot mask a live one.
export async function runningBundlePids(bundle: string, signal?: AbortSignal) {
  const pids = new Set<number>();
  if (process.platform !== 'darwin' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bundle)) return { pids, complete: false };
  const options = { timeout: MCP_TIMEOUTS.TOOL_RETRY, signal };
  const command = '/usr/bin/lsappinfo';
  const { stdout } = await run(command, ['find', '-bundleid', bundle], options);
  const instances = new Set(stdout.match(/ASN:0x[\da-f]+-0x[\da-f]+:/gi));
  let complete = true;
  for (const instance of instances) {
    signal?.throwIfAborted();
    try {
      const info = await run(command, ['info', '-only', 'pid', instance], options);
      const pid = Number(/^"pid"=(\d+)$/m.exec(info.stdout)?.[1]);
      if (!Number.isSafeInteger(pid) || pid <= 1) {
        complete = false;
        continue;
      }
      // Signal zero checks existence without delivering a signal.
      process.kill(pid, 0);
      pids.add(pid);
    } catch (error) {
      signal?.throwIfAborted();
      // ESRCH confirms exit. Other errors leave an instance unaccounted for.
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') complete = false;
    }
  }
  return { pids, complete };
}
