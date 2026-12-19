import type { Message } from '../../shared/contract';

type HistoryRow = Pick<Message, 'id' | 'role' | 'compaction' | 'visibility' | 'isMeta'>;

function isActive(message: HistoryRow): boolean {
  return !message.isMeta && message.visibility !== 'rewound';
}

/** An active marker that names the rows it compacted; one without the list covers nothing. */
function boundaryOf(message: HistoryRow) {
  if (!isActive(message) || message.role !== 'system' || message.compaction?.type !== 'compaction') return null;
  return Array.isArray(message.compaction.compactedMessageIds) ? message.compaction : null;
}

/**
 * Drop what persisted boundaries cover, keeping order. A row is covered only in front of the
 * marker that names it: a commit that rewrites storage files its pinned survivors after the
 * marker, and an append-only marker lists the survivors it kept. Either way they follow their
 * marker, as they did at commit time. Rows a boundary does not name are returned untouched.
 */
export function applyInferenceBoundary<T extends HistoryRow>(messages: readonly T[]): T[] {
  const boundaries: Array<{ marker: T; covered: Set<string>; survivors: Set<string>; following: T[] }> = [];
  for (const marker of messages) {
    const compaction = boundaryOf(marker);
    if (!compaction) continue;
    const survivors = new Set(compaction.survivorMessageIds);
    boundaries.push({
      marker,
      covered: new Set(compaction.compactedMessageIds),
      survivors,
      following: [...survivors].flatMap(id => messages.filter(message => message.id === id)),
    });
  }
  if (boundaries.length === 0) return [...messages];
  const position = new Map(messages.map((message, index) => [message, index] as const));
  // Only a later marker can cover a row; it decides again about rows an earlier one kept.
  const isCovered = (message: T) => boundaries.some(({ marker, covered, survivors }) => {
    const markerIndex = position.get(marker);
    const messageIndex = position.get(message);
    return markerIndex !== undefined && messageIndex !== undefined
      && markerIndex > messageIndex && covered.has(message.id) && !survivors.has(message.id);
  });
  const projected: T[] = [];
  const emitted = new Set<string>();
  const emit = (message: T) => {
    if (emitted.has(message.id)) return;
    emitted.add(message.id);
    projected.push(message);
  };
  for (const message of messages) {
    if (isCovered(message)) continue;
    // A named survivor follows a marker that lists it and stays, wherever it is stored.
    if (boundaries.some(boundary => boundary.survivors.has(message.id) && !isCovered(boundary.marker))) continue;
    emit(message);
    for (const { marker, following } of boundaries) {
      if (marker === message) for (const survivor of following) {
        if (!isCovered(survivor)) emit(survivor);
      }
    }
  }
  return projected;
}

/** Project only at inference time. Even a superseded marker can cover earlier originals. */
export function projectInferenceHistory<T extends HistoryRow>(messages: readonly T[]): T[] {
  return applyInferenceBoundary(messages.filter(isActive));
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
