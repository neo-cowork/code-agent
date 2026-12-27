import { isInternalMemoryPath } from '../utils/internalMemoryPath';
import { projectAgentErrorRuns } from '../utils/agentErrorRuns';
import { isOfflineSendFailureCode } from '../utils/offlineSend';
// ============================================================================
// useTurnProjection - Project messages[] into TraceTurns
// ============================================================================

import { useMemo } from 'react';
import { getLastConversationTurnIndex } from '../utils/conversationTurns';
import type { Message, MessageMetadata } from '@shared/contract';
import { isTurnOpeningMessage, parseGoalNoticeMessageId } from '@shared/contract/message';
import {
  findRegisteredSystemEvent,
  findUnregisteredSystemEventKeys,
} from '@shared/contract/systemEventRegistry';
import type { NeoWorkCardDetail } from '@shared/contract/tag';
import type { TraceProjection, TraceTurn, TraceNode } from '@shared/contract/trace';
import type { SwarmLaunchRequest } from '@shared/contract/swarm';
import type { TurnArtifactOwnershipItem } from '@shared/contract/turnTimeline';
import { isSkillStatusMessage } from '../components/features/chat/MessageBubble/SkillStatusMessage';
import { isModelFallbackNoticeContent } from '../components/features/chat/fallbackNotice';
import { dropEndedRecoveryNotices, isContextCompressionSignalContent } from '../components/features/chat/contextCompressionSignal';
import { measureStreamingPerformanceTiming } from '../utils/streamingPerformanceMetrics';
import { isToolResultEcho } from '@shared/toolResultEcho';
import { pptComposedReplyId } from '@shared/constants/sessionCommandCenter';
import { isDelegationTool } from '../utils/agentActivity';
import { projectStoppedDispatches } from '../utils/stoppedDispatches';
import { settleStoppedPartialNotes } from '../utils/stoppedPartialNote';
import { bareInterruptionNode, stoppedPartialText } from '../utils/bareInterruptionNode';
import { isStreamRecoveryMessage, stripStreamRecoveryMarker } from '../utils/streamRecoveryMessage';
import {
  isPersistedStreamInterruptionMessage,
  streamInterruptionReasonFromContent,
  stripStreamBreakMarker,
} from '../utils/streamInterruptionPresentation';
import { normalizeEditArgs } from '@shared/utils/editToolArgs';
import { dropSelfCorrectedWakeBounces, isRecoverableAfterLaterSuccess } from './failureRecovery';
import { isToolInterruptionPlaceholder } from '../utils/toolExecutionPresentation';
import {
  collectSessionInternalDispatchIndex,
  isInternalBackgroundDispatchPrompt,
} from '../utils/userBubbleSanitizer';
import { buildModelDecisionProjectionKey } from './modelDecisionProjectionKey';
import { getTurnFinalTextNode } from '../utils/turnRailItems';

/**
 * 一条持久化工具结果是否代表「真的执行过并给出了结局」（护栏判据）。
 * 取消/崩溃清算占位（host 侧 cancelledToolCallClosure 家族）是给后续模型的上下文
 * 补丁，不是执行结局——它们仍由 recovery 中断信号接管。
 */
function isPersistedExecutionResult(
  result: NonNullable<Message['toolResults']>[number] | undefined,
): boolean {
  if (!result) return false;
  if (result.success !== false) return true;
  if (isToolInterruptionPlaceholder(result.error)) return false;
  if (typeof result.metadata?.cancellationReason === 'string') return false;
  return !/\b(?:cancel(?:led|ing)?|interrupt(?:ed|ing)?|crash(?:ed)?)\b/i.test(result.error ?? '');
}

interface BackgroundArtifactAnchor {
  taskId: string;
  isVoice: boolean;
  nodeId: string;
  summary: string;
  pptSamples?: string[];
}

function projectBackgroundTaskArtifacts(message: Message, turns: TraceTurn[]): BackgroundArtifactAnchor | null {
  const result = message.metadata?.backgroundTaskResult;
  if (!result?.artifacts?.length) return null;
  const voiceTurn = findVoiceWorkTurn(turns, result.taskId);
  const matchedTurn = voiceTurn ?? findDelegatedTaskTurn(turns, result.taskId);
  if (!matchedTurn) return null;

  const artifactOwnership: TurnArtifactOwnershipItem[] = result.artifacts.flatMap((artifact) => (
    artifact.path && !isInternalMemoryPath(artifact.path)
      ? [{
          kind: 'file' as const,
          label: artifact.label,
          ownerKind: 'tool' as const,
          ownerLabel: artifact.sourceTool || 'Tool',
          role: 'deliverable' as const,
          path: artifact.path,
          fileMetadata: artifact.sha256 || artifact.sizeBytes !== undefined || artifact.mimeType
            ? {
                ...(artifact.sha256 ? { sha256: artifact.sha256 } : {}),
                ...(artifact.sizeBytes !== undefined ? { sizeBytes: artifact.sizeBytes } : {}),
                ...(artifact.mimeType ? { mimeType: artifact.mimeType } : {}),
              }
            : undefined,
          sourceNodeId: message.id,
        }]
      : []
  ));
  if (!artifactOwnership.length) return null;

  const nodeId = `${message.id}-artifact-ownership`;
  matchedTurn.nodes.push({
    id: nodeId,
    type: 'turn_timeline',
    content: '',
    timestamp: message.timestamp,
    turnTimeline: {
      id: `${message.id}-artifact-ownership`,
      kind: 'artifact_ownership',
      timestamp: message.timestamp,
      tone: result.status === 'failed' || result.status === 'unverified' ? 'warning' : 'success',
      artifactOwnership,
    },
  });
  matchedTurn.endTime = message.timestamp;
  return { taskId: result.taskId, nodeId, summary: result.summary, isVoice: Boolean(voiceTurn), pptSamples: result.pptSamples };
}

/** 样张预览的前台回复由宿主要求展示同样的三张图，措辞与任务报告不同也是同一次汇报。 */
function findSampleReply(turns: TraceTurn[], files: readonly string[], since: number): TraceNode | undefined {
  return turns.flatMap((turn) => turn.nodes).find((node) => node.type === 'assistant_text'
    && node.timestamp >= since && files.every((file) => node.content.includes(file)));
}

/**
 * 终态产物先按 workItemId 精确回投到任务轮；若稍后落下真实语音完成播报，则把同一节点
 * 移到那条播报所在轮。节点只移动、不复制，避免任务卡和视线落点各出现一张大卡。
 */
function anchorVoiceTaskArtifactsToCompletionBroadcast(
  turns: TraceTurn[],
  artifactAnchors: ReadonlyMap<string, BackgroundArtifactAnchor>,
): void {
  const normalize = (value: string) => value
    .toLocaleLowerCase()
    .replace(/[`*_「」『』“”‘’\s，。！？、：；,.!?:;()（）[\]【】]/g, '');

  for (const { taskId, nodeId: artifactNodeId, summary, isVoice, pptSamples } of artifactAnchors.values()) {
    const sourceTurn = turns.find((turn) => turn.nodes.some((node) => node.id === artifactNodeId));
    const artifactNode = sourceTurn?.nodes.find((node) => node.id === artifactNodeId);
    if (!sourceTurn || !artifactNode) continue;

    const normalizedSummary = normalize(summary);
    const matchingCompletionTurn = normalizedSummary.length > 0
      ? turns.find((turn) => turn.nodes.some((node) => {
          if (node.type !== 'assistant_text' || node.metadata?.voiceDispatch || !node.content?.trim()) return false;
          const normalizedContent = normalize(node.content);
          return normalizedContent.includes(normalizedSummary) || normalizedSummary.includes(normalizedContent);
        }))
      : undefined;
    const laterVoiceCompletionTurn = turns.find((turn) => turn.nodes.some((node) => (
      node.type === 'assistant_text'
      && node.metadata?.source === 'voice'
      && !node.metadata?.voiceDispatch
      && Boolean(node.content?.trim())
      && node.timestamp >= artifactNode.timestamp
    )));
    // 前台回复已展示全部样张时不再补副本。
    const sampleReply = pptSamples?.length ? findSampleReply(turns, pptSamples, artifactNode.timestamp) : undefined;
    const sampleReplyTurn = sampleReply && turns.find((turn) => turn.nodes.includes(sampleReply));
    // 合成好的 PPT 由宿主按固定 id 回复，措辞与任务自己的报告无关。
    const composedReplyTurn = turns.find((turn) => turn.nodes.some((node) => node.messageId === pptComposedReplyId(taskId)));
    const completionTurn = sampleReplyTurn ?? composedReplyTurn ?? matchingCompletionTurn ?? laterVoiceCompletionTurn;

    if (!completionTurn) {
      const artifactIndex = sourceTurn.nodes.findIndex((node) => node.id === artifactNodeId);
      sourceTurn.nodes.splice(Math.max(artifactIndex, 0), 0, {
        id: `${artifactNodeId}-completion`,
        type: 'assistant_text',
        content: summary,
        timestamp: Math.max(sourceTurn.startTime, artifactNode.timestamp - 1),
        metadata: isVoice ? { source: 'voice' } : undefined,
      });
      continue;
    }
    if (completionTurn === sourceTurn) continue;

    sourceTurn.nodes = sourceTurn.nodes.filter((node) => node.id !== artifactNodeId);
    completionTurn.nodes.push(artifactNode);
    completionTurn.endTime = Math.max(completionTurn.endTime ?? 0, artifactNode.timestamp);
  }
}

/**
 * 目标回执落在它那一轮结论的正上方。直播时回执晚于结论到达，重载后行的先后还随读取路径变
 * （会话缓存按写入先后、冷库按时间戳）；而可折叠的轮把结论锚在卡外固定槽，排在结论之后的
 * 节点反而画在结论上方。投影时统一钉到结论前一位，直播、重载、折叠、展开都是同一个位置。
 * 调用方要等整轮投完再钉（见 projectTurns 里的 goalReceipts）：降级放行时宿主在闸内先发
 * 回执、再让模型写收尾，回执行排在结论前面；单遍扫描走到回执时结论还没进轮。
 */
function placeGoalReceipt(turn: TraceTurn, node: TraceNode): void {
  const voice = turn.nodes.some((candidate) => Boolean(candidate.metadata?.voiceDispatch));
  const finalText = getTurnFinalTextNode(turn, voice);
  const index = finalText ? turn.nodes.indexOf(finalText) : -1;
  if (index < 0) turn.nodes.push(node);
  else turn.nodes.splice(index, 0, node);
}

export function projectTurns(
  messages: Message[],
  sessionId: string | null,
  isProcessing: boolean,
  launchRequests: SwarmLaunchRequest[] = [],
  neoWorkCards: NeoWorkCardDetail[] = [],
): TraceProjection {
  return measureStreamingPerformanceTiming('stream.projection.base_ms', () => {
  if (!sessionId) {
    return { sessionId: '', turns: [], activeTurnIndex: -1 };
  }
  const turns: TraceTurn[] = [];
  let currentTurn: TraceTurn | null = null;
  let turnCounter = 0;
  const artifactAnchors = new Map<string, BackgroundArtifactAnchor>();
  const sampleReports: Message[] = [];
  const seenSystemEventIds = new Set<string>(); // 同 id 的登记事件（直播+重载各送一次）只投一个节点
  // recovery snapshot 是「未执行」的展示权威源。同一 tool call 可能同时残留一条
  // success=false 的旧节点和一条 snapshot 在途节点；渲染只保留 snapshot 那条，
  // 且整次中断收成一个时间线落点，不让同一 Write 同屏报失败又报中断。
  const interruptedToolCallIds = new Set(
    messages
      .filter((message) => isStreamRecoveryMessage(message))
      .flatMap((message) => (message.toolCalls ?? []).map((toolCall) => toolCall.id)),
  );
  // 护栏：recovery 节点只接管「没有任何持久化执行结果」的工具调用。活 run 中途的
  // 快照重灌会给仍在直播的轮挂上 recovery 标记，其中已真实执行完（成功或真失败）的
  // 调用以真身渲染，不得被「应用重启时中断」顶掉。取消/崩溃清算占位
  // （cancelledToolCallClosure，success=false 的 cancel 家族）不算执行结果——那正是
  // 上方「snapshot 是未执行的展示权威源」要收口的形状，维持 recovery 接管。
  const executedToolCallIds = new Set<string>();
  const realCarrierToolCallIds = new Set<string>();
  for (const message of messages) {
    if (!isStreamRecoveryMessage(message)) {
      for (const toolCall of message.toolCalls ?? []) {
        if (toolCall.id) realCarrierToolCallIds.add(toolCall.id);
      }
    }
    for (const toolCall of message.toolCalls ?? []) {
      if (toolCall.id && isPersistedExecutionResult(toolCall.result)) {
        executedToolCallIds.add(toolCall.id);
      }
    }
    for (const result of message.toolResults ?? []) {
      if (result.toolCallId && isPersistedExecutionResult(result)) {
        executedToolCallIds.add(result.toolCallId);
      }
    }
  }
  // 反悔结果卡按展示层替换：账本仍每条独立 id（被 rewind 隐藏的旧卡不能同 id 更新），
  // 投影只留最新一张，避免时间线堆叠。
  const latestTurnCheckoutNoteId = [...messages]
    .reverse()
    .find((message) => message.metadata?.turnCheckoutNote)?.id ?? null;
  // 连续相同的模型路由决策只显示首个——agent 一个 turn 内多次 LLM 调用会各发一条
  // "用户选择 mimo"，重复刷没意义；模型变化（降级/角色档位）时 key 不同会照常显示。
  // 账本分两层：lastModelDecisionKey 记**每一条**决策（含空载体上的），用于 run 边界
  // 判定——否则 healthy→degraded(空载体)→healthy 会被当成「回到旧 key 的重复」，
  // 终稿正文上的 chip 被清掉；modelDecisionDisplayPending 记当前 run 的 chip 是否
  // 已落到可见节点——首个决策的载体是空正文（重放侧中间轮）时，chip 顺延给同 run
  // 下一个有正文的节点，而不是无声消失。
  let lastModelDecisionKey: string | null = null;
  let modelDecisionDisplayPending = false;

  // 连续同因失败折叠（N-UI-AGENT-ERROR-REPEAT-COLLAPSE）：一段连续失败轮若同
  // agentError.category，只有段内最新一轮渲染整卡，早先的压成一行灰字。纯渲染期
  // 从消息列表推导、不落库，重载历史得到同样结果。换 category，或中间出现成功轮
  // （不带 agentError 的最终回复），都结束这一段。失败轮以用户消息为界：两条用户
  // 消息之间的同因报错是**同一轮失败**的重复上报（web 路径 host 结构化标记与原始
  // 供应商报错各落一条），只算一次、只渲染最后一条。带 toolCalls 的轮中消息不打断
  // 连续段——那一轮可能还会失败。
  const lastFailureId = messages.findLast(msg => msg.role === 'assistant' && msg.metadata?.agentError)?.id ?? null;
  const sessionInternalIndex = collectSessionInternalDispatchIndex(messages);

  // /goal 开始卡永远是独立的一张卡，画在它那句开启话的上方。落库的行里卡片紧跟着开启话（同一
  // 时间戳、后写入），乐观插入的卡片排在开启话前面；而用户消息置顶在轮内，「上方」只能在这里
  // 配对。落库行按 id 配对；分支会话里的行是复制出来的、id 重新铸过（`msg_fork_…`），按 id 对
  // 不上，就看列表里紧挨着的前一行——复制保持行序，那正是它的开启话。开启话不在列表里的
  // （回撤后）原地成卡。
  const goalStartCardByOpeningId = new Map<string, Message>();
  const isOpeningMessage = (candidate: Message | undefined): candidate is Message => (
    candidate !== undefined && isTurnOpeningMessage(candidate)
  );
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'system' || message.metadata?.goalNotice?.kind !== 'start') continue;
    const openingMessageId = parseGoalNoticeMessageId(message.id)?.openingMessageId;
    const opening = openingMessageId
      ? messages.find((candidate) => candidate.id === openingMessageId && isOpeningMessage(candidate))
      : messages[index - 1];
    if (isOpeningMessage(opening)) goalStartCardByOpeningId.set(opening.id, message);
  }
  const pairedGoalStartCardIds = new Set([...goalStartCardByOpeningId.values()].map((card) => card.id));

  // 用户可见 system 事件按登记表投影；内部指令默认不显示。
  // - 未登记但带「事件性」metadata 键：开发档 console.error（契约测试同步报红），
  //   意思是「有人新写了用户可见事件却没登记」；生产档维持现状跳过。
  // 总闸不拆：未匹配的 system 消息一律不投，绝不外泄给用户。
  // ownTurn：不挂当前轮，独立成卡（开始卡专用）。
  // goalReceipts：回执节点先记下、整轮投完后再钉到结论上方（placeGoalReceipt）。
  const goalReceipts: Array<{ turn: TraceTurn; node: TraceNode }> = [];
  const projectRegisteredSystemEvent = (msg: Message, ownTurn = false): void => {
    const artifactAnchor = projectBackgroundTaskArtifacts(msg, turns);
    if (artifactAnchor) artifactAnchors.set(artifactAnchor.nodeId, artifactAnchor);
    const event = findRegisteredSystemEvent(msg.metadata);
    if (!event) {
      reportUnregisteredSystemEventMetadata(msg);
      return;
    }
    const { spec, payload } = event;
    if (seenSystemEventIds.has(msg.id)) return;
    seenSystemEventIds.add(msg.id);
    if (msg.metadata?.turnCheckoutNote && msg.id !== latestTurnCheckoutNoteId) {
      return;
    }
    // settle 类（派活结局印章 X5.5-A2-a）：不是对话内容，不成节点——只把结局盖到
    // 按 workItemId 对回的派活轮上，任务卡据此报结局。对不上任何一轮就丢弃：
    // 宁可卡上不显示结局，也不能把印章盖到别人的活头上。
    if (spec.presentation === 'settle') {
      const settled = payload as NonNullable<MessageMetadata['voiceWorkSettled']>;
      const matchedTurn = findVoiceWorkTurn(turns, settled.workItemId);
      if (matchedTurn) matchedTurn.voiceWorkOutcome = settled.outcome;
      return;
    }
    const node: TraceNode = {
      id: msg.id,
      messageId: msg.id,
      type: 'system',
      subtype: spec.subtype,
      content: spec.displayContent ? spec.displayContent(msg.metadata ?? {}) : msg.content,
      timestamp: msg.timestamp,
      metadata: msg.metadata,
    };
    // matched-turn（派活失败 W6-5）：按 workItemId 对回 voiceDispatch 派活轮，
    // 对不上退当前轮，一个轮都没有就独立成轮——失败记录绝不丢，也不留在半空。
    // current-turn（通话摘要 §7.5 / 通话失败 T3-#908）：通话级事件，挂当前轮。
    const hostTurn = ownTurn || spec.attach === 'standalone'
      ? undefined
      : spec.attach === 'matched-turn'
        ? findVoiceWorkTurn(turns, (payload as { workItemId?: string }).workItemId) ?? currentTurn
        : currentTurn;
    if (hostTurn) {
      if (event.key === 'goalNotice' && msg.metadata?.goalNotice?.kind !== 'start') goalReceipts.push({ turn: hostTurn, node });
      hostTurn.nodes.push(node);
      hostTurn.endTime = msg.timestamp;
      return;
    }
    turnCounter++;
    turns.push({
      turnNumber: turnCounter,
      turnId: `turn-${turnCounter}`,
      nodes: [node],
      standalone: ownTurn || spec.attach === 'standalone' || undefined,
      status: 'completed',
      startTime: msg.timestamp,
      endTime: msg.timestamp,
    });
  };

  const closedMailWaits = new Set(messages.flatMap((message) => {
    const receipt = message.metadata?.mailboxWait;
    return receipt && receipt.kind !== 'waiting' ? [receipt.id] : [];
  }));
  const shownMailReplies = new Set<string>();

  for (const msg of messages) {
    if (isSkillStatusMessage(msg)) {
      const node: TraceNode = {
        id: msg.id,
        messageId: msg.id,
        type: 'system',
        content: msg.content,
        timestamp: msg.timestamp,
        subtype: 'skill_status',
        metadata: msg.metadata,
      };

      if (!currentTurn) {
        turnCounter++;
        currentTurn = {
          turnNumber: turnCounter,
          turnId: `turn-${turnCounter}`,
          nodes: [],
          status: 'completed',
          startTime: msg.timestamp,
        };
        turns.push(currentTurn);
      }

      currentTurn.nodes.push(node);
      currentTurn.endTime = msg.timestamp;
      continue;
    }

    if (msg.source === 'model' && isModelFallbackNoticeContent(msg.content)) {
      const node: TraceNode = {
        id: msg.id,
        messageId: msg.id,
        type: 'system',
        content: msg.content,
        timestamp: msg.timestamp,
        subtype: 'model_fallback',
        metadata: msg.metadata,
      };

      if (!currentTurn) {
        turnCounter++;
        currentTurn = {
          turnNumber: turnCounter,
          turnId: `turn-${turnCounter}`,
          nodes: [],
          status: 'completed',
          startTime: msg.timestamp,
        };
        turns.push(currentTurn);
      }

      currentTurn.nodes.push(node);
      currentTurn.endTime = msg.timestamp;
      continue;
    }

    if (msg.source === 'system' && isContextCompressionSignalContent(msg.content)) {
      const node: TraceNode = {
        id: msg.id,
        messageId: msg.id,
        type: 'system',
        content: msg.content,
        timestamp: msg.timestamp,
        subtype: 'context_compression_signal',
        metadata: msg.metadata,
      };

      if (!currentTurn) {
        turnCounter++;
        currentTurn = {
          turnNumber: turnCounter,
          turnId: `turn-${turnCounter}`,
          nodes: [],
          status: 'completed',
          startTime: msg.timestamp,
        };
        turns.push(currentTurn);
      }

      currentTurn.nodes.push(node);
      currentTurn.endTime = msg.timestamp;
      continue;
    }

    const mailboxWait = msg.metadata?.mailboxWait;
    if (mailboxWait?.kind === 'waiting' && closedMailWaits.has(mailboxWait.id)) continue;
    const mailboxReceipt = msg.role === 'assistant' && (Boolean(mailboxWait)
      || (!msg.isMeta && Boolean(msg.metadata?.mailboxFollowUp)));
    if (mailboxReceipt || msg.metadata?.memberInput || (msg.isMeta && msg.metadata?.automation)) {
      let noticeTurn: TraceTurn | null = mailboxReceipt ? null : currentTurn;
      if (!noticeTurn) {
        noticeTurn = {
          turnNumber: ++turnCounter,
          turnId: mailboxReceipt ? `mailbox-receipt:${msg.id}` : `turn-${turnCounter}`,
          nodes: [],
          status: 'completed',
          startTime: msg.timestamp,
          ...(mailboxReceipt ? { standalone: true } : {}),
        };
        turns.push(noticeTurn);
        if (!mailboxReceipt) currentTurn = noticeTurn;
      }
      noticeTurn.nodes.push({
        id: mailboxReceipt ? msg.id : `${msg.id}-${msg.metadata?.memberInput ? 'member-input' : 'automation'}`,
        messageId: msg.id,
        type: 'assistant_text',
        content: msg.content,
        timestamp: msg.timestamp,
        metadata: msg.metadata,
      });
      noticeTurn.endTime = msg.timestamp;
      continue;
    }

    // 语音派活指令虽然以 role:'user' 驱动执行引擎，但 historyVisibility:'meta' 会让它
    // 落库为 isMeta=true。它仍是任务卡的稳定锚点，必须进入下面既有 voiceDispatch 投影；
    // 其它 meta 消息继续保持隐藏，避免内部上下文泄到消息流。
    if (msg.isMeta && !msg.metadata?.voiceDispatch) continue;
    // Skip tool role messages (results shown in toolCalls)
    if (msg.role === 'tool') continue;

    // Compaction → system node, attach to current turn or create standalone
    if (msg.compaction) {
      const node: TraceNode = {
        id: `${msg.id}-compaction`,
        messageId: msg.id,
        type: 'system',
        content: msg.compaction.content,
        timestamp: msg.timestamp,
        subtype: 'compaction',
      };
      if (currentTurn) {
        currentTurn.nodes.push(node);
      } else {
        turnCounter++;
        turns.push({
          turnNumber: turnCounter,
          turnId: `turn-${turnCounter}`,
          nodes: [node],
          status: 'completed',
          startTime: msg.timestamp,
          endTime: msg.timestamp,
        });
      }
      continue;
    }

    // 用户可见 system 事件按登记表投影，总闸不拆：未匹配的 system 消息一律 continue，
    // 绝不外泄给用户（规则见上方 projectRegisteredSystemEvent）。
    // 与开启话配对的开始卡由下面用户消息分支放到开启话上方，这里不抢先落位。
    if (msg.role === 'system') {
      if (msg.metadata?.backgroundTaskResult?.pptSamples?.length) sampleReports.push(msg);
      if (!pairedGoalStartCardIds.has(msg.id)) {
        projectRegisteredSystemEvent(msg, msg.metadata?.goalNotice?.kind === 'start');
      }
      continue;
    }

    // Runtime supplements are part of the in-flight task, not a new turn.
    const runtimeInputMode = msg.metadata?.workbench?.runtimeInputMode;
    if (
      msg.role === 'user'
      && runtimeInputMode === 'supplement'
      && currentTurn
    ) {
      currentTurn.nodes.push({
        id: msg.id,
        messageId: msg.id,
        type: 'user',
        content: msg.content,
        timestamp: msg.timestamp,
        attachments: msg.attachments,
        metadata: msg.metadata,
      });
      continue;
    }

    // User message → start a new turn
    if (msg.role === 'user') {
      // NEO-087 防御：基于可信来源元数据、消息开头协议信封与历史 telemetryRecovered 委派关联识别内部调度消息，不误伤真实用户消息。
      const msgTurnSource = (msg as Message & { turnSource?: string }).turnSource;
      // 宿主认领的回信也以 user 行 + relayedInput 落库（它驱动续做），但它是给用户看的回执，先于内部派单过滤投影。
      const mailReplyId = mailboxWait?.kind === 'reply' && msg.metadata?.relayedInput?.source === 'mailbox-reply' ? mailboxWait.id : null;
      if (mailReplyId) {
        // 一次等待只认领一封回信；直播与重载各送一次时只留一张卡。
        if (shownMailReplies.has(mailReplyId)) continue;
        shownMailReplies.add(mailReplyId);
      } else if (isInternalBackgroundDispatchPrompt(msg.content, msg.metadata, {
        messageId: msg.id,
        isMeta: msg.isMeta,
        turnSource: msgTurnSource,
        sessionInternalIndex,
      })) {
        continue;
      }
      // 语音字幕（X5.5-D2）：字幕是会话流，不是 turn 边界——通话中用户再开口落的
      // 一条 user 字幕，不许把装着在跑 run 的派活轮当场切成 completed（任务卡还在转，
      // 轮已判完结，尾部动作条挂出）。字幕本身照常开轮、照常渲染进消息流；
      // 普通（typed/dictation）用户消息仍是 turn 边界，关闭上一轮不变。
      const isVoiceSubtitle = msg.metadata?.source === 'voice';
      // Close previous turn
      if (currentTurn && !isVoiceSubtitle) {
        currentTurn.status = 'completed';
        if (currentTurn.nodes.length > 0) {
          currentTurn.endTime = currentTurn.nodes[currentTurn.nodes.length - 1].timestamp;
        }
      }

      // 这句开启话的目标开始卡先成一张独立卡，用户消息那一轮紧随其后——卡在提问上方。
      const goalStartCard = goalStartCardByOpeningId.get(msg.id);
      if (goalStartCard && !seenSystemEventIds.has(goalStartCard.id)) {
        projectRegisteredSystemEvent(goalStartCard, true);
      }

      turnCounter++;
      const neoSourceTurnId = msg.metadata?.neoTag?.sourceTurnId;
      currentTurn = {
        turnNumber: turnCounter,
        turnId: neoSourceTurnId || `turn-${turnCounter}`,
        nodes: [],
        status: 'completed',
        startTime: msg.timestamp,
      };
      turns.push(currentTurn);

      currentTurn.nodes.push({
        id: msg.id,
        messageId: msg.id,
        // 语音派出的那条指令是通话 brain 改写的，不是用户原话（原话是字幕那条）。
        // 存的是 role:'user'（runtime 需要一条用户轮），但**不能顶着用户身份显示在右边**——
        // 那等于把机器编的话安在用户嘴里。投成左侧节点，由渲染层标明来源。
        type: msg.metadata?.voiceDispatch ? 'assistant_text' : 'user',
        content: msg.content,
        timestamp: msg.timestamp,
        attachments: msg.attachments,
        metadata: msg.metadata,
      });
      continue;
    }

    // Assistant message → add nodes to current turn
    if (msg.role === 'assistant') {
      // If no current turn (e.g. assistant message without preceding user), create one
      if (!currentTurn) {
        turnCounter++;
        currentTurn = {
          turnNumber: turnCounter,
          turnId: `turn-${turnCounter}`,
          nodes: [],
          status: 'completed',
          startTime: msg.timestamp,
        };
        turns.push(currentTurn);
      }

      if (msg.metadata?.turnDiff) {
        currentTurn.turnDiff = msg.metadata.turnDiff;
      }

      const hasContent = msg.content && msg.content.trim().length > 0;
      const hasReasoning = Boolean(
        msg.reasoning?.trim().length || msg.thinking?.trim().length,
      );
      const hasToolCalls = msg.toolCalls && msg.toolCalls.length > 0;
      // 运行失败的结构化错误挂在 metadata 上（AgentErrorCard），content 可能为空——
      // 不能按"空消息"跳过，否则错误卡片投不出来。
      const hasAgentError = Boolean(
        msg.metadata?.agentError
        || msg.metadata?.envAssist
        || (typeof msg.metadata?.sendFailureCode === 'string' && isOfflineSendFailureCode(msg.metadata.sendFailureCode)),
      );

      // Skip empty assistant messages
      if (!hasContent && !hasReasoning && !hasToolCalls && !hasAgentError) continue;
      const turn = currentTurn;
      const recoveryMessage = isStreamRecoveryMessage(msg);
      const streamInterruptionReason = msg.metadata?.streamInterruptionReason
        ?? streamInterruptionReasonFromContent(msg.content);
      const projectedMetadata = streamInterruptionReason
        ? { ...msg.metadata, streamInterruptionReason }
        : msg.metadata;
      // 错误属于整条消息的终态，不属于每个 text/tool 分片。
      const contentMetadata = projectedMetadata?.agentError
        ? { ...projectedMetadata, agentError: undefined }
        : projectedMetadata;
      let recoveryToolProjected = false;
      // 一条 assistant 消息若因 content_parts 交错（text 穿插 tool_call）拆成多个
      // assistant_text 节点，思考只在这次模型回复里发生一次，只挂在第一个节点上，
      // 避免同一段 thinking 在多个折叠行里重复出现（P0 去噪：思考块过多问题的根因之一）。
      let reasoningAttachedForMessage = false;

      const pushAssistantTextNode = (content: string, index?: number, includeAgentError = false) => {
        // 保留 Stop 前的正文；同轮已有 recovery 时，继续由 recovery 承载中断信号。
        const streamBreakKeptSegment = streamInterruptionReason === 'stream-break' && !recoveryMessage;
        let projectedContent = streamBreakKeptSegment ? stripStreamBreakMarker(content) : content;
        let textMetadata = includeAgentError ? projectedMetadata : contentMetadata;
        let stoppedByUser = false;
        if (streamInterruptionReason && !streamBreakKeptSegment && (recoveryMessage || isPersistedStreamInterruptionMessage(msg))) {
          const partial = streamInterruptionReason === 'user' || streamInterruptionReason === 'approval-withdrawn' ? stoppedPartialText(msg, messages, content) : null;
          if (partial === null) {
            const bare = bareInterruptionNode(msg, messages, streamInterruptionReason);
            if (bare) turn.nodes.push(bare);
            return;
          }
          projectedContent = partial;
          // 正文节点不参与中断信号判断；用户停止的原因另记，放弃后由正文下方那行说明。
          textMetadata = { ...textMetadata, streamInterruptionReason: undefined };
          stoppedByUser = streamInterruptionReason === 'user';
        }
        if (streamBreakKeptSegment && !projectedContent.trim()) {
          const bare = bareInterruptionNode(msg, messages, streamInterruptionReason);
          if (bare) turn.nodes.push(bare);
          return;
        }
        // 模型回显：小模型有时把工具结果 JSON 当正文复述，整段吞掉不当答案渲染。
        if (isToolResultEcho(content)) return;
        // 去重：连续相同的模型决策只在首个节点显示，避免每条消息都刷"用户选择 mimo"
        // 但策略解释字段变化时必须保留，否则 external engine / billing / fallback 诊断会被压掉。
        // 空正文节点（reasoning/agentError 载体；重放侧中间轮正文不落库、形状就是空）
        // 不承载 chip，但 run 边界照记（见上方账本注释）；本 run 的 chip 尚未落到可见
        // 节点时顺延给下一个有正文的节点，直播（草稿带流式正文）与重放（只剩终稿正文）
        // 落到同一个可见落点。
        let modelDecision = msg.modelDecision;
        if (modelDecision) {
          const key = buildModelDecisionProjectionKey(modelDecision);
          if (key !== lastModelDecisionKey) {
            lastModelDecisionKey = key;
            modelDecisionDisplayPending = true;
          }
          if (!modelDecisionDisplayPending) {
            modelDecision = undefined;
          } else if (!projectedContent.trim()) {
            modelDecision = undefined;
          } else {
            modelDecisionDisplayPending = false;
          }
        }
        const attachReasoning = !reasoningAttachedForMessage;
        reasoningAttachedForMessage = true;
        turn.nodes.push({
          id: index && index > 1 ? `${msg.id}-text-${index}` : `${msg.id}-text`,
          messageId: msg.id,
          type: 'assistant_text',
          content: projectedContent,
          timestamp: msg.timestamp,
          reasoning: attachReasoning ? msg.reasoning : undefined,
          thinking: attachReasoning ? msg.thinking : undefined,
          artifacts: msg.artifacts,
          modelDecision,
          metadata: index && index > 1 && textMetadata?.backgroundTaskPreannounce
            ? { ...textMetadata, backgroundTaskPreannounce: undefined }
            : textMetadata,
          ...(stoppedByUser ? { stoppedPartialReason: 'user' as const } : {}),
        });
      };

      const pushToolCallNode = (tc: NonNullable<Message['toolCalls']>[number]) => {
        const resultMetadata = tc.result?.metadata;
        // Internal goal completion control never becomes a trace step, even after reload.
        if (tc.name === 'attempt_completion') return;
        // An unanswered dialog does not park the run. Keep its failed step alongside the separate grant card.
        if (resultMetadata?.envAssist && resultMetadata.code !== 'awaiting_permission') return;
        if (!recoveryMessage && interruptedToolCallIds.has(tc.id)
          && !executedToolCallIds.has(tc.id)) return;
        // 真身消息已携带同一调用（且已执行）时，recovery 侧让位不重复成行。
        if (recoveryMessage && executedToolCallIds.has(tc.id)
          && realCarrierToolCallIds.has(tc.id)) return;
        const stoppedDispatch = streamInterruptionReason === 'user' && isDelegationTool(tc.name);
        if (recoveryMessage && recoveryToolProjected && !stoppedDispatch) return;
        if (recoveryMessage) recoveryToolProjected = true;
        // recovery 侧的调用若已有持久化执行结局（如重灌后由 tool 消息水合进来的
        // result），按真实结局渲染，剥掉中断标记；否则维持中断单信号。
        const nodeMetadata = recoveryMessage && executedToolCallIds.has(tc.id)
          ? stripStreamRecoveryMarker(msg).metadata
          : contentMetadata;
        turn.nodes.push({
          id: `${msg.id}-tc-${tc.id}`,
          messageId: msg.id,
          type: 'tool_call',
          content: '',
          timestamp: msg.timestamp,
          toolCall: {
            id: tc.id,
            name: tc.name,
            args: tc.arguments,
            result: tc.result?.output || tc.result?.error,
            ...(tc.result?.userMessage !== undefined ? { userMessage: tc.result.userMessage } : {}),
            success: tc.result?.success,
            duration: tc.result?.duration,
            outputPath: tc.result?.outputPath,
            metadata: tc.result?.metadata,
            liveOutput: tc.liveOutput,
            _streaming: tc._streaming,
            shortDescription: tc.shortDescription,
            stepLabel: tc.stepLabel,
            targetContext: tc.targetContext,
            expectedOutcome: tc.expectedOutcome,
            guiTakeoverDisclosure: tc.guiTakeoverDisclosure,
          },
          metadata: nodeMetadata,
        });
      };

      const contentParts = msg.contentParts ?? [];
      const toolCallsById = new Map((msg.toolCalls ?? []).map((tc) => [tc.id, tc]));
      const referencedToolCallIds = new Set<string>();
      const hasOrderedParts = contentParts.some((part) => part.type === 'tool_call');

      if (hasOrderedParts) {
        let textIndex = 0;
        let usedFallbackContent = false;
        const hasNonEmptyPartText = contentParts.some((part) => (
          part.type === 'text' && part.text.trim().length > 0
        ));
        const hasAnyTextPart = contentParts.some((part) => part.type === 'text');

        // 思考先于工具：纯工具调用消息（content_parts 无任何 text part）若带 reasoning，
        // 必须在工具节点之前放一个空正文节点承载 ▶思考——否则会被尾随到工具行之后，
        // 渲染成"搜索完成"排在"第一轮思考"前面（顺序明显错误）。有 text part 时由下方
        // 循环的首个文本节点携带 reasoning（同样在工具之前），无需在此预放。
        if (hasReasoning && !hasAnyTextPart) {
          pushAssistantTextNode('');
          textIndex += 1;
        }

        for (const part of contentParts) {
          if (part.type === 'text') {
            const textContent: string = part.text || (!hasNonEmptyPartText && !usedFallbackContent ? msg.content : '');
            usedFallbackContent = usedFallbackContent || Boolean(textContent);
            if (textContent.trim().length > 0 || (hasReasoning && textIndex === 0)) {
              textIndex += 1;
              pushAssistantTextNode(textContent, textIndex);
            }
            continue;
          }

          const tc = toolCallsById.get(part.toolCallId);
          if (!tc) continue;
          referencedToolCallIds.add(part.toolCallId);
          pushToolCallNode(tc);
        }

        for (const tc of msg.toolCalls ?? []) {
          if (!referencedToolCallIds.has(tc.id)) pushToolCallNode(tc);
        }

        // 错误卡片尾随在工具行之后：带 agentError 的消息即使 content_parts 全是工具
        // 调用，也要补一个空正文节点承载 AgentErrorCard，否则失败无任何可见落点。
        if (hasAgentError) {
          pushAssistantTextNode('', textIndex + 1, true);
        }

        // content_parts 是权威交错顺序。走到这里若仍 textIndex===0，说明 parts 里没有
        // 任何 text part：不能把内存里残留的 msg.content 当尾随正文追加到工具行之后——
        // 流式期模型先吐的 preamble（如"使用Write工具来创建文件"）被服务端精简成纯工具
        // 调用后，content 仍残留在内存（落库为空），尾随渲染会让它悬在工具行下方、刷新即
        // 消失。reasoning 已在循环前以「思考先于工具」的顺序放置，这里不再补任何节点。
        continue;
      }

      if (hasContent || hasReasoning || hasAgentError) {
        pushAssistantTextNode(msg.content, undefined, true);
      }

      for (const tc of msg.toolCalls ?? []) {
        pushToolCallNode(tc);
      }
    }
  }

  // 回执钉到结论上方：整轮投完后结论才齐，这时再钉（原因见 placeGoalReceipt）。
  for (const { turn, node } of goalReceipts) {
    turn.nodes = turn.nodes.filter((candidate) => candidate !== node);
    placeGoalReceipt(turn, node);
  }

  // C4 / 施工单二 B：pending 投影轻量问答卡；resolved 后保留紧凑历史（不卸载节点）
  const sessionLaunchRequests = launchRequests
    .filter((request) => request.sessionId === sessionId)
    .slice()
    .sort((a, b) => a.requestedAt - b.requestedAt);
  for (const launchRequest of sessionLaunchRequests) {
    const launchNode: TraceNode = {
      id: `swarm-launch-${launchRequest.id}`,
      type: 'swarm_launch_request',
      content: launchRequest.summary,
      timestamp: launchRequest.requestedAt,
      launchRequest,
    };

    if (currentTurn) {
      currentTurn.nodes.push(launchNode);
      currentTurn.endTime = Math.max(currentTurn.endTime ?? 0, launchRequest.requestedAt);
    } else {
      turnCounter++;
      currentTurn = {
        turnNumber: turnCounter,
        turnId: `turn-${turnCounter}`,
        nodes: [launchNode],
        status: 'completed',
        startTime: launchRequest.requestedAt,
        endTime: launchRequest.requestedAt,
      };
      turns.push(currentTurn);
    }
  }

  // Neo Tag 轻量化重设计（产品负责人拍板 2026-07-02）：@neo = 正常 agent 聊天体验，
  // 会话里不再投影独立的 neo_work_card 卡片。@neo 的运行本就是同会话的正常 agent turn，
  // 其回复已在对话流里；work card 记录仅供账号菜单「Neo 协同」topic 目录做历史视图。

  // 配对的开始卡没等到它的开启话走完用户消息分支（被更早的分支跳过）时仍按原位置成卡，不丢。
  for (const goalStartCard of goalStartCardByOpeningId.values()) {
    if (!seenSystemEventIds.has(goalStartCard.id)) projectRegisteredSystemEvent(goalStartCard, true);
  }

  dropEndedRecoveryNotices(turns);
  anchorVoiceTaskArtifactsToCompletionBroadcast(turns, artifactAnchors);
  // 折叠后仍要看得到样张。不依赖派活回执：宿主代为转交的任务在派活轮里没有回执可对。
  for (const report of sampleReports) {
    const reply = findSampleReply(turns, report.metadata?.backgroundTaskResult?.pptSamples ?? [], report.timestamp);
    if (reply) reply.visibleWhenFolded = true;
  }

  // 后台代理续跑提示整段会话只挂一处：最后一条失败消息的最后一个节点（同一消息被重复投影也只一个）。
  const lastFailureNodes = turns.flatMap((turn) => turn.nodes)
    .filter((node) => node.messageId === lastFailureId && node.metadata?.agentError);
  const lastFailureNode = lastFailureNodes.at(-1);
  if (lastFailureNode) lastFailureNode.agentErrorLast = true;

  // X5.5-D5：语音派出的 run 刻意活得比通话久，挂断后 run 的收尾文本 timestamp
  // 晚于摘要卡的 endedAt——摘要卡因此不在消息流最后。展示层把摘要卡钉到所在轮
  // 末尾（不改落库时序），恒排在这通电话 episode 的内容之后。
  pinVoiceCallSummaryToEpisodeEnd(turns);

  // Direct-routed sidecar messages should not steal the active marker from
  // the in-flight task. Normal user turns can still be active while waiting
  // for the first assistant response.
  let activeTurnIndex = -1;
  const latestConversationIndex = getLastConversationTurnIndex(turns);
  if (isProcessing && latestConversationIndex >= 0) {
    const latestTurn = turns[latestConversationIndex];
    // 钉在轮尾的通话摘要卡不是活动内容（D5）——判断轮尾时跳过它，否则钉尾会把
    // 在跑的派活轮从 active 上顶下来（lastNode 变成 system，流式标记丢失）。
    const latestNode = lastNonVoiceSummaryNode(latestTurn);
    const directRoutingDelivery = latestNode?.metadata?.workbench?.directRoutingDelivery;
    const isDirectRoutedUserTurn =
      latestNode?.type === 'user' &&
      latestNode.metadata?.workbench?.routingMode === 'direct' &&
      (directRoutingDelivery?.deliveredTargetIds?.length || 0) > 0;

    const isVoiceSubtitleTail =
      latestNode?.type === 'user' && latestNode.metadata?.source === 'voice';
    // 语音字幕轮不抢 active（X5.5-D2）：字幕刚来、run 还在跑时，若让字幕轮拿走
    // active 标记，派活轮就会跌回 completed——和关轮豁免是同一件事的两个出口。
    // 跳过它，让下面的回扫继续找到真正在跑的那一轮。
    if (latestNode?.type === 'user' && !isDirectRoutedUserTurn && !isVoiceSubtitleTail) {
      latestTurn.status = 'streaming';
      activeTurnIndex = latestConversationIndex;
    }

    for (let index = turns.length - 1; index >= 0; index -= 1) {
      if (activeTurnIndex >= 0) break;
      const candidateTurn = turns[index];
      if (candidateTurn.standalone) continue;
      const lastNode = lastNonVoiceSummaryNode(candidateTurn);
      if (!lastNode) continue;

      if (lastNode.type === 'assistant_text' || lastNode.type === 'tool_call') {
        candidateTurn.status = 'streaming';
        activeTurnIndex = index;
        break;
      }
    }
  } else if (currentTurn) {
    currentTurn.status = 'completed';
    if (currentTurn.nodes.length > 0) {
      currentTurn.endTime = currentTurn.nodes[currentTurn.nodes.length - 1].timestamp;
    }
  }

  projectStoppedDispatches(messages, turns);
  projectAgentErrorRuns(messages, turns);
  markFeedbackEligibleNodes(turns);
  markRecoveredFailures(turns);
  dropSelfCorrectedWakeBounces(turns, messages);
  settleStoppedPartialNotes(turns);

  for (const turn of turns) {
    if (turn.endTime !== undefined) turn.endTime = Math.max(turn.endTime, turn.startTime);
  }

  return {
    sessionId,
    turns,
    activeTurnIndex,
  };
  });
}

/** 按 taskId 倒查发起这个后台任务的轮（delegate_task 等工具结果里的 sessionTask.tasks）。 */
function findDelegatedTaskTurn(turns: TraceTurn[], taskId: string | undefined): TraceTurn | undefined {
  if (!taskId) return undefined;
  return [...turns].reverse().find((turn) => turn.nodes.some((node) => {
    const tasks = (node.toolCall?.metadata?.sessionTask as { tasks?: Array<{ taskId?: string }> } | undefined)?.tasks;
    return tasks?.some((task) => task.taskId === taskId);
  }));
}

/** 按 workItemId 倒查最近的 voiceDispatch 派活轮（matched-turn 挂轮策略专用）。 */
function findVoiceWorkTurn(turns: TraceTurn[], workItemId: string | undefined): TraceTurn | undefined {
  if (!workItemId) return undefined;
  return [...turns]
    .reverse()
    .find((turn) => turn.nodes.some((n) => n.metadata?.voiceDispatch?.workItemId === workItemId));
}

/**
 * 开发档判定：与 typedInvoke.shouldValidateResponse 同例——Vite dev build 为 true，
 * 单测/Node 环境兜底 NODE_ENV。生产档对未登记键维持现状静默跳过。
 */
function isDevBuild(): boolean {
  const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env;
  if (env && typeof env.DEV === 'boolean') return env.DEV;
  return typeof process !== 'undefined' && process.env?.NODE_ENV !== 'production';
}

/**
 * 未登记哨兵（P0-2）：role:'system' 消息带了「事件性」metadata 键却没在登记表里，
 * 说明有人新写了用户可见事件却漏了登记——开发档立刻报错（契约测试同步报红），
 * 不再像 #908 那样静默丢到 11 个 PR 后才被真机撞见。生产档按现状跳过，不改线上行为。
 */
function reportUnregisteredSystemEventMetadata(msg: Message): void {
  if (!msg.metadata || !isDevBuild()) return;
  const keys = findUnregisteredSystemEventKeys(msg.metadata);
  if (keys.length === 0) return;
  console.error(
    `[useTurnProjection] role:'system' 消息带未登记的 metadata 键：${keys.join(', ')}（消息 ${msg.id}）。`
    + '若是用户可见事件，请在 shared/contract/systemEventRegistry 的 USER_VISIBLE_SYSTEM_EVENT_REGISTRY 登记；'
    + '若是内部投影，登记进 INTERNAL_SYSTEM_METADATA_KEYS。生产档按现状跳过。',
  );
}

/**
 * X5.5-D5：把「语音通话摘要」节点钉到所在轮的末尾。
 * 语音派出的 run 被刻意设计为活得比通话久，挂断后 run 的收尾文本 timestamp 晚于
 * 摘要卡的 endedAt，摘要卡因此不在这通 episode 的最后。这里只动展示层节点顺序，
 * 不改落库时序；摘要卡恒排在本轮这通电话的内容之后。钉钉是幂等的。
 */
function pinVoiceCallSummaryToEpisodeEnd(turns: TraceTurn[]): void {
  for (const turn of turns) {
    const summaryNodes = turn.nodes.filter((node) => node.subtype === 'voice_call_summary');
    if (summaryNodes.length === 0) continue;
    if (turn.nodes[turn.nodes.length - 1]?.subtype === 'voice_call_summary') continue;
    turn.nodes = turn.nodes
      .filter((node) => node.subtype !== 'voice_call_summary')
      .concat(summaryNodes);
  }
}

/** 轮尾的「真实内容节点」：跳过钉尾的通话摘要卡（D5），active/流式判断不看它。 */
function lastNonVoiceSummaryNode(turn: TraceTurn): TraceNode | undefined {
  for (let index = turn.nodes.length - 1; index >= 0; index -= 1) {
    const node = turn.nodes[index];
    if (node.subtype !== 'voice_call_summary') return node;
  }
  return undefined;
}

function markFeedbackEligibleNodes(turns: TraceTurn[]): void {
  for (const turn of turns) {
    let eligibleNode: TraceNode | undefined;
    for (const node of turn.nodes) {
      if (node.type === 'tool_call') {
        eligibleNode = undefined;
        continue;
      }

      if (node.type === 'assistant_text' && !node.metadata?.mailboxFollowUp && !node.metadata?.mailboxWait && node.content.trim().length > 0) {
        eligibleNode = node;
      }
    }

    for (const node of turn.nodes) {
      if (node.type === 'assistant_text') {
        node.feedbackEligible = turn.status === 'completed' && node === eligibleNode;
      }
    }
  }
}

/**
 * 结局优先：若一次失败的工具调用之后，同一轮里又出现了"成功标志"（成功的工具调用，
 * 或非空的助手正文/最终答案），说明这次失败已被恢复——标记 recovered，让 UI 把它降级
 * 为安静脚注，而不是用最差的中间步骤顶着红色 failed 当整轮头条。
 *
 * 降级只在三种情况下发生，别的失败一律照原样红着：
 *  1. 【联网检索类工具】（web search / fetch）之后出现任意成功标志——这类"换搜索源/
 *     换抓取方式重试"是常态恢复模式；
 *  2. 【Edit】之后出现**同一处**编辑成功——判据是 editKey（路径 + 编辑项列表
 *     （old/new/replace_all，多 item 按序）全等，形状经 normalizeEditArgs 归一，
 *     兼容注册的 edits[] 形状与 legacy edit_file 平铺形状），不是"后面有别的成功
 *     就算"。Edit 的失败多半是独立真错误，只有当模型确实把同一处改成功了，那次
 *     失败才算被自己收尾；
 *  3. 【系统关卡封口行】（metadata.bounced，见 failureRecovery.ts）。Bash 的真实失败不参与降级。
 */
function markRecoveredFailures(turns: TraceTurn[]): void {
  for (const turn of turns) {
    let laterSuccess = false;
    const successfulEdits = new Set<string>();
    const editKey = (tc: NonNullable<TraceNode['toolCall']>): string | null => {
      if (!/^(edit|edit_file)$/i.test(tc.name)) return null;
      const normalized = normalizeEditArgs(tc.args);
      if (!normalized) return null;
      return JSON.stringify([
        normalized.filePath.replace(/^\.\//, ''),
        normalized.edits.map((item) => [item.oldText, item.newText, item.replaceAll]),
      ]);
    };
    // 从后往前扫：到达某个失败工具节点时，laterSuccess 已反映它"之后"是否出现过成功标志。
    for (let i = turn.nodes.length - 1; i >= 0; i -= 1) {
      const node = turn.nodes[i];
      const key = node.toolCall ? editKey(node.toolCall) : null;
      if (key && node.toolCall?.success === false && successfulEdits.has(key)
        && node.toolCall.metadata?.code !== 'GOAL_COMPLETION_BATCH_SKIPPED') node.toolCall.recovered = true;
      if (key && node.toolCall?.success === true) successfulEdits.add(key);
      const isSuccessMarker =
        (node.type === 'assistant_text' && Boolean(node.content?.trim())) ||
        (node.type === 'tool_call' && node.toolCall?.success === true);
      if (
        node.type === 'tool_call' &&
        node.toolCall?.success === false &&
        laterSuccess &&
        isRecoverableAfterLaterSuccess(node.toolCall)
      ) {
        node.toolCall.recovered = true;
      }
      if (isSuccessMarker) laterSuccess = true;
    }
  }
}

export function useTurnProjection(
  messages: Message[],
  sessionId: string | null,
  isProcessing: boolean,
  launchRequests: SwarmLaunchRequest[] = [],
  neoWorkCards: NeoWorkCardDetail[] = [],
): TraceProjection {
  return useMemo(
    () => projectTurns(messages, sessionId, isProcessing, launchRequests, neoWorkCards),
    [messages, sessionId, isProcessing, launchRequests, neoWorkCards],
  );
}
