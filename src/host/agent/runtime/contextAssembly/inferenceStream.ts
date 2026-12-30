import { pointingContinuation } from '../delegatedPointingProgress';
import { isUserRequest } from '../../../model/userRequest';
import { isBackgroundWakeRun } from '../backgroundWakeMessage';
import { normalizeBackgroundTaskReportText } from '../../../services/commandCenter/backgroundTaskReportCleanup';
import { createTurnStreamSnapshotCapture } from '../../../session/turnStreamSnapshotCapture';
import { UNATTENDED_STREAM_BREAK_CIRCUIT, UNATTENDED_STREAM_RECONNECT_MAX } from '../../../../shared/constants';
import { noteStreamProgress, noteStreamThinking } from '../../stallObserver';
import { createHandoffTailStreamFilter } from '../../../handoff/handoffStream';
import type { RoleChatProposal } from '../../../services/roleAssets/roleChatProposal';
import { createDocumentEvidenceStream } from '../documentEvidenceStream';
import { isLimitHandoff } from '../maxStepsFallback';
import { createNarrationHold } from '../narrationSuppression';
import {
  finishCommandCenterPreannounce,
  emitCommandCenterToolStart,
} from './sessionCommandCenterPreannounce';
import type { ModelMessage, ModelResponse } from '../../../agent/loopTypes';
import type { StreamCallback } from '../../../model/types';
import { getConfigService } from '../../../services';
import { extractUserRequestText } from '../../../agent/messageHandling/converter';
import { logger, type ContextAssemblyCtx } from './shared';
import { emitAssistantMessageDelta } from './inferenceArtifactRepair';
import { persistStreamedPartialBeforeResend, STREAM_BREAK_SEGMENT_MARKER } from './systemContextStack';

/** Joins what a stream held back before it broke with what came next, which finishes the block or writes it again. */
function resumeBlock(proposal: RoleChatProposal, brokenOff: string, next: string): string {
  return next.toLowerCase().includes(proposal.openTag) ? next : brokenOff + next;
}

/**
 * The finished reply only takes the held text back when the two read as one: a whole block, or a code
 * fence that closes. Otherwise the model answered afresh, and joining them would swallow that answer.
 */
function finishResume(proposal: RoleChatProposal, brokenOff: string, next: string): string {
  if (!brokenOff) return next;
  const joined = resumeBlock(proposal, brokenOff, next);
  if (joined === next) return next;
  if (!joined.toLowerCase().startsWith(proposal.openTag)) return joined.split('```').length % 2 === 1 ? joined : next;
  const end = joined.indexOf('```', proposal.openTag.length);
  if (end < 0) return next;
  try {
    JSON.parse(joined.slice(proposal.openTag.length, end));
    return joined;
  } catch {
    return next;
  }
}

async function takeProposal(proposal: RoleChatProposal, response: ModelResponse, brokenOff: string): Promise<ModelResponse> {
  const parts = response.contentParts ?? [];
  const written = response.content || parts.map((part) => part.type === 'text' ? part.text : '').join('');
  const content = await proposal.takeFrom(finishResume(proposal, brokenOff, written), Boolean(response.toolCalls?.length));
  if (content === written) return response;
  // Parts keep their place among the tool calls unless they no longer add up to the reply.
  const cleaned = parts.map((part) => part.type === 'text' ? { ...part, text: proposal.replaceBlock(part.text) } : part)
    .filter((part) => part.type !== 'text' || part.text.trim());
  const squash = (text: string) => text.replace(/\s+/g, '');
  const inPlace = squash(cleaned.map((part) => part.type === 'text' ? part.text : '').join('')) === squash(content);
  const contentParts = inPlace ? cleaned
    : [...(content ? [{ type: 'text' as const, text: content }] : []), ...cleaned.filter((part) => part.type !== 'text')];
  // The raw provider output repeats the reply. Without it the next request is built from content and toolCalls.
  const responsesOutput = response.responsesOutput?.filter((item) => (item as { type?: unknown } | null)?.type === 'compaction');
  return {
    ...response, content,
    ...(response.contentParts ? { contentParts } : {}),
    ...(response.responsesOutput ? { responsesOutput: responsesOutput?.length ? responsesOutput : undefined } : {}),
  };
}

export function createInferenceStream(ctx: ContextAssemblyCtx, modelMessages: ModelMessage[], inferenceAbortController: AbortController) {
  // Reset partial content accumulator for this inference call
  ctx.runtime.turn.resetStreamedContent();
  // Validate the whole handoff before publishing it via the final message.
  // A draft delta or a reconnect snapshot could replay the rejected examples.
  // Wake replies can regenerate paths and actions across chunk boundaries.
  // Publish only the complete, normalized message from addAndPersistMessage.
  const wake = isBackgroundWakeRun(ctx.runtime);
  const holdHandoff = isLimitHandoff(ctx.runtime.control.forceFinalResponseReason);
  // A tool report may win the race during inference. Publish this short handoff
  // only at commit, so split deltas and reconnect snapshots cannot outlive it.
  const holdProgress = !!pointingContinuation(ctx.runtime);
  const holdContent = wake || holdHandoff || holdProgress;
  // B2 only regenerates the suffix. Keep the unpublished prefix private until
  // the segment ends, then let the existing partial writer save a clean copy.
  let wakeDraft = '';
  const closeWakeSegment = (publish: boolean) => {
    if (!wakeDraft) return;
    const clean = normalizeBackgroundTaskReportText(wakeDraft, ctx.runtime.workingDirectory);
    wakeDraft = '';
    if (!clean) return;
    ctx.runtime.turn.appendStreamedContent(clean);
    if (publish) emitAssistantMessageDelta(ctx, 'content', clean);
  };
  const hostReply = ctx.runtime.turn.activeSkillInvocation?.hostReply;
  let commandCenterPreannounce = ctx.runtime.turn.submissionCommandCenterPreannounce;
  let commandCenterLocale: 'en' | 'zh' = 'zh';
  // 按句流出：证据检查改成记录式后不再改写正文，可见文本与原始 chunk 逐字一致，
  // 所以 turn 由 pushContent 边收边存（取消/转向走 abort，inference Promise 立刻 reject，
  // finish 根本执行不到，preserveStreamedPartial 只能靠 turn 里那份留底——正是
  // 2026-08-01 真机实测修掉的那个 bug），这里只负责把攒满一整句的正文发给前端。
  const narrationHold = createNarrationHold(ctx.runtime.turn?.runUserPrompt ?? '', (text) => emitAssistantMessageDelta(ctx, 'content', text));
  const contentStreamFilter = createDocumentEvidenceStream(ctx.runtime.messages, narrationHold.emit);

  const showContent = (text: string) => { ctx.runtime.turn.appendStreamedContent(text); contentStreamFilter.push(text); };
  // A new-role suggestion is for the host. Keep it out of deltas, snapshots and partials left by Stop.
  const roleChatProposal = ctx.runtime.roleChatProposal;
  const proposalFilter = roleChatProposal && createHandoffTailStreamFilter(showContent, [roleChatProposal.openTag]);
  const pushContent = (text: string) => {
    if (!proposalFilter) return showContent(text);
    noteStreamProgress(ctx.runtime.sessionId);
    proposalFilter.push(text);
  };
  let brokenOff = '';
  // ADR-068 D4：无人值守轮（loop/cron·heartbeat·channel 会话、async_agent、goal）续接取高预算，同 run 连续断流轮数到阈值熔断（预算 0）；前台不传，adapter 用默认预算
  const unattendedRun = ctx.runtime.unattendedTurn === true || ctx.runtime.budgetScope === 'unattended' || Boolean(ctx.runtime.goalMode);
  const streamReconnectMax = unattendedRun ? (ctx.inferenceRecovery.consecutiveStreamBreakRounds >= UNATTENDED_STREAM_BREAK_CIRCUIT ? 0 : UNATTENDED_STREAM_RECONNECT_MAX) : undefined;
  let streamBrokeThisRound = false;
  // 追踪本轮流式阶段已通过 stream_tool_call_start 推给前端的工具调用，
  // 断流或流报错时补发失败态 tool_call_end，避免前端长期停留在“正在写入”（NEO-082）。
  const activeStreamedToolCalls = new Map<string, string>();
  const closePendingStreamedToolCalls = (errorMessage: string): void => {
    if (activeStreamedToolCalls.size === 0) return;
    for (const [toolCallId] of activeStreamedToolCalls) {
      ctx.runtime.onEvent({
        type: 'tool_call_end',
        data: {
          toolCallId,
          success: false,
          output: '',
          error: errorMessage,
          duration: 0,
        },
      });
    }
    activeStreamedToolCalls.clear();
  };
  const streamCallback: StreamCallback = async (chunk) => {
    if (inferenceAbortController.signal.aborted || ctx.runtime.control.isCancelled) return;
    // Never buffer model prose, reasoning or tool previews for a host-owned reply.
    if (hostReply && (typeof chunk === 'string' || ['text', 'reasoning', 'tool_call_start', 'tool_call_delta'].includes(chunk.type))) return;
    if (holdContent && (typeof chunk === 'string' || chunk.type === 'text')) {
      const text = typeof chunk === 'string' ? chunk : chunk.content ?? '';
      if (wake && !holdHandoff) wakeDraft += text;
      // Hide speculative progress from the renderer, but keep interrupted answers recoverable.
      else if (holdProgress && !holdHandoff) ctx.runtime.turn.appendStreamedContent(text);
      noteStreamProgress(ctx.runtime.sessionId);
      return;
    }
    if (typeof chunk === 'string') {
      pushContent(chunk);
    } else if (chunk.type === 'text') {
      pushContent(chunk.content ?? '');
    } else if (chunk.type === 'reasoning') {
      // 推理模型的思考过程 (glm-4.7 等)
      if (wake || holdProgress) noteStreamThinking(ctx.runtime.sessionId);
      else emitAssistantMessageDelta(ctx, 'reasoning', chunk.content);
    } else if (chunk.type === 'tool_call_start') {
      const latestUserMessage = modelMessages.findLast(isUserRequest);
      commandCenterLocale = getConfigService()?.getSettings?.()?.ui?.language ?? 'zh';
      commandCenterPreannounce = emitCommandCenterToolStart({
        toolName: chunk.toolCall?.name,
        locale: commandCenterLocale,
        commandCenterEnabled: ctx.runtime.allowedToolNames?.includes('delegate_task') === true,
        streamedContent: ctx.runtime.turn.lastStreamedContent,
        existingPreannounce: commandCenterPreannounce, messages: ctx.runtime.messages,
        userMessage: extractUserRequestText(latestUserMessage),
        emitPreview: (preview) => {
          if (ctx.runtime.turn.noteSubmissionCommandCenterPreannounce(preview)) emitAssistantMessageDelta(ctx, 'content', preview);
        },
        emitToolStart: () => {
          const toolCallId = chunk.toolCall?.id || `pending_${chunk.toolCall?.index ?? 0}`;
          activeStreamedToolCalls.set(toolCallId, chunk.toolCall?.name || '');
          ctx.runtime.onEvent({
            type: 'stream_tool_call_start',
            data: {
              index: chunk.toolCall?.index,
              id: chunk.toolCall?.id,
              name: chunk.toolCall?.name,
              turnId: ctx.runtime.turn.currentTurnId,
            },
          });
        },
      });
    } else if (chunk.type === 'tool_call_delta') {
      noteStreamProgress(ctx.runtime.sessionId);
      ctx.runtime.onEvent({
        type: 'stream_tool_call_delta',
        data: {
          index: chunk.toolCall?.index,
          name: chunk.toolCall?.name,
          argumentsDelta: chunk.toolCall?.argumentsDelta,
          turnId: ctx.runtime.turn.currentTurnId,
        },
      });
    } else if (chunk.type === 'usage') {
      // SSE 实时 usage 数据（API 返回的真实 token 用量，含缓存读/写）
      ctx.runtime.onEvent({
        type: 'stream_usage',
        data: {
          inputTokens: chunk.inputTokens || 0,
          outputTokens: chunk.outputTokens || 0,
          cacheReadTokens: chunk.cacheReadTokens,
          cacheCreationTokens: chunk.cacheCreationTokens,
          turnId: ctx.runtime.turn.currentTurnId,
        },
      });
    } else if (chunk.type === 'token_estimate') {
      // SSE 实时 token 估算（每 500ms 基于字符数估算）
      ctx.runtime.onEvent({
        type: 'stream_token_estimate',
        data: {
          inputTokens: chunk.inputTokens || 0,
          outputTokens: chunk.outputTokens || 0,
          turnId: ctx.runtime.turn.currentTurnId,
        },
      });
    } else if (chunk.type === 'stream_break') {
      // ADR-068 刀 3 B2：adapter 决定断流重发（续答属新一次生成）。先保 partial 再收
      // 续写 delta，续答另起一段不 append 拼缝（D2）。UI 信号是刀 4，这里只落库。
      closePendingStreamedToolCalls(chunk.error || 'stream interrupted');
      closeWakeSegment(true);
      if (roleChatProposal && proposalFilter) brokenOff = resumeBlock(roleChatProposal, brokenOff, proposalFilter.breakOff());
      await persistStreamedPartialBeforeResend(ctx, STREAM_BREAK_SEGMENT_MARKER, `断流续接：${chunk.error ?? 'unknown'}`);
    } else if (chunk.type === 'reconnecting') {
      // ADR-068 刀 4（D5 UI 信号）：断流续接中——同一轮回答不重置 turn（voiceCall
      // reconnecting 先例），renderer 在同一 streaming 消息内嵌「连接中断，正在续接 n/N」
      // 状态行；B2 档同时用于分段定格（断点消息定格、续答另起一段带一次性说明）。
      // host 只发稳定 code 与计数，文案在 renderer i18n。
      // Renderer splits the draft on the reconnect event only if it has content.
      if (chunk.segment !== 'b1') closeWakeSegment(true);
      streamBrokeThisRound = true;
      ctx.runtime.onEvent({
        type: 'stream_reconnecting',
        data: {
          turnId: ctx.runtime.turn.currentTurnId,
          attempt: chunk.attempt ?? 1,
          maxReconnects: chunk.maxReconnects ?? 1,
          segment: chunk.segment ?? 'b2',
        },
      });
    } else if (chunk.type === 'error') {
      // ADR-068 as-built 备注 1 收编：streamCallback 原本没有 error 分支，流中断对日志
      // 不可见。renderer 呈现仍是刀 4；这里先让中断在日志层可见（带 provider 摘要的
      // 用户向文案 + errorCode）。
      closePendingStreamedToolCalls(chunk.error || 'stream error');
      logger.warn('[AgentLoop] 流式中断（streamCallback error 分支）:', chunk.error ?? 'unknown', chunk.errorCode ?? '');
    }
  };

  let capture: ReturnType<typeof createTurnStreamSnapshotCapture> | undefined;
  return {
    streamCallback,
    streamReconnectMax,
    unattendedRun,
    // Persist the renderer-visible bytes with their deltaSeq watermark, not the raw provider accumulator.
    get onSnapshot() {
      if (holdContent || hostReply || !ctx.runtime.runId) return undefined;
      // Register only after request validation, inside inference's try/finally.
      capture ??= createTurnStreamSnapshotCapture(ctx.runtime);
      return capture.onSnapshot;
    },
    settle(roundSucceeded: boolean) {
      capture?.dispose();
      // Stop already settles these previews through turn cancellation; a failed
      // tool result would override that outcome in the renderer.
      if (roundSucceeded || ctx.runtime.control.cancelReason === 'user') {
        activeStreamedToolCalls.clear();
      } else {
        closePendingStreamedToolCalls('stream interrupted');
      }
      if (!roundSucceeded) {
        closeWakeSegment(false);
        narrationHold.settle(false);
      }
      // 熔断计数：断流轮 +1；只有「成功且无断流」才清零——熔断轮（预算 0 不发 reconnecting）再断流抛错时计数保持，熔断不被一次失败解除（PR #1839 ai-review Important）
      if (unattendedRun) ctx.inferenceRecovery.consecutiveStreamBreakRounds = streamBrokeThisRound ? ctx.inferenceRecovery.consecutiveStreamBreakRounds + 1 : roundSucceeded ? 0 : ctx.inferenceRecovery.consecutiveStreamBreakRounds;
    },
    async finish(raw: ModelResponse): Promise<ModelResponse> {
      proposalFilter?.flush();
      const response = roleChatProposal ? await takeProposal(roleChatProposal, raw, brokenOff) : raw;
      if (hostReply) {
        if (!inferenceAbortController.signal.aborted && !ctx.runtime.control.isCancelled && !ctx.runtime.turn.needsReinference) {
          ctx.runtime.turn.appendStreamedContent(hostReply);
          emitAssistantMessageDelta(ctx, 'content', hostReply);
        }
        // Whitelist accounting fields only. Provider contentParts and responsesOutput
        // can independently replay text or tool calls on a subsequent turn.
        const { usage, actualModel, actualProvider, fallback, runtimeDiagnostics } = response;
        return { type: 'text', content: hostReply, finishReason: 'stop', usage, actualModel, actualProvider, fallback, runtimeDiagnostics };
      }
      if (!holdContent && !ctx.runtime.control.isCancelled) { contentStreamFilter.finish(response.content); narrationHold.settle((response.toolCalls?.length ?? 0) > 0); }
      return finishCommandCenterPreannounce(
        response,
        commandCenterPreannounce,
        extractUserRequestText(modelMessages.findLast(isUserRequest)),
        ctx.runtime.turn,
        ctx.runtime.messages,
        ctx.runtime.persistMessage,
        {
          locale: commandCenterLocale,
          emitExtra: (delta) => {
            if (!inferenceAbortController.signal.aborted && !ctx.runtime.control.isCancelled) {
              ctx.runtime.turn.appendStreamedContent(delta);
              emitAssistantMessageDelta(ctx, 'content', delta);
            }
          },
        },
      );
    },
  };
}
