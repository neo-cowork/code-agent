import type { Message, StreamRecoverySnapshot } from '@shared/contract';
import type { StreamingMessageDelta } from '../stores/streamingMessageAccumulatorStore';
import { deriveStreamInterruptionReason, stripStreamBreakMarker } from './streamInterruptionPresentation';
import { getStreamRecoveryTurnEnd } from './streamRecoveryMessage';
import { PROTOCOL_MARKERS } from './stoppedPartialYield';
import { isToolResultEcho } from '@shared/toolResultEcho';

export function hasInterruptedReplyBody(content: string): boolean {
  const body = stripStreamBreakMarker(content).replace(PROTOCOL_MARKERS, '').trim();
  return body !== '' && !isToolResultEcho(body);
}

/**
 * 中断决策槽只在流真正断掉时出现。
 * AGENT_STREAM_SNAPSHOT_REQUIRED 会在活 run 中途把 incomplete snapshot 灌回
 * sessionStore；那是续接证据，不是「上次回复已中断」。活轮还在出 token 时
 * 再亮 DecisionSlot，Continue 会把同一句再交一次。
 */
export function deriveStreamInterruptionDecision(
  streamSnapshot: StreamRecoverySnapshot | null,
  retryMessage: Message | null,
  isLiveTurn: boolean,
  messages: Message[] = [],
  visibleDeltas: Readonly<Record<string, Pick<StreamingMessageDelta, 'contentDelta'>>> = {},
): { snapshot: StreamRecoverySnapshot; retryMessage: Message; hasPartialText: boolean } | null {
  if (isLiveTurn) return null;
  if (!streamSnapshot || !retryMessage) return null;
  const turnEnd = getStreamRecoveryTurnEnd(messages, streamSnapshot);
  const throughTurn = messages.slice(0, turnEnd);
  const userIndex = throughTurn.findIndex((message) => message.id === retryMessage.id);
  // The recovery payload can predate both the visible delta and the Stop commit.
  const hasPartialText = hasInterruptedReplyBody(streamSnapshot.content)
    || (userIndex >= 0 && throughTurn.slice(userIndex + 1).some((message) => (
      message.role === 'assistant' && !message.isMeta && message.visibility !== 'rewound'
      && (message.metadata?.correlation?.turnId ?? message.id) === streamSnapshot.turnId
      && hasInterruptedReplyBody(message.content + (visibleDeltas[message.id]?.contentDelta ?? ''))
    )));
  return {
    snapshot: {
      ...streamSnapshot,
      interruptionReason: streamSnapshot.interruptionReason
        ?? deriveStreamInterruptionReason(throughTurn, streamSnapshot.turnId),
    },
    retryMessage,
    hasPartialText,
  };
}
