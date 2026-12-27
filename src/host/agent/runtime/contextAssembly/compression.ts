// ContextAssembly - Context health tracking and hard-threshold compression.
import type { AgentEvent, Message } from '../../../../shared/contract';
import {
  CHECKPOINT_WRITER, COMPACTION_ECONOMICS, CONTEXT_SHRINK_LEVELS, DEFAULT_MODELS, DEFERRED_TOOL_LOADING,
} from '../../../../shared/constants';
import { getContextHealthService } from '../../../context/contextHealthService';
import { CompressionState } from '../../../context/compressionState';
import type { CompressionPipeline } from '../../../context/compressionPipeline';
import { countContextTokens, type ContextShrinkOptions } from '../../../context/layers/contextShrinkLadder';
import { getProtectedMessageIds } from '../../../context/contextInterventionHelpers';
import { ProjectionEngine } from '../../../context/projectionEngine';
import { getContextEventLedger } from '../../../context/contextEventLedger';
import { emitContextCompressionSignal } from './compressionSignal';
import { compactMessagesWithSummary } from '../../../context/compactionService';
import { getContextInterventionState } from '../../../context/contextInterventionState';
import {
  compactionSurvivors,
  redactExcludedMessagesForCompaction,
} from '../../../context/compactionIntervention';
import type { ToolResultArchiveRef } from '../../../utils/toolResultSpill';
import { estimateTokens } from '../../../context/tokenOptimizer';
import { estimateImageTokens } from '../../../context/tokenEstimator';
import { resolveTriggerTokens } from '../../../context/triggerTokens';
import { assessContextPressure, type CompressionDecision } from '../../../context/contextPressureController';
import { resolveContextWindow, resolveModelMaxOutputTokens } from '../../../model/modelLimits';
import { applyToolResultBudget, resolveToolResultBudget } from '../../../context/layers/toolResultBudget';
import {
  isMainSessionCheckpointAgent,
  tryInsertCheckpointRebuildBoundary,
} from '../../../context/checkpoint/runtimeBoundary';
import { readExistingCheckpointStore, resolveCheckpointStorePaths } from '../../../context/checkpoint/store';
import { validateCheckpointDocument } from '../../../context/checkpoint/validator';
import { logCollector } from '../../../mcp/logCollector.js';
import { fileReadTracker } from '../../../tools/fileReadTracker';
import { dataFingerprintStore } from '../../../tools/dataFingerprint';
import {
  getCoreToolDefinitions,
  getLoadedDeferredToolDefinitions,
} from '../../../tools/dispatch/toolDefinitions';
import { getSessionManager } from '../../../services';
import { getIncompleteTasks } from '../../../services/planning/taskStore';
import { getSessionSkillService } from '../../../services/skills/sessionSkillService';
import { getSessionTodos } from '../../../agent/todoParser';
import { getToolSearchService } from '../../../services/toolSearch';
import type { CheckAndAutoCompressOptions, ContextAssemblyCtx, ContextTranscriptEntry } from './shared';
import { cachedReaddirSync, logger } from './shared';
import { persistRuntimeState } from '../runtimeStatePersistence';
import { getHostTurnProgress } from '../../../../shared/i18n/hostTurnProgress';
import { getHostUiLocale } from '../../../config/hostUiLocale';
import { getCheckpointWriterService } from '../../checkpointWriterService';
import { keepToolPairsTogether, recentMessagesStart } from '../../../context/recentMessages';
import { buildInterventionAdjustedEntries, projectRequestEntries } from './transcriptProjection';

let toolDefTokensCache: { signature: string; tokens: number } | null = null;

function getArchivedToolResults(state: CompressionState): ToolResultArchiveRef[] {
  const refs: ToolResultArchiveRef[] = [];
  const seen = new Set<string>();
  for (const result of state.getSnapshot().budgetedResults.values()) {
    const ref = result.archiveRef;
    if (!ref || seen.has(ref.artifactId)) continue;
    seen.add(ref.artifactId);
    refs.push(ref);
  }
  return refs;
}

function estimateActiveToolDefinitionsTokens(): number {
  try {
    const core = getCoreToolDefinitions();
    const deferred = getLoadedDeferredToolDefinitions();
    const all = [...core, ...deferred];
    const signature = `${all.length}:${all.map((tool) => tool.name).join(',')}`;
    if (toolDefTokensCache?.signature === signature) {
      return toolDefTokensCache.tokens;
    }
    const serialized = JSON.stringify(all.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })));
    const tokens = estimateTokens(serialized);
    toolDefTokensCache = { signature, tokens };
    return tokens;
  } catch (error) {
    logger.debug('estimateActiveToolDefinitionsTokens failed, returning 0:', error);
    return 0;
  }
}

async function persistCompactionTranscriptMarker(
  ctx: ContextAssemblyCtx,
  message: Message,
): Promise<void> {
  let persisted = false;

  if (ctx.runtime.persistMessage) {
    try {
      await ctx.runtime.persistMessage(message);
      persisted = true;
    } catch (error) {
      logger.warn('[AgentLoop] Persisting compaction marker via callback failed; falling back to session manager', {
        sessionId: ctx.runtime.sessionId,
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!persisted && ctx.runtime.sessionId) {
    try {
      await getSessionManager().addMessageToSession(ctx.runtime.sessionId, message);
    } catch (error) {
      logger.warn('[AgentLoop] Failed to persist compaction marker', {
        sessionId: ctx.runtime.sessionId,
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

async function commitCompactionBlock(
  ctx: ContextAssemblyCtx,
  block: NonNullable<Awaited<ReturnType<typeof compactMessagesWithSummary>>['block']>,
  _preserveCount: number,
  options: {
    currentTokens?: number;
    compactionStartTime?: number;
    emitCompacted?: boolean;
    survivorReason: string;
  },
): Promise<void> {
  // === 注入文件状态 + TODO 恢复上下文 ===
  let recoveryContext = '';

  const recentFiles = fileReadTracker.getRecentFiles(10);
  if (recentFiles.length > 0) {
    recoveryContext += '\n\n## 最近读取的文件\n';
    recoveryContext += recentFiles.map(f => `- ${f.path}`).join('\n');
  }

  const todos = getSessionTodos(ctx.runtime.sessionId);
  const pendingTodos = todos.filter(t => t.status !== 'completed');
  if (pendingTodos.length > 0) {
    recoveryContext += '\n\n## 未完成的任务\n';
    recoveryContext += pendingTodos.map(t =>
      `- [${t.status === 'in_progress' ? '进行中' : '待处理'}] ${t.content}`
    ).join('\n');
  }

  const incompleteTasks = getIncompleteTasks(ctx.runtime.sessionId);
  if (incompleteTasks.length > 0) {
    recoveryContext += '\n\n## 未完成的子任务\n';
    recoveryContext += incompleteTasks.map(t =>
      `- [${t.status}] ${t.subject}`
    ).join('\n');
  }

  // 注入数据指纹摘要（防止多轮对话中虚构数据）
  const dataFingerprint = dataFingerprintStore.toSummary();
  if (dataFingerprint) {
    recoveryContext += '\n\n' + dataFingerprint;
  }

  // 注入输出目录文件列表（防止多轮对话压缩后遗忘已创建文件）
  try {
    const allOutputFiles = cachedReaddirSync(ctx.runtime.workingDirectory)
      .filter(f => /\.(xlsx|xls|csv|png|pdf|json)$/i.test(f))
      .sort();
    if (allOutputFiles.length > 0) {
      recoveryContext += '\n\n## 当前输出目录中已有的文件\n';
      recoveryContext += allOutputFiles.map(f => `- ${f}`).join('\n');

      recoveryContext += '\n\n⚠️ 以上文件已存在于工作目录中，请在此基础上修改，不要重新创建';
    }
  } catch { /* ignore if directory listing fails */ }

  if (recoveryContext) {
    block.content += recoveryContext;
  }
  // === 恢复上下文注入完毕 ===

  // 将 compaction block 作为消息保留在历史中
  // content 只存压缩 summary 本身；user-facing 的"已压缩 N 条 / 节省 X tokens"通过
  // context_compacted SSE event 推前端（见下方 onEvent），不要混进 content，
  // 否则下一次压缩会把这条 toast 文案 summarize 进新 summary，造成递归污染。
  const compactionMessage: Message = {
    id: ctx.generateId(),
    role: 'system',
    content: block.content,
    timestamp: block.timestamp,
    compaction: block,
  };
  getContextEventLedger().upsertEvents([{
    id: '',
    sessionId: ctx.runtime.sessionId,
    agentId: ctx.runtime.agentId,
    messageId: compactionMessage.id,
    category: 'compression_survivor',
    action: 'compressed',
    sourceKind: 'compression_survivor',
    sourceDetail: 'autocompact:compaction_block',
    layer: 'autocompact',
    reason: options.survivorReason,
    timestamp: block.timestamp,
  }]);

  // Layer 2: only compact the runtime model context. The durable transcript stays
  // append-only below, otherwise old user prompts disappear from session replay.
  const boundary = block.compactedMessageCount;
  const interventions = getContextInterventionState().getEffectiveSnapshot(
    ctx.runtime.sessionId,
    ctx.runtime.agentId,
  );
  const pinnedSurvivors = compactionSurvivors(ctx.runtime.messages, boundary, interventions);
  const survivorIds = new Set(pinnedSurvivors.map((message) => message.id));
  const replacedMessageIds = boundary > 0
    ? ctx.runtime.messages.slice(0, boundary)
      .filter((message) => !survivorIds.has(message.id))
      .map((message) => message.id)
    : [];
  if (boundary > 0) {
    const preservedCount = ctx.runtime.messages.length - boundary;
    ctx.runtime.messages.splice(0, boundary, compactionMessage, ...pinnedSurvivors);
    logger.info(`[AgentLoop] Layer 2: spliced ${boundary} old messages, kept ${preservedCount} recent + 1 compaction`);
  } else {
    // 消息太少，仅追加
    ctx.runtime.messages.push(compactionMessage);
  }
  ctx.recordContextEventsForMessage(compactionMessage);
  // The durable transcript stays append-only, so the marker itself must name the survivors:
  // a reload drops covered rows by ID and would otherwise lose what this commit kept.
  block.survivorMessageIds = [...survivorIds];
  try {
    await persistCompactionTranscriptMarker(ctx, compactionMessage);
  } catch (error) {
    logger.warn('[AgentLoop] Auto compression updated runtime but failed to persist compaction marker', error);
  }

  const nextCompressionState = new CompressionState();
  nextCompressionState.applyCommit({
    layer: 'autocompact',
    operation: 'compact',
    targetMessageIds: [compactionMessage.id],
    timestamp: block.timestamp,
    metadata: {
      compactedMessageCount: block.compactedMessageCount,
      compactedTokenCount: block.compactedTokenCount,
      kind: 'compaction_block',
      replacedMessageIds,
    },
  });
  ctx.runtime.contextHealth.replaceCompressionState(nextCompressionState);
  persistRuntimeState(ctx.runtime, { compressionState: true, persistentSystemContext: false });
  getContextEventLedger().upsertCompressionEvents(
    ctx.runtime.sessionId,
    ctx.runtime.agentId,
    nextCompressionState.getCommitLog(),
  );

  // 发送压缩事件（包含 compaction block 信息）
  ctx.runtime.onEvent({
    type: 'context_compressed',
    data: {
      savedTokens: block.compactedTokenCount,
      strategy: 'compaction_block',
      newMessageCount: ctx.runtime.messages.length,
    },
  } as AgentEvent);

  logger.info(`[AgentLoop] CompactionBlock generated: ${block.compactedMessageCount} msgs compacted, saved ${block.compactedTokenCount} tokens`);

  if (options.emitCompacted) {
    const currentTokens = options.currentTokens ?? 0;
    ctx.runtime.onEvent({
      type: 'context_compacted',
      data: {
        tokensBefore: currentTokens,
        tokensAfter: Math.max(0, currentTokens - block.compactedTokenCount),
        messagesRemoved: block.compactedMessageCount,
        duration_ms: Date.now() - (options.compactionStartTime ?? Date.now()),
      },
    } as AgentEvent);
  }

  logCollector.agent('INFO', 'CompactionBlock generated', {
    compactedMessages: block.compactedMessageCount,
    savedTokens: block.compactedTokenCount,
    compactionCount: ctx.runtime.autoCompressor.getCompactionCount(),
  });
}

export function updateContextHealth(ctx: ContextAssemblyCtx): void {
  if (ctx.runtime.publishContextHealth === false) return;
  try {
    const contextHealthService = getContextHealthService();
    const model = ctx.runtime.modelConfig.model || DEFAULT_MODELS.chat;

    const messagesForEstimation = ctx.runtime.messages.map(msg => ({
      role: msg.role as 'user' | 'assistant' | 'system' | 'tool',
      content: msg.content,
      toolCalls: msg.toolCalls,
      toolResults: msg.toolResults?.map(tr => ({
        // N-CTXCURRENT: toolCallId 透传，构成算法据此把结果按工具名归桶
        toolCallId: tr.toolCallId,
        output: tr.output,
        error: tr.error,
      })),
      // 压缩摘要消息标记透传，contextHealthService 据此把摘要拆进 bySource.summary
      compaction: msg.compaction,
    }));

    const health = contextHealthService.update(
      ctx.runtime.sessionId,
      messagesForEstimation,
      ctx.runtime.systemPrompt,
      model,
      undefined,
      estimateActiveToolDefinitionsTokens(),
      // GAP-023: 被预算丢弃的 prompt 块可见化到 context health 面板
      ctx.runtime.contextHealth.droppedPromptBlocks ? [...ctx.runtime.contextHealth.droppedPromptBlocks] : undefined,
      // N-CTXTRUTH: 本轮 provider 实报用量（inference 记账点写入切片）作圆环总量真源；
      // 本轮没跑推理或未回报时为 undefined，service 自动走估算并标 tokenSource='estimated'
      ctx.runtime.contextHealth.lastTurnProviderUsage,
      // N-CTXCURRENT: 当前挂载 skills 的 token 估算（当前态构成的带外输入）
      { skills: getSessionSkillService().getMountedSkillTokens(ctx.runtime.sessionId) },
    );

    // 更新压缩统计到健康状态
    const compressionStats = ctx.runtime.autoCompressor.getStats();
    if (compressionStats.compressionCount > 0 && health.compression) {
      health.compression.compressionCount = compressionStats.compressionCount;
      health.compression.totalSavedTokens = compressionStats.totalSavedTokens;
      health.compression.lastCompressionAt = compressionStats.lastCompressionAt;
    }
  } catch (error) {
    logger.error('[AgentLoop] Failed to update context health:', error);
  }
}

/**
 * Item2 剪枝短路：非破坏地测量「若对原始 transcript 做系统 A 同款 tool-result 预算化
 * （与当前模型上下文窗口派生的 token/结果），token 会降到多少」。只用于判断付费 AI 摘要是否真有必要——
 * 系统 A 的 compressionPipeline 每轮已对 apiView 做同样预算化，系统 B 却按原始
 * transcript 计 token，导致 raw 很大但 budgeted apiView 已够小时仍误付费摘要。
 *
 * 关键：在深拷贝上跑，绝不 mutate ctx.runtime.messages（那是系统 A 非破坏投影的真理源）。
 * 不传 protected/spill——纯测量不会真截断活跃文件，无 re-read 死循环风险。
 */
export function estimatePrunedTranscriptTokens(messages: Message[], contextWindowTokens?: number): number {
  const resolvedBudget = resolveToolResultBudget(contextWindowTokens ?? Number.NaN);
  const copies = messages.map((m) => ({
    id: m.id ?? '',
    role: m.role as string,
    content: m.content || '',
    toolCallId: (m as { toolCallId?: string }).toolCallId,
    toolName: (m as { toolName?: string }).toolName,
    resultBudgetTokens: (m as { resultBudgetTokens?: number }).resultBudgetTokens,
  }));
  applyToolResultBudget(copies, new CompressionState(), {
    maxTokensPerResult: resolvedBudget.l1MaxTokens,
    resolveMaxTokens: (message) => message.resultBudgetTokens === undefined
      ? resolvedBudget.l1MaxTokens
      : resolveToolResultBudget(
        contextWindowTokens ?? Number.NaN,
        message.toolName,
        message.resultBudgetTokens,
      ).l1MaxTokens,
  });
  return copies.reduce((sum, m) => sum + estimateTokens(m.content || ''), 0);
}

/**
 * Item2 卡死护栏的纯状态转移：付费摘要后仍≥阈值则连续计数 +1，达上限即应停止付费摘要；
 * 降下去则清零。抽出便于单测，与 _consecutiveTruncations 断路器同范式。
 */
export function nextCompactionGuardState(
  prevConsecutive: number,
  maxConsecutive: number,
  stillOverThreshold: boolean,
): { consecutive: number; shouldPause: boolean } {
  if (!stillOverThreshold) return { consecutive: 0, shouldPause: false };
  const consecutive = prevConsecutive + 1;
  return { consecutive, shouldPause: consecutive >= maxConsecutive };
}

/** 本次运行内不再自动压缩。已经暂停过则返回 false，不重复发信号。 */
export function pauseAutoCompaction(
  ctx: ContextAssemblyCtx,
  tokensBefore: number | undefined,
  surface: 'conversation' | 'health',
): boolean {
  if (ctx.compressionRecovery._autoCompactPaused) return false;
  ctx.compressionRecovery._autoCompactPaused = true;
  emitContextCompressionSignal(ctx, {
    kind: 'paused',
    code: 'auto-compaction-paused',
    surface,
    retryable: false,
    tokensBefore,
    messagesCount: ctx.runtime.messages.length,
  });
  return true;
}

/** 收缩阶梯耗尽：暂停并告诉模型保留了几轮，每次运行至多一次。返回要补进当前请求的提示条目。 */
export function noteExhaustedLadder(
  ctx: ContextAssemblyCtx,
  totalTokens: number,
  retainedRounds: number,
): ContextTranscriptEntry[] {
  const historyLength = ctx.runtime.messages.length;
  if (pauseAutoCompaction(ctx, totalTokens, 'conversation')) {
    ctx.injectSystemMessage(
      `<context-window-too-small>\n${getHostTurnProgress(getHostUiLocale()).contextShrinkNote(retainedRounds)}\n</context-window-too-small>`,
      'compression',
    );
  }
  return ctx.buildContextTranscriptEntries(ctx.runtime.messages.slice(historyLength));
}

/**
 * WP2-3 摘要失败冷却的纯状态转移：连续 N 次摘要失败（校验不过/调用异常）进入
 * 冷却期，冷却期内跳过付费 AI 摘要；成功即清零。与 nextCompactionGuardState 同范式。
 */
export function nextSummaryFailureState(input: {
  streak: number;
  failed: boolean;
  now: number;
}): { streak: number; cooldownUntil: number } {
  if (!input.failed) return { streak: 0, cooldownUntil: 0 };
  const streak = input.streak + 1;
  const cooldownUntil = streak >= COMPACTION_ECONOMICS.FAILURE_COOLDOWN_THRESHOLD
    ? input.now + COMPACTION_ECONOMICS.FAILURE_COOLDOWN_MS
    : 0;
  return { streak, cooldownUntil };
}

/**
 * 收缩阶梯唯一的推进处：每压完一级就在这里重算 postTokens 并与目标比较，
 * 降到目标以下即停，未达标才进下一级，末级之后不再继续。
 * 落库压缩与请求组装、本地估算超标与 provider 确认溢出都走这里。
 * historyAt 给出这一级要压的历史，返回 undefined 表示到此为止。
 */
export async function stepShrinkLevels(
  pipeline: CompressionPipeline,
  state: CompressionState,
  firstLevel: number,
  options: ContextShrinkOptions,
  historyAt: (level: number) => ContextTranscriptEntry[] | undefined | Promise<ContextTranscriptEntry[] | undefined>,
) {
  const levels: number[] = [];
  for (let level = firstLevel; ; level += 1) {
    const history = await historyAt(level);
    if (!history) return undefined;
    const { apiView, retainedRounds } = await pipeline.handleOverflow(state, level, history, options);
    levels.push(level);
    const postTokens = countContextTokens(apiView, options);
    const overTarget = postTokens > options.targetTokens;
    if (!overTarget || level >= CONTEXT_SHRINK_LEVELS.length - 1) {
      return { apiView, retainedRounds, levels, postTokens, overTarget };
    }
  }
}

/** 落库历史的正文与图片 token，触发判断用的口径。 */
function countStoredTokens(ctx: ContextAssemblyCtx): number {
  const { provider, model } = ctx.runtime.modelConfig;
  return ctx.runtime.messages.reduce((sum, msg) => {
    const imageTokens = (msg.attachments || [])
      .filter((attachment) => attachment.type === 'image' || attachment.category === 'image')
      .reduce((total, attachment) => total + estimateImageTokens(attachment, provider, model), 0);
    return sum + estimateTokens(msg.content || '') + imageTokens;
  }, 0);
}

export async function checkAndAutoCompress(
  ctx: ContextAssemblyCtx,
  options?: CheckAndAutoCompressOptions,
): Promise<void> {
  try {
    // Item2 卡死护栏：已判定窗口太小而暂停，则不再尝试压缩（避免每轮烧 token 摘要）。
    // 消费 pipeline one-shot 信号，避免 stale true 残留。
    // 已排上收缩阶梯的下一次请求不再重复付费摘要；provider 确认溢出时仍要压落库历史。
    if (
      ctx.compressionRecovery._autoCompactPaused
      || (!options?.providerConfirmedOverflow && ctx.compressionRecovery.contextShrinkTarget !== undefined)
    ) {
      ctx.runtime.contextHealth.setPipelineAutocompactNeeded(false);
      return;
    }

    const currentTokens = countStoredTokens(ctx);
    const compressorConfig = ctx.runtime.autoCompressor.getConfig();
    const contextWindow = resolveContextWindow(
      ctx.runtime.modelConfig.model,
      ctx.runtime.modelConfig.provider,
    );
    const maxOutputTokens = resolveModelMaxOutputTokens(
      ctx.runtime.modelConfig.model,
      ctx.runtime.modelConfig.provider,
    );
    const health = getContextHealthService().get(ctx.runtime.sessionId);
    const paths = resolveCheckpointStorePaths({
      sessionId: ctx.runtime.sessionId,
      workingDirectory: ctx.runtime.workingDirectory,
      rootDir: ctx.runtime.checkpointRootDir,
    });
    const isMainCheckpointAgent = isMainSessionCheckpointAgent(ctx.runtime);
    const existingCheckpoint = isMainCheckpointAgent
      ? await readExistingCheckpointStore(paths)
      : null;
    const checkpointRebuildAvailable = Boolean(
      existingCheckpoint
      && validateCheckpointDocument(existingCheckpoint.checkpoint).activeIntentHasVerbatimQuote,
    );
    const checkpointWatermark = ctx.runtime.messages.at(-1)?.id;

    // P2-full/G11: 单一压力决策点 —— 绝对 token 阈值、百分比 warning、Pipeline 的
    // autocompact-needed 信号，三者统一在 ContextPressureController 里裁定，不再各自内联。
    // 注意 compressionEnabled 只 gate 百分比软触发；token 硬阈值和 pipeline 信号必须压。
    const decision = assessContextPressure({
      currentTokens,
      tokenThresholdHit: ctx.runtime.autoCompressor.shouldTriggerByTokens(currentTokens, contextWindow, maxOutputTokens),
      usageRatio: health ? health.usagePercent / 100 : undefined,
      warningThreshold: compressorConfig.warningThreshold,
      pipelineAutocompactNeeded: ctx.runtime.contextHealth.pipelineAutocompactNeeded,
      checkpointRebuildAvailable,
      checkpointRebuildAlreadyInserted: checkpointWatermark !== undefined
        && ctx.runtime.contextHealth.checkpointRebuildLastWatermarkId === checkpointWatermark,
      isMainAgent: isMainCheckpointAgent,
      compressionEnabled: compressorConfig.enabled,
      providerConfirmedOverflow: options?.providerConfirmedOverflow,
    });
    // one-shot 信号：评估后立即清零，避免跨 turn 残留
    ctx.runtime.contextHealth.setPipelineAutocompactNeeded(false);

    if (decision.action === 'none') return;

    // Item2 剪枝短路（仅绝对 token 阈值路径）：raw transcript 命中 triggerTokens，但工具
    // 结果经系统 A 同款预算化后可能已够小——此时付费 AI 摘要没必要。pipeline-signal /
    // usage-percent 触发是基于系统 A 已预算化的 apiView 做出的（其优先级高于 token-threshold，
    // 故走到这里时 pipelineAutocompactNeeded 必为 false），无需重复剪枝，照常压缩。
    if (decision.action === 'execute' && decision.trigger === 'token-threshold') {
      const prunedTokens = estimatePrunedTranscriptTokens(ctx.runtime.messages, contextWindow);
      if (!ctx.runtime.autoCompressor.shouldTriggerByTokens(prunedTokens, contextWindow, maxOutputTokens)) {
        // 无损预算化即可化解，不算卡死 → 清零计数器，跳过付费摘要。
        ctx.compressionRecovery._consecutiveCompacts = 0;
        ctx.compressionRecovery.contextShrinkTarget = undefined;
        logger.info(
          `[AgentLoop] Lossless tool-result budgeting suffices (${currentTokens}→${prunedTokens} tokens) — skipping paid summary`,
        );
        emitContextCompressionSignal(ctx, {
          kind: 'skip',
          code: 'lossless-budget-skip',
          surface: 'health',
          retryable: false,
          tokensBefore: currentTokens,
          messagesCount: ctx.runtime.messages.length,
        });
        return;
      }
    }

    const overflowed = options?.providerConfirmedOverflow === true;
    const hardLine = resolveTriggerTokens(contextWindow, compressorConfig.triggerTokens, maxOutputTokens);
    const warningLine = health?.maxTokens
      ? Math.floor(health.maxTokens * compressorConfig.warningThreshold)
      : hardLine;
    const targetTokens = options?.shrink?.targetTokens ?? Math.min(hardLine, warningLine) - 1;
    // 落库正文会漏算工具参数和附件，所以不管这次压没压成，下一次请求组装好后都按同一目标再核一遍。
    // provider 确认溢出时由重试的级别计数带着走，不用另排目标。
    if (!overflowed) ctx.compressionRecovery.contextShrinkTarget = targetTokens;

    // 从起始级别开始：先压落库历史，再按这一级重算下一次请求要带的历史，仍超目标才进下一级。
    const { interventions } = buildInterventionAdjustedEntries(ctx, ctx.runtime.messages);
    const firstLevel = options?.shrink?.level ?? 0;
    let summarized = false;
    await stepShrinkLevels(ctx.runtime.compressionPipeline, new CompressionState(), firstLevel, {
      targetTokens,
      providerRejected: overflowed,
      provider: ctx.runtime.modelConfig.provider,
      model: ctx.runtime.modelConfig.model,
      protectedMessageIds: getProtectedMessageIds(interventions),
    }, async (level) => {
      if (ctx.inferenceRecovery.contextOverflow) ctx.inferenceRecovery.contextOverflow.level = level;
      const levelCount = CONTEXT_SHRINK_LEVELS[level].preserveRecentCount;
      const outcome = await compactStoredHistory(ctx, {
        // 重建点只在第一次尝试时插，后面几级接着压它之后的历史。
        decision: level === firstLevel ? decision : { ...decision, action: 'execute' },
        overflowed,
        // 本地估算触发的第一级沿用用户配置的保留条数，之后逐级收紧。
        preserveCount: options?.shrink ? levelCount
          : level === 0 ? compressorConfig.preserveRecentCount
            : Math.min(levelCount, compressorConfig.preserveRecentCount),
        keepRecentWhole: options?.shrink !== undefined || level > 0,
      });
      if (outcome === 'stop') return undefined;
      summarized ||= outcome === 'summarized';
      return readStoredHistory(ctx);
    });

    // 检查是否应该收尾（总预算超限）—— 同样统一到所有触发路径
    if (summarized && ctx.runtime.autoCompressor.shouldWrapUp(contextWindow, maxOutputTokens)) {
      logger.warn('[AgentLoop] Total token budget exceeded, injecting wrap-up instruction');
      ctx.injectSystemMessage(
        '<wrap-up>\n' +
        '你已经使用了大量 token。请总结当前工作进展并收尾：\n' +
        '1. 列出已完成的任务\n' +
        '2. 列出未完成的任务及原因\n' +
        '3. 给出后续建议\n' +
        '</wrap-up>',
        'compression',
      );
    }
  } catch (error) {
    logger.error('[AgentLoop] Auto compression failed:', error);
    emitContextCompressionSignal(ctx, {
      kind: 'failure',
      code: 'summary-call-failed',
      surface: 'conversation',
      retryable: true,
      messagesCount: ctx.runtime.messages.length,
    });
    // WP2-3：摘要调用异常同样计入失败冷却
    const failureState = nextSummaryFailureState({
      streak: ctx.compressionRecovery._summaryFailureStreak,
      failed: true,
      now: Date.now(),
    });
    ctx.compressionRecovery._summaryFailureStreak = failureState.streak;
    ctx.compressionRecovery._summaryCooldownUntil = failureState.cooldownUntil;
  }
}

/**
 * 落库历史在下一次请求里的样子：已折叠、已剪掉的部分按当前压缩状态套用，再走请求组装同一套投影，
 * 否则重复 Read 和超预算的历史图片会被多算，白白多降一级。只用来估算，不写回落库历史。
 */
function readStoredHistory(ctx: ContextAssemblyCtx): ContextTranscriptEntry[] {
  const { entries, interventions } = buildInterventionAdjustedEntries(ctx, ctx.runtime.messages);
  const projected = new ProjectionEngine().projectMessages(
    entries, ctx.runtime.contextHealth.compressionState, getProtectedMessageIds(interventions),
  ) as ContextTranscriptEntry[];
  return projectRequestEntries(ctx, projected).entries;
}

/**
 * 把落库历史压一次。summarized：已换成摘要。unchanged：没花摘要的钱，换更紧的一级还可能压得动
 * （插了重建点也算）。stop：不该再付费，剩下的级别留给请求组装时的免费收缩。
 */
async function compactStoredHistory(
  ctx: ContextAssemblyCtx,
  input: { decision: CompressionDecision; overflowed: boolean; preserveCount: number; keepRecentWhole: boolean },
): Promise<'summarized' | 'unchanged' | 'stop'> {
  const { decision, overflowed, preserveCount } = input;
  const compressorConfig = ctx.runtime.autoCompressor.getConfig();
  const contextWindow = resolveContextWindow(ctx.runtime.modelConfig.model, ctx.runtime.modelConfig.provider);
  const maxOutputTokens = resolveModelMaxOutputTokens(ctx.runtime.modelConfig.model, ctx.runtime.modelConfig.provider);
  const health = getContextHealthService().get(ctx.runtime.sessionId);
  const currentTokens = countStoredTokens(ctx);

  // Item2 卡死护栏：连续付费摘要都压不下落库历史，就不再付费（检查点子代理同样付费），
  // 下一次请求只走免费的收缩阶梯。provider 确认溢出后的每一级重试也一样。
  if (ctx.compressionRecovery._consecutiveCompacts >= ctx.runtime.MAX_CONSECUTIVE_COMPACTS) return 'stop';

  // 收缩级别承诺原样保留最近 N 条。更早的部分凑不成一段时不动落库历史，也不付费，只走投影收缩。
  const protectedFromIndex = input.keepRecentWhole
    ? keepToolPairsTogether(ctx.runtime.messages, recentMessagesStart(ctx.runtime.messages, preserveCount))
    : undefined;
  if (protectedFromIndex !== undefined && protectedFromIndex < 2) {
    emitContextCompressionSignal(ctx, {
      kind: 'skip',
      code: 'no-safe-compaction-span',
      surface: 'health',
      retryable: false,
      tokensBefore: currentTokens,
      messagesCount: ctx.runtime.messages.length,
    });
    return 'unchanged';
  }

  logger.info(`[AgentLoop] Context pressure (${decision.trigger}): ${decision.reason} — triggering ${decision.action}`);

  // Emit context_compacting event (Claude Code style) — 现在所有触发路径统一发，
  // 不再只有 token-threshold 路径发。
  const compactionStartTime = Date.now();
  ctx.runtime.onEvent({
    type: 'context_compacting',
    data: {
      tokensBefore: currentTokens,
      messagesCount: ctx.runtime.messages.length,
    },
  } as AgentEvent);

  if (decision.action === 'checkpoint-rebuild') {
    const writerService = getCheckpointWriterService();
    writerService.trigger({
      sessionId: ctx.runtime.sessionId,
      workingDirectory: ctx.runtime.workingDirectory,
      messages: ctx.runtime.messages,
      reason: 'pressure',
      rootDir: ctx.runtime.checkpointRootDir,
    });
    // 短等本轮 checkpoint 写完再插重建边界（audit C-H3）：不等会读到上一版
    // stale checkpoint；但 writer 是真 LLM 子代理，前台只等短窗口，超时则
    // fail-closed 落回 summary 压缩，后台 writer 继续完成供下一轮使用。
    const writerIdle = await writerService.waitForIdle(
      ctx.runtime.sessionId,
      CHECKPOINT_WRITER.REBUILD_FOREGROUND_WAIT_TIMEOUT_MS,
    );
    const writerResult = writerService.getLastResult(ctx.runtime.sessionId);
    // fail-closed（audit FAIL-2）：必须有明确成功记录才放行；undefined（无记录/
    // runner 异常 resolve）一律视为失败，避免读到上一版 stale checkpoint
    if (!writerIdle || !writerResult?.success) {
      logger.warn('[AgentLoop] Checkpoint write incomplete or failed; skipping rebuild boundary', {
        sessionId: ctx.runtime.sessionId,
        writerIdle,
        writerError: writerResult?.error,
      });
      emitContextCompressionSignal(ctx, {
        kind: 'downgrade',
        code: 'checkpoint-rebuild-fallback',
        surface: 'health',
        retryable: true,
        fromStrategy: 'checkpoint-rebuild',
        toStrategy: 'summary',
      });
    } else {
      const boundary = await tryInsertCheckpointRebuildBoundary(ctx.runtime, { protectedFromIndex });
      if (boundary.inserted) {
        persistRuntimeState(ctx.runtime, { compressionState: true, persistentSystemContext: false });
        logger.info('[AgentLoop] Checkpoint rebuild boundary inserted before pure compaction', {
          sessionId: ctx.runtime.sessionId,
          compactedMessageCount: boundary.compactedMessageCount,
          boundaryMessageId: boundary.boundaryMessageId,
        });
        emitContextCompressionSignal(ctx, {
          kind: 'success',
          code: 'compaction-succeeded',
          surface: 'health',
          retryable: false,
          tokensBefore: currentTokens,
          messagesCount: ctx.runtime.messages.length,
        });
        getToolSearchService().evictIdleDeferredToolsAtCompactionBoundary(
          DEFERRED_TOOL_LOADING.IDLE_ROUNDS_BEFORE_EVICTION,
          ctx.runtime.sessionId,
        );
        return 'unchanged';
      }
      logger.warn('[AgentLoop] Checkpoint rebuild boundary unavailable, falling back to summary compaction', {
        sessionId: ctx.runtime.sessionId,
        reason: boundary.reason,
      });
      emitContextCompressionSignal(ctx, {
        kind: 'downgrade',
        code: 'checkpoint-rebuild-fallback',
        surface: 'health',
        retryable: true,
        fromStrategy: 'checkpoint-rebuild',
        toStrategy: 'summary',
      });
    }
  }

  // WP2-3 摘要失败冷却：冷却期内跳过付费 AI 摘要（确定性压缩层不受影响），
  // 避免连续失败反复烧 token。provider 已确认溢出时放行：这一轮不压，下一轮必然再撞墙。
  if (
    !overflowed
    && Date.now() < ctx.compressionRecovery._summaryCooldownUntil
  ) {
    logger.warn(
      `[AgentLoop] Summary compaction in failure cooldown until ${new Date(ctx.compressionRecovery._summaryCooldownUntil).toISOString()} — skipping paid summary`,
    );
    emitContextCompressionSignal(ctx, {
      kind: 'cooldown',
      code: 'summary-cooldown',
      surface: 'health',
      retryable: true,
      cooldownUntil: ctx.compressionRecovery._summaryCooldownUntil,
    });
    ctx.compressionRecovery.contextShrinkTarget = undefined;
    return 'stop';
  }

  const interventions = getContextInterventionState().getEffectiveSnapshot(
    ctx.runtime.sessionId,
    ctx.runtime.agentId,
  );
  const compactionResult = await compactMessagesWithSummary({
    sessionId: ctx.runtime.sessionId,
    source: 'auto_threshold',
    messages: redactExcludedMessagesForCompaction(ctx.runtime.messages, interventions),
    preserveRecentCount: preserveCount,
    protectedFromIndex,
    systemPrompt: ctx.runtime.systemPrompt,
    modelConfig: ctx.runtime.modelConfig,
    hookManager: ctx.runtime.hookManager,
    usagePercent: health?.usagePercent,
    archivedToolResults: getArchivedToolResults(ctx.runtime.contextHealth.compressionState),
  });

  // WP2-3 失败冷却记账：校验不过算失败（质量问题），净节省闸拒绝不算（经济学决策）。
  const summaryFailed = compactionResult.validation?.ok === false;
  if (summaryFailed) {
    emitContextCompressionSignal(ctx, {
      kind: 'failure',
      code: 'summary-validation-failed',
      surface: 'conversation',
      retryable: true,
      tokensBefore: currentTokens,
      messagesCount: ctx.runtime.messages.length,
    });
  } else if (!compactionResult.success && compactionResult.reason === 'net_savings_below_threshold') {
    emitContextCompressionSignal(ctx, {
      kind: 'skip',
      code: 'lossless-budget-skip',
      surface: 'health',
      retryable: true,
      tokensBefore: currentTokens,
      messagesCount: ctx.runtime.messages.length,
    });
  } else if (!compactionResult.success && compactionResult.reason === 'no_safe_compaction_span') {
    emitContextCompressionSignal(ctx, {
      kind: 'skip',
      code: 'no-safe-compaction-span',
      surface: 'health',
      retryable: false,
      tokensBefore: currentTokens,
      messagesCount: ctx.runtime.messages.length,
    });
  } else if (!compactionResult.success) {
    // Keep every future compaction-service rejection observable without
    // turning each newly added reason into another fragile branch here.
    emitContextCompressionSignal(ctx, {
      kind: 'skip',
      code: 'compaction-rejected',
      surface: 'health',
      retryable: false,
      tokensBefore: currentTokens,
      messagesCount: ctx.runtime.messages.length,
    });
  }
  const failureState = nextSummaryFailureState({
    streak: ctx.compressionRecovery._summaryFailureStreak,
    failed: summaryFailed,
    now: Date.now(),
  });
  ctx.compressionRecovery._summaryFailureStreak = failureState.streak;
  ctx.compressionRecovery._summaryCooldownUntil = failureState.cooldownUntil;
  if (failureState.cooldownUntil > 0) {
    logger.warn(
      `[AgentLoop] ${failureState.streak} consecutive summary validation failures — entering cooldown for ${COMPACTION_ECONOMICS.FAILURE_COOLDOWN_MS / 60000} min`,
    );
  }

  if (!compactionResult.success || !compactionResult.block) {
    // 摘要调用已经花了钱却没用上，同一次检查里不再为更紧的级别付费。
    return summaryFailed || (compactionResult.netSavings?.callCostTokens ?? 0) > 0 ? 'stop' : 'unchanged';
  }
  const { block } = compactionResult;
  ctx.runtime.autoCompressor.recordCompaction(block.compactedTokenCount, 'ai_summary');

  await commitCompactionBlock(ctx, block, preserveCount, {
    currentTokens,
    compactionStartTime,
    emitCompacted: true,
    survivorReason: `Compaction block inserted after ${decision.trigger} compaction`,
  });
  getToolSearchService().evictIdleDeferredToolsAtCompactionBoundary(
    DEFERRED_TOOL_LOADING.IDLE_ROUNDS_BEFORE_EVICTION,
    ctx.runtime.sessionId,
  );
  emitContextCompressionSignal(ctx, {
    kind: 'success',
    code: 'compaction-succeeded',
    surface: 'health',
    retryable: false,
    tokensBefore: currentTokens,
    messagesCount: ctx.runtime.messages.length,
  });

  // Item2 卡死护栏：落库历史按触发口径（绝对阈值 OR 百分比 warning）仍超标 → 连续计数；
  // 达上限后不再付费摘要，避免每轮无谓地烧 token，剩下的级别只走免费收缩。
  // 暂停与提示要等阶梯也压不下去才发生（projectContextRecovery）。
  const storedTokens = countStoredTokens(ctx);
  const guard = nextCompactionGuardState(
    ctx.compressionRecovery._consecutiveCompacts,
    ctx.runtime.MAX_CONSECUTIVE_COMPACTS,
    ctx.runtime.autoCompressor.shouldTriggerByTokens(storedTokens, contextWindow, maxOutputTokens)
      || (health?.maxTokens ? storedTokens / health.maxTokens : 0) >= compressorConfig.warningThreshold,
  );
  ctx.compressionRecovery._consecutiveCompacts = guard.consecutive;
  if (guard.shouldPause) {
    logger.warn(
      `[AgentLoop] ${guard.consecutive} consecutive compactions still over threshold — no more paid summaries, free shrink levels only`,
    );
  }
  return 'summarized';
}
