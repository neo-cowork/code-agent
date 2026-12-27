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
    if (pid === 417) throw new Error('ESRCH');
    return true;
  });
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.restoreAllMocks();
});

it('queries the exact bundle and checks every instance without sending signals', async () => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1: ASN:0x0-0x2:' })
    .mockResolvedValueOnce({ stdout: '"pid"=417\n' })
    .mockResolvedValueOnce({ stdout: '"pid"=56970\n' });
  expect(await runningBundlePids(bundle)).toEqual(new Set([56970]));
  expect(run.mock.calls.map(([file, args]) => [file, args])).toEqual([
    ['/usr/bin/lsappinfo', ['find', '-bundleid', bundle]],
    ['/usr/bin/lsappinfo', ['info', '-only', 'pid', 'ASN:0x0-0x1:']],
    ['/usr/bin/lsappinfo', ['info', '-only', 'pid', 'ASN:0x0-0x2:']],
  ]);
  expect(vi.mocked(process.kill).mock.calls).toEqual([[417, 0], [56970, 0]]);
});

it('ignores a vanished instance and invalid records', async () => {
  run.mockResolvedValueOnce({ stdout: 'ASN:0x0-0x1: ASN:0x0-0x2: ASN:0x0-0x3:' })
    .mockRejectedValueOnce(new Error('gone'))
    .mockResolvedValueOnce({ stdout: '"pid"=0' })
    .mockResolvedValueOnce({ stdout: '"pid"=56970oops' });
  expect(await runningBundlePids(bundle)).toEqual(new Set());
  expect(process.kill).not.toHaveBeenCalled();
});

it('never treats a command argument as a bundle', async () => {
  expect(await runningBundlePids('-launch')).toEqual(new Set());
  expect(run).not.toHaveBeenCalled();
});
