import type { RunCancelReason } from '../runtime/runContext';
// ============================================================================
// Agent Loop - Core event loop for AI agent execution
// Enhanced with Manus-style persistent planning hooks
// ============================================================================

import type {
  MessageAttachment,
  MessageMetadata,
} from '../../shared/contract';
import type { StructuredOutputConfig } from './structuredOutput';
import { ModelRouter } from '../model/modelRouter';
import type { PlanningService } from '../planning';
import { generateMessageId } from '../../shared/utils/id';
import { getMaxIterations } from '../services/cloud/featureFlagService';
import { createLogger } from '../services/infra/logger';
import { AGENT_RUNTIME_DEFAULTS } from './agentRuntimeDefaults';
import { HookManager } from '../hooks';
import { FOREGROUND_STALL_MODEL_DETAIL, INFERENCE_TIMEOUTS, MAX_MODE } from '../../shared/constants';

// Import refactored modules
import type {
  AgentLoopConfig,
} from './loopTypes';
import { CircuitBreaker } from './toolExecution/circuitBreaker';
import type { PromptProfile } from '../prompts/profiles';
import { AntiPatternDetector } from './antiPattern/detector';
import { GoalTracker } from './goalTracker';
import { GoalModeController } from './goalModeController';
import { resolveScaffoldProfileForModel } from './runtime/scaffoldProfile';
import type { CachePromptSampleHolder } from './runtime/toolTableFingerprint';
import { NudgeManager } from './nudgeManager';
import {
  HookMessageBuffer,
  MessageHistoryCompressor,
} from '../context/tokenOptimizer';
import { getAutoCompressor } from '../context/autoCompressor';
import { CompressionState } from '../context/compressionState';
import { CompressionPipeline } from '../context/compressionPipeline';
import { stampAssistantMessageCorrelation } from '../session/assistantCorrelation';
import { clearStreamProgress, stallClockHeld, startForegroundStallWatch, streamProgressAtOf, streamProgressOf, streamThinkingOf, type StallPhase } from './stallObserver';
import { broadcastToRenderer } from '../platform/windowBridge';
import { IPC_CHANNELS } from '../../shared/ipc';

const logger = createLogger('AgentLoop');

// Re-export types for backward compatibility
export type { AgentLoopConfig };

// ----------------------------------------------------------------------------
// Agent Loop
// ----------------------------------------------------------------------------

/**
 * Agent Loop - AI Agent 的核心执行循环
 *
 * 实现 ReAct 模式的推理-行动循环：
 * 1. 调用模型进行推理（inference）
 * 2. 解析响应（文本或工具调用）
 * 3. 执行工具（带权限检查）
 * 4. 将结果反馈给模型
 * 5. 重复直到完成或达到最大迭代次数
 */
import type { RuntimeContext } from './runtime/runtimeContext';
import { ConversationRuntime } from './runtime/conversationRuntime';
import { applyRunServiceTier } from './serviceTier';
import { resolveBudgetScope } from '../services/core/budgetService';
import { ToolExecutionEngine } from './runtime/toolExecutionEngine';
import { ContextAssembly } from './runtime/contextAssembly';
import { RunFinalizer } from './runtime/runFinalizer';
import { hasUntrustedMemoryInput, skipRunAutomaticMemory } from '../memory/automaticMemoryPolicy';
import { LearningPipeline } from './runtime/learningPipeline';
import { loadPersistedRuntimeState } from './runtime/runtimeStatePersistence';
import { TurnTraceRecorder } from './runtime/turnTrace';
import { TurnState } from './runtime/turnState';
import { ControlState } from './runtime/controlState';
import { ContextHealthState } from './runtime/contextHealthState';
import { RunStatsState } from './runtime/runStatsState';
import { ArtifactState } from './runtime/artifactState';
import { createTelemetryAdapter } from '../telemetry/telemetryAdapter';
import { composeTelemetryAdapters } from './metricsCollector';
import { withRunTraceContext } from '../telemetry/runTraceContext';
import { resolvePersistentRoleId } from './persistentRoleResolution';
import { createTurnCostEventHandler } from './runtime/turnCostPersistence';
import { GoalNoticeJournal } from './runtime/goalNoticeJournal';
import { getComboRecorder } from '../services/skills/comboRecorder';
import { recordCapabilityGapTurn } from './capabilityGapTurnRecorder';
import { mergeTurnSystemContext } from './turnScaffold';
import { beginWorkDirectoryRun, endWorkDirectoryRun } from './runtime/workDirectoryMaterializer';
import { registerRunGrantScopeForTurn, releaseRunGrantScope } from '../permissions/runGrantScope';
import { getFileOwnershipRegistry } from '../services/infra/fileOwnershipRegistry';
import { withTaskOutputDirectory } from '../permissions/taskOutputDirectory';
import { resetGuiTakeoverDisclosureState } from './runtime/guiTakeoverDisclosure';

export class AgentLoop {
  private ctx: RuntimeContext;
  private conversationRuntime: ConversationRuntime;
  private toolEngine: ToolExecutionEngine;
  private contextAssembly: ContextAssembly;
  private runFinalizer: RunFinalizer;
  private learningPipeline: LearningPipeline;
  private promptProfile: PromptProfile = 'interactive';
  private goalNotices: GoalNoticeJournal;
  /** 卡住快照：上次回答进展时的思考计数，之后再涨才算「在想、还没开始回答」。 */
  private stallThinkingMark = { progressKey: '', thinking: 0 };

  getGoalRecoverySnapshot() {
    return this.ctx.goalMode?.snapshot(
      this.ctx.stats.totalTokensUsed,
      this.ctx.stats.totalInputTokens,
      this.ctx.stats.totalOutputTokens,
      this.ctx.goalWallClockElapsedMs?.(),
    );
  }

  constructor(config: AgentLoopConfig) {
    // B7：按模型能力档解析脚手架厚度（flag 关 / 未标注模型 = standard = 现状行为）
    const scaffoldProfile = resolveScaffoldProfileForModel(config.modelConfig.model);
    if (scaffoldProfile.tier !== 'standard') {
      // 臂激活记号：profile 真生效时必须留痕（A3 疫苗——防"开关开了接线没走到"）
      logger.info(`[AgentLoop] scaffold-profile-active tier=${scaffoldProfile.tier} model=${config.modelConfig.model}`);
    }
    const resolvedSessionId = config.sessionId || `session-${Date.now()}`;
    // Stable identity for legacy entries that have not adopted RunRegistry.
    const runId = config.runId || `run-${generateMessageId()}`;
    const cachePromptSample: CachePromptSampleHolder = {};
    // /goal 开始卡与回执在这里落库：所有入口（桌面 / CLI / 通道）共用这一处事件出口。
    // 隐藏轮、无人值守轮、委派轮没有用户看得见的开启话，不落卡。
    const goalNotices = new GoalNoticeJournal({
      goal: config.goalContract?.goal ?? config.goalRecoverySnapshot?.contract.goal ?? '',
      visible: config.historyVisibility !== 'meta' && config.unattendedTurn !== true
        && config.publishContextHealth !== false && !config.delegationOrigin,
      resumed: Boolean(config.goalRecoverySnapshot),
      resumedElapsedMs: config.goalRecoverySnapshot?.wallClockElapsedMs,
      messages: config.messages,
      persist: config.persistMessage,
      emit: (event) => this.ctx.onEvent(event),
    });
    this.goalNotices = goalNotices;
    const onEvent = createTurnCostEventHandler({
      sessionId: resolvedSessionId,
      // 只有目标 run 需要在事件出口多看一眼（闸判定与终态）；普通 run 的事件出口原样透传。
      onEvent: config.goalContract || config.goalRecoverySnapshot
        ? (event) => {
            goalNotices.observe(event);
            config.onEvent(event);
          }
        : config.onEvent,
      readCachePrompt: () => cachePromptSample.current,
    });
    const persistMessage = config.persistMessage;
    const persistedRuntimeState = loadPersistedRuntimeState(resolvedSessionId);
    let compressionState = new CompressionState();
    if (persistedRuntimeState?.compressionStateJson) {
      try {
        compressionState = CompressionState.deserialize(persistedRuntimeState.compressionStateJson);
      } catch (err) {
        logger.warn('[AgentLoop] Failed to restore persisted compression state', err);
      }
    }

    // ADR-068 同款口径（不含 goalMode）：无人值守轮（unattendedTurn / budgetScope）
    // 才有资格吃半价档；goal run 用户在前台等结果，不进慢档。
    const budgetScope = resolveBudgetScope(config.toolExecutor.getExecutionTopology?.());
    const unattendedRun = config.unattendedTurn === true || budgetScope === 'unattended';

    const projectMemoryPolicy = config.projectMemoryPolicy ?? 'default';
    const effectiveMemoryMode = config.memoryMode === 'off' || projectMemoryPolicy === 'isolated'
      ? 'off'
      : 'auto';

    this.ctx = {
      systemPrompt: config.systemPrompt || '',
      cachePromptSample,
      systemInstructions: config.systemInstructions,
      // service_tier 接缝：所有入口（桌面/CLI/通道）的唯一汇聚点，子代理经
      // context.modelConfig 展开继承这里的档位；评审路径由 resolveReviewModelConfig 摘档。
      modelConfig: applyRunServiceTier(config.modelConfig, unattendedRun),
      toolExecutor: config.toolExecutor,
      messages: config.messages,
      onEvent,
      modelRouter: new ModelRouter(),
      // Goal 模式：轮次上限用契约的 maxTurns（通常 > 默认 30），否则走默认
      maxIterations: config.maxIterations
        ?? config.goalRecoverySnapshot?.contract.maxTurns
        ?? config.goalContract?.maxTurns
        ?? getMaxIterations(),
      completionReportOnly: config.completionReportOnly,
      workingDirectory: config.workingDirectory,
      projectConfigDirectory: config.projectConfigDirectory ?? config.workingDirectory,
      workspaceScope: config.workspaceScope,
      isDefaultWorkingDirectory: config.isDefaultWorkingDirectory ?? true,
      runId,
      runTraceContext: config.runTraceContext,
      sessionId: resolvedSessionId,
      projectId: config.projectId,
      agentId: config.agentId,
      agentName: config.agentName,
      requestedAgentId: config.requestedAgentId,
      userId: config.userId,
      memoryMode: effectiveMemoryMode,
      projectMemoryPolicy,
      suppressedMemoryEntryIds: config.suppressedMemoryEntryIds,
      // memoryMode='off' 或空间策略 isolated 是「本任务不留痕」的用户承诺：读写一起关。写侧收口在这里
      // （chat / cron / CLI / web 所有入口的唯一汇聚点），显式 persistLongTermMemory
      // 也不得越过它——runFinalizer 的 recordSessionEnd / writeDurableFacts /
      // runSessionEndLearning 全部只看这一个闸。
      persistLongTermMemory: effectiveMemoryMode === 'off'
        ? false
        : config.persistLongTermMemory ?? AGENT_RUNTIME_DEFAULTS.persistLongTermMemory,
      includeRecentConversations: effectiveMemoryMode === 'off'
        ? false
        : config.includeRecentConversations ?? AGENT_RUNTIME_DEFAULTS.includeRecentConversations,
      includeSessionRecovery: config.includeSessionRecovery,
      maxSystemPromptTokens: config.maxSystemPromptTokens,
      skillDiscoveryService: config.skillDiscoveryService,
      persistMessage: persistMessage
        ? async (message) => {
            if (this.ctx.control.memoryTainted) {
              message.metadata = { ...message.metadata, memoryTainted: true };
            }
            stampAssistantMessageCorrelation(message, { turnId: this.ctx.turn.currentTurnId });
            await persistMessage(message);
          }
        : undefined,
      turnSnapshotSink: config.turnSnapshotSink,
      persistHandoffProposal: config.persistHandoffProposal,
      scopedCostRecorder: config.scopedCostRecorder,
      // 工具步骤录制接在这里，而不是接在 AgentOrchestrator 上：真机 renderer 的
      // 每一次发送都走 webServer 的 /api/run → cli/bootstrap.createAgentLoop →
      // agentLoop.run，**根本不经过 AgentOrchestrator**（2026-08-14 N-CAP1 真机实测）。
      // AgentLoop 才是所有入口（桌面 / CLI / 通道）的唯一汇聚点。
      onToolExecutionLog: (log) => {
        try {
          getComboRecorder().recordStep(log.sessionId, log.toolCallId, log.toolName, log.args, log.result);
        } catch { /* 旁路记账，绝不影响工具执行 */ }
        config.onToolExecutionLog?.(log);
      },
      toolScope: config.toolScope,
      executionIntent: config.executionIntent,
      neoTag: config.neoTag,
      delegationOrigin: config.delegationOrigin,
      telemetryTurnSource: config.telemetryTurnSource,
      stoppedListPrefix: config.stoppedListPrefix,
      goalRecoverySnapshot: config.goalRecoverySnapshot,

      // Services
      circuitBreaker: new CircuitBreaker(),
      antiPatternDetector: new AntiPatternDetector(),
      goalTracker: new GoalTracker(),
      // Goal 模式控制器：契约存在才激活（opt-in），否则 undefined（普通 run 不走 goal 分支）
      goalMode: config.goalRecoverySnapshot
        ? GoalModeController.fromRecoverySnapshot(config.goalRecoverySnapshot, {
            auditIntervalMultiplier: scaffoldProfile.auditNudgeIntervalMultiplier,
          })
        : config.goalContract
          ? new GoalModeController(config.goalContract, {
            auditIntervalMultiplier: scaffoldProfile.auditNudgeIntervalMultiplier,
          })
          : undefined,
      nudgeManager: new NudgeManager(),
      hookManager: config.hookManager,
      planningService: config.planningService,
      inferenceOptions: config.foregroundToolFace === true
        && config.allowedToolNames?.includes('delegate_task') === true
        && !config.allowedToolNames.some((name) =>
          name === 'Write' || name === 'write_file'
          || name === 'Edit' || name === 'edit_file'
          || name === 'Append' || name === 'append_file'
        )
        ? {
            firstByteTimeoutMs: INFERENCE_TIMEOUTS.FOREGROUND_COMMAND_CENTER_FIRST_BYTE_MS,
            inactivityTimeoutMs: INFERENCE_TIMEOUTS.FOREGROUND_COMMAND_CENTER_INACTIVITY_MS,
            requireStreamOutputActivity: true,
            ...config.inferenceOptions,
          }
        : config.inferenceOptions,
      historyVisibility: config.historyVisibility,
      publishContextHealth: config.publishContextHealth,
      unattendedTurn: config.unattendedTurn,
      auxiliaryRun: config.auxiliaryRun,
      spawnNamingUserPrompt: config.spawnNamingUserPrompt,
      approvalQuoteMessageId: config.approvalQuoteMessageId,
      requestedOutputs: config.requestedOutputs,
      deniedToolNames: config.deniedToolNames,
      allowedToolNames: config.allowedToolNames,
      foregroundToolFace: config.foregroundToolFace,
      foregroundAutoMcpServerIds: config.foregroundAutoMcpServerIds,
      channelGuest: config.channelGuest,
      hookMessageBuffer: new HookMessageBuffer(),
      messageHistoryCompressor: new MessageHistoryCompressor(),
      autoCompressor: getAutoCompressor(),
      compressionPipeline: new CompressionPipeline(),
      telemetryAdapter: config.telemetryAdapter
        ? composeTelemetryAdapters(config.telemetryAdapter, createTelemetryAdapter())
        : createTelemetryAdapter(),
      systemPromptStore: config.systemPromptStore,

      // Turn 级状态切片（ADR-038 批3a）
      turn: new TurnState({
        searchEnabled: config.searchEnabled ?? true,
        thinkingEnabled: config.thinkingEnabled ?? true,
        effortLevel: config.effortLevel,
      }),
      // 控制流状态切片（ADR-038 批3b）
      control: new ControlState(),
      // RunStats+Tracing 切片（ADR-038 批3d）
      stats: new RunStatsState(),
      // Artifact 状态切片（ADR-038 批3e）
      artifact: new ArtifactState(),

      // Plan mode
      autoApprovePlan: config.autoApprovePlan ?? false,

      // Hooks
      enableHooks: config.enableHooks ?? AGENT_RUNTIME_DEFAULTS.enableHooks,
      maxStopHookRetries: 3,
      enableDeliveryCritic: config.enableDeliveryCritic ?? process.env.CODE_AGENT_DELIVERY_CRITIC === '1',
      // Max Mode（best-of-N）显式开关，默认关——eval 对照前提 + 出问题的回滚通道
      maxMode: config.maxMode ?? process.env.CODE_AGENT_MAX_MODE === '1',
      maxModeCandidates: config.maxModeCandidates ?? MAX_MODE.DEFAULT_CANDIDATES,

      // Tool execution
      maxToolCallRetries: 2,
      enableToolDeferredLoading: config.enableToolDeferredLoading
        ?? (AGENT_RUNTIME_DEFAULTS.toolMode === 'deferred'),

      // Structured output
      maxStructuredOutputRetries: 2,

      // Step-by-step
      stepByStepMode: config.stepByStepMode ?? false,

      // Tracing
      turnTrace: new TurnTraceRecorder(resolvedSessionId, config.traceDirectory),
      turnQualityState: {},
      goalEvidenceState: { bounces: 0 },

      // Budget
      budgetScope,
      consecutiveErrors: 0,

      // Thinking
      scaffoldProfile,

      // Task stats

      // Context recovery
      MAX_CONSECUTIVE_TRUNCATIONS: 3,
      MAX_CONSECUTIVE_COMPACTS: 2,

      // Context health（ADR-038 批3c）
      contextHealth: new ContextHealthState({
        compressionState,
        persistentSystemContext: persistedRuntimeState?.persistentSystemContext ?? [],
      }),
    };

    if (config.completionReportOnly) {
      this.ctx.control.forceFinalResponse('background-completion-report',
        'Report the supplied background result once, briefly, in the user\'s language. Respect a denied action; do not retry it or claim it succeeded. Do not call tools or expose internal names or paths.');
    }

    // Create modules
    this.conversationRuntime = new ConversationRuntime(this.ctx, config.structuredOutput);
    this.toolEngine = new ToolExecutionEngine(this.ctx);
    this.contextAssembly = new ContextAssembly(this.ctx);
    this.runFinalizer = new RunFinalizer(this.ctx);
    this.learningPipeline = new LearningPipeline(this.ctx);

    // Wire cross-module references
    this.conversationRuntime.setModules(
      this.toolEngine,
      this.contextAssembly,
      this.runFinalizer,
      this.learningPipeline,
    );
    this.runFinalizer.setModules(this.contextAssembly, this.learningPipeline);
    this.toolEngine.setModules(this.contextAssembly, this.runFinalizer, this.conversationRuntime);
    this.contextAssembly.setModules(this.runFinalizer);
  }

  // ========== Public API — all delegated ==========

  getPromptProfile(): PromptProfile {
    return this.promptProfile;
  }

  /**
   * @param userMessage 送给模型的内容，可能已被调用方拼上 turnSystemContext 脚手架。
   * @param displayPrompt 用户那句原话。只用于 telemetry 的 `user_prompt`——那一列会被
   *   sessionManager 的 backfill 反向写回用户消息流（2026-07-28 真机：语音通话的
   *   `<live_voice_permission_notice>` 整块就是这么露给用户的）。省略时按 userMessage 处理。
   */
  async run(userMessage: string, displayPrompt?: string): Promise<void> {
    const source = this.ctx.messages.at(-1);
    const userText = displayPrompt ?? userMessage;
    const { sessionId, runId } = this.ctx;
    // The web and CLI entries construct AgentLoop directly. A run created by
    // AgentOrchestrator or admitted by SessionCommandCenter already has its scope.
    if (sessionId && runId) {
      const visibleUserSource = source?.role === 'user'
        && (source.content === userText || source.content === userMessage)
        && this.ctx.publishContextHealth !== false
        && !this.ctx.delegationOrigin;
      registerRunGrantScopeForTurn({
        sessionId, runId, messages: visibleUserSource ? [source] : [],
        options: {
          historyVisibility: this.ctx.historyVisibility,
          unattended: this.ctx.unattendedTurn,
          resumeExistingDurableRun: Boolean(this.ctx.goalRecoverySnapshot) || (this.ctx.runTraceContext?.attempt ?? 1) > 1,
        },
      });
    }
    await withTaskOutputDirectory({
      sessionId: this.ctx.sessionId, runId: this.ctx.runId, userText, metadata: source?.metadata,
      inherit: this.ctx.publishContextHealth === false && !this.ctx.delegationOrigin,
      unattended: this.ctx.unattendedTurn === true,
      // A new visible user message is the authority. Recovery, hidden and relayed
      // runs cannot regain a grant by replaying a prompt from conversation history.
      internal: source?.role !== 'user' || (source.content !== userText && source.content !== userMessage) || source.isMeta === true
        || this.ctx.historyVisibility === 'meta' || this.ctx.unattendedTurn === true
        || this.ctx.publishContextHealth === false
        || Boolean(this.ctx.delegationOrigin || this.ctx.goalRecoverySnapshot)
        || (this.ctx.runTraceContext?.attempt ?? 1) > 1,
    }, () => this.runInTaskScope(userMessage, displayPrompt))
      .finally(() => {
        releaseRunGrantScope(sessionId, runId);
        // Success, failure and cancel all end here: free this run's file claims so a
        // later writer in the session is not refused by a finished run.
        if (sessionId && runId) getFileOwnershipRegistry().releaseRun(sessionId, runId);
      });
  }

  private async runInTaskScope(userMessage: string, displayPrompt?: string): Promise<void> {
    if (hasUntrustedMemoryInput(this.ctx.messages)) this.ctx.control.markMemoryTainted();
    const assistantMessageIdsBeforeRun = new Set(
      this.ctx.messages.filter((message) => message.role === 'assistant').map((message) => message.id),
    );
    let effectiveUserMessage = userMessage;
    // 普通 sendMessage 先把展示面原话写进共享历史，再把模型面 executionContent 作为
    // run 首参传进来。messageBuild 只读历史，因此这里为当前 user 消息登记一个纯请求投影；
    // 不改 ctx.messages，避免脚手架进入会话落库、checkpoint 或 renderer。
    const sessionId = this.ctx.sessionId;
    // 前台（web /run 的 AgentLoop）和后台 auxiliary（orchestrator 里的 AgentLoop）共用这一处。
    // 目录在 run 入口定稿，中途不改；结束时若本进程新建且只剩 .code-agent 元数据则回收。
    const trackedWorkDir = this.ctx.workingDirectory;
    const stopStallWatch = startForegroundStallWatch({
      snapshot: () => this.stallSnapshot(),
      emit: (notice) => {
        broadcastToRenderer(IPC_CHANNELS.STALL_NOTICE, { ...notice, sessionId });
        // 与广播同一拍落宿主日志：留一份可检索的卡住快照。idleMs 问观察器要（「上次可见进展」
        // 只有它知道；从进展落下的那一刻算起，不是轮询看到它的那一拍）；emit 只在它的定时器里
        // 触发，那时句柄已经赋值。
        logger.info('[AgentLoop] foreground stall notice', {
          sessionId,
          turnId: this.ctx.turn.currentTurnId,
          level: notice.level,
          phase: notice.phase,
          detail: notice.detail,
          idleMs: stopStallWatch.idleMs(),
        });
      },
      clear: () => broadcastToRenderer(IPC_CHANNELS.STALL_NOTICE, { sessionId, clear: true }),
    });
    try {
      beginWorkDirectoryRun(trackedWorkDir);
      // 轮级只判定一次；普通预定义 agent（如 explore）不会取得角色记忆写入身份。
      this.ctx.persistentRoleId = await resolvePersistentRoleId(this.ctx.agentId);
      this.ctx.roleChatProposal = undefined;
      effectiveUserMessage = await this.injectPersistentRoleContext(effectiveUserMessage, displayPrompt ?? userMessage);
      const storedUserPrompt = displayPrompt ?? userMessage;
      const sourceUserMessage = storedUserPrompt !== effectiveUserMessage
        ? [...this.ctx.messages].reverse().find((message) => message.role === 'user')
        : undefined;
      this.ctx.turn.setModelFacingUserMessage(sourceUserMessage
        ? { sourceMessageId: sourceUserMessage.id, content: effectiveUserMessage }
        : undefined);
      // 每条 user 消息开新的工具 repair 失败统计窗口（Kimi 借鉴 #1）
      this.toolEngine.resetRepairGate();
      // GUI 接管披露账本同窗口清零：新一条 user 消息是新 run，首个 GUI 动作要重新说一句。
      resetGuiTakeoverDisclosureState(this.ctx);
      // 一轮的边界在这里，所以录制器的开轮也在这里（displayPrompt 才是用户原话，
      // userMessage 可能已被拼上 turnSystemContext 脚手架）。
      this.beginComboTurn(displayPrompt ?? userMessage);
      if (this.ctx.goalMode) await this.goalNotices.open(userMessage, displayPrompt);
      if (this.ctx.runTraceContext) {
        await withRunTraceContext(
          this.ctx.runTraceContext,
          () => this.conversationRuntime.run(effectiveUserMessage, displayPrompt),
        );
      } else {
        await this.conversationRuntime.run(effectiveUserMessage, displayPrompt);
      }
      this.schedulePersistentRoleWriteBack(
        displayPrompt ?? userMessage,
        assistantMessageIdsBeforeRun,
      );
    } finally {
      // 目标回执的落库要先于 run 结算：run 返回时那一行一定已经在库里。
      await this.goalNotices.settle();
      endWorkDirectoryRun(trackedWorkDir);
      stopStallWatch();
      clearStreamProgress(sessionId);
      broadcastToRenderer(IPC_CHANNELS.STALL_NOTICE, { sessionId, clear: true });
      this.ctx.turn.setModelFacingUserMessage(undefined);
      // 缺口探测器（N-CAP1 / F1）：纯记账，不发事件、不弹卡、不通知。
      void recordCapabilityGapTurn(this.ctx.sessionId, this.ctx.toolExecutor.getLedgerOrigin?.());
    }
  }

  private stallSnapshot(): { progressKey: string; phase: StallPhase; detail: string; held: boolean; progressAt: number } {
    const messages = this.ctx.messages;
    let toolCalls = 0;
    for (const message of messages) toolCalls += message.toolCalls?.length ?? 0;
    const last = messages[messages.length - 1];
    const textLength = typeof last?.content === 'string' ? last.content.length : 0;
    const streamed = this.ctx.turn.lastStreamedContent?.length ?? 0;
    const progressKey = `${messages.length}:${textLength}:${toolCalls}:${streamed}:${streamProgressOf(this.ctx.sessionId)}`;
    const held = stallClockHeld(this.ctx.sessionId);
    // 进展落下的时刻（空闲时钟的起点）：最新一条消息落地的时刻，或最近一次可见增量，取晚的。
    const progressAt = Math.max(last?.timestamp ?? 0, streamProgressAtOf(this.ctx.sessionId) ?? 0);
    const lastCall = last?.toolCalls?.[last.toolCalls.length - 1];
    if (last?.role === 'assistant' && lastCall?.name) {
      return { progressKey, phase: 'tool', detail: lastCall.name, held, progressAt };
    }
    const thinking = streamThinkingOf(this.ctx.sessionId);
    if (progressKey !== this.stallThinkingMark.progressKey) this.stallThinkingMark = { progressKey, thinking };
    const detail = thinking > this.stallThinkingMark.thinking
      ? FOREGROUND_STALL_MODEL_DETAIL.THINKING
      : FOREGROUND_STALL_MODEL_DETAIL.WAITING;
    return { progressKey, phase: 'model', detail, held, progressAt };
  }

  /** Without it the role still answers with its own memory and history. */
  private async openRoleChatProposal(roleId: string, userText: string): Promise<void> {
    try {
      const { openRoleChatProposal } = await import('../services/roleAssets/roleChatProposal');
      this.ctx.roleChatProposal = await openRoleChatProposal(this.ctx, userText);
    } catch (error) {
      logger.warn('[AgentLoop] new-role suggestions unavailable (non-blocking)', {
        roleId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async injectPersistentRoleContext(userMessage: string, userText: string): Promise<string> {
    if (this.ctx.memoryMode === 'off') return userMessage;
    const roleId = this.ctx.persistentRoleId;
    if (!roleId || userMessage.includes(`<role_assets role="${roleId}">`)) return userMessage;
    try {
      const { buildRoleContextBlock } = await import('../services/roleAssets/roleAssetService');
      const roleBlock = await buildRoleContextBlock(roleId, this.ctx.workingDirectory);
      if (!roleBlock) return userMessage;
      logger.info('[AgentLoop] foreground role assets injected', { roleId, sessionId: this.ctx.sessionId });
      await this.openRoleChatProposal(roleId, userText);
      const guidance = this.ctx.roleChatProposal?.guidance;
      return mergeTurnSystemContext([roleBlock, ...(guidance ? [guidance] : [])], userMessage);
    } catch (error) {
      logger.warn('[AgentLoop] foreground role assets injection failed (non-blocking)', {
        roleId,
        error: error instanceof Error ? error.message : String(error),
      });
      return userMessage;
    }
  }

  private schedulePersistentRoleWriteBack(
    taskPrompt: string,
    assistantMessageIdsBeforeRun: Set<string>,
  ): void {
    if (this.ctx.memoryMode === 'off' || this.ctx.persistLongTermMemory === false) return;
    const roleId = this.ctx.persistentRoleId;
    if (!roleId || this.ctx.control.isCancelled || this.conversationRuntime.wasInterrupted()) return;
    void this.ctx.roleChatProposal?.store().catch((error) => logger.warn('[AgentLoop] new-role suggestion not stored (non-blocking)', {
      roleId,
      error: error instanceof Error ? error.message : String(error),
    }));
    const finalMessage = [...this.ctx.messages].reverse().find((message) => (
      message.role === 'assistant'
      && !assistantMessageIdsBeforeRun.has(message.id)
      && !message.isMeta
      && message.content.trim().length > 0
    ));
    if (!finalMessage) return;

    if (!skipRunAutomaticMemory(this.ctx, 'role_memory')) {
      // History is shared across workspaces. Only consider calls made by this turn.
      const usedProjectMemory = this.ctx.messages.some((message) =>
        message.role === 'assistant' && !assistantMessageIdsBeforeRun.has(message.id)
        && message.toolCalls?.some((call) =>
          (call.name === 'MemoryWrite' || call.name === 'MemoryRead') && call.arguments.scope === 'project',
        ),
      );
      const artifacts = (finalMessage.artifacts ?? []).map((artifact) => ({
        label: artifact.title || artifact.id,
        ref: artifact.id,
      }));
      void import('../services/roleAssets/roleWriteBack')
        .then(({ runRoleWriteBack }) => runRoleWriteBack({
          roleId,
          workspacePath: this.ctx.workingDirectory,
          taskPrompt,
          finalOutput: finalMessage.content,
          usedProjectMemory,
          artifacts,
          sessionId: this.ctx.sessionId,
        }))
        .catch((error) => logger.warn('[AgentLoop] foreground role write-back failed (non-blocking)', {
          roleId,
          error: error instanceof Error ? error.message : String(error),
        }));
    }
    void import('../services/roleAssets/roleProactivity')
      .then(({ recordRoleParticipation }) => recordRoleParticipation(this.ctx.sessionId, roleId))
      .catch((error) => logger.warn('[AgentLoop] foreground role participation record failed (non-blocking)', {
        roleId,
        error: error instanceof Error ? error.message : String(error),
      }));
  }

  private beginComboTurn(userMessage: string): void {
    try {
      const recorder = getComboRecorder();
      recorder.startRecording(this.ctx.sessionId);
      recorder.markTurn(this.ctx.sessionId, userMessage);
    } catch { /* 旁路记账，绝不影响这一轮 */ }
  }

  setPlanMode(active: boolean): void {
    this.conversationRuntime.setPlanMode(active);
  }

  isPlanMode(): boolean {
    return this.conversationRuntime.isPlanMode();
  }

  setStructuredOutput(config: StructuredOutputConfig | undefined): void {
    this.conversationRuntime.setStructuredOutput(config);
  }

  getStructuredOutput(): StructuredOutputConfig | undefined {
    return this.conversationRuntime.getStructuredOutput();
  }

  /**
   * N-EVAL-MEMORY：等本轮会话末尾的记忆落盘跑完。产线不用（那条路是 fire-and-forget，
   * 不该阻塞 run 结束）；评测要对记忆目录做快照，必须先等它落地，否则快照拍的是写之前。
   */
  whenSessionEndMemoryWorkSettled(): Promise<void> {
    return this.runFinalizer.whenSessionEndMemoryWorkSettled();
  }

  /**
   * 等本轮终局事件之后的后台收尾落完。产线不用（不该堵住终局事件）；
   * 调用方在拆掉运行时之前用它排空，避免收尾日志晚于生命周期。
   */
  whenPostTerminalWorkSettled(): Promise<void> {
    return this.runFinalizer.whenPostTerminalWorkSettled();
  }

  canStop(): boolean {
    // A stop can join an existing cancellation while the loop unwinds.
    return this.ctx.control.isCancelled || !this.ctx.control.isSettled;
  }

  get acceptedCancelReason(): RunCancelReason | undefined {
    return this.ctx.control.cancelReason;
  }

  async cancel(reason?: RunCancelReason): Promise<void> {
    await this.conversationRuntime.cancel(reason);
  }

  pause(): void {
    this.conversationRuntime.pause();
  }

  resume(): void {
    this.conversationRuntime.resume();
  }

  interrupt(newMessage: string): void {
    this.conversationRuntime.interrupt(newMessage);
  }

  async steer(
    newMessage: string,
    clientMessageId?: string,
    attachments?: MessageAttachment[],
    metadata?: MessageMetadata,
    displayContent?: string,
    expectedTurnId?: string,
  ): Promise<void> {
    await this.conversationRuntime.steer(newMessage, clientMessageId, attachments, metadata, displayContent, expectedTurnId);
  }

  wasInterrupted(): boolean {
    return this.conversationRuntime.wasInterrupted();
  }

  getInterruptMessage(): string | null {
    return this.conversationRuntime.getInterruptMessage();
  }

  isRunning(): boolean {
    return this.conversationRuntime.isRunning();
  }

  getPlanningService(): PlanningService | undefined {
    return this.conversationRuntime.getPlanningService();
  }

  getHookManager(): HookManager | undefined {
    return this.ctx.hookManager;
  }

  getSerializedCompressionState(): string {
    return this.ctx.contextHealth.compressionState.serialize();
  }
}
