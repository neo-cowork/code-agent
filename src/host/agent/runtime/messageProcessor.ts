import { backgroundWakeForSession } from '../../task/backgroundCompletionWakeScope';
import { reconcileFinalOutputs } from './requestedOutputs';
import { continueList } from '../../../shared/utils/continuedList';
import { getHostTurnProgress } from '../../../shared/i18n/hostTurnProgress';
import { peekEnvBlockedNote, envBlockedCancelledClosures } from './envBlockedTurn';
import { withCaptureGuidance } from '../../tools/managedScreenshot';
import { serializeToolResultsForModel } from '../../tools/toolResultMessageContent';
import type { TraceEventDataMap } from './turnTrace';
import { checkDocumentEvidenceClaims } from './documentEvidenceBoundary';
import { hasUntrustedMemoryInput } from '../../memory/automaticMemoryPolicy';
import { cancelTimeWakesOnUserReturn } from '../../services/wake/userReturn';
import type { Message, MessageAttachment, MessageMetadata, ToolCall, ToolResult } from '../../../shared/contract';
import type { ModelResponse } from '../../agent/loopTypes';
import {
  sanitizeToolCallsForHistory,
  sanitizeToolResultsForHistoryWithCalls,
} from '../../agent/messageHandling/converter';
import { classifyExecutionPhase } from '../../tools/executionPhase';
import { createLogger } from '../../services/infra/logger';
import { logCollector } from '../../mcp/logCollector.js';
import { DELIVERY_CRITIC, MODEL_MAX_TOKENS, STOP_HOOK, getModelMaxOutputTokens } from '../../../shared/constants';
import { runDeliveryCritic } from '../deliveryCritic';
import { applyDeliverableCloseGates } from './artifactRenderReview';
import { resolveDeliverableContentExhaustion } from './deliverableContentExhaustion';
import { collectReplyFileArtifacts } from './deliverableProducedFiles';
import type { ToolArtifact } from '../../../shared/contract/artifactBlob';
import type { RuntimeContext } from './runtimeContext';
import type { ContextAssembly } from './contextAssembly';
import type { RunFinalizer } from './runFinalizer';
import type { ToolExecutionEngine } from './toolExecutionEngine';
import { generateMessageId } from '../../../shared/utils/id';
import { hasAppshot, prepareDesktopClose } from './desktopSettlement';
import { guideDesktopObservation } from '../../task/desktopVerification';
import { getSessionManager } from '../../services';
import { extractArtifacts } from '../artifactExtractor';
import { applyDeclareDeliverablesOutcome, recordDeclareDeliverables } from './declareDeliverablesGate';
import { sealBouncedToolCalls } from './bouncedToolCallSeal';
import { handleGoalCompletionGate } from './goalCompletionGate';
import {
  fingerprintToolCall,
  detectStepStagnation,
  buildStagnationHint,
  buildStagnationStopMessage,
  pushAndDetectToolSpam,
  buildToolSpamHint,
  TOOL_SPAM_WINDOW,
} from './stagnationDetector';
import { getArtifactRepairToolPolicy } from './artifactRepairGuard';
import { maybeClearCompletedArtifactRepairGuardBeforeAdmission } from './artifactRepairAdmission';
import { ANTI_SCRAPING_HINT_MARKER } from '../../tools/modules/network/antiScrapingDetector';
import { applyGroundTruthGate } from './groundTruthGate';
import { applyDesktopActionClaimGate, collectRecentUserTexts } from './desktopActionClaimGate';
import { messagesOfCurrentTask, NO_ACTION_REPAIR_PROMPT, shouldSendBackForAction } from '../../task/noActionClaim';
import { settledDelegateReminder } from './settledDelegateCloseGate';
import { applyBrowserKeepClaimGate, collectBrowserEngines } from './browserKeepClaimGate';
import { isLikelyIncompleteStopText } from './incompleteStopDetector';
import { finishHiddenWakeNoop, isTerminalWakeNoop as isTerminalWakeNoopCall } from './hiddenWakeNoop';
import { extractArtifactFilePathFromMessages } from './artifactPathExtractor';
import { getHandoffProposalService } from '../../handoff/handoffProposalService';
import { extractHandoffProposalTail } from '../../handoff/handoffTail';
import { collectProposedRoleIds, stripRoleOpenLinkTail } from './roleOpenLinkStrip';
import { attachGuiTakeoverDisclosures } from './guiTakeoverDisclosure';
import { limitHandoffReplacement } from './maxStepsFallback';
import {
  buildSteerModelContent, buildForcedFinalAssistantContent,
  hasOnlySoftValidationFailures,
  isArtifactDirectoryBootstrapOnly,
  isArtifactRepairTargetFileRead,
  sanitizeToolArgumentsForObservation,
  sanitizeToolResultForObservation,
} from './messageProcessorHelpers';
import { concludeForceFinalAfterToolBatch, sealToolCallsDuringForceFinal, abortPendingGoalOnForcedFinalBreak } from './forceFinalSeal';
import { handleUnavailableToolCalls } from './messageProcessorUnavailableTools';
import { recordMessageProcessorModelCallTelemetry } from './messageProcessorTelemetry';
import { handleTruncatedToolCalls } from './messageProcessorToolTruncation';
import { noteStagnationFingerprint } from '../../model/cacheHitObservation';
import { attachTurnQualityMetadata } from './turnQuality';
import { wasMessagePersistedByContextAssembly } from './contextAssembly/systemContextStack';
import { shouldEndRunForPlanApproval } from './planApprovalRunBoundary';
import { shouldEndTurnAfterPreannouncedDelegate } from './preannouncedDelegateHandoff';
import { settleForegroundToolDenial } from './foregroundDenialHandoff';
import { persistCancelledToolCallClosures } from './cancelledToolCallClosure';
import { settleSteerDuringToolExecution } from './staleIntentSteer';
import { emitArtifactRepairStopError } from './artifactRepairStopError';
import { networkReply } from './foregroundNetworkTurn';
import { emitAssistantClose } from './emitAssistantClose';
import { ensureUniqueToolCallIds } from './toolCallIdUniqueness';
import { resolveSpawnDisplayArgs, spawnNamingRequestForTurn } from '../spawnDisplayNamePolicy';
import { getHostUiLocale } from '../../config/hostUiLocale';
import { userFacingMessage } from './narrationSuppression';
const logger = createLogger('MessageProcessor');
type LangfuseSpanFacade = { endSpan(spanId: string, output?: unknown, level?: 'DEBUG' | 'DEFAULT' | 'WARNING' | 'ERROR', statusMessage?: string): void };

export class MessageProcessor {
  /** 2a: 防呆/重试计数自持状态（原 RuntimeContext 字段，ADR-038 批2a 下沉） */
  private readonly guardState = {
    recentToolNames: [] as string[],
    stagnationWarningEmitted: false,
    searchSpamWarningEmitted: false,
    antiScrapingHitsInRun: 0,
    stopHookRetryCount: 0,
    userStopHookBlockCount: 0,
    toolCallRetryCount: 0,
    deliveryCriticBlockCount: 0,
    deliverableRepairCount: 0,
    browserKeepClaimRetryCount: 0,
    settledDelegateRetried: false,
    noActionRetryCount: 0,
    artifactRenderRepairCount: 0,
    _consecutiveTruncations: 0,
  };

  /** @internal 测试专用入口，生产代码禁止调用 */
  get guardStateForTest() { return this.guardState; }

  constructor(
    private ctx: RuntimeContext,
    private contextAssembly: ContextAssembly,
    private runFinalizer: RunFinalizer,
    private toolEngine: ToolExecutionEngine,
  ) {}

  /**
   * Detect text-described tool calls and force-execute them.
   * Returns the (possibly modified) response and flags.
   */
  detectAndForceExecuteTextToolCall(response: ModelResponse): {
    response: ModelResponse;
    wasForceExecuted: boolean;
    shouldContinue: boolean;
  } {
    let wasForceExecuted = false;
    // 强制收尾生效中：工具通道已封口（issue #1991），文本里的工具调用描述不再
    // 代执行、也不再注入格式错误重试——直接当普通文本走最终回复路径。
    if (this.ctx.control.forceFinalResponseReason) {
      return { response, wasForceExecuted, shouldContinue: false };
    }
    if (response.type === 'text' && response.content) {
      const failedToolCallMatch = this.ctx.antiPatternDetector.detectFailedToolCallPattern(response.content);
      if (failedToolCallMatch) {
        const forceExecuteResult = this.ctx.antiPatternDetector.tryForceExecuteTextToolCall(failedToolCallMatch, response.content);
        if (forceExecuteResult) {
          logger.info(`[AgentLoop] Force executing text-described tool call: ${failedToolCallMatch.toolName}`);
          logCollector.agent('INFO', `Force executing text tool call: ${failedToolCallMatch.toolName}`);
          response = {
            type: 'tool_use',
            toolCalls: [forceExecuteResult],
          };
          wasForceExecuted = true;
        } else if (this.guardState.toolCallRetryCount < this.ctx.maxToolCallRetries) {
          this.guardState.toolCallRetryCount++;
          logger.warn(`[AgentLoop] Detected text description of tool call: "${failedToolCallMatch.toolName}"`);
          logCollector.agent('WARN', `Model described tool call as text: ${failedToolCallMatch.toolName}`);
          this.contextAssembly.injectSystemMessage(this.ctx.antiPatternDetector.generateToolCallFormatError(failedToolCallMatch.toolName, response.content), 'tool-call-repair');
          logger.debug(`[AgentLoop] Tool call retry ${this.guardState.toolCallRetryCount}/${this.ctx.maxToolCallRetries}`);
          return { response, wasForceExecuted, shouldContinue: true };
        }
      }
    }
    return { response, wasForceExecuted, shouldContinue: false };
  }

  private getTruncationRecoveryMaxTokens(): number {
    const currentMaxTokens = this.ctx.modelConfig.maxTokens || MODEL_MAX_TOKENS.DEFAULT;
    const providerRecommendedMax = getModelMaxOutputTokens(this.ctx.modelConfig.model);
    return Math.max(currentMaxTokens, providerRecommendedMax);
  }

  private buildAssistantMessageFromResponse(response: ModelResponse, content: string, surface: TraceEventDataMap['evidence_boundary']['surface'] = 'final_response'): Message {
    // 记录式：只统计问题、不改写正文（2026-09-11 爸拍板）。误伤的代价从「毁掉整段回答」
    // 降到「trace 里多一行」；无证据的断言照原样发出去，但在 evidence_boundary 里留痕。
    const images = backgroundWakeForSession(this.ctx.sessionId)?.images;
    const claimProblems = checkDocumentEvidenceClaims(content, this.ctx.messages);
    if (claimProblems.length) this.ctx.turnTrace?.record('evidence_boundary', { problems: claimProblems, surface });
    return {
      id: this.contextAssembly.generateId(),
      role: 'assistant',
      content,
      timestamp: Date.now(),
      thinking: response.thinking,
      responsesOutput: response.responsesOutput,
      effortLevel: this.ctx.turn.effortLevel,
      inputTokens: response.usage?.inputTokens,
      outputTokens: response.usage?.outputTokens,
      modelDecision: response.runtimeDiagnostics?.modelDecision,
      metadata: attachTurnQualityMetadata(this.ctx, {
        ...(response.backgroundTaskPreannounce ? { backgroundTaskPreannounce: response.backgroundTaskPreannounce } : {}),
        ...(images?.length ? { subagentImages: images } : {}),
      }, response),
      // 逐段就地映射，保住 provider 记录的 text/tool 交错顺序——渲染层拿它当权威顺序。
      // 拍平成「一段合并 text + 其余非 text」会把「先读 config」→Read→「再看 package.json」→Read
      // 渲染成两段旁白粘连并全部前置、两张卡在后，叙事顺序对不上实际发生顺序。
      contentParts: response.contentParts?.map((part) =>
        part.type === 'text'
          ? { type: 'text' as const, text: this.contextAssembly.stripInternalFormatMimicry(part.text) }
          : part
      ),
    };
  }

  private retractDraft(): void {
    // The rejected text may already be visible. Retract only this turn's draft before retrying.
    const turnId = this.ctx.turn.currentTurnId;
    if (turnId && this.ctx.historyVisibility !== 'meta') this.ctx.onEvent({
      type: 'message_delta', data: { role: 'assistant', path: 'content', op: 'replace', text: '', turnId, messageId: turnId, deltaSeq: this.ctx.turn.nextMessageDeltaSeq() },
    });
  }

  private buildTextContinuationPrompt(): string {
    return [
      'Continue from exactly where your previous response stopped.',
      'Do not repeat any earlier text, do not restart the section, and do not apologize.',
      'If you were outputting a long file or long code block, continue with the next lines only.',
    ].join(' ');
  }

  /**
   * Handle text response: hooks, nudge checks, truncation recovery, output validation.
   * Returns 'break' to exit loop, 'continue' to retry.
   */
  async handleTextResponse(
    response: ModelResponse,
    isSimpleTask: boolean,
    iterations: number,
    shouldRunHooks: boolean,
    langfuse: LangfuseSpanFacade,
  ): Promise<'break' | 'continue'> {
    if (this.ctx.control.isCancelled) {
      logger.info('[AgentLoop] Skipping final text persistence after cancellation', {
        sessionId: this.ctx.sessionId,
        contentLength: response.content?.length ?? 0,
      });
      return 'break';
    }

    const isForcedFinalTextPass = Boolean(this.ctx.control.forceFinalResponseReason);

    // Research mode: indicate report generation phase
    const progress = getHostTurnProgress(getHostUiLocale());
    this.runFinalizer.emitTaskProgress('generating', this.ctx.turn.researchModeActive ? progress.report : progress.generating);

    // User-configurable Stop hook (GAP-006: 完成闸 + 重试安全阀)
    if (!isForcedFinalTextPass && this.ctx.hookManager && !isSimpleTask) {
      try {
        const userStopResult = await this.ctx.hookManager.triggerStop(
          response.content,
          this.ctx.sessionId,
          this.guardState.userStopHookBlockCount > 0,
        );
        if (!userStopResult.shouldProceed) {
          this.guardState.userStopHookBlockCount++;
          if (this.guardState.userStopHookBlockCount <= STOP_HOOK.USER_MAX_RETRIES) {
            logger.info('[AgentLoop] Stop prevented by user hook', {
              message: userStopResult.message,
              retry: this.guardState.userStopHookBlockCount,
            });
            if (userStopResult.message) {
              this.contextAssembly.injectSystemMessage(`<stop-hook>\n${userStopResult.message}\n</stop-hook>`, 'stop-hook');
            }
            return 'continue';
          }
          // 安全阀：用户 stop hook 持续 block 达到上限，放行停止防死循环
          logger.warn('[AgentLoop] User stop hook block limit reached, allowing stop', {
            blockCount: this.guardState.userStopHookBlockCount,
            limit: STOP_HOOK.USER_MAX_RETRIES,
          });
          logCollector.agent('WARN', `User stop hook max retries (${STOP_HOOK.USER_MAX_RETRIES}) reached, allowing stop`);
        } else if (userStopResult.message) {
          this.contextAssembly.injectSystemMessage(`<stop-hook>\n${userStopResult.message}\n</stop-hook>`, 'stop-hook');
        }
      } catch (error) {
        logger.error('[AgentLoop] User stop hook error:', error);
      }
    }

    // GAP-013 / #7: Generator-Critic 交付前自动验证（证据驱动 + 有界打回）
    // 修改文件数达到阈值的 run，在交付前派 code-review 子代理审查；发现 Critical
    // 问题 → 阻塞交付 + 注入审查意见让模型修复。证据驱动：把"本次验证命令是否运行/
    // 通过"喂给 critic，验证失败时即使 critic 出错/解析失败也按客观证据阻塞。
    // 有界打回：最多打回 DELIVERY_CRITIC.MAX_BLOCKS 次（模型修复后可重审），满则放行防死循环。
    if (
      !isForcedFinalTextPass &&
      !isSimpleTask &&
      this.ctx.enableDeliveryCritic &&
      this.guardState.deliveryCriticBlockCount < DELIVERY_CRITIC.MAX_BLOCKS
    ) {
      const modifiedFiles = Array.from(this.ctx.nudgeManager.getModifiedFiles());
      if (modifiedFiles.length >= DELIVERY_CRITIC.FILE_THRESHOLD) {
        try {
          this.runFinalizer.emitTaskProgress('generating', getHostTurnProgress(getHostUiLocale()).deliveryReview);
          const userFirstMessage = this.ctx.messages.find((m) => m.role === 'user')?.content;
          const verificationOutcome = this.ctx.nudgeManager.getVerificationOutcome();
          const criticResult = await runDeliveryCritic(
            modifiedFiles,
            typeof userFirstMessage === 'string' ? userFirstMessage : '',
            {
              workingDirectory: this.ctx.workingDirectory,
              sessionId: this.ctx.sessionId,
              abortSignal: this.ctx.control.runAbortController?.signal,
              hookManager: this.ctx.hookManager,
              // 可用性降级链：powerful tier 没配 key 时，critic 降级用主 run 的模型
              parentModelConfig: this.ctx.modelConfig,
            },
            verificationOutcome,
          );
          if (!criticResult.pass) {
            this.guardState.deliveryCriticBlockCount++;
            logger.info('[AgentLoop] Delivery blocked by critic', {
              reason: criticResult.reason.slice(0, 200),
              fileCount: modifiedFiles.length,
              verification: verificationOutcome,
              blockCount: this.guardState.deliveryCriticBlockCount,
            });
            logCollector.agent('WARN', 'Delivery critic found critical issues, blocking delivery');
            const verifyHint = verificationOutcome === 'none'
              ? '\n建议：修复后运行测试/类型检查（如 npm run typecheck / npm test）验证，再交付。'
              : verificationOutcome === 'failed'
                ? '\n注意：本次验证命令运行失败，请先让验证通过再交付。'
                : '';
            this.contextAssembly.injectSystemMessage(
              [
                '<delivery-critic>',
                `交付前自动审查发现 Critical 问题（第 ${this.guardState.deliveryCriticBlockCount}/${DELIVERY_CRITIC.MAX_BLOCKS} 次打回），请先修复再交付：`,
                criticResult.reason,
                verifyHint,
                '</delivery-critic>',
              ].join('\n'),
              'delivery-critic',
            );
            return 'continue';
          }
        } catch (error) {
          logger.error('[AgentLoop] Delivery critic error:', error);
        }
      }
    } else if (
      !isForcedFinalTextPass &&
      !isSimpleTask &&
      this.ctx.enableDeliveryCritic &&
      this.guardState.deliveryCriticBlockCount >= DELIVERY_CRITIC.MAX_BLOCKS
    ) {
      // 已打回满 MAX_BLOCKS 次仍未过 critic —— 强制放行避免无限循环（有界打回）
      logger.warn('[AgentLoop] Delivery critic block limit reached, force-passing delivery', {
        blockCount: this.guardState.deliveryCriticBlockCount,
      });
    }

    // Planning stop hook
    if (!isForcedFinalTextPass && shouldRunHooks && this.ctx.planningService) {
      try {
        const stopResult = await this.ctx.planningService.hooks.onStop();

        if (!stopResult.shouldContinue && stopResult.injectContext) {
          this.guardState.stopHookRetryCount++;

          if (this.guardState.stopHookRetryCount <= this.ctx.maxStopHookRetries) {
            this.contextAssembly.injectSystemMessage(stopResult.injectContext, 'planning-hook');
            if (stopResult.notification) {
              logCollector.agent('INFO', 'Planning stop hook notification', { message: stopResult.notification });
            }
            logger.debug(` Stop hook retry ${this.guardState.stopHookRetryCount}/${this.ctx.maxStopHookRetries}`);
            return 'continue';
          } else {
            logger.debug('[AgentLoop] Stop hook max retries reached, allowing stop');
            logCollector.agent('WARN', `Stop hook max retries (${this.ctx.maxStopHookRetries}) reached`);
          }
        }

        if (stopResult.notification && stopResult.shouldContinue) {
          logCollector.agent('INFO', 'Planning stop hook notification', { message: stopResult.notification });
        }
      } catch (error) {
        logger.error('[AgentLoop] Planning stop hook error:', error);
      }
    }

    const stopLooksIncomplete = isLikelyIncompleteStopText(response);
    const textWasTruncated =
      response.truncated ||
      response.finishReason === 'length' ||
      response.finishReason === 'max_tokens' ||
      stopLooksIncomplete;

    if (textWasTruncated && response.content) {
      if (stopLooksIncomplete) {
        logger.warn('[AgentLoop] Provider reported stop but text ended mid-sentence; continuing generation');
        logCollector.agent('WARN', 'Text response ended mid-sentence despite stop finish reason');
      }
      this.guardState._consecutiveTruncations++;

      const strippedPartialContent = this.contextAssembly.stripInternalFormatMimicry(response.content);
      const partialAssistantMessage = this.buildAssistantMessageFromResponse(response, strippedPartialContent, 'partial_response');

      await this.contextAssembly.addAndPersistMessage(partialAssistantMessage);
      this.ctx.onEvent({ type: 'message', data: partialAssistantMessage });

      const currentMaxTokens = this.ctx.modelConfig.maxTokens || MODEL_MAX_TOKENS.DEFAULT;
      const recoveryMaxTokens = this.getTruncationRecoveryMaxTokens();
      if (!stopLooksIncomplete && recoveryMaxTokens > currentMaxTokens) {
        this.ctx.modelConfig.maxTokens = recoveryMaxTokens;
        logger.info(`[AgentLoop] Text truncation recovery: maxTokens ${currentMaxTokens} → ${recoveryMaxTokens}`);
        logCollector.agent('INFO', `Text truncation recovery: maxTokens ${currentMaxTokens} → ${recoveryMaxTokens}`);
      }

      if (this.guardState._consecutiveTruncations >= this.ctx.MAX_CONSECUTIVE_TRUNCATIONS) {
        logger.warn(`[AgentLoop] Consecutive truncation circuit breaker: ${this.guardState._consecutiveTruncations} consecutive truncations`);
        logCollector.agent('WARN', `Consecutive truncation breaker triggered (${this.guardState._consecutiveTruncations}x)`);
        this.guardState._consecutiveTruncations = 0;
        this.contextAssembly.injectSystemMessage(
          [
            'Your previous responses keep hitting the output token limit.',
            'Continue from the exact end of the latest assistant message.',
            'Do not repeat earlier content.',
            'If the user asked for a long file or long code listing, keep continuing in chunks until complete.',
            'Only switch to write_file or another file-producing tool if the user explicitly wants the remaining content saved as a file.',
          ].join(' '),
          'output-continuation',
        );
      } else {
        this.contextAssembly.injectSystemMessage(this.buildTextContinuationPrompt(), 'output-continuation');
      }

      this.runFinalizer.emitTaskProgress(
        'generating',
        stopLooksIncomplete ? progress.incomplete : progress.truncated,
      );
      return 'continue';
    }

    this.guardState._consecutiveTruncations = 0;

    // P1-P5 Nudge checks (delegated to NudgeManager)
    const artifactRepairPolicy = getArtifactRepairToolPolicy(this.ctx.artifact.repairGuard);
    if (!isForcedFinalTextPass) {
      const nudgeTriggered = this.ctx.nudgeManager.runNudgeChecks({
        toolsUsedInTurn: this.ctx.turn.toolsUsedInTurn,
        isSimpleTaskMode: this.ctx.turn.isSimpleTaskMode,
        foregroundToolFace: this.ctx.foregroundToolFace,
        sessionId: this.ctx.sessionId,
        iterations,
        workingDirectory: this.ctx.workingDirectory,
        mutationToolPrompt: artifactRepairPolicy?.mutationToolPromptZh,
        injectSystemMessage: (msg, source) => this.contextAssembly.injectSystemMessage(msg, source),
        goalTracker: this.ctx.goalTracker,
      });
      if (nudgeTriggered) return 'continue';
      this.ctx.nudgeManager.emitAbandonedOutputFiles?.((missingFiles) => this.ctx.onEvent({
        type: 'turn_diff',
        data: { turnId: this.ctx.turn.currentTurnId || '', files: [], missingFiles, filesAuthoritative: false },
      }));
    }
    // P7 + P0 Output validation (delegated to NudgeManager)
    if (!isForcedFinalTextPass) {
      const validationTriggered = this.ctx.nudgeManager.runOutputValidation(
        (msg, source) => this.contextAssembly.injectSystemMessage(msg, source),
      );
      if (validationTriggered) {
        return 'continue';
      }
    }

    const desktop = prepareDesktopClose(this.ctx, response.content || '');
    const strippedRawContent = this.contextAssembly.stripInternalFormatMimicry(desktop.content);
    const handoffTail = extractHandoffProposalTail(strippedRawContent);
    const roleOpenStrip = stripRoleOpenLinkTail(handoffTail.cleanedContent, collectProposedRoleIds(this.ctx.messages));
    const strippedContent = roleOpenStrip.content;
    if (roleOpenStrip.removedLine) logger.info('[RoleOpenLinkStrip] dropped stray open-link tail line', { roleId: roleOpenStrip.roleId, length: roleOpenStrip.removedLine.length, sessionId: this.ctx.sessionId });
    const latestUserMessage = [...this.ctx.messages].reverse()
      .find((message) => message.role === 'user' && message.visibility !== 'rewound');
    const hasAppshotEvidence = hasAppshot(latestUserMessage);
    // 后台任务按执行记录核对，所有动作都管；按桌面词判的那道只留给其他 run：它加在最前面的提示会把
    // 结局标记挤出第一行。退回一次后仍没动手的，由 backgroundRunOutcome 在交付时标明。
    const taskMessages = this.ctx.auxiliaryRun ? messagesOfCurrentTask(this.ctx.messages) : undefined;
    if (
      taskMessages && !isForcedFinalTextPass && iterations < this.ctx.maxIterations && this.guardState.noActionRetryCount < 1
      && shouldSendBackForAction(taskMessages, { id: '', role: 'assistant', content: strippedContent, timestamp: Date.now(), responsesOutput: response.responsesOutput, modelDecision: response.runtimeDiagnostics?.modelDecision })
    ) {
      this.guardState.noActionRetryCount += 1;
      logger.warn('[NoActionClaimGate] sending back a background task that reported done without any successful action', { sessionId: this.ctx.sessionId });
      this.contextAssembly.injectSystemMessage(NO_ACTION_REPAIR_PROMPT, 'no-action-guard');
      return 'continue';
    }
    const desktopClaimGate = taskMessages ? { action: 'none' as const, content: strippedContent, reason: undefined } : applyDesktopActionClaimGate({
      recentUserMessages: collectRecentUserTexts(this.ctx.messages),
      assistantContent: strippedContent,
      toolCallCount: this.ctx.stats.totalToolCallCount,
      iterations,
      hasDesktopEvidence: hasAppshotEvidence,
    });
    const desktopReminder = desktop.reminder ?? desktopClaimGate.repairPrompt;
    if (desktopReminder) {
      logger.warn('[DesktopActionClaimGate] retrying text response for missing desktop evidence', {
        reason: desktopClaimGate.reason ?? 'missing_window_observation',
        sessionId: this.ctx.sessionId,
      });
      this.contextAssembly.injectSystemMessage(desktopReminder, 'desktop-claim-guard');
      return 'continue';
    }

    const browserKeepGate = await applyBrowserKeepClaimGate({
      sessionId: this.ctx.sessionId,
      recentUserMessages: collectRecentUserTexts(this.ctx.messages),
      assistantContent: desktopClaimGate.content,
      usedBrowserTool: this.ctx.turn.toolsUsedInTurn.some((name) => name === 'Browser' || name === 'browser_action'),
      browserEngines: collectBrowserEngines(this.ctx.messages),
      retriesDone: this.guardState.browserKeepClaimRetryCount,
    });
    if (browserKeepGate.action === 'retry') {
      this.guardState.browserKeepClaimRetryCount += 1;
      logger.warn('[BrowserKeepClaimGate] retrying: window-kept claim without a kept entry', { reason: browserKeepGate.reason, sessionId: this.ctx.sessionId });
      this.contextAssembly.injectSystemMessage(browserKeepGate.repairPrompt, 'browser-keep-claim-guard');
      return 'continue';
    }
    if (browserKeepGate.action === 'warn') {
      logger.warn('[BrowserKeepClaimGate] warning prepended: window-kept claim without a kept entry', { reason: browserKeepGate.reason, sessionId: this.ctx.sessionId });
    }

    // === Ground-truth gate ===
    // 如果用户首条消息含 URL 且本 run 命中反爬阈值，给"成功输出"加 disclaimer。
    // 不替换内容，只 prefix 提示——让用户看到"反爬限制下未必准确"。
    const userFirstMessage = this.ctx.messages.find((m) => m.role === 'user')?.content;
    const gated = applyGroundTruthGate(
      typeof userFirstMessage === 'string' ? userFirstMessage : undefined,
      this.guardState.antiScrapingHitsInRun,
      browserKeepGate.content,
    );
    if (gated.applied) {
      logger.warn(
        `[GroundTruthGate] disclaimer prepended (anti-scraping hits=${this.guardState.antiScrapingHitsInRun}) — flagging potential fabrication`,
      );
      logCollector.agent('WARN', 'Ground-truth gate prepended disclaimer to assistant response', {
        antiScrapingHits: this.guardState.antiScrapingHitsInRun,
      });
    }

    if (desktopClaimGate.action === 'warn') {
      logger.warn('[DesktopActionClaimGate] warning prepended to text response without desktop tool evidence', {
        reason: desktopClaimGate.reason,
        sessionId: this.ctx.sessionId,
      });
    }

    // 交付物落盘核对（issue #1998）：声称/本 run 声明的交付物必须在盘上存在且非空，
    // 且文档类正文无残留占位符（N-ARTIFACT-PLACEHOLDER-GATE）；缺漏有界补一轮，仍缺在 final 如实说明。
    // artifact 槽透传核对结果（PR#2079 Round 2 Nit）：闸在落定结论上写入，turnOutcomeStamp
    // 收尾复用同一份结论，不把 office 交付物重新解析一遍；repair/forced-final 不写。
    let deliverableCheckedContent = gated.content; let hostReplaced: true | undefined;
    let deliverableExhaustion: ReturnType<typeof resolveDeliverableContentExhaustion>;
    let replyFileArtifacts: ToolArtifact[] | undefined;
    if (!isForcedFinalTextPass) {
      const gate = await applyDeliverableCloseGates({
        workingDirectory: this.ctx.workingDirectory, messages: this.ctx.messages,
        declaredDeliverables: this.ctx.artifact?.declaredDeliverables, requestedOutputs: this.ctx.requestedOutputs, finalText: gated.content,
        diskRepairsUsed: this.guardState.deliverableRepairCount, visualRepairsUsed: this.guardState.artifactRenderRepairCount,
        nudgeManager: this.ctx.nudgeManager, artifact: this.ctx.artifact, abortSignal: this.ctx.control.runAbortController?.signal,
      });
      if (gate.action === 'repair') {
        if (gate.kind === 'disk') this.guardState.deliverableRepairCount += 1; else this.guardState.artifactRenderRepairCount += 1;
        logger.warn(gate.logMessage, { sessionId: this.ctx.sessionId, ...(gate.missing ? { missing: gate.missing } : {}), ...(gate.items ? { items: gate.items } : {}) });
        this.retractDraft();
        this.contextAssembly.injectSystemMessage(gate.prompt, gate.tag);
        return 'continue';
      }
      replyFileArtifacts = await collectReplyFileArtifacts({
        messages: this.ctx.messages, workingDirectory: this.ctx.workingDirectory,
        finalText: gate.exhaustedContentFindings ? gated.content : gate.content,
        excludedPaths: gate.exhaustedContentFindings?.map(item => item.claim.resolved), requestedOutputs: this.ctx.requestedOutputs,
      });
      deliverableExhaustion = resolveDeliverableContentExhaustion(gate.exhaustedContentFindings, {
        originalContent: gated.content, otherMissing: gate.otherMissing, replyFileArtifacts, workingDirectory: this.ctx.workingDirectory,
      });
      deliverableCheckedContent = deliverableExhaustion?.content ?? gate.content; hostReplaced = gate.replaced;
    }

    const merged = !deliverableExhaustion && this.ctx.stoppedListPrefix && iterations === 1 && !response.contentParts?.some(part => part.type !== 'text')
      ? continueList(this.ctx.stoppedListPrefix, deliverableCheckedContent, 'final') : deliverableCheckedContent;
    const assistantMessage = this.buildAssistantMessageFromResponse(response, merged);
    if (replyFileArtifacts || deliverableExhaustion) assistantMessage.metadata = { ...assistantMessage.metadata, ...(replyFileArtifacts ? { replyFileArtifacts } : {}), ...(deliverableExhaustion ? { taskOutcome: deliverableExhaustion.taskOutcome } : {}) };
    desktop.settle(assistantMessage, strippedContent, hostReplaced ? null : gated.content);
    const finalContent = assistantMessage.content;
    const replacement = limitHandoffReplacement(this.ctx, finalContent)
      ?? (isForcedFinalTextPass && !finalContent.trim() ? buildForcedFinalAssistantContent(this.ctx.control.forceFinalResponseReason ?? '', this.ctx) : undefined);
    if (replacement !== undefined) {
      assistantMessage.content = replacement;
      assistantMessage.contentParts = [{ type: 'text', text: replacement }];
      delete assistantMessage.responsesOutput;
    }
    // Replay prioritizes parts. Never reintroduce rejected text or a stripped proposal tail.
    if ((merged !== deliverableCheckedContent || deliverableCheckedContent !== gated.content || handoffTail.found || roleOpenStrip.removedLine) && assistantMessage.contentParts?.length) assistantMessage.contentParts = [{ type: 'text', text: assistantMessage.content }];

    // forced-final 落盘正文为空（原文仅内部格式标记，被 stripInternalFormatMimicry 清掉）
    // 不算交付（ai-review R2 #2005）：不落空消息、不清 reason，保持循环尾部
    // ensureMaxStepsWrapUp 的「reason 残留」判据有效；turn 收尾事件照发，不留半开回合。
    // 仅限撞顶轮（iterations >= maxIterations）：非撞顶的 forced-final（只读硬阈值 /
    // 产物修复降级等）没有 ensureMaxStepsWrapUp 接手，必须继续走 #2006 的静态收尾文案，
    // 否则那几条路径会零收尾断流（ai-review R4 #2005）。
    if (isForcedFinalTextPass && finalContent.trim().length === 0 && iterations >= this.ctx.maxIterations) {
      langfuse.endSpan(this.ctx.turn.currentIterationSpanId, { type: 'text_response' });
      this.ctx.telemetryAdapter?.onTurnEnd(this.ctx.turn.currentTurnId, '', response.thinking, this.ctx.contextHealth.currentSystemPromptHash);
      this.ctx.onEvent({ type: 'turn_end',
        data: { turnId: this.ctx.turn.currentTurnId } });
      this.contextAssembly.updateContextHealth();
      if (typeof this.contextAssembly.checkAndAutoCompress === 'function') {
        await this.contextAssembly.checkAndAutoCompress();
      }
      return 'break';
    }

    await reconcileFinalOutputs(this.ctx, assistantMessage);
    const artifacts = extractArtifacts(assistantMessage.content);
    if (artifacts.length > 0) assistantMessage.artifacts = artifacts;

    if (!isForcedFinalTextPass && !this.guardState.settledDelegateRetried && !this.ctx.control.isCancelled) {
      const reminder = await settledDelegateReminder(this.ctx);
      if (reminder) {
        this.guardState.settledDelegateRetried = true;
        this.retractDraft();
        // End-of-request note: a ledger system message is hoisted above the stale hand-off and gets ignored.
        this.contextAssembly.injectAdvisoryTailMessage(reminder, 'settled-delegate', 'settled-delegate-guard');
        return 'continue';
      }
    }

    if (this.ctx.control.isCancelled) {
      logger.info('[AgentLoop] Skipping final text persistence after late cancellation', {
        sessionId: this.ctx.sessionId,
        contentLength: assistantMessage.content.length,
      });
      return 'break';
    }

    await this.contextAssembly.addAndPersistMessage(assistantMessage);
    if (wasMessagePersistedByContextAssembly(assistantMessage)) this.ctx.turn.resetStreamedContent();
    if (handoffTail.draft) {
      try {
        // N-EVAL-FAILURE-AUTOHARVEST：隔离运行时（eval）走注入库回调，提案与消息落同一个库，
        // 断言采集器才读得到（ai-review PR#2024 R5）；缺省走全局服务（产线不变）。
        // 下列两语句同行为压缩成行是 max-lines 债务门所迫（本文件基线贴顶），勿拆行。
        const proposalInput = { sessionId: this.ctx.sessionId, sourceMessageId: assistantMessage.id, ...handoffTail.draft };
        if (this.ctx.persistHandoffProposal) this.ctx.persistHandoffProposal(proposalInput); else getHandoffProposalService().create(proposalInput);
      } catch (error) {
        logger.warn('[Handoff] Failed to create proposal from assistant tail', {
          error,
          sessionId: this.ctx.sessionId,
          sourceMessageId: assistantMessage.id,
        });
      }
    }

    this.ctx.onEvent({ type: 'message', data: assistantMessage });
    if (isForcedFinalTextPass) {
      // goal 仍 pending 不许无痕出循环：发 goal_complete(aborted) 坐实终态
      // （ai-review PR#2006 Important 1）；terminal 由 conversationRuntime 循环后
      // 既有映射（goalMode aborted && completed → aborted）接手。
      abortPendingGoalOnForcedFinalBreak(this.ctx, iterations);
      this.ctx.control.clearForceFinalResponse();
    }

    // === 自动解析任务列表（替代 TodoWrite 工具） ===
    if (replacement === undefined) this.runFinalizer.tryParseTodosFromResponse(response);

    langfuse.endSpan(this.ctx.turn.currentIterationSpanId, { type: 'text_response' });

    this.runFinalizer.emitTaskProgress('completed', progress.completed);
    this.runFinalizer.emitTaskComplete();

    // Telemetry: record turn end (text response)
    this.ctx.telemetryAdapter?.onTurnEnd(this.ctx.turn.currentTurnId, replacement ?? response.content ?? '', response.thinking, this.ctx.contextHealth.currentSystemPromptHash);

    this.ctx.onEvent({
      type: 'turn_end',
      data: { turnId: this.ctx.turn.currentTurnId },
    });

    this.contextAssembly.updateContextHealth();

    // Text-only turns (including forced-final wrap-up) must participate in the
    // same pressure evaluation as tool turns.
    if (typeof this.contextAssembly.checkAndAutoCompress === 'function') {
      await this.contextAssembly.checkAndAutoCompress();
    }

    // PostExecution hook: trigger async health checks (GC, codebase scans)
    if (this.ctx.hookManager) {
      this.ctx.hookManager.triggerPostExecution?.(
        this.ctx.sessionId,
        iterations,
        this.ctx.turn.toolsUsedInTurn,
        Array.from(this.ctx.nudgeManager.getModifiedFiles()),
      ).catch((err: unknown) => {
        logger.error('[AgentLoop] PostExecution hook error:', err);
      });
    }

    return 'break';
  }

  /**
   * Handle tool_use response: truncation detection, heredoc protection, execution, result compression.
   * Returns 'continue' to loop back for next iteration.
   */
  async handleToolResponse(
    response: ModelResponse,
    wasForceExecuted: boolean,
    iterations: number,
    langfuse: LangfuseSpanFacade,
    keepWatching = false,
    verification?: ToolCall,
  ): Promise<'continue' | 'continue-soft-validation' | 'break'> {
    // 弱模型会重复发同一个 toolCallId（glm-5.3-flash 实测每轮都叫 "call_1"）。
    // 下游一律以 toolCallId 为 Map 键做配对，同 id 后写覆盖前写（导出里 Bash 的
    // 结果被同 id 调用的错误顶掉）。入口统一改写成全局唯一 id，细节见
    // toolCallIdUniqueness.ts。
    // Slash and Goal turns can use a different tool face but still have an original user request.
    const namingRequest = spawnNamingRequestForTurn(this.ctx);
    const calls = (response.toolCalls ?? []).map((call) => {
      const args = resolveSpawnDisplayArgs(call.name, call.arguments, namingRequest);
      return args === call.arguments ? call : { ...call, arguments: args };
    });
    const toolCalls = ensureUniqueToolCallIds(calls, this.ctx.messages).toolCalls;
    const requestedToolNames = toolCalls.map((toolCall) => toolCall.name).join(', ');

    // 强制收尾生效中模型仍回了 tool_use：整轮封口——不派发 executor、不计工具失败
    // 遥测，合成 skipped 结果落账后直接走强制收尾结论（issue #1991）。
    if (this.ctx.control.forceFinalResponseReason) {
      return sealToolCallsDuringForceFinal(
        { ctx: this.ctx, contextAssembly: this.contextAssembly },
        response,
        toolCalls,
        langfuse,
      );
    }

    // ADR-074 K1/K2 与前台执行工具收窄：拒绝口在 foregroundDenialHandoff，本文件只转交。
    const admission = await settleForegroundToolDenial({
      ctx: this.ctx,
      contextAssembly: this.contextAssembly,
      guard: this.guardState,
      response,
      toolCalls,
      planModeActive: () => this.toolEngine.runtimeControl?.isPlanMode() === true,
    });
    if (admission) return admission;

    // Goal mode：拦截 attempt_completion → 双闸验证（闸1 确定性 verifyCommand + 闸2 软评审 reviewCondition）。
    // 完成判定权在代码层，模型无法靠"自称完成"绕过（拒绝 Ralph）。详见 goalCompletionGate。
    const goalGateResult = await handleGoalCompletionGate(this.ctx, this.contextAssembly, toolCalls, iterations, response);
    if (goalGateResult) return goalGateResult === 'continue' ? sealBouncedToolCalls({ ctx: this.ctx, contextAssembly: this.contextAssembly }, response, toolCalls, 'goal') : goalGateResult;

    const activeRepairGuard = this.ctx.artifact.repairGuard;
    if (activeRepairGuard && await maybeClearCompletedArtifactRepairGuardBeforeAdmission(
      this.ctx,
      this.contextAssembly,
      activeRepairGuard,
      requestedToolNames,
    )) return sealBouncedToolCalls({ ctx: this.ctx, contextAssembly: this.contextAssembly }, response, toolCalls, 'repair');

    const visibleToolNames = new Set(response.runtimeDiagnostics?.visibleToolNames || []);
    const unavailableToolCalls = visibleToolNames.size > 0
      ? toolCalls.filter((toolCall) => !visibleToolNames.has(toolCall.name))
      : [];

    if (unavailableToolCalls.length > 0) {
      const admission = await handleUnavailableToolCalls(
        {
          ctx: this.ctx,
          contextAssembly: this.contextAssembly,
          emitArtifactRepairStopError: (reason) => emitArtifactRepairStopError(this.ctx, reason),
        },
        response,
        toolCalls,
        unavailableToolCalls,
        visibleToolNames,
      );
      // 'proceed' = deferred 工具已在本轮解锁，不要早退：往下走普通工具执行链，
      // 让代执行与普通调用共用同一个 executeToolsWithHooks 入口（审批链零旁路）。
      if (admission !== 'proceed') return admission;
    }

    // Artifact contract：declare_deliverables 只记账，调用随整批走普通落库 + 执行链路，结果在执行后盖章。
    const declareOutcomes = recordDeclareDeliverables(this.ctx, toolCalls);

    logger.debug(` Tool calls received: ${toolCalls.length} calls`);

    // BC1（原审计 HIGH-1 根治）：这里不再每回合清零无进展计数——"选了可用工具"不等于
    // 推进目标文件。noProgressTurns 只在目标真被成功改动时清零（markTargetPatched）。

    this.ctx.stats.addToolCalls(toolCalls.length);
    this.runFinalizer.emitTaskProgress('tool_pending', getHostUiLocale() === 'en' ? `Preparing ${toolCalls.length} actions` : `正在准备 ${toolCalls.length} 项操作`, {
      toolTotal: toolCalls.length,
    });

    // Handle truncation warning + 动态 maxTokens 提升
    const truncationOutcome = await handleTruncatedToolCalls(this.ctx, this.contextAssembly, response, toolCalls);
    if (truncationOutcome) return truncationOutcome;

    toolCalls.forEach((tc: ToolCall, i: number) => {
      logger.debug(`   Tool ${i + 1}: ${tc.name}, args keys: ${Object.keys(tc.arguments || {}).join(', ')}`);
      // 空参数工具调用是模型/流式侧偶发（实测 GLM-5 组队首轮），下一轮模型会自纠但白费一个来回。
      // 用 WARN 记下 provider/model，让「偶发」变成可统计的频率，够高再单独立项查流式装配。
      if (Object.keys(tc.arguments || {}).length === 0) {
        logger.warn('Tool call arrived with empty arguments', {
          tool: tc.name,
          toolCallId: tc.id,
          provider: this.ctx.modelConfig.provider,
          model: this.ctx.modelConfig.model,
        });
      }
      logCollector.tool('INFO', `Tool call: ${tc.name}`, {
        toolId: tc.id,
        phase: classifyExecutionPhase(tc.name),
        args: sanitizeToolArgumentsForObservation(tc),
      });
    });

    // 清理模型输出中模仿内部格式的文本
    const cleanedContent = this.contextAssembly.stripInternalFormatMimicry(response.content || '');

    // 本 run 首次直接驱动某 app 界面的调用：host 派发前先挂结构化披露（先于下方
    // assistant 消息落库与 tool_call_start，审批卡在 executor 里照旧随后弹）。
    await attachGuiTakeoverDisclosures(this.ctx, toolCalls);

    const isTerminalWakeNoop = isTerminalWakeNoopCall(toolCalls, this.ctx.allowedToolNames);
    const assistantMessage: Message = {
      ...this.buildAssistantMessageFromResponse(response, cleanedContent, 'tool_prelude'),
      toolCalls: sanitizeToolCallsForHistory(toolCalls),
      ...(isTerminalWakeNoop ? { isMeta: true } : {}),
    };

    // Artifact extraction
    if (assistantMessage.content) {
      const artifacts = extractArtifacts(assistantMessage.content);
      if (artifacts.length > 0) {
        assistantMessage.artifacts = artifacts;
      }
    }

    await this.contextAssembly.addAndPersistMessage(assistantMessage);

    logger.debug('[AgentLoop] Emitting message event for tool calls');
    this.ctx.onEvent({ type: 'message', data: userFacingMessage(assistantMessage) });

    // Execute tools
    logger.debug('[AgentLoop] Starting executeToolsWithHooks...');
    const toolResults = await this.toolEngine.executeToolsWithHooks(toolCalls);
    logger.debug(` executeToolsWithHooks completed, ${toolResults.length} results`);
    applyDeclareDeliverablesOutcome(toolResults, declareOutcomes);

    if (this.ctx.control.isCancelled || this.ctx.control.isInterrupted || this.ctx.control.runAbortController?.signal.aborted) {
      logger.info('[AgentLoop] Run stop detected after tool execution; persisting cancelled tool-call closures');
      if (peekEnvBlockedNote(this.ctx.runId) && toolResults.length) {
        const historyResults = sanitizeToolResultsForHistoryWithCalls(toolResults, toolCalls, this.ctx.sessionId);
        await this.contextAssembly.addAndPersistMessage({
          id: `${assistantMessage.id}:env-blocked-results`, role: 'tool', timestamp: Date.now(),
          content: serializeToolResultsForModel(historyResults), toolResults: historyResults,
        });
      }
      await persistCancelledToolCallClosures({
        messages: this.ctx.messages,
        assistantMessage,
        toolCalls: envBlockedCancelledClosures(this.ctx.runId, toolCalls),
        sessionId: this.ctx.sessionId,
        persistMessage: (message) => this.contextAssembly.addAndPersistMessage(message),
      });
      return 'break';
    }

    // h2A 实时转向
    if (this.ctx.turn.needsReinference) {
      this.ctx.turn.clearReinference();
      await settleSteerDuringToolExecution({
        ctx: this.ctx,
        contextAssembly: this.contextAssembly,
        toolResults,
        toolCalls,
        applyDeferredSkillActivations: (results) => this.applyDeferredSkillActivations(results),
      });
      return 'continue';
    }

    toolResults.forEach((r: ToolResult, i: number) => {
      const matchedToolCall = toolCalls.find((tc: ToolCall) => tc.id === r.toolCallId);
      // The wake card is the visible conclusion even when the watch had no assistant text.
      if (keepWatching && matchedToolCall?.name === 'sleep_until' && r.success && r.metadata?.wakeId) {
        r.metadata = { ...r.metadata, endRunWithoutAssistant: true };
      }
      const phase = matchedToolCall ? classifyExecutionPhase(matchedToolCall.name) : undefined;
      const safeResult = sanitizeToolResultForObservation(matchedToolCall, r);
      logger.debug(`   Result ${i + 1}: success=${r.success}, phase=${phase || 'unknown'}, error=${safeResult.error || 'none'}`);
      if (r.success) {
        logCollector.tool('INFO', `Tool result: success`, {
          toolCallId: r.toolCallId,
          phase,
          outputLength: r.output?.length || 0,
          duration: r.duration,
        });
      } else {
        logCollector.tool('ERROR', `Tool result: failed - ${safeResult.error}`, { toolCallId: r.toolCallId, phase });
      }
    });

    const sanitizedResults = withCaptureGuidance(
      sanitizeToolResultsForHistoryWithCalls(toolResults, toolCalls, this.ctx.sessionId), toolCalls, this.ctx.messages, this.ctx.sessionId, this.ctx.workingDirectory,
    );
    const artifactRepairResults = this.ctx.artifact.repairGuard
      ? sanitizedResults.map((result: ToolResult) => {
          if (!isArtifactRepairTargetFileRead(result)) {
            return result;
          }
          const output = this.contextAssembly.formatArtifactRepairToolResultContent(
            result,
            result.output || result.error || '',
          );
          if (output === result.output) {
            return result;
          }
          return {
            ...result,
            output,
            metadata: {
              ...result.metadata,
              artifactRepairPreview: true,
            },
          };
        })
      : sanitizedResults;

    // 不提前截断观察结果，否则模型会因信息不全重复调用。
    // 超大文本结果统一由管线的窗口派生 L1 toolResultBudget（+ GAP-009 落盘提示）
    // 在 API view 投影时处理；bash/MCP 在工具层已有 30K/50K 字符上限。
    const toolMessage: Message = {
      id: this.contextAssembly.generateId(),
      role: 'tool',
      content: '',
      timestamp: Date.now(),
      toolResults: artifactRepairResults,
      ...(isTerminalWakeNoop ? { isMeta: true } : {}),
    };
    guideDesktopObservation(this.ctx.messages, toolMessage);
    toolMessage.content = serializeToolResultsForModel(artifactRepairResults);
    await this.contextAssembly.addAndPersistMessage(toolMessage);
    this.applyDeferredSkillActivations(toolResults);

    if (isTerminalWakeNoop) return finishHiddenWakeNoop({ ctx: this.ctx, contextAssembly: this.contextAssembly, langfuse, toolResults, thinking: response.thinking });

    const reply = networkReply(this.ctx, toolCalls, toolResults, verification);
    if (reply) {
      this.contextAssembly.flushHookMessageBuffer();
      langfuse.endSpan(this.ctx.turn.currentIterationSpanId, { type: 'tool_calls', toolCount: 1, successCount: Number(toolResults[0].success) });
      await emitAssistantClose(this.ctx, this.contextAssembly, response, reply);
      this.contextAssembly.updateContextHealth();
      return 'break';
    }

    const endsWithoutAssistant = toolResults.some((result) => (
      result.success && result.metadata?.endRunWithoutAssistant === true
    ));

    const waitsForPlanApproval = shouldEndRunForPlanApproval(toolResults, this.ctx.autoApprovePlan);
    const endedAfterPreannouncedDelegate = shouldEndTurnAfterPreannouncedDelegate(this.ctx, toolCalls, toolResults);
    if (endsWithoutAssistant || waitsForPlanApproval || endedAfterPreannouncedDelegate) {
      this.contextAssembly.flushHookMessageBuffer();
      langfuse.endSpan(this.ctx.turn.currentIterationSpanId, {
        type: 'tool_calls',
        toolCount: toolCalls.length,
        successCount: toolResults.filter((result: ToolResult) => result.success).length,
        endsWithoutAssistant,
        waitingForPlanApproval: waitsForPlanApproval,
        endedAfterPreannouncedDelegate,
      });
      this.ctx.telemetryAdapter?.onTurnEnd(
        this.ctx.turn.currentTurnId,
        '',
        response.thinking,
        this.ctx.contextHealth.currentSystemPromptHash,
      );
      this.ctx.onEvent({
        type: 'turn_end',
        data: { turnId: this.ctx.turn.currentTurnId },
      });
      this.contextAssembly.updateContextHealth();
      if (!endedAfterPreannouncedDelegate) {
        logger.info(endsWithoutAssistant
          ? '[AgentLoop] Tool owns the next visible UI; ending run without assistant follow-up'
          : '[AgentLoop] Plan proposal is waiting for desktop approval; ending run');
      }
      return 'break';
    }

    const artifactDirOnlyBootstrap = toolCalls.length === 1
      && toolResults.length === 1
      && isArtifactDirectoryBootstrapOnly(toolCalls[0], toolResults[0]);

    if (artifactDirOnlyBootstrap) {
      const artifactFilePath = extractArtifactFilePathFromMessages(this.ctx.messages);
      if (artifactFilePath) {
        this.contextAssembly.injectSystemMessage(
          [
            '<artifact-file-write-required>',
            `目标产物文件是 ${artifactFilePath}。目录已经存在，下一步必须直接写这个文件本身。`,
            '不要再次调用 mkdir，不要只输出计划，不要停留在目录准备。',
            '如果文件非常大：先 Write 一个最小可运行骨架到该路径，再用 Append 连续补完，并在最后一个 Append 上设置 final=true；如果完整单文件已经准备好且体量适中，可以直接一次 Write。',
            '</artifact-file-write-required>',
          ].join('\n'),
          'artifact-write-guard',
        );
      }
    }

    if (this.ctx.control.forceFinalResponseReason) {
      return concludeForceFinalAfterToolBatch(
        { ctx: this.ctx, contextAssembly: this.contextAssembly },
        response,
        toolCalls,
        toolResults,
        langfuse,
      );
    }

    // === Stagnation detection ===
    // 计算本轮每个 tool call 的 fingerprint，push 到滑动窗口，连续 N 次相同
    // → 注入提示让模型换路径。不强制 break loop（给模型自我纠正机会），但
    // 已经发出过提示后再次命中就升级（这里用 stagnationWarningEmitted 标记 + 后续可在 finalizer break）
    const fingerprints = toolCalls.map((tc: ToolCall) => {
      const r = toolResults.find((res: ToolResult) => res.toolCallId === tc.id);
      return r ? fingerprintToolCall(tc, r) : '';
    }).filter((fp: string) => fp.length > 0);

    if (fingerprints.length > 0) {
      noteStagnationFingerprint(this.ctx.sessionId, fingerprints[fingerprints.length - 1]);
      const detection = detectStepStagnation(this.ctx.control.recentToolFingerprints, toolCalls, fingerprints);
      if (detection.detected && !this.guardState.stagnationWarningEmitted) {
        logger.warn(
          `[Stagnation] detected ${detection.matchCount}× repeat of fingerprint ${detection.sameFingerprint} — injecting hint to model`,
        );
        logCollector.agent('WARN', `Stagnation detected: ${detection.matchCount}× same tool+args+result`, {
          fingerprint: detection.sameFingerprint,
          matchCount: detection.matchCount,
        });
        this.contextAssembly.injectSystemMessage(buildStagnationHint(detection.matchCount), 'stagnation-guard');
        this.guardState.stagnationWarningEmitted = true;
      }
      // Hint 注入后仍重复 → 真止损,避免无谓烧 token。
      // 实战 case:龙虾 rate limit 重复 ToolSearch,日志 app-2026-05-03.log:1126。
      if (detection.shouldStop) {
        logger.warn(
          `[Stagnation] shouldStop after warning — fingerprint=${detection.sameFingerprint} matchCount=${detection.matchCount}, breaking iteration`,
        );
        logCollector.agent('ERROR', `Stagnation stop: ${detection.matchCount}× same call after warning`, {
          fingerprint: detection.sameFingerprint,
          matchCount: detection.matchCount,
        });
        this.contextAssembly.injectSystemMessage(buildStagnationStopMessage(detection.matchCount, detection.sameFingerprint), 'stagnation-guard');
        this.ctx.onEvent({
          type: 'error',
          data: {
            message: `工具调用陷入死循环 (fingerprint=${detection.sameFingerprint},连续 ${detection.matchCount} 次),已停止本轮以避免烧 token`,
            code: 'STAGNATION_STOP',
            suggestion: '换工具或换参数;若任务确实无法推进,直接告知用户限制',
          },
        });
        return 'break';
      }
    }

    // === Search spam detection（语义重复搜索软提示）===
    // fingerprint stagnation 抓不到"换词重搜同一意图"（args 变 → fingerprint 变）。
    // 这里按"同一检索类工具在窗口内高频出现"检测，命中只软提示一次（不 break），
    // 引导模型用现有结果作答或如实说明限制，避免弱模型反复重搜转圈。
    if (toolCalls.length > 0) {
      const toolNames = toolCalls.map((tc: ToolCall) => tc.name);
      const spam = pushAndDetectToolSpam(this.guardState.recentToolNames, toolNames);
      if (spam.detected && !this.guardState.searchSpamWarningEmitted) {
        logger.warn(
          `[ToolSpam] ${spam.toolName} called ${spam.count}× within last ${TOOL_SPAM_WINDOW} tool calls — injecting hint to model`,
        );
        logCollector.agent('WARN', `Search spam: ${spam.toolName} ${spam.count}× in window`, {
          toolName: spam.toolName,
          count: spam.count,
        });
        this.contextAssembly.injectSystemMessage(buildToolSpamHint(spam.toolName ?? '', spam.count), 'tool-spam-hint');
        this.guardState.searchSpamWarningEmitted = true;
      }
    }

    // === Ground-truth gate (counter increment) ===
    // 扫描 toolResults，命中反爬 marker 就累加计数。最终 assistant message 落地前
    // 用此计数判断是否要加 disclaimer（在 handleTextResponse 里调用 applyGroundTruthGate）
    for (const r of toolResults) {
      const text = typeof r.output === 'string' ? r.output : (typeof r.error === 'string' ? r.error : '');
      if (text.includes(ANTI_SCRAPING_HINT_MARKER)) {
        this.guardState.antiScrapingHitsInRun++;
      }
    }

    // === 先解析模型输出的任务列表（模型显式标记优先） ===
    this.runFinalizer.tryParseTodosFromResponse(response);

    // === 再根据工具执行情况自动推进（仅对修改类操作生效） ===
    this.runFinalizer.autoAdvanceTodos(toolCalls, toolResults);

    // Flush hook message buffer at end of iteration
    this.contextAssembly.flushHookMessageBuffer();

    langfuse.endSpan(this.ctx.turn.currentIterationSpanId, {
      type: 'tool_calls',
      toolCount: toolCalls.length,
      successCount: toolResults.filter((r: ToolResult) => r.success).length,
    });

    // Telemetry: record turn end (tool execution)
    this.ctx.telemetryAdapter?.onTurnEnd(this.ctx.turn.currentTurnId, '', response.thinking, this.ctx.contextHealth.currentSystemPromptHash);

    this.ctx.onEvent({
      type: 'turn_end',
      data: { turnId: this.ctx.turn.currentTurnId },
    });

    this.contextAssembly.updateContextHealth();

    // 检查并执行自动压缩（在每轮工具调用后）
    await this.contextAssembly.checkAndAutoCompress();

    // Adaptive Thinking
    await this.contextAssembly.maybeInjectThinking(toolCalls, toolResults);

    // P2 Checkpoint
    const artifactRepairPolicy = getArtifactRepairToolPolicy(this.ctx.artifact.repairGuard);
    this.ctx.nudgeManager.checkProgressState(
      this.ctx.turn.toolsUsedInTurn,
      (msg, source) => this.contextAssembly.injectSystemMessage(msg, source, 'checkpoint-nudge'),
      { mutationToolPrompt: artifactRepairPolicy?.mutationToolPromptZh },
    );

    // P5 after force-execute
    if (wasForceExecuted) {
      this.ctx.nudgeManager.checkPostForceExecute(
        this.ctx.workingDirectory,
        (msg, source) => this.contextAssembly.injectSystemMessage(msg, source),
      );
    }

    if (this.ctx.goalMode?.getStatus() === 'met') {
      logger.debug('[AgentLoop] Goal mode met during tool processing; ending iteration');
      return 'break';
    }

    logger.debug(` >>>>>> Iteration ${iterations} END (continuing) <<<<<<`);
    return hasOnlySoftValidationFailures(toolResults) ? 'continue-soft-validation' : 'continue';
  }

  /**
   * Record telemetry for a model call.
   */
  recordModelCallTelemetry(
    response: ModelResponse,
    iterations: number,
    inferenceDuration: number,
  ): ReturnType<typeof recordMessageProcessorModelCallTelemetry> {
    return recordMessageProcessorModelCallTelemetry(this.ctx, response, iterations, inferenceDuration);
  }

  /**
   * Inject steer message into conversation history.
   *
   * 模型面与展示面必须分开（2026-07-28 真机：语音派活把 <live_voice_permission_notice>
   * 和 <user_request> 整块脚手架显示给了用户）。`newMessage` 是拼好 turnSystemContext
   * 的模型面内容，只进 ctx.messages；`displayContent` 是用户/语音那句原话，落库和渲染
   * 用它。普通 sendMessage 路径本来就是这么分的，steer 路径此前把两者合成了一条。
   * 不传 displayContent 时行为与从前完全一致（web steer 传的就是原话）。
   */
  async injectSteerMessage(
    newMessage: string,
    clientMessageId?: string,
    attachments?: MessageAttachment[],
    metadata?: MessageMetadata,
    displayContent?: string,
  ): Promise<void> {
    void cancelTimeWakesOnUserReturn(this.ctx.sessionId, { historyVisibility: this.ctx.historyVisibility });
    const id = clientMessageId ?? generateMessageId();
    const timestamp = Date.now();
    const modelContent = buildSteerModelContent(newMessage, metadata, this.ctx.historyVisibility);
    const steerMessage: Message = {
      id,
      role: 'user',
      content: modelContent,
      timestamp,
      attachments,
      metadata: { ...metadata, runtimeSteer: true },
    };
    this.ctx.messages.push(steerMessage);
    if (hasUntrustedMemoryInput([steerMessage])) this.ctx.control.markMemoryTainted();

    // 只有纯 CLI 才跳过落库。webServer（桌面 app 也跑它）为了 keytar/原生模块安全
    // 同样会设 CODE_AGENT_CLI_MODE=true，只看这一个标志等于**在产品主路径上静默丢弃
    // 每一条转向消息**——2026-08-01 真机 2/2 复现：点排队卡「立即发送」后模型答了、
    // 队列 consumed，而那条用户消息全库零行（错误也没有，因为这里根本没走到写库）。
    // 判 CLI-only 的口径全仓统一：两个标志一起看（logger / nativeLoader / shellEnvironment 同款）。
    if (process.env.CODE_AGENT_CLI_MODE === 'true' && process.env.CODE_AGENT_WEB_MODE !== 'true') return;

    // 同 id 同时间戳，只有 content 不同：渲染端拿到的是原话，模型上下文保留脚手架。
    //
    // 2026-08-15（N-L7-STEERUI）：这里此前是全仓**唯一**不认 historyVisibility 的落库点。
    // 辅助运行（语音 steer_task / 指挥台 steer）的 instruction 是模型写给执行侧的指令，
    // 既不是用户说的也不是模型对用户说的，却以 role:'user' 气泡进了会话流——真机截图里
    // 用户看到的是「用户纠正：…不是"EDMD"…」，连 ASR 走样产物都被当成他自己的原话展示。
    // 同一条路上其它落库点（streamHandler / runFinalizer / 本文件 doneWithDeniedTools）
    // 早就认这个标志，sendMessage 那条路更是在 agentOrchestrator 里统一过了
    // applyHistoryVisibility，只有转向消息漏了。
    // 只改**给人看的那一面**：ctx.messages 里那条（模型面）原样不动，执行侧收到的
    // instruction 一字未改。用户自己在 UI/web 上的打断不带 historyVisibility，照旧可见。
    const persistedMessage: Message = {
      ...steerMessage,
      content: displayContent ?? newMessage,
      ...(this.ctx.historyVisibility === 'meta'
        ? { isMeta: true, source: steerMessage.source ?? 'system' }
        : {}),
    };

    const sessionManager = getSessionManager();
    try {
      await sessionManager.addMessageToSession(this.ctx.sessionId, persistedMessage);
    } catch (err: unknown) {
      logger.error('[AgentLoop] Failed to persist steer message:', err);
      throw err;
    }
  }

  private applyDeferredSkillActivations(toolResults: ToolResult[]): void {
    for (const result of toolResults) {
      if (!result.success || !result.metadata?.isSkillActivation || !result.metadata?.skillResult) {
        continue;
      }
      this.runFinalizer.processSkillActivation(
        result.metadata.skillResult as import('../../../shared/contract/agentSkill').SkillToolResult
      );
    }
  }
}
