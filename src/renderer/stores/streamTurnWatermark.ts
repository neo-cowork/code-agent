import type { Message } from '@shared/contract';
import type { StreamRecoverySnapshot } from '@shared/contract/session';

interface HydratedWatermarkRecord {
  watermark: number;
  minContentLength: number;
  minReasoningLength: number;
}

interface HydratedSegmentBaseRecord {
  segment: number;
  segmentBaseDeltaSeq: number;
  baseWatermark: number;
  baseContent: string;
  baseReasoning: string;
  hasExplicitReasoning: boolean;
}

interface SequencedTurnDeltaEntry {
  deltaSeq: number;
  segment: number;
  content: string;
  reasoning: string;
  unsequencedContentTail?: string;
  unsequencedReasoningTail?: string;
}

interface StreamRedirectLookupState {
  currentTurnMessageId: string | null;
  segmentRedirectByTurn: Map<string, { segmentId: string; splitAtAttempt: number }>;
}

const MAX_TRACKED_TURNS = 256;
const MAX_DELTAS_PER_TURN = 2048;

const hydratedTurnWatermarks = new Map<string, HydratedWatermarkRecord>();
const hydratedSegmentBases = new Map<string, Map<number, HydratedSegmentBaseRecord>>();
const turnSequencedDeltas = new Map<string, Map<number, SequencedTurnDeltaEntry>>();
const turnSegmentSplitBases = new Map<string, Map<number, number>>();
const activeTurnSegments = new Map<string, number>();
// B2 continuation draft id -> the segment ordinal it was split into.
const b2DraftSegments = new Map<string, number>();
const primaryDraftSegments = new Map<string, number>();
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

function normalizeSegmentOrdinal(segment: number | undefined, segmentBaseDeltaSeq?: number): number {
  if (typeof segment === 'number' && Number.isFinite(segment)) {
    return Math.max(0, Math.trunc(segment));
  }
  if (typeof segmentBaseDeltaSeq === 'number' && Number.isFinite(segmentBaseDeltaSeq) && segmentBaseDeltaSeq > 0) {
    return 1;
  }
  return 0;
}

function normalizeBaseDeltaSeq(segmentBaseDeltaSeq: number | undefined): number {
  if (typeof segmentBaseDeltaSeq === 'number' && Number.isFinite(segmentBaseDeltaSeq) && segmentBaseDeltaSeq > 0) {
    return Math.trunc(segmentBaseDeltaSeq);
  }
  return 0;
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

export function noteSnapshotSegmentBoundary(
  turnId: string | undefined,
  segment: number | undefined,
  segmentBaseDeltaSeq: number | undefined,
): void {
  const key = turnId?.trim();
  if (!key) return;
  const ordinal = normalizeSegmentOrdinal(segment, segmentBaseDeltaSeq);
  const baseSeq = normalizeBaseDeltaSeq(segmentBaseDeltaSeq);
  // Segment 0 never starts at a split: its base only moves on a retry before any body text.
  if (ordinal <= 0) return;

  const effectiveOrdinal = ordinal;
  if (baseSeq > 0) {
    let splits = turnSegmentSplitBases.get(key);
    if (!splits) {
      splits = new Map();
      turnSegmentSplitBases.set(key, splits);
      trimOldestKey(turnSegmentSplitBases, MAX_TRACKED_TURNS);
    }
    const existingBase = splits.get(effectiveOrdinal) ?? 0;
    if (baseSeq > existingBase) {
      splits.set(effectiveOrdinal, baseSeq);
    }
  }
  const currentActive = activeTurnSegments.get(key) ?? 0;
  if (effectiveOrdinal > currentActive) {
    activeTurnSegments.delete(key);
    activeTurnSegments.set(key, effectiveOrdinal);
    trimOldestKey(activeTurnSegments, MAX_TRACKED_TURNS);
  }
}

export function recordHydratedSegmentSnapshot(input: {
  turnId: string | undefined;
  deltaSeq: number | undefined;
  streamSegment?: number;
  segmentBaseDeltaSeq?: number;
  content: string | undefined;
  reasoning: string | undefined;
}): void {
  const key = input.turnId?.trim();
  if (!key || typeof input.deltaSeq !== 'number' || !Number.isFinite(input.deltaSeq)) return;
  const segment = normalizeSegmentOrdinal(input.streamSegment, input.segmentBaseDeltaSeq);
  const segmentBaseSeq = normalizeBaseDeltaSeq(input.segmentBaseDeltaSeq);
  noteSnapshotSegmentBoundary(key, segment, segmentBaseSeq);

  let perTurn = hydratedSegmentBases.get(key);
  if (!perTurn) {
    perTurn = new Map();
    hydratedSegmentBases.set(key, perTurn);
    trimOldestKey(hydratedSegmentBases, MAX_TRACKED_TURNS);
  } else {
    hydratedSegmentBases.delete(key);
    hydratedSegmentBases.set(key, perTurn);
  }

  const incomingContent = input.content ?? '';
  const incomingReasoning = input.reasoning ?? '';
  const existing = perTurn.get(segment);
  if (!existing || input.deltaSeq > existing.baseWatermark) {
    perTurn.set(segment, {
      segment,
      segmentBaseDeltaSeq: Math.max(existing?.segmentBaseDeltaSeq ?? 0, segmentBaseSeq),
      baseWatermark: input.deltaSeq,
      baseContent: incomingContent,
      baseReasoning: incomingReasoning,
      hasExplicitReasoning: input.reasoning !== undefined || (existing?.hasExplicitReasoning ?? false),
    });
    return;
  }
  if (input.deltaSeq === existing.baseWatermark) {
    perTurn.set(segment, {
      segment,
      segmentBaseDeltaSeq: Math.max(existing.segmentBaseDeltaSeq, segmentBaseSeq),
      baseWatermark: existing.baseWatermark,
      baseContent: incomingContent.length >= existing.baseContent.length ? incomingContent : existing.baseContent,
      baseReasoning: incomingReasoning.length >= existing.baseReasoning.length ? incomingReasoning : existing.baseReasoning,
      hasExplicitReasoning: existing.hasExplicitReasoning || input.reasoning !== undefined,
    });
  }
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
  const advancing = !existing || deltaSeq >= existing.watermark;
  hydratedTurnWatermarks.delete(key);
  hydratedTurnWatermarks.set(key, {
    watermark: nextWatermark,
    minContentLength: advancing ? contentLength : existing.minContentLength,
    minReasoningLength: advancing ? reasoningLength : existing.minReasoningLength,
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
  hydratedSegmentBases.delete(key);
}

export function resetTurnStreamSequence(
  turnId: string | undefined,
  lastDeltaSeqByTurn?: Map<string, number>,
): void {
  const key = turnId?.trim();
  if (!key) return;
  hydratedTurnWatermarks.delete(key);
  hydratedSegmentBases.delete(key);
  turnSequencedDeltas.delete(key);
  turnSegmentSplitBases.delete(key);
  activeTurnSegments.delete(key);
  primaryDraftSegments.delete(key);
  lastDeltaSeqByTurn?.delete(key);
}

export function recordTurnSegmentSplit(
  turnId: string | undefined,
  splitBaseDeltaSeq: number | undefined,
  segmentMessageId?: string,
): number {
  const key = turnId?.trim();
  if (!key) return 0;
  const nextOrdinal = (activeTurnSegments.get(key) ?? 0) + 1;
  activeTurnSegments.delete(key);
  activeTurnSegments.set(key, nextOrdinal);
  trimOldestKey(activeTurnSegments, MAX_TRACKED_TURNS);

  const baseSeq = normalizeBaseDeltaSeq(splitBaseDeltaSeq);
  let splits = turnSegmentSplitBases.get(key);
  if (!splits) {
    splits = new Map();
    turnSegmentSplitBases.set(key, splits);
    trimOldestKey(turnSegmentSplitBases, MAX_TRACKED_TURNS);
  }
  splits.set(nextOrdinal, baseSeq);
  if (segmentMessageId) {
    b2DraftSegments.delete(segmentMessageId);
    b2DraftSegments.set(segmentMessageId, nextOrdinal);
    trimOldestKey(b2DraftSegments, MAX_TRACKED_TURNS);
  }
  return nextOrdinal;
}

export function resolveB2DraftSegment(draftId: string): number | undefined {
  return b2DraftSegments.get(draftId);
}

export function resolveLivePrimaryDraftSegment(
  liveMessage: Message,
  turnId: string,
): number {
  const recoveryMeta = liveMessage.metadata?.streamRecovery;
  if (
    recoveryMeta
    && (typeof recoveryMeta.streamSegment === 'number' || typeof recoveryMeta.segmentBaseDeltaSeq === 'number')
  ) {
    return normalizeSegmentOrdinal(recoveryMeta.streamSegment, recoveryMeta.segmentBaseDeltaSeq);
  }
  return primaryDraftSegments.get(turnId) ?? 0;
}

export function setPrimaryDraftSegment(turnId: string | undefined, segment: number): void {
  const key = turnId?.trim();
  if (!key) return;
  const normalized = Math.max(0, Math.trunc(segment));
  primaryDraftSegments.delete(key);
  primaryDraftSegments.set(key, normalized);
  trimOldestKey(primaryDraftSegments, MAX_TRACKED_TURNS);
}

export function clearAllTurnSequencedDeltaBuffers(): void {
  turnSequencedDeltas.clear();
  hydratedTurnWatermarks.clear();
  hydratedSegmentBases.clear();
  turnSegmentSplitBases.clear();
  activeTurnSegments.clear();
  primaryDraftSegments.clear();
  b2DraftSegments.clear();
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
        hydratedSegmentBases.delete(turnKey);
        turnSegmentSplitBases.delete(turnKey);
        activeTurnSegments.delete(turnKey);
        primaryDraftSegments.delete(turnKey);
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
  const segment = activeTurnSegments.get(turnKey) ?? 0;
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
      segment: existing.segment,
      content: existing.content || content,
      reasoning: existing.reasoning || reasoning,
    });
  } else {
    perTurn.set(deltaSeq, { deltaSeq, segment, content, reasoning });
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

function resolveSegmentSequenceBounds(
  turnId: string,
  segment: number,
  explicitSegmentBaseDeltaSeq: number,
): { lowerSeq: number; upperSeq: number } {
  const splits = turnSegmentSplitBases.get(turnId);
  const lowerSeq = segment <= 0
    ? 0
    : Math.max(explicitSegmentBaseDeltaSeq, splits?.get(segment) ?? 0);
  const upperSeq = splits?.get(segment + 1) ?? Number.POSITIVE_INFINITY;
  return { lowerSeq, upperSeq };
}

function findLatestFlushedEntryInSegmentAtOrBelowWatermark(
  turnId: string,
  lowerSeq: number,
  watermark: number,
  tailField: 'unsequencedContentTail' | 'unsequencedReasoningTail',
): SequencedTurnDeltaEntry | undefined {
  const perTurn = turnSequencedDeltas.get(turnId);
  if (!perTurn || perTurn.size === 0) return undefined;
  let best: SequencedTurnDeltaEntry | undefined;
  for (const entry of perTurn.values()) {
    if (entry.deltaSeq <= lowerSeq || entry.deltaSeq > watermark || !entry[tailField]) continue;
    if (!best || entry.deltaSeq > best.deltaSeq) {
      best = entry;
    }
  }
  return best;
}

function getSequencedDeltasInSegmentAfter(
  turnId: string,
  floorSeq: number,
  upperSeq: number,
): SequencedTurnDeltaEntry[] {
  const perTurn = turnSequencedDeltas.get(turnId);
  if (!perTurn || perTurn.size === 0) return [];
  const entries: SequencedTurnDeltaEntry[] = [];
  for (const entry of perTurn.values()) {
    if (entry.deltaSeq > floorSeq && entry.deltaSeq <= upperSeq) {
      entries.push(entry);
    }
  }
  entries.sort((a, b) => a.deltaSeq - b.deltaSeq);
  return entries;
}

function resolveHydratedSegmentBase(input: {
  turnId: string;
  segment: number;
  segmentBaseDeltaSeq: number;
  snapshotWatermark: number;
  snapshotContent: string | undefined;
  snapshotReasoning: string | undefined;
}): HydratedSegmentBaseRecord {
  recordHydratedSegmentSnapshot({
    turnId: input.turnId,
    deltaSeq: input.snapshotWatermark,
    streamSegment: input.segment,
    segmentBaseDeltaSeq: input.segmentBaseDeltaSeq,
    content: input.snapshotContent,
    reasoning: input.snapshotReasoning,
  });
  const stored = hydratedSegmentBases.get(input.turnId)?.get(input.segment);
  if (stored) return stored;
  return {
    segment: input.segment,
    segmentBaseDeltaSeq: input.segmentBaseDeltaSeq,
    baseWatermark: input.snapshotWatermark,
    baseContent: input.snapshotContent ?? '',
    baseReasoning: input.snapshotReasoning ?? '',
    hasExplicitReasoning: input.snapshotReasoning !== undefined,
  };
}

function collectPostWatermarkExtras(
  turnId: string,
  segment: number,
  segmentBaseDeltaSeq: number,
  watermark: number,
  baseContent: string,
  baseReasoning: string,
  throughSeq = Number.POSITIVE_INFINITY,
): {
  extraContent: string;
  extraReasoning: string;
  nextWatermark: number;
  hasExtras: boolean;
} {
  const { lowerSeq, upperSeq } = resolveSegmentSequenceBounds(turnId, segment, segmentBaseDeltaSeq);
  const floorWatermark = Math.max(watermark, lowerSeq);
  const contentFlushEntry = findLatestFlushedEntryInSegmentAtOrBelowWatermark(
    turnId,
    lowerSeq,
    floorWatermark,
    'unsequencedContentTail',
  );
  const reasoningFlushEntry = findLatestFlushedEntryInSegmentAtOrBelowWatermark(
    turnId,
    lowerSeq,
    floorWatermark,
    'unsequencedReasoningTail',
  );
  let extraContent = contentFlushEntry
    ? resolveUnsequencedFlushTailAtWatermark(baseContent, contentFlushEntry.content, contentFlushEntry.unsequencedContentTail)
    : '';
  let extraReasoning = reasoningFlushEntry
    ? resolveUnsequencedFlushTailAtWatermark(baseReasoning, reasoningFlushEntry.reasoning, reasoningFlushEntry.unsequencedReasoningTail)
    : '';
  const afterEntries = getSequencedDeltasInSegmentAfter(turnId, floorWatermark, Math.min(upperSeq, throughSeq));
  for (const entry of afterEntries) {
    extraContent += entry.content + (entry.unsequencedContentTail ?? '');
    extraReasoning += entry.reasoning + (entry.unsequencedReasoningTail ?? '');
  }
  const nextWatermark = afterEntries.length > 0
    ? afterEntries[afterEntries.length - 1].deltaSeq
    : floorWatermark;
  return {
    extraContent,
    extraReasoning,
    nextWatermark,
    hasExtras: afterEntries.length > 0 || extraContent.length > 0 || extraReasoning.length > 0,
  };
}

// When stream_reconnecting was lost, entries recorded under the old segment
// can already belong to the continuation. Only the host boundary separates them.
export function freezeDraftThroughSequence(
  draft: Message,
  turnId: string,
  segment: number,
  throughSeq: number,
): Message {
  if (!throughSeq || !getSequencedDeltasInSegmentAfter(turnId, throughSeq, Infinity).length) return draft;
  const base = hydratedSegmentBases.get(turnId)?.get(segment);
  const content = base?.baseContent ?? '';
  const reasoning = base?.baseReasoning ?? '';
  const extras = collectPostWatermarkExtras(
    turnId, segment, base?.segmentBaseDeltaSeq ?? 0, base?.baseWatermark ?? 0,
    content, reasoning, throughSeq,
  );
  return {
    ...draft,
    content: content + extras.extraContent,
    reasoning: reasoning + extras.extraReasoning || undefined,
  };
}

export function mergeSequencedSnapshotFields(input: {
  turnId: string;
  segment?: number;
  segmentBaseDeltaSeq?: number;
  snapshotWatermark: number;
  snapshotContent: string | undefined;
  snapshotReasoning: string | undefined;
  preserveEmptyReasoning?: boolean;
}): {
  content: string;
  reasoning: string | undefined;
  watermark: number;
} {
  const segment = normalizeSegmentOrdinal(input.segment, input.segmentBaseDeltaSeq);
  const segmentBaseDeltaSeq = normalizeBaseDeltaSeq(input.segmentBaseDeltaSeq);
  const base = resolveHydratedSegmentBase({
    turnId: input.turnId,
    segment,
    segmentBaseDeltaSeq,
    snapshotWatermark: input.snapshotWatermark,
    snapshotContent: input.snapshotContent,
    snapshotReasoning: input.snapshotReasoning,
  });

  const extras = collectPostWatermarkExtras(
    input.turnId,
    segment,
    base.segmentBaseDeltaSeq,
    base.baseWatermark,
    base.baseContent,
    base.baseReasoning,
  );

  const content = base.baseContent + extras.extraContent;
  const combinedReasoning = base.baseReasoning + extras.extraReasoning;
  const reasoning = combinedReasoning.length > 0
    ? combinedReasoning
    : ((input.preserveEmptyReasoning || base.hasExplicitReasoning) ? '' : undefined);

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
  const segment = normalizeSegmentOrdinal(snapshot.streamSegment, snapshot.segmentBaseDeltaSeq);
  const segmentBaseDeltaSeq = normalizeBaseDeltaSeq(snapshot.segmentBaseDeltaSeq);
  setPrimaryDraftSegment(snapshot.turnId, segment);

  const merged = mergeSequencedSnapshotFields({
    turnId: snapshot.turnId,
    segment,
    segmentBaseDeltaSeq,
    snapshotWatermark: snapshot.deltaSeq,
    snapshotContent: snapshot.content,
    snapshotReasoning: snapshot.reasoning,
    preserveEmptyReasoning: Boolean(snapshot.reasoning),
  });

  const changed = merged.content !== snapshot.content
    || (merged.reasoning ?? '') !== snapshot.reasoning
    || merged.watermark !== snapshot.deltaSeq;
  if (!changed) return messages;

  const targetIndex = messages.findIndex((message) => message.id === snapshot.turnId && message.role === 'assistant');

  if (targetIndex < 0) {
    return buildRecoveryMessages({
      ...snapshot,
      content: merged.content,
      reasoning: merged.reasoning ?? '',
      deltaSeq: merged.watermark,
    });
  }

  const target = messages[targetIndex];
  const nextReasoning = merged.reasoning !== undefined && merged.reasoning.length > 0
    ? merged.reasoning
    : target.reasoning;
  advanceTurnWatermarkOnMerge(snapshot.turnId, merged.watermark, merged.content.length, (nextReasoning ?? '').length);

  const nextMessage: Message = {
    ...target,
    content: merged.content,
    ...(nextReasoning !== undefined ? { reasoning: nextReasoning } : {}),
    ...(target.metadata?.streamRecovery
      ? {
          metadata: {
            ...target.metadata,
            streamRecovery: {
              ...target.metadata.streamRecovery,
              deltaSeq: merged.watermark,
            },
          },
        }
      : {}),
  };
  const copy = [...messages];
  copy[targetIndex] = nextMessage;
  return copy;
}
