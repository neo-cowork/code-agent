// ============================================================================
// taskManagerBackgroundRun - 独立后台 run 启动（自 TaskManager.ts 拆出）
// ============================================================================

import type { AgentEvent, Message, MessageMetadata } from '../../shared/contract';
import type { WorkspaceScope } from '../../shared/contract/project';
import type { AgentOrchestrator } from '../agent/agentOrchestrator';
import { captureRunStartFileEvidence, captureWorkspaceSnapshot } from '../agent/workspaceSnapshot';
import { recoverDelegatedUserRuleContext } from '../services/commandCenter/sessionCommandTaskMarker';
import type { BackgroundRunOptions } from './backgroundApproval';
import { BackgroundDenialTimeout } from './backgroundDenialTimeout';
import type { BackgroundRunEventFilter } from './backgroundRunEventFilter';
import { backgroundRunError, releaseBackgroundRun, resolveBackgroundRunCompletion, resolveParkedBrowserTakeoverCompletion } from './backgroundRunFinish';
import { backgroundTaskRunOptions } from './backgroundTaskRunOptions';
import { BrowserTakeoverErrors } from './browserTakeoverErrors';
import type { BackgroundTaskRun, TaskManagerEventType } from './taskManagerTypes';

export interface StartTaskManagerBackgroundRunDeps {
  initialized: boolean;
  backgroundRuns: Map<string, BackgroundTaskRun>;
  outcomeEventFilter: BackgroundRunEventFilter;
  backgroundPermissionOwners: Map<string, string>;
  createOrchestrator: (
    sessionId: string,
    eventKey: string,
    title?: string,
    questionTaskName?: string,
    confirmBeforeRun?: boolean,
    denial?: BackgroundDenialTimeout,
    takeover?: BrowserTakeoverErrors,
  ) => AgentOrchestrator;
  emitEvent: (type: TaskManagerEventType, sessionId: string, data?: unknown) => void;
  trackEventHandling: (sessionId: string, handling: Promise<void>) => Promise<void>;
  handleAgentEvent: (sessionId: string, event: AgentEvent, eventKey?: string) => Promise<void>;
}

/**
 * 在同一会话下启动一个独立后台 run。生命周期与控制键是 taskId，消息与审批仍归属
 * 原 sessionId；run 注册为 auxiliary，因此不会抢走会话主 run 的控制句柄。
 */
export async function startTaskManagerBackgroundRun(
  deps: StartTaskManagerBackgroundRunDeps,
  taskId: string,
  sessionId: string,
  message: string,
  attachments?: unknown[],
  { isLaunchCancelled, ...options }: BackgroundRunOptions & { isLaunchCancelled?: () => boolean } = { mode: 'normal' },
  messageMetadata?: MessageMetadata,
  workspaceScope?: WorkspaceScope,
  title?: string,
  questionTaskName?: string,
): Promise<void> {
  if (!deps.initialized) {
    throw new Error('TaskManager not initialized. Call initialize() first.');
  }
  if (deps.backgroundRuns.has(taskId)) throw new Error(`Background task ${taskId} is already running`);

  const session = await (await import('./backgroundTaskSessionContext')).getBackgroundTaskSessionContext(sessionId);
  // Shutdown can settle an admitted slot while its session is loading, before backgroundRuns owns it.
  if (isLaunchCancelled?.()) return;
  const delegatedContext = options?.delegatedUserRuleContext ?? recoverDelegatedUserRuleContext(sessionId, taskId);

  const inheritedMessageIds = new Set(session?.messages.map((message) => message.id));
  const startedAt = Date.now();
  const baseline = session?.workingDirectory ? captureWorkspaceSnapshot(session.workingDirectory) : undefined;
  const runStartEvidence = session?.workingDirectory ? captureRunStartFileEvidence(session.workingDirectory, message) : undefined;
  const completionForRun = (): ReturnType<typeof resolveBackgroundRunCompletion> => resolveBackgroundRunCompletion(orchestrator, inheritedMessageIds, session?.workingDirectory, sessionId, baseline, runStartEvidence, taskId, options?.requestedOutputs, startedAt);
  const denial = new BackgroundDenialTimeout(taskId, completionForRun);
  const takeover = new BrowserTakeoverErrors((): Message[] => orchestrator.getMessages().filter(m => !inheritedMessageIds.has(m.id)));
  const orchestrator = deps.createOrchestrator(sessionId, taskId, title, questionTaskName, options?.confirmBeforeRun, denial, takeover);
  // workspaceScope 仍可缺省：无项目后台 run 可以继续执行读任务，但不会获得写边界。
  if (workspaceScope) orchestrator.setWorkspaceScopeAuthority(workspaceScope);

  if (session?.messages.length) orchestrator.setMessages(session.messages);
  if (session?.workingDirectory) {
    orchestrator.setWorkingDirectory(session.workingDirectory, { syncWorkspaceServices: false });
  }

  deps.backgroundRuns.set(taskId, {
    taskId, sessionId, orchestrator, status: 'running',
    delegatedRole: delegatedContext && { roleId: delegatedContext.roleId },
  });
  deps.emitEvent('task_started', sessionId, { taskId });
  try {
    await orchestrator.sendMessage(
      message,
      attachments,
      backgroundTaskRunOptions(options, delegatedContext, delegatedContext ? taskId : undefined),
      messageMetadata,
    );
    const live = deps.backgroundRuns.get(taskId);
    if (live?.status === 'cancelling') {
      deps.emitEvent('task_cancelled', sessionId, { taskId, ...(live.cancellationReason ? { cancellationReason: live.cancellationReason } : {}) });
    } else {
      const completion = denial.resolve() ?? completionForRun();
      if (completion.type === 'task_waiting_for_user') takeover.settle(true);
      deps.emitEvent(completion.type, sessionId, { taskId, ...completion.data });
    }
  } catch (error) {
    const live = deps.backgroundRuns.get(taskId);
    if (live?.status === 'cancelling') {
      deps.emitEvent('task_cancelled', sessionId, { taskId, ...(live.cancellationReason ? { cancellationReason: live.cancellationReason } : {}) });
    } else {
      const completion = (error instanceof Error ? denial.resolve(error) : undefined)
        ?? resolveParkedBrowserTakeoverCompletion(orchestrator, inheritedMessageIds, session?.workingDirectory, sessionId);
      if (completion?.type === 'task_waiting_for_user') takeover.settle(true);
      if (completion) deps.emitEvent(completion.type, sessionId, { taskId, ...completion.data });
      else deps.emitEvent('task_error', sessionId, { taskId, ...backgroundRunError(error) });
    }
  } finally {
    for (const event of takeover.settle(false)) void deps.trackEventHandling(sessionId, deps.handleAgentEvent(sessionId, event, taskId));
    releaseBackgroundRun(taskId, deps.backgroundRuns, deps.outcomeEventFilter, deps.backgroundPermissionOwners);
  }
}
