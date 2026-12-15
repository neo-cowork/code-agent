import type { Message } from '@shared/contract';
import type { StreamRecoverySnapshot } from '@shared/contract/session';

interface HydratedWatermarkRecord {
  watermark: number;
  minContentLength: number;
  minReasoningLength: number;
}

interface SequencedTurnDeltaEntry {
  deltaSeq: number;
  content: string;
  reasoning: string;
  unsequencedContentTail?: string;
  unsequencedReasoningTail?: string;
}

export interface StreamRedirectLookupState {
  currentTurnMessageId: string | null;
  segmentRedirectByTurn: Map<string, { segmentId: string; splitAtAttempt: number }>;
}

const MAX_TRACKED_TURNS = 256;
const MAX_DELTAS_PER_TURN = 2048;

const hydratedTurnWatermarks = new Map<string, HydratedWatermarkRecord>();
const turnSequencedDeltas = new Map<string, Map<number, SequencedTurnDeltaEntry>>();
const registeredLiveWatermarkMaps = new Set<Map<string, number>>();

function trimOldestKey<K, V>(map: Map<K, V>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function advanceMapForwardsOnly(map: Map<string, number>, turnKey: string, deltaSeq: number): void {
  const prev = map.get(turnKey);
  if (prev === undefined || deltaSeq > prev) {
    map.set(turnKey, deltaSeq);
  }
}

function messageBelongsToTurn(message: Message, turnKey: string): boolean {
  if (message.role !== 'assistant') return false;
  if (message.id === turnKey) return true;
  if (message.metadata?.correlation?.turnId === turnKey) return true;
  if (message.metadata?.streamRecovery?.turnId === turnKey) return true;
  return false;
}

export function registerLiveTurnWatermarkMap(map: Map<string, number>): () => void {
  registeredLiveWatermarkMaps.add(map);
  return () => {
    registeredLiveWatermarkMaps.delete(map);
  };
}

/**
 * Advance the per-turn deltaSeq watermark forwards-only when hydrating or
 * merging a numbered StreamRecoverySnapshot.
 */
export function advanceTurnWatermarkOnMerge(
  turnId: string | undefined,
  deltaSeq: number | undefined,
  contentLength: number,
  reasoningLength: number,
): void {
  const key = turnId?.trim();
  if (!key || typeof deltaSeq !== 'number' || !Number.isFinite(deltaSeq)) return;
  const existing = hydratedTurnWatermarks.get(key);
  const nextWatermark = existing ? Math.max(existing.watermark, deltaSeq) : deltaSeq;
  hydratedTurnWatermarks.delete(key);
  hydratedTurnWatermarks.set(key, {
    watermark: nextWatermark,
    minContentLength: contentLength,
    minReasoningLength: reasoningLength,
  });
  trimOldestKey(hydratedTurnWatermarks, MAX_TRACKED_TURNS);
  for (const liveMap of registeredLiveWatermarkMaps) {
    advanceMapForwardsOnly(liveMap, key, nextWatermark);
  }
}

export function clearHydratedTurnWatermark(turnId: string | undefined): void {
  const key = turnId?.trim();
  if (!key) return;
  hydratedTurnWatermarks.delete(key);
}

export function resetTurnStreamSequence(
  turnId: string | undefined,
  lastDeltaSeqByTurn?: Map<string, number>,
): void {
  const key = turnId?.trim();
  if (!key) return;
  hydratedTurnWatermarks.delete(key);
  turnSequencedDeltas.delete(key);
  lastDeltaSeqByTurn?.delete(key);
}

export function clearTurnSequencedDeltaBuffer(turnId: string | undefined): void {
  const key = turnId?.trim();
  if (!key) return;
  turnSequencedDeltas.delete(key);
}

export function clearAllTurnSequencedDeltaBuffers(): void {
  turnSequencedDeltas.clear();
  hydratedTurnWatermarks.clear();
}

export function resolveTurnKeyForStreamTarget(
  state: StreamRedirectLookupState,
  explicitTurnId?: string | null,
  explicitMessageId?: string | null,
): string | null {
  const findRedirectOrigin = (candidate: string): string => {
    for (const [turnId, redirect] of state.segmentRedirectByTurn.entries()) {
      if (redirect.segmentId === candidate) return turnId;
    }
    return candidate;
  };
  const trimmedTurn = explicitTurnId?.trim();
  if (trimmedTurn) return findRedirectOrigin(trimmedTurn);
  const candidate = explicitMessageId?.trim() || state.currentTurnMessageId?.trim();
  if (!candidate) return null;
  return findRedirectOrigin(candidate);
}

export function seedAndAcceptTurnDeltaSeq(
  lastDeltaSeqByTurn: Map<string, number>,
  turnKey: string | null | undefined,
  deltaSeq: unknown,
  messages: readonly Message[],
): boolean {
  if (typeof deltaSeq !== 'number' || !Number.isFinite(deltaSeq) || !turnKey) return true;

  const hydrated = hydratedTurnWatermarks.get(turnKey);
  if (hydrated !== undefined) {
    const turnMessages = messages.filter((message) => messageBelongsToTurn(message, turnKey));
    if (turnMessages.length > 0) {
      const matchesHydratedPayload = (hydrated.minContentLength === 0 && hydrated.minReasoningLength === 0)
        || turnMessages.some((message) => (
          (message.content?.length ?? 0) >= hydrated.minContentLength
          && (message.reasoning?.length ?? 0) >= hydrated.minReasoningLength
        ));
      if (matchesHydratedPayload) {
        advanceMapForwardsOnly(lastDeltaSeqByTurn, turnKey, hydrated.watermark);
      } else if (!lastDeltaSeqByTurn.has(turnKey)) {
        // Fresh unhydrated message with the same static turnId (e.g. isolated test reuse).
        hydratedTurnWatermarks.delete(turnKey);
      }
    }
  }

  const last = lastDeltaSeqByTurn.get(turnKey);
  if (last !== undefined && deltaSeq <= last) return false;
  lastDeltaSeqByTurn.set(turnKey, deltaSeq);
  return true;
}

export function recordTurnSequencedDelta(
  turnKey: string | null | undefined,
  deltaSeq: unknown,
  delta: { content?: string; reasoning?: string },
): void {
  if (typeof deltaSeq !== 'number' || !Number.isFinite(deltaSeq) || !turnKey) return;
  const content = delta.content ?? '';
  const reasoning = delta.reasoning ?? '';
  if (!content && !reasoning) return;
  let perTurn = turnSequencedDeltas.get(turnKey);
  if (!perTurn) {
    perTurn = new Map();
    turnSequencedDeltas.set(turnKey, perTurn);
    trimOldestKey(turnSequencedDeltas, MAX_TRACKED_TURNS);
  }
  const existing = perTurn.get(deltaSeq);
  if (existing) {
    perTurn.set(deltaSeq, {
      ...existing,
      deltaSeq,
      content: existing.content || content,
      reasoning: existing.reasoning || reasoning,
    });
  } else {
    perTurn.set(deltaSeq, { deltaSeq, content, reasoning });
    trimOldestKey(perTurn, MAX_DELTAS_PER_TURN);
  }
}

/**
 * Attaches an unsequenced flush fragment (such as BackgroundRunEventFilter
 * releasing a withheld trailing `_` / `__` at turn_end, error, or cancel) to
 * the turn's last accepted deltaSeq entry so snapshot rehydration preserves it.
 */
export function recordTurnUnsequencedTail(
  turnKey: string | null | undefined,
  lastAcceptedSeq: number | undefined,
  delta: { content?: string; reasoning?: string },
): void {
  if (!turnKey || typeof lastAcceptedSeq !== 'number' || !Number.isFinite(lastAcceptedSeq) || lastAcceptedSeq <= 0) {
    return;
  }
  const content = delta.content ?? '';
  const reasoning = delta.reasoning ?? '';
  if (!content && !reasoning) return;
  const perTurn = turnSequencedDeltas.get(turnKey);
  if (!perTurn || perTurn.size === 0) return;

  const findLatestEntryForField = (field: 'content' | 'reasoning'): SequencedTurnDeltaEntry | undefined => {
    let best: SequencedTurnDeltaEntry | undefined;
    for (const candidate of perTurn.values()) {
      if (candidate.deltaSeq > lastAcceptedSeq) continue;
      if (!candidate[field]) continue;
      if (!best || candidate.deltaSeq > best.deltaSeq) {
        best = candidate;
      }
    }
    return best ?? perTurn.get(lastAcceptedSeq);
  };

  if (content) {
    const target = findLatestEntryForField('content');
    if (target) target.unsequencedContentTail = (target.unsequencedContentTail ?? '') + content;
  }
  if (reasoning) {
    const target = findLatestEntryForField('reasoning');
    if (target) target.unsequencedReasoningTail = (target.unsequencedReasoningTail ?? '') + reasoning;
  }
}

function resolveUnsequencedFlushTailAtWatermark(
  baseText: string,
  sequencedChunk: string,
  flushTail: string | undefined,
): string {
  if (!flushTail || !sequencedChunk) return '';
  if (baseText.endsWith(sequencedChunk + flushTail)) return '';
  return baseText.endsWith(sequencedChunk) ? flushTail : '';
}

function findLatestFlushedEntryAtOrBelowWatermark(
  turnId: string,
  watermark: number,
  tailField: 'unsequencedContentTail' | 'unsequencedReasoningTail',
): SequencedTurnDeltaEntry | undefined {
  const perTurn = turnSequencedDeltas.get(turnId);
  if (!perTurn || perTurn.size === 0) return undefined;
  let best: SequencedTurnDeltaEntry | undefined;
  for (const entry of perTurn.values()) {
    if (entry.deltaSeq > watermark || !entry[tailField]) continue;
    if (!best || entry.deltaSeq > best.deltaSeq) {
      best = entry;
    }
  }
  return best;
}

function getSequencedDeltasAfter(turnId: string, watermark: number): SequencedTurnDeltaEntry[] {
  const perTurn = turnSequencedDeltas.get(turnId);
  if (!perTurn || perTurn.size === 0) return [];
  const entries: SequencedTurnDeltaEntry[] = [];
  for (const entry of perTurn.values()) {
    if (entry.deltaSeq > watermark) entries.push(entry);
  }
  entries.sort((a, b) => a.deltaSeq - b.deltaSeq);
  return entries;
}

function collectPostWatermarkExtras(
  turnId: string,
  watermark: number,
  baseContent: string,
  baseReasoning: string,
): {
  extraContent: string;
  extraReasoning: string;
  nextWatermark: number;
  hasExtras: boolean;
} {
  const contentFlushEntry = findLatestFlushedEntryAtOrBelowWatermark(turnId, watermark, 'unsequencedContentTail');
  const reasoningFlushEntry = findLatestFlushedEntryAtOrBelowWatermark(turnId, watermark, 'unsequencedReasoningTail');
  let extraContent = contentFlushEntry
    ? resolveUnsequencedFlushTailAtWatermark(baseContent, contentFlushEntry.content, contentFlushEntry.unsequencedContentTail)
    : '';
  let extraReasoning = reasoningFlushEntry
    ? resolveUnsequencedFlushTailAtWatermark(baseReasoning, reasoningFlushEntry.reasoning, reasoningFlushEntry.unsequencedReasoningTail)
    : '';
  const afterEntries = getSequencedDeltasAfter(turnId, watermark);
  for (const entry of afterEntries) {
    extraContent += entry.content + (entry.unsequencedContentTail ?? '');
    extraReasoning += entry.reasoning + (entry.unsequencedReasoningTail ?? '');
  }
  const nextWatermark = afterEntries.length > 0
    ? afterEntries[afterEntries.length - 1].deltaSeq
    : watermark;
  return {
    extraContent,
    extraReasoning,
    nextWatermark,
    hasExtras: afterEntries.length > 0 || extraContent.length > 0 || extraReasoning.length > 0,
  };
}

export function getBufferedContentAfterWatermark(turnId: string, watermark: number): string {
  const contentFlushEntry = findLatestFlushedEntryAtOrBelowWatermark(turnId, watermark, 'unsequencedContentTail');
  let content = contentFlushEntry?.unsequencedContentTail ?? '';
  const entries = getSequencedDeltasAfter(turnId, watermark);
  for (const entry of entries) {
    content += entry.content + (entry.unsequencedContentTail ?? '');
  }
  return content;
}

function sequencedContentEntries(turnId: string): SequencedTurnDeltaEntry[] {
  const perTurn = turnSequencedDeltas.get(turnId);
  if (!perTurn || perTurn.size === 0) return [];
  const entries: SequencedTurnDeltaEntry[] = [];
  for (const entry of perTurn.values()) {
    if (entry.content || entry.unsequencedContentTail) entries.push(entry);
  }
  entries.sort((a, b) => a.deltaSeq - b.deltaSeq);
  return entries;
}

function chunksAppearInOrder(snapshotBody: string, chunks: readonly string[]): boolean {
  let cursor = 0;
  for (const chunk of chunks) {
    if (!chunk) continue;
    const at = snapshotBody.indexOf(chunk, cursor);
    if (at < 0) return false;
    cursor = at + chunk.length;
  }
  return true;
}

/**
 * Same numbered draft: received content deltas at or below the snapshot watermark
 * are a (possibly gapped) subset of that cumulative body. A different segment,
 * such as a B2 pre-break beside a reset continuation, does not appear in order.
 */
export function liveDraftCoveredBySnapshotSequence(input: {
  turnId: string;
  watermark: number;
  liveContent: string;
  snapshotContent: string;
}): boolean {
  if (!input.snapshotContent) return false;
  const entries = sequencedContentEntries(input.turnId);
  if (entries.length === 0) return false;
  const reconstructed = entries
    .map((entry) => entry.content + (entry.unsequencedContentTail ?? ''))
    .join('');
  const covered = entries.filter((entry) => entry.deltaSeq <= input.watermark && entry.content);
  if (covered.length === 0) return false;
  const coveredText = covered
    .map((entry) => entry.content + (entry.unsequencedContentTail ?? ''))
    .join('');
  if (input.liveContent !== reconstructed && input.liveContent !== coveredText) return false;
  return chunksAppearInOrder(input.snapshotContent, covered.map((entry) => entry.content));
}

export function mergeSequencedSnapshotFields(input: {
  turnId: string;
  snapshotWatermark: number;
  snapshotContent: string | undefined;
  snapshotReasoning: string | undefined;
  preserveEmptyReasoning?: boolean;
}): {
  content: string;
  reasoning: string | undefined;
  watermark: number;
} {
  const baseContent = input.snapshotContent ?? '';
  const baseReasoning = input.snapshotReasoning ?? '';
  const extras = collectPostWatermarkExtras(
    input.turnId,
    input.snapshotWatermark,
    baseContent,
    baseReasoning,
  );

  const content = baseContent + extras.extraContent;
  const combinedReasoning = baseReasoning + extras.extraReasoning;
  const reasoning = combinedReasoning.length > 0
    ? combinedReasoning
    : (input.preserveEmptyReasoning ? '' : undefined);

  return {
    content,
    reasoning,
    watermark: extras.nextWatermark,
  };
}

export function applyBufferedTurnDeltasToRecoveryMessages(
  messages: Message[],
  snapshot: StreamRecoverySnapshot | null | undefined,
  buildRecoveryMessages: (nextSnapshot: StreamRecoverySnapshot) => Message[],
): Message[] {
  if (!snapshot || snapshot.isFinal || typeof snapshot.deltaSeq !== 'number') {
    return messages;
  }
  const extras = collectPostWatermarkExtras(
    snapshot.turnId,
    snapshot.deltaSeq,
    snapshot.content,
    snapshot.reasoning,
  );
  if (!extras.hasExtras) return messages;

  const { extraContent, extraReasoning, nextWatermark } = extras;
  const targetIndex = messages.findIndex((message) => message.id === snapshot.turnId && message.role === 'assistant');

  if (targetIndex < 0) {
    return buildRecoveryMessages({
      ...snapshot,
      content: snapshot.content + extraContent,
      reasoning: snapshot.reasoning + extraReasoning,
      deltaSeq: nextWatermark,
    });
  }

  const target = messages[targetIndex];
  const nextContent = (target.content ?? '') + extraContent;
  const combinedReasoning = (target.reasoning ?? '') + extraReasoning;
  const nextReasoning = combinedReasoning.length > 0 ? combinedReasoning : target.reasoning;
  advanceTurnWatermarkOnMerge(snapshot.turnId, nextWatermark, nextContent.length, (nextReasoning ?? '').length);

  const nextMessage: Message = {
    ...target,
    content: nextContent,
    ...(nextReasoning !== undefined ? { reasoning: nextReasoning } : {}),
    ...(target.metadata?.streamRecovery
      ? {
          metadata: {
            ...target.metadata,
            streamRecovery: {
              ...target.metadata.streamRecovery,
              deltaSeq: nextWatermark,
            },
          },
        }
      : {}),
  };
  const copy = [...messages];
  copy[targetIndex] = nextMessage;
  return copy;
}
