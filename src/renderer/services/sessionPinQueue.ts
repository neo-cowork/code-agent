// ============================================================================
// sessionPinQueue - 会话资料库 pin 写入串行队列与发送前屏障
// ============================================================================
//
// 解决两类丢引用竞态：
// 1. 用户在 @ 面板选中资料库条目后立即发送（如 Enter 选中再 Enter 发送），
//    ensurePinned 的异步 getPin → setPin 尚未落库就发出了 /api/run；
// 2. 新建会话尚在进行中（getPendingSessionCreate 非空）时选中资料库条目，
//    pin 落到旧会话或来不及随首条消息进入新会话。
// ============================================================================

const inFlightBySession = new Map<string, Promise<void>>();
const pendingCreateTasks = new Set<Promise<void>>();

export function enqueueSessionPinTask<T>(
  sessionId: string,
  task: () => Promise<T>,
): Promise<T> {
  const prev = inFlightBySession.get(sessionId);
  // 空闲时同步启动 task()，避免额外 microtask 改变既有单测时序
  const run = prev ? prev.then(() => task()) : task();
  const tracked = run.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    if (inFlightBySession.get(sessionId) === tracked) {
      inFlightBySession.delete(sessionId);
    }
  });
  inFlightBySession.set(sessionId, tracked);
  return run;
}

export function trackPendingCreatePin(promise: Promise<unknown>): void {
  const tracked = promise.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    pendingCreateTasks.delete(tracked);
  });
  pendingCreateTasks.add(tracked);
}

// 无待落库的 pin 时返回 null，调用方据此跳过 await，避免发送路径平白多让出一个微任务
export function flushPendingSessionPins(sessionId: string | null | undefined): Promise<void> | null {
  if (pendingCreateTasks.size === 0 && (!sessionId || !inFlightBySession.has(sessionId))) {
    return null;
  }
  return (async () => {
    while (pendingCreateTasks.size > 0) {
      await Promise.all([...pendingCreateTasks]);
    }
    if (!sessionId) return;
    for (;;) {
      const current = inFlightBySession.get(sessionId);
      if (!current) break;
      await current;
    }
  })();
}

export function resolveLibraryPinErrorMessage(
  error: unknown,
  copy: { pinFailed: string; pinFileUnreadable: string },
): string {
  if (error instanceof Error && error.message.includes('LIBRARY_FILE_UNREADABLE')) {
    return copy.pinFileUnreadable;
  }
  return copy.pinFailed;
}
