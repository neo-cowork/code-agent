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

  for (const message of messages) {
    if (!messageBelongsToTurn(message, turnKey)) continue;
    const recoverySeq = message.metadata?.streamRecovery?.deltaSeq;
    if (typeof recoverySeq === 'number' && Number.isFinite(recoverySeq)) {
      advanceMapForwardsOnly(lastDeltaSeqByTurn, turnKey, recoverySeq);
    }
  }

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
      deltaSeq,
      content: existing.content || content,
      reasoning: existing.reasoning || reasoning,
    });
  } else {
    perTurn.set(deltaSeq, { deltaSeq, content, reasoning });
    trimOldestKey(perTurn, MAX_DELTAS_PER_TURN);
  }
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

export function mergeSequencedSnapshotFields(input: {
  turnId: string;
  snapshotWatermark: number;
  snapshotContent: string | undefined;
  snapshotReasoning: string | undefined;
  liveContent: string | undefined;
  liveReasoning: string | undefined;
}): {
  content: string;
  reasoning: string | undefined;
  watermark: number;
} {
  const baseContent = input.snapshotContent ?? '';
  const baseReasoning = input.snapshotReasoning ?? '';
  const hasExplicitReasoningField = input.snapshotReasoning !== undefined || input.liveReasoning !== undefined;
  const afterEntries = getSequencedDeltasAfter(input.turnId, input.snapshotWatermark);

  if (afterEntries.length > 0) {
    let extraContent = '';
    let extraReasoning = '';
    for (const entry of afterEntries) {
      extraContent += entry.content;
      extraReasoning += entry.reasoning;
    }
    const content = baseContent + extraContent;
    const combinedReasoning = baseReasoning + extraReasoning;
    const reasoning = combinedReasoning.length > 0
      ? combinedReasoning
      : (hasExplicitReasoningField ? '' : undefined);
    return {
      content,
      reasoning,
      watermark: afterEntries[afterEntries.length - 1].deltaSeq,
    };
  }

  const liveContent = input.liveContent ?? '';
  const content = liveContent.length > baseContent.length && liveContent.startsWith(baseContent)
    ? liveContent
    : baseContent;

  const liveReasoning = input.liveReasoning ?? '';
  const bestReasoning = liveReasoning.length > baseReasoning.length && liveReasoning.startsWith(baseReasoning)
    ? liveReasoning
    : baseReasoning;
  const reasoning = bestReasoning.length > 0
    ? bestReasoning
    : (hasExplicitReasoningField ? '' : undefined);

  return {
    content,
    reasoning,
    watermark: input.snapshotWatermark,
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
  const afterEntries = getSequencedDeltasAfter(snapshot.turnId, snapshot.deltaSeq);
  if (afterEntries.length === 0) return messages;

  let extraContent = '';
  let extraReasoning = '';
  for (const entry of afterEntries) {
    extraContent += entry.content;
    extraReasoning += entry.reasoning;
  }
  const nextWatermark = afterEntries[afterEntries.length - 1].deltaSeq;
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
