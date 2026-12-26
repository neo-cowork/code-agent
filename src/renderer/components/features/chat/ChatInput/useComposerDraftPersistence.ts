import { hasDraftReferences, sameDraftReferences, type ComposerDraftReferences } from './composerDraftReferences';
import { useCallback, useEffect, useRef, useState } from 'react';
import { UI } from '@shared/constants';
import type { MessageAttachment } from '@shared/contract';
import { mergeAttachments } from './attachmentDedupe';
import { discardRejectedAttachments } from './attachmentDiscard';
import {
  COMPOSER_DRAFT_ADOPTED_EVENT,
  COMPOSER_DRAFT_DEBOUNCE_MS,
  COMPOSER_DRAFT_SEND_TIMEOUT_MS,
  composerDraftPreview,
  clearComposerDraftRoundtrip,
  composerDraftStorageKey,
  markComposerDraftRoundtrip,
  peekComposerDraftRoundtripText,
  createComposerDraftWriter,
  hasComposerDraftContent,
  isSameComposerDraftEntry,
  readComposerDraftEntries,
  removeComposerDraft,
  removeComposerDraftEntry,
  writeComposerDraft,
  type ComposerDraftEntry,
  type ComposerDraftSendOutcome,
  type ComposerDraftWriter,
} from './composerDraftStore';

const EMPTY_ATTACHMENTS: MessageAttachment[] = [];
const MAX_VISIBLE_DRAFT_NOTICES = 2;
const DETACHED_SEND_REMOVED_EVENT = 'neo:composer-draft-detached-send-removed';

type DetachedSendRemoved = CustomEvent<{ key: string; entry: ComposerDraftEntry }>;

interface DraftRefill {
  text: string;
  attachmentIds: string[];
  sentEntry?: ComposerDraftEntry | null;
}

interface InFlightSendSnapshot {
  token: number;
  key: string | null;
  sentEntry: ComposerDraftEntry | null;
  refill: DraftRefill | null;
  writeFailed: boolean;
  /** True once React has rendered the post-clear empty box after the most recent send on this chat. */
  sawEmptyAfterClear: boolean;
  /** True only when the box received new follow-up input after the optimistic clear. */
  sawFollowUpEdit: boolean;
}

interface PendingFollowUpRollback {
  refill: DraftRefill;
  followUpEntry: ComposerDraftEntry;
  olderBehindSend: ComposerDraftEntry[];
}

interface ComposerDraftNoticeItem {
  text: string;
  preview: string;
  attachmentNames: string[];
  droppedNames: string[];
  referenceCount: number;
}

interface ComposerDraftNotice extends ComposerDraftNoticeItem {
  /** Visible rows, newest first (at most 2). */
  items: ComposerDraftNoticeItem[];
  /** Select which row the next putBack()/discard() acts on. */
  selectRow: (index: number) => void;
}

interface ComposerDraftPersistence {
  notice: ComposerDraftNotice | null;
  putBack: (index?: number) => void;
  discard: (index?: number) => void;
  /** Claims the stored row that offline recovery is about to restore into the box. */
  claimRestoredDraft: (entry: ComposerDraftEntry) => void;
  /**
   * Call immediately before the optimistic setValue('') / setAttachments([]).
   * Flushes the current draft and marks the send in flight so the empty box
   * does not delete the stored draft. Returns a token to pass back to noteSendSettled.
   */
  noteOptimisticClear: (refillText?: string | null) => number;
  /** Delete only the sent draft for 'success'. Failure and timeout keep all drafts. */
  noteSendSettled: (outcome: ComposerDraftSendOutcome, sendToken?: number) => void;
  /**
   * Public send wrapper: optimistic-clear hold, then delete only when `send`
   * resolves true. false, a throw, and a timeout all leave the stored drafts.
   */
  trackSend: (send: () => boolean | Promise<boolean>) => Promise<boolean | 'timeout'>;
}

function matchesEntryBox(
  entry: ComposerDraftEntry,
  text: string,
  attachments: readonly MessageAttachment[],
  references?: ComposerDraftReferences,
): boolean {
  return entry.text === text
    && sameDraftReferences(entry.references, references)
    && entry.attachments.length === attachments.length
    && entry.attachments.every((att, index) => att.id === attachments[index]?.id);
}

function findMatchingDraftEntryIndex(
  entries: readonly ComposerDraftEntry[],
  target: ComposerDraftEntry,
): number {
  let matchIndex = entries.findIndex((entry) => isSameComposerDraftEntry(entry, target));
  if (matchIndex === -1) {
    matchIndex = entries.findIndex((entry) => (
      entry.text === target.text
      && sameDraftReferences(entry.references, target.references)
      && entry.attachments.length === target.attachments.length
      && entry.attachments.every((att, idx) => att.id === target.attachments[idx]?.id)
    ));
  }
  if (matchIndex === -1 && target.text.trim().length > 0) {
    matchIndex = entries.findIndex((entry) => entry.text === target.text && sameDraftReferences(entry.references, target.references));
  }
  return matchIndex;
}

function removeOneMatchingEntry(
  entries: readonly ComposerDraftEntry[],
  target: ComposerDraftEntry | null,
): ComposerDraftEntry[] {
  if (!target) return [...entries];
  const idx = findMatchingDraftEntryIndex(entries, target);
  if (idx === -1) return [...entries];
  return entries.filter((_, i) => i !== idx);
}

function hasInFlightSendForKey(
  sends: ReadonlyMap<number, InFlightSendSnapshot>,
  targetKey: string | null,
): boolean {
  if (!targetKey) return false;
  for (const snapshot of sends.values()) {
    if (snapshot.key === targetKey) return true;
  }
  return false;
}

function getLatestInFlightSendForKey(
  sends: ReadonlyMap<number, InFlightSendSnapshot>,
  targetKey: string | null,
): InFlightSendSnapshot | null {
  if (!targetKey) return null;
  let latest: InFlightSendSnapshot | null = null;
  for (const snapshot of sends.values()) {
    if (snapshot.key === targetKey) latest = snapshot;
  }
  return latest;
}

function toNoticeItem(entry: ComposerDraftEntry): ComposerDraftNoticeItem {
  return {
    text: entry.text,
    preview: entry.text.trim() ? composerDraftPreview(entry.text) : '',
    attachmentNames: entry.attachments.map((att) => att.name.split(/[\\/]/).pop() || att.name),
    droppedNames: entry.dropped,
    referenceCount: (entry.references?.sessions?.length ?? 0) + (entry.references?.artifacts?.length ?? 0),
  };
}

/** Initial composer text for a mount that follows an in-app roundtrip (Settings -> back); '' otherwise. */
export function readComposerRoundtripText(
  sessionId: string | null,
  sessionless: boolean,
  scopeProjectId: string | null,
): string {
  return peekComposerDraftRoundtripText(composerDraftStorageKey(sessionId, sessionless, scopeProjectId));
}

export function useComposerDraftPersistence(args: {
  sessionId: string | null;
  sessionless: boolean;
  /** 项目页 composer 的项目 id：sessionless 时据此按项目落草稿。 */
  scopeProjectId?: string | null;
  value: string;
  setValue: (value: string) => void;
  attachments?: MessageAttachment[];
  setAttachments?: (attachments: MessageAttachment[]) => void;
  references?: ComposerDraftReferences;
  restoreReferences?: (references: ComposerDraftReferences) => void;
  /** Queued-edit mode borrows the box. Don't persist that text or clear the idle draft when it leaves. */
  suspend?: boolean;
}): ComposerDraftPersistence {
  const {
    sessionId,
    sessionless,
    scopeProjectId = null,
    value,
    setValue,
    attachments = EMPTY_ATTACHMENTS,
    setAttachments, references, restoreReferences,
    suspend = false,
  } = args;
  const key = composerDraftStorageKey(sessionId, sessionless, scopeProjectId);
  const keyRef = useRef(key);
  const prevKeyRef = useRef(key);
  const valueRef = useRef(value);
  valueRef.current = value;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const referencesRef = useRef(references);
  referencesRef.current = references;
  const nextSendTokenRef = useRef(1);
  // Track every in-flight send by token so overlapping sends in the same chat settle independently.
  const inFlightSendsRef = useRef<Map<number, InFlightSendSnapshot>>(new Map());
  // When a failed send's rollback replaces in-flight follow-up typing with the sent draft,
  // preserve that follow-up draft instead of letting the rollback overwrite it.
  const pendingFollowUpRollbackRef = useRef<PendingFollowUpRollback | null>(null);
  const ignoreNextEmptyRef = useRef(true);
  const wasSuspendedRef = useRef(false);
  const writerRef = useRef<ComposerDraftWriter | null>(null);
  const pendingRowIndexRef = useRef<number | null>(null);
  const [inFlightKeys, setInFlightKeys] = useState<string[]>([]);
  const syncInFlightKeys = useCallback(() => {
    const nextKeys: string[] = [];
    for (const snapshot of inFlightSendsRef.current.values()) {
      if (snapshot.key && !nextKeys.includes(snapshot.key)) {
        nextKeys.push(snapshot.key);
      }
    }
    setInFlightKeys((prev) => (
      prev.length === nextKeys.length && prev.every((k, i) => k === nextKeys[i])
        ? prev
        : nextKeys
    ));
  }, []);
  const [storedEntries, setStoredEntries] = useState<ComposerDraftEntry[]>(() => readComposerDraftEntries(key));
  const storedEntriesRef = useRef(storedEntries);
  storedEntriesRef.current = storedEntries;
  const updateStoredEntries = useCallback((next: ComposerDraftEntry[]) => {
    storedEntriesRef.current = next;
    setStoredEntries(next);
  }, []);

  // Older unhandled drafts kept behind the user's active typing buffer (newest first).
  const olderDraftsRef = useRef<ComposerDraftEntry[]>(
    hasComposerDraftContent(value, attachments, references) && storedEntries.length > 0
      ? (matchesEntryBox(storedEntries[0], value, attachments, references) ? storedEntries.slice(1) : storedEntries)
      : [],
  );
  // A failed send also protects an empty box, but rollback refills an already claimed draft.
  const unclaimedStoredRef = useRef<boolean | DraftRefill>(
    storedEntries.length > 0 && !hasComposerDraftContent(value, attachments, references),
  );

  useEffect(() => {
    const writer = createComposerDraftWriter({
      delayMs: COMPOSER_DRAFT_DEBOUNCE_MS,
      onCommitted: (committedKey, entries) => {
        if (committedKey === keyRef.current) {
          unclaimedStoredRef.current = false;
          updateStoredEntries(entries);
        }
      },
      onRemoved: (removedKey) => {
        if (removedKey === keyRef.current) {
          unclaimedStoredRef.current = false;
          updateStoredEntries([]);
        }
      },
    });
    writerRef.current = writer;
    clearComposerDraftRoundtrip(keyRef.current);
    return () => {
      // Unmount (e.g. the Settings page replaces the chat): write the draft now so
      // the pending debounce is not lost, and remember the key for the return trip.
      const unmountKey = keyRef.current;
      if (wasSuspendedRef.current || !hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current)) {
        // Empty box: an untouched stored draft must stay for the bar, so only run what was already scheduled.
        writer.flushPending();
        clearComposerDraftRoundtrip(unmountKey);
      } else {
        const unmountOlder = olderDraftsRef.current.length > 0
          ? olderDraftsRef.current
          : (unclaimedStoredRef.current ? storedEntriesRef.current : []);
        writer.flushNow(
          unmountKey,
          valueRef.current,
          () => hasInFlightSendForKey(inFlightSendsRef.current, unmountKey),
          attachmentsRef.current,
          () => Boolean(unclaimedStoredRef.current),
          unmountOlder, referencesRef.current,
        );
        markComposerDraftRoundtrip(unmountKey);
      }
      writer.dispose();
      if (writerRef.current === writer) writerRef.current = null;
    };
  }, [updateStoredEntries]);

  useEffect(() => {
    const onAdopted = () => {
      const next = readComposerDraftEntries(keyRef.current);
      writerRef.current?.cancel();
      pendingFollowUpRollbackRef.current = null;
      const hasBoxContent = hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current);
      if (hasBoxContent && next.length > 0) {
        olderDraftsRef.current = matchesEntryBox(next[0], valueRef.current, attachmentsRef.current, referencesRef.current)
          ? next.slice(1)
          : next;
      } else {
        olderDraftsRef.current = [];
      }
      unclaimedStoredRef.current = next.length > 0 && !hasBoxContent;
      updateStoredEntries(next);
    };
    const onDetachedSendRemoved = (event: Event) => {
      const { key: settledKey, entry } = (event as DetachedSendRemoved).detail;
      if (settledKey !== keyRef.current) return;
      const older = removeOneMatchingEntry(olderDraftsRef.current, entry);
      olderDraftsRef.current = older;
      // The replacement composer may already have scheduled a follow-up draft. Keep
      // that draft and its deadline, but stop the obsolete row from being written back.
      writerRef.current?.replacePendingOlder(settledKey, older);
      const remaining = readComposerDraftEntries(settledKey);
      if (unclaimedStoredRef.current === true) unclaimedStoredRef.current = remaining.length > 0;
      updateStoredEntries(remaining);
    };
    window.addEventListener(COMPOSER_DRAFT_ADOPTED_EVENT, onAdopted);
    window.addEventListener(DETACHED_SEND_REMOVED_EVENT, onDetachedSendRemoved);
    return () => {
      window.removeEventListener(COMPOSER_DRAFT_ADOPTED_EVENT, onAdopted);
      window.removeEventListener(DETACHED_SEND_REMOVED_EVENT, onDetachedSendRemoved);
    };
  }, [updateStoredEntries]);

  useEffect(() => {
    const writer = writerRef.current;
    if (!writer) return;
    if (suspend) {
      // The box now shows a queued message. Flush the idle draft that was already
      // scheduled, and don't replace it with the queued body.
      if (!wasSuspendedRef.current) {
        writer.flushPending();
        // The committed idle drafts are now what the notice will offer after editing.
        // Keep an in-memory fallback only if the storage write failed.
        if (!unclaimedStoredRef.current) olderDraftsRef.current = [];
      }
      wasSuspendedRef.current = true;
      if (prevKeyRef.current !== key) {
        olderDraftsRef.current = [];
        pendingFollowUpRollbackRef.current = null;
        pendingRowIndexRef.current = null;
        prevKeyRef.current = key;
        keyRef.current = key;
        ignoreNextEmptyRef.current = true;
        const nextStored = readComposerDraftEntries(key);
        unclaimedStoredRef.current = nextStored.length > 0;
        updateStoredEntries(nextStored);
      }
      return;
    }
    if (wasSuspendedRef.current) {
      wasSuspendedRef.current = false;
      ignoreNextEmptyRef.current = true;
      // Residual references or edits made during save are new content. Park the
      // idle drafts behind them before scheduling a write or flushing on switch.
      const currentStored = readComposerDraftEntries(prevKeyRef.current);
      if (currentStored.length > 0) {
        unclaimedStoredRef.current = true;
        updateStoredEntries(currentStored);
      }
    }
    if (prevKeyRef.current !== key) {
      const previousKey = prevKeyRef.current;
      const previousOlder = olderDraftsRef.current.length > 0
        ? olderDraftsRef.current
        : (unclaimedStoredRef.current ? storedEntriesRef.current : []);
      prevKeyRef.current = key;
      keyRef.current = key;
      olderDraftsRef.current = [];
      pendingFollowUpRollbackRef.current = null;
      pendingRowIndexRef.current = null;
      // Session switch clears the box in a later effect. This render still has
      // the previous session's text and attachments, so flush them onto the previous key first.
      if (hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current)) {
        writer.flushNow(
          previousKey,
          valueRef.current,
          () => false,
          attachmentsRef.current,
          () => Boolean(unclaimedStoredRef.current),
          previousOlder, referencesRef.current,
        );
      } else {
        writer.flushPending();
      }
      ignoreNextEmptyRef.current = true;
      const nextStored = readComposerDraftEntries(key);
      unclaimedStoredRef.current = nextStored.length > 0;
      updateStoredEntries(nextStored);
      return;
    }
    keyRef.current = key;
    const isEmpty = !hasComposerDraftContent(value, attachments, references);
    const latestSend = getLatestInFlightSendForKey(inFlightSendsRef.current, key);
    if (latestSend) {
      if (isEmpty) {
        for (const activeSend of inFlightSendsRef.current.values()) {
          if (activeSend.key === key) activeSend.sawEmptyAfterClear = true;
        }
      } else if (
        latestSend.sawEmptyAfterClear
        || !latestSend.sentEntry
        || !matchesEntryBox(latestSend.sentEntry, value, attachments, references)
      ) {
        for (const activeSend of inFlightSendsRef.current.values()) {
          if (activeSend.key === key) activeSend.sawFollowUpEdit = true;
        }
      }
    }
    const pendingRollback = pendingFollowUpRollbackRef.current;
    if (pendingRollback && !isEmpty) {
      const { refill, followUpEntry, olderBehindSend } = pendingRollback;
      const matchesRefill = refill.text === value
        && refill.attachmentIds.length === attachments.length
        && refill.attachmentIds.every((id, index) => id === attachments[index].id);
      if (matchesRefill) {
        pendingFollowUpRollbackRef.current = null;
        olderDraftsRef.current = [followUpEntry, ...olderBehindSend];
        unclaimedStoredRef.current = false;
      } else if (!matchesEntryBox(followUpEntry, value, attachments, references)) {
        // Caller kept follow-up content (e.g. /schedule) and user continued editing it.
        pendingFollowUpRollbackRef.current = null;
      }
    } else if (pendingRollback && isEmpty) {
      pendingFollowUpRollbackRef.current = null;
    }
    if (isEmpty && ignoreNextEmptyRef.current) {
      // Mount and the post-switch clear both start from an empty box. That
      // empty state is not the user deleting the stored draft.
      ignoreNextEmptyRef.current = false;
      return;
    }
    ignoreNextEmptyRef.current = false;
    const older = olderDraftsRef.current;
    // An optimistic clear protects storage, but deleting a subsequent edit should
    // promote the parked drafts immediately, even while the original send is pending.
    if (isEmpty && older.length > 0 && (!latestSend || latestSend.sawFollowUpEdit)) {
      writer.cancel();
      const [head, ...rest] = older;
      const restored = writeComposerDraft(
        key,
        head.text,
        head.attachments,
        localStorage,
        head.dropped,
        rest, head.references,
      );
      // Settlement still needs the parked list to distinguish overlapping sends.
      if (!latestSend) olderDraftsRef.current = [];
      unclaimedStoredRef.current = true;
      // If storage refuses the write, keep the older drafts actionable in memory for this mount.
      updateStoredEntries(restored ? readComposerDraftEntries(key) : older);
      return;
    }
    if (isEmpty && unclaimedStoredRef.current) {
      // Stored drafts are still unclaimed in the notice bar: dropping stray input
      // back to empty cancels any uncommitted write instead of wiping storage.
      writer.cancel();
      return;
    }
    if (!isEmpty && unclaimedStoredRef.current) {
      const refill = unclaimedStoredRef.current;
      const currentStored = storedEntriesRef.current.length > 0
        ? storedEntriesRef.current
        : readComposerDraftEntries(key);
      if (refill !== true && refill.text === value
        && refill.attachmentIds.length === attachments.length
        && refill.attachmentIds.every((id, index) => id === attachments[index].id)) {
        unclaimedStoredRef.current = false;
        if (refill.sentEntry) {
          const baseOlder = olderDraftsRef.current.length > 0 ? olderDraftsRef.current : currentStored;
          olderDraftsRef.current = removeOneMatchingEntry(baseOlder, refill.sentEntry);
        }
      } else {
        olderDraftsRef.current = currentStored;
      }
    }
    writer.schedule(
      key,
      value,
      () => hasInFlightSendForKey(inFlightSendsRef.current, key),
      attachments,
      () => Boolean(unclaimedStoredRef.current),
      olderDraftsRef.current, references,
    );
  }, [attachments, key, references, suspend, updateStoredEntries, value]);

  const noteOptimisticClear = useCallback((refillText: string | null = valueRef.current): number => {
    pendingFollowUpRollbackRef.current = null;
    const sendKey = keyRef.current;
    const sendOlder = olderDraftsRef.current.length > 0
      ? olderDraftsRef.current
      : (unclaimedStoredRef.current ? storedEntriesRef.current : []);
    const token = nextSendTokenRef.current;
    nextSendTokenRef.current += 1;
    const hasCurrent = hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current);
    // Hold, do not remove. Success is the only outcome that deletes the sent draft.
    const committed = writerRef.current?.flushNow(
      sendKey,
      valueRef.current,
      () => true,
      attachmentsRef.current,
      () => Boolean(unclaimedStoredRef.current),
      sendOlder, referencesRef.current,
    );
    const writeFailed = hasCurrent && sendOlder.length > 0 && !committed;
    let sentEntry: ComposerDraftEntry | null = null;
    if (hasCurrent) {
      sentEntry = committed?.[0] ?? { text: valueRef.current, attachments: [...attachmentsRef.current], dropped: [], references: referencesRef.current };
    } else if (!unclaimedStoredRef.current && !hasInFlightSendForKey(inFlightSendsRef.current, sendKey)) {
      // Allow a claimed draft whose refill has not rendered yet. A chip or screenshot
      // sent from an empty box does not own the notice rows or another pending send.
      sentEntry = storedEntriesRef.current[0] ?? readComposerDraftEntries(sendKey)[0] ?? null;
    }
    const refill: DraftRefill | null = refillText === null ? null : {
      text: refillText,
      attachmentIds: attachmentsRef.current.map((attachment) => attachment.id),
      sentEntry,
    };
    const olderBehindSend = sentEntry
      ? sendOlder.filter((entry) => !isSameComposerDraftEntry(entry, sentEntry))
      : sendOlder;
    // Submitting a new message supersedes any prior follow-up typing state on this chat:
    // the box is about to clear for this new send.
    for (const activeSend of inFlightSendsRef.current.values()) {
      if (activeSend.key === sendKey) {
        activeSend.sawEmptyAfterClear = false;
        activeSend.sawFollowUpEdit = false;
      }
    }
    inFlightSendsRef.current.set(token, {
      token,
      key: sendKey,
      sentEntry,
      refill,
      writeFailed,
      sawEmptyAfterClear: false,
      sawFollowUpEdit: false,
    });
    syncInFlightKeys();
    // While any send on this chat is in flight, follow-up typing must keep the in-flight
    // draft(s) and the older drafts behind them until each send settles.
    olderDraftsRef.current = sentEntry ? [sentEntry, ...olderBehindSend] : olderBehindSend;
    return token;
  }, [syncInFlightKeys]);

  const noteSendSettled = useCallback((outcome: ComposerDraftSendOutcome, sendToken?: number) => {
    let inFlight: InFlightSendSnapshot | undefined;
    if (typeof sendToken === 'number') {
      inFlight = inFlightSendsRef.current.get(sendToken);
      if (inFlight) {
        inFlightSendsRef.current.delete(sendToken);
      }
    } else {
      let lastToken: number | undefined;
      for (const token of inFlightSendsRef.current.keys()) {
        lastToken = token;
      }
      if (lastToken !== undefined) {
        inFlight = inFlightSendsRef.current.get(lastToken);
        inFlightSendsRef.current.delete(lastToken);
      }
    }
    syncInFlightKeys();
    if (!inFlight) {
      return;
    }

    const { key: sendKey, sentEntry, writeFailed, refill } = inFlight;
    const isCurrentKey = sendKey === keyRef.current;
    const remainingInFlightOnSendKey = hasInFlightSendForKey(inFlightSendsRef.current, sendKey);
    // Cancel any debounced write scheduled while in flight on this key so it cannot
    // overwrite or revive the sent draft once settled.
    if (isCurrentKey) {
      writerRef.current?.cancel();
    }
    // Queued edit borrows the editor; its content must never be flushed as a draft on settlement.
    const hasFollowUpBox = isCurrentKey
      && !wasSuspendedRef.current
      && inFlight.sawFollowUpEdit
      && hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current);
    if (outcome !== 'success') {
      if (isCurrentKey && !wasSuspendedRef.current) {
        const olderWithoutSent = removeOneMatchingEntry(olderDraftsRef.current, sentEntry);
        if (hasFollowUpBox) {
          const followUpEntry: ComposerDraftEntry = {
            text: valueRef.current,
            attachments: [...attachmentsRef.current],
            dropped: [], references: referencesRef.current,
          };
          const fallbackOlder = sentEntry ? [sentEntry, ...olderWithoutSent] : olderWithoutSent;
          olderDraftsRef.current = fallbackOlder;
          unclaimedStoredRef.current = false;
          // If the caller's rollback next replaces the box with the failed sent draft, keep
          // the displaced follow-up draft ahead of olderWithoutSent so storage becomes
          // [sent, follow-up, ...older]. Callers that leave follow-up in the box (/schedule,
          // /goal) never match `refill`, so storage stays [follow-up, sent, ...older].
          if (refill && (!sentEntry || !isSameComposerDraftEntry(followUpEntry, sentEntry))) {
            pendingFollowUpRollbackRef.current = {
              refill,
              followUpEntry,
              olderBehindSend: olderWithoutSent,
            };
          }
          writerRef.current?.flushNow(
            sendKey,
            valueRef.current,
            () => hasInFlightSendForKey(inFlightSendsRef.current, sendKey),
            attachmentsRef.current,
            () => false,
            fallbackOlder, referencesRef.current,
          );
        } else {
          // Keep sentEntry in olderDraftsRef until a matching refill claims it into the box,
          // so unrefilled failed sends stay preserved if another overlapping send later refills.
          const currentEntries = readComposerDraftEntries(keyRef.current);
          if (currentEntries.length > 0) {
            updateStoredEntries(currentEntries);
            if (!hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current)) {
              unclaimedStoredRef.current = refill ?? true;
            }
          }
        }
      }
      return;
    }

    // If another still-in-flight send on the same chat carries identical content, keep the
    // deduplicated stored entry until that sibling send also settles.
    const keptByOtherInFlight = sentEntry !== null && Array.from(inFlightSendsRef.current.values()).some(
      (other) => other.key === sendKey && other.sentEntry !== null && isSameComposerDraftEntry(other.sentEntry, sentEntry),
    );
    // Remove only the draft that was actually sent from the session that sent. If the user
    // switched sessions mid-send, the current session's stored drafts and notice stay untouched.
    const remaining = sentEntry && !writeFailed && !keptByOtherInFlight
      ? removeComposerDraftEntry(sendKey, sentEntry)
      : readComposerDraftEntries(sendKey);
    if (!writerRef.current && sendKey && sentEntry && !writeFailed && !keptByOtherInFlight) {
      // This send outlived its composer mount (e.g. Settings). Notify only the
      // replacement editor holding the same key; storage has already been updated.
      window.dispatchEvent(new CustomEvent(DETACHED_SEND_REMOVED_EVENT, {
        detail: { key: sendKey, entry: sentEntry },
      }));
      return;
    }
    if (isCurrentKey) {
      const nextOlder = keptByOtherInFlight
        ? olderDraftsRef.current
        : removeOneMatchingEntry(olderDraftsRef.current, sentEntry);
      if (pendingFollowUpRollbackRef.current && sentEntry && !keptByOtherInFlight) {
        pendingFollowUpRollbackRef.current = {
          ...pendingFollowUpRollbackRef.current,
          olderBehindSend: removeOneMatchingEntry(pendingFollowUpRollbackRef.current.olderBehindSend, sentEntry),
        };
      }
      if (hasFollowUpBox) {
        // User already started typing a follow-up draft while the send was in flight: keep
        // the remaining older drafts (including any other still-in-flight sends) behind it
        // and persist immediately without waiting for another keystroke.
        olderDraftsRef.current = nextOlder;
        unclaimedStoredRef.current = false;
        const committed = writerRef.current?.flushNow(
          sendKey,
          valueRef.current,
          () => hasInFlightSendForKey(inFlightSendsRef.current, sendKey),
          attachmentsRef.current,
          () => false,
          nextOlder, referencesRef.current,
        );
        if (!committed) {
          updateStoredEntries([
            { text: valueRef.current, attachments: [...attachmentsRef.current], dropped: [], references: referencesRef.current },
            ...nextOlder,
          ]);
        }
      } else if (remainingInFlightOnSendKey) {
        // Another send on this chat is still in flight: keep its entry in olderDraftsRef
        // so subsequent typing preserves it, while inFlightKeys keeps the notice hidden.
        olderDraftsRef.current = nextOlder;
        unclaimedStoredRef.current = false;
        updateStoredEntries(remaining);
      } else {
        olderDraftsRef.current = [];
        unclaimedStoredRef.current = remaining.length > 0;
        updateStoredEntries(remaining);
      }
    }
  }, [syncInFlightKeys, updateStoredEntries]);

  const trackSend = useCallback(async (send: () => boolean | Promise<boolean>) => {
    const sendToken = noteOptimisticClear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raced = await Promise.race([
        Promise.resolve().then(send),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), COMPOSER_DRAFT_SEND_TIMEOUT_MS);
        }),
      ]);
      if (raced === 'timeout') {
        noteSendSettled('timeout', sendToken);
        return 'timeout' as const;
      }
      const ok = raced === true;
      noteSendSettled(ok ? 'success' : 'failure', sendToken);
      return ok;
    } catch (error) {
      noteSendSettled('failure', sendToken);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }, [noteOptimisticClear, noteSendSettled]);

  const claimRestoredDraft = useCallback((entry: ComposerDraftEntry) => {
    if (wasSuspendedRef.current) return;
    const entries = readComposerDraftEntries(keyRef.current);
    olderDraftsRef.current = removeOneMatchingEntry(entries, entry);
    unclaimedStoredRef.current = false;
  }, []);

  const selectRow = useCallback((index: number) => {
    pendingRowIndexRef.current = index;
  }, []);

  const putBack = useCallback((index?: number) => {
    const targetIndex = typeof index === 'number' ? index : (pendingRowIndexRef.current ?? 0);
    pendingRowIndexRef.current = null;
    const list = storedEntriesRef.current.length > 0
      ? storedEntriesRef.current
      : readComposerDraftEntries(keyRef.current);
    const entry = list[targetIndex];
    if (!entry) return;
    const hasText = Boolean(entry.text.trim());
    const hasAttachments = entry.attachments.length > 0;
    if (!hasText && (!hasAttachments || !setAttachments) && !hasDraftReferences(entry.references)) return;
    const remainingOlder = list.filter((_, i) => i !== targetIndex);
    pendingFollowUpRollbackRef.current = null;
    olderDraftsRef.current = remainingOlder;
    unclaimedStoredRef.current = false;
    if (targetIndex > 0 && keyRef.current) {
      const reordered = writeComposerDraft(
        keyRef.current,
        entry.text,
        entry.attachments,
        localStorage,
        entry.dropped,
        remainingOlder, entry.references,
      );
      updateStoredEntries(reordered ? readComposerDraftEntries(keyRef.current) : [entry, ...remainingOlder]);
    }
    if (entry.references) restoreReferences?.(entry.references);
    if (hasText) {
      setValue(entry.text);
    }
    if (hasAttachments && setAttachments) {
      const result = mergeAttachments(
        attachmentsRef.current,
        entry.attachments,
        UI.MAX_ATTACHMENTS,
      );
      setAttachments(result.attachments);
      discardRejectedAttachments(result);
    }
  }, [restoreReferences, setAttachments, setValue, updateStoredEntries]);

  const discard = useCallback((index?: number) => {
    const targetIndex = typeof index === 'number' ? index : (pendingRowIndexRef.current ?? 0);
    pendingRowIndexRef.current = null;
    writerRef.current?.cancel();
    const list = storedEntriesRef.current.length > 0
      ? storedEntriesRef.current
      : readComposerDraftEntries(keyRef.current);
    const remaining = list.filter((_, i) => i !== targetIndex);
    pendingFollowUpRollbackRef.current = null;
    olderDraftsRef.current = [];
    if (remaining.length === 0) {
      removeComposerDraft(keyRef.current);
      unclaimedStoredRef.current = false;
      updateStoredEntries([]);
      return;
    }
    const [head, ...rest] = remaining;
    const written = writeComposerDraft(
      keyRef.current,
      head.text,
      head.attachments,
      localStorage,
      head.dropped,
      rest, head.references,
    );
    const nextEntries = written ? readComposerDraftEntries(keyRef.current) : remaining;
    unclaimedStoredRef.current = nextEntries.length > 0 && !hasComposerDraftContent(valueRef.current, attachmentsRef.current, referencesRef.current);
    updateStoredEntries(nextEntries);
  }, [updateStoredEntries]);

  const isKeySendInFlight = key !== null && inFlightKeys.includes(key);
  const visibleItems = isKeySendInFlight || hasComposerDraftContent(value, attachments, references) || storedEntries.length === 0
    ? []
    : storedEntries.slice(0, MAX_VISIBLE_DRAFT_NOTICES).map(toNoticeItem);

  const notice: ComposerDraftNotice | null = visibleItems.length === 0
    ? null
    : {
        ...visibleItems[0],
        items: visibleItems,
        selectRow,
      };

  return {
    notice,
    putBack,
    discard,
    claimRestoredDraft,
    noteOptimisticClear,
    noteSendSettled,
    trackSend,
  };
}
