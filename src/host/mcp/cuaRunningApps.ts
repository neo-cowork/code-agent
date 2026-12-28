import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MCP_TIMEOUTS } from '../../shared/constants';

const run = promisify(execFile);

async function query(args: string[], signal?: AbortSignal): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await run('/usr/bin/lsappinfo', args, { timeout: MCP_TIMEOUTS.TOOL_RETRY, signal });
    return stderr?.trim() ? undefined : stdout;
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

// Launch Services can list multiple instances. Resolve each application serial
// number separately so an instance that just exited cannot mask a live one.
export async function runningBundlePids(bundle: string, signal?: AbortSignal) {
  const pids = new Set<number>();
  if (process.platform !== 'darwin' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(bundle)) return { pids, complete: false };
  // -nonames omits the quoted display name inside each ASN. No matches
  // produces a single newline, distinct from missing or malformed output.
  const stdout = await query(['-nonames', 'find', `bundleid=${bundle}`], signal);
  if (stdout === '\n') return { pids, complete: true };
  const instances = stdout?.trim().split(/\s+/);
  if (!instances?.every(asn => /^ASN:0x[\da-f]+-0x[\da-f]+:$/i.test(asn))) return { pids, complete: false };
  let complete = true;
  for (const instance of new Set(instances)) {
    signal?.throwIfAborted();
    // Without -all, even -only pid prints a human-readable process summary.
    const info = await query(['-all', 'info', '-only', 'pid', instance], signal);
    const pid = Number(/^\{\s*"pid"=(\d+)\s*\}\s*---$/.exec(info?.trim() ?? '')?.[1]);
    if (!Number.isSafeInteger(pid) || pid <= 1) {
      complete = false;
      continue;
    }
    try {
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
