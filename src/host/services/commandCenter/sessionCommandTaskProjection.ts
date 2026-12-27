import { RAW_FIRST_BYTE_TIMEOUT } from '../../../shared/i18n/backgroundTaskStop';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../shared/constants';
import { AgentFailureCode } from '../../../shared/contract/agentFailure';
import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { createLogger } from '../infra/logger';
import type { SessionCommandTask } from './sessionCommandCenter';
import { composeExpandedDetailText } from './sessionTaskOutcomeFields';

const logger = createLogger('SessionCommandCenter');

// Persist the user-facing receipt, keeping the diagnostic text on the live task for the wake.
export function terminalReceiptProjection(task: SessionCommandTask): SessionCommandTask {
  return task.status === 'failed' && task.executedActions?.length && task.stopped?.kind === 'error'
    && !task.rawDetail && !task.verdict && !task.outcome && RAW_FIRST_BYTE_TIMEOUT.test(task.detail?.trim() ?? '')
    ? { ...task, resultDisplayText: task.stopped.content } : task;
}

export function projectSessionCommandTask(task: SessionCommandTask, terminal: boolean, permissionRoleId?: string): void {
  try {
    let reason = 'session_command_task_failed';
    if (task.leftoverPaths) reason = BACKGROUND_TASK_DELETE_INCOMPLETE;
    else if (task.stopped?.kind === 'step_cap') reason = AgentFailureCode.StepCapReached;
    getBackgroundTaskLedger().upsertTask({
      id: task.id,
      kind: 'session_command_task',
      source: 'session_command_center',
      sessionId: task.sessionId,
      parentTurnId: task.parentTurnId,
      toolCallId: task.toolCallId,
      runId: task.id,
      title: task.title,
      summary: task.summary,
      status: task.browserTakeoverWaiting ? 'failed' : task.status === 'cancelling' ? 'running' : task.status,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      startedAt: task.status === 'running' ? task.updatedAt : undefined,
      completedAt: terminal ? task.updatedAt : undefined,
      progress: task.progress,
      ...(task.leftoverPaths ? { leftoverPaths: task.leftoverPaths, deletePrivacyFolder: task.deletePrivacyFolder } : {}),
      ...(task.sentActions ? { sentActions: true } : {}),
      ...(task.browserTakeoverWaiting ? { failure: { message: task.detail ?? '', reason: BACKGROUND_TASK_BROWSER_TAKEOVER } }
        : task.status === 'failed' && task.detail
        ? { failure: { message: task.detail, reason, ...(task.outcome ? { outcome: task.outcome } : {}), ...(task.verdict ? { verdict: task.verdict } : {}) } }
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
        ...(terminal && task.detail
          ? { resultMarkdown: composeExpandedDetailText(task) }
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
