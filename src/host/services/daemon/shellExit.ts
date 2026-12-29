// ============================================================================
// Shell Exit — ADR-083 壳退出后的驻留判据（平台分叉）
// ============================================================================
// 裸 EOF 表示壳丢失，忙则留守，空闲退出。Windows 主动停止在 EOF 前发一行，
// 仍按 3s 看门狗预算停机。macOS/Linux 保持 SIGTERM 路径。
//   - 「后台继续」是壳不退出：壳活着就不断 stdin，daemon 看不到 EOF，谈不上
//     留守判定。armBackgroundContinueDetach() 仍把「EOF = 停机指令」摘掉，
//     但只经进程内 setDaemonQuitIntent('background') 进入——HTTP 面不再接受
//     这个值。
//   - 停止并退出：壳先 POST /api/quit-intent{mode:stop}，stop 把下一次 EOF
//     变成全平台停机指令；background 让 armed schedules 构成留守原因
//     （daemonStayReasons）。
// 纯函数：platform / detach / intent 由调用方传入，便于表驱动单测。
// ============================================================================

import { daemonStayReasons, shouldDaemonExit, type DaemonIdleSnapshot, type DaemonQuitIntent } from './daemonIdle';

/** EOF 后的留守判据：老三信号任一在忙（shouldDaemonExit 取反），或意图加挂的
 * armed-schedules 原因（background 且 armed>0）——意图只能新增这一个留守原因，
 * 不能削弱老三信号（none/stop 下 armed 单独永不留守）。 */
function staysForShellExit(snapshot: DaemonIdleSnapshot, intent: DaemonQuitIntent): boolean {
  return !shouldDaemonExit(snapshot) || daemonStayReasons(snapshot, intent).includes('armed-schedules');
}

interface DaemonExitRechecker {
  /** 标记 stdin 已断开并立即按当前空闲快照决定是否停机。 */
  onShellPipeClosed: () => boolean;
  /** 在壳已断开后由运行/审批终态事件调用；true 表示已触发停机。 */
  recheck: () => boolean;
}

let detachArmed = false;

/** 声明：接下来的 stdin EOF 是后台继续，不是 Windows 停机指令。 */
export function armBackgroundContinueDetach(): void {
  detachArmed = true;
}

export function backgroundContinueDetachArmed(): boolean {
  return detachArmed;
}

// Match a whole ASCII line across arbitrary chunks. Keep only a cursor even
// for unbounded malformed input. An unterminated prefix never requests stop.
const STOP_LINE = 'NEO_DAEMON_STOP';
export function createShellStopReader() {
  let cursor = 0;
  let seen = false;
  return {
    onData(chunk: Buffer | string) {
      for (const byte of Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)) {
        if (byte === 10) {
          if (cursor >= STOP_LINE.length) seen = true;
          cursor = 0;
        } else if (cursor >= 0) {
          const expected = cursor === STOP_LINE.length ? 13 : STOP_LINE.charCodeAt(cursor);
          cursor = byte === expected ? cursor + 1 : -1;
        }
      }
    },
    sawStop: () => seen,
  };
}

/** Explicit stop intent takes priority. A lost Windows pipe is a detach. */
export function stdinEofIsQuitCommand(
  platform: NodeJS.Platform,
  detachArmedNow: boolean,
  intent: DaemonQuitIntent = 'none',
  stopLineSeen?: boolean,
): boolean {
  if (intent === 'stop') return true;
  // Pipe readers supply the actual command. An explicit detach decision
  // alone is sufficient for callers that have already classified the EOF.
  return platform === 'win32' && (stopLineSeen ?? !detachArmedNow);
}

/** stdin EOF 后 daemon 是否留守（false = 走优雅停机）。
 * 留守判据 = daemonStayReasons 非空（老三信号任一在忙，或 background+armed）。
 * 拿不到空闲快照也按不留守处理，与「无快照随壳退出」的既有口径一致。 */
export function shouldStayResidentAfterShellExit(
  _platform: NodeJS.Platform,
  snapshot: DaemonIdleSnapshot | undefined,
  eofIsQuitCommand = false,
  intent: DaemonQuitIntent = 'none',
): boolean {
  if (eofIsQuitCommand) return false;
  if (snapshot === undefined) return false;
  return staysForShellExit(snapshot, intent);
}

/**
 * 把壳断开后的去留判定变成可重复调用的事件钩子。
 *
 * 壳可能先于 run 终态退出：第一次检查只能决定“留守”，之后每个 idle
 * transition 都要再检查一次，否则 daemon 会永久持有 pid 锁和数据库。
 */
export function createDaemonExitRechecker(input: {
  platform: NodeJS.Platform;
  getSnapshot: () => DaemonIdleSnapshot | undefined;
  shutdown: () => void | Promise<void>;
  /** The original pipe cannot be restored by a new Windows shell. */
  rendererStreams?: Iterable<{ destroyed: boolean; once(event: 'close', listener: () => void): unknown }>;
  stdinEofIsQuitCommand?: () => boolean;
  /** 声明的退出意图（quit-intent stop 路由 / 进程内 setter 写入）；缺省 none = 既有行为。 */
  getQuitIntent?: () => DaemonQuitIntent;
}): DaemonExitRechecker {
  let shellPipeAttached = true;
  let shutdownStarted = false;
  const eofIsQuitCommand = input.stdinEofIsQuitCommand ?? (() => false);

  // Cold attach cannot restore stdin. On Windows, wait for the new renderer
  // stream to close before exiting idle. Exclude connections present at EOF.
  const streams = input.platform === 'win32' ? input.rendererStreams : undefined;
  const oldStreams = new WeakSet<object>();
  const watched = new WeakSet<object>();
  const hasReconnectedRenderer = (): boolean => {
    for (const stream of streams ?? []) {
      if (oldStreams.has(stream) || stream.destroyed) continue;
      if (!watched.has(stream)) {
        watched.add(stream);
        stream.once('close', () => setImmediate(recheck));
      }
      return true;
    }
    return false;
  };

  const recheck = (): boolean => {
    if (shellPipeAttached || shutdownStarted) return false;
    const snapshot = input.getSnapshot();
    const intent = input.getQuitIntent?.() ?? 'none';
    // stop 在这里单独成条（与 stdinEofIsQuitCommand 同一语义）：壳明说「停止并退出」，
    // EOF 就是停机指令，不依赖调用方的 eof 闭包有没有把意图带进去。
    const shouldExit = intent === 'stop'
      || eofIsQuitCommand()
      || snapshot === undefined
      || (!staysForShellExit(snapshot, intent)
        && !hasReconnectedRenderer());
    if (!shouldExit) return false;
    shutdownStarted = true;
    void input.shutdown();
    return true;
  };

  return {
    onShellPipeClosed: () => {
      if (shellPipeAttached) for (const stream of streams ?? []) oldStreams.add(stream);
      shellPipeAttached = false;
      return recheck();
    },
    recheck,
  };
}
