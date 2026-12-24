import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { f18 } from '../../../scripts/e2e-core/onboardingFlow';
import { dumpDb, ensureServerAlive, startServer, stopServer } from '../../../scripts/e2e-core/server';

const snapshot = { sessions: [], messages: [], toolEvents: [], pendingApprovals: [], permissionDecisions: [], cronJobs: [], cronExecutions: [] };

// Exercise the real start/control wrappers, but never start or signal a service
// from this fixture. Only the argument spelling and result files are under test.
const fakeDriver = `
import fs from 'node:fs';
import path from 'node:path';
const [command, ...args] = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
const calls = new URL('./calls.jsonl', import.meta.url);
const statePath = path.join(out, 'state.json');
fs.appendFileSync(calls, JSON.stringify([command, out]) + '\\n');
if (command === 'start') {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({ pid: 2147483647, port: 1, token: 'test-token', home: out, dataDir: out, workspace: out, model: 'test-model' }));
} else if (command === 'dump') {
  const file = path.join(out, 'db-1.json');
  fs.writeFileSync(file, JSON.stringify(${JSON.stringify(snapshot)}));
  console.log('db snapshot ' + file + ': sessions=0');
} else if (['stop', 'kill9', 'restart'].includes(command)) {
  const [, startedOut] = JSON.parse(fs.readFileSync(calls, 'utf8').split('\\n')[0]);
  if (out !== startedOut) {
    console.error('服务进程组或命令不匹配，保留现场');
    process.exitCode = 1;
  }
} else {
  throw new Error('Unexpected driver command: ' + command);
}
`;

describe('core E2E driver runtime path', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    while (cleanups.length) cleanups.pop()?.();
  });

  function start(neutralPaths: boolean) {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-core-runtime-test-'));
    cleanups.push(() => fs.rmSync(out, { recursive: true, force: true }));
    const bin = path.join(out, 'driver.mjs');
    fs.writeFileSync(bin, fakeDriver);
    const calls = () => fs.readFileSync(path.join(out, 'calls.jsonl'), 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line) as [string, string]);
    const server = startServer(bin, out, out, neutralPaths);
    const runtimeRoot = server.runtimeRoot;
    if (runtimeRoot) cleanups.push(() => fs.rmSync(runtimeRoot, { recursive: true, force: true }));
    const startedOut = calls()[0][1];
    if (neutralPaths) {
      expect(fs.readlinkSync(server.dir)).toBe(startedOut);
      expect(server.dir).not.toBe(startedOut);
    } else {
      expect(server.dir).toBe(startedOut);
    }
    return { bin, server, startedOut, calls };
  }

  it.each([true, false])('stops a server using the start path (neutralPaths=%s)', (neutralPaths) => {
    const { bin, server, startedOut, calls } = start(neutralPaths);
    stopServer(bin, server);
    expect(calls()).toEqual([['start', startedOut], ['stop', startedOut]]);
    expect(fs.lstatSync(server.dir).isDirectory()).toBe(true);
    if (server.runtimeRoot) expect(fs.existsSync(server.runtimeRoot)).toBe(false);
  });

  it('keeps the DB snapshot path readable after archiving a neutral server', () => {
    const { bin, server } = start(true);
    const { file, data } = dumpDb(bin, server);
    expect(path.dirname(file)).toBe(server.dir);
    expect(data).toEqual(snapshot);
    stopServer(bin, server);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(snapshot);
  });

  it('uses the start path for kill9 and restart during hung-server recovery', async () => {
    const { bin, server, startedOut, calls } = start(true);
    // The driver stub records commands and never sends a signal. Use the running
    // test process only for the signal-0 liveness check; disable native sampling.
    fs.writeFileSync(path.join(server.dir, 'state.json'), JSON.stringify({ pid: process.pid }));
    vi.stubEnv('PATH', server.dir);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('unresponsive')));
    await expect(ensureServerAlive(bin, server)).resolves.toContain('已 kill9 + restart 拉起');
    expect(calls()).toEqual([['start', startedOut], ['kill9', startedOut], ['restart', startedOut]]);
  });

  it('uses the start path throughout F18 prepare and clears first-run state', async () => {
    const { bin, server, startedOut, calls } = start(true);
    vi.stubEnv('NEO_REALRUN_BIN', bin);
    let settings: unknown = { onboarding: { completedAt: 1 } };
    const fetchSettings = vi.fn((_url: string, init: RequestInit) => {
      if (init.method === 'PUT') settings = JSON.parse(String(init.body));
      return Promise.resolve(Response.json({ success: true, data: settings }));
    });
    vi.stubGlobal('fetch', fetchSettings);
    await f18.prepare!(server);
    expect(calls()).toEqual([['start', startedOut], ['kill9', startedOut], ['restart', startedOut]]);
    expect(fetchSettings.mock.calls.map(([, init]) => init.method)).toEqual(['PUT', 'GET']);
    expect(settings).toEqual({ onboarding: { completedAt: 0 } });
  });
});
