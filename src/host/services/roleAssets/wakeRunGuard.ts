import { createLogger } from '../infra/logger';
import { stallClockHeld } from '../../agent/stallObserver';
import { takeUnattendedApprovalDenials } from '../../agent/unattendedApprovalTerminal';
import { ROLE_PROACTIVITY } from '../../../shared/constants';
import type { RoleWakeResult, RoleWakeTrigger } from '../../../shared/contract/roleAssets';
import { ROLE_WAKE_GOAL_PAUSED_PREFIX } from '../../../shared/utils/cronFailureClassification';

// ============================================================================
// Wake Run Guard — 无人值守醒来的两道保险（D3：goal run 挂死不再无限等待）
// ============================================================================
//
// 醒来（含 advance goal run）没有人在场：run 一旦停住——模型空转触发 anti_spin
// 暂停（conversationRuntime pause 后无人 resume），或底层链路卡死——没有任何
// 交互方会把它救回来，cron 执行行就会停在 running 直到被杀。这里各上一道闸：
//   - withWakeRunTimeout：墙钟超时。超时取消底层 run 并抛可区分错误（cron 记 failed）
//   - withGoalPauseAbort：观察到 goal_iteration 落到 paused 时取消 run、按 aborted 收尾
// 交互式 goal 的暂停/恢复（用户在场时的 pause/resume）不受影响：本文件只被
// 无人值守醒来链路（roleProactivity）使用。

const logger = createLogger('RoleProactivity');

/** 超时可以命中的两个阶段（warn 与错误文本都要写清是哪一段挂了） */
type WakeRunPhase = 'wake-run' | 'advance-goal-run';

export interface WakeRunTimeoutOptions {
  roleId: string;
  sessionId: string;
  phase: WakeRunPhase;
  /** 墙钟超时；生产传 ROLE_PROACTIVITY.WAKE_TIMEOUT_MS（测试可注入短超时） */
  timeoutMs: number;
  /** 超时后取消底层 run（orchestrator.cancel / agentLoop.cancel，按活动路径给） */
  cancel: () => Promise<void> | void;
  /** 可选：run 返回后等事件收口链排空再释放醒来标记（orchestrator 不 await onEvent）；有上限，不会泄漏标记。 */
  settled?: () => Promise<void>;
}

/** 正在跑的醒来 run（按会话计数）：醒来会话保留后用户再追问，那一轮不属于醒来，不能被屏蔽。 */
const activeWakeRuns = new Map<string, number>();

/** 该会话此刻是否正跑着一次角色醒来 run（醒来收尾通知由 notifyRoleWakeOutput 负责，通用完成通知让位）。 */
export function isRoleWakeRunActive(sessionId: string): boolean {
  return (activeWakeRuns.get(sessionId) ?? 0) > 0;
}

/**
 * 给无人值守 run 套墙钟超时。超时时：warn 原因 → 取消底层 run → 抛
 * `Role wake timed out after <N>ms (<phase>)`（cron 执行记录据此标 failed）。
 * run 自身的失败原样上抛；取消后底层 run 的迟到拒绝被吞掉，不能变成 unhandled。
 */
export async function withWakeRunTimeout<T>(run: () => Promise<T>, options: WakeRunTimeoutOptions): Promise<T> {
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  activeWakeRuns.set(options.sessionId, (activeWakeRuns.get(options.sessionId) ?? 0) + 1);
  let remainingMs = options.timeoutMs;
  let lastTick = Date.now();
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      const now = Date.now();
      if (!stallClockHeld(options.sessionId)) remainingMs -= now - lastTick;
      lastTick = now;
      if (remainingMs > 0) return;
      timedOut = true;
      reject(new Error(
        `Role wake timed out after ${options.timeoutMs}ms (${options.phase}, role=${options.roleId}, session=${options.sessionId})`,
      ));
    }, Math.min(options.timeoutMs, ROLE_PROACTIVITY.WAKE_PAUSE_POLL_MS));
  });
  const runPromise = Promise.resolve().then(run);
  try {
    return await Promise.race([runPromise, timeoutPromise]);
  } catch (error) {
    if (!timedOut) throw error;
    logger.warn('Role wake run timed out, cancelling underlying run', {
      roleId: options.roleId,
      sessionId: options.sessionId,
      phase: options.phase,
      timeoutMs: options.timeoutMs,
    });
    await Promise.resolve(options.cancel()).catch(() => undefined);
    void runPromise.catch(() => {});
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    if (options.settled) {
      let settleTimer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.resolve().then(options.settled).catch(() => undefined),
        new Promise<void>((resolve) => { settleTimer = setTimeout(resolve, ROLE_PROACTIVITY.WAKE_EVENT_SETTLE_MAX_MS); }),
      ]);
      clearTimeout(settleTimer);
    }
    const left = (activeWakeRuns.get(options.sessionId) ?? 1) - 1;
    if (left > 0) activeWakeRuns.set(options.sessionId, left);
    else activeWakeRuns.delete(options.sessionId);
  }
}

/** goal 暂停观察结果（orchestrator 路径读落库事件，headless 路径读 onEvent 闭包旗标） */
export interface GoalPauseObservation {
  paused: boolean;
  pauseReason?: string;
}

export interface GoalPauseAbortOptions {
  roleId: string;
  sessionId: string;
  /** 轮询间隔（ms）：立即首查一次，之后按间隔查 */
  pollIntervalMs: number;
  observePause: () => Promise<GoalPauseObservation> | GoalPauseObservation;
  cancel: () => Promise<void> | void;
}

/**
 * 无人值守 goal run 的暂停闸：观察到 goal_iteration 落到 paused（如 anti_spin）
 * 时不再等待——取消底层 run、返回暂停观察结果，由调用方按 aborted 收尾。
 * 醒来会话没有用户，paused 的 goal 永远不会被恢复，等下去就是挂死。
 */
export async function withGoalPauseAbort(
  run: () => Promise<unknown>,
  options: GoalPauseAbortOptions,
): Promise<GoalPauseObservation | undefined> {
  let timer: ReturnType<typeof setInterval> | undefined;
  const pausePromise = new Promise<GoalPauseObservation>((resolve) => {
    const poll = async () => {
      try {
        const state = await options.observePause();
        if (state.paused) resolve(state);
      } catch {
        // 观察失败（如事件服务暂不可用）只跳过本轮，不中止轮询
      }
    };
    void poll(); // 立即首查：暂停已发生时零延迟命中
    timer = setInterval(() => { void poll(); }, options.pollIntervalMs);
  });
  const runPromise = run();
  try {
    const pause = await Promise.race([runPromise.then(() => undefined), pausePromise]);
    if (pause) {
      logger.warn('Role wake goal run paused while unattended, aborting instead of waiting', {
        roleId: options.roleId,
        sessionId: options.sessionId,
        pauseReason: pause.pauseReason,
      });
      await Promise.resolve(options.cancel()).catch(() => undefined);
    }
    return pause;
  } finally {
    if (timer) clearInterval(timer);
  }
}

export function abortedWakeGoal(pause: GoalPauseObservation): Pick<RoleWakeResult, 'advanceGoalStatus' | 'advanceGoalPauseReason'> {
  return {
    advanceGoalStatus: 'aborted',
    ...(pause.pauseReason === 'anti_spin' ? { advanceGoalPauseReason: 'anti_spin' } : {}),
  };
}

export function requireUnpausedWakeResult(result: RoleWakeResult): RoleWakeResult {
  if (result.advanceGoalPauseReason) {
    throw Object.assign(new Error(`${ROLE_WAKE_GOAL_PAUSED_PREFIX}${result.advanceGoalPauseReason}`), {
      cronSessionId: result.sessionId,
    });
  }
  return result;
}

/**
 * 执行一次醒来 run 后取出并清空该会话的无人值守审批拒绝记录（异常路径同样清空防 map 泄漏）。
 * 只要本次醒来发生过无人值守审批超时降级拒绝，就返回 true 并记一条 info 日志，
 * 由 wakeRole 跳过 advance 推断与后续 goal run 发起，让本次醒来和 cron 执行行正常落终态。
 */
export async function runWakeWithDenialCheck(
  sessionId: string,
  meta: { roleId: string; trigger: RoleWakeTrigger },
  run: () => Promise<void>,
): Promise<boolean> {
  try {
    await run();
  } catch (error) {
    takeUnattendedApprovalDenials(sessionId);
    throw error;
  }
  const denials = takeUnattendedApprovalDenials(sessionId);
  if (denials.length === 0) return false;
  logger.info('Wake advance suppressed after unattended approval denial', {
    roleId: meta.roleId,
    trigger: meta.trigger,
    sessionId,
    denialCount: denials.length,
  });
  return true;
}

/**
 * orchestrator 路径的暂停观察：读该会话落库的 goal_iteration 事件，
 * 最后一条的 goalStatus 为 paused 即视为暂停（带 pauseReason，如 anti_spin）。
 * 读不到 / 读失败按未暂停处理（不因观察面故障误杀 run）。
 */
export async function observeGoalPauseFromEvents(sessionId: string): Promise<GoalPauseObservation> {
  try {
    const { getSessionEventService } = await import('../../session/sessionEventService');
    const events = getSessionEventService().getEventsByType(sessionId, 'goal_iteration');
    const data = events[events.length - 1]?.eventData as { goalStatus?: string; pauseReason?: string } | undefined;
    return data?.goalStatus === 'paused'
      ? { paused: true, pauseReason: data.pauseReason }
      : { paused: false };
  } catch {
    return { paused: false };
  }
}
