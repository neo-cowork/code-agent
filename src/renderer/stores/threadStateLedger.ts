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
type MessageSendKeyMetadata = NonNullable<Message['metadata']> & {
  optimisticId?: string;
  clientMessageId?: string;
  sendKey?: string;
  slotId?: string;
};

type MessageWithSendKey = Omit<Message, 'metadata'> & {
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

function markLiveWrite(sessionId: string, messageId: string, at: number = Date.now()): void {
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

export function isTombstoned(sessionId: string, messageId: string): boolean {
  if (!sessionId || !messageId) return false;
  return tombstones.has(scopedKey(sessionId, messageId));
}

function isPathDropped(sessionId: string, messageId: string): boolean {
  if (!sessionId || !messageId) return false;
  return pathDropped.has(scopedKey(sessionId, messageId));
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

function bindMessageSendKey(messageId: string, sendKey: string): void {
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

// ============================================================================
// VanishGuard & Hydration Coordination (Alma PM-011)
// ============================================================================

function correlationTurnIdOf(message: Pick<Message, 'metadata'>): string | undefined {
  return readNonEmptyString(message.metadata?.correlation?.turnId);
}

function insertHeldMessage(
  messages: Message[],
  held: Message,
  prevMessages: readonly Message[],
  prevIndex: number,
): Message[] {
  const heldKey = getMessageSendKey(held);
  if (messages.some((message) => message.id === held.id || getMessageSendKey(message) === heldKey)) {
    return messages;
  }
  for (const after of prevMessages.slice(prevIndex + 1)) {
    const afterKey = getMessageSendKey(after);
    const targetIndex = messages.findIndex(
      (message) => message.id === after.id || getMessageSendKey(message) === afterKey,
    );
    if (targetIndex >= 0) {
      return [...messages.slice(0, targetIndex), held, ...messages.slice(targetIndex)];
    }
  }
  return [...messages, held];
}

function filterTombstonedMessages(sessionId: string, messages: readonly Message[]): Message[] {
  if (!sessionId || messages.length === 0) return [...messages];
  return messages.filter((message) => !isTombstoned(sessionId, message.id));
}

export interface VanishGuardEvent {
  sessionId: string;
  messageIds: string[];
  count: number;
  detectedAt: number;
}

function findIllegitimatelyLostMessages(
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

function restoreLostMessages(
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

function applyVanishGuard(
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
 *   - applies VanishGuard self-heal restore before outbox pruning so legitimate
 *     deletions of DB-accepted failed-send error cards are never reverted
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
  // Run VanishGuard before outbox reconciliation so legitimate pruning of local
  // failed-send error cards whose clientMessageId reached the DB is never reverted.
  const guarded = mergeLiveTail
    ? applyVanishGuard(sessionId, liveMessages, baseMessages, onVanishGuardRestore)
    : baseMessages;
  const withOutbox = mergeOutbox(sessionId, guarded, cleanPersisted);
  return {
    messages: withOutbox,
    hasLiveTail: snapshotMerge?.hasLiveTail ?? false,
  };
}
