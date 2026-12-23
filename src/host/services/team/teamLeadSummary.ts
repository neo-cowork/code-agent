import type { Message } from '@shared/contract';

const TEAM_SPAWN_TOOL_NAMES = new Set(['spawn_agent', 'AgentSpawn']);

export function selectPostTeamAssistantSummary(
  messages: Message[],
  options: {
    topicMessageId?: string;
    priorMessageIds: Set<string>;
    startedAt: number;
    teamCompletedAt?: number;
  },
): string {
  const topicIndex = options.topicMessageId
    ? messages.findIndex((message) => message.id === options.topicMessageId)
    : -1;
  let candidates = topicIndex >= 0
    ? messages.slice(topicIndex + 1)
    : messages.filter((message) => !(message.id && options.priorMessageIds.has(message.id)));
  const nextUserTurnIndex = candidates.findIndex((message) => message.role === 'user' && !message.isMeta);
  if (nextUserTurnIndex >= 0) {
    candidates = candidates.slice(0, nextUserTurnIndex);
  }

  let lastTeamSpawnIndex = -1;
  for (let i = 0; i < candidates.length; i += 1) {
    const toolCalls = candidates[i].toolCalls;
    if (Array.isArray(toolCalls) && toolCalls.some((tc) => TEAM_SPAWN_TOOL_NAMES.has(tc.name))) {
      lastTeamSpawnIndex = i;
    }
  }
  if (lastTeamSpawnIndex >= 0) {
    candidates = candidates.slice(lastTeamSpawnIndex + 1);
  }

  const assistantMessages = candidates.filter((message) => {
    if (message.role !== 'assistant' || message.isMeta) return false;
    if (typeof message.content !== 'string' || !message.content.trim()) return false;
    if (typeof message.timestamp === 'number') {
      if (message.timestamp < options.startedAt) return false;
      if (options.teamCompletedAt !== undefined && message.timestamp < options.teamCompletedAt) {
        return false;
      }
    }
    return true;
  });

  return assistantMessages.length > 0
    ? assistantMessages[assistantMessages.length - 1].content.trim()
    : '';
}
