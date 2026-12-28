// ============================================================================
// daemonLock win32 半边单测（N-RESIDENT-HOST-SHELL-WIN-ATTACH · LOGIC half）。
//   - 使用生产默认值。显式关闭的分支在 daemonLock.test.ts。
//   - 身份源走 PowerShell CIM 探针：child_process 只 mock execFileSync（daemonLock
//     唯一的子进程调用），spawn 透传真实现（造死 pid 用）。
//   - 覆盖真实托管探针 51925470602 与 51925474879。
// 驱动面只用公开入口（acquire/inspect/release），解析器与探针脚本经它们被咬合。
// ============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  acquireDaemonLock,
  inspectDaemonPid,
  isDaemonLockSupported,
  releaseDaemonLock,
} from '../../../../../src/host/services/daemon/daemonLock';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    // daemonLock 唯一的子进程调用；测试里按用例喂 PowerShell 探针夹具
    execFileSync: vi.fn<(file: string, args: readonly string[]) => string>(),
  };
});

const WIN_TS = '2026-10-23T08:15:42.1234567Z';
const WIN_NODE_LINE
  = `${WIN_TS} "C:\\Program Files\\Agent Neo\\resources\\node.exe" `
    + 'C:\\Users\\x\\AppData\\Local\\com.linchen.code-agent\\resources\\webServer.cjs';
/** 与实现同字面（钉探针字符串；Rust 侧 resident_host_windows.rs 有同一断言）。 */
const PROBE_SCRIPT = (pid: number): string =>
  `if ([Console]::IsOutputRedirected) { $writer = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Text.UTF8Encoding]::new($false)); $writer.AutoFlush = $true } else { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $OutputEncoding=[System.Text.Encoding]::UTF8; $writer = [Console]::Out }; $ProgressPreference='SilentlyContinue'; $p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { $writer.WriteLine($p.CreationDate.ToUniversalTime().ToString('o') + ' ' + $p.CommandLine) }`;

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-daemon-lock-win-'));
  tempDirs.push(dir);
  return dir;
}

function writePidRecord(dataDir: string, pid: number, startTime: string | null): void {
  fs.writeFileSync(path.join(dataDir, 'daemon.pid'), JSON.stringify({ pid, startTime }));
}

/** 起一个立即退出的子进程，拿一个保证已死的 pid。 */
function spawnDeadPid(): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('exit', () => resolve(child.pid!));
  });
}

/** 当前平台切成 win32；返回还原函数。 */
function stubWin32(): () => void {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  return () => Object.defineProperty(process, 'platform', { value: original, configurable: true });
}

/** 把探针夹具接进 execFileSync mock（默认成功返回 node.exe 守护行）。 */
function stubProbe(output: string | Error = WIN_NODE_LINE): void {
  vi.mocked(execFileSync).mockReset();
  if (output instanceof Error) {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw output;
    });
  } else {
    vi.mocked(execFileSync).mockReturnValue(output);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('win32 + WINDOWS_LOCK_ENABLED=true：锁生效，身份源是 PowerShell 探针', () => {
  beforeEach(() => stubProbe());

  it.each([
    ['2026-12-26T09:13:21.4104140Z', String.raw`"D:\a\_temp\AgentNeo-中文路径-baseline\dist\bundled-node\node.exe" D:\a\_temp\AgentNeo-中文路径-baseline\dist\web\webServer.cjs`],
    ['2026-12-26T09:16:48.1024710Z', String.raw`"C:\测试 目录\Agent Neo\dist\bundled-node\node.exe" "C:\测试 目录\Agent Neo\dist\web\webServer.cjs"`],
  ])('hosted CIM %s preserves the command and timestamp with CRLF', (startTime, command) => {
    const restore = stubWin32();
    const lower = vi.spyOn(String.prototype, 'toLowerCase');
    try {
      stubProbe(startTime + ' ' + command + '\r\n');
      expect(inspectDaemonPid({ pid: process.pid, startTime })).toBe('owned');
      expect(lower.mock.contexts.map(String)).toContain(command);
    } finally {
      lower.mockRestore();
      restore();
    }
  });

  it.each(['darwin', 'linux', 'win32'])('default lock enabled on %s', platform => {
    const original = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
      expect(isDaemonLockSupported()).toBe(true);
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true });
    }
  });

  it('isDaemonLockSupported：win32 为真（生产默认）', () => {
    const restore = stubWin32();
    try {
      expect(isDaemonLockSupported()).toBe(true);
    } finally {
      restore();
    }
  });

  it('探针调用形状：powershell -NoProfile -NonInteractive -Command <镜像脚本>，不走 ps', () => {
    const restore = stubWin32();
    try {
      stubProbe();
      inspectDaemonPid({ pid: process.pid, startTime: WIN_TS });
      expect(execFileSync).toHaveBeenCalledWith('powershell', ['-NoProfile', '-NonInteractive', '-Command', PROBE_SCRIPT(process.pid)], expect.anything());
      // win32 下不得回落到 unix 的 ps（身份源单一，混用会拿错形状的输出）
      expect(vi.mocked(execFileSync).mock.calls.some(([file]) => file === 'ps')).toBe(false);
    } finally {
      restore();
    }
  });

  it('四态判别（Windows 夹具）：owned / foreign(标记不符) / foreign(非 node) / unknown(无身份)', () => {
    const restore = stubWin32();
    try {
      // 活 pid（本进程）+ creation time 吻合 + 命令行含 node.exe → owned
      stubProbe(WIN_NODE_LINE);
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('owned');

      // creation time 不同（pid 已被复用）→ foreign
      expect(inspectDaemonPid({ pid: process.pid, startTime: '2020-01-02T03:04:05.0000000Z' })).toBe('foreign');

      // 标记吻合但镜像不是 node（pid 归了别的进程）→ foreign
      stubProbe(`${WIN_TS} C:\\Windows\\System32\\msedgewebview2.exe --type=renderer`);
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('foreign');

      // CommandLine 为 null（探针只吐时间戳 + 空格）→ 身份未知 → unknown（让位，fail-closed）
      stubProbe(`${WIN_TS} `);
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('unknown');

      // 探针彻底失败（powershell 不在 / 权限）→ unknown
      stubProbe(new Error('spawn powershell ENOENT'));
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('unknown');

      // 无标记的旧版记录 → unknown
      stubProbe(WIN_NODE_LINE);
      expect(inspectDaemonPid({ pid: process.pid, startTime: null })).toBe('unknown');
    } finally {
      restore();
    }
  });

  it('镜像名大小写不敏感：NODE.EXE 也算 node 守护（win32 判据）', () => {
    const restore = stubWin32();
    try {
      stubProbe(`${WIN_TS} C:\\Tools\\NODE.EXE webServer.cjs`);
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('owned');
    } finally {
      restore();
    }
  });

  it('解析器夹具（经 inspectDaemonPid 驱动）：CRLF / 小数位变体可读，乱形状 fail-closed', () => {
    const restore = stubWin32();
    try {
      // CRLF：PowerShell 换行原文
      stubProbe(`${WIN_NODE_LINE}\r\n`);
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('owned');

      // 小数位变体：'o' 档固定 7 位，容忍 0-7 位（记录 startTime 与夹具一致即吻合）
      stubProbe('2026-10-23T08:15:42.1Z node.exe webServer.cjs');
      expect(inspectDaemonPid({ pid: process.pid, startTime: '2026-10-23T08:15:42.1Z' })).toBe('owned');
      stubProbe('2026-10-23T08:15:42Z node.exe webServer.cjs');
      expect(inspectDaemonPid({ pid: process.pid, startTime: '2026-10-23T08:15:42Z' })).toBe('owned');

      // 8 位小数：不成形状 → unknown
      stubProbe('2026-10-23T08:15:42.12345678Z node.exe webServer.cjs');
      expect(inspectDaemonPid({ pid: process.pid, startTime: '2026-10-23T08:15:42.12345678Z' })).toBe('unknown');

      // 空格代替 T / 丢 Z / PowerShell 报错文本 → unknown
      stubProbe('2026-10-23 08:15:42.1234567Z node.exe webServer.cjs');
      expect(inspectDaemonPid({ pid: process.pid, startTime: '2026-10-23 08:15:42.1234567Z' })).toBe('unknown');
      stubProbe('2026-10-23T08:15:42.1234567 node.exe webServer.cjs');
      expect(inspectDaemonPid({ pid: process.pid, startTime: '2026-10-23T08:15:42.1234567' })).toBe('unknown');
      stubProbe('Get-CimInstance : 拒绝访问。');
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('unknown');

      // 空输出（pid 不存在时 if ($p) 不成立）→ unknown
      stubProbe('');
      expect(inspectDaemonPid({ pid: process.pid, startTime: WIN_TS })).toBe('unknown');
    } finally {
      restore();
    }
  });
});

describe('win32 + WINDOWS_LOCK_ENABLED=true：acquire / release 走锁语义', () => {
  beforeEach(() => stubProbe());

  it('checks launched PID and CIM identity across reattach through the hosted preflight', () => {
    const dataDir = makeTempDir();
    const file = path.join(dataDir, 'daemon.pid');
    const check = (start = WIN_TS, previous = WIN_TS) => spawnSync(process.execPath, [
      'scripts/acceptance/windows-realrun/resident-preflight.mjs', 'lock', dataDir, String(process.pid), start, previous,
    ], { encoding: 'utf8' });
    const restore = stubWin32();
    try {
      expect(check().status, 'missing').toBe(1);
      fs.writeFileSync(file, '');
      expect(check().status, 'unpublished').toBe(1);
      fs.writeFileSync(file, '{');
      expect(check().status, 'malformed').toBe(1);
      fs.unlinkSync(file);
      stubProbe('invalid CIM');
      expect(acquireDaemonLock(dataDir).acquired).toBe(true);
      expect(check().status, 'unknown identity').toBe(1);
      releaseDaemonLock(dataDir);
      stubProbe();
      expect(acquireDaemonLock(dataDir).acquired).toBe(true);
      const raw = fs.readFileSync(file, 'utf8');
      expect(inspectDaemonPid(JSON.parse(raw))).toBe('owned');
      expect(check().stdout).toBe(raw);
      expect(check(WIN_TS, JSON.parse(raw).startTime).stdout).toBe(raw);
      writePidRecord(dataDir, process.pid + 1, WIN_TS);
      expect(check().status, 'wrong launched PID').toBe(1);
      fs.writeFileSync(file, raw);
      const recycled = WIN_TS.replace('42.', '43.');
      stubProbe(WIN_NODE_LINE.replace(WIN_TS, recycled));
      expect(inspectDaemonPid(JSON.parse(raw))).toBe('foreign');
      expect(check(recycled, recycled).status, 'recycled PID').toBe(1);
      writePidRecord(dataDir, process.pid, recycled);
      expect(check(recycled).status, 'replaced lock on reattach').toBe(1);
      fs.writeFileSync(file, raw);
      stubProbe();
      releaseDaemonLock(dataDir);
      expect(fs.existsSync(file)).toBe(false);
    } finally {
      restore();
    }
  });

  it('owned 持锁者在场：让位并拿到其 pid，不删不碰文件', () => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    try {
      writePidRecord(dataDir, process.pid, WIN_TS);
      expect(acquireDaemonLock(dataDir, 777)).toEqual({ acquired: false, existingPid: process.pid });
      const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'daemon.pid'), 'utf8')) as { pid: number };
      expect(raw.pid).toBe(process.pid);
    } finally {
      restore();
    }
  });

  it('creation time 不符 / 非 node 镜像（pid 已被复用）：接管重写', () => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    try {
      writePidRecord(dataDir, process.pid, '2020-01-02T03:04:05.0000000Z');
      expect(acquireDaemonLock(dataDir, 888)).toEqual({ acquired: true, pid: 888 });

      stubProbe(`${WIN_TS} C:\\Windows\\System32\\svchost.exe`);
      writePidRecord(dataDir, process.pid, WIN_TS);
      expect(acquireDaemonLock(dataDir, 999)).toEqual({ acquired: true, pid: 999 });
    } finally {
      restore();
    }
  });

  it('redacted CIM command with a different creation time proves PID reuse', () => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    const old = WIN_TS.replace('4567Z', '4566Z');
    try {
      writePidRecord(dataDir, process.pid, old);
      stubProbe(WIN_TS + ' \r\n');
      expect(inspectDaemonPid({ pid: process.pid, startTime: old })).toBe('foreign');
      vi.mocked(execFileSync).mockReturnValueOnce(WIN_TS + ' \r\n').mockReturnValue(WIN_NODE_LINE);
      expect(acquireDaemonLock(dataDir, 888)).toEqual({ acquired: true, pid: 888 });
      expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'daemon.pid'), 'utf8')))
        .toEqual({ pid: 888, startTime: WIN_TS });
    } finally {
      restore();
    }
  });

  it.each([
    [WIN_TS, WIN_TS],
    [null, WIN_TS],
    ['invalid', WIN_TS],
    [WIN_TS, '2026-02-30T08:15:42.1234567Z'],
    [WIN_TS, '2026-10-23T08:15:42Z'],
  ])('redacted CIM command cannot establish ownership or reuse with %s / %s', (startTime, observed) => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    try {
      const record = { pid: process.pid, startTime };
      writePidRecord(dataDir, record.pid, startTime);
      stubProbe(observed + ' \r\n');
      expect(inspectDaemonPid(record)).toBe('unknown');
      expect(acquireDaemonLock(dataDir, 888)).toEqual({ acquired: false, existingPid: record.pid });
      expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'daemon.pid'), 'utf8'))).toEqual(record);
    } finally {
      restore();
    }
  });

  it('CommandLine 为 null（身份未知）：让位不抢——陌生活进程绝不接管', () => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    try {
      stubProbe(`${WIN_TS} `);
      writePidRecord(dataDir, process.pid, WIN_TS);
      expect(acquireDaemonLock(dataDir, 111)).toEqual({ acquired: false, existingPid: process.pid });
    } finally {
      restore();
    }
  });

  it('死 pid（陈旧锁）：接管', async () => {
    const dataDir = makeTempDir();
    const deadPid = await spawnDeadPid();
    const restore = stubWin32();
    try {
      writePidRecord(dataDir, deadPid, WIN_TS);
      expect(acquireDaemonLock(dataDir, 222)).toEqual({ acquired: true, pid: 222 });
    } finally {
      restore();
    }
  });

  it('持锁写入的 startTime 来自探针（pid 复用判别的数据面）', () => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    try {
      expect(acquireDaemonLock(dataDir, process.pid)).toEqual({ acquired: true, pid: process.pid });
      const raw = JSON.parse(fs.readFileSync(path.join(dataDir, 'daemon.pid'), 'utf8')) as { pid: number; startTime: string | null };
      expect(raw).toEqual({ pid: process.pid, startTime: WIN_TS });
    } finally {
      restore();
    }
  });

  it('release：本进程持锁且身份吻合才删；身份不符（接任者）不删', () => {
    const dataDir = makeTempDir();
    const restore = stubWin32();
    try {
      writePidRecord(dataDir, process.pid, WIN_TS);
      releaseDaemonLock(dataDir);
      expect(fs.existsSync(path.join(dataDir, 'daemon.pid'))).toBe(false);

      // 身份已对不上（pid 复用后的接任者）：迟到的 shutdown 回调删不掉
      writePidRecord(dataDir, process.pid, WIN_TS);
      stubProbe(`${WIN_TS} C:\\Windows\\System32\\svchost.exe`);
      releaseDaemonLock(dataDir);
      expect(fs.existsSync(path.join(dataDir, 'daemon.pid'))).toBe(true);
    } finally {
      restore();
    }
  });
});
