import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import { useAppStore } from '../../../stores/appStore';

/** Starter cards and retries are sent outside the composer. They also go to the expert picked for the next message. */
export function addressToNextExpert(
  envelope: ConversationEnvelope,
  sessionId: string | null,
): ConversationEnvelope {
  const { activeAgentId, activeAgentOwnerId, activeAgentSessionKey } = useAppStore.getState();
  if (!activeAgentOwnerId || activeAgentSessionKey !== sessionId || activeAgentId === activeAgentOwnerId) return envelope;
  return { ...envelope, context: { ...envelope.context, preferredAgentId: activeAgentId } };
}

/** The choice covers one message, so sending, queueing, steering and retrying all end here once accepted. */
export function consumeDeliveredNextExpert(
  sessionId: string | null | undefined,
  envelope: ConversationEnvelope,
): void {
  if (sessionId) useAppStore.getState().consumeNextExpert(sessionId, envelope.context?.preferredAgentId);
}
