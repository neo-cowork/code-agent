import type { AgentEvent, GoalGateVerificationCard, Message } from '../../../shared/contract';
import { encodeGoalNotice } from '../../../shared/contract/goalNotice';
import { createLogger } from '../../services/infra/logger';

const logger = createLogger('GoalReceipt');

/** One receipt per run, shared by the live stream and the persisted session timeline. */
export function createGoalReceiptSink(options: {
  runId: string;
  goal: string;
  onEvent: (event: AgentEvent) => void;
  persistMessage?: (message: Message) => Promise<void>;
}) {
  const startedAt = Date.now();
  let card: GoalGateVerificationCard | undefined;
  let emitted = false;
  let pendingWrite: Promise<void> | undefined;

  return {
    onEvent(event: AgentEvent): void {
      options.onEvent(event);
      if (event.type === 'goal_gate' && !event.data.parentToolUseId && event.data.verificationCard) {
        card = event.data.verificationCard;
      }
      if (event.type !== 'goal_complete' || event.data.parentToolUseId || event.data.status !== 'met' || emitted) return;
      emitted = true;
      const { turns, tokensUsed, degraded, degradedReason } = event.data;
      const status = card?.status ?? 'not_run';
      const commandFailure = status === 'failed' || (status === 'not_run' && Boolean(card?.commands?.length));
      const timestamp = Date.now();
      const message: Message = {
        id: `goal-receipt:${options.runId}`,
        role: 'system',
        // Exclude the UI-only JSON from inference history, recap and visible-message counts.
        isMeta: true,
        timestamp,
        content: encodeGoalNotice({
          kind: 'met',
          goal: options.goal,
          turns,
          tokensUsed,
          durationMs: timestamp - startedAt,
          degraded,
          degradedReason: degraded && !commandFailure ? degradedReason : undefined,
          verificationCard: { status },
        }),
      };
      // Use the platform's existing message writer; a failed save must not hide the live receipt.
      if (options.persistMessage) {
        pendingWrite = (async () => {
          try {
            await options.persistMessage?.(message);
          } catch (error) {
            logger.warn('Could not save goal receipt', { messageId: message.id, error });
          }
        })();
      }
      options.onEvent({ type: 'message', data: message });
    },
    waitForWrite: () => pendingWrite,
  };
}
