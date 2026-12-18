// ============================================================================
// streamRecoveryMessage - 重水化时把 host 的 StreamRecoverySnapshot 回填成一条
// 流式 assistant 消息（F4：生成中切会话再回来，已渲染内容消失）。
//
// 关键设计：回填消息的 id 直接用 snapshot.turnId。本轮剩余流式事件（stream_chunk /
// message_delta / message_snapshot / 'message'）都按 turnId 寻址
// （useConversationStreamEffects），重水化后 hook 的 currentTurnMessageId 已丢、
// DB 消息 id 是 host messageId ≠ turnId —— 只有让回填消息 id === snapshot.turnId，
// 后续事件才能自然命中同一条消息无缝续接，不需要额外映射表。
// ============================================================================

import type { Message, MessageMetadata, SessionStatus, StreamInterruptionReason, ToolCall } from '@shared/contract';
import type { StreamRecoverySnapshot } from '@shared/contract/session';
import {
  deriveStreamInterruptionReason,
  isPersistedStreamInterruptionMessage,
  streamInterruptionReasonFromContent,
} from './streamInterruptionPresentation';
import {
  advanceTurnWatermarkOnMerge,
  clearHydratedTurnWatermark,
  recordHydratedSegmentSnapshot,
} from '../stores/streamTurnWatermark';

/** metadata 标记：这条 assistant 消息是从 streamSnapshot 回填的（非 DB 落库消息）。 */
const STREAM_RECOVERY_META_KEY = 'streamRecovery';

/** A live snapshot can carry the recovery marker while the run continues. */
export function resolveRecoveryInterruptionReason(
  metadata: MessageMetadata | undefined,
  sessionLive: boolean,
): StreamInterruptionReason | undefined {
  return metadata?.streamInterruptionReason
    ?? (!sessionLive && metadata?.[STREAM_RECOVERY_META_KEY] ? 'app-restart' : undefined);
}

const TERMINAL_RECOVERY_SESSION_STATUSES: ReadonlySet<SessionStatus> = new Set([
  'completed',
  'cancelled',
  'error',
  'interrupted',
  'orphaned',
  'idle',
]);

/**
 * session.load 可能撞在「终态已落库、run registry 尚未释放」的尾窗。此时 activeRun
 * 只是清理中的内存残影，不能重新点亮 renderer 的 active turn 与侧栏 spinner。
 */
export function isTerminalRecoverySessionStatus(
  status: SessionStatus | null | undefined,
): boolean {
  return Boolean(status && TERMINAL_RECOVERY_SESSION_STATUSES.has(status));
}

export function isSessionActiveForStreamRecovery(session: {
  activeRun?: boolean;
  status?: SessionStatus;
}): boolean {
  // Background session-work runs can be running outside the primary run registry.
  const isRunning = session.activeRun === true || session.status === 'running';
  return isRunning && !isTerminalRecoverySessionStatus(session.status);
}

export function isStreamRecoveryMessage(message: Message, turnId?: string): boolean {
  const marker = message.metadata?.[STREAM_RECOVERY_META_KEY];
  if (!marker) return false;
  return turnId === undefined || marker.turnId === turnId;
}

/**
 * 撤掉一条消息上的 streamRecovery / streamInterruptionReason 标记，返回可直接并进
 * updateMessage 的局部更新。没标记时返回空对象（无操作）。
 *
 * 标记只在「这轮流真的断了、只剩快照回放」时有效。活 run 中途的快照重灌
 * （AGENT_STREAM_SNAPSHOT_REQUIRED）会把非 final 快照回填成 recovery 消息，之后
 * 同一轮继续出 delta、正常 commit —— commit 或合并仍在运行的草稿时清掉标记，
 * 避免把成功的工具步渲染成「应用重启时中断」。
 */
export function stripStreamRecoveryMarker(
  message: Pick<Message, 'metadata'>,
): Partial<Message> {
  if (!message.metadata?.[STREAM_RECOVERY_META_KEY]) return {};
  const {
    streamInterruptionReason: _reason,
    [STREAM_RECOVERY_META_KEY]: _marker,
    ...rest
  } = message.metadata;
  return { metadata: Object.keys(rest).length > 0 ? rest : undefined };
}

/** snapshot.toolCalls[].arguments 是原始字符串，流式中断时可能是半截 JSON。 */
function parseSnapshotToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 流式中断常留下半截 JSON。完整的前置字符串字段仍是可信快照证据，尤其是
    // Write/Edit 的 file_path；若整段 parse 失败就全部丢弃，reload 后只能退成无文件名文案。
    const recovered: Record<string, unknown> = {};
    const completeStringProperty = /"((?:\\.|[^"\\])*)"\s*:\s*"((?:\\.|[^"\\])*)"/gu;
    for (const match of raw.matchAll(completeStringProperty)) {
      try {
        const key = JSON.parse(`"${match[1]}"`) as string;
        recovered[key] = JSON.parse(`"${match[2]}"`) as string;
      } catch {
        // 单个字段转义损坏时跳过；其他已经完整的字段仍可用于恢复呈现。
      }
    }
    return recovered;
  }
  return {};
}

export function buildStreamRecoveryMessage(
  snapshot: StreamRecoverySnapshot,
  interruptionReason: StreamInterruptionReason | null = 'app-restart',
): Message {
  const toolCalls: ToolCall[] = snapshot.toolCalls
    .filter((toolCall) => Boolean(toolCall.name))
    .map((toolCall) => ({
      id: toolCall.id,
      name: toolCall.name,
      arguments: parseSnapshotToolArguments(toolCall.arguments),
    }));

  return {
    id: snapshot.turnId,
    role: 'assistant',
    content: snapshot.content,
    ...(snapshot.reasoning ? { reasoning: snapshot.reasoning } : {}),
    timestamp: snapshot.timestamp,
    toolCalls,
    metadata: {
      [STREAM_RECOVERY_META_KEY]: {
        turnId: snapshot.turnId,
        ...(typeof snapshot.deltaSeq === 'number' ? { deltaSeq: snapshot.deltaSeq } : {}),
        ...(typeof snapshot.streamSegment === 'number' ? { streamSegment: snapshot.streamSegment } : {}),
        ...(typeof snapshot.segmentBaseDeltaSeq === 'number'
          ? { segmentBaseDeltaSeq: snapshot.segmentBaseDeltaSeq }
          : {}),
      },
      ...(interruptionReason ? { streamInterruptionReason: interruptionReason } : {}),
    },
  };
}

/** Find the end of the conversation turn that produced the snapshot. */
export function getStreamRecoveryTurnEnd(messages: Message[], snapshot: StreamRecoverySnapshot): number {
  const matchingIndex = messages.findIndex((message) =>
    !isStreamRecoveryMessage(message)
    && (message.id === snapshot.turnId || message.metadata?.correlation?.turnId === snapshot.turnId),
  );
  const nextUserIndex = messages.findIndex((message, index) =>
    message.role === 'user'
    && !message.isMeta
    && message.visibility !== 'rewound'
    && !message.metadata?.memberInput
    && message.metadata?.workbench?.runtimeInputMode !== 'supplement'
    // Before the first assistant commit, the snapshot may be the only record of this iteration.
    && (matchingIndex >= 0 ? index > matchingIndex : message.timestamp > snapshot.timestamp),
  );
  return nextUserIndex < 0 ? messages.length : nextUserIndex;
}

function stripSnapshotInterruptionMarker(content: string): string {
  return content
    .replace(/\[cancelled\]|\[approval-withdrawn\]|\[未完成\s*[—-]\s*切换会话中断\]|\[\s*(?:连接中断|生成中断)\s*[—-]\s*部分回答已保留\s*\]/giu, '')
    .trim();
}

function hasPersistedInterruptedSnapshotTurn(
  turnPrefix: Message[],
  snapshot: StreamRecoverySnapshot,
  active: boolean,
): boolean {
  const snapshotBody = stripSnapshotInterruptionMarker(snapshot.content);
  // Each earlier B2 partial belongs to a completed segment, not to the
  // numbered continuation. A stop marker for this segment still wins.
  let priorBreaks = active && typeof snapshot.deltaSeq === 'number'
    && snapshot.deltaSeq > (snapshot.segmentBaseDeltaSeq ?? 0)
    && (snapshot.segmentBaseDeltaSeq ?? 0) > 0 ? snapshot.streamSegment ?? 0 : 0;
  for (let index = turnPrefix.length - 1; index >= 0; index -= 1) {
    const message = turnPrefix[index];
    if (message.role === 'user') break;
    if (isStreamRecoveryMessage(message) || !isPersistedStreamInterruptionMessage(message)) continue;
    const messageTurnId = message.metadata?.correlation?.turnId?.trim();
    if (messageTurnId) {
      if (messageTurnId !== snapshot.turnId) continue;
      if (priorBreaks > 0 && streamInterruptionReasonFromContent(message.content) === 'stream-break') {
        priorBreaks--;
        continue;
      }
      return true;
    }
    if (snapshotBody && stripSnapshotInterruptionMarker(message.content) === snapshotBody) {
      return true;
    }
  }
  return false;
}

export function mergeStreamSnapshotIntoMessages(
  messages: Message[],
  snapshot: StreamRecoverySnapshot | null | undefined,
  isSessionActive = false,
): Message[] {
  if (!snapshot || snapshot.isFinal) return messages;
  if (typeof snapshot.deltaSeq === 'number') {
    recordHydratedSegmentSnapshot({
      turnId: snapshot.turnId,
      deltaSeq: snapshot.deltaSeq,
      streamSegment: snapshot.streamSegment,
      segmentBaseDeltaSeq: snapshot.segmentBaseDeltaSeq,
      content: snapshot.content,
      reasoning: snapshot.reasoning,
    });
    advanceTurnWatermarkOnMerge(
      snapshot.turnId,
      snapshot.deltaSeq,
      snapshot.content.length,
      snapshot.reasoning.length,
    );
  } else {
    clearHydratedTurnWatermark(snapshot.turnId);
  }
  if (messages.some((message) => message.id === snapshot.turnId)) return messages;
  const hasToolCalls = snapshot.toolCalls.some((toolCall) => Boolean(toolCall.name));
  const hasPartial = Boolean(snapshot.content.trim() || snapshot.reasoning.trim()) || hasToolCalls;
  if (!hasPartial) return messages;
  const turnEnd = getStreamRecoveryTurnEnd(messages, snapshot);
  const turnPrefix = messages.slice(0, turnEnd);
  const persistedInterruptedTurn = hasPersistedInterruptedSnapshotTurn(turnPrefix, snapshot, isSessionActive);
  // 续跑起跑后（isSessionActive=true）在新 turn 落首包快照前，磁盘快照仍指向上一次已落库的
  // 停止 turn；无未决工具时其正文已在落库停止行里，再按活跃快照回填会造出第二份半截正文。
  if (isSessionActive && persistedInterruptedTurn && !hasToolCalls) return messages;
  return [
    ...turnPrefix,
    buildStreamRecoveryMessage(
      snapshot,
      // A resumed run can inherit its previous stop cause. An explicit restart
      // or an already-persisted interrupted turn still settles the snapshot.
      isSessionActive && !persistedInterruptedTurn && snapshot.interruptionReason !== 'app-restart'
        ? null
        : snapshot.interruptionReason ?? deriveStreamInterruptionReason(turnPrefix, snapshot.turnId),
    ),
    ...messages.slice(turnEnd),
  ];
}
