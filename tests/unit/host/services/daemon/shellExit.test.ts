// ============================================================================
// shellExit 单测（返修 Important 1）：壳退出后驻留判据的平台分叉。
//   - Windows：主动停止有 stop 行，裸 EOF 与 unix 采用相同的空闲判据。
//   - macOS/Linux：交给空闲判据——忙则留守，全空闲/拿不到快照则随壳退出。
//   - 接线静态钉：webServer 的 onShellPipeClosed 必须把 process.platform 喂给
//     本判据、false 路径必须落到 shutdown()——本地/CI 都在 mac 上跑，win32
//     分支真机不可达，只能这样钉（同 gracefulShutdown T1 静态门的口径）。
// ============================================================================

import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  createDaemonExitRechecker,
  createShellStopReader,
  shouldStayResidentAfterShellExit,
  stdinEofIsQuitCommand,
} from '../../../../../src/host/services/daemon/shellExit';
import { RunRegistry } from '../../../../../src/host/runtime/runRegistry';

const busy = { runningRuns: true, pairedCompanion: false, awaitingApproval: false };
const allBusy = { runningRuns: true, pairedCompanion: true, awaitingApproval: true };
const idle = { runningRuns: false, pairedCompanion: false, awaitingApproval: false };

describe('shouldStayResidentAfterShellExit（表驱动，返修 Important 1）', () => {
  const cases: Array<{
    name: string;
    platform: NodeJS.Platform;
    snapshot: { runningRuns: boolean; pairedCompanion: boolean; awaitingApproval: boolean } | undefined;
    expected: boolean;
  }> = [
    { name: 'win32 + 在跑 run：裸 EOF 留守', platform: 'win32', snapshot: busy, expected: true },
    { name: 'win32 + 三项全忙：裸 EOF 留守', platform: 'win32', snapshot: allBusy, expected: true },
    { name: 'win32 + 全空闲：随壳退出', platform: 'win32', snapshot: idle, expected: false },
    { name: 'win32 + 拿不到快照：不留守', platform: 'win32', snapshot: undefined, expected: false },
    { name: 'darwin + 在跑 run：留守', platform: 'darwin', snapshot: busy, expected: true },
    { name: 'linux + 三项全忙：留守', platform: 'linux', snapshot: allBusy, expected: true },
    { name: 'darwin + 全空闲：随壳退出', platform: 'darwin', snapshot: idle, expected: false },
    { name: 'darwin + 拿不到快照（app 未接线）：随壳退出', platform: 'darwin', snapshot: undefined, expected: false },
  ];

  for (const { name, platform, snapshot, expected } of cases) {
    it(name, () => {
      expect(shouldStayResidentAfterShellExit(platform, snapshot)).toBe(expected);
    });
  }

  it('win32 后台继续摘掉停机指令后，忙则留守、空闲仍退出', () => {
    expect(stdinEofIsQuitCommand('win32', false)).toBe(true);
    expect(stdinEofIsQuitCommand('win32', true)).toBe(false);
    expect(stdinEofIsQuitCommand('win32', true, 'background', true)).toBe(true);
    expect(stdinEofIsQuitCommand('win32', false, 'none', false)).toBe(false);
    expect(stdinEofIsQuitCommand('darwin', true)).toBe(false);
    expect(shouldStayResidentAfterShellExit('win32', busy, false)).toBe(true);
    expect(shouldStayResidentAfterShellExit('win32', allBusy, false)).toBe(true);
    expect(shouldStayResidentAfterShellExit('win32', idle, false)).toBe(false);
    expect(shouldStayResidentAfterShellExit('win32', undefined, false)).toBe(false);
    // 未摘掉时忙也停机（停止并退出关 stdin 的合同）
    expect(shouldStayResidentAfterShellExit('win32', busy, true)).toBe(false);
  });
});

describe('webServer 接线（静态钉，win32 真机不可达）', () => {
  it('onShellPipeClosed 把 process.platform 喂给驻留判据，false 路径落到 shutdown()', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/web/webServer.ts'), 'utf8');
    // onShellPipeClosed 现在带 cause 参数区分 stdin-eof/stdin-error
    // （N-WEBSERVER-DEATH-SUPERVISE-DIAG 退出归因），锚点跟随签名；
    // 判据强度不变：platform 实参 + false 路径落到 shutdown。
    const callback = /const onShellPipeClosed = \(cause: 'stdin-eof' \| 'stdin-error'[^)]*\) => \{[\s\S]*?\n {2}\};/.exec(src);
    expect(callback, 'onShellPipeClosed 回调锚点失效').not.toBeNull();
    // r1 起调用是三参多行形状：单行子串钉不住，钉「函数名 + platform 实参」两条。
    expect(callback![0]).toContain('shouldStayResidentAfterShellExit(');
    expect(callback![0]).toContain('process.platform,');
    expect(callback![0]).toContain('eofIsQuitCommand()');
    expect(callback![0]).toMatch(/void shutdown\(cause\)/);
    expect(src).toContain('stdinEofIsQuitCommand: eofIsQuitCommand');
    expect(src).toContain('backgroundContinueDetachArmed(), getDaemonQuitIntent(), stopReader.sawStop()');
  });

  it('EOF 判据与 rechecker 都带上壳声明的退出意图，留守状态文件也接线（append 2026-10-18）', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/web/webServer.ts'), 'utf8');
    expect(src).toContain('getQuitIntent: getDaemonQuitIntent');
    expect(src).toContain('getDaemonQuitIntent(), stopReader.sawStop())');
    expect(src).toContain('createDaemonResidencyReporter({');
  });
});

describe('createDaemonExitRechecker（返修 Important 1 回归）', () => {
  it('壳管道先断开时留守；run 终态变为空闲后走 shutdown', () => {
    let snapshot = busy;
    const shutdown = vi.fn();
    const runRegistry = new RunRegistry();
    const runHandle = runRegistry.start({ sessionId: 'rework-session', workspace: process.cwd() });
    const rechecker = createDaemonExitRechecker({
      platform: 'darwin',
      getSnapshot: () => snapshot,
      shutdown,
    });
    runRegistry.onIdleTransition(rechecker.recheck);

    expect(rechecker.onShellPipeClosed()).toBe(false);
    expect(shutdown).not.toHaveBeenCalled();

    snapshot = idle;
    expect(runRegistry.unregister(runHandle.context.runId, runHandle)).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it.each([
    ['no input', [], false],
    ['unterminated', ['NEO_DAEMON_STOP'], false],
    ['other lines', ['xNEO_DAEMON_STOP\nNEO_DAEMON_STOPx\nNEO_DAEMON_STOP\r\r\n'], false],
    ['split stop line', ['ignored\nNEO_', 'DAEMON_ST', 'OP', '\nother\n'], true],
    ['CRLF', ['NEO_DAEMON_STOP\r', '\n'], true],
  ] as const)('win32 busy EOF: %s', (_, chunks, stop) => {
    const reader = createShellStopReader();
    for (const chunk of chunks) reader.onData(Buffer.from(chunk));
    let snapshot = allBusy;
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'win32', getSnapshot: () => snapshot, shutdown,
      stdinEofIsQuitCommand: () => stdinEofIsQuitCommand('win32', false, 'none', reader.sawStop()),
    });
    expect(rechecker.onShellPipeClosed()).toBe(stop);
    expect(shutdown).toHaveBeenCalledTimes(stop ? 1 : 0);
    snapshot = idle;
    expect(rechecker.recheck()).toBe(!stop);
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('win32 idle EOF exits immediately, busy EOF waits for idle without a command', () => {
    for (const initial of [busy, idle]) {
      let snapshot = initial;
      const shutdown = vi.fn();
      const rechecker = createDaemonExitRechecker({ platform: 'win32', getSnapshot: () => snapshot, shutdown, rendererStreams: [new PassThrough()] });
      expect(rechecker.onShellPipeClosed()).toBe(initial === idle);
      snapshot = idle;
      expect(rechecker.recheck()).toBe(initial === busy);
      expect(shutdown).toHaveBeenCalledOnce();
    }
  });

  it.each(['disconnect', 'stop'] as const)('win32 cold attach holds results until %s', async action => {
    let snapshot = busy;
    const streams = new Set<PassThrough>();
    const renderer = new PassThrough();
    let stop = false;
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'win32', getSnapshot: () => snapshot, shutdown,
      rendererStreams: streams, getQuitIntent: () => stop ? 'stop' : 'none',
    });
    expect(rechecker.onShellPipeClosed()).toBe(false);
    streams.add(renderer);
    snapshot = idle;
    expect(rechecker.recheck()).toBe(false);
    if (action === 'stop') {
      snapshot = busy;
      stop = true;
      expect(rechecker.recheck()).toBe(true);
    } else {
      renderer.destroy();
      await new Promise<void>(resolve => { setImmediate(() => setImmediate(resolve)); });
    }
    expect(rechecker.recheck()).toBe(false);
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('win32 posted stop exits even while busy without the stop line', () => {
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'win32', getSnapshot: () => busy, shutdown, getQuitIntent: () => 'stop',
    });
    expect(rechecker.onShellPipeClosed()).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('win32 detach 之后忙则留守，变空闲再停机', () => {
    let snapshot = busy;
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'win32',
      getSnapshot: () => snapshot,
      shutdown,
      stdinEofIsQuitCommand: () => false,
    });
    expect(rechecker.onShellPipeClosed()).toBe(false);
    expect(shutdown).not.toHaveBeenCalled();
    snapshot = idle;
    expect(rechecker.recheck()).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
  });
});

describe('createDaemonExitRechecker + 退出意图（ADR-083 append 2026-10-18）', () => {
  const scheduleOnly = { runningRuns: false, pairedCompanion: false, awaitingApproval: false, armedSchedules: 1 };

  it('stop + run 在忙：EOF 立即优雅停机（排空交给 shutdown，不留守）', () => {
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'darwin',
      getSnapshot: () => busy,
      shutdown,
      stdinEofIsQuitCommand: () => false,
      getQuitIntent: () => 'stop',
    });
    expect(rechecker.onShellPipeClosed()).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('background + 只有 armed schedules：EOF 留守；最后一个任务消失后 recheck 停机（⑤决策层）', () => {
    let snapshot = scheduleOnly;
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'darwin',
      getSnapshot: () => snapshot,
      shutdown,
      stdinEofIsQuitCommand: () => false,
      getQuitIntent: () => 'background',
    });
    expect(rechecker.onShellPipeClosed()).toBe(false);
    expect(shutdown).not.toHaveBeenCalled();
    snapshot = { ...scheduleOnly, armedSchedules: 0 };
    expect(rechecker.recheck()).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
  });

  it('无意图（none）+ 只有 armed schedules：EOF 随壳退出（今日行为回归钉）', () => {
    const shutdown = vi.fn();
    const rechecker = createDaemonExitRechecker({
      platform: 'darwin',
      getSnapshot: () => scheduleOnly,
      shutdown,
      stdinEofIsQuitCommand: () => false,
      getQuitIntent: () => 'none',
    });
    expect(rechecker.onShellPipeClosed()).toBe(true);
    expect(shutdown).toHaveBeenCalledOnce();
  });
});
