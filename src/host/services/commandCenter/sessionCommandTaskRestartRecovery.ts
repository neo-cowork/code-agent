// 指挥台任务的「重启中断」收口。
//
// 指挥台任务只活在内存里，账本只落终态：宿主在任务运行中退出/崩溃，会话里就只剩一句
// 「结果会自动回流」，永远等不到结果也等不到失败。这里用每任务一个小 JSON 标记文件
// （目录 <dataDir>/session-command-running/）记「正在跑」：launch 写、settle 删，
// 启动时剩下的标记 = 上个进程没来得及收尾的任务，补一条与正常终态同形的失败消息。
// 选文件而不是扩账本 store：账本 store 只认终态行，加「运行中」行要动 schema 与查询面，
// 而这里只需要「进程死了还剩谁」一个事实；每任务一个文件也避开并发读改写。
import { withTurnCorrelation } from '../../session/assistantCorrelation';
import type { PendingApprovalRecord } from '../../../shared/contract/pendingApproval';
import { holdParkedTask, parkedTaskIdentity, parkedTaskResult, type ParkedTaskDecision } from './parkedTaskResult';
import type { RequestedOutputs } from '../../task/requestedOutputSlots';
import fs from 'node:fs';
import path from 'node:path';
import type { Message } from '../../../shared/contract';
import type { NormalizedToolArtifactMeta } from '../../../shared/contract/artifactBlob';
import type { TaskOutcome } from '../../../shared/contract/backgroundTask';
import { getSessionManager } from '../infra/sessionManager';
import { createLogger } from '../infra/logger';
import { getConfigService } from '../core/configService';
import { getDatabase } from '../core';
import { closeInterruptedCommandTaskChild } from '../../agent/parkedApprovalRunClosure';
import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { SqliteBackgroundTaskStore } from '../../task/backgroundTaskStore';
import { SESSION_COMMAND_TASK_INTERRUPTED_REASON, formatSessionTaskOutcomeNotDone, formatSessionTaskResultLine, formatSessionTaskResultStatusWord } from '../../../shared/constants/sessionCommandCenter';
import type { SessionTaskResultStatusWordLocale } from '../../../shared/constants/sessionCommandCenter';
import { createSessionAccessRetry, isSessionNotAccessibleError } from './sessionAccessRetry';
import { buildSensitiveStepTaskReply, clampTaskResultCardSummary } from './taskResultHandback';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, INTERACTION_TIMEOUTS } from '../../../shared/constants';
import { stripCardToolCallMarkup } from '../../../shared/modelMarkupStrip';
import { normalizeBackgroundTaskReportText } from './backgroundTaskReportCleanup';
import { sessionCommandMarkerDir, sessionCommandMarkerPath } from './sessionCommandTaskMarker';
import { BROWSER_TAKEOVER_TASK_COPY } from '../../../shared/i18n/browserTakeoverTask';
import { desktopVerification } from '../../../shared/i18n/desktopVerification';
import { cancelOrphanedBrowserTakeoverTasks } from './browserTakeoverTaskHandoff';
import { matchRawExecutionDetails } from '../../../shared/replyEgressLeakDetect';

const logger = createLogger('SessionCommandRestartRecovery');

interface RunningMarker {
  requestedOutputs?: RequestedOutputs;
  taskId: string;
  sessionId: string;
  title: string;
  shortName: string;
  createdAt: number;
  startedAt: number;
  approvalId?: string;
  permissionRoleId?: string;
  workingDirectory?: string;
  /**
   * settle 已落终态、但「[任务结果]」投影还在会话不可读重试中（登录恢复窗口）：
   * 这份终态快照让重启恢复按真实结局补投，而不是把已完成任务当中断改写成 failed
   * （Rework r1：不带它，重试窗口内崩溃 → 下次启动账本 completed 被覆盖成
   * failed(interrupted)、会话里出现假的中断行）。
   */
  terminal?: {
    status: ResultStatus;
    resultText?: string;
    /** Public row text when resultText carries model-only details. */
    resultDisplayText?: string;
    desktopVerification?: 'unverified';
    sensitiveStepReport?: string;
    hasRawDetail?: true;
    summary?: string;
    detail?: string;
    settledAt: number;
    browserTakeoverWaiting?: true;
  };
}

type ResultStatus = 'completed' | 'failed' | 'cancelled';

/** 任务进入 running 时调用；写失败只 warn，不影响任务本身。 */
export function markSessionCommandTaskRunning(task: {
  id: string;
  sessionId: string;
  title: string;
  shortName: string;
  createdAt: number;
  permissionRoleId?: string;
  workspaceScope?: { primaryRoot?: string };
  options?: { requestedOutputs?: RequestedOutputs };
}): void {
  try {
    fs.mkdirSync(sessionCommandMarkerDir(), { recursive: true });
    const marker: RunningMarker = {
      taskId: task.id,
      sessionId: task.sessionId,
      title: task.title,
      shortName: task.shortName,
      createdAt: task.createdAt,
      startedAt: Date.now(),
      requestedOutputs: task.options?.requestedOutputs,
      permissionRoleId: task.permissionRoleId,
      ...(task.workspaceScope?.primaryRoot ? { workingDirectory: task.workspaceScope.primaryRoot } : {}),
    };
    fs.writeFileSync(sessionCommandMarkerPath(task.id), JSON.stringify(marker));
  } catch (error) {
    logger.warn('Failed to write running marker; a restart mid-task will not be reported', {
      taskId: task.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

export function clearSessionCommandTaskMarker(taskId: string): void {
  try {
    fs.rmSync(sessionCommandMarkerPath(taskId), { force: true });
  } catch (error) {
    logger.warn('Failed to remove running marker', {
      taskId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * settle 落了终态、但投影因会话不可读进入延迟重试时调用：给 running 标记补一份终态快照
 * 再保留它。重试窗口内宿主退出/崩溃，下次启动的恢复按真实结局补投结果（不写中断行、
 * 不覆盖账本终态）；写失败只 warn——兜底形状保证标记仍指向该任务。
 */
export function settleSessionCommandTaskMarkerForDeferredProjection(task: {
  id: string;
  sessionId: string;
  title: string;
  shortName: string;
  createdAt: number;
  status: ResultStatus;
  browserTakeoverWaiting?: true;
  resultText?: string;
  resultDisplayText?: string;
  desktopVerification?: 'unverified';
  sensitiveStepReport?: string;
  rawDetail?: string;
  summary?: string;
  detail?: string;
  workspaceScope?: { primaryRoot?: string };
  options?: { requestedOutputs?: RequestedOutputs };
}): void {
  try {
    fs.mkdirSync(sessionCommandMarkerDir(), { recursive: true });
    let base: RunningMarker = {
      taskId: task.id,
      sessionId: task.sessionId,
      title: task.title,
      shortName: task.shortName,
      createdAt: task.createdAt,
      startedAt: task.createdAt,
      requestedOutputs: task.options?.requestedOutputs,
      ...(task.workspaceScope?.primaryRoot ? { workingDirectory: task.workspaceScope.primaryRoot } : {}),
    };
    try {
      const existing = JSON.parse(fs.readFileSync(sessionCommandMarkerPath(task.id), 'utf8')) as RunningMarker;
      if (existing?.taskId === task.id) base = existing;
    } catch {
      // 读不到旧标记（本不该发生）：用兜底形状，宁可带上终态也不能丢
    }
    const marker: RunningMarker = {
      ...base,
      ...(task.workspaceScope?.primaryRoot ? { workingDirectory: task.workspaceScope.primaryRoot } : {}),
      terminal: {
        status: task.status,
        ...(task.browserTakeoverWaiting ? { browserTakeoverWaiting: true } : {}),
        resultText: task.resultText,
        resultDisplayText: task.resultDisplayText,
        desktopVerification: task.desktopVerification,
        ...(task.sensitiveStepReport ? { sensitiveStepReport: task.sensitiveStepReport } : {}),
        ...(task.rawDetail ? { hasRawDetail: true } : {}),
        summary: task.summary,
        detail: task.detail,
        settledAt: Date.now(),
      },
    };
    fs.writeFileSync(sessionCommandMarkerPath(task.id), JSON.stringify(marker));
  } catch (error) {
    logger.warn('Failed to stamp the running marker with the terminal outcome; a restart in the retry window would misread the task as interrupted', {
      taskId: task.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

/** 正常终态与重启中断共用的「[任务结果]」系统消息形状（正文用人话状态词，metadata 保持机器可读）。 */
export function buildSessionTaskResultMessage(
  task: { id: string; shortName: string; createdAt?: number; desktopVerification?: 'unverified'; browserTakeoverWaiting?: true; resultDisplayText?: string; workingDirectory?: string },
  status: ResultStatus,
  resultText: string | undefined,
  id: string = `session-task-result-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  locale: SessionTaskResultStatusWordLocale = 'zh',
  artifacts: NormalizedToolArtifactMeta[] = [],
  outcome?: TaskOutcome,
): Message {
  const cleanResultText = resultText === undefined
    ? undefined
    : normalizeBackgroundTaskReportText(stripCardToolCallMarkup(resultText), task.workingDirectory);
  const cardText = task.resultDisplayText === undefined
    ? cleanResultText
    : normalizeBackgroundTaskReportText(stripCardToolCallMarkup(task.resultDisplayText), task.workingDirectory);
  // Some terminal failures carry the worker's full report as detail without a separate rawDetail.
  const outcomeText = status === 'failed' && cardText && matchRawExecutionDetails(cardText).length > 0
    ? formatSessionTaskOutcomeNotDone(locale, 'failed')
    : clampTaskResultCardSummary(cardText ?? '');
  // A completed report already opens with this notice. A failure sentence only covers the part that did not work.
  const notice = desktopVerification[locale].explanation;
  const summary = status === 'failed' && task.desktopVerification && !outcomeText.startsWith(notice)
    ? `${notice}\n\n${outcomeText}` : outcomeText;
  return {
    id,
    role: 'system',
    content: formatSessionTaskResultLine[locale](
      task.shortName,
      task.browserTakeoverWaiting ? BROWSER_TAKEOVER_TASK_COPY[locale].label : formatSessionTaskResultStatusWord(status, locale),
      cleanResultText,
    ),
    timestamp: Date.now(),
    metadata: {
      backgroundTaskResult: {
        source: 'agent-result',
        ...(status !== 'cancelled' && task.desktopVerification ? { desktopVerification: task.desktopVerification } : {}),
        taskId: task.id,
        shortName: task.shortName,
        status,
        summary,
        ...(outcome ? { outcome } : {}),
        ...(artifacts.length ? { artifacts } : {}),
        ...(task.createdAt ? { taskCreatedAt: task.createdAt } : {}),
      },
    },
  };
}

function interruptedText(locale: 'zh' | 'en'): string {
  return locale === 'zh'
    ? '应用重启时这个后台任务还没做完，已被中断，结果没能送回这里。需要的话请重新发起。'
    : 'The app restarted while this background task was still running, so it was interrupted and its result could not be delivered. Please start it again if you still need it.';
}

function resolveLocale(): 'zh' | 'en' {
  try {
    return getConfigService().getSettings().ui.language;
  } catch (error) {
    logger.warn('Failed to read UI locale for restart recovery; using Chinese fallback', {
      message: error instanceof Error ? error.message : String(error),
    });
    return 'zh';
  }
}

function readMarkers(): Array<{ file: string; marker: RunningMarker }> {
  const dir = sessionCommandMarkerDir();
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to list running markers', { message: error instanceof Error ? error.message : String(error) });
    }
    return [];
  }
  const out: Array<{ file: string; marker: RunningMarker }> = [];
  for (const name of files) {
    const file = path.join(dir, name);
    try {
      const marker = JSON.parse(fs.readFileSync(file, 'utf8')) as RunningMarker;
      if (marker.taskId && marker.sessionId) out.push({ file, marker });
      else fs.rmSync(file, { force: true });
    } catch (error) {
      logger.warn('Dropping unreadable running marker', { file, message: error instanceof Error ? error.message : String(error) });
      fs.rmSync(file, { force: true });
    }
  }
  return out;
}

function buildInterruptedMessage(marker: RunningMarker, locale: 'zh' | 'en', text: string): Message {
  const message = buildSessionTaskResultMessage(
    { id: marker.taskId, shortName: marker.shortName },
    'failed',
    text,
    `session-task-result-interrupted-${marker.taskId}`,
    locale,
  );
  message.metadata = { ...message.metadata, backgroundTaskInterrupted: { taskId: marker.taskId } };
  return message;
}

async function writeInterruptedMessage(marker: RunningMarker, locale: 'zh' | 'en', text: string): Promise<void> {
  await getSessionManager().addMessageToSession(marker.sessionId, buildInterruptedMessage(marker, locale, text));
}

function recoveredMetadata(marker: RunningMarker) {
  return {
    ...(marker.approvalId && marker.terminal ? { parkedApprovalSettled: true } : {}),
    shortName: marker.shortName, childRunId: marker.taskId, permissionRoleId: marker.permissionRoleId,
    ...(marker.requestedOutputs && { requestedOutputs: marker.requestedOutputs }),
  };
}

function writeInterruptedLedgerRow(
  ledger: ReturnType<typeof getBackgroundTaskLedger>,
  marker: RunningMarker,
  text: string,
): void {
  try {
    const now = Date.now();
    ledger.upsertTask({
      id: marker.taskId,
      kind: 'session_command_task',
      source: 'session_command_center',
      sessionId: marker.sessionId,
      runId: marker.taskId,
      title: marker.title,
      summary: text,
      status: 'failed',
      createdAt: marker.createdAt,
      updatedAt: now,
      startedAt: marker.startedAt,
      completedAt: now,
      failure: { message: text, reason: SESSION_COMMAND_TASK_INTERRUPTED_REASON },
      metadata: recoveredMetadata(marker),
    });
  } catch (error) {
    logger.warn('Restart recovery could not record the ledger row', {
      taskId: marker.taskId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

async function writeDeferredTerminalResultMessage(
  marker: RunningMarker,
  terminal: NonNullable<RunningMarker['terminal']>,
  locale: 'zh' | 'en',
): Promise<void> {
  let workingDirectory = marker.workingDirectory;
  if (!workingDirectory) {
    try {
      workingDirectory = (await getSessionManager().getSession(marker.sessionId, 1))?.workingDirectory;
    } catch {
      // Best-effort lookup for legacy markers without workingDirectory.
    }
  }
  // Older failed markers have the collapsed sentence in detail even without hasRawDetail.
  const resultDisplayText = terminal.resultDisplayText
    ?? (terminal.hasRawDetail ? terminal.detail ?? '' : terminal.status === 'failed' ? terminal.detail : undefined);
  const resultText = terminal.hasRawDetail || terminal.sensitiveStepReport || (terminal.status === 'failed' && terminal.resultDisplayText === undefined)
    ? terminal.resultText ?? terminal.summary
    : terminal.resultDisplayText ?? terminal.resultText ?? terminal.summary;
  const message = buildSessionTaskResultMessage(
    { id: marker.taskId, shortName: marker.shortName, desktopVerification: terminal.desktopVerification, browserTakeoverWaiting: terminal.browserTakeoverWaiting, resultDisplayText, workingDirectory },
    terminal.status,
    resultText,
    `session-task-result-${marker.taskId}`,
    locale,
  );
  // An ordinary system result is internal. No foreground run wakes to
  // summarize this step, so deliver its sanitized summary as the one reply.
  if (marker.approvalId && message.metadata?.backgroundTaskResult) {
    message.role = 'assistant';
    message.content = message.metadata.backgroundTaskResult.summary;
    // No draft owns this standalone reply. Avoid folding it into a previous tool call.
    message.metadata = withTurnCorrelation(message.metadata, message.id);
  }
  await getSessionManager().addMessageToSession(marker.sessionId, message);
  if (marker.approvalId) {
    try {
      const { getTaskManager } = await import('../../task/TaskManager');
      getTaskManager().broadcastPersistedMessage(marker.sessionId, message);
    } catch (error) {
      logger.warn('Could not broadcast persisted result', { reason: 'parked_broadcast_failed', error });
    }
  }
  if (terminal.sensitiveStepReport) {
    const cleanReport = normalizeBackgroundTaskReportText(terminal.sensitiveStepReport, workingDirectory) ?? terminal.sensitiveStepReport;
    await getSessionManager().addMessageToSession(marker.sessionId, buildSensitiveStepTaskReply(
      marker.taskId, cleanReport, terminal.status, locale,
    ));
  }
}

/**
 * 带终态快照的标记（settle 已收口、只是投影被会话不可读挡住时宿主又退出了）：
 * 补投**真实结局**的结果行——不写中断句、不带 backgroundTaskInterrupted、不把账本
 * 终态覆盖成 failed。账本行 settle 当时已写过，只有账本里没有这行（store 曾缺席的
 * 窗口）才按快照补一份精简行。
 */
async function recoverDeferredTerminalResult(
  ledger: ReturnType<typeof getBackgroundTaskLedger>,
  file: string,
  marker: RunningMarker,
  locale: 'zh' | 'en',
): Promise<void> {
  const terminal = marker.terminal;
  if (!terminal) return;
  try {
    if (!ledger.getTask(marker.taskId)) {
      ledger.upsertTask({
        id: marker.taskId,
        kind: 'session_command_task',
        source: 'session_command_center',
        sessionId: marker.sessionId,
        runId: marker.taskId,
        title: marker.title,
        summary: terminal.browserTakeoverWaiting ? '' : terminal.summary ?? terminal.resultDisplayText ?? terminal.resultText ?? '',
        status: terminal.browserTakeoverWaiting ? 'cancelled' : terminal.status,
        createdAt: marker.createdAt,
        updatedAt: terminal.settledAt,
        startedAt: marker.startedAt,
        completedAt: terminal.settledAt,
        ...(!terminal.browserTakeoverWaiting && terminal.status === 'failed' && terminal.detail
          ? { failure: { message: terminal.detail, reason: 'session_command_task_failed' } }
          : {}),
        metadata: recoveredMetadata(marker),
      });
    }
  } catch (error) {
    logger.warn('Restart recovery could not backfill the settled ledger row', {
      taskId: marker.taskId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  try {
    await writeDeferredTerminalResultMessage(marker, terminal, locale);
  } catch (error) {
    if (isSessionNotAccessibleError(error)) {
      logger.warn('Restart recovery waiting: session not accessible for current owner; settled result message deferred', {
        reason: 'terminal_result_message_not_accessible_for_current_owner',
        taskId: marker.taskId,
        sessionId: marker.sessionId,
      });
      createSessionAccessRetry({
        reasonKey: 'terminal_result_message',
        attemptsUsed: 1,
        logContext: { taskId: marker.taskId, sessionId: marker.sessionId },
        attempt: () => writeDeferredTerminalResultMessage(marker, terminal, locale),
        onExhausted: () => {
          logger.warn('Restart recovery gave up retrying the settled result message in this process; marker kept for the next start', {
            reason: 'terminal_result_message_not_accessible_retries_exhausted',
            taskId: marker.taskId,
            sessionId: marker.sessionId,
          });
        },
        onSettled: (outcome) => {
          if (outcome !== 'written') return;
          fs.rmSync(file, { force: true });
        },
        logger,
      }).start();
      return;
    }
    logger.warn('Restart recovery could not re-project the settled task result', {
      reason: 'terminal_result_message_write_failed',
      taskId: marker.taskId,
      sessionId: marker.sessionId,
      message: error instanceof Error ? error.message : String(error),
    });
    if (!marker.approvalId) fs.rmSync(file, { force: true });
    return;
  }
  fs.rmSync(file, { force: true });
  logger.warn('Session command task result re-projected after restart; terminal outcome preserved', {
    taskId: marker.taskId,
    sessionId: marker.sessionId,
    status: terminal.status,
  });
}

/**
 * 中断消息写不进去是因为会话对当前 owner 不可读（登录恢复中）：标记必须留下——
 * 删了就等于把中断报告一起删了。本进程内按同一组界重试（定时器 + 登录态信号），
 * 耗尽后也不删：下次启动 readMarkers 还能看到它，再试一轮。
 */
function deferInterruptedMessageUntilAccessible(input: {
  marker: RunningMarker;
  file: string;
  locale: 'zh' | 'en';
  text: string;
}): void {
  createSessionAccessRetry({
    reasonKey: 'interruption_message',
    attemptsUsed: 1,
    logContext: { taskId: input.marker.taskId, sessionId: input.marker.sessionId },
    attempt: () => writeInterruptedMessage(input.marker, input.locale, input.text),
    onExhausted: () => {
      logger.warn('Restart recovery gave up retrying the interruption message in this process; marker kept for the next start', {
        reason: 'interruption_message_not_accessible_retries_exhausted',
        taskId: input.marker.taskId,
        sessionId: input.marker.sessionId,
      });
    },
    onSettled: (outcome) => {
      if (outcome !== 'written') return;
      fs.rmSync(input.file, { force: true });
      logger.warn('Session command task interrupted by app restart; failure message written', {
        taskId: input.marker.taskId,
        sessionId: input.marker.sessionId,
      });
    },
    logger,
  }).start();
}

// Only markers explicitly held by the startup sweep belong to the restart
// path. In-process approvals still belong to the live command center.
async function settleParkedTask(
  row: PendingApprovalRecord, decision: ParkedTaskDecision, load?: (sessionId: string) => Message[] | null,
): Promise<void> {
  const owner = parkedTaskIdentity(row);
  if (!owner) return;
  try {
    const file = sessionCommandMarkerPath(owner.taskId);
    if (!fs.existsSync(file)) return;
    const marker = JSON.parse(fs.readFileSync(file, 'utf8')) as RunningMarker;
    if (marker.terminal || marker.approvalId !== row.id || marker.taskId !== owner.taskId || marker.sessionId !== owner.sessionId) return;
    const locale = resolveLocale();
    let messages: Message[] | null = null;
    try {
      messages = load?.(owner.sessionId) ?? null;
    } catch (error) {
      logger.warn('Could not read settled tool result', { reason: 'parked_result_read_failed', requestId: row.id, error });
    }
    const result = parkedTaskResult(locale, decision, row, messages, marker.workingDirectory);
    marker.terminal = { ...result, settledAt: Date.now() };
    fs.writeFileSync(file, JSON.stringify(marker));
    try {
      const database = getDatabase();
      await closeInterruptedCommandTaskChild(
        database.getDurableRunRepository(), database.getPendingApprovalRepo(), owner.sessionId, owner.taskId, Date.now(), true,
      );
    } catch (error) {
      logger.warn('Child closure unavailable', { reason: 'parked_child_unavailable', requestId: row.id, error });
    }
    await recoverDeferredTerminalResult(getBackgroundTaskLedger(), file, marker, locale);
  } catch (error) {
    logger.warn('Could not settle restarted command', { reason: 'parked_task_settle_failed', requestId: row.id, error });
  }
}

/**
 * 启动期（DB 就绪后）调用：待批任务保留标记，已结算的补投真实结果，其他任务报告中断。
 * 幂等：消息 id 由 taskId 派生（重复写走 addMessage 的幂等分支），标记删了第二次启动什么都不写。
 * 会话对当前 owner 不可读（登录恢复窗口）时：账本行照写（它不经过会话可达性检查），
 * 标记保留并重试，绝不像旧代码那样直接删掉。返回本次补写成功的任务数。
 */
export async function recoverInterruptedSessionCommandTasks(): Promise<number> {
  const markers = readMarkers();
  const ledger = getBackgroundTaskLedger();
  try {
    const db = getDatabase().getDb();
    if (db) {
      const store = new SqliteBackgroundTaskStore(db);
      ledger.setStore(store);
      // Recovery also covers rows outside the UI's bounded recent-task list.
      const waiting = db.prepare(`
        SELECT id
        FROM background_task_terminal_tasks
        WHERE source = 'session_command_center' AND status = 'failed'
          AND json_extract(task_json, '$.failure.reason') = ?
      `).all(BACKGROUND_TASK_BROWSER_TAKEOVER) as Array<{ id: string }>;
      cancelOrphanedBrowserTakeoverTasks(store, waiting.map(({ id }) => id));

      // The message consumes its marker even when a live lease defers child closure.
      // Rebuild that process-local retry on every boot, without replaying the message.
      const interrupted = db.prepare(`
        SELECT t.id, t.session_id, json_extract(t.task_json, '$.failure.reason') AS failure
        FROM background_task_terminal_tasks t
        JOIN durable_runs r ON r.run_id = t.id AND r.session_id = t.session_id
        WHERE t.source = 'session_command_center' AND t.kind = 'session_command_task'
          AND ((t.status = 'failed' AND json_extract(t.task_json, '$.failure.reason') = ?)
            OR json_extract(t.task_json, '$.metadata.parkedApprovalSettled') = 1
            OR EXISTS (
              SELECT 1 FROM messages m WHERE m.session_id = t.session_id
                AND m.id = 'session-task-result-' || t.id AND m.role = 'assistant'
                AND json_extract(m.metadata, '$.backgroundTaskResult.taskId') = t.id
                AND json_extract(m.metadata, '$.backgroundTaskResult.status') = t.status
            ))
          AND r.parent_run_id IS NOT NULL AND r.status IN ('running', 'waiting', 'recovering')
      `).all(SESSION_COMMAND_TASK_INTERRUPTED_REASON) as Array<{ id: string; session_id: string; failure: string | null }>;
      const database = getDatabase();
      for (const row of interrupted) {
        await closeInterruptedCommandTaskChild(
          database.getDurableRunRepository(), database.getPendingApprovalRepo(), row.session_id, row.id, Date.now(),
          row.failure !== SESSION_COMMAND_TASK_INTERRUPTED_REASON,
        );
      }
    }
  } catch (error) {
    logger.warn('Background task store unavailable during restart recovery; ledger rows stay in memory', {
      message: error instanceof Error ? error.message : String(error),
    });
  }

  if (markers.length === 0) return 0;
  const locale = resolveLocale();
  const text = interruptedText(locale);
  let recovered = 0;
  for (const { file, marker } of markers) {
    if (marker.terminal) {
      // settle 已收口的任务：重启恢复补投真实结局，绝不走中断分支（会把 completed 改写成 failed）。
      await recoverDeferredTerminalResult(ledger, file, marker, locale);
      continue;
    }
    // Hydration runs after this sweep. It will either restore the card or
    // settle it as closed, including expired or unavailable arguments.
    try {
      const approvals = getDatabase().getPendingApprovalRepo();
      const pending = approvals.listByKindAndStatus('tool_approval', 'pending').find(row => {
        const owner = parkedTaskIdentity(row);
        return owner?.taskId === marker.taskId && owner.sessionId === marker.sessionId;
      });
      if (pending) {
        holdParkedTask(approvals, pending.id, settleParkedTask);
        marker.approvalId = pending.id;
        fs.writeFileSync(file, JSON.stringify(marker));
        continue;
      }
      if (marker.approvalId) {
        const settled = approvals.getById(marker.approvalId);
        if (settled?.status === 'approved' || settled?.status === 'rejected') {
          // A crash after the atomic claim may have left a result but no report.
          // Only read the ledger. Never dispatch the tool again.
          const decision = settled.status === 'approved' ? 'already_present'
            : settled.feedback === 'rejected by user after restart' ? 'declined' : 'closed';
          await settleParkedTask(settled, decision, id => getDatabase().getMessages(id));
          continue;
        }
      }
    } catch (error) {
      logger.warn('Could not match pending task approval', { reason: 'parked_task_lookup_failed', taskId: marker.taskId, error });
    }
    // 账本终态行不依赖会话可读：无论消息写成写不成都先落，别让侧栏永远「运行中」。
    writeInterruptedLedgerRow(ledger, marker, text);
    try {
      const database = getDatabase();
      const approvals = database.getPendingApprovalRepo();
      const now = Date.now();
      await closeInterruptedCommandTaskChild(database.getDurableRunRepository(), approvals, marker.sessionId, marker.taskId, now);
      const pendingQuestion = approvals.listByKindAndStatus('user_question', 'pending').some((row) =>
        row.agentId === marker.taskId && row.coordinatorId === marker.sessionId
        && now - row.submittedAt < INTERACTION_TIMEOUTS.PARKED_APPROVAL);
      if (pendingQuestion || approvals.hasRecoveredQuestionDisposition(marker.taskId)) {
        // The child is terminal, but the question owns its report. The question
        // row also survives another restart if the user hasn't made a choice.
        fs.rmSync(file, { force: true });
        logger.info('Session command task interruption held for its question', { taskId: marker.taskId });
        recovered += 1;
        continue;
      }
    } catch (error) {
      logger.warn('Interrupted command task closure unavailable', {
        sessionId: marker.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await writeInterruptedMessage(marker, locale, text);
    } catch (error) {
      if (isSessionNotAccessibleError(error)) {
        logger.warn('Restart recovery waiting: session not accessible for current owner; interruption message deferred', {
          reason: 'interruption_message_not_accessible_for_current_owner',
          taskId: marker.taskId,
          sessionId: marker.sessionId,
        });
        deferInterruptedMessageUntilAccessible({ marker, file, locale, text });
        continue;
      }
      logger.warn('Restart recovery could not write the interruption message', {
        reason: 'interruption_message_write_failed',
        taskId: marker.taskId,
        sessionId: marker.sessionId,
        message: error instanceof Error ? error.message : String(error),
      });
      fs.rmSync(file, { force: true });
      continue;
    }
    fs.rmSync(file, { force: true });
    recovered += 1;
    logger.warn('Session command task interrupted by app restart; failure message written', {
      taskId: marker.taskId,
      sessionId: marker.sessionId,
    });
  }
  return recovered;
}
