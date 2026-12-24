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

interface DraftRefill {
  text: string;
  attachmentIds: string[];
}

interface InFlightSendSnapshot {
  key: string | null;
  sentEntry: ComposerDraftEntry | null;
  /** Unhandled older drafts that existed behind the sent draft (not including the sent draft itself). */
  olderBehindSend: ComposerDraftEntry[];
  writeFailed: boolean;
  /** True once React has rendered the post-clear empty box for this send. */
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
  /**
   * Call immediately before the optimistic setValue('') / setAttachments([]).
   * Flushes the current draft and marks the send in flight so the empty box
   * does not delete the stored draft.
   */
  noteOptimisticClear: (refillText?: string | null) => void;
  /** Delete only the sent draft for 'success'. Failure and timeout keep all drafts. */
  noteSendSettled: (outcome: ComposerDraftSendOutcome) => void;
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
): boolean {
  return entry.text === text
    && entry.attachments.length === attachments.length
    && entry.attachments.every((att, index) => att.id === attachments[index]?.id);
}

function toNoticeItem(entry: ComposerDraftEntry): ComposerDraftNoticeItem {
  return {
    text: entry.text,
    preview: entry.text.trim() ? composerDraftPreview(entry.text) : '',
    attachmentNames: entry.attachments.map((att) => att.name.split(/[\\/]/).pop() || att.name),
    droppedNames: entry.dropped,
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
    setAttachments,
    suspend = false,
  } = args;
  const key = composerDraftStorageKey(sessionId, sessionless, scopeProjectId);
  const keyRef = useRef(key);
  const prevKeyRef = useRef(key);
  const valueRef = useRef(value);
  valueRef.current = value;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const sendInFlightRef = useRef(false);
  // Rollback can add a command prefix or include attachments omitted by storage.
  const expectedRefillRef = useRef<DraftRefill | null>(null);
  // A send can settle after a session switch or while the user types a follow-up draft.
  const inFlightSendRef = useRef<InFlightSendSnapshot | null>(null);
  // When a failed send's rollback replaces in-flight follow-up typing with the sent draft,
  // preserve that follow-up draft instead of letting the rollback overwrite it.
  const pendingFollowUpRollbackRef = useRef<PendingFollowUpRollback | null>(null);
  const ignoreNextEmptyRef = useRef(true);
  const wasSuspendedRef = useRef(false);
  const writerRef = useRef<ComposerDraftWriter | null>(null);
  const pendingRowIndexRef = useRef<number | null>(null);
  const [sendInFlight, setSendInFlight] = useState(false);
  const [storedEntries, setStoredEntries] = useState<ComposerDraftEntry[]>(() => readComposerDraftEntries(key));
  const storedEntriesRef = useRef(storedEntries);
  storedEntriesRef.current = storedEntries;
  const updateStoredEntries = useCallback((next: ComposerDraftEntry[]) => {
    storedEntriesRef.current = next;
    setStoredEntries(next);
  }, []);

  // Older unhandled drafts kept behind the user's active typing buffer (newest first).
  const olderDraftsRef = useRef<ComposerDraftEntry[]>(
    hasComposerDraftContent(value, attachments) && storedEntries.length > 0
      ? (matchesEntryBox(storedEntries[0], value, attachments) ? storedEntries.slice(1) : storedEntries)
      : [],
  );
  // A failed send also protects an empty box, but rollback refills an already claimed draft.
  const unclaimedStoredRef = useRef<boolean | DraftRefill>(
    storedEntries.length > 0 && !hasComposerDraftContent(value, attachments),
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
      if (wasSuspendedRef.current || !hasComposerDraftContent(valueRef.current, attachmentsRef.current)) {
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
          () => sendInFlightRef.current,
          attachmentsRef.current,
          () => Boolean(unclaimedStoredRef.current),
          unmountOlder,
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
      const hasBoxContent = hasComposerDraftContent(valueRef.current, attachmentsRef.current);
      if (hasBoxContent && next.length > 0) {
        olderDraftsRef.current = matchesEntryBox(next[0], valueRef.current, attachmentsRef.current)
          ? next.slice(1)
          : next;
      } else {
        olderDraftsRef.current = [];
      }
      unclaimedStoredRef.current = next.length > 0 && !hasBoxContent;
      updateStoredEntries(next);
    };
    window.addEventListener(COMPOSER_DRAFT_ADOPTED_EVENT, onAdopted);
    return () => window.removeEventListener(COMPOSER_DRAFT_ADOPTED_EVENT, onAdopted);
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
      const currentStored = readComposerDraftEntries(key);
      if (!hasComposerDraftContent(value, attachments) && currentStored.length > 0) {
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
      if (hasComposerDraftContent(valueRef.current, attachmentsRef.current)) {
        writer.flushNow(
          previousKey,
          valueRef.current,
          () => false,
          attachmentsRef.current,
          () => Boolean(unclaimedStoredRef.current),
          previousOlder,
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
    const isEmpty = !hasComposerDraftContent(value, attachments);
    const activeSend = inFlightSendRef.current;
    if (activeSend?.key === key) {
      if (isEmpty) {
        activeSend.sawEmptyAfterClear = true;
      } else if (
        activeSend.sawEmptyAfterClear
        || !activeSend.sentEntry
        || !matchesEntryBox(activeSend.sentEntry, value, attachments)
      ) {
        activeSend.sawFollowUpEdit = true;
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
      } else if (!matchesEntryBox(followUpEntry, value, attachments)) {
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
    if (isEmpty && older.length > 0 && !sendInFlightRef.current) {
      writer.cancel();
      const [head, ...rest] = older;
      const restored = writeComposerDraft(
        key,
        head.text,
        head.attachments,
        localStorage,
        head.dropped,
        rest,
      );
      olderDraftsRef.current = [];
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
      if (refill !== true && refill.text === value
        && refill.attachmentIds.length === attachments.length
        && refill.attachmentIds.every((id, index) => id === attachments[index].id)) {
        unclaimedStoredRef.current = false;
      } else {
        const currentStored = storedEntriesRef.current.length > 0
          ? storedEntriesRef.current
          : readComposerDraftEntries(key);
        olderDraftsRef.current = currentStored;
      }
    }
    writer.schedule(
      key,
      value,
      () => sendInFlightRef.current,
      attachments,
      () => Boolean(unclaimedStoredRef.current),
      olderDraftsRef.current,
    );
  }, [attachments, key, suspend, updateStoredEntries, value]);

  const noteOptimisticClear = useCallback((refillText: string | null = valueRef.current) => {
    pendingFollowUpRollbackRef.current = null;
    expectedRefillRef.current = refillText === null ? null : {
      text: refillText,
      attachmentIds: attachmentsRef.current.map((attachment) => attachment.id),
    };
    const sendOlder = olderDraftsRef.current.length > 0
      ? olderDraftsRef.current
      : (unclaimedStoredRef.current ? storedEntriesRef.current : []);
    sendInFlightRef.current = true;
    setSendInFlight(true);
    const sendKey = keyRef.current;
    const hasCurrent = hasComposerDraftContent(valueRef.current, attachmentsRef.current);
    // Hold, do not remove. Success is the only outcome that deletes the sent draft.
    const committed = writerRef.current?.flushNow(
      sendKey,
      valueRef.current,
      () => true,
      attachmentsRef.current,
      () => Boolean(unclaimedStoredRef.current),
      sendOlder,
    );
    const writeFailed = hasCurrent && sendOlder.length > 0 && !committed;
    const sentEntry: ComposerDraftEntry | null = hasCurrent
      ? (committed?.[0] ?? { text: valueRef.current, attachments: [...attachmentsRef.current], dropped: [] })
      : (storedEntriesRef.current[0] ?? readComposerDraftEntries(sendKey)[0] ?? null);
    const olderBehindSend = sentEntry
      ? sendOlder.filter((entry) => !isSameComposerDraftEntry(entry, sentEntry))
      : sendOlder;
    inFlightSendRef.current = {
      key: sendKey,
      sentEntry,
      olderBehindSend,
      writeFailed,
      sawEmptyAfterClear: false,
      sawFollowUpEdit: false,
    };
    // While the send is in flight, any follow-up typing in the same chat must keep both the
    // in-flight draft and the older drafts behind it until the send settles.
    olderDraftsRef.current = sentEntry ? [sentEntry, ...olderBehindSend] : olderBehindSend;
  }, []);

  const noteSendSettled = useCallback((outcome: ComposerDraftSendOutcome) => {
    sendInFlightRef.current = false;
    setSendInFlight(false);
    const inFlight = inFlightSendRef.current;
    inFlightSendRef.current = null;
    const sendKey = inFlight?.key ?? null;
    const sentEntry = inFlight?.sentEntry ?? null;
    const olderBehindSend = inFlight?.olderBehindSend ?? [];
    const writeFailed = inFlight?.writeFailed ?? false;
    const refill = expectedRefillRef.current;
    expectedRefillRef.current = null;
    // Cancel any debounced write scheduled while in flight so it cannot overwrite or revive
    // the sent draft once the in-flight flag drops.
    writerRef.current?.cancel();
    const hasFollowUpBox = Boolean(inFlight?.sawFollowUpEdit)
      && hasComposerDraftContent(valueRef.current, attachmentsRef.current);
    if (outcome !== 'success') {
      if (sendKey === keyRef.current) {
        if (hasFollowUpBox) {
          const followUpEntry: ComposerDraftEntry = {
            text: valueRef.current,
            attachments: [...attachmentsRef.current],
            dropped: [],
          };
          const fallbackOlder = sentEntry ? [sentEntry, ...olderBehindSend] : olderBehindSend;
          olderDraftsRef.current = fallbackOlder;
          unclaimedStoredRef.current = false;
          // If the caller's rollback next replaces the box with the failed sent draft, keep
          // the displaced follow-up draft ahead of olderBehindSend so storage becomes
          // [sent, follow-up, ...older]. Callers that leave follow-up in the box (/schedule,
          // /goal) never match `refill`, so storage stays [follow-up, sent, ...older].
          if (refill && (!sentEntry || !isSameComposerDraftEntry(followUpEntry, sentEntry))) {
            pendingFollowUpRollbackRef.current = {
              refill,
              followUpEntry,
              olderBehindSend,
            };
          }
          writerRef.current?.flushNow(
            sendKey,
            valueRef.current,
            () => false,
            attachmentsRef.current,
            () => false,
            fallbackOlder,
          );
        } else {
          olderDraftsRef.current = olderBehindSend;
          const currentEntries = readComposerDraftEntries(keyRef.current);
          if (currentEntries.length > 0) {
            updateStoredEntries(currentEntries);
            if (!hasComposerDraftContent(valueRef.current, attachmentsRef.current)) {
              unclaimedStoredRef.current = refill ?? true;
            }
          }
        }
      }
      return;
    }
    // Remove only the draft that was actually sent from the session that sent. If the user
    // switched sessions mid-send, the current session's stored drafts and notice stay untouched.
    const remaining = writeFailed
      ? readComposerDraftEntries(sendKey)
      : removeComposerDraftEntry(sendKey, sentEntry);
    if (sendKey === keyRef.current) {
      if (hasFollowUpBox) {
        // User already started typing a follow-up draft while the send was in flight: keep
        // the remaining older drafts behind it and persist immediately without waiting for
        // another keystroke.
        olderDraftsRef.current = olderBehindSend;
        unclaimedStoredRef.current = false;
        const committed = writerRef.current?.flushNow(
          sendKey,
          valueRef.current,
          () => false,
          attachmentsRef.current,
          () => false,
          olderBehindSend,
        );
        if (!committed) {
          updateStoredEntries([
            { text: valueRef.current, attachments: [...attachmentsRef.current], dropped: [] },
            ...olderBehindSend,
          ]);
        }
      } else {
        olderDraftsRef.current = [];
        unclaimedStoredRef.current = remaining.length > 0;
        updateStoredEntries(remaining);
      }
    }
  }, [updateStoredEntries]);

  const trackSend = useCallback(async (send: () => boolean | Promise<boolean>) => {
    noteOptimisticClear();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raced = await Promise.race([
        Promise.resolve().then(send),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), COMPOSER_DRAFT_SEND_TIMEOUT_MS);
        }),
      ]);
      if (raced === 'timeout') {
        noteSendSettled('timeout');
        return 'timeout' as const;
      }
      const ok = raced === true;
      noteSendSettled(ok ? 'success' : 'failure');
      return ok;
    } catch (error) {
      noteSendSettled('failure');
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }, [noteOptimisticClear, noteSendSettled]);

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
    if (!hasText && (!hasAttachments || !setAttachments)) return;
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
        remainingOlder,
      );
      updateStoredEntries(reordered ? readComposerDraftEntries(keyRef.current) : [entry, ...remainingOlder]);
    }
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
  }, [setAttachments, setValue, updateStoredEntries]);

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
      rest,
    );
    const nextEntries = written ? readComposerDraftEntries(keyRef.current) : remaining;
    unclaimedStoredRef.current = nextEntries.length > 0 && !hasComposerDraftContent(valueRef.current, attachmentsRef.current);
    updateStoredEntries(nextEntries);
  }, [updateStoredEntries]);

  const visibleItems = sendInFlight || hasComposerDraftContent(value, attachments) || storedEntries.length === 0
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
    noteOptimisticClear,
    noteSendSettled,
    trackSend,
  };
}
