import type { Message } from '../../shared/contract';

type HistoryRow = Pick<Message, 'id' | 'role' | 'compaction' | 'visibility' | 'isMeta'>;

function isActive(message: HistoryRow): boolean {
  return !message.isMeta && message.visibility !== 'rewound';
}

/** Project only at inference time. Even a superseded marker can cover earlier originals. */
export function projectInferenceHistory<T extends HistoryRow>(messages: readonly T[]): T[] {
  const active = messages.filter(isActive);
  const covered = new Set<string>();
  for (const message of active) {
    if (message.role !== 'system' || message.compaction?.type !== 'compaction') continue;
    const ids = message.compaction.compactedMessageIds;
    if (Array.isArray(ids)) {
      for (const id of ids) covered.add(id);
    }
  }
  return covered.size ? active.filter(message => !covered.has(message.id)) : active;
}

/** A claimed run continues its existing input, unlike a new turn with a fresh prompt. */
export function projectResumeHistory(messages: Message[], clientMessageId: string, runId: string) {
  // Validate against the unabridged active ledger so coverage cannot hide a later user.
  const sourceIndex = messages.findIndex(message =>
    isActive(message) && message.role === 'user' && message.id === clientMessageId);
  const source = messages[sourceIndex];
  if (!source) throw new Error(`Durable run ${runId} source message ${clientMessageId} is unavailable`);
  if (messages.slice(sourceIndex + 1).some(message => isActive(message) && message.role === 'user')) {
    throw new Error(`Durable run ${runId} resume history cannot contain a later user message after ${clientMessageId}`);
  }
  const inferenceMessages = projectInferenceHistory(messages);
  if (!inferenceMessages.includes(source)) {
    // Match compactionSurvivors for a single instruction spanning many tool rounds.
    const marker = inferenceMessages.findLastIndex(message => message.role === 'system' && message.compaction);
    inferenceMessages.splice(marker + 1, 0, source);
  }
  return { source, inferenceMessages };
}
