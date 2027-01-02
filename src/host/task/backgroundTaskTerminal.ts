// ============================================================================
// BackgroundTaskTerminal - run 终态对后台条目的收线（N-RUNINPUT-TOBACKGROUND-OPTION rework）
// ============================================================================
// 2026-10-11 无槽验收：后台任务撞 max-step 上限结束后，面板/侧栏 spinner 永不收线
// （12/22 分钟不落，reload 后依旧）——task_complete 只在收尾文本路径发，失败/取消/
// 中断/撞顶轮没有它。agent_complete / agent_cancelled 是 runFinalizer 对**每种**终态
// 都恰好发一次的锚事件；到点仍是 running 的后台条目 = 没被 task_complete 收口的终态，
// 在这里收线。从 TaskManager 抽出独立模块也是 effective-line 硬限所迫（该文件贴
// 1000 行门）。
// 2026-10-14 r4：只从显式终态信号分类，不再拿「缺信号」猜结局——research/auto-agent
// 成功轮只发 agent_complete（无 task_complete 无 error），旧表把它猜成「已停止」；
// 中段可恢复 error（terminal:false / warning 级）不再单独决定失败。判据与
// createTerminalEventTracker（durableRunTerminal）同形：isTerminalAgentError。

import { recordCronCutShort, recordCronNotDone } from './cronTerminalVerdict';
import { readStoredBrowserTakeoverTaskHandoff } from '../services/commandCenter/browserTakeoverTaskHandoff';
import { RUN_ERROR_CODE_MAX_ITERATIONS } from '../../shared/constants';
import { HostReasonCode, type AgentEvent } from '../../shared/contract';
import type { SessionStatus } from '../../shared/contract/session';
import { IPC_CHANNELS } from '../../shared/ipc';
import { isTerminalAgentError } from '../../shared/utils/agentErrorClassification';
import { backgroundChildCompletionOwned, backgroundParentOwnsChildNotice, hasInFlightBackgroundChildren, isCompletedTaskReport, parallelWakeOutcome, recordForegroundPrimaryRunTerminal, settleOrHoldBackgroundRun } from '../session/backgroundSettlementHold';
import type { BackgroundRunSettlementInput } from '../session/backgroundRunSettlement';
import { formatSessionTaskDeliveryFailure, formatSessionTaskOutcomeNotDone, formatSessionTaskUserDenied } from '../../shared/constants/sessionCommandCenter';
import { resolveSessionTaskResultLocale } from '../services/commandCenter/sessionTaskResultLocale';
import { hasApprovedRmSettlementTargets, takeApprovedRmLeftovers } from '../session/approvedRmSettlementTargets';
import { getBackgroundTaskManager } from '../session/backgroundTaskManager';
import { broadcastToRenderer } from '../platform';
import { getSessionManager, notificationService } from '../services';
import { isStoredRunDelegateHandoff, resolveStoredRunTerminalConclusion, type RunTerminalConclusion } from './runTerminalConclusion';
import { isRoleWakeRunActive } from '../services/roleAssets/wakeRunGuard';
import { createLogger } from '../services/infra/logger';
import { isUserInitiatedCompletion } from '../services/infra/notificationBudget';
import { getBackgroundSubagentRegistry } from '../agent/backgroundSubagentRegistry';
import { backgroundWakeForSession, didBackgroundCompletionWakeFail, isBackgroundCompletionWake } from './backgroundCompletionWakeScope';
import { withholdHelperCompletionNotice } from './backgroundWakeCompletionNotice';

const logger = createLogger('BackgroundTaskTerminal');

/** run 级终态 error 事件的记账（message 展示用、code 优先给 renderer 翻译）。 */
export interface BackgroundRunErrorRecord {
  message?: string;
  code?: string;
  goalAbortCode?: typeof RUN_ERROR_CODE_MAX_ITERATIONS;
  goalAbortOnly?: boolean;
  hadApprovedRmTargets?: boolean;
}

/**
 * task_complete 的收口（从 TaskManager.persistEventToSession 抽出）：
 * 后台会话 → markCompleted（force 完成通知在 markCompleted 内）；前台保持原普通通知。
 * 子代理的 task_complete（eventKey ≠ sessionId）不触发后台收口。
 */
export async function settleBackgroundOnTaskComplete(
  sessionId: string,
  eventKey: string,
  data: { summary?: string; duration?: number; toolsUsed?: string[]; subTaskName?: string },
  isPrimaryRunActive?: () => boolean,
  runId?: string,
  error?: BackgroundRunErrorRecord,
): Promise<void> {
  const isSubTask = eventKey !== sessionId;
  // The wake measures only the report turn. The completed job also includes the helper's work.
  const duration = !isSubTask && !isBackgroundCompletionWake(sessionId) ? data.duration : undefined;
  const group = isSubTask ? undefined : parallelWakeOutcome(sessionId);
  if (group?.deferNotice) return;
  const wakeFailed = !isSubTask && (group?.failed || didBackgroundCompletionWakeFail(sessionId));
  const backgroundManager = getBackgroundTaskManager();
  if (!isSubTask && backgroundManager.isInBackground(sessionId)) {
    if (error?.goalAbortCode
      || error?.code === RUN_ERROR_CODE_MAX_ITERATIONS
      || error?.hadApprovedRmTargets
      || hasApprovedRmSettlementTargets(sessionId, runId)) return;
    const browserTakeoverServiceKey = await readStoredBrowserTakeoverTaskHandoff(sessionId);
    const outcome: BackgroundRunSettlementInput = browserTakeoverServiceKey
      ? { status: 'completed', browserTakeoverServiceKey }
      : wakeFailed ? { status: 'error', errorMessage: group?.failureSummary } : { status: 'completed', browserTakeoverServiceKey };
    await settleOrHoldBackgroundRun(backgroundManager, sessionId, runId, outcome, { summary: data.summary, duration });
    return;
  }
  if (isSubTask && (hasApprovedRmSettlementTargets(sessionId, eventKey) || backgroundParentOwnsChildNotice(sessionId, eventKey))) return;
  if (isSubTask && isPrimaryRunActive?.()) {
    logger.info('sub-task completion banner skipped: primary run active', { sessionId, eventKey });
    return;
  }
  // A parent wake reports this helper: its banner waits for that report, and the wake's
  // settlement sends the fallback if no task notice reaches the session first.
  const admittedChild = isSubTask && backgroundChildCompletionOwned(sessionId, eventKey);
  if (admittedChild || (isSubTask && getBackgroundSubagentRegistry().withholdCompletionNotice(sessionId, eventKey))) {
    if (admittedChild) withholdHelperCompletionNotice(sessionId, eventKey);
    logger.info('sub-task completion banner deferred to parent wake', { sessionId, eventKey });
    return;
  }
  if (!wakeFailed && hasInFlightBackgroundChildren(sessionId)) {
    logger.info('Completion banner skipped: background tasks still running', { sessionId, eventKey, isSubTask });
    return;
  }
  // A report-only wake runs on the parent session, but owns the helpers' notices.
  const helpers = !isSubTask && !wakeFailed ? backgroundWakeForSession(sessionId)?.helpers : undefined;
  if (helpers?.length) {
    for (const helper of helpers) {
      await notifyForegroundTaskComplete(sessionId, {
        subTask: true, subTaskId: helper.id, subTaskName: helper.name, toolsUsed: data.toolsUsed,
        summary: data.summary,
      });
    }
    return;
  }
  const child = isSubTask && !data.subTaskName ? getBackgroundSubagentRegistry().getStatus(eventKey) : undefined;
  const registryName = child?.sessionId === sessionId ? child.displayName ?? child.title : undefined;
  await notifyForegroundTaskComplete(sessionId, {
    ...(isSubTask ? { subTask: true, subTaskId: eventKey, subTaskName: data.subTaskName ?? registryName } : {}),
    summary: group?.failureSummary ?? data.summary,
    duration,
    toolsUsed: data.toolsUsed,
    ...(wakeFailed ? { succeeded: false } : {}),
  });
}

export async function notifyForegroundTaskComplete(
  sessionId: string,
  data: {
    summary?: string;
    duration?: number;
    toolsUsed?: string[];
    succeeded?: boolean;
    subTask?: boolean;
    subTaskId?: string;
    subTaskName?: string;
    fromWake?: boolean;
    ignoreChildIds?: ReadonlySet<string>;
  },
): Promise<void> {
  // A running role wake publishes its own summary; do not spend its notice budget here.
  if (isRoleWakeRunActive(sessionId)) {
    logger.info('Foreground completion notice skipped', { sessionId, reason: 'role-wake-active' });
    return;
  }
  if (data.succeeded !== false && hasInFlightBackgroundChildren(sessionId, data.ignoreChildIds)) {
    logger.info('Foreground completion notice skipped', { sessionId, reason: 'background-tasks-active' });
    return;
  }
  if (data.succeeded !== false && !data.subTask && !data.fromWake && await isStoredRunDelegateHandoff(sessionId)) {
    logger.info('Foreground completion notice skipped', { sessionId, reason: 'delegate-handoff' });
    return;
  }
  const session = await getSessionManager().getSession(sessionId);
  if (!session) {
    logger.info('Foreground completion notice skipped', { sessionId, reason: 'session-missing' });
    return;
  }
  // #5168: eligibility follows the main result. A report wake still represents its helpers.
  const userInitiated = !data.subTask && isUserInitiatedCompletion(session.origin);
  notificationService.notifyTaskComplete({
    sessionId: session.id,
    sessionTitle: session.title,
    ...(data.subTaskName ? { subTaskName: data.subTaskName } : {}),
    summary: data.summary,
    ...(data.duration !== undefined ? { duration: data.duration } : {}),
    toolsUsed: data.toolsUsed || [],
    ...(data.succeeded !== undefined ? { succeeded: data.succeeded } : {}),
  }, { userInitiated });
  const wake = backgroundWakeForSession(sessionId);
  if (wake?.taskId && data.succeeded === false) wake.failureNotified = true;
  logger.info('Foreground completion notice processed', { sessionId, userInitiated, ...(data.subTask ? { subTask: true, subTaskId: data.subTaskId } : {}) });
}

/**
 * run 级终态 error 事件记账（error 事件到达时调用；agent_complete 收线时消费）。
 * 只记终态 error（isTerminalAgentError）：中段可恢复 error（terminal:false / warning
 * 级，run 会继续）不进账——进了就会在 agent_complete 收线时把成功轮误报成失败（r4）。
 */
export function trackBackgroundRunTerminalError(
  errors: Map<string, BackgroundRunErrorRecord>,
  sessionId: string,
  data: AgentEvent['data'],
  runId?: string,
): void {
  if (!data || typeof data !== 'object' || !isTerminalAgentError(data)) return;
  const { message, code } = data as { message?: unknown; code?: unknown };
  const previous = errors.get(sessionId);
  errors.set(sessionId, {
    ...previous,
    goalAbortOnly: false,
    message: typeof message === 'string' ? message : undefined,
    code: typeof code === 'string' ? code : undefined,
    hadApprovedRmTargets: Boolean(previous?.hadApprovedRmTargets) || hasApprovedRmSettlementTargets(sessionId, runId),
  });
}

export function trackBackgroundRunGoalAbort(
  errors: Map<string, BackgroundRunErrorRecord>,
  sessionId: string,
  data: Extract<AgentEvent, { type: 'goal_complete' }>['data'],
): void {
  if (data.status !== 'aborted' || typeof data.reason !== 'object' || data.reason.code !== HostReasonCode.GoalAbortTurnLimit) return;
  const previous = errors.get(sessionId);
  errors.set(sessionId, {
    ...previous,
    goalAbortCode: RUN_ERROR_CODE_MAX_ITERATIONS,
    goalAbortOnly: previous === undefined || previous.goalAbortOnly === true,
  });
}

/**
 * agent_complete / agent_cancelled 的收线，决策表与 web 直连轮（agent.ts 的
 * finalStatus = runCancelled ? interrupted : hadTerminalError ? error : completed）
 * 同一份分类，优先级也一致：
 * 1. agent_cancelled（用户取消压过一切，含此前有终态 error 记账的场合——r2）；
 * 2. 有终态 error 记账（isTerminalAgentError 筛过）→ markFailed（失败/撞顶）；
 * 3. 其余 agent_complete（有无 task_complete、有无中段可恢复 error 均不论）→
 *    markCompleted，成功通知由 markCompleted 内发（research/auto-agent 成功形状，r4）。
 * 已被 task_complete 收过的条目被 running-guard 挡住，天然幂等。
 */
export function formatRunTerminalConclusionFailure(conclusion: RunTerminalConclusion): string | undefined {
  const locale = resolveSessionTaskResultLocale();
  if (conclusion.detail === 'user_denied') return formatSessionTaskUserDenied(locale);
  return formatSessionTaskDeliveryFailure(conclusion.detail, locale)
    ?? formatSessionTaskOutcomeNotDone(locale, 'failed');
}

/**
 * A wake only reports a task that has already ended, so the task's result decides the session status.
 * When the task completed, a report turn that hit a model error or said nothing leaves its own note in
 * the chat and does not turn the delivered work into a failure. Any other verdict stands, and so does
 * one where the task or a parallel sibling failed or requested files are still missing. The line in which
 * the host names those files is not a report, so it does not turn an empty one into a success. A primary
 * run (it has a run id) owns its own result even when it starts inside the wake's async scope.
 */
function taskResultOverReportFailure(sessionId: string, runId: string | undefined, conclusion: RunTerminalConclusion): RunTerminalConclusion {
  if (runId) return conclusion;
  const wake = backgroundWakeForSession(sessionId);
  if (conclusion.status === 'completed' && wake?.onlyHostWarned && wake.undelivered?.length) return { status: 'error', code: 'no_output' };
  if (conclusion.code !== 'model_error' && conclusion.code !== 'no_output') return conclusion;
  if (!wake || wake.undelivered?.length || !isCompletedTaskReport(sessionId)) return conclusion;
  logger.info('Report turn failed after its task completed; the task result decides the status', {
    sessionId, taskId: wake.taskId, code: conclusion.code,
  });
  return { status: 'completed' };
}

export interface BackgroundRunTerminalCloseResult {
  settlementInput: BackgroundRunSettlementInput;
  inBackground: boolean;
  hasUnfinishedDelegates?: boolean;
}

export async function closeBackgroundRunAtTerminal(
  sessionId: string,
  eventType: 'agent_complete' | 'agent_cancelled',
  errors: Map<string, BackgroundRunErrorRecord>,
  runId?: string,
  options: { settlementInput?: BackgroundRunSettlementInput } = {},
): Promise<BackgroundRunTerminalCloseResult> {
  const runError = errors.get(sessionId);
  errors.delete(sessionId);
  const backgroundManager = getBackgroundTaskManager();
  let settlementInput = options.settlementInput;
  if (!settlementInput) {
    const isBackground = backgroundManager.isInBackground(sessionId) && backgroundManager.isTaskRunning(sessionId);
    // take(check=false) still deletes the record. Snapshot before that so an error
    // path cannot turn an approved-rm exit into a browser handoff.
    const approvedRmOnError = Boolean(runError)
      && (Boolean(runError?.hadApprovedRmTargets) || hasApprovedRmSettlementTargets(sessionId, runId));
    const leftovers = takeApprovedRmLeftovers(sessionId, runId, 'desktop',
      isBackground && eventType === 'agent_complete' && !runError);
    const conclusion = eventType === 'agent_complete' && !runError
      ? taskResultOverReportFailure(sessionId, runId, await resolveStoredRunTerminalConclusion(sessionId, runId, 'closeBackgroundRunAtTerminal'))
      : { status: 'completed' as const };
    const conclusionError = conclusion.status === 'error'
      ? { status: 'error' as const, errorMessage: parallelWakeOutcome(sessionId)?.failureSummary ?? formatRunTerminalConclusionFailure(conclusion), ...leftovers }
      : undefined;
    settlementInput = eventType === 'agent_cancelled'
      ? { status: 'interrupted' as const }
      : runError
        ? { status: 'error' as const, errorMessage: runError.message, errorCode: runError.goalAbortCode ?? runError.code }
        : conclusionError ?? { status: 'completed' as const, ...leftovers };
    const blocksBrowserTakeover = Boolean(runError?.goalAbortCode)
      || runError?.code === RUN_ERROR_CODE_MAX_ITERATIONS
      || approvedRmOnError
      || Boolean(settlementInput.leftoverPaths?.length);
    if (isBackground && eventType === 'agent_complete' && !blocksBrowserTakeover) {
      const serviceKey = await readStoredBrowserTakeoverTaskHandoff(sessionId);
      if (serviceKey) settlementInput = { status: 'completed', browserTakeoverServiceKey: serviceKey };
    }
  }
  if (!backgroundManager.isInBackground(sessionId)) {
    const hasUnfinishedDelegates = recordForegroundPrimaryRunTerminal(sessionId, runId, settlementInput);
    return { settlementInput, inBackground: false, hasUnfinishedDelegates };
  }
  // 终态卡片常驻列表直到用户清除：到点已不是 running 的卡片不归这一轮，settleOrHold 会被
  // running-guard 挡下（not_running），这一轮按前台轮回报，调用方照常发前台完成通知。
  const ownsRunningRow = backgroundManager.isTaskRunning(sessionId);
  await settleOrHoldBackgroundRun(backgroundManager, sessionId, runId, settlementInput);
  if (ownsRunningRow) return { settlementInput, inBackground: true };
  return {
    settlementInput,
    inBackground: false,
    hasUnfinishedDelegates: recordForegroundPrimaryRunTerminal(sessionId, runId, settlementInput),
  };
}

/**
 * 主跑（cron/heartbeat/通道/CLI 等 orchestrator 驱动轮）终态的 session 状态收口。
 *
 * 缺口形状（N-SIDEBAR-CRON-RUN-STATUS-STALE / FB-510）：带终态的 session:updated 广播
 * 此前只有 web 直连轮一个出口（/api/run → AgentRunController.updateSessionStatus）；orchestrator
 * 驱动的自动化轮收尾只发 agent_complete（事件流），session 终态既不落库也不广播——已打开的
 * 运行会话视图与侧栏 spinner 停在运行态，只能换会话再切回来（重读库）才对账。这里在 agent
 * 终态锚点上补齐同一份终态分类（决策表与 closeBackgroundRunAtTerminal / agent.ts finalStatus
 * 一致），持久化后走全局广播；renderer 侧由既有 SESSION_UPDATED 终态消费链清运行态 +
 * terminalStatusReconcile 宽限重灌把 DB 终稿拉回页面。手动会话不走 orchestrator（/api/run
 * 链路自带广播），行为不变。
 *
 * 与 closeBackgroundRunAtTerminal 的顺序约定：本函数只读 error 记账不消费，必须先于
 * closeBackgroundRunAtTerminal 调用（后者 delete 账目），失败轮才能分类成 error 而非 completed。
 */
export async function settlePrimaryRunSessionStatus(
  sessionId: string,
  eventType: 'agent_complete' | 'agent_cancelled',
  errors: Map<string, BackgroundRunErrorRecord>,
  runId?: string,
): Promise<void> {
  const runError = errors.get(sessionId);
  const conclusion = eventType === 'agent_complete' && !runError
    ? taskResultOverReportFailure(sessionId, runId, await resolveStoredRunTerminalConclusion(sessionId, runId))
    : { status: 'completed' as const };
  const group = parallelWakeOutcome(sessionId);
  const status: SessionStatus = eventType === 'agent_cancelled'
    ? 'interrupted'
    : group?.pending ? 'running'
    : group?.failed || (runError && !runError.goalAbortOnly) || conclusion.status === 'error' ? 'error' : 'completed';
  group?.setPendingStatus(status === 'running'
    ? failed => writeSessionStatus(sessionId, failed ? 'error' : 'completed')
    : undefined);
  await writeSessionStatus(sessionId, status);
  if (conclusion.status === 'error' && status === 'error' && conclusion.code === 'cron_not_done') recordCronNotDone(sessionId);
  if (status === 'interrupted' || status === 'error') recordCronCutShort(sessionId, status);
}

async function writeSessionStatus(sessionId: string, status: SessionStatus): Promise<void> {
  const updatedAt = Date.now();
  try {
    await getSessionManager().updateSession(sessionId, { status, updatedAt });
    broadcastToRenderer(IPC_CHANNELS.SESSION_UPDATED, { sessionId, updates: { status, updatedAt } });
    broadcastToRenderer(IPC_CHANNELS.SESSION_LIST_UPDATED, undefined);
  } catch (error) {
    // 与 AgentRunController.updateSessionStatus 同口径：落库失败只留痕不广播，
    // 避免 renderer 状态与 DB 分叉（重载后反而回退）。
    logger.warn('[BackgroundTaskTerminal] Failed to settle primary run terminal session status', {
      sessionId,
      status,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * run promise 整体 reject（事件流没来得及收线的失败，如起跑前异常）的兜底收线：
 * 决策表第 2 条的「或 run promise rejected」腿。markFailed 自带 running-guard，
 * 与事件流收线互为幂等；用户取消在调用方（两个 run 入口的 catch）更早的取消分支
 * 返回，不会走到这里。
 */
export async function settleBackgroundRunOnRejection(
  sessionId: string,
  errorMessage: string,
  runId: string,
  coordination?: {
    awaitPendingTerminal?: () => Promise<void>;
    readRunError?: () => BackgroundRunErrorRecord | undefined;
  },
): Promise<void> {
  // onEvent 不被 await。先等已经发出的终态收口，否则这里会先把仍在跑的行写成失败，
  // 后到的接管收口被 running-guard 挡掉。快照要在等待前留下：收口会删掉错误账和已批删除记录。
  const approvedRmBefore = hasApprovedRmSettlementTargets(sessionId, runId);
  const earlyError = coordination?.readRunError?.();
  await coordination?.awaitPendingTerminal?.();
  const backgroundManager = getBackgroundTaskManager();
  if (!backgroundManager.isInBackground(sessionId) || !backgroundManager.isTaskRunning(sessionId)) return;
  const runError = coordination?.readRunError?.() ?? earlyError;
  const blocksBrowserTakeover = Boolean(runError?.goalAbortCode)
    || runError?.code === RUN_ERROR_CODE_MAX_ITERATIONS
    || Boolean(runError?.hadApprovedRmTargets)
    || approvedRmBefore
    || hasApprovedRmSettlementTargets(sessionId, runId);
  if (!blocksBrowserTakeover) {
    const serviceKey = await readStoredBrowserTakeoverTaskHandoff(sessionId);
    if (serviceKey) {
      await settleOrHoldBackgroundRun(backgroundManager, sessionId, runId, {
        status: 'completed',
        browserTakeoverServiceKey: serviceKey,
      });
      return;
    }
  }
  await settleOrHoldBackgroundRun(backgroundManager, sessionId, runId, { status: 'error', errorMessage });
}
