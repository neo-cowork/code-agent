// ============================================================================
// TaskManager - Multi-session task orchestration
// Wave 5: 多任务并行支持
// ----------------------------------------------------------------------------
// session.status 回写契约（概览/侧栏数据源统一，2026-07-27）：
// - 内存状态每次迁移都经 persistSessionState 落 sessions.status；
//   崩溃重启时由 startupMaintenance 的 markCrashedActiveSessions 追认：
//   running/paused/cancelling → interrupted、queued → orphaned。
// - 失败终态落 'error' 后，finally 里的内存 idle 归位（释放任务槽）不得把
//   DB 覆盖回 idle——否则重启后侧栏把失败会话误显示为「已完成」。
// - 成功终态沿用 'idle' 约定（与 codex/kimi 引擎 adapter 一致），
//   侧栏经 messageCount 兜底推导为「已完成」。
// - 定时运行的终态由 settlePrimaryRunSessionStatus 先落库。收尾走
//   releaseSettledSession，只放运行时资源，不再把 sessions.status 写回 idle。
// ============================================================================

import { withChatRevision } from '../services/commandCenter/chatTurnRevision';
import { projectInferenceHistory, projectResumeHistory } from '../context/inferenceHistory';
import { EventEmitter } from 'events';
import { app, AppWindow, hasInteractiveUi } from '../platform';
import type { AgentEvent, Message, MessageMetadata, MessageSnapshotData, PermissionRequest } from '../../shared/contract';
import type { PermissionDeliveryOutcome, PermissionResponse } from '../../shared/contract/permission';
import { AgentOrchestrator } from '../agent/agentOrchestrator';
import type { BackgroundRunOptions } from './backgroundApproval';
import type { AgentRunOptions } from '../research/types';
import type { ConfigService } from '../services/core/configService';
import { TaskManagerReadiness } from './taskManagerReadiness';
import type { PlanningService } from '../planning';
import { getPermissionModeManager } from '../permissions/modes';
import { settleCrossRunSiblingApprovals } from '../permissions/runGrantScope';
import { Semaphore } from './Semaphore';
import { registerAutomationRunTracker } from './automationRunTracker';
import { createLogger } from '../services/infra/logger';
import { getDatabase } from '../services/core/databaseService';
import { DAG_CHANNELS } from '../../shared/ipc/channels';
import { MessageDeltaAccumulator } from '../protocol/messageDeltaAccumulator';
import type { SteerOrQueueOutcome } from '../runtime/steerQueueFence';
import type { ConversationModelSpec } from '../../shared/contract/conversationEnvelope';
import type { SessionStatus as PersistedSessionStatus } from '../../shared/contract/session';
import type { WorkspaceScope } from '../../shared/contract/project';
import { getModelSessionState } from '../session/modelSessionState';
import { RunSessionConflictError, type RunRegistry } from '../runtime/runRegistry';
import { getProjectSourceTrustFailureMarker } from '../services/project/projectSourceTrustError';
import { getBackgroundTaskManager } from '../session/backgroundTaskManager';
import { executingBackgroundPrimaryRunId, withBackgroundPrimaryRun } from '../session/backgroundSettlementHold';
import { generateMessageId } from '../../shared/utils/id';
import { settleBackgroundRunOnRejection, type BackgroundRunErrorRecord } from './backgroundTaskTerminal';
import { getModelAuthFailureMarker } from '../model/errorClassifier';
import { interruptSessionWaits, stopSessionBackgroundWork } from './sessionBackgroundStop';
import { cancelBackgroundApprovalsForNewMessage, isAuxiliaryLifecycle, isAuxiliaryWithdrawalMarker, supersedeBackgroundApprovalsOnSteer, withdrawBackgroundApprovalsForIdleSteer } from './backgroundApprovalWithdrawal';
import { persistTaskManagerEvent, type TurnState } from './taskManagerEventPersistence';
import { BrowserTakeoverErrors } from './browserTakeoverErrors';
import { BackgroundDenialTimeout } from './backgroundDenialTimeout';
import { captureRunStartFileEvidence, captureWorkspaceSnapshot } from '../agent/workspaceSnapshot';
import { backgroundRunError, releaseBackgroundRun, resolveBackgroundRunCompletion, resolveParkedBrowserTakeoverCompletion } from './backgroundRunFinish';
import { stripTaskOutcomeMarkerFromError } from './taskOutcomeMarkerStrip';
import { BackgroundRunEventFilter, stripTaskOutcomeSnapshot } from './backgroundRunEventFilter';
import { recoverDelegatedUserRuleContext } from '../services/commandCenter/sessionCommandTaskMarker';
import { backgroundTaskRunOptions } from './backgroundTaskRunOptions';
import { cancelBackgroundRun, runBoundedBackgroundTool, type BoundedBackgroundToolInput } from './boundedBackgroundTool';
import { canHydrateSessionContext, reconcileSessionContextIfIdle } from './sessionContextReconciliation';
import {
  DEFAULT_CONFIG,
  SESSION_STOP_REQUESTED_EVENT,
  type BackgroundTaskRun,
  type BackgroundTaskRunStatus,
  type OrchestratorWrapper,
  type SessionState,
  type TaskManagerConfig,
  type TaskManagerEvent,
  type TaskManagerEventType,
} from './taskManagerTypes';

export type {
  SessionStatus,
  SessionState,
  TaskManagerConfig,
  TaskManagerEvent,
  TaskManagerEventType,
} from './taskManagerTypes';

const logger = createLogger('TaskManager');

function isBackgroundApprovalDetached(sessionId: string): boolean {
  if (hasInteractiveUi()) return false;
  const modes = getPermissionModeManager();
  return !(modes.isUnattendedSession(sessionId) || modes.isLiveVoiceSession(sessionId)
    || modes.isUnattendedApprovalTerminal(sessionId) || modes.isUnattendedApprovalDegrade(sessionId));
}

// ============================================================================
// TaskManager Class
// ============================================================================

/**
 * TaskManager - 多会话任务编排器
 *
 * 负责管理多个会话的并发执行：
 * - 控制同时运行的会话数量（信号量）
 * - 管理等待队列
 * - 支持软中断和硬取消
 * - 会话状态追踪和通知
 *
 * @example
 * ```typescript
 * const taskManager = getTaskManager();
 *
 * // 启动任务（可能排队）
 * await taskManager.startTask('session-1', '帮我写一个贪吃蛇游戏');
 *
 * // 取消任务
 * await taskManager.cancelTask('session-1');
 *
 * // 监听状态变化
 * taskManager.on('state_change', (event) => {
 *   console.log(`Session ${event.sessionId} is now ${event.data.status}`);
 * });
 * ```
 */
export class TaskManager extends EventEmitter {
  private config: TaskManagerConfig;
  private semaphore: Semaphore;
  private activeOrchestrators: Map<string, OrchestratorWrapper> = new Map();
  /** ADR-054：同一会话内按 taskId 隔离的后台 run。 */
  private backgroundRuns = new Map<string, BackgroundTaskRun>();
  /** permission requestId → 后台 taskId，保证审批只回到发起它的 run。 */
  private backgroundPermissionOwners = new Map<string, string>();
  /** 主 run 的 run 级终态 error 记账（agent 终态收线用；可恢复 error 不记，见 backgroundTaskTerminal）。 */
  private backgroundRunTerminalErrors = new Map<string, BackgroundRunErrorRecord>();
  private activeModelSpecs = new Map<string, ConversationModelSpec>();
  private sessionStates: Map<string, SessionState> = new Map();
  private readonly automationRuns = registerAutomationRunTracker(this, (id) => this.emitEvent('state_change', id, this.getSessionState(id)));
  private waitingQueue: string[] = [];
  private queueTimeouts: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private cancellingSessions: Set<string> = new Set();
  private cancelledEventEmitted: Set<string> = new Set();

  // 依赖注入
  private configService: ConfigService | null = null;
  private readonly readiness = new TaskManagerReadiness();
  private planningService: PlanningService | undefined;
  private onAgentEvent: ((sessionId: string, event: AgentEvent) => void) | null = null;
  /**
   * agent 事件流的旁路观察者（§2 语音中途进度）。
   *
   * `onAgentEvent` 是**单个**注入回调（createAgentRuntime 设一次），它是主消费者，
   * 不能被抢。需要旁听这条流的模块（目前只有语音层）挂这里——只读、不影响主链、
   * 抛异常也吞掉，观察者绝不许把 agent 循环带崩。
   */
  private agentEventObservers = new Set<(sessionId: string, event: AgentEvent, taskId?: string) => void>();
  private runRegistry: RunRegistry | undefined;

  // 当前活跃会话 ID（用于 getAgentOrchestrator 兼容层）
  private currentSessionId: string | null = null;

  // Per-session turnState for message aggregation (moved from createAgentRuntime)
  private turnStateBySession: Map<string, TurnState> = new Map();
  private messageDeltaAccumulator = new MessageDeltaAccumulator();
  private outcomeEventFilter = new BackgroundRunEventFilter();

  constructor(config: Partial<TaskManagerConfig> = {}) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.semaphore = new Semaphore(this.config.maxConcurrentTasks);
    logger.info(`TaskManager initialized with max ${this.config.maxConcurrentTasks} concurrent tasks`);
  }

  // --------------------------------------------------------------------------
  // Initialization
  // --------------------------------------------------------------------------

  /**
   * 初始化 TaskManager 依赖
   */
  initialize(deps: {
    configService: ConfigService;
    planningService?: PlanningService;
    runRegistry?: RunRegistry;
    onAgentEvent: (sessionId: string, event: AgentEvent) => void;
  }): void {
    this.configService = deps.configService;
    this.planningService = deps.planningService;
    if (this.runRegistry?.backgroundRunOwner === this) this.runRegistry.backgroundRunOwner = undefined;
    this.runRegistry = deps.runRegistry;
    if (this.runRegistry) this.runRegistry.backgroundRunOwner = this;
    this.onAgentEvent = deps.onAgentEvent;
    this.readiness.markReady();
    logger.info('TaskManager dependencies initialized');
  }

  waitUntilReady(timeoutMs: number): Promise<boolean> {
    return this.readiness.wait(timeoutMs);
  }

  /**
   * 设置 PlanningService（在 bootstrap Phase 4b 初始化后调用）
   * 同时更新已存在的 orchestrator 实例
   */
  setPlanningService(service: PlanningService): void {
    this.planningService = service;
    // Update existing orchestrators with the new planning service
    for (const [sessionId, wrapper] of this.activeOrchestrators) {
      wrapper.orchestrator.setPlanningService(service);
      logger.debug(`Updated planningService for session ${sessionId}`);
    }
  }

  // --------------------------------------------------------------------------
  // Public Methods
  // --------------------------------------------------------------------------

  /**
   * 启动任务
   *
   * 如果有可用的并发槽位，立即执行；否则加入等待队列。
   *
   * @param sessionId - 会话 ID
   * @param message - 用户消息
   * @param attachments - 可选的附件
   * @returns Promise 在任务完成后 resolve
   */
  async startTask(
    sessionId: string,
    message: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    messageMetadata?: MessageMetadata,
    clientMessageId?: string,
  ): Promise<void> {
    if (!this.configService || !this.onAgentEvent) {
      throw new Error('TaskManager not initialized. Call initialize() first.');
    }

    if (this.hasActivePrimaryRun(sessionId)) {
      throw new RunSessionConflictError(sessionId, this.runRegistry?.getBySessionId(sessionId)?.context.runId);
    }

    // 检查是否已经在运行或排队
    const currentState = this.sessionStates.get(sessionId);
    if (
      currentState?.status === 'running'
      || currentState?.status === 'paused'
      || currentState?.status === 'queued'
      || currentState?.status === 'cancelling'
    ) {
      logger.warn(`Session ${sessionId} is already ${currentState.status}`);
      throw new Error(`Session ${sessionId} is already ${currentState.status}`);
    }

    // 新一轮在前台起跑：该会话遗留的后台终态行已过期，清掉，否则本轮的完成通知会被后台分支吞掉
    getBackgroundTaskManager().dismissTerminal(sessionId);

    // 尝试获取信号量
    if (this.semaphore.tryAcquire()) {
      // 立即执行
      await this.executeTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
    } else {
      // 加入队列
      await this.enqueueTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
    }
  }

  /**
   * Resume a durable run that the recovery kernel already claimed. The supplied
   * history is installed verbatim and the existing runId is adopted by the live
   * orchestrator; this path never creates a new user turn.
   */
  async resumeExistingDurableRun(
    sessionId: string,
    runId: string,
    messages: Message[],
    options?: AgentRunOptions & {
      recoveredWorkingDirectory?: string;
      onRecoveredRunStart?: () => Promise<void>;
    },
    messageMetadata?: MessageMetadata,
    clientMessageId?: string,
  ): Promise<void> {
    if (!this.configService || !this.onAgentEvent) throw new Error('TaskManager not initialized. Call initialize() first.');
    if (!this.runRegistry?.hasDurableOwner(runId)) throw new Error(`Durable run ${runId} is not claimed for resume`);
    const existingHandle = this.runRegistry.get(runId);
    if (existingHandle && existingHandle.context.sessionId !== sessionId) throw new Error(`Durable run ${runId} belongs to session ${existingHandle.context.sessionId}`);
    if (!clientMessageId) throw new Error(`Durable run ${runId} resume requires source message id`);
    const { source, inferenceMessages } = projectResumeHistory(messages, clientMessageId, runId);
    const currentStatus = this.sessionStates.get(sessionId)?.status ?? ''; if (['running', 'paused', 'queued', 'cancelling'].includes(currentStatus)) throw new Error(`Session ${sessionId} is already ${currentStatus}`);
    await this.semaphore.acquire(); this.updateSessionState(sessionId, { status: 'running', startTime: Date.now() });
    this.emitEvent('task_started', sessionId, { runId, resumed: true });
    const wrapper = this.getOrCreateOrchestrator(sessionId);
    const checkpointState = this.runRegistry.getDurableCheckpointState(runId) as { workspace?: { cwd?: unknown } } | undefined;
    const resumeCwd = (typeof checkpointState?.workspace?.cwd === 'string' && checkpointState.workspace.cwd.trim()) ? checkpointState.workspace.cwd
      : (getDatabase().isReady ? getDatabase().getSession(sessionId)?.workingDirectory : undefined);
    if (resumeCwd) wrapper.orchestrator.setWorkingDirectory(resumeCwd, { syncWorkspaceServices: false });
    wrapper.orchestrator.setMessages(inferenceMessages);
    try {
      const { recoveredWorkingDirectory, onRecoveredRunStart, ...runOptions } = options ?? {};
      if (recoveredWorkingDirectory) {
        // Native recovery has revalidated this directory. Keep the same cwd while
        // the live orchestrator re-evaluates the session's current authority.
        wrapper.orchestrator.setWorkingDirectory(recoveredWorkingDirectory, { syncWorkspaceServices: false });
      }
      await onRecoveredRunStart?.();
      const turn = { sessionId, runId, startedAt: source.timestamp, history: messages };
      await withChatRevision(this, turn, () => withBackgroundPrimaryRun(sessionId, runId, () => wrapper.orchestrator.resumeExistingDurableRun(
        source.content,
        source.attachments,
        {
          ...runOptions,
          mode: options?.mode ?? 'normal',
          runId,
          resumeExistingDurableRun: true,
          disableAutoAgent: true,
        },
        messageMetadata ?? source.metadata,
        clientMessageId ?? source.id,
      )));
      if (this.cancellingSessions.has(sessionId)) {
        const currentHandle = this.runRegistry?.get(runId); if (currentHandle && this.runRegistry?.hasDurableOwner(runId)) await this.runRegistry.parkDurable(runId, { reason: 'user_stop' }, currentHandle);
        this.finishCancelledSession(sessionId, { clearMarker: true });
      } else {
        this.updateSessionState(sessionId, { status: 'idle' });
        this.emitEvent('task_completed', sessionId, { runId, resumed: true });
      }
    } catch (error) {
      if (this.cancellingSessions.has(sessionId)) {
        this.finishCancelledSession(sessionId, { clearMarker: true });
        return;
      }
      const errorMessage = error instanceof Error ? stripTaskOutcomeMarkerFromError(error.message) : 'Unknown error';
      const failure = getProjectSourceTrustFailureMarker(error) ?? getModelAuthFailureMarker(error);
      this.updateSessionState(sessionId, { status: 'error', error: errorMessage });
      await settleBackgroundRunOnRejection(sessionId, errorMessage, runId, {
        awaitPendingTerminal: () => this.whenAgentEventsSettled(sessionId),
        readRunError: () => this.backgroundRunTerminalErrors.get(sessionId),
      });
      this.emitEvent('task_error', sessionId, {
        runId,
        error: errorMessage,
        ...(failure ? { failure } : {}),
      });
    } finally {
      this.semaphore.release();
      this.processQueue();
      if (this.sessionStates.get(sessionId)?.status === 'error') {
        this.updateSessionState(sessionId, { status: 'idle' }, { persistStatus: 'error' });
      }
    }
  }

  /**
   * 在同一会话下启动一个独立后台 run。生命周期与控制键是 taskId，消息与审批仍归属
   * 原 sessionId；run 注册为 auxiliary，因此不会抢走会话主 run 的控制句柄。
   */
  async startBackgroundTask(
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
    if (!this.configService || !this.onAgentEvent) {
      throw new Error('TaskManager not initialized. Call initialize() first.');
    }
    if (this.backgroundRuns.has(taskId)) throw new Error(`Background task ${taskId} is already running`);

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
    const orchestrator = this.createOrchestrator(sessionId, taskId, title, questionTaskName, options?.confirmBeforeRun, denial, takeover);
    // workspaceScope 仍可缺省：无项目后台 run 可以继续执行读任务，但不会获得写边界。
    if (workspaceScope) orchestrator.setWorkspaceScopeAuthority(workspaceScope);

    if (session?.messages.length) orchestrator.setMessages(session.messages);
    if (session?.workingDirectory) {
      orchestrator.setWorkingDirectory(session.workingDirectory, { syncWorkspaceServices: false });
    }

    this.backgroundRuns.set(taskId, {
      taskId, sessionId, orchestrator, status: 'running',
      delegatedRole: delegatedContext && { roleId: delegatedContext.roleId },
    });
    this.emitEvent('task_started', sessionId, { taskId });
    try {
      await orchestrator.sendMessage(
        message,
        attachments,
        backgroundTaskRunOptions(options, delegatedContext, delegatedContext ? taskId : undefined),
        messageMetadata,
      );
      const live = this.backgroundRuns.get(taskId);
      if (live?.status === 'cancelling') {
        this.emitEvent('task_cancelled', sessionId, { taskId, ...(live.cancellationReason ? { cancellationReason: live.cancellationReason } : {}) });
      } else {
        const completion = denial.resolve() ?? completionForRun();
        if (completion.type === 'task_waiting_for_user') takeover.settle(true);
        this.emitEvent(completion.type, sessionId, { taskId, ...completion.data });
      }
    } catch (error) {
      const live = this.backgroundRuns.get(taskId);
      if (live?.status === 'cancelling') {
        this.emitEvent('task_cancelled', sessionId, { taskId, ...(live.cancellationReason ? { cancellationReason: live.cancellationReason } : {}) });
      } else {
        const completion = (error instanceof Error ? denial.resolve(error) : undefined)
          ?? resolveParkedBrowserTakeoverCompletion(orchestrator, inheritedMessageIds, session?.workingDirectory, sessionId);
        if (completion?.type === 'task_waiting_for_user') takeover.settle(true);
        if (completion) this.emitEvent(completion.type, sessionId, { taskId, ...completion.data });
        else this.emitEvent('task_error', sessionId, { taskId, ...backgroundRunError(error) });
      }
    } finally {
      for (const event of takeover.settle(false)) void this.trackEventHandling(sessionId, this.handleAgentEvent(sessionId, event, taskId));
      releaseBackgroundRun(taskId, this.backgroundRuns, this.outcomeEventFilter, this.backgroundPermissionOwners);
    }
  }

  executeBoundedBackgroundTool(input: BoundedBackgroundToolInput) {
    return runBoundedBackgroundTool({ initialized: Boolean(this.configService && this.onAgentEvent), backgroundRuns: this.backgroundRuns,
      createOrchestrator: (s, k, t) => this.createOrchestrator(s, k, t), emitEvent: (t, s, d) => this.emitEvent(t, s, d),
      emitAgentEvent: (s, e, k) => this.handleAgentEvent(s, e, k), release: (id) => releaseBackgroundRun(id, this.backgroundRuns, this.outcomeEventFilter, this.backgroundPermissionOwners) }, input);
  }

  cancelBackgroundTask(taskId: string, reason?: 'idle-reaped' | 'approval-withdrawn'): Promise<boolean> {
    return cancelBackgroundRun(this.backgroundRuns, taskId, reason);
  }

  /** An idle-foreground redirect withdraws only background tasks currently waiting for approval. */
  cancelBackgroundTasksAwaitingApproval(sessionId: string): void {
    cancelBackgroundApprovalsForNewMessage(sessionId, this.backgroundRuns, (taskId) => this.cancelBackgroundTask(taskId, 'approval-withdrawn'));
  }

  /** A steer (redirect while a run is live) voids this session's background approval cards without stopping the runs. */
  supersedeBackgroundApprovalsForSteer(sessionId: string): void {
    supersedeBackgroundApprovalsOnSteer(sessionId, this.backgroundRuns);
  }

  /** True while this background run still holds an approval resolver. */
  hasPendingBackgroundPermission(taskId: string): boolean {
    const run = this.backgroundRuns.get(taskId);
    if (!run) return false;
    return run.orchestrator.getPendingPermissionRequests().length > 0;
  }

  async interruptBackgroundTask(
    taskId: string,
    message: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    /** 用户在成员视图直接补话/改道时带上：runtimeInputMode 决定改道回执，memberInput 让主对话折叠记录认得出它 */
    messageMetadata?: MessageMetadata,
  ): Promise<SteerOrQueueOutcome | null> {
    const run = this.backgroundRuns.get(taskId);
    if (run?.status !== 'running') return null;
    return run.orchestrator.interruptAndContinue(
      message,
      attachments,
      backgroundTaskRunOptions(options, run.delegatedRole),
      messageMetadata,
    );
  }

  getBackgroundTaskState(taskId: string): { sessionId: string; status: BackgroundTaskRunStatus } | undefined {
    const run = this.backgroundRuns.get(taskId);
    return run ? { sessionId: run.sessionId, status: run.status } : undefined;
  }

  /**
   * 中断并继续当前会话；如果当前没有 TaskManager-owned run，则作为新任务启动。
   */
  async interruptAndContinue(
    sessionId: string,
    message: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    messageMetadata?: MessageMetadata,
    clientMessageId?: string,
    expectedTurnId?: string,
  ): Promise<SteerOrQueueOutcome> {
    const state = this.getSessionState(sessionId, { managedOnly: true });

    if (state.status === 'queued') {
      await this.cancelTask(sessionId, { keepBackground: true });
      withdrawBackgroundApprovalsForIdleSteer(sessionId, this.backgroundRuns, (taskId) => this.cancelBackgroundTask(taskId, 'approval-withdrawn'), clientMessageId, messageMetadata?.workbench?.runtimeInputMode);
      await this.startTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
      return { outcome: 'steered' };
    }

    if (state.status === 'running' || state.status === 'paused' || state.status === 'cancelling') {
      const wrapper = this.activeOrchestrators.get(sessionId);
      if (!wrapper) {
        logger.warn(`No orchestrator found for session ${sessionId}; starting a fresh task for interrupt`);
        this.cleanupSession(sessionId);
        withdrawBackgroundApprovalsForIdleSteer(sessionId, this.backgroundRuns, (taskId) => this.cancelBackgroundTask(taskId, 'approval-withdrawn'), clientMessageId, messageMetadata?.workbench?.runtimeInputMode);
        await this.startTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
        return { outcome: 'steered' };
      }

      return wrapper.orchestrator.interruptAndContinue(
        message,
        attachments,
        options,
        messageMetadata,
        clientMessageId,
        expectedTurnId,
      );
    }

    withdrawBackgroundApprovalsForIdleSteer(sessionId, this.backgroundRuns, (taskId) => this.cancelBackgroundTask(taskId, 'approval-withdrawn'), clientMessageId, messageMetadata?.workbench?.runtimeInputMode);
    await this.startTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
    return { outcome: 'steered' };
  }

  /**
   * 中断任务（软中断）
   *
   * 等待当前工具执行完成后停止，有超时保护。
   * 超时后自动降级为强制取消。
   *
   * @param sessionId - 会话 ID
   */
  async interruptTask(sessionId: string): Promise<void> {
    const state = this.sessionStates.get(sessionId);
    if (state?.status !== 'running') {
      logger.warn(`Cannot interrupt session ${sessionId}: not running`);
      return;
    }

    logger.info(`Interrupting session ${sessionId} (soft interrupt)`);
    this.cancellingSessions.add(sessionId);
    this.updateSessionState(sessionId, { status: 'cancelling' });

    const wrapper = this.activeOrchestrators.get(sessionId);
    if (!wrapper) {
      logger.warn(`No orchestrator found for session ${sessionId}`);
      this.finishCancelledSession(sessionId, { clearMarker: true });
      return;
    }

    // 等待取消完成或超时（手工 clearTimeout 避免胜者侧 timer 长留）
    const cancelPromise = wrapper.orchestrator.cancel();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        cancelPromise,
        new Promise<void>((resolve) => {
          timeoutId = setTimeout(() => {
            logger.warn(`Interrupt timeout for session ${sessionId}, forcing cancel`);
            resolve();
          }, this.config.interruptTimeout);
        }),
      ]);
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }

    // executeTask owns the terminal state transition once sendMessage unwinds.
  }

  /**
   * 取消任务（硬取消）
   *
   * 立即停止执行，不等待当前工具完成。
   *
   * @param sessionId - 会话 ID
   */
  async cancelTask(sessionId: string, options?: { keepBackground?: boolean; persistUserStop?: boolean }): Promise<void> {
    // 后台级联必须先于下面所有按前台状态的 early-return：前台 idle（委派后的常态）时也要停后台。
    // keepBackground：只想摘掉前台（排队中被改道、切会话、进程收尾）的内部调用不是用户 Stop，不动后台。
    const backgroundSettled = options?.keepBackground
      ? Promise.resolve()
      : this.cancelSessionBackgroundWork(sessionId, options?.persistUserStop);
    try {
      await this.cancelForegroundTask(sessionId);
    } finally {
      await backgroundSettled;
    }
  }

  /**
   * 用户 Stop 的后台级联：同步 abort 该会话全部运行中后台任务（指挥台委派任务 +
   * run_in_background 子代理），返回的 promise 限时等待收线（永不 reject）。
   * 无前台 orchestrator 的入口（web /api/cancel 的 idle 会话）直接调用本方法。
   */
  cancelSessionBackgroundWork(sessionId: string, persistUserStop = true): Promise<void> {
    if (persistUserStop) interruptSessionWaits(sessionId);
    this.emit(SESSION_STOP_REQUESTED_EVENT, { type: SESSION_STOP_REQUESTED_EVENT, sessionId });
    return stopSessionBackgroundWork({
      sessionId,
      backgroundRuns: this.backgroundRuns,
      persistUserStop,
      cancelBackgroundTask: (taskId) => this.cancelBackgroundTask(taskId),
    });
  }

  private async cancelForegroundTask(sessionId: string): Promise<void> {
    const state = this.sessionStates.get(sessionId);
    if (!state) {
      logger.warn(`Session ${sessionId} not found`);
      return;
    }

    if (state.status === 'queued') {
      // 从队列中移除
      this.removeFromQueue(sessionId);
      this.updateSessionState(sessionId, { status: 'idle' });
      this.emitEvent('task_cancelled', sessionId);
      return;
    }

    if (state.status === 'running' || state.status === 'paused' || state.status === 'cancelling') {
      logger.info(`Cancelling session ${sessionId} (hard cancel)`);
      this.cancellingSessions.add(sessionId);
      this.updateSessionState(sessionId, { status: 'cancelling' });

      const wrapper = this.activeOrchestrators.get(sessionId);
      if (wrapper) {
        await wrapper.orchestrator.cancel();
      } else {
        this.finishCancelledSession(sessionId, { clearMarker: true });
      }
      // executeTask owns the terminal state transition once sendMessage unwinds.
    }
  }

  /**
   * 暂停任务。
   */
  pauseTask(sessionId: string): boolean {
    const state = this.sessionStates.get(sessionId);
    if (state?.status !== 'running') {
      logger.warn(`Cannot pause session ${sessionId}: not running`);
      return false;
    }

    const wrapper = this.activeOrchestrators.get(sessionId);
    if (!wrapper) {
      logger.warn(`No orchestrator found for session ${sessionId}`);
      return false;
    }

    wrapper.orchestrator.pause();
    this.updateSessionState(sessionId, { status: 'paused' });
    return true;
  }

  /**
   * 恢复任务。
   */
  resumeTask(sessionId: string): boolean {
    const state = this.sessionStates.get(sessionId);
    if (state?.status !== 'paused') {
      logger.warn(`Cannot resume session ${sessionId}: not paused`);
      return false;
    }

    const wrapper = this.activeOrchestrators.get(sessionId);
    if (!wrapper) {
      logger.warn(`No orchestrator found for session ${sessionId}`);
      return false;
    }

    wrapper.orchestrator.resume();
    this.updateSessionState(sessionId, { status: 'running' });
    return true;
  }

  /**
   * 获取会话状态。任务控制路径可只读取 TaskManager 接管的状态。
   */
  getSessionState(sessionId: string, options?: { managedOnly?: boolean }): SessionState {
    const automationState = options?.managedOnly ? undefined : this.automationRuns.get(sessionId);
    return automationState ?? this.sessionStates.get(sessionId) ?? { status: 'idle' };
  }

  /**
   * 获取所有会话状态
   */
  getAllStates(): Map<string, SessionState> {
    return this.automationRuns.merge(this.sessionStates);
  }

  getActiveModelSpec(sessionId: string): ConversationModelSpec | undefined {
    const modelSpec = this.activeModelSpecs.get(sessionId);
    return modelSpec ? { ...modelSpec } : undefined;
  }

  /**
   * 获取等待队列
   */
  getWaitingQueue(): string[] {
    return [...this.waitingQueue];
  }

  /**
   * Primary runs include the direct web AgentLoop path, which does not update
   * TaskManager.sessionStates. Auxiliary background/wake runs deliberately do
   * not occupy this per-session control index.
   */
  hasActivePrimaryRun(sessionId: string): boolean {
    return this.runRegistry?.hasSession(sessionId) ?? false;
  }

  /** 有 run 从 registry 退场（含前台轮结束）时回调；无 registry 时是空操作。 */
  onRunIdle(listener: () => void): () => void {
    return this.runRegistry?.onIdleTransition(listener) ?? (() => undefined);
  }

  /**
   * 获取统计信息
   */
  getStats(): {
    running: number;
    queued: number;
    available: number;
    maxConcurrent: number;
  } {
    return {
      running: this.semaphore.inUse() + this.automationRuns.count,
      queued: this.waitingQueue.length,
      available: this.semaphore.available(),
      maxConcurrent: this.config.maxConcurrentTasks,
    };
  }

  /**
   * 清理会话资源
   *
   * 会话关闭时调用，释放相关资源。
   */
  cleanup(sessionId: string): void {
    this.cleanupSession(sessionId);
  }

  /**
   * 定时运行收尾。终态已经落库并广播过，这里只放 orchestrator、队列和回合状态。
   * 不写 sessions.status，也不改那次终态的 updated_at。
   */
  releaseSettledSession(sessionId: string): void {
    this.cleanupSession(sessionId, { preservePersistedStatus: true });
  }

  /**
   * 设置工作目录
   */
  setWorkingDirectory(sessionId: string, directory: string): void {
    const wrapper = this.activeOrchestrators.get(sessionId);
    if (wrapper) {
      wrapper.orchestrator.setWorkingDirectory(directory);
    }
  }

  /**
   * 设置会话上下文（消息历史）
   *
   * 用于恢复会话时加载历史消息，确保 Agent 能够继续之前的对话。
   *
   * @param sessionId - 会话 ID
   * @param messages - 历史消息数组
   */
  setSessionContext(sessionId: string, messages: Message[]): void {
    // auxiliary run 的中间消息与工具结果会以 isMeta=true 回写到同一会话，供审计和
    // 任务状态投影使用，但不能重新灌进前台 orchestrator 的模型历史。否则用户在后台
    // 任务运行期间重新打开会话后，序列会变成：
    // assistant(delegate_task) -> meta user(child prompt) -> tool(spawn accepted)，
    // AI SDK 会把本来存在的 tool result 判成缺失，后续正常聊天直接失败。
    const inferenceMessages = projectInferenceHistory(messages);
    const wrapper = this.activeOrchestrators.get(sessionId);
    if (wrapper) {
      wrapper.orchestrator.setMessages(inferenceMessages);
      logger.debug(`Session context set for ${sessionId}, ${inferenceMessages.length} inference messages`);
    } else {
      // 如果 Orchestrator 还不存在，先创建再设置
      const newWrapper = this.getOrCreateOrchestrator(sessionId);
      newWrapper.orchestrator.setMessages(inferenceMessages);
      logger.debug(`Created orchestrator and set context for ${sessionId}, ${inferenceMessages.length} inference messages`);
    }
  }

  /**
   * Atomically reserve the idle check and hydrate a session before its next task.
   * The synchronous check and set prevent a competing startTask call from
   * having its live orchestrator history replaced after it has begun.
   */
  setSessionContextIfIdle(sessionId: string, messages: Message[], options?: { treatQueuedAsIdle?: boolean }): boolean {
    if (!canHydrateSessionContext({
      status: this.sessionStates.get(sessionId)?.status, hasActivePrimaryRun: this.hasActivePrimaryRun(sessionId),
      orchestrator: this.activeOrchestrators.get(sessionId)?.orchestrator,
    }, options)) return false;
    if (messages.length > 0) this.setSessionContext(sessionId, messages);
    return true;
  }

  /** Reconcile rows persisted by another entry point into a resident orchestrator. */
  reconcileSessionContextIfIdle(sessionId: string, messages: Message[]): boolean {
    const reconciled = reconcileSessionContextIfIdle({
      status: this.sessionStates.get(sessionId)?.status, hasActivePrimaryRun: this.hasActivePrimaryRun(sessionId),
      orchestrator: this.activeOrchestrators.get(sessionId)?.orchestrator,
    }, messages);
    return reconciled;
  }

  /**
   * 获取会话的 Orchestrator（如果存在）
   *
   * @param sessionId - 会话 ID（可选，不传则返回当前活跃会话的 orchestrator）
   * @returns Orchestrator 实例或 undefined
   */
  getOrchestrator(sessionId?: string): AgentOrchestrator | undefined {
    const id = sessionId || this.currentSessionId;
    if (!id) return undefined;
    return this.activeOrchestrators.get(id)?.orchestrator;
  }

  private readonly inflightEventHandlers = new Map<string, Set<Promise<void>>>();

  private trackEventHandling(sessionId: string, handling: Promise<void>): Promise<void> {
    const set = this.inflightEventHandlers.get(sessionId) ?? new Set<Promise<void>>();
    this.inflightEventHandlers.set(sessionId, set);
    set.add(handling);
    void handling.finally(() => {
      set.delete(handling);
      if (set.size === 0 && this.inflightEventHandlers.get(sessionId) === set) this.inflightEventHandlers.delete(sessionId);
    }).catch(() => undefined);
    return handling;
  }

  /** orchestrator 不 await onEvent：run 返回时 task_complete 的落库/收口链可能还在跑，等它们排空。 */
  async whenAgentEventsSettled(sessionId: string): Promise<void> {
    for (let pending = this.inflightEventHandlers.get(sessionId); pending?.size; pending = this.inflightEventHandlers.get(sessionId)) {
      await Promise.allSettled([...pending]);
    }
  }

  /**
   * 向会话事件流注入一个 AgentEvent（走与 orchestrator onEvent 相同的广播链）。
   * 供不经 orchestrator 的路径（如外部引擎分支）发观测事件，例如
   * routing_resolved 降级信号。
   */
  emitAgentEventForSession(sessionId: string, event: AgentEvent): void {
    if (!this.onAgentEvent) {
      // N-FIX-FLAKY-TERMINAL-RESULT-PROJECTION-LATE-SETTLE：initialize() 之前的迟到
      // emit（如后台停止说明经投影重试在宿主未起/已拆窗口补投）不能走 handleAgentEvent
      // —— 里面的 this.onAgentEvent! 抛 TypeError，又因上面的 void 无人接，变成
      // unhandled rejection 把整轮 vitest 假红。这里安静丢弃并留一条可区分的 warn。
      logger.warn('Agent event emitted before TaskManager initialize(); event dropped', {
        reason: 'emit_agent_event_before_initialize',
        sessionId,
        eventType: event.type,
      });
      return;
    }
    void this.handleAgentEvent(sessionId, event);
  }

  /** Persist a standalone reply and broadcast it without notifying run observers. */
  async deliverForegroundReply(sessionId: string, message: Message): Promise<void> {
    const { getSessionManager } = await import('../services/infra/sessionManager');
    await getSessionManager().addMessageToSession(sessionId, message);
    this.broadcastPersistedMessage(sessionId, message);
  }

  /** Show a stored standalone reply in open windows only; run observers would take it for their own run's reply. */
  broadcastPersistedMessage(sessionId: string, message: Message): void {
    this.onAgentEvent?.(sessionId, { type: 'message', data: message });
  }

  /**
   * 获取或创建当前会话的 Orchestrator（公开版本，供外部消费方使用）
   *
   * @param sessionId - 会话 ID（可选，不传则使用当前活跃会话）
   * @returns Orchestrator 实例或 undefined（如果未初始化或无活跃会话）
   */
  getOrCreateCurrentOrchestrator(sessionId?: string): AgentOrchestrator | undefined {
    const id = sessionId || this.currentSessionId;
    if (!id || !this.configService || !this.onAgentEvent) return undefined;
    return this.getOrCreateOrchestrator(id).orchestrator;
  }

  /**
   * 获取当前活跃会话 ID
   */
  getCurrentSessionId(): string | null {
    return this.currentSessionId;
  }

  /**
   * 旁听 agent 事件流。返回退订函数——**调用方必须在用完时退订**，
   * 否则观察者会跟着模块级单例活到进程结束。
   */
  observeAgentEvents(observer: (sessionId: string, event: AgentEvent, taskId?: string) => void): () => void {
    this.agentEventObservers.add(observer);
    return () => { this.agentEventObservers.delete(observer); };
  }

  /** 广播给旁路观察者。单个观察者抛异常只留痕，绝不影响主链与其它观察者。 */
  private notifyAgentEventObservers(sessionId: string, event: AgentEvent, taskId?: string): void {
    if (!this.agentEventObservers.size) return;
    for (const observer of [...this.agentEventObservers]) {
      try {
        observer(sessionId, event, taskId);
      } catch (error) {
        logger.warn('agent event observer threw', { error: String(error) });
      }
    }
  }

  /**
   * 设置当前活跃会话 ID
   */
  setCurrentSessionId(id: string | null): void {
    this.currentSessionId = id;
  }

  /**
   * 处理权限响应
   */
  handlePermissionResponse(
    sessionId: string,
    requestId: string,
    response: PermissionResponse,
    updatedArgs?: Record<string, unknown>,
  ): PermissionDeliveryOutcome {
    const backgroundTaskId = this.backgroundPermissionOwners.get(requestId);
    if (backgroundTaskId) {
      const background = this.backgroundRuns.get(backgroundTaskId);
      if (!background) return 'no_orchestrator';
      // 属主以 requestId 为准（FB-1408：调用方会话 id 可能缺省或是 web「最后触碰会话」兜底），不一致只留痕不拒收；同时留应答路由痕迹。
      if (background.sessionId !== sessionId) logger.warn('Background permission response session mismatch; routing by requestId owner', { requestId, callerSessionId: sessionId, ownerSessionId: background.sessionId });
      logger.info('Permission response routed to background task orchestrator', {
        requestId,
        backgroundTaskId,
        sessionId: background.sessionId,
      });
      const answered = response === 'allow_run' ? background.orchestrator.getPendingPermissionRequests().find((request) => request.id === requestId) : undefined;
      const outcome = background.orchestrator.handlePermissionResponse(requestId, response, updatedArgs);
      // 'storage_unavailable' 是台账瞬时写失败、可重试：跟 'unknown_request' 一样不能
      // 丢掉属主映射，否则用户再点一次就找不到这条后台 run，审批彻底不可裁决。
      if (outcome !== 'unknown_request' && outcome !== 'storage_unavailable') this.backgroundPermissionOwners.delete(requestId);
      if (outcome === 'delivered' && answered) settleCrossRunSiblingApprovals({ sessionId: background.sessionId, answered, source: background.orchestrator, primary: this.activeOrchestrators.get(background.sessionId)?.orchestrator, backgrounds: this.backgroundRuns.values(), backgroundPermissionOwners: this.backgroundPermissionOwners });
      return outcome;
    }
    const wrapper = this.activeOrchestrators.get(sessionId);
    if (!wrapper) {
      // 静默 return 是 2026-07-26「点了允许什么也没发生」的第二个藏身处：
      // 会话没有活跃 orchestrator（进程重启 / 会话已收）时内存里的 pending promise 早就没了，
      // 但调用方拿到的是 void，只能当成功。指名道姓报出来，别让它继续隐身。
      logger.warn('Permission response dropped: no active orchestrator for session', {
        sessionId,
        requestId,
        response,
        activeSessionIds: [...this.activeOrchestrators.keys()],
      });
      return 'no_orchestrator';
    }
    const answered = response === 'allow_run' ? wrapper.orchestrator.getPendingPermissionRequests().find((request) => request.id === requestId) : undefined;
    const outcome = wrapper.orchestrator.handlePermissionResponse(requestId, response, updatedArgs);
    if (outcome === 'delivered' && answered) settleCrossRunSiblingApprovals({ sessionId, answered, source: wrapper.orchestrator, primary: wrapper.orchestrator, backgrounds: this.backgroundRuns.values(), backgroundPermissionOwners: this.backgroundPermissionOwners });
    return outcome;
  }

  /**
   * 当前进程里仍可应答的审批请求。只枚举活 orchestrator 的 host 状态；
   * DB 中没有 resolver 的重启残留不会被伪装成可批准卡。
   */
  listPendingPermissionRequests(): PermissionRequest[] {
    const requestsById = new Map<string, PermissionRequest>();
    const collect = (orchestrator: AgentOrchestrator, fallbackSessionId: string) => {
      for (const request of orchestrator.getPendingPermissionRequests()) {
        requestsById.set(request.id, {
          ...request,
          sessionId: request.sessionId ?? fallbackSessionId,
        });
      }
    };

    for (const wrapper of this.activeOrchestrators.values()) {
      collect(wrapper.orchestrator, wrapper.sessionId);
    }
    for (const run of this.backgroundRuns.values()) {
      collect(run.orchestrator, run.sessionId);
    }
    return [...requestsById.values()];
  }

  /**
   * 更新配置
   */
  updateConfig(config: Partial<TaskManagerConfig>): void {
    const newMaxConcurrent = config.maxConcurrentTasks;
    if (newMaxConcurrent && newMaxConcurrent !== this.config.maxConcurrentTasks) {
      // 需要重建信号量（只有在没有运行任务时才安全）
      if (this.semaphore.inUse() === 0) {
        this.semaphore = new Semaphore(newMaxConcurrent);
        logger.info(`Updated max concurrent tasks to ${newMaxConcurrent}`);
      } else {
        logger.warn('Cannot update max concurrent tasks while tasks are running');
      }
    }
    this.config = { ...this.config, ...config };
  }

  /**
   * 关闭 TaskManager
   *
   * 取消所有运行中和排队的任务。
   */
  async shutdown(): Promise<void> {
    logger.info('Shutting down TaskManager...');

    // 取消所有排队任务
    for (const sessionId of [...this.waitingQueue]) {
      await this.cancelTask(sessionId, { keepBackground: true });
    }

    // 取消所有运行中任务
    for (const sessionId of this.activeOrchestrators.keys()) {
      await this.cancelTask(sessionId, { keepBackground: true });
    }

    // 清理信号量等待
    this.semaphore.clearWaiting('TaskManager shutdown');

    logger.info('TaskManager shutdown complete');
  }

  // --------------------------------------------------------------------------
  // Private Methods
  // --------------------------------------------------------------------------

  /**
   * 执行任务
   */
  private async executeTask(
    sessionId: string,
    message: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    messageMetadata?: MessageMetadata,
    clientMessageId?: string,
  ): Promise<void> {
    // Preflight can reject before the orchestrator registers its handle. Give that
    // rejection and the later native loop the same primary identity.
    const runId = options?.runId?.trim() || `run-${generateMessageId()}`;
    logger.info(`Executing task for session ${sessionId}`);

    const requestedModelSpec = options?.modelSpec;
    const sessionOverride = getModelSessionState().getOverride(sessionId);
    const activeModelSpec = requestedModelSpec
      ?? (sessionOverride && sessionOverride.adaptive !== true
        ? { provider: sessionOverride.provider, model: sessionOverride.model }
        : undefined);
    if (activeModelSpec) {
      this.activeModelSpecs.set(sessionId, activeModelSpec);
    }

    // 更新状态
    const startedAt = Date.now();
    this.updateSessionState(sessionId, { status: 'running', startTime: startedAt });
    this.emitEvent('task_started', sessionId);

    // 获取或创建 Orchestrator
    const wrapper = this.getOrCreateOrchestrator(sessionId);

    try {
      await withChatRevision(this, { sessionId, runId, startedAt }, () => withBackgroundPrimaryRun(sessionId, runId, () =>
        wrapper.orchestrator.sendMessage(message, attachments, options, messageMetadata, clientMessageId)));

      if (this.cancellingSessions.has(sessionId)) {
        this.finishCancelledSession(sessionId, { clearMarker: true });
        return;
      }

      // 任务完成
      this.updateSessionState(sessionId, { status: 'idle' });
      this.emitEvent('task_completed', sessionId);
    } catch (error) {
      if (this.cancellingSessions.has(sessionId)) {
        this.finishCancelledSession(sessionId, { clearMarker: true });
        return;
      }

      logger.error(`Task error for session ${sessionId}:`, error);
      // 事件里带的必须是字符串，不是 Error 对象：唯一的消费方
      // （voiceAgentCoordinator）按 `typeof === 'string'` 取值，塞 Error 进去
      // 等于让它每次都退化成兜底文案「执行失败」，真实原因（如「服务认证异常」）
      // 全程丢失（2026-07-28 G1 真机：用户只可能看到四个字的废话）。
      // 与下面 session state 的 error 同一份归一化，别各算各的。
      // 文案里引到的助手原话结局标记也在这里抠掉：会话状态、终态事件、等这一轮的后台运行拿到的都是干净文字。
      const errorMessage = error instanceof Error ? stripTaskOutcomeMarkerFromError(error.message) : 'Unknown error';
      // 结构化失败标记：message 已被归一成字符串，能救回来的原因只剩生产者带的字段。
      const failure = getProjectSourceTrustFailureMarker(error) ?? getModelAuthFailureMarker(error);
      this.updateSessionState(sessionId, { status: 'error', error: errorMessage });
      await settleBackgroundRunOnRejection(sessionId, errorMessage, runId, {
        awaitPendingTerminal: () => this.whenAgentEventsSettled(sessionId),
        readRunError: () => this.backgroundRunTerminalErrors.get(sessionId),
      });
      this.emitEvent('task_error', sessionId, {
        error: errorMessage,
        ...(failure ? { failure } : {}),
      });
    } finally {
      this.activeModelSpecs.delete(sessionId);
      // 释放信号量
      this.semaphore.release();

      // 处理队列中的下一个任务
      this.processQueue();

      // Error is observable as its own state transition, but the session is
      // reusable only after the task slot has been released. Publish that
      // settled idle transition here so host-owned follow-up work cannot race
      // the failed turn's finally cleanup. DB 侧留住 'error'（persistStatus 覆盖），
      // 崩溃追认之外的失败会话在重启后仍显示「出错」。
      if (this.sessionStates.get(sessionId)?.status === 'error') {
        this.updateSessionState(sessionId, { status: 'idle' }, { persistStatus: 'error' });
      }
    }
  }

  /**
   * 将任务加入队列
   */
  private async enqueueTask(
    sessionId: string,
    message: string,
    attachments?: unknown[],
    options?: AgentRunOptions,
    messageMetadata?: MessageMetadata,
    clientMessageId?: string,
  ): Promise<void> {
    logger.info(`Enqueueing task for session ${sessionId}`);

    this.waitingQueue.push(sessionId);
    this.updateSessionState(sessionId, {
      status: 'queued',
      queuePosition: this.waitingQueue.length,
    });
    this.updateQueuePositions();
    this.emitEvent('queue_update', sessionId);

    // 设置队列超时
    const timeoutId = setTimeout(() => {
      logger.warn(`Queue timeout for session ${sessionId}`);
      this.removeFromQueue(sessionId);
      this.updateSessionState(sessionId, {
        status: 'error',
        error: 'Queue timeout',
      });
      this.emitEvent('task_error', sessionId, { error: 'Queue timeout' });
    }, this.config.queueTimeout);

    this.queueTimeouts.set(sessionId, timeoutId);

    // 等待信号量
    try {
      await this.semaphore.acquire();

      // 检查是否还在队列中（可能被取消了）
      if (!this.waitingQueue.includes(sessionId)) {
        this.semaphore.release();
        return;
      }

      // 从队列移除
      this.removeFromQueue(sessionId);

      // 执行任务
      await this.executeTask(sessionId, message, attachments, options, messageMetadata, clientMessageId);
    } catch (error) {
      logger.error(`Failed to acquire semaphore for session ${sessionId}:`, error);
      this.removeFromQueue(sessionId);
      this.updateSessionState(sessionId, {
        status: 'error',
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
  }

  /**
   * 处理队列中的下一个任务
   */
  private processQueue(): void {
    // 队列处理在 enqueueTask 的 semaphore.acquire() 中自动完成
    // 这里只需要更新队列位置
    this.updateQueuePositions();
    this.emitEvent('queue_update', '');
  }

  /**
   * 从队列中移除
   */
  private removeFromQueue(sessionId: string): void {
    const index = this.waitingQueue.indexOf(sessionId);
    if (index !== -1) {
      this.waitingQueue.splice(index, 1);
    }

    // 清除超时
    const timeoutId = this.queueTimeouts.get(sessionId);
    if (timeoutId) {
      clearTimeout(timeoutId);
      this.queueTimeouts.delete(sessionId);
    }

    this.updateQueuePositions();
  }

  /**
   * 更新队列位置
   */
  private updateQueuePositions(): void {
    for (let i = 0; i < this.waitingQueue.length; i++) {
      const sessionId = this.waitingQueue[i];
      const state = this.sessionStates.get(sessionId);
      if (state?.status === 'queued') {
        state.queuePosition = i + 1;
      }
    }
  }

  /**
   * 获取或创建 Orchestrator
   *
   * 每个会话有独立的 Orchestrator 实例，确保并行执行时的完全隔离：
   * - 独立的消息历史
   * - 独立的工具执行器
   * - 独立的权限管理
   */
  private getOrCreateOrchestrator(sessionId: string): OrchestratorWrapper {
    let wrapper = this.activeOrchestrators.get(sessionId);

    if (!wrapper) {
      logger.debug(`Creating new orchestrator for session ${sessionId}`);

      // 每个会话创建独立的 Orchestrator，确保完全隔离
      const orchestrator = this.createOrchestrator(sessionId, sessionId);

      wrapper = {
        orchestrator,
        sessionId,
        createdAt: Date.now(),
      };

      this.activeOrchestrators.set(sessionId, wrapper);
      logger.info(`Orchestrator created for session ${sessionId}, total active: ${this.activeOrchestrators.size}`);
    }

    return wrapper;
  }

  private createOrchestrator(sessionId: string, eventKey: string, title?: string, questionTaskName?: string, confirmBeforeRun = false, denial?: BackgroundDenialTimeout, takeover?: BrowserTakeoverErrors): AgentOrchestrator {
    const configService = this.configService;
    if (!configService) throw new Error('TaskManager not initialized. Call initialize() first.');
    const orchestrator = new AgentOrchestrator({
      configService,
      planningService: this.planningService,
      runRegistry: this.runRegistry,
      hasApprovalUi: () => hasInteractiveUi(),
      // 后台 lane 没有页面时审批停车进收件箱（degrade），不再 60s 自动拒绝。
      // cron/heartbeat/channel/语音会话保持它们自己的停车模式，这里恒 false。
      ...(eventKey !== sessionId ? { isDetachedRun: () => isBackgroundApprovalDetached(sessionId) } : {}),
      backgroundTaskLane: eventKey !== sessionId,
      forcePermissionHandler: eventKey !== sessionId && confirmBeforeRun,
      backgroundTaskId: eventKey !== sessionId ? eventKey : undefined,
      backgroundTaskTitle: eventKey !== sessionId ? title : undefined,
      questionTaskName,
      onEvent: async (event: AgentEvent) => denial?.intercept(event) || takeover?.hold(event) ? undefined : this.trackEventHandling(sessionId, this.handleAgentEvent(sessionId, event, eventKey)),
      getHomeDir: () => app.getPath('home'),
      broadcastDAGEvent: (event) => {
        for (const win of AppWindow.getAllWindows()) {
          if (!win.isDestroyed() && win.webContents) {
            try {
              win.webContents.send(DAG_CHANNELS.EVENT, event);
            } catch (error) {
              logger.warn('广播 DAG 事件到渲染进程失败', { error: String(error) });
            }
          }
        }
      },
    });
    orchestrator.setSessionId(sessionId);
    return orchestrator;
  }

  /**
   * Persist agent events to session storage (moved from createAgentRuntime.ts)
   * Handles message aggregation, tool call results, and desktop notifications.
   */
  private async handleAgentEvent(sessionId: string, event: AgentEvent, eventKey = sessionId): Promise<void> {
    // Auxiliary cancellation markers belong only to the task's meta history;
    // never project them as a message in the active foreground conversation.
    if (isAuxiliaryWithdrawalMarker(sessionId, eventKey, event)) return;
    const snapshot = this.messageDeltaAccumulator.apply(eventKey, event);
    if (event.type === 'message_delta' && !snapshot) {
      return;
    }
    const outbound = this.outcomeEventFilter.apply(eventKey, event);
    if (outbound.length === 0) return;

    const finalSnapshot = (
      event.type === 'turn_end'
      || event.type === 'agent_complete'
      || event.type === 'agent_cancelled'
    )
      ? stripTaskOutcomeSnapshot(this.messageDeltaAccumulator.getSnapshot(eventKey, true))
      : null;
    const cleanSnapshot = stripTaskOutcomeSnapshot(snapshot) ?? finalSnapshot;

    for (const out of outbound) {
      if (out === outbound[outbound.length - 1] && finalSnapshot) {
        this.onAgentEvent?.(sessionId, { type: 'message_snapshot', data: finalSnapshot });
      }
      // Auxiliary lifecycle events must not change the foreground session's
      // running state; task observers still receive the complete lifecycle.
      if (!isAuxiliaryLifecycle(sessionId, eventKey, out)) {
        this.onAgentEvent?.(sessionId, out);
      }
      this.notifyAgentEventObservers(sessionId, out, eventKey === sessionId ? undefined : eventKey);
    }

    if (finalSnapshot) {
      this.messageDeltaAccumulator.clear(eventKey);
    }

    for (const out of outbound) {
      await this.persistEventToSession(sessionId, out, cleanSnapshot, eventKey);
    }
  }

  private async persistEventToSession(
    sessionId: string,
    event: AgentEvent,
    snapshot?: MessageSnapshotData | null,
    eventKey = sessionId,
  ): Promise<void> {
    await persistTaskManagerEvent({
      turnStateBySession: this.turnStateBySession,
      backgroundPermissionOwners: this.backgroundPermissionOwners,
      backgroundRunTerminalErrors: this.backgroundRunTerminalErrors,
      messageDeltaAccumulator: this.messageDeltaAccumulator,
      primaryRunId: executingBackgroundPrimaryRunId(sessionId) ?? this.runRegistry?.getBySessionId(sessionId)?.context.runId,
      getRunContext: (runId) => this.runRegistry?.get(runId)?.context,
      isPrimaryRunActive: () => this.getSessionState(sessionId).status === 'running' || this.hasActivePrimaryRun(sessionId),
    }, sessionId, event, snapshot, eventKey);
  }

  /**
   * 检查是否可以启动新任务
   *
   * @param sessionId - 会话 ID
   * @returns 可启动返回 true，否则返回 false 和原因
   */
  canStartTask(sessionId: string): { canStart: boolean; reason?: string } {
    const state = this.sessionStates.get(sessionId);

    if (state?.status === 'running' || state?.status === 'paused') {
      return { canStart: false, reason: 'Session already has a running task' };
    }

    if (state?.status === 'queued') {
      return { canStart: false, reason: 'Session is already queued' };
    }

    if (state?.status === 'cancelling') {
      return { canStart: false, reason: 'Session is being cancelled' };
    }

    return { canStart: true };
  }

  /**
   * 清理会话资源
   */
  private cleanupSession(sessionId: string, options?: { preservePersistedStatus?: boolean }): void {
    logger.debug(`Cleaning up session ${sessionId}`);

    // 移除 orchestrator
    this.activeOrchestrators.delete(sessionId);

    // 从队列移除
    this.removeFromQueue(sessionId);

    // 清理 turn state，防止内存泄漏
    this.turnStateBySession.delete(sessionId);
    this.outcomeEventFilter.clear(sessionId);
    this.activeModelSpecs.delete(sessionId);

    if (options?.preservePersistedStatus) {
      this.sessionStates.delete(sessionId);
      return;
    }

    // 更新状态
    this.updateSessionState(sessionId, { status: 'idle' });
  }

  private finishCancelledSession(sessionId: string, options: { clearMarker: boolean }): void {
    this.cleanupSession(sessionId);
    if (!this.cancelledEventEmitted.has(sessionId)) {
      this.cancelledEventEmitted.add(sessionId);
      this.emitEvent('task_cancelled', sessionId);
    }
    if (options.clearMarker) {
      this.cancellingSessions.delete(sessionId);
      this.cancelledEventEmitted.delete(sessionId);
    }
  }

  /**
   * 更新会话状态
   *
   * @param options.persistStatus DB 回写覆盖：内存状态与落库状态需要分离时使用。
   *   目前唯一场景是失败终态——内存要归位 idle 释放任务槽，但 DB 必须留住 'error'，
   *   让重启后的侧栏仍把该会话分类为「出错」而不是经 messageCount 兜底误显示「已完成」。
   */
  private updateSessionState(
    sessionId: string,
    state: Partial<SessionState>,
    options?: { persistStatus?: PersistedSessionStatus },
  ): void {
    const current = this.sessionStates.get(sessionId) || { status: 'idle' as const };
    const newState = { ...current, ...state };
    this.sessionStates.set(sessionId, newState);
    this.persistSessionState(sessionId, options?.persistStatus ?? newState.status);
    this.emitEvent('state_change', sessionId, newState);
  }

  private persistSessionState(sessionId: string, status: PersistedSessionStatus): void {
    try {
      const db = getDatabase();
      if (!db.isReady) return;
      db.updateSession(sessionId, {
        status,
        updatedAt: Date.now(),
      });
    } catch (error) {
      logger.debug(`Failed to persist task state for session ${sessionId}`, error);
    }
  }

  /**
   * 发送事件
   */
  private emitEvent(type: TaskManagerEventType, sessionId: string, data?: unknown): void {
    const event: TaskManagerEvent = { type, sessionId, data };
    this.emit(type, event);
    this.emit('event', event); // 通用事件
  }
}

// ============================================================================
// Singleton Instance
// ============================================================================

let taskManagerInstance: TaskManager | null = null;
/**
 * 获取 TaskManager 单例
 */
export function getTaskManager(): TaskManager {
  taskManagerInstance ??= new TaskManager();
  return taskManagerInstance;
}

/**
 * 初始化 TaskManager（带配置）
 */
export function initTaskManager(config?: Partial<TaskManagerConfig>): TaskManager {
  taskManagerInstance = new TaskManager(config);
  return taskManagerInstance;
}

/**
 * 重置 TaskManager（仅用于测试）
 */
export function resetTaskManager(): void {
  if (taskManagerInstance) {
    taskManagerInstance.shutdown().catch(() => {});
    taskManagerInstance = null;
  }
}
