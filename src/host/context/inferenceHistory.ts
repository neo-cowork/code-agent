import type { Message } from '../../shared/contract';
import { isEnvAssistNoticeMessage, isGoalNoticeMessage } from '../../shared/contract/message';

type HistoryRow = Pick<Message, 'id' | 'role' | 'compaction' | 'visibility' | 'isMeta' | 'metadata'>;
type Compaction = NonNullable<Message['compaction']>;

/**
 * A row the model may see again. Hidden rows and rewound rows are out, and so is a
 * row that only draws something on screen: a goal card and an environment card stay
 * in storage for the UI. An environment card sent to a model is an empty assistant
 * turn; right before the reminder that ends every request, the model can take that
 * reminder for a new user message.
 */
export function isInferenceHistoryMessage(message: HistoryRow): boolean {
  return !message.isMeta && message.visibility !== 'rewound'
    && !isGoalNoticeMessage(message) && !isEnvAssistNoticeMessage(message);
}

/** An active marker that names the rows it compacted; one without the list covers nothing. */
function boundaryOf(message: HistoryRow): Compaction | null {
  if (!isInferenceHistoryMessage(message) || message.role !== 'system' || message.compaction?.type !== 'compaction') return null;
  return Array.isArray(message.compaction.compactedMessageIds) ? message.compaction : null;
}

/** A manual commit rewrites storage: everything it compacted is gone except what it kept. */
function namesSurvivorsByStorage(compaction: Compaction): boolean {
  return compaction.source === 'manual_current' || compaction.source === 'manual_from_message';
}

/**
 * Drop what persisted boundaries cover and put each marker back where the commit left it.
 * Storage files a marker behind the rows it kept: an append-only commit writes it last, and
 * a rewrite stamps it newest while survivors keep their old timestamps. So a marker goes in
 * front of the survivors it names (an older manual marker is read back by what is still
 * stored) and in front of the rows it preserved, in stored order. A row is covered only by a
 * later marker, and the newest marker that keeps a row decides where it goes. Rows no
 * boundary names are returned untouched.
 */
export function applyInferenceBoundary<T extends HistoryRow>(messages: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const message of messages) {
    if (!byId.has(message.id)) byId.set(message.id, message);
  }
  const boundaries: Array<{ marker: T; covered: Set<string>; survivors: Set<string>; preserved: Set<string> }> = [];
  for (const marker of messages) {
    const compaction = boundaryOf(marker);
    if (!compaction) continue;
    const covered = new Set(compaction.compactedMessageIds);
    boundaries.push({
      marker,
      covered,
      survivors: new Set(compaction.survivorMessageIds
        ?? (namesSurvivorsByStorage(compaction) ? [...covered].filter(id => byId.has(id)) : [])),
      preserved: new Set(compaction.preservedMessageIds),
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
  const kept = (marker: T) => !isCovered(marker);
  const keeps = ({ survivors, preserved }: (typeof boundaries)[number], message: T) =>
    survivors.has(message.id) || preserved.has(message.id);
  // The newest kept marker that lists a row owns where the row goes.
  const ownerOf = (message: T) => boundaries
    .filter(boundary => keeps(boundary, message) && kept(boundary.marker))
    .at(-1)?.marker;
  const projected: T[] = [];
  const emitted = new Set<string>();
  const emit = (message: T) => {
    if (emitted.has(message.id)) return;
    emitted.add(message.id);
    projected.push(message);
  };
  for (const message of messages) {
    if (isCovered(message)) continue;
    const owner = ownerOf(message);
    if (owner && owner !== message) continue;
    emit(message);
    if (!boundaries.some(boundary => boundary.marker === message)) continue;
    for (const row of messages) {
      if (!isCovered(row) && ownerOf(row) === message) emit(row);
    }
  }
  return projected;
}

/** Project only at inference time. Even a superseded marker can cover earlier originals. */
export function projectInferenceHistory<T extends HistoryRow>(messages: readonly T[]): T[] {
  return applyInferenceBoundary(messages.filter(isInferenceHistoryMessage));
}

/** A claimed run continues its existing input, unlike a new turn with a fresh prompt. */
export function projectResumeHistory(messages: Message[], clientMessageId: string, runId: string) {
  // Validate against the unabridged active ledger so coverage cannot hide a later user.
  const sourceIndex = messages.findIndex(message =>
    isInferenceHistoryMessage(message) && message.role === 'user' && message.id === clientMessageId);
  const source = messages[sourceIndex];
  if (!source) throw new Error(`Durable run ${runId} source message ${clientMessageId} is unavailable`);
  if (messages.slice(sourceIndex + 1).some(message => isInferenceHistoryMessage(message) && message.role === 'user')) {
    throw new Error(`Durable run ${runId} resume history cannot contain a later user message after ${clientMessageId}`);
  }
  const inferenceMessages = projectInferenceHistory(messages);
  if (!inferenceMessages.includes(source)) {
    // An older marker does not name the instruction a commit kept; put it back in front of
    // the retained results, as compactionSurvivors did.
    const marker = inferenceMessages.findLastIndex(message => message.role === 'system' && message.compaction);
    inferenceMessages.splice(marker + 1, 0, source);
  }
  return { source, inferenceMessages };
}
