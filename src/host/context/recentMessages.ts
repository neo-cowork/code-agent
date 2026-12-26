import type { Message } from '../../shared/contract';

/** Index of the oldest of the `count` most recent messages. System messages do not count. 0 when there are fewer. */
export function recentMessagesStart(messages: ReadonlyArray<{ role: string }>, count: number): number {
  let remaining = count;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'system') continue;
    remaining -= 1;
    if (remaining <= 0) return index;
  }
  return 0;
}

/** Move a cut in the stored history back until no tool call is separated from its result. */
export function keepToolPairsTogether(messages: readonly Message[], start: number): number {
  const toolCallIndexes = new Map<string, number>();
  const toolResultIndexes = new Map<string, number>();
  messages.forEach((message, index) => {
    message.toolCalls?.forEach((call) => toolCallIndexes.set(call.id, index));
    message.toolResults?.forEach((result) => toolResultIndexes.set(result.toolCallId, index));
  });
  const toolCalls = Array.from(toolCallIndexes.entries());
  // Walk calls from newest to oldest so every boundary reduction is visible to
  // earlier call/result pairs in the same pass.
  let next = start;
  for (let index = toolCalls.length - 1; index >= 0; index -= 1) {
    const [toolCallId, callIndex] = toolCalls[index];
    const resultIndex = toolResultIndexes.get(toolCallId);
    if (resultIndex === undefined || (callIndex < next && next <= resultIndex)) {
      next = Math.min(next, callIndex);
    }
  }
  return next;
}
