import type { Message } from '../../../../shared/contract/message';
import { encodeGoalNotice, type GoalNoticePayload } from '../../../../shared/contract/goalNotice';
import { generateMessageId } from '../../../../shared/utils/id';

/** Local-only start and abort notices. The host emits the durable completion receipt. */
export function buildGoalNoticeMessage(payload: GoalNoticePayload): Message {
  return {
    id: generateMessageId(),
    role: 'system',
    source: 'goal',
    content: encodeGoalNotice(payload),
    timestamp: Date.now(),
  };
}
