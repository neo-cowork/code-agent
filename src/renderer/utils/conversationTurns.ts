import type { TraceProjection, TraceTurn } from '@shared/contract/trace';

/** History entries such as confirmation receipts never own run state or output. */
export function getLastConversationTurnIndex(turns: readonly TraceTurn[]): number {
  return turns.findLastIndex((turn) => !turn.standalone);
}

/** 时间分隔线只按对话轮量间隔：独立条目（确认回执、目标开始卡）夹在中间不算一轮。 */
export function getPreviousConversationTurn<T extends { standalone?: boolean }>(
  turns: readonly T[],
  index: number,
): T | null {
  for (let at = index - 1; at >= 0; at -= 1) {
    if (!turns[at].standalone) return turns[at];
  }
  return null;
}

export function getActiveConversationTurnIndex(projection: TraceProjection): number {
  const index = projection.activeTurnIndex;
  return index >= 0 && projection.turns[index] && !projection.turns[index].standalone ? index : -1;
}

/** Keep step outcomes scoped to the latest user request, for both trace nodes and stored messages. */
export function latestUserTurnItems<T>(items: readonly T[], isUser: (item: T) => boolean): readonly T[] {
  const index = items.findLastIndex(isUser);
  return index < 0 ? items : items.slice(index);
}
