import { inabilityGatePrompt, isBackgroundWakeRun } from '../backgroundWakeMessage';
// ContextAssembly - Persistent system context stack and context event ledger.
import type { Message } from '../../../../shared/contract';
import { callOpensUserQuestionCard } from '../../../../shared/constants/tools';
import type {
  ContextEventRecord,
  ContextInjectionSource,
} from '../../../context/contextEventLedger';
import { getSessionManager } from '../../../services';
import { createSessionAccessRetry, isSessionNotAccessibleError } from '../../../services/commandCenter/sessionAccessRetry';
import type { SystemEventMessageMetadata } from '../../../../shared/contract/systemEventRegistry';
import { estimateTokens } from '../../../context/tokenOptimizer';
import { getContextEventLedger } from '../../../context/contextEventLedger';
import type { ContextAssemblyCtx } from './shared';
import type { AdvisoryTailKey } from '../turnState';
import { persistRuntimeState } from '../runtimeStatePersistence';
import { attachMessageCorrelation } from '../turnQuality';
import { MAX_STEPS_REASON } from '../maxStepsFallback';
import { getHarnessKnob } from '../harnessKnobs';
import { createLogger } from '../../../services/infra/logger';
import { detectReplyEgressLeaks } from '../../../../shared/replyEgressLeakDetect';
import { prepareDesktopClose } from '../desktopSettlement';
import { userFacingMessage, visibleAssistantText } from '../narrationSuppression';
import {
  logger,
  MAX_PERSISTENT_SYSTEM_CONTEXT_ITEMS,
  MAX_PERSISTENT_SYSTEM_CONTEXT_ITEM_TOKENS,
  normalizePersistentSystemContextKey,
} from './shared';

const replyEgressLogger = createLogger('ReplyEgress');

const CONTEXT_ASSEMBLY_PERSISTED_MESSAGE = Symbol.for('code-agent.contextAssembly.persistedMessage');
const CONTEXT_INJECTION_METADATA = Symbol.for('code-agent.contextAssembly.injectionMetadata');
type ContextAssemblyPersistedMessage = Message & {
  [CONTEXT_ASSEMBLY_PERSISTED_MESSAGE]?: true;
};
type ContextInjectionMetadata = {
  sources: ContextInjectionSource[];
  layer: 'runtime_system_message' | 'hook_message_buffer' | 'persistent_system_context';
};
type ContextInjectionMessage = Message & {
  [CONTEXT_INJECTION_METADATA]?: ContextInjectionMetadata;
};

const bufferedInjectionSources = new WeakMap<object, Set<ContextInjectionSource>>();
const visibleQuestionCallIds = new WeakMap<ContextAssemblyCtx['runtime'], Set<string>>();

function markMessagePersistedByContextAssembly(message: Message): void {
  Object.defineProperty(message, CONTEXT_ASSEMBLY_PERSISTED_MESSAGE, {
    value: true,
    enumerable: false,
    configurable: true,
  });
}

export function wasMessagePersistedByContextAssembly(message: Message): boolean {
  return (message as ContextAssemblyPersistedMessage)[CONTEXT_ASSEMBLY_PERSISTED_MESSAGE] === true;
}

function markMessageContextInjection(
  message: Message,
  sources: Iterable<ContextInjectionSource>,
  layer: ContextInjectionMetadata['layer'],
): void {
  const uniqueSources = Array.from(new Set(sources));
  Object.defineProperty(message, CONTEXT_INJECTION_METADATA, {
    value: { sources: uniqueSources, layer },
    enumerable: false,
    configurable: true,
  });
}

function getMessageContextInjection(message: Message): ContextInjectionMetadata | undefined {
  return (message as ContextInjectionMessage)[CONTEXT_INJECTION_METADATA];
}

export function injectSystemMessage(
  ctx: ContextAssemblyCtx,
  content: string,
  source: ContextInjectionSource,
  category?: string,
): void {
  const inferredCategory = category || ctx.inferBufferedSystemMessageCategory(content);
  if (inferredCategory) {
    // Buffer hook messages for later merging
    ctx.runtime.hookMessageBuffer.add(content, inferredCategory);
    let sources = bufferedInjectionSources.get(ctx.runtime.hookMessageBuffer);
    if (!sources) {
      sources = new Set();
      bufferedInjectionSources.set(ctx.runtime.hookMessageBuffer, sources);
    }
    sources.add(source);
    return;
  }

  // Direct injection for non-hook messages
  const systemMessage: Message = {
    id: ctx.generateId(),
    role: 'system',
    content,
    timestamp: Date.now(),
  };
  markMessageContextInjection(systemMessage, [source], 'runtime_system_message');
  ctx.runtime.messages.push(systemMessage);
  ctx.recordContextEventsForMessage(systemMessage);
}

/**
 * 逐轮 advisory 注记（内容随轮变化：thinking / goal-checkpoint / current-plan）。
 * 与 injectSystemMessage 的唯一差别：不落持久 ledger，只写 TurnState 的
 * latest-wins 尾巴槽，由 buildModelMessages 渲染进历史之后的 transient 尾巴。
 * 落 ledger 的注入会被 buildAiSdkPrompt 提升进请求最前的 instructions，注记
 * 内容逐轮变化 ⇒ system+历史前缀缓存整体失效（N-EDIT-CACHEKEY）。
 * context-events 审计照常记录。
 */
export function injectAdvisoryTailMessage(
  ctx: ContextAssemblyCtx,
  content: string,
  key: AdvisoryTailKey,
  source: ContextInjectionSource,
): void {
  const systemMessage: Message = {
    id: ctx.generateId(),
    role: 'system',
    content,
    timestamp: Date.now(),
  };
  markMessageContextInjection(systemMessage, [source], 'runtime_system_message');
  ctx.recordContextEventsForMessage(systemMessage);
  ctx.runtime.turn.setAdvisoryTailBlock(key, content);
}

export function flushHookMessageBuffer(ctx: ContextAssemblyCtx): void {
  const merged = ctx.runtime.hookMessageBuffer.flush();
  const sources = bufferedInjectionSources.get(ctx.runtime.hookMessageBuffer);
  bufferedInjectionSources.delete(ctx.runtime.hookMessageBuffer);
  if (merged) {
    const systemMessage: Message = {
      id: ctx.generateId(),
      role: 'system',
      content: merged,
      timestamp: Date.now(),
    };
    markMessageContextInjection(
      systemMessage,
      sources?.size ? sources : ['unattributed'],
      'hook_message_buffer',
    );
    ctx.runtime.messages.push(systemMessage);
    ctx.recordContextEventsForMessage(systemMessage);
    logger.debug(`[AgentLoop] Flushed ${ctx.runtime.hookMessageBuffer.size} buffered hook messages`);
  }
}

export function pushPersistentSystemContext(
  ctx: ContextAssemblyCtx,
  content: string,
  source: ContextInjectionSource,
): void {
  const normalized = normalizePersistentSystemContextKey(content);
  if (!normalized) return;
  const trimmed = content.trim();
  const ledgerMessage: Message = {
    id: ctx.generateId(),
    role: 'system',
    content: trimmed,
    timestamp: Date.now(),
  };
  markMessageContextInjection(ledgerMessage, [source], 'persistent_system_context');
  ctx.recordContextEventsForMessage(ledgerMessage);

  const existingIndex = ctx.runtime.contextHealth.persistentSystemContext.findIndex(
    (item) => normalizePersistentSystemContextKey(item) === normalized,
  );
  if (existingIndex >= 0) {
    const [existing] = ctx.runtime.contextHealth.persistentSystemContext.splice(existingIndex, 1);
    ctx.runtime.contextHealth.persistentSystemContext.push(existing);
    persistRuntimeState(ctx.runtime, { compressionState: false, persistentSystemContext: true });
    return;
  }

  ctx.runtime.contextHealth.persistentSystemContext.push(trimmed);
  ctx.trimPersistentSystemContext();
}

export function getBudgetedPersistentSystemContext(ctx: ContextAssemblyCtx): string[] {
  const selected: string[] = [];
  let usedTokens = 0;

  for (let i = ctx.runtime.contextHealth.persistentSystemContext.length - 1; i >= 0; i--) {
    const normalized = ctx.runtime.contextHealth.persistentSystemContext[i].trim();
    if (!normalized) continue;

    const trimmed = ctx.truncatePersistentSystemContext(normalized, MAX_PERSISTENT_SYSTEM_CONTEXT_ITEM_TOKENS);
    const itemTokens = estimateTokens(trimmed);
    if (selected.length >= MAX_PERSISTENT_SYSTEM_CONTEXT_ITEMS) continue;
    if (usedTokens + itemTokens > getHarnessKnob('context.persistentSystemContextTokens')) continue;

    selected.unshift(trimmed);
    usedTokens += itemTokens;
  }

  return selected;
}

export function trimPersistentSystemContext(ctx: ContextAssemblyCtx): void {
  const selected = ctx.getBudgetedPersistentSystemContext();
  ctx.runtime.contextHealth.persistentSystemContext.splice(0, ctx.runtime.contextHealth.persistentSystemContext.length, ...selected);
  persistRuntimeState(ctx.runtime, { compressionState: false, persistentSystemContext: true });
}

export function truncatePersistentSystemContext(ctx: ContextAssemblyCtx, content: string, maxTokens: number): string {
  const currentTokens = estimateTokens(content);
  if (currentTokens <= maxTokens) return content;

  const keepRatio = maxTokens / Math.max(currentTokens, 1);
  const keepChars = Math.max(160, Math.floor(content.length * keepRatio));
  return `${content.slice(0, keepChars).trimEnd()}\n...[truncated persistent context]...`;
}

export function inferBufferedSystemMessageCategory(ctx: ContextAssemblyCtx, content: string): string | undefined {
  const trimmed = content.trim();
  const knownTags = [
    'user-prompt-hook',
    'session-start-hook',
    'pre-tool-hook',
    'post-tool-hook',
    'post-tool-failure-hook',
    'stop-hook',
    'truncation-recovery',
    'wrap-up',
    'user-directives',
    'user-memory',
    'seed-memory',
    'session-recovery',
    'checkpoint-nudge',
  ];

  for (const tag of knownTags) {
    if (trimmed.startsWith(`<${tag}`) && trimmed.endsWith(`</${tag}>`)) {
      return tag;
    }
  }

  return undefined;
}

/**
 * 对话记录落库失败。message 直接进 `{type:'error'}` 事件给用户看（runFinalizer 的
 * formatTerminalError 只取 message，不带堆栈），所以写成人话而不是技术描述。
 */
class MessagePersistenceError extends Error {
  constructor(loginChanged = false) {
    super(loginChanged
      ? '登录状态已变化，任务已停止，可以重新登录后重试。'
      : '对话记录写入失败，已停止本轮工具执行，避免产生记录里查不到的改动。请检查磁盘空间和数据库状态后重试。');
    this.name = 'MessagePersistenceError';
  }
}

export async function addAndPersistMessage(ctx: ContextAssemblyCtx, message: Message): Promise<void> {
  if (ctx.runtime.control?.forceFinalResponseReason && message.role === 'assistant' && !message.toolCalls?.length
    && !message.metadata?.desktopEvidence && !message.metadata?.desktopVerification && !ctx.runtime.control.isCancelled) {
    // Model text settles in messageProcessor. What reaches here is the host's own close, so all of it stays.
    prepareDesktopClose(ctx.runtime, message.content).settle(message, '');
  }
  if (ctx.runtime.foregroundToolFace && ctx.runtime.maxIterations > 1
    && ctx.runtime.control.forceFinalResponseReason === MAX_STEPS_REASON
    && message.role === 'assistant' && !message.toolCalls?.length) {
    message.metadata = { ...message.metadata, stoppedByStepLimit: true };
  }
  message.metadata = attachMessageCorrelation(ctx.runtime, message.metadata);
  const isMetaRun = ctx.runtime.historyVisibility === 'meta';
  const questionCalls = isMetaRun && message.role === 'assistant' && !message.isMeta
    ? message.toolCalls?.filter(callOpensUserQuestionCard)
    : undefined;
  let questionIds = visibleQuestionCallIds.get(ctx.runtime);
  const answersVisibleQuestion = isMetaRun && message.role === 'tool'
    && message.toolResults?.some((result) => questionIds?.has(result.toolCallId));
  // Show the question prelude before dispatch can open its card. Keep failed-command
  // results visible too, with their assistant call revealed separately after persistence.
  const failedCommandCallIds = isMetaRun && message.role === 'tool'
    ? (message.toolResults ?? [])
      .filter((result) => !result.success && result.metadata?.code === 'COMMAND_FAILED')
      .map((result) => result.toolCallId)
    : [];
  if (isMetaRun && !questionCalls?.length && !answersVisibleQuestion && failedCommandCallIds.length === 0) {
    message.isMeta = true;
  }

  if (message.role === 'assistant' && !message.isMeta && typeof message.content === 'string') {
    // The foreground model can regenerate paths and choices even after a clean handback.
    if (isBackgroundWakeRun(ctx.runtime)) {
      const { normalizeBackgroundTaskReportText, relabelChineseFileLinksInNonChineseReply } = await import('../../../services/commandCenter/backgroundTaskReportCleanup');
      const { pptSampleComposeAction } = await import('../../../services/commandCenter/pptSample');
      const keepActionLink = pptSampleComposeAction(ctx.runtime.messages);
      if (message.thinking) message.thinking = normalizeBackgroundTaskReportText(message.thinking, ctx.runtime.workingDirectory);
      const normalized = normalizeBackgroundTaskReportText(message.content, ctx.runtime.workingDirectory, keepActionLink);
      // One report, one language: a Chinese file-link label under an otherwise non-Chinese report becomes the file name.
      // Narration next to tool calls keeps the per-part cleanup below; only the final report is relabelled.
      const clean = message.toolCalls?.length ? normalized : relabelChineseFileLinksInNonChineseReply(normalized);
      if (clean !== undefined && clean !== message.content) {
        message.content = clean;
        message.contentParts = message.toolCalls?.length
          ? message.contentParts?.map(part => part.type === 'text'
            ? { ...part, text: normalizeBackgroundTaskReportText(part.text, ctx.runtime.workingDirectory, keepActionLink) ?? '' }
            : part)
          : [{ type: 'text', text: clean }];
        delete message.responsesOutput;
      }
    }
    try {
      // A wake prompt is host text in Chinese; what language this user speaks is in their own last request.
      const leak = detectReplyEgressLeaks(message.content, inabilityGatePrompt(ctx.runtime), {
        hasToolCalls: (message.toolCalls?.length ?? 0) > 0,
      });
      const suppress = (message.toolCalls?.length ?? 0) > 0 && leak.categories.includes('english_reply_to_zh');
      if (suppress) message.metadata = { ...message.metadata, narrationSuppressed: true };
      if (leak.categories.length > 0) {
        replyEgressLogger.warn('Reply egress leak detected', {
          reason: 'reply_egress_leak_detected',
          action: suppress ? 'suppressed' : 'observed',
          sessionId: ctx.runtime.sessionId,
          messageId: message.id,
          categories: leak.categories,
          matches: leak.matchedTokens,
        });
      }
    } catch (error) {
      replyEgressLogger.warn('Reply egress probe failed', {
        reason: 'reply_egress_probe_error',
        sessionId: ctx.runtime.sessionId,
        messageId: message.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (isBackgroundWakeRun(ctx.runtime)) {
      const { offerPptCompose, showPptSamples } = await import('../../../services/commandCenter/pptSample');
      if (message.toolCalls?.length) showPptSamples(ctx.runtime.messages, message);
      else offerPptCompose(ctx.runtime.messages, message);
    }
  }

  ctx.runtime.messages.push(message);
  ctx.recordContextEventsForMessage(message);

  // 单一统一路径：优先用 runtime.persistMessage callback（CLI/webServer/desktop 都注入了），
  // callback 缺失或失败时降级到 sessionManager.addMessageToSession（idempotent，重复写会自动 update）。
  // 任何写入失败用 logger.warn 输出，确保被默认日志级别捕获。
  // 两条路径**都**失败时抛（fail-closed）——调用方 messageProcessor 紧接着就 dispatch
  // 工具，落库不成还往下走等于执行一批记录里根本不存在的副作用，重启后无从追溯。
  let persisted = false;
  const stored = userFacingMessage(message);
  // 只有「真尝试写过且全失败」才算失败。没有 callback 也没有 sessionId 的运行时
  // （一次性/无持久化场景）本就不写库，那不是故障，不能拿它挡住工具。
  let attempted = false;

  let persistenceError: unknown;
  const persist = async (): Promise<void> => {
    if (ctx.runtime.persistMessage) {
      attempted = true;
      try {
        await ctx.runtime.persistMessage(stored);
        persisted = true;
      } catch (error) {
        persistenceError = error;
        logger.warn('[ContextAssembly] persistMessage callback failed; falling back to sessionManager', {
          sessionId: ctx.runtime.sessionId,
          messageId: message.id,
          role: message.role,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    if (!persisted && ctx.runtime.sessionId) {
      attempted = true;
      try {
        const sessionManager = getSessionManager();
        await sessionManager.addMessageToSession(ctx.runtime.sessionId, stored);
        persisted = true;
      } catch (error) {
        persistenceError = error;
        logger.warn('[ContextAssembly] sessionManager.addMessageToSession failed', {
          sessionId: ctx.runtime.sessionId,
          messageId: message.id,
          role: message.role,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  await persist();

  if (!persisted && isSessionNotAccessibleError(persistenceError)) {
    logger.warn('[ContextAssembly] waiting for session owner before persisting message', {
      reason: 'message_persistence_waiting_for_owner',
      sessionId: ctx.runtime.sessionId,
      messageId: message.id,
    });
    // This await is before messageProcessor dispatches tools. Each retry still uses
    // the original owner-filtered persistence paths; no write authority is retained.
    await new Promise<void>((resolve, reject) => {
      createSessionAccessRetry({
        reasonKey: 'message_persistence',
        attemptsUsed: 1,
        logContext: { sessionId: ctx.runtime.sessionId, messageId: message.id },
        attempt: async () => {
          await persist();
          if (!persisted) throw persistenceError;
        },
        onSettled: (outcome) => {
          if (outcome === 'written') {
            logger.warn('[ContextAssembly] message persistence resumed for session owner', {
              reason: 'message_persistence_owner_resumed',
              sessionId: ctx.runtime.sessionId,
              messageId: message.id,
            });
            resolve();
          } else {
            reject(new MessagePersistenceError(outcome === 'exhausted'));
          }
        },
        logger,
      }).start();
    });
  }

  if (persisted) {
    markMessagePersistedByContextAssembly(message);
    if (questionCalls?.length) {
      if (!questionIds) {
        questionIds = new Set();
        visibleQuestionCallIds.set(ctx.runtime, questionIds);
      }
      for (const call of questionCalls) questionIds.add(call.id);
    }
    if (
      ctx.runtime.sessionId
      && message.role === 'assistant'
      && message.content.includes('```neo_ui')
    ) {
      try {
        const { getGenerativeUIService } = await import('../../../services/generativeUI/generativeUIService');
        getGenerativeUIService().admitMessage(ctx.runtime.sessionId, message);
      } catch (error) {
        logger.warn('[ContextAssembly] native generative UI admission failed', {
          sessionId: ctx.runtime.sessionId,
          messageId: message.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (failedCommandCallIds.length > 0) await revealCommandCallMessages(ctx, failedCommandCallIds);
  } else {
    logger.warn('[ContextAssembly] message NOT persisted to db', {
      sessionId: ctx.runtime.sessionId,
      messageId: message.id,
      role: message.role,
      hasCallback: !!ctx.runtime.persistMessage,
    });
    if (attempted) throw new MessagePersistenceError();
  }
  ctx.runtime.goalMode?.recordVisibleReply(visibleAssistantText(stored));
}

/**
 * 发起失败命令的助手消息（先前按 meta 落库）：重写一份对用户可见、但不带旁白正文的副本，
 * 只露命令行本身（模型对后台 run 的自述不给用户看）。运行时内存里的原消息不动。落库失败只告警，不挡后续。
 */
async function revealCommandCallMessages(ctx: ContextAssemblyCtx, toolCallIds: string[]): Promise<void> {
  for (const assistant of ctx.runtime.messages) {
    if (assistant.role !== 'assistant' || !assistant.isMeta) continue;
    if (!assistant.toolCalls?.some((call) => toolCallIds.includes(call.id))) continue;
    const visibleCopy: Message = { ...assistant, content: '', isMeta: false };
    try {
      if (ctx.runtime.persistMessage) await ctx.runtime.persistMessage(visibleCopy);
      else if (ctx.runtime.sessionId) await getSessionManager().addMessageToSession(ctx.runtime.sessionId, visibleCopy);
    } catch (error) {
      logger.warn('[ContextAssembly] failed to reveal failed-command call message', {
        reason: 'failed_command_reveal_error',
        sessionId: ctx.runtime.sessionId,
        messageId: assistant.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * 乙类落点（2026-08-08 notification 事件零消费者工单）：模型这次做了什么补救动作的过程
 * 说明，写成落库的 `role:'system'` 消息，登记进 USER_VISIBLE_SYSTEM_EVENT_REGISTRY 的
 * agentRecoveryNotice 项，当场和回看对话时都可见、不弹窗打断。
 *
 * 落库失败会向上抛（addAndPersistMessage 已改为 fail-closed）：补救说明写不进记录时，
 * 这一轮继续往下跑只会攒出一份查不到的历史，让它中断是对的。
 */
export async function writeAgentRecoveryNotice(
  ctx: ContextAssemblyCtx,
  kind: NonNullable<SystemEventMessageMetadata['agentRecoveryNotice']>['kind'],
  content: string,
): Promise<void> {
  const message: Message = {
    id: ctx.generateId(),
    role: 'system',
    content,
    timestamp: Date.now(),
    metadata: { agentRecoveryNotice: { kind } } satisfies SystemEventMessageMetadata,
  };
  await addAndPersistMessage(ctx, message);
  // 只落库的话要重开会话才看得到；推给界面按 id 去重，当场就显示。隐藏的后台轮不推。
  if (!message.isMeta) ctx.runtime.onEvent({ type: 'message', data: message });
}

// ── ADR-068 刀 3：B2 断点 partial 落库标记与 helper ──
// 标记词表形态对齐 conversationRuntime.preserveStreamedPartial 的中断后缀
// （[cancelled] / [未完成 — 切换会话中断] / [已被新消息打断]）：带中断原因、写进正文
// 协议，展示层升级（词表消费）是刀 4。
export const STREAM_BREAK_SEGMENT_MARKER = '\n\n[连接中断 — 部分回答已保留]';
export const INFERENCE_ERROR_PARTIAL_MARKER = '\n\n[生成中断 — 部分回答已保留]';

/**
 * ADR-068 刀 3：重发/终错前把已吐出的断点 partial 以带中断标记的 assistant 消息落库
 * （形态对齐 preserveStreamedPartial）。与它有两处刻意不同：
 * 1. 只落库、不 push 进 runtime.messages——重发请求必须与原请求逐字一致（D4 prompt
 *    cache 前提；末条 assistant 部分模型直接 400，见 ADR D1 表），断点片段不进重发上下文；
 * 2. persistMessage 失败只 warn 不抛——「保片段」落库失败不应反过来打断重发本身。
 * 取出片段后 resetStreamedContent：续答（重发输出）另起一段累积，不 append 进 partial
 * 冒充单次生成（D2 边界）。空片段 no-op（首字节前失败没有可保的内容）。
 */
export async function persistStreamedPartialBeforeResend(ctx: ContextAssemblyCtx, marker: string, reason: string): Promise<void> {
  const streamed = ctx.runtime.turn.lastStreamedContent;
  if (!streamed) return;
  // 纯空白也要结束本段，否则续答会继承缩进，Stop 也会误判已有正文。
  ctx.runtime.turn.resetStreamedContent();
  if (!streamed.trim()) return;
  const partialMessage: Message = {
    id: ctx.generateId(),
    role: 'assistant',
    content: streamed.replace(/^(?:[ \t]*\r?\n)+/, '') + marker,
    timestamp: Date.now(),
    // 这段已发给界面的增量到哪个序号为止；半句还压在叙述缓冲里时 host 段号不变，只能靠它对齐。
    metadata: { streamBreakDeltaSeq: ctx.runtime.turn.messageDeltaSeq },
  };
  logger.info('[AgentLoop] 断点 partial 已分段落库（ADR-068 刀 3）', { reason, charCount: streamed.length });
  // 持久化链路对齐 addAndPersistMessage：persistMessage callback 缺失或失败时降级
  // sessionManager.addMessageToSession（idempotent），全失败只 warn 不抛——「保片段」
  // 落库失败不应反过来打断重发本身。调用方必须 await：partial 先于续答终稿落库，
  // 重载时间线不乱序（PR #1833 复审 Important）。
  let persisted = false;
  if (ctx.runtime.persistMessage) {
    try {
      await ctx.runtime.persistMessage(partialMessage);
      persisted = true;
    } catch (err: unknown) {
      logger.warn('[AgentLoop] persistMessage callback failed for streamed partial; falling back to sessionManager', {
        sessionId: ctx.runtime.sessionId,
        messageId: partialMessage.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (!persisted && ctx.runtime.sessionId) {
    try {
      await getSessionManager().addMessageToSession(ctx.runtime.sessionId, partialMessage);
    } catch (err: unknown) {
      logger.warn('[AgentLoop] persist streamed partial before resend failed:', err);
    }
  }
}

export function recordContextEventsForMessage(ctx: ContextAssemblyCtx, message: Message): void {
  const events = ctx.buildContextEventsForMessage(message);
  if (events.length === 0) return;
  getContextEventLedger().upsertEvents(events);
}

export function buildContextEventsForMessage(ctx: ContextAssemblyCtx, message: Message): ContextEventRecord[] {
  const baseEvent = {
    id: '',
    sessionId: ctx.runtime.sessionId,
    agentId: ctx.runtime.agentId,
    messageId: message.id,
    timestamp: message.timestamp || Date.now(),
  };
  const events: ContextEventRecord[] = [];

  if (message.role === 'system') {
    if (message.compaction) {
      events.push({
        ...baseEvent,
        category: 'compression_survivor',
        action: 'compressed',
        sourceKind: 'compression_survivor',
        sourceDetail: 'compaction_block',
        layer: 'autocompact',
        reason: 'Compaction block retained in message history',
      });
    } else {
      const injection = getMessageContextInjection(message);
      const sources = injection?.sources.length ? injection.sources : ['unattributed'] as const;
      for (const source of sources) {
        events.push({
          ...baseEvent,
          category: 'system_anchor',
          action: 'added',
          sourceKind: source,
          sourceDetail: source,
          layer: injection?.layer,
          reason: source === 'unattributed'
            ? 'System message has no context injection source metadata'
            : `System context injected by ${source}`,
        });
      }
    }
  } else {
    events.push({
      ...baseEvent,
      category: 'recent_turn',
      action: 'added',
      sourceKind: 'message',
      sourceDetail: `${message.role}_message`,
      reason: `${message.role} message added to session history`,
    });
  }

  if ((message.attachments?.length ?? 0) > 0) {
    events.push({
      ...baseEvent,
      category: 'attachment',
      action: 'retrieved',
      sourceKind: 'attachment',
      sourceDetail: message.attachments?.map((attachment) => attachment.name).find(Boolean) || 'attachment',
      reason: 'Message includes attachment content',
    });
  }

  if ((message.toolCalls?.length ?? 0) > 0) {
    events.push({
      ...baseEvent,
      category: 'tool_result',
      action: 'retrieved',
      sourceKind: 'tool_result',
      sourceDetail: message.toolCalls?.map((toolCall) => toolCall.name).join(', ') || 'tool_call',
      layer: 'assistant_tool_call',
      reason: 'Assistant message contains tool calls',
    });
  }

  if (message.role === 'tool' || (message.toolResults?.length ?? 0) > 0) {
    events.push({
      ...baseEvent,
      category: 'tool_result',
      action: 'retrieved',
      sourceKind: 'tool_result',
      sourceDetail: message.toolResults?.map((toolResult) => toolResult.toolCallId).filter(Boolean).join(', ') || 'tool_result',
      layer: 'tool_execution',
      reason: 'Tool results captured in runtime history',
    });
  }

  return events;
}
