// ============================================================================
// threadStateLedger - Single reconciliation rulebook for session message lists.
//
// Prevents stale snapshots and cache-originated metadata patches from clobbering
// locally live-written messages (Alma PM-011), preserves stable SendKey identity
// across optimistic -> persisted swaps (Alma PM-364), and provides a VanishGuard
// self-heal net for illegitimately dropped recent live messages.
//
// Core invariant:
//   A snapshot may only remove a locally live-written message if:
//     - fetchRequestedAt > liveWriteAt (authoritative fetch initiated after write), OR
//     - the message id has an explicit tombstone or replacement proof.
//   Everything else is strictly merge-only.
// ============================================================================

import type { Message } from '@shared/contract';
import { createLogger } from '../utils/logger';

const logger = createLogger('ThreadStateLedger');

const MAX_ENTRIES = 1000;
const PENDING_REPLACEMENT_TTL_MS = 5 * 60 * 1000;
const VANISH_GUARD_WINDOW_MS = 10 * 60 * 1000;

/** Optional send-key metadata fields carried at runtime without widening @shared/contract. */
export type MessageSendKeyMetadata = NonNullable<Message['metadata']> & {
  optimisticId?: string;
  clientMessageId?: string;
  sendKey?: string;
  slotId?: string;
  fromNewChatPreview?: boolean;
};

export type MessageWithSendKey = Omit<Message, 'metadata'> & {
  metadata?: MessageSendKeyMetadata;
};

/** Last time a message was written by a live event (ms epoch). */
const liveWrites = new Map<string, number>();
/** Ids removed on purpose (deletion, rollback). Never resurrected. */
const tombstones = new Map<string, number>();
/** Ids dropped by an authoritative reconcile (fetchRequestedAt > liveWriteAt or slot replacement). */
const pathDropped = new Map<string, number>();
/** Ids currently being regenerated / replaced. */
const pendingReplacements = new Map<string, number>();
/** Side-table preserving optimistic/client sendKey across id swaps. */
const messageSendKeys = new Map<string, string>();
/** Which navigation fence claimed a session's new-session handshake. */
const newSessionHandshakeStamps = new Map<string, number>();

function scopedKey(sessionId: string, messageId: string): string {
  return `${sessionId}\0${messageId}`;
}

function boundMap<V>(map: Map<string, V>): void {
  if (map.size <= MAX_ENTRIES) return;
  const excess = map.size - MAX_ENTRIES;
  let removed = 0;
  for (const key of map.keys()) {
    map.delete(key);
    removed += 1;
    if (removed >= excess) break;
  }
}

function deleteSessionPrefix<V>(map: Map<string, V>, sessionId: string): void {
  const prefix = `${sessionId}\0`;
  for (const key of [...map.keys()]) {
    if (key.startsWith(prefix)) map.delete(key);
  }
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readMetadataRecord(metadata: Message['metadata'] | undefined): Readonly<Record<string, unknown>> | undefined {
  if (!metadata || typeof metadata !== 'object') return undefined;
  return metadata as unknown as Readonly<Record<string, unknown>>;
}

// ============================================================================
// Live write / Tombstone / Replacement ledger
// ============================================================================

export function markLiveWrite(sessionId: string, messageId: string, at: number = Date.now()): void {
  if (!sessionId || !messageId) return;
  const key = scopedKey(sessionId, messageId);
  liveWrites.set(key, at);
  // A message written live again is present by definition.
  pathDropped.delete(key);
  boundMap(liveWrites);
}

export function getLiveWriteTime(sessionId: string, messageId: string): number | undefined {
  if (!sessionId || !messageId) return undefined;
  return liveWrites.get(scopedKey(sessionId, messageId));
}

export function addTombstone(sessionId: string, messageId: string, at: number = Date.now()): void {
  if (!sessionId || !messageId) return;
  const key = scopedKey(sessionId, messageId);
  tombstones.set(key, at);
  boundMap(tombstones);
}

export function isTombstoned(sessionId: string, messageId: string): boolean {
  if (!sessionId || !messageId) return false;
  return tombstones.has(scopedKey(sessionId, messageId));
}

export function markPathDropped(sessionId: string, messageId: string, at: number = Date.now()): void {
  if (!sessionId || !messageId) return;
  const key = scopedKey(sessionId, messageId);
  pathDropped.set(key, at);
  boundMap(pathDropped);
}

export function isPathDropped(sessionId: string, messageId: string): boolean {
  if (!sessionId || !messageId) return false;
  return pathDropped.has(scopedKey(sessionId, messageId));
}

export function markPendingReplacement(sessionId: string, messageId: string, at: number = Date.now()): void {
  if (!sessionId || !messageId) return;
  const key = scopedKey(sessionId, messageId);
  pendingReplacements.set(key, at);
  boundMap(pendingReplacements);
}

export function clearPendingReplacement(sessionId: string, messageId: string): void {
  if (!sessionId || !messageId) return;
  pendingReplacements.delete(scopedKey(sessionId, messageId));
}

export function isPendingReplacement(sessionId: string, messageId: string, now: number = Date.now()): boolean {
  if (!sessionId || !messageId) return false;
  const key = scopedKey(sessionId, messageId);
  const at = pendingReplacements.get(key);
  if (at === undefined) return false;
  if (now - at > PENDING_REPLACEMENT_TTL_MS) {
    pendingReplacements.delete(key);
    return false;
  }
  return true;
}

export function clearSessionLedger(sessionId: string): void {
  if (!sessionId) return;
  deleteSessionPrefix(liveWrites, sessionId);
  deleteSessionPrefix(tombstones, sessionId);
  deleteSessionPrefix(pathDropped, sessionId);
  deleteSessionPrefix(pendingReplacements, sessionId);
  newSessionHandshakeStamps.delete(sessionId);
}

/** Test-only reset for deterministic test isolation. */
export function __resetThreadStateLedgerForTests(): void {
  liveWrites.clear();
  tombstones.clear();
  pathDropped.clear();
  pendingReplacements.clear();
  messageSendKeys.clear();
  newSessionHandshakeStamps.clear();
}

export function noteLiveMessageWritten(
  sessionId: string | null | undefined,
  message: Pick<Message, 'id' | 'metadata'>,
  at: number = Date.now(),
): void {
  if (!sessionId || !message.id) return;
  markLiveWrite(sessionId, message.id, at);
  const key = getMessageSendKey(message);
  if (key !== message.id) bindMessageSendKey(message.id, key);
}

// ============================================================================
// Stable SendKey Identity (Alma PM-364)
// ============================================================================

/**
 * Returns the stable per-message send identity across optimistic -> persisted swaps.
 * Preference order: metadata.optimisticId -> metadata.clientMessageId -> metadata.sendKey
 * -> ledger binding -> message.id.
 * Intentionally ignores metadata.retryClientMessageId because that field lives on an
 * error assistant message and points to the failed user message.
 */
export function getMessageSendKey(message: Pick<Message, 'id' | 'metadata'>): string {
  const meta = readMetadataRecord(message.metadata);
  if (meta) {
    const optimisticId = readNonEmptyString(meta.optimisticId);
    if (optimisticId) return optimisticId;
    const clientMessageId = readNonEmptyString(meta.clientMessageId);
    if (clientMessageId) return clientMessageId;
    const sendKey = readNonEmptyString(meta.sendKey);
    if (sendKey) return sendKey;
  }
  return messageSendKeys.get(message.id) ?? message.id;
}

export function bindMessageSendKey(messageId: string, sendKey: string): void {
  if (!messageId || !sendKey) return;
  messageSendKeys.set(messageId, sendKey);
  boundMap(messageSendKeys);
}

/**
 * Preserves the stable sendKey from an existing message (e.g. optimistic bubble or
 * streaming draft) when replaced by a persisted incoming message with a new id.
 */
export function preserveMessageSendKey(existing: Message, incoming: Message): Message {
  const existingKey = getMessageSendKey(existing);
  const incomingKey = getMessageSendKey(incoming);
  if (existingKey === incomingKey) return incoming;

  // Prefer an explicit client/optimistic key already carried by incoming over an unkeyed existing id.
  const incomingMeta = readMetadataRecord(incoming.metadata);
  const incomingHasExplicitKey = Boolean(
    incomingMeta && (
      readNonEmptyString(incomingMeta.optimisticId)
      || readNonEmptyString(incomingMeta.clientMessageId)
      || readNonEmptyString(incomingMeta.sendKey)
    ),
  );
  if (incomingHasExplicitKey) {
    bindMessageSendKey(existing.id, incomingKey);
    bindMessageSendKey(incoming.id, incomingKey);
    return incoming;
  }

  // Keep existing's stable key across the swap so UI row keys and entry animations stay stable.
  if (existing.id !== incoming.id || existingKey !== existing.id) {
    bindMessageSendKey(incoming.id, existingKey);
    const preservedMetadata: MessageSendKeyMetadata = {
      ...incoming.metadata,
      optimisticId: existingKey,
    };
    const next: MessageWithSendKey = {
      ...incoming,
      metadata: preservedMetadata,
    };
    return next as Message;
  }
  return incoming;
}

/**
 * Computes duplicate-free list keys derived from getMessageSendKey.
 * Falls back to message.id and then `${message.id}#${index}` if duplicates collide.
 */
export function computeStableRowKeys(messages: readonly Pick<Message, 'id' | 'metadata'>[]): string[] {
  const rawKeys = messages.map((message) => getMessageSendKey(message));
  const counts = new Map<string, number>();
  for (const key of rawKeys) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const used = new Set<string>();
  return messages.map((message, index) => {
    const candidate = (counts.get(rawKeys[index]) ?? 0) > 1 ? message.id : rawKeys[index];
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    const fallback = `${message.id}#${index}`;
    used.add(fallback);
    return fallback;
  });
}

// ============================================================================
// Snapshot Fetch Fence & Metadata-Only Guard (Alma PM-011)
// ============================================================================

export function isFreshSnapshotFetch(
  snapshotSessionId: string,
  expectedSessionId: string | undefined,
  fetchRequestedAt: number | undefined,
  entryFence: number,
): boolean {
  return snapshotSessionId === expectedSessionId
    && typeof fetchRequestedAt === 'number'
    && fetchRequestedAt > entryFence;
}

export function isGenuineSnapshotFetch(
  snapshotSessionId: string,
  expectedSessionId: string | undefined,
  fetchRequestedAt: number | undefined,
  entryFence: number,
  lastAppliedFetchStamp: number | undefined,
): boolean {
  return isFreshSnapshotFetch(snapshotSessionId, expectedSessionId, fetchRequestedAt, entryFence)
    && fetchRequestedAt !== lastAppliedFetchStamp;
}

export type SnapshotApplication = 'reconcile' | 'block' | 'cache-metadata';

/**
 * Three-way fold-in precedence (Alma PM-011):
 *   1. Genuine post-fence fetch -> reconcile (with timestamp fence).
 *   2. No live state and not the owning new-session handshake -> block.
 *   3. Otherwise -> cache-metadata (never replace the live message array).
 */
export function decideSnapshotApplication(input: {
  isGenuineFetch: boolean;
  hasLiveState: boolean;
  isNewSessionHandshake: boolean;
}): SnapshotApplication {
  if (input.isGenuineFetch) return 'reconcile';
  if (!input.hasLiveState && !input.isNewSessionHandshake) return 'block';
  return 'cache-metadata';
}

export function isActiveNewSessionHandshake(
  sessionId: string | undefined,
  entryFence: number,
  cachedMessages: readonly Message[] | null | undefined,
): boolean {
  if (!sessionId) return false;
  const hasPreview = Boolean(cachedMessages?.some((message) => {
    if (!message.id.startsWith('optimistic-')) return false;
    return readMetadataRecord(message.metadata)?.fromNewChatPreview === true;
  }));
  if (!hasPreview) {
    newSessionHandshakeStamps.delete(sessionId);
    return false;
  }
  const claimedBy = newSessionHandshakeStamps.get(sessionId);
  if (claimedBy === undefined) {
    newSessionHandshakeStamps.set(sessionId, entryFence);
    return true;
  }
  return claimedBy === entryFence;
}

/**
 * Apply metadata from a cache-originated snapshot without ever touching the
 * live message list for the same session.
 */
export function applyCacheMetadata<T extends { id: string }>(
  prevSession: T | null,
  prevMessages: Message[],
  cachedSession: T,
  cachedMessages: Message[],
): { session: T; messages: Message[] } {
  if (!prevSession || prevSession.id !== cachedSession.id) {
    return {
      session: cachedSession,
      messages: cachedMessages.filter((message) => !isTombstoned(cachedSession.id, message.id)),
    };
  }
  return {
    session: cachedSession,
    messages: prevMessages,
  };
}

// ============================================================================
// Timestamp-Fenced Snapshot Reconciliation & VanishGuard (Alma PM-011)
// ============================================================================

function correlationTurnIdOf(message: Pick<Message, 'metadata'>): string | undefined {
  return readNonEmptyString(message.metadata?.correlation?.turnId);
}

function isOptimisticMessage(message: Pick<Message, 'id'>): boolean {
  return message.id.startsWith('optimistic-');
}

function insertHeldMessage(
  messages: Message[],
  held: Message,
  prevMessages: readonly Message[],
  prevIndex: number,
): Message[] {
  const heldKey = getMessageSendKey(held);
  if (messages.some((message) => message.id === held.id || (isOptimisticMessage(held) && getMessageSendKey(message) === heldKey))) {
    return messages;
  }
  for (const after of prevMessages.slice(prevIndex + 1)) {
    const afterKey = getMessageSendKey(after);
    const targetIndex = messages.findIndex(
      (message) => message.id === after.id || (isOptimisticMessage(after) && getMessageSendKey(message) === afterKey),
    );
    if (targetIndex >= 0) {
      return [...messages.slice(0, targetIndex), held, ...messages.slice(targetIndex)];
    }
  }
  return [...messages, held];
}

export interface ReconcileMessagesResult {
  messages: Message[];
  dropped: string[];
  preservedLive: string[];
  filteredTombstones: string[];
}

/**
 * Reconciles live messages with a server snapshot under the timestamp fence:
 *   - Tombstoned messages are always excluded (never resurrected).
 *   - If fetchRequestedAt > liveWriteAt, the snapshot is authoritative and may drop the live message
 *     (recorded in pathDropped so VanishGuard won't resurrect it).
 *   - Otherwise (liveWriteAt >= fetchRequestedAt), strictly merge-only: keep live messages and
 *     prefer the live copy when present on both sides.
 */
export function reconcileSnapshotMessages(params: {
  sessionId: string;
  prev: readonly Message[];
  snapshot: readonly Message[];
  fetchRequestedAt: number;
}): ReconcileMessagesResult {
  const { sessionId, prev, snapshot, fetchRequestedAt } = params;
  const dropped: string[] = [];
  const preservedLive: string[] = [];
  const filteredTombstones: string[] = [];

  const prevById = new Map(prev.map((message) => [message.id, message] as const));
  const prevBySendKey = new Map<string, Message>();
  for (const message of prev) {
    const key = getMessageSendKey(message);
    if (!prevBySendKey.has(key)) prevBySendKey.set(key, message);
  }

  let merged: Message[] = [];
  for (const snapMessage of snapshot) {
    if (isTombstoned(sessionId, snapMessage.id)) {
      filteredTombstones.push(snapMessage.id);
      continue;
    }
    const snapKey = getMessageSendKey(snapMessage);
    const liveCopy = prevById.get(snapMessage.id) ?? prevBySendKey.get(snapKey);
    if (!liveCopy) {
      merged.push(snapMessage);
      continue;
    }
    const liveTime = getLiveWriteTime(sessionId, liveCopy.id);
    const snapshotIsNewer = liveTime === undefined || fetchRequestedAt > liveTime;
    const chosenBase = snapshotIsNewer ? snapMessage : liveCopy;
    const chosen = preserveMessageSendKey(liveCopy, chosenBase);
    if (!snapshotIsNewer && liveCopy.id !== snapMessage.id) {
      preservedLive.push(liveCopy.id);
    }
    merged.push(chosen);
  }

  const mergedIds = new Set(merged.map((message) => message.id));
  const mergedSendKeys = new Set(merged.map((message) => getMessageSendKey(message)));

  for (let index = 0; index < prev.length; index += 1) {
    const liveMessage = prev[index];
    if (mergedIds.has(liveMessage.id)) continue;
    if (isTombstoned(sessionId, liveMessage.id)) {
      filteredTombstones.push(liveMessage.id);
      continue;
    }
    const liveKey = getMessageSendKey(liveMessage);
    if (mergedSendKeys.has(liveKey)) {
      // Superseded by persisted message carrying the same SendKey (optimistic -> persisted swap).
      continue;
    }
    if (isOptimisticMessage(liveMessage)) {
      merged = insertHeldMessage(merged, liveMessage, prev, index);
      mergedIds.add(liveMessage.id);
      mergedSendKeys.add(liveKey);
      preservedLive.push(liveMessage.id);
      continue;
    }

    const liveTime = getLiveWriteTime(sessionId, liveMessage.id);
    if (liveTime !== undefined && !(fetchRequestedAt > liveTime)) {
      merged = insertHeldMessage(merged, liveMessage, prev, index);
      mergedIds.add(liveMessage.id);
      mergedSendKeys.add(liveKey);
      preservedLive.push(liveMessage.id);
    } else if (liveTime !== undefined) {
      dropped.push(liveMessage.id);
      markPathDropped(sessionId, liveMessage.id);
    }
  }

  return { messages: merged, dropped, preservedLive, filteredTombstones };
}

export function filterTombstonedMessages(sessionId: string, messages: readonly Message[]): Message[] {
  if (!sessionId || messages.length === 0) return [...messages];
  return messages.filter((message) => !isTombstoned(sessionId, message.id));
}

export interface VanishGuardEvent {
  sessionId: string;
  messageIds: string[];
  count: number;
  detectedAt: number;
}

/**
 * Last-resort VanishGuard: returns recently live-written messages that disappeared
 * from `prev` -> `next` without tombstone, path-drop, pending-replacement, SendKey
 * continuity, or turn continuity proof.
 */
export function findIllegitimatelyLostMessages(
  sessionId: string,
  prev: readonly Message[],
  next: readonly Message[],
  now: number = Date.now(),
): Message[] {
  if (!sessionId || prev.length === 0) return [];
  const nextIds = new Set(next.map((message) => message.id));
  const nextSendKeys = new Set(next.map((message) => getMessageSendKey(message)));
  const nextTurnIds = new Set<string>();
  for (const message of next) {
    const turnId = correlationTurnIdOf(message);
    if (turnId) nextTurnIds.add(turnId);
    if (message.role === 'assistant') nextTurnIds.add(message.id);
  }

  return prev.filter((message) => {
    if (nextIds.has(message.id)) return false;
    if (isOptimisticMessage(message)) return false;
    if (nextSendKeys.has(getMessageSendKey(message))) return false;
    if (isTombstoned(sessionId, message.id)) return false;
    if (isPathDropped(sessionId, message.id)) return false;
    if (isPendingReplacement(sessionId, message.id, now)) return false;
    if (message.role === 'assistant') {
      const turnId = correlationTurnIdOf(message) ?? message.metadata?.streamRecovery?.turnId;
      if (turnId && nextTurnIds.has(turnId)) return false;
    }
    const liveTime = getLiveWriteTime(sessionId, message.id);
    return liveTime !== undefined && now - liveTime < VANISH_GUARD_WINDOW_MS;
  });
}

/** Restores lost messages at their original positions relative to surviving rows in `prev`. */
export function restoreLostMessages(
  next: readonly Message[],
  lost: readonly Message[],
  prev?: readonly Message[],
): Message[] {
  if (lost.length === 0) return [...next];
  const prevIndexById = new Map((prev ?? []).map((message, index) => [message.id, index] as const));
  let restored = [...next];
  for (const message of lost) {
    const index = prevIndexById.get(message.id);
    if (prev && index !== undefined) {
      restored = insertHeldMessage(restored, message, prev, index);
    } else if (!restored.some((candidate) => candidate.id === message.id)) {
      restored.push(message);
    }
  }
  return restored;
}

export function applyVanishGuard(
  sessionId: string,
  prev: readonly Message[],
  next: readonly Message[],
  onRestore?: (event: VanishGuardEvent) => void,
  now: number = Date.now(),
): Message[] {
  const lost = findIllegitimatelyLostMessages(sessionId, prev, next, now);
  if (lost.length === 0) return [...next];
  const event: VanishGuardEvent = {
    sessionId,
    messageIds: lost.map((message) => message.id),
    count: lost.length,
    detectedAt: now,
  };
  if (onRestore) {
    onRestore(event);
  } else {
    logger.warn('VanishGuard restored illegitimately dropped live messages', { ...event });
  }
  return restoreLostMessages(next, lost, prev);
}

/**
 * Coordinates snapshot hydration for sessionStore.switchSession:
 *   - filters tombstoned messages from incoming snapshots
 *   - runs mergeSnapshotWithLiveTail when force-reloading or live events arrived in flight
 *   - applies VanishGuard self-heal restore if any recent live message was dropped illegally
 */
export function reconcileHydrationSnapshot(params: {
  sessionId: string;
  snapshotMessages: Message[];
  liveMessages: Message[];
  mergeLiveTail: boolean;
  fetchRequestedAt: number;
  mergeWithLiveTail: (
    snapshot: Message[],
    live: Message[],
    options: { sessionId: string; fetchRequestedAt: number },
  ) => { messages: Message[]; hasLiveTail: boolean };
  hydrateFallback: (snapshot: Message[]) => Message[];
  mergeOutbox: (sessionId: string, messages: Message[], persisted: Message[]) => Message[];
  persistedMessages: Message[];
  onVanishGuardRestore?: (event: VanishGuardEvent) => void;
}): { messages: Message[]; hasLiveTail: boolean } {
  const {
    sessionId,
    snapshotMessages,
    liveMessages,
    mergeLiveTail,
    fetchRequestedAt,
    mergeWithLiveTail,
    hydrateFallback,
    mergeOutbox,
    persistedMessages,
    onVanishGuardRestore,
  } = params;
  const cleanSnapshot = filterTombstonedMessages(sessionId, snapshotMessages);
  const cleanPersisted = filterTombstonedMessages(sessionId, persistedMessages);
  const snapshotMerge = mergeLiveTail
    ? mergeWithLiveTail(cleanSnapshot, liveMessages, { sessionId, fetchRequestedAt })
    : null;
  const baseMessages = snapshotMerge?.messages ?? hydrateFallback(cleanSnapshot);
  const withOutbox = mergeOutbox(sessionId, baseMessages, cleanPersisted);
  const guarded = mergeLiveTail
    ? applyVanishGuard(sessionId, liveMessages, withOutbox, onVanishGuardRestore)
    : withOutbox;
  return {
    messages: guarded,
    hasLiveTail: snapshotMerge?.hasLiveTail ?? false,
  };
}
