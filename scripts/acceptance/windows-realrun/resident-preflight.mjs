// Node 24 on the hosted runner. Keep credentials, HTTP errors and response bodies
// inside this process. PowerShell receives only layout, counts, checked locks or a stable failure code.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function stagedRoot(stage, launch) {
  // Release candidate_roots checks the script alone. Standalone needs the pair.
  for (const root of [join(stage, '_up_'), stage]) {
    if (existsSync(join(root, 'dist/web/webServer.cjs')) &&
        (launch === 'shell' || existsSync(join(root, 'dist/bundled-node/node.exe')))) {
      return root === stage ? 'flat' : 'nested';
    }
  }
  throw new Error('HOST_ROOT_MISSING');
}

async function snapshot(root, dataDir, port = '8180') {
  for (const dir of [root, dataDir]) {
    let token;
    try {
      token = readFileSync(join(dir, '.dev-token'), 'utf8').trim();
    } catch {
      continue;
    }
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(token)) continue;
    const response = await globalThis.fetch(`http://127.0.0.1:${Number(port)}/api/quit-guard`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: globalThis.AbortSignal.timeout(5000),
    });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) break;
    const { activeRuns, armedSchedules } = await response.json();
    if (Number.isInteger(activeRuns) && Number.isInteger(armedSchedules)) return { activeRuns, armedSchedules };
    break;
  }
  throw new Error('HOST_AUTH_FAILED');
}

// The lock is published before HTTP startup. After readiness an empty or
// unreadable record is a failure, never an invitation to guess the host PID.
function checkedLock(dataDir, expectedPid, cimStart, previousStart = cimStart) {
  const raw = readFileSync(join(dataDir, 'daemon.pid'), 'utf8');
  const { pid, startTime } = JSON.parse(raw);
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid !== Number(expectedPid) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$/.test(cimStart) ||
      startTime !== cimStart || startTime !== previousStart) {
    throw new Error('DAEMON_PID_LOCK_MISMATCH');
  }
  return raw;
}

const [action, ...args] = process.argv.slice(2);
try {
  if (action === 'layout') console.log(stagedRoot(...args));
  else if (action === 'snapshot') console.log(JSON.stringify(await snapshot(...args)));
  else if (action === 'lock') process.stdout.write(checkedLock(...args));
  else throw new Error('INVALID_ACTION');
} catch {
  console.error(action === 'lock' ? 'DAEMON_PID_LOCK_INVALID' : 'HOST_QUIT_GUARD_UNAVAILABLE');
  process.exitCode = 1;
}
