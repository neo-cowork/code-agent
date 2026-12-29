import { projectItemRun } from './sessionItems';
import { BACKGROUND_TASK_BROWSER_TAKEOVER, BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../shared/constants';
import { AgentFailureCode } from '../../../shared/contract/agentFailure';
import { getBackgroundTaskLedger } from '../../task/backgroundTaskLedger';
import { createLogger } from '../infra/logger';
import type { OwnWrites } from './fileOrigins';
import type { SessionCommandTask } from './sessionCommandCenter';
import { composeExpandedDetailText } from './sessionTaskOutcomeFields';

const logger = createLogger('SessionCommandCenter');

/** `own` is what the run can prove it wrote, `interrupted` that the app was quit while it worked. */
type ProjectedTask = SessionCommandTask & { own?: OwnWrites; interrupted?: boolean };

export function projectSessionCommandTask(task: ProjectedTask, terminal: boolean, permissionRoleId?: string): void {
  projectItemRun(task, terminal);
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
      ...(task.browserTakeoverWaiting ? { failure: { message: task.detail ?? '', reason: BACKGROUND_TASK_BROWSER_TAKEOVER } }
        : task.status === 'failed' && task.detail
        ? { failure: { message: task.detail, reason, ...(task.outcome ? { outcome: task.outcome } : {}), ...(task.verdict ? { verdict: task.verdict } : {}) } }
        : {}),
      metadata: {
        ...(terminal && task.outcome && { itemOutcome: task.outcome.status }),
        // An item that misses this projection reads the delivered paths back from here.
        ...(terminal && task.deliverableArtifacts?.length && { itemFiles: task.deliverableArtifacts.map(({ path, role }) => ({ path, role })) }),
        ...(terminal && task.own?.calls.length && { itemWrites: { calls: task.own.calls, files: task.own.files.map(({ path, at }) => ({ path, at })) } }),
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
