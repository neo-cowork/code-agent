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
// 没有超时回滚的发送（目标发送）靠它放行，不让屏障无限挂住。
// 单条 pin 任务在等待集合里的占位也用同一上限：永不返回的写入到点让位，
// 否则之后每次发送都会再撞上它，排在它后面的写入也永远轮不到。
const PIN_FLUSH_MAX_WAIT_MS = 20_000;

const inFlightBySession = new Map<string, Promise<void>>();
const pendingCreateTasks = new Set<Promise<void>>();

/** 占位到上限被让位时，调用方收到的失败（各调用方都有失败提示，不让它们永远等下去）。 */
const PIN_TASK_TIMEOUT = 'PIN_TASK_TIMEOUT';

/**
 * 任务结束（true）或占位到上限（false，留 warn）都算让位；永不 reject。
 * 计时从调用时（任务真正开始时）算。
 */
function settleWithinMaxWait(
  task: Promise<unknown>,
  kind: 'session-pin' | 'pending-create-pin',
  sessionId: string | null,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const capped = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => {
      logger.warn('Pin task exceeded max wait, evicting it from the send barrier', {
        kind,
        sessionId,
        maxWaitMs: PIN_FLUSH_MAX_WAIT_MS,
      });
      resolve(false);
    }, PIN_FLUSH_MAX_WAIT_MS);
  });
  const done = task.then(
    () => true,
    () => true,
  );
  return Promise.race([done, capped]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function enqueueSessionPinTask<T>(
  sessionId: string,
  task: () => Promise<T>,
): Promise<T> {
  const prev = inFlightBySession.get(sessionId);
  // 空闲时同步启动 task()，避免额外 microtask 改变既有单测时序
  const run = prev ? prev.then(() => task()) : task();
  // 占位计时与 task() 同一时刻开始（排队时等前一条让位后才开始）
  const settled = prev
    ? prev.then(() => settleWithinMaxWait(run, 'session-pin', sessionId))
    : settleWithinMaxWait(run, 'session-pin', sessionId);
  const tracked = settled.then(() => {
    if (inFlightBySession.get(sessionId) === tracked) {
      inFlightBySession.delete(sessionId);
    }
  });
  inFlightBySession.set(sessionId, tracked);
  // 让位时调用方也要拿到结果：草稿移交在建会话里 await 这里，永远等下去会把建会话（进而所有会话的发送）一起挂住
  const evicted = settled.then((finished) => (
    finished ? new Promise<never>(() => {}) : Promise.reject(new Error(PIN_TASK_TIMEOUT))
  ));
  return Promise.race([run, evicted]);
}

export function trackPendingCreatePin(promise: Promise<unknown>): void {
  // 这个集合对所有会话的发送生效，永不返回的那条更不能一直占着
  const tracked = settleWithinMaxWait(promise, 'pending-create-pin', null).then(() => {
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
