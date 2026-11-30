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

import { toast } from '../hooks/useToast';
import { createLogger } from '../utils/logger';

const logger = createLogger('SessionPinQueue');

// pin 屏障的等待上限：略长于发送路径自己的 15 秒超时回滚（那条路径先触发并放弃发送）；
// 没有超时回滚的发送（目标发送）靠它放行，不让屏障无限挂住
const PIN_FLUSH_MAX_WAIT_MS = 20_000;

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
  const settle = (async () => {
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
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capped = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      logger.warn('Pin flush exceeded max wait, releasing send barrier', { sessionId, maxWaitMs: PIN_FLUSH_MAX_WAIT_MS });
      resolve();
    }, PIN_FLUSH_MAX_WAIT_MS);
  });
  return Promise.race([settle, capped]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 引用资料读不到时给「改用上传」动作，其余失败给通用提示。 */
export function showLibraryPinError(
  error: unknown,
  copy: { pinFailed: string; pinFileUnreadable: string; pinFileUnreadableAction: string },
  requestUpload: () => void,
): void {
  if (error instanceof Error && error.message.includes('LIBRARY_FILE_UNREADABLE')) {
    toast.error(copy.pinFileUnreadable, { label: copy.pinFileUnreadableAction, onClick: requestUpload });
    return;
  }
  toast.error(copy.pinFailed);
}
