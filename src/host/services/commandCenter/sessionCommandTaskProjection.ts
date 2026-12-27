import { isSessionTaskCommandFailedDetail } from '../../../shared/constants/sessionCommandCenter';
import { actionReceiptCause, modelTimeoutCopy } from '../../../shared/i18n/backgroundTaskStop';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../shared/constants';
import { AgentFailureCode } from '../../../shared/contract/agentFailure';
import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { createLogger } from '../infra/logger';
import type { SessionCommandTask } from './sessionCommandCenter';
import { isUnavailableModelService } from './sessionTaskStopConclusion';
import { composeExpandedDetailText } from './sessionTaskOutcomeFields';

const logger = createLogger('SessionCommandCenter');

function actionStopNotice(task: SessionCommandTask): string | undefined {
  if (task.status !== 'failed' || !task.executedActions?.length || task.stopped?.kind !== 'error'
    || task.rawDetail || task.verdict || task.outcome || task.leftoverPaths || task.reapedAtSystemPrompt
    || task.browserTakeoverWaiting || task.browserFormInterrupted || task.sensitiveStepReport || isSessionTaskCommandFailedDetail(task.detail)) return;
  const notice = task.stopped.content;
  const detail = task.detail?.trim();
  // The idle and localized provider notices already carry the cause. Keep other public causes.
  if (!detail || modelTimeoutCopy(detail) || notice.includes(detail) || isUnavailableModelService(detail)) return notice;
  const sentOrSaved = task.sentActions || actionReceiptCause(notice) !== notice;
  return sentOrSaved ? [task.resultDisplayText ?? detail, notice].join('\n') : undefined;
}

// Keep diagnostic text on the live task for the wake. Both persisted surfaces use the same public receipt.
export function terminalReceiptProjection(task: SessionCommandTask): SessionCommandTask {
  const resultDisplayText = actionStopNotice(task);
  return resultDisplayText ? { ...task, resultDisplayText } : task;
}

export function projectSessionCommandTask(task: SessionCommandTask, terminal: boolean, permissionRoleId?: string): void {
  try {
    let reason = 'session_command_task_failed';
    if (task.leftoverPaths) reason = BACKGROUND_TASK_DELETE_INCOMPLETE;
    else if (task.stopped?.kind === 'step_cap') reason = AgentFailureCode.StepCapReached;
    // Restored cards and member details read the terminal ledger, not the chat result row.
    const receipt = terminal ? actionStopNotice(task) : undefined;
    const detail = receipt ?? task.detail;
    getBackgroundTaskLedger().upsertTask({
      id: task.id,
      kind: 'session_command_task',
      source: 'session_command_center',
      sessionId: task.sessionId,
      parentTurnId: task.parentTurnId,
      toolCallId: task.toolCallId,
      runId: task.id,
      title: task.title,
      summary: receipt ? Array.from(receipt).slice(0, 240).join('') : task.summary,
      status: task.browserTakeoverWaiting ? 'failed' : task.status === 'cancelling' ? 'running' : task.status,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      startedAt: task.status === 'running' ? task.updatedAt : undefined,
      completedAt: terminal ? task.updatedAt : undefined,
      progress: task.progress,
      ...(task.leftoverPaths ? { leftoverPaths: task.leftoverPaths, deletePrivacyFolder: task.deletePrivacyFolder } : {}),
      ...(task.sentActions ? { sentActions: true } : {}),
      ...(task.browserTakeoverWaiting ? { failure: { message: task.detail ?? '', reason: BACKGROUND_TASK_BROWSER_TAKEOVER } }
        : task.status === 'failed' && detail
        ? { failure: { message: detail, reason, ...(task.outcome ? { outcome: task.outcome } : {}), ...(task.verdict ? { verdict: task.verdict } : {}) } }
        : {}),
      metadata: {
        ...(task.options?.requestedOutputs && { requestedOutputs: task.options.requestedOutputs }),
        // Draft deletion uses a localized action label, not the user's first clause.
        ...(task.toolCallId?.startsWith('host-handoff:') && !task.pendingDraftPath && { titleFromUser: true }),
        shortName: task.shortName,
        laneKey: task.laneKey,
        submissionKey: task.submissionKey,
        attempt: task.attempt,
        retryOf: task.retryOf,
        parentRunId: task.parentRunId,
        childRunId: task.id,
        permissionRoleId,
        ...(terminal && detail
          ? { resultMarkdown: composeExpandedDetailText({ detail, rawDetail: task.rawDetail }) }
          : {}),
      },
    });
  } catch (error) {
    logger.warn('Failed to project session command task into background ledger', {
      taskId: task.id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
