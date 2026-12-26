// Per-session idle composer draft (text + inline attachments within budget).
// Voice is not stored. localStorage only — queued_inputs is for messages handed to host.

import { COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES, COMPOSER_DRAFT_TOTAL_BUDGET_BYTES, UI } from '@shared/constants';
import type { MessageAttachment } from '@shared/contract';
import { hasDraftReferences, readDraftReferences, sameDraftReferences, type ComposerDraftReferences } from './composerDraftReferences';

export const COMPOSER_DRAFT_DEBOUNCE_MS = 400;
const COMPOSER_DRAFT_PREVIEW_LIMIT = 40;
export const COMPOSER_DRAFT_SEND_TIMEOUT_MS = 15_000;
const COMPOSER_DRAFT_KEY_PREFIX = 'neo.composerDraft.v1:';
const COMPOSER_DRAFT_HOME_KEY = `${COMPOSER_DRAFT_KEY_PREFIX}home`;

/** Fired after a draft is written from outside the composer (boot adopting the home draft). */
export const COMPOSER_DRAFT_ADOPTED_EVENT = 'neo:composer-draft-adopted';
const COMPOSER_DRAFT_CHANGED_EVENT = 'neo:composer-draft-changed';

export function subscribeComposerDraftChanges(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.storageArea === window.localStorage
      && (event.key === null || event.key.startsWith(COMPOSER_DRAFT_KEY_PREFIX))) {
      listener();
    }
  };
  window.addEventListener(COMPOSER_DRAFT_CHANGED_EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(COMPOSER_DRAFT_CHANGED_EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}

/**
 * 「选择文件夹」入口建新任务时，输入框里已敲的字要带到新任务：入口在选完目录后、建会话前
 * hold 一下，ChatInput 的会话切换清空只在 hold 有效期内放过这一次文本清空。
 */
const COMPOSER_DRAFT_CARRY_HOLD_MS = 15_000;
let composerDraftCarryUntil = 0;

export function holdComposerDraftForNextSession(): void {
  composerDraftCarryUntil = Date.now() + COMPOSER_DRAFT_CARRY_HOLD_MS;
}

export function releaseComposerDraftHold(): void {
  composerDraftCarryUntil = 0;
}

export function consumeComposerDraftHold(): boolean {
  const held = Date.now() < composerDraftCarryUntil;
  composerDraftCarryUntil = 0;
  return held;
}

/**
 * ChatInput 被全屏页（设置、实验室…）卸载又回来时，卸载处记下草稿 key；
 * 回来的那次挂载据此把文字直接放回输入框。冷启动 / 切会话 / 重开应用不在集合里，
 * 仍走「放回输入框」提示条。
 */
const composerDraftRoundtripKeys = new Set<string>();

export function markComposerDraftRoundtrip(key: string | null): void {
  if (key) composerDraftRoundtripKeys.add(key);
}

export function clearComposerDraftRoundtrip(key: string | null): void {
  if (key) composerDraftRoundtripKeys.delete(key);
}

/** Text to put straight back into the box, only when this key was left by an in-app roundtrip and the stored draft is text-only. */
export function peekComposerDraftRoundtripText(key: string | null): string {
  if (!key || !composerDraftRoundtripKeys.has(key)) return '';
  const entry = readComposerDraftEntry(key);
  if (!entry || entry.attachments.length > 0 || entry.dropped.length > 0 || hasDraftReferences(entry.references)) return '';
  return entry.text.trim() ? entry.text : '';
}

export type ComposerDraftSendOutcome = 'success' | 'failure' | 'timeout';

interface ComposerDraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredComposerDraftV1 {
  v: 1;
  text: string;
}

interface StoredComposerDraftItem {
  references?: ComposerDraftReferences;
  text: string;
  attachments?: MessageAttachment[];
  dropped?: string[];
}

interface StoredComposerDraftV2 extends StoredComposerDraftItem {
  v: 2;
  /** Unhandled older drafts for this chat, newest first. */
  older?: StoredComposerDraftItem[];
}

export interface ComposerDraftEntry {
  references?: ComposerDraftReferences;
  text: string;
  attachments: MessageAttachment[];
  dropped: string[];
}

/** Optional enumeration, present on real localStorage; test doubles may omit it. */
interface ComposerDraftEnumerableStorage extends ComposerDraftStorage {
  readonly length?: number;
  key?(index: number): string | null;
}

interface ComposerDraftFlushTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

interface ComposerDraftVisibilityTarget extends ComposerDraftFlushTarget {
  visibilityState: string;
}

interface PendingDraftWrite {
  references?: ComposerDraftReferences;
  key: string | null;
  text: string;
  attachments: readonly MessageAttachment[];
  isSendInFlight: () => boolean;
  preserveStoredOnEmpty?: () => boolean;
  older: readonly ComposerDraftEntry[];
}

export interface ComposerDraftWriter {
  schedule(
    key: string | null,
    text: string,
    isSendInFlight: () => boolean,
    attachments?: readonly MessageAttachment[],
    preserveStoredOnEmpty?: () => boolean,
    older?: readonly ComposerDraftEntry[],
    references?: ComposerDraftReferences,
  ): void;
  /** Drop the timer and write this draft now. Empty draft does not delete while a send is in flight or stored draft is unclaimed. */
  flushNow(
    key: string | null,
    text: string,
    isSendInFlight: () => boolean,
    attachments?: readonly MessageAttachment[],
    preserveStoredOnEmpty?: () => boolean,
    older?: readonly ComposerDraftEntry[],
    references?: ComposerDraftReferences,
  ): ComposerDraftEntry[] | null;
  /** Update a pending write's older rows without changing its text, attachments, or timing. */
  replacePendingOlder(key: string, older: readonly ComposerDraftEntry[]): void;
  /** Write whatever schedule() last queued. Used on page hide and before a session switch. */
  flushPending(): void;
  cancel(): void;
  dispose(): void;
}

const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

function sanitizeAttachmentDisplayName(name: string): string {
  const trimmed = name.trim();
  const base = trimmed.split(/[\\/]/).pop()?.trim();
  return base || trimmed || 'attachment';
}

function isValidDraftAttachment(value: unknown): value is MessageAttachment {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<MessageAttachment>;
  return (
    typeof candidate.id === 'string'
    && candidate.id.length > 0
    && (candidate.type === 'image' || candidate.type === 'file')
    && typeof candidate.category === 'string'
    && typeof candidate.name === 'string'
    && typeof candidate.size === 'number'
    && typeof candidate.mimeType === 'string'
    // An inline image with no data cannot be shown again; treat it as unreadable.
    && (candidate.type !== 'image' || (typeof candidate.data === 'string' && candidate.data.length > 0))
  );
}

/** Name of a stored attachment that failed validation, so the notice can say it was not restored. */
function unreadableAttachmentName(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const name = (value as { name?: unknown }).name;
  return sanitizeAttachmentDisplayName(typeof name === 'string' ? name : '');
}

export function composerDraftStorageKey(
  sessionId: string | null,
  sessionless: boolean,
  scopeProjectId: string | null = null,
): string | null {
  // 项目页 composer（sessionless + 项目 id）按项目存草稿；其他 sessionless 场景仍不落盘
  if (sessionless) return scopeProjectId ? `${COMPOSER_DRAFT_KEY_PREFIX}space:${scopeProjectId}` : null;
  if (sessionId === null) return COMPOSER_DRAFT_HOME_KEY;
  return `${COMPOSER_DRAFT_KEY_PREFIX}${sessionId}`;
}

export function composerDraftPreview(text: string, limit = COMPOSER_DRAFT_PREVIEW_LIMIT): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}…`;
}

function hasDraftText(text: string): boolean {
  return text.trim().length > 0;
}

export function hasComposerDraftContent(
  text: string,
  attachments: readonly MessageAttachment[] = [],
  references?: ComposerDraftReferences,
): boolean {
  return hasDraftText(text) || attachments.length > 0 || hasDraftReferences(references);
}

function isSameAttachment(a: MessageAttachment, b: MessageAttachment): boolean {
  if (a.id === b.id) return true;
  return (
    a.type === b.type
    && a.name === b.name
    && a.size === b.size
    && a.mimeType === b.mimeType
    && a.data === b.data
    && a.path === b.path
  );
}

export function isSameComposerDraftEntry(a: ComposerDraftEntry, b: ComposerDraftEntry): boolean {
  if (a.text !== b.text || !sameDraftReferences(a.references, b.references)) return false;
  if (a.attachments.length !== b.attachments.length) return false;
  if (a.dropped.length !== b.dropped.length) return false;
  for (let i = 0; i < a.attachments.length; i += 1) {
    if (!isSameAttachment(a.attachments[i], b.attachments[i])) return false;
  }
  for (let i = 0; i < a.dropped.length; i += 1) {
    if (a.dropped[i] !== b.dropped[i]) return false;
  }
  return true;
}

function dedupeDraftEntries(entries: readonly ComposerDraftEntry[]): ComposerDraftEntry[] {
  const unique: ComposerDraftEntry[] = [];
  for (const entry of entries) {
    if (!hasComposerDraftContent(entry.text, entry.attachments, entry.references) && entry.dropped.length === 0) {
      continue;
    }
    if (!unique.some((existing) => isSameComposerDraftEntry(existing, entry))) {
      unique.push(entry);
    }
  }
  return unique;
}

function normalizeStoredItem(item: unknown): ComposerDraftEntry | null {
  if (!item || typeof item !== 'object') return null;
  const candidate = item as Partial<StoredComposerDraftItem>;
  if (typeof candidate.text !== 'string') return null;
  const storedAttachments: unknown[] = Array.isArray(candidate.attachments) ? candidate.attachments : [];
  const validAttachments = storedAttachments.filter(isValidDraftAttachment);
  const unreadableNames = storedAttachments
    .filter((att) => !isValidDraftAttachment(att))
    .map((att) => unreadableAttachmentName(att) ?? '')
    .filter((name) => name.length > 0);
  const attachments = validAttachments.slice(0, UI.MAX_ATTACHMENTS);
  const overflowNames = validAttachments
    .slice(UI.MAX_ATTACHMENTS)
    .map((att) => sanitizeAttachmentDisplayName(att.name));
  const parsedDropped = Array.isArray(candidate.dropped)
    ? candidate.dropped
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      .map(sanitizeAttachmentDisplayName)
    : [];
  const dropped = [...parsedDropped, ...unreadableNames, ...overflowNames];
  const references = readDraftReferences(candidate.references);
  if (!hasComposerDraftContent(candidate.text, attachments, references) && dropped.length === 0) {
    return null;
  }
  return { text: candidate.text, attachments, dropped, ...(references && { references }) };
}

/** Read all unsent drafts stored for a key, newest first (index 0 = current). */
export function readComposerDraftEntries(
  key: string | null,
  storage?: Pick<ComposerDraftStorage, 'getItem'>,
): ComposerDraftEntry[] {
  if (!key) return [];
  // Boot code also runs where localStorage does not exist (node tests, SSR): no storage = no draft.
  const source = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
  if (!source) return [];
  try {
    const raw = source.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredComposerDraftV1 | StoredComposerDraftV2>;
    if (parsed.v === 1) {
      if (typeof parsed.text !== 'string' || !hasDraftText(parsed.text)) return [];
      return [{ text: parsed.text, attachments: [], dropped: [] }];
    }
    if (parsed.v === 2) {
      const head = normalizeStoredItem(parsed);
      const olderRaw: unknown[] = Array.isArray(parsed.older) ? parsed.older : [];
      const older = olderRaw
        .map(normalizeStoredItem)
        .filter((entry): entry is ComposerDraftEntry => entry !== null);
      return dedupeDraftEntries(head ? [head, ...older] : older);
    }
    return [];
  } catch {
    return [];
  }
}

export function readComposerDraftEntry(
  key: string | null,
  storage?: Pick<ComposerDraftStorage, 'getItem'>,
): ComposerDraftEntry | null {
  return readComposerDraftEntries(key, storage)[0] ?? null;
}

export function readComposerDraft(
  key: string | null,
  storage?: Pick<ComposerDraftStorage, 'getItem'>,
): string | null {
  const entry = readComposerDraftEntry(key, storage);
  return entry ? entry.text : null;
}

function buildStoredItem(entry: ComposerDraftEntry): StoredComposerDraftItem {
  const item: StoredComposerDraftItem = { text: entry.text };
  if (hasDraftReferences(entry.references)) item.references = entry.references;
  if (entry.attachments.length > 0) item.attachments = entry.attachments;
  if (entry.dropped.length > 0) item.dropped = entry.dropped;
  return item;
}

function buildStoredDraftV2(entries: readonly ComposerDraftEntry[]): StoredComposerDraftV2 {
  const [head, ...older] = entries;
  const payload: StoredComposerDraftV2 = { v: 2, ...buildStoredItem(head) };
  if (older.length > 0) payload.older = older.map(buildStoredItem);
  return payload;
}

/** Bytes already held by the other sessions' drafts, counted against the shared total budget. */
function otherDraftsBytes(
  storage: ComposerDraftEnumerableStorage,
  ownKey: string,
  excludeKey: string | null = null,
): number {
  if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return 0;
  let total = 0;
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (!k || k === ownKey || k === excludeKey || !k.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) continue;
    total += utf8ByteLength(storage.getItem(k) ?? '');
  }
  return total;
}

function writeComposerDraftEntriesInternal(
  key: string | null,
  rawEntries: readonly ComposerDraftEntry[],
  storage: ComposerDraftStorage = localStorage,
  excludeKey: string | null = null,
): ComposerDraftEntry[] | null {
  if (!key) return null;
  const cleaned: ComposerDraftEntry[] = [];
  for (const entry of rawEntries) {
    const cleanedDropped = entry.dropped
      .filter((name) => name.trim().length > 0)
      .map(sanitizeAttachmentDisplayName);
    if (!hasComposerDraftContent(entry.text, entry.attachments, entry.references) && cleanedDropped.length === 0) {
      continue;
    }
    cleaned.push({ ...entry, attachments: [...entry.attachments], dropped: cleanedDropped });
  }
  const deduped = dedupeDraftEntries(cleaned);
  if (deduped.length === 0) return null;

  const budget = Math.min(
    COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES,
    Math.max(0, COMPOSER_DRAFT_TOTAL_BUDGET_BYTES - otherDraftsBytes(storage, key, excludeKey)),
  );
  const textOnlyEntries: ComposerDraftEntry[] = deduped.map((entry) => ({
    ...entry,
    attachments: [],
    dropped: [...entry.dropped],
  }));
  let usedBytes = utf8ByteLength(JSON.stringify(buildStoredDraftV2(textOnlyEntries)));

  const fitted: ComposerDraftEntry[] = [];
  let totalKeptAttachments = 0;
  for (const entry of deduped) {
    const kept: MessageAttachment[] = [];
    const dropped: string[] = [...entry.dropped];
    for (const att of entry.attachments) {
      if (kept.length >= UI.MAX_ATTACHMENTS) {
        dropped.push(sanitizeAttachmentDisplayName(att.name));
        continue;
      }
      const overhead = kept.length === 0 ? 18 : 1;
      const attBytes = utf8ByteLength(JSON.stringify(att)) + overhead;
      if (usedBytes + attBytes <= budget) {
        kept.push(att);
        usedBytes += attBytes;
        totalKeptAttachments += 1;
      } else {
        dropped.push(sanitizeAttachmentDisplayName(att.name));
      }
    }
    fitted.push({ ...entry, attachments: kept, dropped });
  }

  const finalEntries = dedupeDraftEntries(fitted);
  const hadDraft = readComposerDraftEntry(key, storage) !== null;
  try {
    storage.setItem(key, JSON.stringify(buildStoredDraftV2(finalEntries)));
    if (!hadDraft) globalThis.window?.dispatchEvent(new Event(COMPOSER_DRAFT_CHANGED_EVENT));
    return finalEntries;
  } catch {
    if (totalKeptAttachments === 0) return null;
    const allDroppedEntries = dedupeDraftEntries(deduped.map((entry) => ({
      ...entry,
      attachments: [],
      dropped: [
        ...entry.dropped,
        ...entry.attachments.map((att) => sanitizeAttachmentDisplayName(att.name)),
      ],
    })));
    try {
      storage.setItem(key, JSON.stringify(buildStoredDraftV2(allDroppedEntries)));
      if (!hadDraft) globalThis.window?.dispatchEvent(new Event(COMPOSER_DRAFT_CHANGED_EVENT));
      return allDroppedEntries;
    } catch {
      return null;
    }
  }
}

/** Empty draft (no text, no attachments, no carried-over dropped names) is ignored. */
export function writeComposerDraft(
  key: string | null,
  text: string,
  attachments: readonly MessageAttachment[] = [],
  storage: ComposerDraftStorage = localStorage,
  extraDropped: readonly string[] = [],
  older: readonly ComposerDraftEntry[] = [],
  references?: ComposerDraftReferences,
): ComposerDraftEntry | null {
  const written = writeComposerDraftEntriesInternal(
    key,
    [{ text, attachments: [...attachments], dropped: [...extraDropped], references }, ...older],
    storage,
  );
  return written?.[0] ?? null;
}

/** Write only when the key holds no draft yet. Returns true when the key ends up holding this draft. */
export function writeComposerDraftIfAbsent(
  key: string | null,
  text: string,
  attachments: readonly MessageAttachment[] = [],
  dropped: readonly string[] = [],
  older: readonly ComposerDraftEntry[] = [],
  excludeKey: string | null = null,
  references?: ComposerDraftReferences,
): boolean {
  if (readComposerDraftEntry(key) !== null) return false;
  return writeComposerDraftEntriesInternal(
    key,
    [{ text, attachments: [...attachments], dropped: [...dropped], references }, ...older],
    localStorage,
    excludeKey,
  ) !== null;
}

/** Remove one draft by index (0 = current, 1+ = older), promoting the next older draft when current is removed. */
function removeComposerDraftAt(
  key: string | null,
  index: number,
  storage?: ComposerDraftStorage,
): ComposerDraftEntry[] {
  if (!key) return [];
  const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
  if (!target) return [];
  const entries = readComposerDraftEntries(key, target);
  if (index < 0 || index >= entries.length) return entries;
  const remaining = entries.filter((_, i) => i !== index);
  if (remaining.length === 0) {
    removeComposerDraft(key, target);
    return [];
  }
  return writeComposerDraftEntriesInternal(key, remaining, target) ?? remaining;
}

/** Remove the specific sent draft entry from storage, preserving newer typing and older drafts. */
export function removeComposerDraftEntry(
  key: string | null,
  targetEntry: ComposerDraftEntry,
  storage?: ComposerDraftStorage,
): ComposerDraftEntry[] {
  if (!key) return [];
  const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
  if (!target) return [];
  const entries = readComposerDraftEntries(key, target);
  if (entries.length === 0) return [];
  let matchIndex = entries.findIndex((entry) => isSameComposerDraftEntry(entry, targetEntry));
  if (matchIndex === -1) {
    matchIndex = entries.findIndex((entry) => (
      entry.text === targetEntry.text
      && sameDraftReferences(entry.references, targetEntry.references)
      && entry.attachments.length === targetEntry.attachments.length
      && entry.attachments.every((att, idx) => att.id === targetEntry.attachments[idx]?.id)
    ));
  }
  if (matchIndex === -1 && hasDraftText(targetEntry.text)) {
    matchIndex = entries.findIndex((entry) => entry.text === targetEntry.text && sameDraftReferences(entry.references, targetEntry.references));
  }
  if (matchIndex === -1) return entries;
  return removeComposerDraftAt(key, matchIndex, target);
}

/** Remove the stored draft matching a reconciled offline send without discarding unrelated older drafts. */
export function removeMatchingComposerDraft(
  key: string | null,
  text: string,
  storage?: ComposerDraftStorage,
): void {
  if (!key) return;
  const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
  if (!target) return;
  const entries = readComposerDraftEntries(key, target);
  if (entries.length === 0) return;
  const matchIndex = entries.findIndex((entry) => entry.text === text);
  if (matchIndex === -1) return;
  removeComposerDraftAt(key, matchIndex, target);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(COMPOSER_DRAFT_ADOPTED_EVENT));
  }
}

export function removeComposerDraft(
  key: string | null,
  storage?: Pick<ComposerDraftStorage, 'removeItem'>,
): void {
  if (!key) return;
  try {
    // Session delete also runs where localStorage does not exist (node tests, SSR).
    const target = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
    const hadDraft = target === globalThis.localStorage && readComposerDraftEntry(key) !== null;
    target?.removeItem(key);
    if (hadDraft) globalThis.window?.dispatchEvent(new Event(COMPOSER_DRAFT_CHANGED_EVENT));
  } catch {
    // Private mode and quota failures leave the in-memory composer as the source of truth.
  }
}

function defaultPageTarget(): ComposerDraftFlushTarget | null {
  return typeof window === 'undefined' ? null : window;
}

function defaultVisibilityTarget(): ComposerDraftVisibilityTarget | null {
  return typeof document === 'undefined' ? null : document;
}

export function createComposerDraftWriter(options: {
  storage?: ComposerDraftStorage;
  delayMs?: number;
  pageTarget?: ComposerDraftFlushTarget | null;
  visibilityTarget?: ComposerDraftVisibilityTarget | null;
  onCommitted?: (key: string, entries: ComposerDraftEntry[]) => void;
  onRemoved?: (key: string) => void;
} = {}): ComposerDraftWriter {
  const storage = options.storage ?? localStorage;
  const delayMs = options.delayMs ?? COMPOSER_DRAFT_DEBOUNCE_MS;
  const pageTarget = options.pageTarget === undefined ? defaultPageTarget() : options.pageTarget;
  const visibilityTarget = options.visibilityTarget === undefined ? defaultVisibilityTarget() : options.visibilityTarget;
  let pending: PendingDraftWrite | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const commit = (entry: PendingDraftWrite): ComposerDraftEntry[] | null => {
    if (!entry.key) return null;
    if (!hasComposerDraftContent(entry.text, entry.attachments, entry.references)) {
      // Optimistic clear empties the box before anyone knows whether the send landed,
      // and an unclaimed stored draft has not been put back into the box yet.
      // Deleting here would drop the only copy.
      if (entry.isSendInFlight() || entry.preserveStoredOnEmpty?.()) return null;
      if (entry.older.length > 0) {
        const promoted = writeComposerDraftEntriesInternal(entry.key, entry.older, storage);
        if (promoted) {
          options.onCommitted?.(entry.key, promoted);
        }
        return promoted;
      }
      removeComposerDraft(entry.key, storage);
      options.onRemoved?.(entry.key);
      return [];
    }
    const committed = writeComposerDraftEntriesInternal(
      entry.key,
      [{ text: entry.text, attachments: [...entry.attachments], dropped: [], references: entry.references }, ...entry.older],
      storage,
    );
    if (committed) {
      options.onCommitted?.(entry.key, committed);
    }
    return committed;
  };

  const cancelTimer = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const flushPending = (): void => {
    const entry = pending;
    pending = null;
    cancelTimer();
    if (entry) commit(entry);
  };

  const onPageHide = (): void => {
    flushPending();
  };

  const onVisibility = (): void => {
    if (visibilityTarget?.visibilityState === 'hidden') flushPending();
  };

  pageTarget?.addEventListener('pagehide', onPageHide);
  visibilityTarget?.addEventListener('visibilitychange', onVisibility);

  return {
    schedule(key, text, isSendInFlight, attachments = [], preserveStoredOnEmpty, older = [], references) {
      pending = { key, text, attachments, isSendInFlight, preserveStoredOnEmpty, older, references };
      cancelTimer();
      timer = setTimeout(() => {
        timer = null;
        const entry = pending;
        pending = null;
        if (entry) commit(entry);
      }, delayMs);
    },
    flushNow(key, text, isSendInFlight, attachments = [], preserveStoredOnEmpty, older = [], references) {
      pending = null;
      cancelTimer();
      return commit({ key, text, attachments, isSendInFlight, preserveStoredOnEmpty, older, references });
    },
    replacePendingOlder(key, older) {
      if (pending?.key === key) pending.older = older;
    },
    flushPending,
    cancel() {
      pending = null;
      cancelTimer();
    },
    dispose() {
      pending = null;
      cancelTimer();
      pageTarget?.removeEventListener('pagehide', onPageHide);
      visibilityTarget?.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
