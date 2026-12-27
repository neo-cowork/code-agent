import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MCP_TIMEOUTS } from '../../shared/constants';

// Ask AppKit directly, without activating the target or scripting System Events.
const lookup = `
ObjC.import('AppKit')
function run(argv) {
  const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(argv[0])
  const pids = []
  for (let i = 0; i < apps.count; i++) {
    const app = apps.objectAtIndex(i)
    if (!app.isTerminated && ObjC.unwrap(app.bundleIdentifier) === argv[0]) {
      pids.push(app.processIdentifier)
    }
  }
  return JSON.stringify(pids)
}`;

export async function runningBundlePids(bundle: string, signal?: AbortSignal): Promise<Set<number>> {
  if (process.platform !== 'darwin') return new Set();
  const { stdout } = await promisify(execFile)('/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', lookup, '--', bundle],
    { timeout: MCP_TIMEOUTS.TOOL_RETRY, signal });
  const pids: unknown = JSON.parse(stdout);
  return new Set(Array.isArray(pids) ? pids.filter(pid => Number.isSafeInteger(pid) && pid > 0) : []);
}
