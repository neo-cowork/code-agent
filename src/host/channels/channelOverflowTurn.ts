import type { ChannelMessage } from '../../shared/contract/channel';
import type { AgentRunOptions } from '../research/types';
import { OVERFLOW_QUEUE_REPLY_MAX_CHARS } from '../../shared/constants/sessionCommandCenter';

// Only the bridge can stamp this key. Object spreads preserve it, JSON and tool arguments cannot.
const overflowTurn = Symbol('channelOverflowTurn');

export interface ChannelOverflowTurn {
  senderId: string;
  messageId: string;
  content?: string;
}

// Resolve before cloud serialization drops the platform envelope. A merged turn has no single author.
export function originalChannelSender(message: ChannelMessage, partCount: number): string | undefined {
  if (partCount !== 1 || message.ingressAuth !== 'paired' || message.sender.isBot
    || !message.id || !message.sender.id.trim()) return undefined;
  const raw = message.raw;
  if (raw && typeof raw === 'object' && ('forward_origin' in raw || 'forward_date' in raw
    || 'forward_from' in raw || 'sender_chat' in raw)) return undefined;
  if (raw && typeof raw === 'object' && 'entities' in raw && Array.isArray(raw.entities)
    && raw.entities.some((entity: unknown) => entity && typeof entity === 'object' && 'type' in entity
      && (entity.type === 'blockquote' || entity.type === 'expandable_blockquote'))) return undefined;
  return message.sender.id;
}

export function channelOverflowOptions(message: ChannelMessage, senderId?: string) {
  if (!senderId || senderId !== message.sender.id || message.ingressAuth !== 'paired') return {};
  const turn: ChannelOverflowTurn = { senderId, messageId: message.id };
  const text = message.ownText ?? message.content;
  if (!message.attachments?.length && !message.forwardSpeakerLabels?.length
    && typeof text === 'string' && text.length <= OVERFLOW_QUEUE_REPLY_MAX_CHARS) {
    turn.content = text;
  }
  return { [overflowTurn]: turn };
}

export function readChannelOverflowTurn(
  options?: AgentRunOptions & { [overflowTurn]?: ChannelOverflowTurn },
): ChannelOverflowTurn | undefined {
  if (options?.channelGuest || options?.resumeExistingDurableRun || options?.parentRunId
    || options?.runRegistration === 'auxiliary' || options?.inputSource === 'automation') return undefined;
  return options?.[overflowTurn];
}
