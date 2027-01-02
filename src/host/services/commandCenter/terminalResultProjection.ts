// settle() 终态投影 + 它在登录恢复窗口内的有界重试。
//
// 背景（N-FIX-BG-WAKE-SKIPPED-SESSION-INACCESSIBLE-AFTER-LOGIN-RESTORE-REDRAFT-FU1）：
// projectTerminalResult 走 addMessageToSession → assertAccessibleSession，owner 还没恢复时
// 直接抛「Session X not found」。旧 settle 把投影和唤醒包在同一个 try 里，投影一抛，
// 唤醒也被跳过——[任务结果] 行、唤醒汇报、失败句一样都落不下，只剩一行 warn。
// 这里把默认投影实现（确定性消息 id + 人话状态词）和它的离线重试收在一起；
// settle 只等首次尝试，重试全部离开关键路径（不能推迟 startable 的下一轮 launch）。
import { withTurnCorrelation } from '../../session/assistantCorrelation';
import type { SessionCommandTask } from './sessionCommandCenter';
import type { DelegatedCommands } from './timedOutCommandRerun';
import { buildSensitiveStepTaskReply } from './taskResultHandback';
import { buildSessionTaskResultMessage, clearSessionCommandTaskMarker, settleSessionCommandTaskMarkerForDeferredProjection } from './sessionCommandTaskRestartRecovery';
import { normalizeBackgroundTaskReportText } from './backgroundTaskReportCleanup';
import { createSessionAccessRetry, isSessionNotAccessibleError, type SessionAccessRetryOutcome } from './sessionAccessRetry';
import { recordBackgroundWakeFailureNoteWithOwnerRetry } from './backgroundWakeNoteRetry';
import { recordBackgroundTaskStopNote } from './backgroundTaskStopNote';
import { getSessionManager } from '../infra/sessionManager';
import { createLogger } from '../infra/logger';
import { getAuthService } from '../auth/authService';
import { resolveSessionTaskResultLocale } from './sessionTaskResultLocale';
import { describeTimeLimit } from '../../tools/modules/shell/timeLimitNote';
import {
  formatSessionTaskCancelledClosing, formatSessionTaskUserDenied, isSessionTaskUserDeniedDetail,
} from '../../../shared/constants/sessionCommandCenter';
import { isDeclinedFileReceipt } from '../../../shared/i18n/sessionTaskClosingCopy';
import { toolUserLabel } from '../../../shared/utils/toolUserLabel';
import { stripCardToolCallMarkup } from '../../../shared/modelMarkupStrip';

const logger = createLogger('TerminalResultProjection');

export type TerminalResultStatus = 'completed' | 'failed' | 'cancelled';

export function handleTerminalProjectionFailure(
  error: unknown,
  task: SessionCommandTask,
  status: TerminalResultStatus,
  write: (task: SessionCommandTask, status: TerminalResultStatus) => Promise<void>,
  finish: () => void,
): void {
  if (!isSessionNotAccessibleError(error)) {
    finish();
    clearSessionCommandTaskMarker(task.id);
    return;
  }
  // Preserve the real outcome across a restart during the sign-in retry window.
  settleSessionCommandTaskMarkerForDeferredProjection({ ...task, status });
  deferTerminalResultProjectionUntilAccessible({
    task, status, write,
    onSettled: (outcome) => {
      finish();
      if (outcome !== 'exhausted') clearSessionCommandTaskMarker(task.id);
    },
  });
}

const resolveLocale = resolveSessionTaskResultLocale;

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

/**
 * 停止行用哪个名字：完整任务标题（超长的词边界截断由 recordBackgroundTaskStopNote 负责），
 * shortName 只是会话内部引用键（2-4 字符，可能是「抓gui」这类半截词），不再直接上屏。
 * 例外：中文界面遇到完全没有中文字符的标题（整句英文任务名）且短键是整词/首字母缩写时用短键，半截词仍用完整标题，
 * 不在中文界面上印一整句英文；标题为空同样退回短键，不出「」空名字。
 */
function stopNoteTitleForTask(task: SessionCommandTask, locale: ReturnType<typeof resolveLocale>): string {
  const title = task.title.trim();
  if (!title) return task.shortName;
  if (locale === 'zh' && !CJK_CHAR_RE.test(title) && isWholeKeyOfTitle(task.shortName, title)) return task.shortName;
  return title;
}

/** 短键是标题里的整词，或标题各词首字母缩写（全大写）时才算「完整」；4 字符硬截断的半截词不算。 */
function isWholeKeyOfTitle(shortName: string, title: string): boolean {
  const words = title.match(/[A-Za-z0-9]+/g) ?? [];
  const key = shortName.trim();
  if (words.some((w) => w.toLowerCase() === key.toLowerCase())) return true;
  const initials = words.map((w) => w[0]).join('');
  return key.length > 1 && key === key.toUpperCase() && key.toUpperCase() === initials.toUpperCase();
}

const MARKDOWN_IMAGE_RE = /!\[([^\]\n]*)\]\([^)\s]*\)/g;
const MARKDOWN_LINK_RE = /\[([^\]\n]*)\]\([^)\s]*\)/g;
const MARKDOWN_FENCE_LINE_RE = /^[ \t]*```[^\n]*$/gm;
const MARKDOWN_LINE_PREFIX_RE = /^[ \t]*(?:#{1,6}[ \t]*|[-*+][ \t]+|\d+[.)][ \t]+|>[ \t]*)+/gm;
const MARKDOWN_RULE_LINE_RE = /^(?:[-*_=:| ]{3,})$/;

/** Strip tool-call/think markup and markdown from a declined worker's wrap-up, returning its first plain-text line. */
function formatDeclinedClosingLine(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const plain = stripCardToolCallMarkup(raw)
    .replace(MARKDOWN_IMAGE_RE, '$1')
    .replace(MARKDOWN_LINK_RE, '$1')
    .replace(MARKDOWN_FENCE_LINE_RE, '')
    .replace(MARKDOWN_LINE_PREFIX_RE, '')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/__([^_\n]+?)__/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/\*(?=\S)([^*\n]+?)\*/g, '$1')
    .replace(/(^|[^\w])_([^_\n]+?)_(?=$|[^\w])/g, '$1$2')
    .replace(/\*\*|~~|`/g, '');
  for (const line of plain.split('\n')) {
    const trimmed = line.replace(/[ \t]+/g, ' ').trim();
    if (trimmed && !MARKDOWN_RULE_LINE_RE.test(trimmed)) return trimmed;
  }
  return undefined;
}

/** The host's line about a declined file comes first and keeps the file names as they are. A wrap-up follows only when the receipts left something open. */
function declinedClosing(conclusion: string | undefined): string | undefined {
  const [first = '', ...rest] = conclusion?.split(/\r?\n/) ?? [];
  if (!isDeclinedFileReceipt(first)) return formatDeclinedClosingLine(conclusion);
  return [stripCardToolCallMarkup(first), formatDeclinedClosingLine(rest.join('\n'))].filter(Boolean)
    .join(first.endsWith('。') ? '' : ' ');
}

/**
 * 正常终态的 [任务结果] 行。消息 id 由 taskId 派生：迟到的重试与正常写撞同一 id 时
 * addMessageToSession 走幂等分支（更新而非插入），不会写出第二行。
 */
export async function projectTerminalResult(
  task: SessionCommandTask,
  status: TerminalResultStatus,
): Promise<void> {
  // 模型读 resultText，卡片读 backgroundTaskResult.summary；共用构造器负责净化。
  const workingDirectory = task.workspaceScope?.primaryRoot;
  const resultDisplayText = task.resultDisplayText ?? (task.rawDetail ? task.detail ?? '' : undefined);
  const resultText = (task.rawDetail || task.sensitiveStepReport ? task.resultText : task.resultDisplayText) ?? task.resultText ?? task.summary;
  const resultMessage = buildSessionTaskResultMessage(
    { id: task.id, shortName: task.shortName, createdAt: task.createdAt, desktopVerification: task.desktopVerification,
      browserTakeoverWaiting: task.browserTakeoverWaiting, resultDisplayText, workingDirectory },
    status, resultText, `session-task-result-${task.id}`, resolveLocale(), task.deliverableArtifacts, task.outcome,
  );
  await getSessionManager().addMessageToSession(task.sessionId, resultMessage);
  if (task.desktopVerification && status !== 'cancelled') {
    const { getTaskManager } = await import('../../task/TaskManager');
    getTaskManager().broadcastPersistedMessage(task.sessionId, resultMessage);
  }
  if (task.screenshotReport) {
    const { getTaskManager } = await import('../../task/TaskManager');
    await getTaskManager().deliverForegroundReply(task.sessionId, {
      id: `session-window-analysis-${task.id}`, role: 'assistant', content: task.screenshotReport.content,
      timestamp: Date.now(), ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
    });
    return;
  }
  if (task.sensitiveStepReport) {
    const cleanReport = normalizeBackgroundTaskReportText(task.sensitiveStepReport, workingDirectory) ?? task.sensitiveStepReport;
    const reply = buildSensitiveStepTaskReply(task.id, cleanReport, status, resolveLocale());
    await getSessionManager().addMessageToSession(task.sessionId, reply);
    const { getTaskManager } = await import('../../task/TaskManager');
    getTaskManager().broadcastPersistedMessage(task.sessionId, reply);
  }
  // Close the originating turn with the verified failure instead of a system-only stop
  // note. The stable id also covers projection retries after session access returns.
  if (task.leftoverPaths?.length && task.stopped) {
    const { getTaskManager } = await import('../../task/TaskManager');
    await getTaskManager().deliverForegroundReply(task.sessionId, {
      id: `session-delete-incomplete-${task.id}`,
      role: 'assistant',
      content: task.stopped.content,
      timestamp: Date.now(),
      ...(task.parentTurnId ? { metadata: withTurnCorrelation(undefined, task.parentTurnId) } : {}),
    });
    logger.info('DELETE_INCOMPLETE_PARENT_REPLY', { sessionId: task.sessionId, taskId: task.id, parentTurnId: task.parentTurnId });
    return;
  }
  // 提前停下的白话说明走独立的注册 system 事件（id 由 taskId 派生，重试幂等）。放在 [任务结果] 行之后：
  // 说明写失败会抛出并随整条投影重试，但绝不会挡住结果行落库。
  if (task.stopped) {
    const locale = resolveLocale();
    const mailBlocked = task.verdict === 'mail_send_blocked';
    const title = mailBlocked ? toolUserLabel('mail_send', locale) : stopNoteTitleForTask(task, locale);
    await recordBackgroundTaskStopNote(task.sessionId, title, task.stopped.content, {
      taskId: task.id, kind: task.stopped.kind,
      ...(mailBlocked ? { keepInTranscript: true } : {}),
    });
    return;
  }
  // 取消（含用户拒绝审批）不唤醒模型（foregroundWake 对 cancelled 直接跳过），
  // 由宿主写一句收尾，让对话正文与卡片的「已取消」一致；拒绝类先说宿主回执里被拒的写入，再接助手自己的收尾说明。
  if (status === 'cancelled') {
    const locale = resolveLocale();
    const declined = isSessionTaskUserDeniedDetail(task.detail);
    const closing = declined
      ? (declinedClosing(task.conclusion) ?? formatSessionTaskUserDenied(locale))
      : formatSessionTaskCancelledClosing(locale);
    await recordBackgroundTaskStopNote(
      task.sessionId,
      stopNoteTitleForTask(task, locale),
      closing,
      { taskId: task.id, kind: 'cancelled' },
    );
  }
}

/**
 * A helper can end while a command it started goes on, and what it or Neo says then ("still running") stays the last
 * word in the chat. Nothing reports for that helper again, so say it there when the time limit ends the command.
 */
export function noteLimitAfterHelper(task: SessionCommandTask, commands: Pick<DelegatedCommands, 'stoppedByLimit'>): void {
  const limitMs = commands.stoppedByLimit(task.id);
  if (!limitMs || (task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled')) return;
  const locale = resolveLocale();
  recordBackgroundTaskStopNote(task.sessionId, stopNoteTitleForTask(task, locale), describeTimeLimit(limitMs, locale),
    { taskId: task.id, kind: task.status === 'cancelled' ? 'cancelled' : 'error', keepInTranscript: true }, '-limit')
    .catch((error: unknown) => logger.warn('Failed to note the time limit of a command that outlived its helper', {
      taskId: task.id, message: error instanceof Error ? error.message : String(error),
    }));
}

/**
 * 投影因「会话对当前 owner 不可读」失败后的离线重试：与 foregroundWake 同一组界
 * （BACKGROUND_WAKE_OWNER_*）与登录态信号；耗尽后写一句人话（见 backgroundWakeNoteRetry），
 * 写不进就留有区别度的 warn。settle 不等这个重试。
 */
function deferTerminalResultProjectionUntilAccessible(input: {
  task: SessionCommandTask;
  status: TerminalResultStatus;
  /** settle 侧的写入口；缺省走本模块的产线实现，SessionCommandCenter 传入尊重 DI 的那个。 */
  write?: (task: SessionCommandTask, status: TerminalResultStatus) => Promise<void>;
  /** 重试落定后的收尾；exhausted 保留标记，迟到登录写成后再以 written 清掉标记。 */
  onSettled?: (outcome: SessionAccessRetryOutcome) => void;
  logger?: { warn(message: string, details?: unknown): void };
}): void {
  const { task, status } = input;
  const write = input.write ?? projectTerminalResult;
  createSessionAccessRetry({
    reasonKey: 'terminal_projection',
    attemptsUsed: 1,
    logContext: { sessionId: task.sessionId, taskId: task.id },
    attempt: () => write(task, status),
    onExhausted: () => {
      retryProjectionOnSignIn(input, write);
      return recordBackgroundWakeFailureNoteWithOwnerRetry({
        sessionId: task.sessionId,
        taskId: task.id,
        shortName: task.shortName,
        reason: 'owner_missing',
      });
    },
    onSettled: input.onSettled,
    logger: input.logger ?? logger,
  }).start();
}

/** Keep one pending projection until an owner can actually write it; no late timer. */
function retryProjectionOnSignIn(
  input: Parameters<typeof deferTerminalResultProjectionUntilAccessible>[0],
  write: (task: SessionCommandTask, status: TerminalResultStatus) => Promise<void>,
): void {
  const log = input.logger ?? logger;
  let inFlight = false;
  let settled = false;
  const retry = async (): Promise<void> => {
    if (settled || inFlight) return;
    inFlight = true;
    try {
      await write(input.task, input.status);
      settled = true;
      unsubscribe();
      log.warn('Terminal result projected after late owner sign-in', {
        reason: 'terminal_projection_late_owner_written',
        sessionId: input.task.sessionId, taskId: input.task.id,
      });
      input.onSettled?.('written');
    } catch (error) {
      log.warn('Late terminal result projection waiting for accessible owner', {
        reason: 'terminal_projection_late_owner_wait',
        sessionId: input.task.sessionId, taskId: input.task.id,
        message: error instanceof Error ? error.message : String(error),
      });
      if (!isSessionNotAccessibleError(error)) {
        settled = true;
        unsubscribe();
        input.onSettled?.('fatal');
      }
    } finally {
      inFlight = false;
    }
  };
  const auth = getAuthService();
  const unsubscribe = auth.addAuthChangeCallback((user) => {
    if (user) void retry();
  });
  // Close the gap between the exhausted write and listener registration.
  if (auth.getCurrentUser()) void retry();
}
