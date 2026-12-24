import type { SubagentResult } from '../subagentExecutorTypes';
import type { SubagentEventPort, SubagentExecutionContext } from '../subagentExecutorTypes';
import { getSpawnGuard, type ManagedAgent } from '../spawnGuard';
import type { MultiagentExecutionResult } from '../multiagentExecutionTypes';
import { createSingleSpawnRunId, type SwarmAgentContextSnapshot, type SwarmRunScope } from '../../../shared/contract/swarm';
import { getBackgroundSubagentRegistry } from '../backgroundSubagentRegistry';
import { scheduleBackgroundSubagentIdleWake } from '../backgroundSubagentIdleWake';
import { getSwarmEventEmitter } from '../swarmEventPublisher';
import { registerSingleSpawnVisibility } from '../singleSpawnVisibilityRegistry';
import { cleanupAgentWorktree, discardAgentWorktree } from '../agentWorktree';
import { AgentFailureCode, isAgentFailureCode } from '../../../shared/contract/agentFailure';
import { isKnownCancellationReason } from '../../../shared/contract/cancellation';
import { SUBAGENT_EXECUTION_TIMEOUTS } from '../../../shared/constants';
import { getSubagentExecutionTimeout } from '../subagentExecutorCancellation';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('SpawnAgentForegroundBackground');

export function resolveForegroundBlockingBudgetMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return SUBAGENT_EXECUTION_TIMEOUTS.FOREGROUND_TO_BACKGROUND_BUDGET;
  }
  return Math.max(1, Math.floor(value));
}

export function validateForegroundBlockingBudget(
  agentName: string,
  foregroundBlockingBudgetMs: number,
): MultiagentExecutionResult | undefined {
  const roleExecutionTimeout = getSubagentExecutionTimeout(agentName);
  if (foregroundBlockingBudgetMs < roleExecutionTimeout) return undefined;
  return {
    success: false,
    error: `foregroundBlockingBudgetMs must be less than role execution timeout (${foregroundBlockingBudgetMs} >= ${roleExecutionTimeout})`,
    metadata: {
      failureCode: AgentFailureCode.InvalidArguments,
      foregroundBlockingBudgetMs,
      roleExecutionTimeout,
    },
  };
}

export async function raceForegroundBlockingBudget(
  promise: Promise<SubagentResult>,
  foregroundBlockingBudgetMs: number,
): Promise<{ kind: 'result'; result: SubagentResult } | { kind: 'timeout' }> {
  let foregroundTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((result) => ({ kind: 'result' as const, result })),
      new Promise<{ kind: 'timeout' }>((resolve) => {
        foregroundTimer = setTimeout(() => resolve({ kind: 'timeout' }), foregroundBlockingBudgetMs);
      }),
    ]);
  } finally {
    if (foregroundTimer) clearTimeout(foregroundTimer);
  }
}

export function resolveSingleSpawnRunScope(
  context: Pick<SubagentExecutionContext, 'sessionId' | 'runId' | 'swarmRunScope'>,
  treeId: string,
  localAgentId: string,
): SwarmRunScope | undefined {
  if (context.swarmRunScope) return context.swarmRunScope;
  if (!context.sessionId) return undefined;
  return {
    sessionId: context.sessionId,
    runId: createSingleSpawnRunId(localAgentId),
    treeId,
    ...(context.runId ? { parentNativeRunId: context.runId } : {}),
  };
}

interface BackgroundSnapshotRelay {
  readonly onContextSnapshot: (snapshot: SwarmAgentContextSnapshot) => void;
  attach(forward: (snapshot: SwarmAgentContextSnapshot) => void): void;
  close(): void;
}

export function createBackgroundSnapshotRelay(
  chained?: (snapshot: SwarmAgentContextSnapshot) => void,
  abortSignal?: AbortSignal,
): BackgroundSnapshotRelay {
  let latest: SwarmAgentContextSnapshot | undefined;
  let forwarder: ((snapshot: SwarmAgentContextSnapshot) => void) | undefined;
  let closed = false;

  const close = (): void => {
    if (closed) return;
    closed = true;
    latest = undefined;
    forwarder = undefined;
    abortSignal?.removeEventListener('abort', close);
  };

  if (abortSignal?.aborted) {
    closed = true;
  } else {
    abortSignal?.addEventListener('abort', close, { once: true });
  }

  return {
    onContextSnapshot(snapshot: SwarmAgentContextSnapshot): void {
      chained?.(snapshot);
      if (closed) return;
      if (forwarder) {
        forwarder(snapshot);
      } else {
        latest = snapshot;
      }
    },
    attach(forward: (snapshot: SwarmAgentContextSnapshot) => void): void {
      if (closed) return;
      forwarder = forward;
      if (latest) {
        const buffered = latest;
        latest = undefined;
        forward(buffered);
      }
    },
    close,
  };
}

export function publishBackgroundSubagentVisibility(options: {
  promise: Promise<SubagentResult>;
  scope?: SwarmRunScope;
  agentId: string;
  agentName: string;
  role: string;
  task: string;
  startedAt: number;
  ownsRunLifecycle: boolean;
  publisher?: string;
  snapshotRelay?: BackgroundSnapshotRelay;
}): void {
  const { promise, scope, agentId, agentName, role, task, startedAt, ownsRunLifecycle, snapshotRelay } = options;
  if (!scope) {
    snapshotRelay?.close();
    return;
  }

  const unregisterVisibility = ownsRunLifecycle
    ? registerSingleSpawnVisibility(scope, agentId)
    : undefined;
  const emitter = getSwarmEventEmitter();
  if (ownsRunLifecycle) emitter.started(scope, 1, options.publisher);
  emitter.agentAdded(scope, { id: agentId, name: agentName, role, dispatchedTask: task });
  emitter.agentUpdated(scope, agentId, { status: 'running', startTime: startedAt });
  snapshotRelay?.attach((contextSnapshot) => {
    emitter.agentUpdated(scope, agentId, { status: 'running', contextSnapshot });
  });

  const finishRun = (failed: boolean): void => {
    if (!ownsRunLifecycle) return;
    emitter.completed(scope, {
      total: 1,
      completed: failed ? 0 : 1,
      failed: failed ? 1 : 0,
      parallelPeak: 1,
      totalTime: Math.max(0, Date.now() - startedAt),
    });
  };

  void promise.then(
    (result) => {
      snapshotRelay?.close();
      if (result.success) {
        emitter.agentCompleted(scope, agentId, result.output, result.filesChanged);
        finishRun(false);
        unregisterVisibility?.();
        return;
      }
      if (result.cancellationReason) {
        emitter.agentCancelled(scope, agentId, result.error || result.cancellationReason);
      } else {
        emitter.agentFailed(scope, agentId, result.error || 'Subagent failed');
      }
      finishRun(true);
      unregisterVisibility?.();
    },
    (error) => {
      snapshotRelay?.close();
      emitter.agentFailed(scope, agentId, error instanceof Error ? error.message : String(error));
      finishRun(true);
      unregisterVisibility?.();
    },
  );
}

export function adoptForegroundSubagent(options: {
  promise: Promise<SubagentResult>;
  agentId: string;
  agentName: string;
  completionTitle: string;
  role: string | undefined;
  context: SubagentExecutionContext;
  treeId: string;
  task: string;
  agentStartedAt: number;
  foregroundBlockingBudgetMs: number;
  childEvents: SubagentEventPort;
  snapshotRelay?: BackgroundSnapshotRelay;
}): MultiagentExecutionResult {
  const { promise, agentId, agentName, role, context, treeId, task, agentStartedAt, foregroundBlockingBudgetMs, childEvents, snapshotRelay } = options;
  childEvents.detached = true;
  const visibilityScope = resolveSingleSpawnRunScope(context, treeId, agentId);
  registerDetachedSubagent(options);
  publishBackgroundSubagentVisibility({
    promise,
    scope: visibilityScope,
    agentId,
    agentName,
    role: role || 'dynamic',
    task,
    startedAt: agentStartedAt,
    ownsRunLifecycle: !context.swarmRunScope,
    publisher: 'adoptForegroundSubagent',
    snapshotRelay,
  });
  return {
    success: true,
    output: `Agent [${agentName}] exceeded foreground budget and continues in background:
- task_id=${agentId}
- status=running
- foreground_budget_ms=${foregroundBlockingBudgetMs}

Use collect_agent("${agentId}") to fetch the result.`,
    metadata: {
      agentId,
      taskId: agentId,
      background: true,
      transferredToBackground: true,
      foregroundBlockingBudgetMs,
      ...(visibilityScope ?? {}),
    },
  };
}

export function registerDetachedSubagent(options: {
  promise: Promise<SubagentResult>;
  agentId: string;
  completionTitle: string;
  role: string | undefined;
  context: SubagentExecutionContext;
  treeId: string;
  agentStartedAt: number;
  abort?: () => void;
}): void {
  const { promise, agentId, completionTitle, role, context, treeId, agentStartedAt, abort } = options;
  getBackgroundSubagentRegistry().adopt(promise, {
    completionFacts: context.completionFacts,
    agentId,
    title: completionTitle,
    completionKind: 'user_visible',
    sessionId: context.sessionId,
    ...(context.runId ? { runId: context.runId } : {}),
    ...(treeId ? { treeId } : {}),
    role: role || 'dynamic',
    startedAt: agentStartedAt,
    abort,
    suppressIdleWake: Boolean(context.suppressBackgroundSubagentIdleWake),
    ...(context.suppressBackgroundSubagentIdleWake ? {
      suppressReason: 'goal-loop' as const,
      // The goal loop receives the scoped SpawnGuard reminder in its next inference.
      ...(!context.swarmRunScope ? { completionNotificationGate: { suppress: true } } : {}),
    } : {}),
    onComplete: scheduleBackgroundSubagentIdleWake,
  });
  const managed = getSpawnGuard().get(agentId);
  if (managed) {
    managed.background = true;
    managed.completionByBackgroundRegistry = !context.swarmRunScope && !context.suppressBackgroundSubagentIdleWake;
  }
}

/**
 * 审批被真人拒绝 / 被收回而结束的子代理（abort 原因是失败码，见 subagentToolRuntime.requestPermission）不是
 * 「取消」：它在 worktree 里已经写下的改动按正常收尾保留待合并，不能像用户 Stop 那样整棵丢弃。
 */
function endedByWithheldApproval(abortReason: unknown): boolean {
  return isAgentFailureCode(abortReason) && !isKnownCancellationReason(abortReason);
}

export function delegateSpawnAgentWorktreeCleanup(options: {
  guard: { onComplete(callback: (agent: ManagedAgent) => void | Promise<void>): void };
  agentId: string;
  repoPath: string;
  worktreeInfo: { worktreePath: string; baseCommit: string };
  isFinalized: () => boolean;
  markFinalized: () => void;
  /** 清理结果的人话注记（只含分支名，不含绝对路径），供后台完成通知带回父会话。 */
  onSettled?: (worktreeNote: string) => void;
}): void {
  const { guard, agentId, repoPath, worktreeInfo, isFinalized, markFinalized, onSettled } = options;
  guard.onComplete(async (completedAgent) => {
    if (completedAgent.id !== agentId || isFinalized()) return;
    completedAgent.completion?.getFacts?.()?.settle(completedAgent.result?.filesChanged);
    if ((completedAgent.status === 'cancelled' || completedAgent.status === 'killed')
      && !endedByWithheldApproval(completedAgent.abortController?.signal.reason)) {
      await discardAgentWorktree(agentId, worktreeInfo.worktreePath, repoPath);
      markFinalized();
      onSettled?.('\n- Worktree: discarded after cancellation');
      return;
    }
    const cleanup = await cleanupAgentWorktree(agentId, worktreeInfo.worktreePath, repoPath, worktreeInfo.baseCommit);
    markFinalized();
    onSettled?.(cleanup.hasChanges
      ? `\n- Worktree: preserved (branch: ${cleanup.branchName}) — review and merge changes`
      : '\n- Worktree: auto-cleaned (no changes)');
  });
}

/**
 * 后台完成通知要带上 worktree 结果：等委派的清理跑完，把分支注记并进子代理结果。
 * 清理迟迟不回（或从未触发）时不无限挂住完成通知，超时后原样放行并留痕。
 */
export function withBackgroundWorktreeNote(
  promise: Promise<SubagentResult>,
  noteSettled: Promise<string>,
  agentId: string,
): Promise<SubagentResult> {
  return promise.then(async (result) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const note = await Promise.race([
      noteSettled,
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve(''), SUBAGENT_EXECUTION_TIMEOUTS.BACKGROUND_WORKTREE_NOTE_WAIT);
      }),
    ]).finally(() => { if (timer) clearTimeout(timer); });
    if (!note) {
      logger.warn('Background worktree note unavailable; completion delivered without branch info', {
        agentId,
        reason: 'worktree_cleanup_not_settled',
      });
      return result;
    }
    return result.success
      ? { ...result, output: `${result.output}${note}` }
      : { ...result, error: `${result.error ?? ''}${note}` };
  });
}

export async function finalizeForegroundSpawnAgentWorktree(options: {
  agentId: string;
  repoPath: string;
  worktreeInfo?: { worktreePath: string; branchName: string; baseCommit: string };
  result: SubagentResult;
  aborted: boolean;
  abortReason?: unknown;
}): Promise<{ worktreeNote: string; finalized: boolean }> {
  const { agentId, repoPath, worktreeInfo, result, aborted, abortReason } = options;
  if (!worktreeInfo) return { worktreeNote: '', finalized: false };
  if ((result.cancellationReason || aborted) && !endedByWithheldApproval(abortReason)) {
    await discardAgentWorktree(agentId, worktreeInfo.worktreePath, repoPath);
    return { worktreeNote: '\n- Worktree: discarded after cancellation', finalized: true };
  }
  const cleanup = await cleanupAgentWorktree(agentId, worktreeInfo.worktreePath, repoPath, worktreeInfo.baseCommit);
  return {
    finalized: true,
    worktreeNote: cleanup.hasChanges
      ? `\n- Worktree: preserved at ${cleanup.worktreePath} (branch: ${cleanup.branchName}) — review and merge changes`
      : '\n- Worktree: auto-cleaned (no changes)',
  };
}
