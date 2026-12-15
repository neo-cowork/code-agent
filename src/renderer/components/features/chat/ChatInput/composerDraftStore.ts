// Per-session idle composer draft (text + inline attachments within budget).
// Voice and @refs are not stored. localStorage only — queued_inputs is for messages handed to host.

import { COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES, COMPOSER_DRAFT_TOTAL_BUDGET_BYTES, UI } from '@shared/constants';
import type { MessageAttachment } from '@shared/contract';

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
  if (!entry || entry.attachments.length > 0 || entry.dropped.length > 0) return '';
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

interface StoredComposerDraftV2 {
  v: 2;
  text: string;
  attachments?: MessageAttachment[];
  dropped?: string[];
}

export interface ComposerDraftEntry {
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
  key: string | null;
  text: string;
  attachments: readonly MessageAttachment[];
  isSendInFlight: () => boolean;
  preserveStoredOnEmpty?: () => boolean;
}

export interface ComposerDraftWriter {
  schedule(
    key: string | null,
    text: string,
    isSendInFlight: () => boolean,
    attachments?: readonly MessageAttachment[],
    preserveStoredOnEmpty?: () => boolean,
  ): void;
  /** Drop the timer and write this draft now. Empty draft does not delete while a send is in flight or stored draft is unclaimed. */
  flushNow(
    key: string | null,
    text: string,
    isSendInFlight: () => boolean,
    attachments?: readonly MessageAttachment[],
    preserveStoredOnEmpty?: () => boolean,
  ): void;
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
): boolean {
  return hasDraftText(text) || attachments.length > 0;
}

export function readComposerDraftEntry(
  key: string | null,
  storage?: Pick<ComposerDraftStorage, 'getItem'>,
): ComposerDraftEntry | null {
  if (!key) return null;
  // Boot code also runs where localStorage does not exist (node tests, SSR): no storage = no draft.
  const source = storage ?? (typeof localStorage === 'undefined' ? null : localStorage);
  if (!source) return null;
  try {
    const raw = source.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredComposerDraftV1 | StoredComposerDraftV2>;
    if (parsed.v === 1) {
      if (typeof parsed.text !== 'string' || !hasDraftText(parsed.text)) return null;
      return { text: parsed.text, attachments: [], dropped: [] };
    }
    if (parsed.v === 2) {
      if (typeof parsed.text !== 'string') return null;
      const storedAttachments: unknown[] = Array.isArray(parsed.attachments) ? parsed.attachments : [];
      const validAttachments = storedAttachments.filter(isValidDraftAttachment);
      const unreadableNames = storedAttachments
        .filter((item) => !isValidDraftAttachment(item))
        .map((item) => unreadableAttachmentName(item) ?? '')
        .filter((name) => name.length > 0);
      const attachments = validAttachments.slice(0, UI.MAX_ATTACHMENTS);
      const overflowNames = validAttachments
        .slice(UI.MAX_ATTACHMENTS)
        .map((att) => sanitizeAttachmentDisplayName(att.name));
      const parsedDropped = Array.isArray(parsed.dropped)
        ? parsed.dropped
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map(sanitizeAttachmentDisplayName)
        : [];
      const dropped = [...parsedDropped, ...unreadableNames, ...overflowNames];
      if (!hasDraftText(parsed.text) && attachments.length === 0 && dropped.length === 0) {
        return null;
      }
      return { text: parsed.text, attachments, dropped };
    }
    return null;
  } catch {
    return null;
  }
}

export function readComposerDraft(
  key: string | null,
  storage?: Pick<ComposerDraftStorage, 'getItem'>,
): string | null {
  const entry = readComposerDraftEntry(key, storage);
  return entry ? entry.text : null;
}

function buildStoredDraftV2(
  text: string,
  attachments: MessageAttachment[],
  dropped: string[],
): StoredComposerDraftV2 {
  const payload: StoredComposerDraftV2 = { v: 2, text };
  if (attachments.length > 0) payload.attachments = attachments;
  if (dropped.length > 0) payload.dropped = dropped;
  return payload;
}

/** Bytes already held by the other sessions' drafts, counted against the shared total budget. */
function otherDraftsBytes(storage: ComposerDraftEnumerableStorage, ownKey: string): number {
  if (typeof storage.length !== 'number' || typeof storage.key !== 'function') return 0;
  let total = 0;
  for (let i = 0; i < storage.length; i += 1) {
    const k = storage.key(i);
    if (!k || k === ownKey || !k.startsWith(COMPOSER_DRAFT_KEY_PREFIX)) continue;
    total += utf8ByteLength(storage.getItem(k) ?? '');
  }
  return total;
}

/** Empty draft (no text, no attachments, no carried-over dropped names) is ignored. */
export function writeComposerDraft(
  key: string | null,
  text: string,
  attachments: readonly MessageAttachment[] = [],
  storage: ComposerDraftStorage = localStorage,
  extraDropped: readonly string[] = [],
): ComposerDraftEntry | null {
  const cleanedExtra = extraDropped
    .filter((name) => name.trim().length > 0)
    .map(sanitizeAttachmentDisplayName);
  if (!key || (!hasDraftText(text) && attachments.length === 0 && cleanedExtra.length === 0)) {
    return null;
  }

  const kept: MessageAttachment[] = [];
  const dropped: string[] = [...cleanedExtra];
  let usedBytes = utf8ByteLength(JSON.stringify({ v: 2, text }));
  const budget = Math.min(
    COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES,
    Math.max(0, COMPOSER_DRAFT_TOTAL_BUDGET_BYTES - otherDraftsBytes(storage, key)),
  );

  for (const att of attachments) {
    if (kept.length >= UI.MAX_ATTACHMENTS) {
      dropped.push(sanitizeAttachmentDisplayName(att.name));
      continue;
    }
    const attBytes = utf8ByteLength(JSON.stringify(att)) + 1;
    if (usedBytes + attBytes <= budget) {
      kept.push(att);
      usedBytes += attBytes;
    } else {
      dropped.push(sanitizeAttachmentDisplayName(att.name));
    }
  }

  const hadDraft = readComposerDraftEntry(key, storage) !== null;
  try {
    storage.setItem(key, JSON.stringify(buildStoredDraftV2(text, kept, dropped)));
    if (!hadDraft) globalThis.window?.dispatchEvent(new Event(COMPOSER_DRAFT_CHANGED_EVENT));
    return { text, attachments: kept, dropped };
  } catch {
    if (kept.length === 0) return null;
    const allDropped = [
      ...cleanedExtra,
      ...attachments.map((att) => sanitizeAttachmentDisplayName(att.name)),
    ];
    try {
      storage.setItem(key, JSON.stringify(buildStoredDraftV2(text, [], allDropped)));
      if (!hadDraft) globalThis.window?.dispatchEvent(new Event(COMPOSER_DRAFT_CHANGED_EVENT));
      return { text, attachments: [], dropped: allDropped };
    } catch {
      return null;
    }
  }
}

/** Write only when the key holds no draft yet. Returns true when the key ends up holding this draft. */
export function writeComposerDraftIfAbsent(
  key: string | null,
  text: string,
  attachments: readonly MessageAttachment[] = [],
  dropped: readonly string[] = [],
): boolean {
  if (readComposerDraftEntry(key) !== null) return false;
  return writeComposerDraft(key, text, attachments, localStorage, dropped) !== null;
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
  onCommitted?: (key: string, entry: ComposerDraftEntry) => void;
  onRemoved?: (key: string) => void;
} = {}): ComposerDraftWriter {
  const storage = options.storage ?? localStorage;
  const delayMs = options.delayMs ?? COMPOSER_DRAFT_DEBOUNCE_MS;
  const pageTarget = options.pageTarget === undefined ? defaultPageTarget() : options.pageTarget;
  const visibilityTarget = options.visibilityTarget === undefined ? defaultVisibilityTarget() : options.visibilityTarget;
  let pending: PendingDraftWrite | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const commit = (entry: PendingDraftWrite): void => {
    if (!entry.key) return;
    if (!hasComposerDraftContent(entry.text, entry.attachments)) {
      // Optimistic clear empties the box before anyone knows whether the send landed,
      // and an unclaimed stored draft has not been put back into the box yet.
      // Deleting here would drop the only copy.
      if (entry.isSendInFlight() || entry.preserveStoredOnEmpty?.()) return;
      removeComposerDraft(entry.key, storage);
      options.onRemoved?.(entry.key);
      return;
    }
    const committed = writeComposerDraft(entry.key, entry.text, entry.attachments, storage);
    if (committed) {
      options.onCommitted?.(entry.key, committed);
    }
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
    schedule(key, text, isSendInFlight, attachments = [], preserveStoredOnEmpty) {
      pending = { key, text, attachments, isSendInFlight, preserveStoredOnEmpty };
      cancelTimer();
      timer = setTimeout(() => {
        timer = null;
        const entry = pending;
        pending = null;
        if (entry) commit(entry);
      }, delayMs);
    },
    flushNow(key, text, isSendInFlight, attachments = [], preserveStoredOnEmpty) {
      pending = null;
      cancelTimer();
      commit({ key, text, attachments, isSendInFlight, preserveStoredOnEmpty });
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
