import type { AgentTreeNodeStatus } from '@shared/contract/agentTree';
import { resolveAgentNodeOutcomeKey } from '../i18n/outcomeWords';
import type { LastToolFailure, LastToolStep, Task } from '@shared/contract/backgroundTask';
import type { TaskProgressData, ToolStepStatus } from '@shared/contract';
import type { PermissionRequest } from '@shared/contract/permission';
import { findConnectorToolMetadata } from '@shared/contract/workbenchTools';
import type { Translations } from '../i18n';
import { classifyToolCall, humanizeToolStep } from './humanizeToolStep';
import { humanizeToolError, type HumanizedToolError } from './toolExecutionPresentation';
import type { SessionPermissionNeedsInputState } from './sessionNeedsInput';
import { isShellBackgroundTask, notDoneOutcome } from './agentFailureCopy';

/**
 * lastToolFailure 只在任务终态展示（N-MEDIA-GEN-MUSIC-FALLBACK-FU1）：运行中不亮——
 * 中间的失败步不给用户看，host 也可能马上清掉它（同名工具后续成功）。
 * cancelled 不算：那是用户自己的动作，有自己的故事，不叠工具失败叙事。
 */
const LAST_TOOL_FAILURE_VISIBLE_STATUSES: ReadonlySet<string> = new Set([
  'failed',
  'completed',
  'expired',
  'orphaned',
]);

/** 后台任务终态：过了这些档就不再有新工具步（delegationPresentation 同表唯一源）。 */
const TASK_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'cancelled',
  'expired',
  'orphaned',
]);

/** A helper handoff and the managed process it launched share a recorded Bash call. */
export function duplicateManagedProcessRows(tasks: readonly Task[]): Set<Task> {
  const processesByCall = new Map(tasks.flatMap((task) => (
    isShellBackgroundTask(task) && task.sessionId && task.toolCallId
      ? [[JSON.stringify([task.sessionId, task.toolCallId]), task] as const] : []
  )));
  const duplicates = new Set<Task>();
  for (const helper of tasks) {
    // Failures and approval holds can describe work beyond the shell step.
    if (helper.source !== 'session_command_center' || notDoneOutcome(helper)
      || (helper.status !== 'running' && helper.status !== 'completed')) continue;
    for (const step of helper.progress?.bashSteps ?? []) {
      const process = step.callId && processesByCall.get(JSON.stringify([helper.sessionId, step.callId]));
      if (!process) continue;
      // Keep ownership and retry controls on the helper if the process failed to run.
      // A process its time limit ended says why only on its own row once the helper has gone on.
      if (process.status === 'failed') {
        if (process.metadata?.commandTimedOut !== true || helper.metadata?.commandTimedOut === true) duplicates.add(process);
      }
      // A later step can need approval or a separate stop action while the process keeps running.
      // A helper whose command hit its time limit reports no current step. An earlier process does not stand for it.
      else if (helper.status === 'completed' || (helper.metadata?.commandTimedOut !== true && (!helper.progress?.lastToolStep?.callId
        || helper.progress.lastToolStep.callId === step.callId))) duplicates.add(helper);
    }
  }
  return duplicates;
}

/**
 * A background helper reports its steps on the session's own progress line. After its command was stopped at the
 * time limit, "running a command" there reads as that command still running, so the line names the helper instead.
 */
export function progressAfterTimeLimit(
  progress: TaskProgressData | null,
  sessionId: string | null,
  tasks: readonly Task[],
): TaskProgressData | null {
  const callId = progress?.toolCallId;
  if (!callId) return progress;
  const helper = tasks.find((task) => task.sessionId === sessionId && task.metadata?.commandTimedOut === true
    && !isTaskTerminalStatus(task.status) && task.progress?.bashSteps?.some((step) => step.callId === callId));
  return helper ? { ...progress, step: helper.title } : progress;
}

export function isLastToolFailureVisible(status: string | undefined): boolean {
  return status !== undefined && LAST_TOOL_FAILURE_VISIBLE_STATUSES.has(status);
}

/**
 * 终态任务的 lastToolFailure → 人话出路。复用聊天流那套 humanizeToolError 的
 * code 登记文案（含 {alternatives} 插值），不另维护一份翻译。
 */
export function describeLastToolFailure(
  failure: LastToolFailure | undefined,
  t: Translations,
): HumanizedToolError | undefined {
  if (!failure) return undefined;
  return humanizeToolError(undefined, failure.tool, t, {
    code: failure.code,
    ...(failure.alternatives ? { alternatives: failure.alternatives } : {}),
  }) ?? undefined;
}

export function describeLastToolStep(
  step: LastToolStep | undefined,
  t: Translations,
  status: ToolStepStatus = 'completed',
): string | undefined {
  if (!step) return undefined;
  const targetArgs = step.target || step.action
    ? {
      ...(step.description ? { description: step.description } : {}),
      file_path: step.target,
      output_path: step.target,
      path: step.target,
      notebook_path: step.target,
      command: step.target,
      agentId: step.target,
      target: step.target,
      ...(step.action ? { action: step.action } : {}),
    }
    : undefined;
  return humanizeToolStep(step.tool, targetArgs, t, undefined, status, undefined, step.notRun ? { skipped: true } : undefined);
}

// ============================================================================
// 后台代理活动行的状态推导（N-APPROVAL-PENDING-STATUS-COPY）
// ----------------------------------------------------------------------------
// LastToolStep 由 host 在工具 START 时写（task_progress），结果到达后按同一 callId
// 补 failed/notRun/succeeded。聊天任务行和成员页共用以下推导。
// 未落结局的文件变更只有在目标完成时才沿用旧记录的完成词形。

/** 终态判定：任务不再产生新的工具步。 */
export function isTaskTerminalStatus(status: string | undefined): boolean {
  return TASK_TERMINAL_STATUSES.has(status ?? '');
}

/** 终态判定（agentTree 节点）：completed 或各失败/强停档。 */
export function isAgentNodeTerminalStatus(status: AgentTreeNodeStatus | undefined): boolean {
  return status !== undefined && resolveAgentNodeOutcomeKey(status) !== 'working';
}

/** 任务 id / runId / metadata.childRunId：审批请求 agentId/runId 命中任一即同一个代理。 */
export function taskActivityIds(task: Task): string[] {
  const childRunId = task.metadata?.childRunId;
  return [task.id, task.runId, ...(typeof childRunId === 'string' ? [childRunId] : [])]
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

export function hasPendingActivityApproval(
  activityIds: readonly string[],
  sessionId: string | null | undefined,
  permission?: SessionPermissionNeedsInputState | null,
  matchesRequest?: (request: PermissionRequest) => boolean,
): boolean {
  // 请求点名本目标的三条键路：顶层 agentId / runId（applyMemberHolds 同款），以及
  // turnOrigin[].runId（ADR-067：delegate_task 的审批卡不带顶层 agentId/runId，
  // 发起轮的 runId 即任务的 id/runId——真机 mail_send 卡实证，见任务书背景）。
  const namesThisTarget = (request: PermissionRequest | null | undefined): boolean => {
    if (!request || request.resolved) return false;
    if (matchesRequest && !matchesRequest(request)) return false;
    const requestIds = [
      request.agentId,
      request.runId,
      ...(request.turnOrigin ?? []).map((origin) => origin.runId),
    ];
    return requestIds.some((id) => id !== undefined && activityIds.includes(id));
  };
  const pendingInScope = sessionId
    ? permission?.pendingPermissionSessionId === sessionId
    : true;
  if (pendingInScope && namesThisTarget(permission?.pendingPermissionRequest)) return true;
  const queues = permission?.queuedPermissionRequests;
  const queued = sessionId ? queues?.[sessionId] ?? [] : Object.values(queues ?? {}).flat();
  return queued.some(namesThisTarget);
}

const isBashTool = (tool: string): boolean => tool === 'Bash' || tool === 'bash';

export function resolveAgentActivityStepStatus(input: {
  step: LastToolStep | undefined;
  working: boolean;
  endedWithoutCompletion?: boolean;
  activityIds: readonly string[];
  sessionId?: string | null;
  permission?: SessionPermissionNeedsInputState | null;
}): ToolStepStatus {
  const { step, working, activityIds, sessionId, permission } = input;
  if (!step) return 'completed';
  if (hasPendingActivityApproval(activityIds, sessionId, permission, (request) => request.tool === step.tool)) {
    return 'pending-approval';
  }
  if (step.failed) return 'failed';
  if (step.notRun) return 'completed'; // describeLastToolStep uses the skipped wording.
  const kind = classifyToolCall(step.tool, { action: step.action });
  if (kind === 'write' || kind === 'append' || kind === 'edit' || kind === 'office') {
    if (step.succeeded) return 'completed';
    if (working) return 'running';
    if (input.endedWithoutCompletion) return 'pending-approval';
  }
  if (working && isBashTool(step.tool) && !step.succeeded) return 'running';
  if (working && findConnectorToolMetadata(step.tool)?.action) return 'running';
  return 'completed';
}

export function isDelegationTool(name: string): boolean {
  return name === 'delegate_task' || name === 'spawn_agent' || name === 'delegate_session';
}
