// ============================================================================
// ParallelAgentWorktree - Per-member git worktree isolation & resume helpers
// ============================================================================
// Extracted from ParallelAgentCoordinator to keep the coordinator focused and
// within max-lines bounds. Handles:
// - Automatic git worktree isolation for writable parallel members
// - Zero-overhead bypass for readonly roles
// - Preserved worktree cleanup / retention for review
// - Context carryover & readonly enforcement on in-place member resume
// ============================================================================

import { AgentFailureCode, inferAgentFailureCode } from '../../shared/contract/agentFailure';
import { getPredefinedAgent } from './agentDefinition';
import {
  cleanupAgentWorktree,
  discardAgentWorktree,
  getAgentWorktreeArtifact,
  isValidAgentWorktree,
  resolveAgentWorktreeIsolation,
} from './agentWorktree';
import { forkSubagentEventPort } from './backgroundSubagentLiveProgress';
import { externalEngineFollowUpFailure, resolveMemberEngine } from './memberRuntimeEngine';
import { isToolWriteReadonlyRole, READONLY_TOOL_DENYLIST } from './routingToolPolicy';
import { getSpawnGuard, type AgentMessage } from './spawnGuard';
import { withTimeout } from '../services/infra/timeoutController';
import { createLogger } from '../services/infra/logger';
import { stripWorkdirPrefix, withWorkdirPrefix } from './workdirPrefix';
import type { SwarmRunScope } from '../../shared/contract/swarm';
import type { AgentTeamDurableController } from './agentTeamDurableTypes';
import type { SubagentExecutorPort } from './subagentExecutorPort';
import type { SubagentExecutionContext } from './subagentExecutorTypes';
import type { AgentTask, AgentTaskResult, TaskProgressEvent } from './parallelAgentCoordinatorTypes';

export interface MemberWorktreeRecord {
  worktreePath: string;
  worktreeBranch?: string;
  parentWorktreePath: string;
  baseCommit?: string;
  reused?: boolean;
}

export interface MemberWorktreeCreatedEvent {
  taskId: string;
  role: string;
  worktreePath: string;
  worktreeBranch: string;
  parentWorktreePath: string;
}

export interface MemberFollowUpTurn {
  userMessage: string;
  assistantOutput?: string;
  timestamp: number;
}

const logger = createLogger('ParallelAgentWorktree');

function tryGetPredefinedAgent(role: string) {
  try {
    return getPredefinedAgent(role);
  } catch {
    return undefined;
  }
}

function isParallelTaskReadonly(task: AgentTask): boolean {
  if (task.check) return true;
  if (typeof task.readonly === 'boolean') return task.readonly;
  return isToolWriteReadonlyRole(task.role, tryGetPredefinedAgent(task.role));
}

export async function prepareParallelTaskWorktree(input: {
  task: AgentTask;
  cwd: string;
  recoveredWorktreePath?: string;
  existing?: MemberWorktreeRecord;
}): Promise<
  | { ok: true; worktree?: MemberWorktreeRecord; created?: boolean }
  | { ok: false; error: string; failureCode: AgentFailureCode }
> {
  const { task, cwd, recoveredWorktreePath, existing } = input;
  if (recoveredWorktreePath) {
    return {
      ok: true,
      worktree: {
        worktreePath: recoveredWorktreePath,
        worktreeBranch: existing?.worktreeBranch ?? task.worktreeBranch,
        parentWorktreePath: existing?.parentWorktreePath ?? task.parentWorktreePath ?? cwd,
        baseCommit: existing?.baseCommit,
        reused: true,
      },
    };
  }

  if (isParallelTaskReadonly(task)) {
    return { ok: true, worktree: undefined };
  }

  const candidatePath = existing?.worktreePath ?? task.worktreePath;
  if (candidatePath && await isValidAgentWorktree(candidatePath)) {
    const artifact = getAgentWorktreeArtifact(task.id);
    return {
      ok: true,
      worktree: {
        worktreePath: candidatePath,
        worktreeBranch: existing?.worktreeBranch ?? task.worktreeBranch ?? artifact?.branch,
        parentWorktreePath: existing?.parentWorktreePath ?? task.parentWorktreePath ?? artifact?.repoPath ?? cwd,
        baseCommit: existing?.baseCommit,
        reused: true,
      },
    };
  }

  const effectiveIsolation = await resolveAgentWorktreeIsolation({
    tools: task.tools,
    role: task.role,
    explicit: task.isolation,
    cwd,
  });
  if (effectiveIsolation !== 'worktree') {
    return { ok: true, worktree: undefined };
  }

  const { prepareSpawnAgentWorktree } = await import('./multiagentTools/spawnAgentWorktree');
  const prepared = await prepareSpawnAgentWorktree(
    task.id,
    cwd,
    { swarmRunScope: undefined, agentId: task.id },
    task.name ?? task.task,
  );
  if (!prepared.ok) {
    return {
      ok: false,
      error: prepared.failure.error || 'Failed to create worktree for parallel member',
      failureCode: AgentFailureCode.WorktreeCreateFailed,
    };
  }

  return {
    ok: true,
    created: true,
    worktree: {
      worktreePath: prepared.worktreeInfo.worktreePath,
      worktreeBranch: prepared.worktreeInfo.branchName,
      parentWorktreePath: cwd,
      baseCommit: prepared.worktreeInfo.baseCommit,
      reused: false,
    },
  };
}

export async function finalizeParallelTaskWorktree(input: {
  taskId: string;
  worktree?: MemberWorktreeRecord;
  cancelled: boolean;
}): Promise<MemberWorktreeRecord | undefined> {
  const { taskId, worktree, cancelled } = input;
  if (!worktree) return undefined;

  if (cancelled) {
    if (!worktree.reused) {
      await discardAgentWorktree(taskId, worktree.worktreePath, worktree.parentWorktreePath).catch((err) => {
        logger.warn('Failed to discard cancelled parallel member worktree', {
          taskId,
          worktreePath: worktree.worktreePath,
          error: err instanceof Error ? err.message : String(err),
        });
      });
      return undefined;
    }
    return worktree;
  }

  if (worktree.reused && !worktree.baseCommit) {
    return (await isValidAgentWorktree(worktree.worktreePath)) ? worktree : undefined;
  }

  const cleanup = await cleanupAgentWorktree(
    taskId,
    worktree.worktreePath,
    worktree.parentWorktreePath,
    worktree.baseCommit,
  );
  if (!cleanup.hasChanges) {
    return undefined;
  }

  return {
    ...worktree,
    worktreePath: cleanup.worktreePath ?? worktree.worktreePath,
    worktreeBranch: cleanup.branchName || worktree.worktreeBranch,
  };
}

export function rewritePromptForWorktree(prompt: string, worktreePath?: string): string {
  if (!worktreePath) return prompt;
  return withWorkdirPrefix(worktreePath, stripWorkdirPrefix(prompt));
}

function sanitizeResumedTaskTools(task: AgentTask, background: boolean): string[] {
  const guard = getSpawnGuard();
  const isReadonly = isParallelTaskReadonly(task);
  const disabled = new Set(
    isReadonly
      ? [...guard.getReadonlyDisabledTools(background), ...READONLY_TOOL_DENYLIST]
      : guard.getDisabledTools(background),
  );
  return task.tools.filter((tool) => !disabled.has(tool));
}

function buildResumedMemberPrompt(input: {
  originalTask: string;
  previousOutput: string;
  history: readonly MemberFollowUpTurn[];
  followUpMessage: string;
  cwd: string;
}): string {
  const cleanOriginal = stripWorkdirPrefix(input.originalTask).trim();
  const sections: string[] = [
    'You are resuming your completed team task in place with a follow-up request from the user.',
    `Original task:\n${cleanOriginal}`,
  ];
  if (input.previousOutput.trim()) {
    sections.push(`Your previous result:\n${input.previousOutput.trim()}`);
  }
  if (input.history.length > 0) {
    const transcript = input.history
      .map((turn, idx) => {
        const reply = turn.assistantOutput?.trim() ? `\nYour reply: ${turn.assistantOutput.trim()}` : '';
        return `Follow-up #${idx + 1}: ${turn.userMessage.trim()}${reply}`;
      })
      .join('\n\n');
    sections.push(`Prior follow-up turns:\n${transcript}`);
  }
  sections.push(`New follow-up request:\n${input.followUpMessage.trim()}`);
  return withWorkdirPrefix(input.cwd, sections.join('\n\n'));
}

export type MemberResumeEligibility =
  | { resumable: true; task: AgentTask; previousResult: AgentTaskResult }
  | { resumable: false; reason: 'not_found' | 'not_done' | 'cancelled' | 'external_engine' | 'not_resumable'; engineLabel?: string };

export function evaluateMemberResumeEligibility(input: {
  taskId: string;
  task?: AgentTask;
  coordinatorCancelled: boolean;
  isRunning: boolean;
  previousResult?: AgentTaskResult;
}): MemberResumeEligibility {
  const { taskId, task, coordinatorCancelled, isRunning, previousResult } = input;
  if (!task) return { resumable: false, reason: 'not_found' };
  if (coordinatorCancelled) return { resumable: false, reason: 'cancelled' };
  if (task.check || task.waitFor === 'observe') return { resumable: false, reason: 'not_resumable' };
  const externalFailure = externalEngineFollowUpFailure(resolveMemberEngine({ agentId: taskId, engine: task.engine }));
  if (externalFailure) return { resumable: false, reason: 'external_engine', engineLabel: externalFailure.engineLabel };
  if (isRunning) return { resumable: false, reason: 'not_done' };
  if (!previousResult) return { resumable: false, reason: 'not_done' };
  if (previousResult.cancelled) return { resumable: false, reason: 'cancelled' };
  if (!previousResult.success || previousResult.blocked) return { resumable: false, reason: 'not_resumable' };
  return { resumable: true, task, previousResult };
}

export async function executeResumedParallelMember(input: {
  taskId: string;
  task: AgentTask;
  previousResult: AgentTaskResult;
  followUpMessage: string;
  history: readonly MemberFollowUpTurn[];
  executionContext: SubagentExecutionContext;
  scope?: SwarmRunScope;
  background: boolean;
  waiterAgentId?: string;
  taskTimeout: number;
  isCancelled: () => boolean;
  isCancellationError: (errorMessage?: string) => boolean;
  getExecutor: () => Promise<SubagentExecutorPort>;
  durableController?: AgentTeamDurableController;
  existingWorktree?: MemberWorktreeRecord;
  drainMessages: () => Promise<AgentMessage[]>;
  ackMessages: () => Promise<void>;
  onWorktreeCreated: (event: MemberWorktreeCreatedEvent) => Promise<void>;
  onWorktreeSettled: (worktree: MemberWorktreeRecord | undefined) => void;
  onAbortController: (controller: AbortController | undefined) => void;
  onProgress?: (snapshot: TaskProgressEvent['snapshot']) => void;
  timestamp?: number;
}): Promise<{ result: AgentTaskResult; nextHistory?: MemberFollowUpTurn[] }> {
  const { taskId, task, previousResult, followUpMessage, history, executionContext } = input;
  const isReadonly = isParallelTaskReadonly(task);
  const tools = sanitizeResumedTaskTools(task, input.background);
  const preservedWorktree = input.existingWorktree ?? (previousResult.worktreePath ? {
    worktreePath: previousResult.worktreePath,
    worktreeBranch: previousResult.worktreeBranch,
    parentWorktreePath: previousResult.parentWorktreePath ?? executionContext.cwd,
    reused: true,
  } : undefined);
  const worktreePrep = await prepareParallelTaskWorktree({
    task: { ...task, readonly: isReadonly, tools },
    cwd: executionContext.cwd,
    existing: preservedWorktree,
  });
  if (!worktreePrep.ok) {
    const now = Date.now();
    return {
      result: {
        success: false, output: '', error: worktreePrep.error, toolsUsed: [], iterations: 0,
        taskId, role: task.role, startTime: now, endTime: now, duration: 0, failureCode: worktreePrep.failureCode,
      },
    };
  }
  const activeWorktree = worktreePrep.worktree;
  const effectiveCwd = activeWorktree?.worktreePath ?? executionContext.cwd;
  const resumedPrompt = buildResumedMemberPrompt({
    originalTask: task.task, previousOutput: previousResult.output, history, followUpMessage, cwd: effectiveCwd,
  });
  const resumeAbort = new AbortController();
  const startTime = Date.now();
  input.onAbortController(resumeAbort);
  if (activeWorktree) {
    input.onWorktreeSettled(activeWorktree);
    if (worktreePrep.created && activeWorktree.worktreeBranch) {
      await input.onWorktreeCreated({
        taskId, role: task.role, worktreePath: activeWorktree.worktreePath,
        worktreeBranch: activeWorktree.worktreeBranch, parentWorktreePath: activeWorktree.parentWorktreePath,
      });
    }
  }

  const guard = getSpawnGuard();
  const treeId = input.scope?.treeId || executionContext.spawnTreeId || executionContext.sessionId;
  let slotLease: { release: () => void } | undefined;
  try {
    await input.durableController?.prepareMemberResume?.(taskId, followUpMessage, input.timestamp ?? startTime).catch(() => undefined);
    slotLease = await guard.acquireSlot({
      treeId, scope: input.scope, timeoutMs: executionContext.spawnQueueTimeoutMs, signal: resumeAbort.signal,
    });
    const executor = await input.getExecutor();
    await input.durableController?.markNodeDispatched({ ...task, tools, readonly: isReadonly }).catch(() => undefined);
    const executionPromise = executor.execute({
      prompt: resumedPrompt,
      config: {
        name: task.name ?? task.role, explicitName: task.explicitName, roleId: task.role,
        systemPrompt: task.systemPrompt || '', availableTools: tools,
        maxIterations: task.maxIterations || 20, maxBudget: task.maxBudget,
      },
      context: {
        ...executionContext, cwd: effectiveCwd,
        ...(activeWorktree ? { worktreePath: activeWorktree.worktreePath } : { worktreePath: undefined }),
        ...(input.background ? { events: forkSubagentEventPort(executionContext.events, true) } : {}),
        agentId: taskId, ownedPaths: task.ownedPaths, parentToolUseId: executionContext.currentToolCallId,
        executionAgentId: taskId, spawnGuardId: taskId, abortSignal: resumeAbort.signal,
        messageDrain: input.drainMessages, ackMessageDrain: input.ackMessages,
        onContextSnapshot: (snapshot) => { void input.onProgress?.(snapshot); },
      },
    });
    guard.register(taskId, task.role, resumedPrompt, executionPromise, resumeAbort, {
      treeId, parentRunId: executionContext.runId, background: input.background,
      waiterAgentId: input.waiterAgentId, parentId: executionContext.spawnParentAgentId, slotAcquired: true, scope: input.scope,
    });
    slotLease = undefined;
    const result = await withTimeout(executionPromise, input.taskTimeout, 'Task timeout');
    const aborted = input.isCancelled() || resumeAbort.signal.aborted;
    const success = result.success && !aborted;
    const error = result.error ?? (aborted ? 'Task cancelled during execution' : undefined);
    const cancelled = aborted || input.isCancellationError(error);
    const settledWorktree = await finalizeParallelTaskWorktree({ taskId, worktree: activeWorktree, cancelled });
    input.onWorktreeSettled(settledWorktree);
    const endTime = Date.now();
    const resumedResult: AgentTaskResult = {
      ...result, taskId, role: task.role, startTime, endTime, duration: endTime - startTime,
      success, error, cancelled,
      ...(settledWorktree ? {
        worktreePath: settledWorktree.worktreePath, worktreeBranch: settledWorktree.worktreeBranch,
        parentWorktreePath: settledWorktree.parentWorktreePath,
      } : {}),
      failureCode: success ? undefined : inferAgentFailureCode({
        failureCode: result.failureCode, cancellationReason: result.cancellationReason ?? resumeAbort.signal.reason, error,
      }),
    };
    await input.durableController?.markNodeTerminal({ ...task, tools, readonly: isReadonly }, resumedResult).catch(() => undefined);
    return {
      result: resumedResult,
      nextHistory: [...history, {
        userMessage: followUpMessage, assistantOutput: result.output, timestamp: input.timestamp ?? startTime,
      }],
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const cancelled = input.isCancellationError(errorMessage);
    const settledWorktree = await finalizeParallelTaskWorktree({ taskId, worktree: activeWorktree, cancelled }).catch((cleanupErr) => {
      logger.warn('Failed to finalize parallel member worktree after resume error', {
        taskId,
        worktreePath: activeWorktree?.worktreePath,
        error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
      });
      return undefined;
    });
    if (settledWorktree) input.onWorktreeSettled(settledWorktree);
    const endTime = Date.now();
    const failedResult: AgentTaskResult = {
      success: false, output: '', error: errorMessage, toolsUsed: [], iterations: 0,
      taskId, role: task.role, startTime, endTime, duration: endTime - startTime, cancelled,
      ...(settledWorktree ? {
        worktreePath: settledWorktree.worktreePath, worktreeBranch: settledWorktree.worktreeBranch,
        parentWorktreePath: settledWorktree.parentWorktreePath,
      } : {}),
      failureCode: inferAgentFailureCode({ cancellationReason: resumeAbort.signal.reason, error: errorMessage, defaultCode: AgentFailureCode.ModelError }),
    };
    return { result: failedResult };
  } finally {
    slotLease?.release();
    input.onAbortController(undefined);
  }
}
