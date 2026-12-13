import type { Message, ToolCall } from '@shared/contract';
import { streamInterruptionReasonFromContent } from '../../../utils/streamInterruptionPresentation';
import { stripStreamRecoveryMarker } from '../../../utils/streamRecoveryMessage';
import { buildCloseAfterSealedTools } from './hostSealedTurnMessage';
import type { AssistantMessagePayload, ConversationStreamEventActions } from './streamEventTypes';
import type { ConversationStreamState } from './useConversationStreamEffects';

function mergeCommittedToolCalls(
  existingToolCalls: ToolCall[] | undefined,
  incomingToolCalls: ToolCall[] | undefined,
): ToolCall[] | undefined {
  if (!incomingToolCalls || incomingToolCalls.length === 0) return existingToolCalls;
  if (!existingToolCalls || existingToolCalls.length === 0) return incomingToolCalls;
  const fromEvent = new Map<string, ToolCall>(
    incomingToolCalls.map((tc) => [tc.id, tc] as [string, ToolCall]),
  );
  const merged = existingToolCalls.map((existing) => {
    const fresh = fromEvent.get(existing.id);
    if (!fresh) return existing;
    return {
      ...existing,
      shortDescription: fresh.shortDescription ?? existing.shortDescription,
      stepLabel: fresh.stepLabel ?? existing.stepLabel,
      targetContext: fresh.targetContext ?? existing.targetContext,
      expectedOutcome: fresh.expectedOutcome ?? existing.expectedOutcome,
      guiTakeoverDisclosure: fresh.guiTakeoverDisclosure ?? existing.guiTakeoverDisclosure,
      arguments: fresh.arguments ?? existing.arguments,
    };
  });
  const existingIds = new Set(existingToolCalls.map((tc) => tc.id));
  const newOnes = incomingToolCalls.filter((tc) => !existingIds.has(tc.id));
  return newOnes.length > 0 ? [...merged, ...newOnes] : merged;
}

function buildCommittedMetadata(
  draftMetadata: Message['metadata'],
  incomingMetadata: AssistantMessagePayload['metadata'],
  preservedTurnId: string | undefined,
): Message['metadata'] | undefined {
  if (!incomingMetadata && !preservedTurnId) return undefined;
  const turnId = incomingMetadata?.correlation?.turnId
    ?? draftMetadata?.correlation?.turnId
    ?? preservedTurnId;
  const traceId = incomingMetadata?.correlation?.traceId
    ?? draftMetadata?.correlation?.traceId;
  const correlation = turnId
    ? { turnId, ...(traceId ? { traceId } : {}) }
    : undefined;
  return {
    ...draftMetadata,
    ...incomingMetadata,
    ...(correlation ? { correlation } : {}),
  };
}

export function applyCommittedAssistantMessage(input: {
  messageData: AssistantMessagePayload;
  state: ConversationStreamState;
  actions: ConversationStreamEventActions;
  resolveStreamTargetId: (
    state: ConversationStreamState,
    targetMessageId: string | null | undefined,
  ) => string | null | undefined;
  mergeCommittedAssistantContent: (existingContent: string, committedContent: string) => string;
  now: () => number;
}): void {
  const {
    messageData,
    state,
    actions,
    resolveStreamTargetId,
    mergeCommittedAssistantContent,
    now,
  } = input;
  const freshMessages = actions.getMessages();
  const explicitTurnId = messageData.turnId ?? messageData.metadata?.correlation?.turnId;
  const targetMessageId = resolveStreamTargetId(state, explicitTurnId || state.currentTurnMessageId);
  const targetMessage = targetMessageId
    ? (freshMessages.find((m) => m.id === targetMessageId)
      ?? (explicitTurnId
        ? freshMessages.findLast((m) => m.role === 'assistant'
          && m.metadata?.correlation?.turnId === explicitTurnId
          && !state.committedAssistantMessageIds.has(m.id))
        : undefined))
    : freshMessages[freshMessages.length - 1];

  if (targetMessage?.role === 'assistant') {
    if (messageData.id && messageData.id !== targetMessage.id
      && freshMessages.some((message) => message.id === messageData.id)) {
      return;
    }
    const close = buildCloseAfterSealedTools({ draft: targetMessage, commit: messageData, now: now() });
    if (close) {
      actions.addMessage(close);
      state.committedAssistantMessageIds.add(close.id);
      state.currentTurnMessageId = close.id;
      return;
    }
    state.committedAssistantMessageIds.add(targetMessage.id);
    if (messageData.id) state.committedAssistantMessageIds.add(messageData.id);
    // 续答终稿落到分段消息 = 恢复完成，消除断流信号（B1 同消息 commit 同理）
    actions.notifyStreamResumeActivity?.(targetMessage.id);
    // Tool preludes and interruption markers keep the live turn ID while parked;
    // persisted non-interrupted replies adopt the DB row ID while keeping correlation.turnId.
    const replyId = messageData.id && !messageData.toolCalls?.length
      && messageData.content?.trim() && !streamInterruptionReasonFromContent(messageData.content)
      ? messageData.id
      : targetMessage.id;
    if (state.currentTurnMessageId === targetMessage.id) state.currentTurnMessageId = replyId;
    const mergedToolCalls = mergeCommittedToolCalls(targetMessage.toolCalls, messageData.toolCalls);
    const recoveryTurnId = targetMessage.metadata?.streamRecovery?.turnId;
    const recoveryUpdate = stripStreamRecoveryMarker(targetMessage);
    const draftMetadata = 'metadata' in recoveryUpdate ? recoveryUpdate.metadata : targetMessage.metadata;
    const preservedTurnId = replyId !== targetMessage.id
      ? (messageData.metadata?.correlation?.turnId
        ?? draftMetadata?.correlation?.turnId
        ?? recoveryTurnId
        ?? explicitTurnId)
      : undefined;
    const mergedMetadata = buildCommittedMetadata(draftMetadata, messageData.metadata, preservedTurnId);

    actions.updateMessage(targetMessage.id, {
      ...recoveryUpdate,
      id: replyId,
      ...(mergedMetadata ? { metadata: mergedMetadata } : {}),
      timestamp: Math.max(targetMessage.timestamp, now()),
      content: mergeCommittedAssistantContent(targetMessage.content || '', messageData.content || ''),
      toolCalls: mergedToolCalls,
      ...(messageData.reasoning !== undefined ? { reasoning: messageData.reasoning } : {}),
      ...(messageData.thinking !== undefined ? { thinking: messageData.thinking } : {}),
      ...(messageData.isMeta !== undefined ? { isMeta: messageData.isMeta } : {}),
      ...(messageData.contentParts ? { contentParts: messageData.contentParts } : {}),
      ...(messageData.artifacts ? { artifacts: messageData.artifacts } : {}),
      ...(messageData.modelDecision ? { modelDecision: messageData.modelDecision } : {}),
    });
    return;
  }

  // 若续跑的 turn_start 未建出草稿（或草稿被在途会话加载覆盖），宿主已落库的终稿仍必须追加上屏，不能静默丢弃让原标签页停在旧半截。
  if (!messageData.id || freshMessages.some((message) => message.id === messageData.id)) return;
  if (!messageData.content?.trim() && !messageData.toolCalls?.length) return;
  const fallbackMetadata = buildCommittedMetadata(undefined, messageData.metadata, explicitTurnId);
  const committed: Message = {
    id: messageData.id,
    role: 'assistant',
    content: messageData.content ?? '',
    timestamp: now(),
    ...(messageData.toolCalls?.length ? { toolCalls: messageData.toolCalls } : {}),
    ...(messageData.reasoning !== undefined ? { reasoning: messageData.reasoning } : {}),
    ...(messageData.thinking !== undefined ? { thinking: messageData.thinking } : {}),
    ...(messageData.isMeta !== undefined ? { isMeta: messageData.isMeta } : {}),
    ...(messageData.contentParts ? { contentParts: messageData.contentParts } : {}),
    ...(messageData.artifacts ? { artifacts: messageData.artifacts } : {}),
    ...(messageData.modelDecision ? { modelDecision: messageData.modelDecision } : {}),
    ...(fallbackMetadata ? { metadata: fallbackMetadata } : {}),
  };
  actions.addMessage(committed);
  state.committedAssistantMessageIds.add(committed.id);
  if (explicitTurnId) state.committedAssistantMessageIds.add(explicitTurnId);
  state.currentTurnMessageId = committed.id;
}
