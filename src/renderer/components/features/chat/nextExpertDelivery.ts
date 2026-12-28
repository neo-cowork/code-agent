import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import type { QueuedInput } from '@shared/contract/queuedInput';
import { useAppStore } from '../../../stores/appStore';
import type { ChatSendDelivery } from '../../../utils/chatSendState';

type NextExpertDeliveryReceipt =
  | ChatSendDelivery
  | { outcome: 'queued'; acceptedPreferredAgentId?: string | null };

/** Starter cards and retries are sent outside the composer. They also go to the expert picked for the next message. */
export function addressToNextExpert(
  envelope: ConversationEnvelope,
  sessionId: string | null,
): ConversationEnvelope {
  const { activeAgentId, activeAgentOwnerId, activeAgentSessionKey } = useAppStore.getState();
  if (!activeAgentOwnerId || activeAgentSessionKey !== sessionId || activeAgentId === activeAgentOwnerId) return envelope;
  return { ...envelope, context: { ...envelope.context, preferredAgentId: activeAgentId } };
}

export function queuedRecordDelivery(
  record: Pick<QueuedInput, 'envelope'> | null | undefined,
): NextExpertDeliveryReceipt {
  if (!record?.envelope || typeof record.envelope !== 'object') {
    return { outcome: 'queued' };
  }
  const raw = record.envelope.context?.preferredAgentId;
  const preferredAgentId = typeof raw === 'string' ? raw.trim() : '';
  return {
    outcome: 'queued',
    acceptedPreferredAgentId: preferredAgentId.length > 0 ? preferredAgentId : null,
  };
}

function resolveConfirmedNextExpert(
  submittedEnvelope: ConversationEnvelope,
  delivery: NextExpertDeliveryReceipt | undefined,
): string | null {
  if (!delivery) return null;
  const rawSubmitted = submittedEnvelope.context?.preferredAgentId;
  const submittedAgentId = typeof rawSubmitted === 'string' ? rawSubmitted.trim() : '';
  if (!submittedAgentId) return null;
  if (delivery.outcome === 'sent') return submittedAgentId;
  if (delivery.outcome !== 'queued') return null;
  // undefined = field missing (unconfirmed), null = confirmed no expert, other string = kept record for another expert.
  if (delivery.acceptedPreferredAgentId !== submittedAgentId) return null;
  return delivery.acceptedPreferredAgentId;
}

/**
 * The choice covers one message, so every delivery route ends here. A steered message joins the answer already
 * running and never reaches the picked expert, so the choice stays for the message after it. A queued outcome
 * only consumes the choice when the host-accepted record confirms the same expert.
 */
export function consumeDeliveredNextExpert(
  sessionId: string | null | undefined,
  envelope: ConversationEnvelope,
  delivery: NextExpertDeliveryReceipt | undefined,
): void {
  if (!sessionId) return;
  const acceptedAgentId = resolveConfirmedNextExpert(envelope, delivery);
  if (!acceptedAgentId) return;
  useAppStore.getState().consumeNextExpert(sessionId, acceptedAgentId);
}
