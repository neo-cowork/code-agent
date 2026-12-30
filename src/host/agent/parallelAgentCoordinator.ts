// ============================================================================
// ParallelAgentCoordinator - DAG-based explicit parallel agent execution
// ============================================================================
//
// 职责边界（ADR-009 固化）：
// - 服务 **显式任务** 入口：LLM 调用 spawn_agent tool、swarm.ipc 的 UI swarm
// - 输入形态：AgentTask[]（带 dependsOn/tools/priority 的 DAG 节点）
// - 核心能力：TaskDAG + DAGScheduler 做真正的依赖图调度，SharedContext
//   （L2 共享读写），EventEmitter 事件流
// - 不包含：动态 agent 生成、L0-L3 通信层级
//
// 与 AutoAgentCoordinator 的关系：
// - 两者 **零调用交集**，服务完全不同的入口路径
// - 不会合并：输入形态差别大（DynamicAgentDefinition vs AgentTask），
//   核心能力互不覆盖（Auto 无 DAG，Parallel 无 Auto 的动态生成），强合需引 adapter
// - Agent Team 状态只经 Durable Run 提交
// ============================================================================
import { SubagentCompletionFacts } from './subagentCompletionFacts';
import { EventEmitter } from 'events';
import type { SwarmRunScope } from '../../shared/contract/swarm';
import type { SubagentExecutorPort } from './subagentExecutorPort';
import type { SubagentExecutionContext } from './subagentExecutorTypes';
import { AgentFailureCode, inferAgentFailureCode } from '../../shared/contract/agentFailure';
import { TeamWakeScheduler, teamMessage } from './teamWake';
import { createTextMessage, getSpawnGuard, type AgentMessage } from './spawnGuard';
import { forkSubagentEventPort } from './backgroundSubagentLiveProgress';
import { rememberMemberEngine, resolveMemberEngine } from './memberRuntimeEngine';
import { getSubagentEngine } from './agentDefinition';
import { displayFromForOrigin, type AgentMessageOrigin } from './messageOrigin';
import {
  evaluateMemberResumeEligibility,
  executeResumedParallelMember,
  finalizeParallelTaskWorktree,
  prepareParallelTaskWorktree,
  rewritePromptForWorktree,
  type MemberFollowUpTurn,
  type MemberResumeEligibility,
  type MemberWorktreeCreatedEvent,
  type MemberWorktreeRecord,
} from './parallelAgentWorktree';
import { createLogger } from '../services/infra/logger';
import { withTimeout } from '../services/infra/timeoutController';
import { DEFAULT_COORDINATOR_CONFIG, isLegacyCoordinatorScope, isSameRunScope, type AgentTask, type AgentTaskResult, type CoordinatorConfig, type ParallelAgentTaskSnapshotStatus, type ParallelAgentTaskSnapshot, type ParallelExecutionResult, type SharedContext, type TaskProgressEvent } from './parallelAgentCoordinatorTypes';
import { aggregateAgentTaskResults, createEmptySharedContext, formatSharedContextForPrompt } from './parallelAgentCoordinatorResults';
import { checkResult, correctOnce } from './teamCheck';
import type { AgentTeamDurableController, AgentTeamCheckpointState } from './agentTeamDurableTypes';
import type { AgentTeamRecoveryDecision } from './agentTeamRecovery';
import { restoreParallelAgentDurableState } from './parallelAgentDurableRecovery';
import { createEmptyParallelAgentRecoveryRefs, resolveRecoveredTaskExecution } from './parallelAgentRecoveryRefs';
import { DAGGraphSchedulerAdapter, GraphEventCompatibilityAdapter, GraphExecutorRegistry, GraphRunner, type GraphCheckpoint, type GraphExecutorPort, type GraphJsonValue, type GraphNodeResult, type GraphRunSpec } from '../orchestration';
import { resolveTaskPrompt, buildParallelGraphSpec, compatibleParallelGraphCheckpoint, createSkippedParallelResult } from './parallelAgentGraphSpec';


export type {
  AgentTask,
  AgentTaskResult,
  CompletedParallelCoordinatorSnapshot,
  CompletedParallelCoordinatorTaskSnapshot,
  CoordinatorConfig,
  CoordinatorEvent,
  CoordinatorEventType,
  ParallelAgentTaskSnapshot,
  ParallelAgentTaskSnapshotStatus,
  ParallelCoordinatorTerminalStatus,
  ParallelExecutionResult,
  SharedContext,
} from './parallelAgentCoordinatorTypes';
export {
  getParallelAgentCoordinator,
  getParallelAgentCoordinatorRegistry,
  initParallelAgentCoordinator,
  ParallelAgentCoordinatorRegistry,
  resetParallelAgentCoordinators,
} from './parallelAgentCoordinatorRegistry';

const logger = createLogger('ParallelAgentCoordinator');

function isLogicalRunConflict(message: string): boolean {
  return message.includes('LOGICAL_RUN_STILL_RUNNING')
    || message.includes('LOGICAL_RUN_ALREADY_COMPLETED')
    || message.includes('LOGICAL_RUN_ALREADY_TERMINAL');
}

// ============================================================================
// ParallelAgentCoordinator
// ============================================================================

export class ParallelAgentCoordinator extends EventEmitter {
  private config: CoordinatorConfig;
  private runningTasks = new Set<string>();
  private completedTasks: Map<string, AgentTaskResult> = new Map();
  private abortControllers: Map<string, AbortController> = new Map();
  private taskDefinitions: Map<string, AgentTask> = new Map();
  private messageQueues: Map<string, AgentMessage[]> = new Map();
  private wake?: TeamWakeScheduler;
  private drained = new Map<string, AgentMessage[]>();
  private cancelled = false;
  private cancelReason = 'cancelled';
  private sharedContext: SharedContext;
  private executionContext?: SubagentExecutionContext;
  private subagentExecutor?: SubagentExecutorPort;
  private scope?: SwarmRunScope;
  private initialized = false;
  private background = false;
  private waiterAgentId?: string;
  private executionActive = false;
  private durableController?: AgentTeamDurableController;
  private durableOwnerEpoch?: number;
  private readonly legacyLifecycle: boolean;
  private activeGraphRunner?: GraphRunner;
  private graphCheckpoint?: GraphCheckpoint;
  private skipNextGraphCheckpoint = false;
  private recoveryRefs = createEmptyParallelAgentRecoveryRefs();
  private recoveryRetryTaskIds = new Set<string>();
  private taskWorktrees = new Map<string, MemberWorktreeRecord>();
  private memberFollowUpHistory = new Map<string, MemberFollowUpTurn[]>();
  private onMemberWorktreeCreated?: (event: MemberWorktreeCreatedEvent) => void | Promise<void>;

  constructor(config: Partial<CoordinatorConfig> = {}, scope?: SwarmRunScope) {
    super();
    this.config = { ...DEFAULT_COORDINATOR_CONFIG, ...config };
    this.scope = scope ? { ...scope } : undefined;
    this.legacyLifecycle = !scope || isLegacyCoordinatorScope(scope);
    this.sharedContext = createEmptySharedContext();
  }

  /** Initialize coordinator with execution context */
  initialize(context: {
    background?: boolean;
    waiterAgentId?: string;
    executionContext: SubagentExecutionContext;
    subagentExecutor?: SubagentExecutorPort;
    scope?: SwarmRunScope;
    durableController?: AgentTeamDurableController;
    onMemberWorktreeCreated?: (event: MemberWorktreeCreatedEvent) => void | Promise<void>;
  }): void {
    if (this.initialized) {
      throw new Error('Coordinator is already initialized; create a new run-scoped instance instead of replacing dependencies.');
    }
    const ownsExplicitScope = Boolean(this.scope && !isLegacyCoordinatorScope(this.scope));
    if (ownsExplicitScope && this.scope && context.scope && !isSameRunScope(this.scope, context.scope)) {
      throw new Error('Coordinator scope cannot be changed after creation.');
    }
    if (this.scope && isLegacyCoordinatorScope(this.scope) && context.scope) {
      throw new Error('Legacy coordinator cannot adopt a run scope; request the run-scoped coordinator from the registry.');
    }
    const resolvedScope = ownsExplicitScope ? this.scope : context.scope;
    if (
      resolvedScope
      && context.executionContext.sessionId !== resolvedScope.sessionId
    ) {
      throw new Error('Coordinator tool context sessionId does not match its run scope.');
    }
    if (!this.scope && context.scope) {
      this.scope = { ...context.scope };
    }
    this.executionContext = context.executionContext;
    this.background = context.background ?? false;
    this.waiterAgentId = context.waiterAgentId;
    this.subagentExecutor = context.subagentExecutor;
    this.durableController = context.durableController;
    this.durableOwnerEpoch = context.durableController?.ownerEpoch;
    this.onMemberWorktreeCreated = context.onMemberWorktreeCreated;
    this.initialized = true;
  }

  setSubagentExecutor(executor: SubagentExecutorPort): void {
    if (this.subagentExecutor && this.subagentExecutor !== executor) {
      throw new Error('Coordinator subagent executor cannot be replaced after initialization.');
    }
    this.subagentExecutor = executor;
  }

  getScope(): SwarmRunScope | undefined {
    return this.scope ? { ...this.scope } : undefined;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  isExecuting(): boolean {
    return this.executionActive;
  }

  private async getSubagentExecutor(): Promise<SubagentExecutorPort> {
    if (this.subagentExecutor) return this.subagentExecutor;
    const { getSubagentExecutor } = await import('./subagentExecutor');
    return getSubagentExecutor();
  }

  /** Execute multiple agent tasks in parallel with dependency resolution */
  async executeParallel(
    tasks: AgentTask[],
    compatibilitySink: GraphEventCompatibilityAdapter = new GraphEventCompatibilityAdapter({}),
  ): Promise<ParallelExecutionResult> {
    if (this.executionActive) {
      throw new Error('ParallelAgentCoordinator is not reentrant; create a distinct run-scoped coordinator for nested parallel execution.');
    }
    this.executionActive = true;
    try {
      return await this.executeParallelInternal(tasks, compatibilitySink);
    } finally {
      this.executionActive = false;
    }
  }

  private async executeParallelInternal(
    tasks: AgentTask[],
    compatibilitySink: GraphEventCompatibilityAdapter,
  ): Promise<ParallelExecutionResult> {
    if (!this.executionContext) {
      throw new Error('Coordinator not initialized. Call initialize() first.');
    }
    const startTime = Date.now();
    if (this.executionContext.abortSignal.aborted) {
      this.cancelled = true;
      this.cancelReason = typeof this.executionContext.abortSignal.reason === 'string'
        ? this.executionContext.abortSignal.reason
        : 'run_cancelled';
    } else if (!this.cancelled) {
      this.cancelReason = 'cancelled';
    }
    this.taskDefinitions.clear();
    if (!this.durableController?.getState().revisions) this.messageQueues.clear();
    for (const task of tasks) {
      const engine = resolveMemberEngine({
        agentId: task.id,
        engine: task.engine ?? getSubagentEngine(task.role),
      });
      this.taskDefinitions.set(task.id, { ...task, engine });
      rememberMemberEngine(task.id, engine);
      if (!this.messageQueues.has(task.id)) this.messageQueues.set(task.id, []);
    }
    let currentConcurrent = 0;
    let maxConcurrent = 0;
    const thrownFailures = new Set<string>();
    const executionResults = new Map<string, AgentTaskResult>();
    const unsubscribeCompatibility = compatibilitySink.subscribe({
      graph: (event) => {
        if (!event.nodeId) return;
        const task = this.taskDefinitions.get(event.nodeId);
        if (!task) return;
        if (event.type === 'node_progress' && event.data?.legacyEvent === 'task:start') {
          this.emit('task:start', { taskId: task.id, role: task.role });
        } else if (event.type === 'node_progress' && event.data?.legacyEvent === 'task:progress') {
          this.emit('task:progress', {
            taskId: task.id,
            role: task.role,
            snapshot: event.data.snapshot as unknown as TaskProgressEvent['snapshot'],
          });
        } else if (event.type === 'node_skipped' && !this.completedTasks.has(task.id)) {
          const blocked = createSkippedParallelResult(
            task,
            `Blocked by failed dependencies: ${(task.dependsOn ?? []).join(', ')}`,
            'blocked',
            AgentFailureCode.DependencyFailed,
          );
          this.completedTasks.set(task.id, blocked);
          this.emit('task:complete', { taskId: task.id, result: blocked });
        } else if (event.type === 'node_cancelled' && !this.completedTasks.has(task.id)) {
          const cancelled = createSkippedParallelResult(
            task,
            `Cancelled before start (${this.cancelReason})`,
            'cancelled',
            AgentFailureCode.CancelledByUser,
          );
          this.completedTasks.set(task.id, cancelled);
          this.emit('task:complete', { taskId: task.id, result: cancelled });
        } else if (event.type === 'node_completed' || event.type === 'node_failed' || event.type === 'node_cancelled') {
          const result = this.completedTasks.get(task.id);
          if (!result) return;
          if (thrownFailures.delete(task.id)) this.emit('task:error', { taskId: task.id, error: result.error ?? 'Unknown error' });
          else this.emit('task:complete', { taskId: task.id, result });
        }
      },
      diagnostic: (error) => logger.warn('Agent Team Graph compatibility projection failed', error),
    });
    const wake = this.wake = new TeamWakeScheduler(tasks.filter(t => !this.completedTasks.has(t.id)), this.messageQueues);
    const graphSpec = buildParallelGraphSpec(tasks.filter(t => t.waitFor !== 'observe'), this.executionContext, this.config, this.scope, this.durableController);
    const graphExecutor: GraphExecutorPort = {
      id: 'parallel-subagent',
      canExecute: (node) => node.kind === 'subagent',
      execute: async (node, graphContext): Promise<GraphNodeResult> => {
        const task = this.taskDefinitions.get(node.nodeId);
        if (!task) return { status: 'failed', error: `Task definition not found: ${node.nodeId}` };
        currentConcurrent++;
        maxConcurrent = Math.max(maxConcurrent, currentConcurrent);
        try {
          let progressQueue = Promise.resolve();
          let taskResult = await this.executeTask(
            task,
            (snapshot) => {
              if (this.durableController) {
                // Keep private previews on the existing local channel, outside graph/session evidence.
                this.emit('task:progress', { taskId: task.id, role: task.role, snapshot });
                return;
              }
              progressQueue = progressQueue.then(() => graphContext.progress({
                legacyEvent: 'task:progress',
                snapshot: snapshot as unknown as GraphJsonValue,
              }));
            },
            () => thrownFailures.add(task.id),
            () => graphContext.progress({ legacyEvent: 'task:start' }),
          );
          if (task.check?.kind === 'review' && taskResult.receipt?.passed === false && !task.previous
            && !this.cancelled && this.durableController) {
            const returned = (taskResult.reviews ?? [taskResult.receipt]).filter(r => !r.passed);
            taskResult = await correctOnce(taskResult, this.durableController, this.completedTasks, async next => {
              if (next.id === task.id) return this.executeTask(next);
              // The author's own graph node has already ended, so report its second round here.
              const result = await this.executeTask(next, undefined, undefined,
                () => { this.emit('task:start', { taskId: next.id, role: next.role }); });
              this.emit('task:complete', { taskId: next.id, result });
              return result;
            });
            for (const r of returned) executionResults.delete(r.authorId);
          }
          executionResults.set(task.id, taskResult);
          await progressQueue;
          return {
            status: taskResult.cancelled ? 'cancelled' : taskResult.success ? 'completed' : 'failed',
            // Team recovery and dependency prompts use the private checkpoint and completedTasks.
            ...(this.durableController
              ? { error: taskResult.success ? undefined : 'TEAM_TASK_FAILED' }
              : { output: this.serializeTaskResult(taskResult), error: taskResult.error }),
            retryable: false,
            sideEffectState: 'confirmed',
          };
        } finally {
          currentConcurrent--;
        }
      },
      cancel: (node) => { this.abortTask(node.nodeId, this.cancelReason); },
    };
    const runner = new GraphRunner({
      scheduler: new DAGGraphSchedulerAdapter(id => wake.ready(id)),
      readinessChange: () => wake.wait(),
      executors: new GraphExecutorRegistry([graphExecutor]),
      emit: (event) => compatibilitySink.emit(event),
      persistCheckpoint: async (checkpoint) => {
        this.graphCheckpoint = checkpoint;
        await this.durableController?.projectGraphCheckpoint?.(checkpoint);
      },
      attemptGuard: () => this.durableOwnerEpoch === undefined
        || this.durableController === undefined
        || this.acceptsDurableOwnerEpoch(this.durableController.ownerEpoch),
    });
    this.activeGraphRunner = runner;
    const graphPromise = runner.run(graphSpec, this.compatibleGraphCheckpoint(graphSpec));
    let graphResult;
    try {
      if (this.cancelled) await runner.cancel(this.cancelReason);
      graphResult = await graphPromise;
    } finally {
      this.activeGraphRunner = undefined;
      unsubscribeCompatibility();
    }

    const rawResults = tasks.flatMap((task) => {
      const result = executionResults.get(task.id) ?? this.completedTasks.get(task.id);
      return result ? [result] : [];
    });
    for (const result of rawResults) {
      if (this.config.enableSharedContext) this.updateSharedContext(result);
    }
    const errors = rawResults
      .filter((result) => !result.success)
      .map((result) => ({ taskId: result.taskId, error: result.error || 'Unknown error' }));
    const aggregatedResults = this.config.aggregateResults ? aggregateAgentTaskResults(rawResults) : rawResults;

    this.emit('all:complete', { results: aggregatedResults, errors });

    return {
      success: graphResult.status === 'completed' && errors.length === 0,
      results: aggregatedResults,
      totalDuration: Date.now() - startTime,
      parallelism: maxConcurrent,
      errors,
    };
  }

  /** Execute a single task with timeout */
  private async executeTask(
    task: AgentTask,
    onProgress?: (snapshot: TaskProgressEvent['snapshot']) => void | Promise<void>,
    onThrownFailure?: () => void,
    onStarted?: () => void | Promise<void>,
  ): Promise<AgentTaskResult> {
    const executionContext = this.executionContext;

    if (!executionContext) {
      throw new Error('Coordinator not initialized. Call initialize() first.');
    }

    const recovered = await resolveRecoveredTaskExecution({ task, refs: this.recoveryRefs, cwd: executionContext.cwd, onWorktreeCreated: (worktreePath) => this.recordTaskWorktree(task.id, worktreePath) });
    if (recovered.result) {
      await this.durableController?.markNodeTerminal(task, recovered.result);
      this.latchCompletedTask(task.id, recovered.result);
    }

    // Checkpoint hit: 成功节点短路，不重新执行（对称 autoAgentCoordinator）
    const cached = this.completedTasks.get(task.id);
    if (cached?.success) {
      logger.info(`Checkpoint hit, skipping parallel task: ${task.id}`);
      await onStarted?.();
      return cached;
    }

    const startTime = Date.now();
    let slotLease: { release: () => void } | undefined;
    const treeId = this.scope?.treeId || executionContext.spawnTreeId || executionContext.sessionId;
    const guard = getSpawnGuard();
    const taskAbortController = new AbortController();
    const parentAbortSignal = executionContext.abortSignal;
    const abortFromParent = () => {
      if (!taskAbortController.signal.aborted) {
        taskAbortController.abort(parentAbortSignal?.reason ?? 'parent_cancelled');
      }
    };

    this.abortControllers.set(task.id, taskAbortController);
    if (this.cancelled) {
      taskAbortController.abort(this.cancelReason);
    } else if (parentAbortSignal?.aborted) {
      abortFromParent();
    } else {
      parentAbortSignal?.addEventListener('abort', abortFromParent, { once: true });
    }

    const throwIfCancelledBeforeExecutor = (): void => {
      if (!this.cancelled && !parentAbortSignal?.aborted && !taskAbortController.signal.aborted) {
        return;
      }
      const reason: unknown = taskAbortController.signal.reason
        ?? parentAbortSignal?.reason
        ?? this.cancelReason
        ?? 'run_cancelled';
      if (!taskAbortController.signal.aborted) {
        taskAbortController.abort(reason);
      }
      throw new Error(`Task cancelled before executor start (${String(reason)})`);
    };

    let activeWorktree: MemberWorktreeRecord | undefined;
    try {
      const basePrompt = resolveTaskPrompt(task, this.completedTasks);
      slotLease = await guard.acquireSlot({
        treeId,
        scope: this.scope,
        timeoutMs: executionContext.spawnQueueTimeoutMs,
        signal: taskAbortController.signal,
      });

      throwIfCancelledBeforeExecutor();
      const worktreePrep = await prepareParallelTaskWorktree({
        task,
        cwd: executionContext.cwd,
        recoveredWorktreePath: recovered.worktreePath,
        existing: this.taskWorktrees.get(task.id),
      });
      if (!worktreePrep.ok) {
        const endTime = Date.now();
        const failedWorktreeResult: AgentTaskResult = {
          success: false,
          output: '',
          error: worktreePrep.error,
          toolsUsed: [],
          iterations: 0,
          taskId: task.id,
          role: task.role,
          startTime,
          endTime,
          duration: endTime - startTime,
          failureCode: worktreePrep.failureCode,
        };
        await this.durableController?.markNodeTerminal(task, failedWorktreeResult);
        return this.latchCompletedTask(task.id, failedWorktreeResult);
      }
      activeWorktree = worktreePrep.worktree;
      if (activeWorktree) {
        this.taskWorktrees.set(task.id, activeWorktree);
        if (worktreePrep.created && activeWorktree.worktreeBranch) {
          await this.recordTaskWorktree(task.id, activeWorktree.worktreePath, {
            worktreeBranch: activeWorktree.worktreeBranch,
            parentWorktreePath: activeWorktree.parentWorktreePath,
            baseCommit: activeWorktree.baseCommit,
          });
          const worktreeEvent: MemberWorktreeCreatedEvent = {
            taskId: task.id, role: task.role, worktreePath: activeWorktree.worktreePath,
            worktreeBranch: activeWorktree.worktreeBranch, parentWorktreePath: activeWorktree.parentWorktreePath,
          };
          this.emit('task:worktree', worktreeEvent);
          await this.onMemberWorktreeCreated?.(worktreeEvent);
        }
      }
      const resolvedPrompt = rewritePromptForWorktree(basePrompt, activeWorktree?.worktreePath);

      // Execute task
      const executor = await this.getSubagentExecutor();
      throwIfCancelledBeforeExecutor();
      const recoveryRetry = this.recoveryRetryTaskIds.delete(task.id);
      if (!recoveryRetry) await this.durableController?.markNodeDispatched(task);
      await onStarted?.();
      throwIfCancelledBeforeExecutor();

      // Inject shared context into system prompt if available
      let enhancedPrompt = task.systemPrompt || '';
      if (!task.check && this.config.enableSharedContext && this.sharedContext.findings.size > 0) {
        enhancedPrompt += formatSharedContextForPrompt(this.sharedContext);
      }

      const effectiveWorktreePath = activeWorktree?.worktreePath ?? executionContext.worktreePath;
      const completionFacts = new SubagentCompletionFacts(
        effectiveWorktreePath ?? executionContext.cwd,
        Boolean(effectiveWorktreePath),
      );
      const executionPromise = executor.execute({
        prompt: resolvedPrompt,
        config: {
          name: task.name ?? task.role,
          explicitName: task.explicitName,
          // 持久化角色资产绑定 key（并行路径下 role 即 agent 注册 id）
          roleId: task.role,
          systemPrompt: enhancedPrompt,
          ...(task.check ? { engine: 'native' as const } : {}),
          availableTools: task.tools,
          maxIterations: task.maxIterations || 20,
          maxBudget: task.maxBudget,
        },
        context: {
          ...executionContext,
          completionFacts,
          ...(task.check && task.check.kind !== 'author' ? {
            allowedToolNames: [], resolver: { getDefinition: () => undefined },
            forcePermissionHandler: true, permission: { request: async () => false },
          } : {}),
          ...(this.background ? { events: forkSubagentEventPort(executionContext.events, true) } : {}),
          ...(activeWorktree ? { cwd: activeWorktree.worktreePath, worktreePath: activeWorktree.worktreePath } : {}),
          agentId: task.id,
          ownedPaths: task.ownedPaths,
          parentToolUseId: executionContext.currentToolCallId,
          executionAgentId: task.id,
          spawnGuardId: task.id,
          abortSignal: taskAbortController.signal,
          messageDrain: () => this.drainMessages(task.id),
          ackMessageDrain: () => this.ackDrainedMessages(task.id),
          onContextSnapshot: (snapshot) => { void onProgress?.(snapshot); },
        },
      });
      guard.register(task.id, task.role, resolvedPrompt, executionPromise, taskAbortController, {
        treeId,
        parentRunId: executionContext.runId,
        background: this.background,
        completion: { getFacts: () => completionFacts },
        waiterAgentId: this.waiterAgentId,
        parentId: executionContext.spawnParentAgentId,
        slotAcquired: true,
        scope: this.scope,
      });
      slotLease = undefined;

      // Execute with timeout (auto-cleanup of timer)
      // Only membership is observed. A second, unawaited promise would reject
      // independently when the executor throws during a correction.
      this.runningTasks.add(task.id);

      const result = await withTimeout(
        executionPromise,
        this.config.taskTimeout,
        'Task timeout'
      );

      const aborted = this.cancelled || taskAbortController.signal.aborted;
      const success = result.success && !aborted;
      const error = result.error ?? (aborted ? 'Task cancelled during execution' : undefined);
      const endTime = Date.now();
      const cancelled = aborted || this.isCancellationError(error);
      const settledWorktree = await finalizeParallelTaskWorktree({ taskId: task.id, worktree: activeWorktree, cancelled });
      const worktreeFields = this.syncWorktreeResult(task.id, settledWorktree, Boolean(activeWorktree));

      const taskResult: AgentTaskResult = {
        ...result,
        taskId: task.id,
        role: task.role,
        startTime,
        endTime,
        duration: endTime - startTime,
        success, error,
        cancelled,
        ...worktreeFields,
        failureCode: success
          ? undefined
          : inferAgentFailureCode({
              failureCode: result.failureCode,
              cancellationReason: result.cancellationReason ?? taskAbortController.signal.reason,
              error,
            }),
      };

      checkResult(task, taskResult, this.completedTasks);
      await this.durableController?.markNodeTerminal(task, taskResult);

      const durableResult = this.latchCompletedTask(task.id, taskResult);
      this.abortControllers.delete(task.id); this.runningTasks.delete(task.id);

      return durableResult;
    } catch (error) {
      onThrownFailure?.();
      const endTime = Date.now();
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      if (!taskAbortController.signal.aborted) {
        taskAbortController.abort(errorMessage.includes('timeout') ? 'timeout' : 'child-error');
      }
      guard.cancelDescendants(task.id, 'parent-cancel');

      this.abortControllers.delete(task.id); this.runningTasks.delete(task.id);
      const cancelled = this.isCancellationError(errorMessage);
      const settledWorktree = await finalizeParallelTaskWorktree({ taskId: task.id, worktree: activeWorktree, cancelled }).catch((cleanupErr) => {
        logger.warn('Failed to finalize parallel member worktree after task error', {
          taskId: task.id,
          worktreePath: activeWorktree?.worktreePath,
          error: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
        });
        return undefined;
      });
      const worktreeFields = this.syncWorktreeResult(task.id, settledWorktree, Boolean(activeWorktree));

      const failedResult: AgentTaskResult = {
        success: false,
        output: '',
        error: errorMessage,
        toolsUsed: [],
        iterations: 0,
        taskId: task.id,
        role: task.role,
        startTime,
        endTime,
        duration: endTime - startTime,
        cancelled,
        ...worktreeFields,
        failureCode: inferAgentFailureCode({
          cancellationReason: taskAbortController.signal.reason,
          error: errorMessage,
          defaultCode: AgentFailureCode.ModelError,
        }),
      };
      if (!isLogicalRunConflict(errorMessage)) {
        checkResult(task, failedResult, this.completedTasks);
        await this.durableController?.markNodeTerminal(task, failedResult);
        this.latchCompletedTask(task.id, failedResult);
      }

      return failedResult;
    } finally {
      parentAbortSignal?.removeEventListener('abort', abortFromParent);
      slotLease?.release();
    }
  }

  /** Update shared context from task result */
  private updateSharedContext(result: AgentTaskResult, at: number = Date.now()): void {
    // Extract findings from output (simple heuristic)
    const output = result.output.toLowerCase();

    // Look for file mentions
    const fileMatches = result.output.match(/(?:file|path)[:\s]+([^\s\n]+)/gi);
    if (fileMatches) {
      for (const match of fileMatches) {
        const path = match.replace(/(?:file|path)[:\s]+/i, '').trim();
        this.sharedContext.files.set(path, result.role);
        this.sharedContext.lastUpdated.set(path, at);
      }
    }

    // Look for key findings
    if (output.includes('found') || output.includes('discovered') || output.includes('issue')) {
      const findingKey = `${result.role}_${result.taskId}`;
      this.sharedContext.findings.set(
        findingKey,
        result.output.substring(0, 500)
      );
      this.sharedContext.lastUpdated.set(findingKey, at);
      this.emit('discovery', { taskId: result.taskId, role: result.role, finding: result.output.substring(0, 200), at });
    }

    // Track errors
    if (!result.success && result.error) {
      this.sharedContext.errors.push(`[${result.role}] ${result.error}`);
    }
  }

  /**
   * Share a finding with all agents
   * @param at 版本戳（ms epoch），未传时取 Date.now()。云端同步 / 回放场景应显式传入
   *           原始时间戳，保留真实新鲜度（与全局禁硬编码 Date.now() 的约定一致）。
   */
  shareDiscovery(key: string, value: unknown, at: number = Date.now()): void {
    this.sharedContext.findings.set(key, value);
    this.sharedContext.lastUpdated.set(key, at);
    this.emit('discovery', { key, value });
  }

  /** 取某个 key 的最后更新时间戳（无记录返回 undefined）。 */
  getLastUpdated(key: string): number | undefined {
    return this.sharedContext.lastUpdated.get(key);
  }

  /**
   * 判断某个共享 key 是否已过期（stale）。
   * 无版本戳的 key 保守判为 stale —— 没有新鲜度信息时，宁可让子代理重新核实
   * 而不是基于来历不明的 draft 决策（swarm 护栏 P1-2 #5）。
   */
  isStale(key: string, maxAgeMs: number, now: number = Date.now()): boolean {
    const ts = this.sharedContext.lastUpdated.get(key);
    if (ts === undefined) return true;
    return now - ts > maxAgeMs;
  }

  /** Get shared context */
  getSharedContext(): SharedContext {
    return this.sharedContext;
  }

  /** Export shared context for persistence */
  exportSharedContext(): {
    findings: Record<string, unknown>;
    files: Record<string, string>;
    decisions: Record<string, string>;
    errors: string[];
    lastUpdated: Record<string, number>;
  } {
    return {
      findings: Object.fromEntries(this.sharedContext.findings),
      files: Object.fromEntries(this.sharedContext.files),
      decisions: Object.fromEntries(this.sharedContext.decisions),
      errors: [...this.sharedContext.errors],
      lastUpdated: Object.fromEntries(this.sharedContext.lastUpdated),
    };
  }

  /** Import shared context from persistence */
  importSharedContext(data: {
    findings?: Record<string, unknown>;
    files?: Record<string, string>;
    decisions?: Record<string, string>;
    errors?: string[];
    lastUpdated?: Record<string, number>;
  }): void {
    if (data.findings) {
      for (const [k, v] of Object.entries(data.findings)) {
        this.sharedContext.findings.set(k, v);
      }
    }
    if (data.files) {
      for (const [k, v] of Object.entries(data.files)) {
        this.sharedContext.files.set(k, v);
      }
    }
    if (data.decisions) {
      for (const [k, v] of Object.entries(data.decisions)) {
        this.sharedContext.decisions.set(k, v);
      }
    }
    if (data.errors) {
      this.sharedContext.errors.push(...data.errors);
    }
    // 保留原始版本戳（回放 / 跨会话恢复时维持真实新鲜度，不重新 stamp）
    if (data.lastUpdated) {
      for (const [k, ts] of Object.entries(data.lastUpdated)) {
        this.sharedContext.lastUpdated.set(k, ts);
      }
    }
  }

  /** Clear shared context */
  clearSharedContext(): void {
    this.sharedContext = createEmptySharedContext();
  }

  /** Get running task status */
  getRunningTasks(): string[] {
    return Array.from(this.runningTasks.keys());
  }

  /** Get completed task results */
  getCompletedTasks(): AgentTaskResult[] {
    return Array.from(this.completedTasks.values());
  }

  private latchCompletedTask(taskId: string, result: AgentTaskResult): AgentTaskResult {
    const existing = this.completedTasks.get(taskId);
    if (existing) return existing;
    this.completedTasks.set(taskId, result);
    return result;
  }

  getTaskDefinition(taskId: string): AgentTask | undefined {
    const task = this.taskDefinitions.get(taskId);
    return task ? { ...task } : undefined;
  }

  getTaskSnapshots(): ParallelAgentTaskSnapshot[] {
    const taskIds = new Set<string>([
      ...this.taskDefinitions.keys(),
      ...this.runningTasks.keys(),
      ...this.completedTasks.keys(),
    ]);

    return Array.from(taskIds).map((taskId) => {
      const definition = this.taskDefinitions.get(taskId);
      const result = this.completedTasks.get(taskId);
      const running = this.runningTasks.has(taskId);
      const status: ParallelAgentTaskSnapshotStatus = running
        ? 'running'
        : result
          ? result.cancelled
            ? 'cancelled'
            : result.blocked
              ? 'blocked'
              : result.success
                ? 'completed'
                : 'failed'
          : 'pending';

      const worktree = this.taskWorktrees.get(taskId);
      const worktreePath = worktree?.worktreePath ?? result?.worktreePath;
      const worktreeBranch = worktree?.worktreeBranch ?? result?.worktreeBranch;
      const parentWorktreePath = worktree?.parentWorktreePath ?? result?.parentWorktreePath;
      return {
        taskId,
        role: definition?.role ?? result?.role ?? 'agent',
        explicitName: definition?.explicitName,
        task: definition?.task ?? '',
        tools: definition ? [...definition.tools] : [],
        ...(definition?.dependsOn ? { dependsOn: [...definition.dependsOn] } : {}),
        status,
        ...(result ? { result: { ...result, toolsUsed: [...result.toolsUsed] } } : {}),
        ...(result?.error ? { error: result.error } : {}),
        ...(result?.failureCode ? { failureCode: result.failureCode } : {}),
        ...(result?.startTime ? { startedAt: result.startTime } : {}),
        ...(result?.endTime ? { completedAt: result.endTime } : {}),
        ...(typeof result?.duration === 'number' ? { duration: result.duration } : {}),
        ...(worktreePath ? { worktreePath } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
        ...(parentWorktreePath ? { parentWorktreePath } : {}),
      };
    });
  }

  restoreDurableState(
    state: AgentTeamCheckpointState,
    decision: AgentTeamRecoveryDecision,
    ownerEpoch?: number,
  ): void {
    const restored = restoreParallelAgentDurableState({ scope: this.scope, state, decision });
    this.taskDefinitions = restored.taskDefinitions;
    this.completedTasks = restored.completedTasks;
    this.messageQueues = restored.messageQueues;
    this.clearSharedContext();
    this.importSharedContext(restored.sharedContext);
    this.cancelled = restored.cancelled;
    this.cancelReason = restored.cancelReason;
    this.graphCheckpoint = restored.graphCheckpoint;
    this.recoveryRefs = restored.recoveryRefs;
    this.recoveryRetryTaskIds = new Set(
      decision.nodes
        .filter(node => node.classification === 'retry_safe'
          && state.taskGraph.some(task => task.id === node.nodeId && task.status === 'dispatched'))
        .map((node) => node.nodeId),
    );
    if (ownerEpoch !== undefined) this.durableOwnerEpoch = ownerEpoch;
  }

  private syncWorktreeResult(taskId: string, settled: MemberWorktreeRecord | undefined, hadActive: boolean) {
    if (settled) this.taskWorktrees.set(taskId, settled);
    else if (hadActive) this.taskWorktrees.delete(taskId);
    return settled ? {
      worktreePath: settled.worktreePath, worktreeBranch: settled.worktreeBranch, parentWorktreePath: settled.parentWorktreePath,
    } : {};
  }

  recordTaskWorktree(
    taskId: string,
    worktreePath: string,
    meta?: { worktreeBranch?: string; parentWorktreePath?: string; baseCommit?: string },
  ): Promise<void> {
    if (this.executionContext) {
      const existing = this.taskWorktrees.get(taskId);
      this.taskWorktrees.set(taskId, {
        worktreePath, worktreeBranch: meta?.worktreeBranch ?? existing?.worktreeBranch,
        parentWorktreePath: meta?.parentWorktreePath ?? existing?.parentWorktreePath ?? this.executionContext.cwd,
        baseCommit: meta?.baseCommit ?? existing?.baseCommit, reused: existing?.reused,
      });
    }
    if (!meta) return this.durableController?.markNodeWorktree(taskId, worktreePath) ?? Promise.resolve();
    return this.durableController?.markNodeWorktree(taskId, worktreePath, Date.now(), meta) ?? Promise.resolve();
  }

  canResumeMember(taskId: string): MemberResumeEligibility {
    return evaluateMemberResumeEligibility({
      taskId, task: this.taskDefinitions.get(taskId), coordinatorCancelled: this.cancelled,
      isRunning: this.runningTasks.has(taskId), previousResult: this.completedTasks.get(taskId),
    });
  }

  /** In-place wake/resume of a finished (`done`) member, preserving context and worktree. */
  async resumeCompletedTask(
    taskId: string,
    followUpMessage: string,
    options: { timestamp?: number; onProgress?: (snapshot: TaskProgressEvent['snapshot']) => void } = {},
  ): Promise<AgentTaskResult> {
    const executionContext = this.executionContext;
    if (!executionContext) throw new Error('Coordinator not initialized. Call initialize() first.');
    const check = this.canResumeMember(taskId);
    if (!check.resumable) throw new Error(`MEMBER_RESUME_REJECTED:${check.reason}`);
    this.completedTasks.delete(taskId);
    this.runningTasks.add(taskId);
    try {
      const outcome = await executeResumedParallelMember({
        taskId, task: check.task, previousResult: check.previousResult, followUpMessage,
        history: this.memberFollowUpHistory.get(taskId) ?? [], executionContext, scope: this.scope,
        background: this.background, waiterAgentId: this.waiterAgentId, taskTimeout: this.config.taskTimeout,
        isCancelled: () => this.cancelled, isCancellationError: (msg) => this.isCancellationError(msg),
        getExecutor: () => this.getSubagentExecutor(), durableController: this.durableController,
        existingWorktree: this.taskWorktrees.get(taskId),
        drainMessages: () => this.drainMessages(taskId), ackMessages: () => this.ackDrainedMessages(taskId),
        onWorktreeCreated: async (event) => { this.emit('task:worktree', event); await this.onMemberWorktreeCreated?.(event); },
        onWorktreeSettled: (wt) => { if (wt) this.taskWorktrees.set(taskId, wt); else this.taskWorktrees.delete(taskId); },
        onAbortController: (c) => { if (c) this.abortControllers.set(taskId, c); else this.abortControllers.delete(taskId); },
        onProgress: options.onProgress, timestamp: options.timestamp,
      });
      if (outcome.nextHistory) this.memberFollowUpHistory.set(taskId, outcome.nextHistory);
      this.completedTasks.set(taskId, outcome.result);
      return outcome.result;
    } finally {
      this.abortControllers.delete(taskId);
      this.runningTasks.delete(taskId);
    }
  }

  acceptsDurableOwnerEpoch(epoch: number): boolean {
    return this.durableOwnerEpoch === undefined || this.durableOwnerEpoch === epoch;
  }

  canReceiveMessage(taskId: string): boolean {
    const task = this.taskDefinitions.get(taskId);
    return !this.cancelled && !!task && (!task.check || (!!task.division && task.check.kind === 'author')) && task.waitFor !== 'observe'
      && !this.completedTasks.has(taskId);
  }

  async reviseScope(id: string, body: string, options: { assignees?: readonly string[]; divisionOnly?: boolean } = {}) {
    if (options.divisionOnly && ![...this.taskDefinitions.values()].some(task => task.division)) return false;
    if (!this.executionActive || this.cancelled || !this.durableController?.revise) return;
    const delivered = await this.durableController.revise(id, body, options.assignees);
    for (const mail of delivered) {
      const message = teamMessage(mail);
      this.messageQueues.get(mail.agentId)?.push(message);
      this.wake?.delivered(mail.agentId, message);
    }
    return delivered.length > 0;
  }

  /** ADR-067 D1: only the host mints origin. Treat absent origin as peer input and from as display only. */
  async sendMessage(taskId: string, message: string, origin?: AgentMessageOrigin): Promise<boolean> {
    // The legacy registry key is not a session identity. A bound Team still owns its mailbox.
    const scope = this.scope && !isLegacyCoordinatorScope(this.scope) ? this.scope : this.durableController?.scope;
    const sessionId = scope?.sessionId ?? this.executionContext?.sessionId;
    const runId = scope?.runId ?? this.executionContext?.runId;
    if ((sessionId && origin?.sessionId && origin.sessionId !== sessionId)
      || (runId && origin?.senderKind === 'user' && origin.runId && origin.runId !== runId)) return false;
    if (this.taskDefinitions.get(taskId)?.division && origin?.senderKind !== 'user') return false;
    if (!this.canReceiveMessage(taskId)) {
      return false;
    }

    const queue = this.messageQueues.get(taskId);
    if (!queue) {
      return false;
    }

    const minted: AgentMessageOrigin | undefined = origin
      ? {
          ...origin,
          sessionId: origin.sessionId ?? sessionId,
          runId: origin.runId ?? runId,
        }
      : undefined;
    const displayFrom = minted ? displayFromForOrigin(minted) : 'peer-agent';

    if (this.durableController) {
      try {
        const persisted = scope && minted
          ? await this.durableController.enqueueMessage(taskId, message, displayFrom, 'text', Date.now(), minted)
          : await this.durableController.enqueueMessage(taskId, message, displayFrom);
        const queued = { ...teamMessage(persisted), origin: minted };
        queue.push(queued);
        this.wake?.delivered(taskId, queued);
        return true;
      } catch (error) {
        logger.error(`[${taskId}] Durable parallel message rejected`, { error });
        return false;
      }
    }

    queue.push(createTextMessage(displayFrom, message, minted));
    logger.info(`[${taskId}] Parallel message queued (queue size: ${queue.length})`);
    return true;
  }

  private async drainMessages(taskId: string): Promise<AgentMessage[]> {
    const queue = this.messageQueues.get(taskId);
    if (!queue || (!queue.length && !this.drained.has(taskId))) return [];
    const messages = [...(this.drained.get(taskId) ?? []), ...queue];
    if (this.durableController?.getState().revisions) this.drained.set(taskId, messages);
    queue.length = 0;
    return messages;
  }

  private async ackDrainedMessages(taskId: string): Promise<void> {
    if (!this.durableController) return;
    if (!this.durableController.getState().revisions) {
      await this.durableController.consumeMessages(taskId);
      return;
    }
    const batch = this.drained.get(taskId);
    if (!batch) return;
    await this.durableController.consumeMessages(taskId, Date.now(), batch.flatMap(m => m.id ? [m.id] : []));
    if (this.drained.get(taskId) === batch) this.drained.delete(taskId);
  }

  /**
   * 非破坏性查看某 task 的待办消息（swarm 护栏 P1-2 #4 桥接用）。
   * 返回队列副本——不消费，drainMessages 仍能取到。
   */
  peekMessages(taskId: string): AgentMessage[] {
    const queue = this.messageQueues.get(taskId);
    return queue ? [...queue] : [];
  }

  private isCancellationError(errorMessage?: string): boolean {
    if (!errorMessage) return false;
    const normalized = errorMessage.toLowerCase();
    return normalized.includes('cancel') || normalized.includes('abort') || errorMessage.includes('取消');
  }

  private serializeTaskResult(result: AgentTaskResult): GraphJsonValue {
    return structuredClone(result) as unknown as GraphJsonValue;
  }

  private compatibleGraphCheckpoint(spec: GraphRunSpec): GraphCheckpoint | undefined {
    if (this.skipNextGraphCheckpoint) {
      this.skipNextGraphCheckpoint = false;
      return undefined;
    }
    const checkpoint = this.graphCheckpoint ?? this.durableController?.getState().graphCheckpoint;
    return compatibleParallelGraphCheckpoint(spec, checkpoint);
  }

  abortTask(taskId: string, reason = 'user_cancelled'): boolean {
    const controller = this.abortControllers.get(taskId);
    if (!controller || controller.signal.aborted) {
      return false;
    }

    logger.info(`Aborting parallel task ${taskId}: ${reason}`);
    controller.abort(reason);
    return true;
  }

  async retryTask(taskId: string): Promise<AgentTaskResult> {
    const task = this.taskDefinitions.get(taskId);
    if (!task) {
      throw new Error(`Task definition not found: ${taskId}`);
    }

    if (this.abortControllers.has(taskId)) {
      throw new Error(`Task is still running: ${taskId}`);
    }
    const durableNode = this.durableController?.getState().taskGraph.find((node) => node.id === taskId);
    const isRecoveryRetry = this.recoveryRetryTaskIds.has(taskId);
    if (durableNode?.status === 'dispatched' && !isRecoveryRetry) {
      throw new Error(`LOGICAL_RUN_STILL_RUNNING: ${taskId}`);
    }
    if (durableNode?.status === 'completed') {
      throw new Error(`LOGICAL_RUN_ALREADY_COMPLETED: ${taskId}`);
    }
    if (durableNode && ['failed', 'cancelled', 'blocked'].includes(durableNode.status)) {
      throw new Error(`LOGICAL_RUN_ALREADY_TERMINAL: ${taskId} (${durableNode.status})`);
    }

    // 显式重试必须绕过 checkpoint cache-skip，否则上一轮的成功结果会短路
    this.completedTasks.delete(taskId);
    this.skipNextGraphCheckpoint = true;

    const result = await this.executeParallel([{ ...task }]);
    const retried = result.results.find((candidate) => candidate.taskId === taskId);
    if (!retried) throw new Error(`Retry did not produce a task result: ${taskId}`);
    return retried;
  }

  /** Update configuration */
  updateConfig(config: Partial<CoordinatorConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /** Get current configuration */
  getConfig(): CoordinatorConfig {
    return { ...this.config };
  }

  /** Abort all running tasks (graceful shutdown trigger) */
  abortAllRunning(reason = 'coordinator_shutdown'): void {
    this.cancelled = true;
    this.cancelReason = reason;
    void this.activeGraphRunner?.cancel(reason)
      .catch((error: unknown) => logger.error('Team cancel failed', { error }))
      .finally(() => this.wake?.signal());
    for (const [taskId, controller] of this.abortControllers) {
      if (!controller.signal.aborted) {
        logger.info(`Aborting task ${taskId}: ${reason}`);
        controller.abort(reason);
      }
    }
  }

  /** Reset coordinator state */
  reset(): void {
    this.abortAllRunning('reset');
    this.runningTasks.clear();
    this.completedTasks.clear();
    this.abortControllers.clear();
    this.taskDefinitions.clear();
    this.messageQueues.clear();
    this.drained.clear();
    this.taskWorktrees.clear();
    this.memberFollowUpHistory.clear();
    this.cancelled = false;
    this.cancelReason = 'cancelled';
    this.clearSharedContext();
    this.removeAllListeners();
    this.executionActive = false;
    this.activeGraphRunner = undefined;
    this.graphCheckpoint = undefined;
    if (this.legacyLifecycle) {
      this.executionContext = undefined;
      this.subagentExecutor = undefined;
      this.initialized = false;
    }
  }

  /** Compatibility facade: all DAG execution now shares the GraphRunner path. */
  async executeWithDAG(tasks: AgentTask[]): Promise<ParallelExecutionResult> {
    return this.executeParallel(tasks);
  }
}
