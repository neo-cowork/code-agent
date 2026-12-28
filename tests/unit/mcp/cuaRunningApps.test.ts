import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runningBundlePids } from '../../../src/host/mcp/cuaRunningApps';

const run = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: run }),
}));

const bundle = 'com.apple.TextEdit';
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  run.mockReset();
  vi.spyOn(process, 'kill').mockImplementation(pid => {
    if (pid === 417) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    return true;
  });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.restoreAllMocks();
});

it('resolves Finder using the captured Launch Services output', async () => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1d01d:\n', stderr: '' })
    .mockResolvedValueOnce({ stdout: '{ "pid"=446 }\n---\n', stderr: '' });
  expect(await runningBundlePids('com.apple.finder')).toEqual({ pids: new Set([446]), complete: true });
  expect(run.mock.calls.map(([file, args]) => [file, args])).toEqual([
    ['/usr/bin/lsappinfo', ['-nonames', 'find', 'bundleid=com.apple.finder']],
    ['/usr/bin/lsappinfo', ['-all', 'info', '-only', 'pid', 'ASN:0x0-0x1d01d:']],
  ]);
  expect(vi.mocked(process.kill).mock.calls).toEqual([[446, 0]]);
});

it('recognizes the empty line returned for a bundle with no running instance', async () => {
  run.mockResolvedValueOnce({ stdout: '\n', stderr: '' });
  expect(await runningBundlePids('org.example.NeoCuaNotRunning')).toEqual({ pids: new Set(), complete: true });
  expect(run).toHaveBeenCalledExactlyOnceWith(
    '/usr/bin/lsappinfo', ['-nonames', 'find', 'bundleid=org.example.NeoCuaNotRunning'], expect.anything(),
  );
  expect(process.kill).not.toHaveBeenCalled();
});

it.each([
  { stdout: '' }, { stdout: 'unknown response\n' }, { stdout: 'ASN:0x0-0x1: invalid\n' },
  { stdout: '\n', stderr: 'Launch Services unavailable' },
])('rejects the entire unrecognized find result $stdout', async result => {
  run.mockResolvedValueOnce(result);
  expect(await runningBundlePids(bundle)).toEqual({ pids: new Set(), complete: false });
  expect(run).toHaveBeenCalledTimes(1);
  expect(process.kill).not.toHaveBeenCalled();
});

it('distinguishes a command error from an empty result', async () => {
  run.mockRejectedValueOnce(new Error('Launch Services unavailable'));
  expect(await runningBundlePids(bundle)).toEqual({ pids: new Set(), complete: false });
  expect(process.kill).not.toHaveBeenCalled();
});

it.each([
  { stdout: '' }, { stdout: 'unknown\n"pid"=446\n' }, { stdout: '{ "pid"=446 }\n---\n', stderr: 'error' },
])('does not verify a PID from unrecognized info output $stdout', async result => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1d01d:\n' }).mockResolvedValueOnce(result);
  expect(await runningBundlePids(bundle)).toEqual({ pids: new Set(), complete: false });
  expect(process.kill).not.toHaveBeenCalled();
});

it('queries the exact bundle and checks every instance without sending signals', async () => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1: ASN:0x0-0x2:\n' })
    .mockResolvedValueOnce({ stdout: '{ "pid"=417 }\n---\n' })
    .mockResolvedValueOnce({ stdout: '{ "pid"=56970 }\n---\n' });
  expect(await runningBundlePids(bundle)).toEqual({ pids: new Set([56970]), complete: true });
  expect(run.mock.calls.map(([file, args]) => [file, args])).toEqual([
    ['/usr/bin/lsappinfo', ['-nonames', 'find', `bundleid=${bundle}`]],
    ['/usr/bin/lsappinfo', ['-all', 'info', '-only', 'pid', 'ASN:0x0-0x1:']],
    ['/usr/bin/lsappinfo', ['-all', 'info', '-only', 'pid', 'ASN:0x0-0x2:']],
  ]);
  expect(vi.mocked(process.kill).mock.calls).toEqual([[417, 0], [56970, 0]]);
});

it('ignores a vanished instance and invalid records', async () => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1: ASN:0x0-0x2: ASN:0x0-0x3:\n' })
    .mockRejectedValueOnce(new Error('gone'))
    .mockResolvedValueOnce({ stdout: '{ "pid"=0 }\n---\n' })
    .mockResolvedValueOnce({ stdout: '{ "pid"=56970oops }\n---\n' });
  expect(await runningBundlePids(bundle)).toEqual({ pids: new Set(), complete: false });
  expect(process.kill).not.toHaveBeenCalled();
});

it('never treats a command argument as a bundle', async () => {
  expect(await runningBundlePids('-launch')).toEqual({ pids: new Set(), complete: false });
  expect(run).not.toHaveBeenCalled();
});

it('does not infer uniqueness from an incomplete instance query', async () => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1: ASN:0x0-0x2:\n' })
    .mockResolvedValueOnce({ stdout: '{ "pid"=56970 }\n---\n' })
    .mockRejectedValueOnce(new Error('timeout'));
  expect(await runningBundlePids(bundle)).toEqual({ pids: new Set([56970]), complete: false });
});

it('passes a bundle containing an underscore as a single argument', async () => {
  run.mockResolvedValueOnce({ stdout: '\n' });
  await runningBundlePids('test.Editor_App');
  expect(run).toHaveBeenCalledWith('/usr/bin/lsappinfo', ['-nonames', 'find', 'bundleid=test.Editor_App'], expect.anything());
});
