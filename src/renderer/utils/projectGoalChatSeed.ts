import type { GoalRunInput } from '@shared/contract/appService';
import type { ConversationEnvelope } from '@shared/contract/conversationEnvelope';
import type { PendingProjectGoalChatSeed } from '../stores/appStore';
import { generateMessageId } from '@shared/utils/id';
import { buildDefaultGoalReview } from '../components/features/chat/ChatInput/parseGoalCommand';

export interface ProjectGoalChatStart {
  goalText: string;
  envelope: ConversationEnvelope;
  /** 开启话的消息 id：开始卡与宿主落库的开始行都由它派生。 */
  clientMessageId: string;
  runInit: {
    goal: string;
    maxTurns?: number;
    tokenBudget?: number;
  };
}

export function getProjectGoalSeedText(seed: PendingProjectGoalChatSeed): string {
  return seed.goal.goal?.trim() || seed.content.trim();
}

function normalizeGoal(seed: PendingProjectGoalChatSeed, goalText: string): GoalRunInput {
  const goal = {
    ...seed.goal,
    goal: goalText,
  };
  if (!goal.verify?.trim() && !goal.review?.trim()) {
    return {
      ...goal,
      review: buildDefaultGoalReview(goalText),
    };
  }
  return goal;
}

export function buildProjectGoalChatStart(
  seed: PendingProjectGoalChatSeed,
  baseEnvelope: ConversationEnvelope,
): ProjectGoalChatStart {
  const goalText = getProjectGoalSeedText(seed);
  const goal = normalizeGoal(seed, goalText);
  const clientMessageId = baseEnvelope.clientMessageId ?? generateMessageId();
  return {
    goalText,
    clientMessageId,
    envelope: {
      ...baseEnvelope,
      clientMessageId,
      content: seed.content,
      options: {
        ...(baseEnvelope.options ?? {}),
        goal,
      },
    },
    runInit: {
      goal: goalText,
      maxTurns: goal.maxTurns,
      tokenBudget: goal.budget,
    },
  };
}
