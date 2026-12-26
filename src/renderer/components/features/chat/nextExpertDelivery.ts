import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { useAppStore } from '../../../stores/appStore';
import type { ChatSendDelivery } from '../../../utils/chatSendState';

/** Starter cards and retries are sent outside the composer. They also go to the expert picked for the next message. */
export function addressToNextExpert(
  envelope: ConversationEnvelope,
  sessionId: string | null,
): ConversationEnvelope {
  const { activeAgentId, activeAgentOwnerId, activeAgentSessionKey } = useAppStore.getState();
  if (!activeAgentOwnerId || activeAgentSessionKey !== sessionId || activeAgentId === activeAgentOwnerId) return envelope;
  return { ...envelope, context: { ...envelope.context, preferredAgentId: activeAgentId } };
}

/**
 * The choice covers one message, so every delivery route ends here. A steered message joins the answer already
 * running and never reaches the picked expert, so the choice stays for the message after it.
 */
export function consumeDeliveredNextExpert(
  sessionId: string | null | undefined,
  envelope: ConversationEnvelope,
  outcome: ChatSendDelivery['outcome'] | undefined,
): void {
  if (!sessionId || (outcome !== 'sent' && outcome !== 'queued')) return;
  useAppStore.getState().consumeNextExpert(sessionId, envelope.context?.preferredAgentId);
}
