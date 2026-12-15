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
  readComposerDraftEntry,
  removeComposerDraft,
  writeComposerDraft,
  type ComposerDraftEntry,
  type ComposerDraftSendOutcome,
  type ComposerDraftWriter,
} from './composerDraftStore';

const EMPTY_ATTACHMENTS: MessageAttachment[] = [];

interface DraftRefill {
  text: string;
  attachmentIds: string[];
}

interface ComposerDraftNotice {
  text: string;
  preview: string;
  attachmentNames: string[];
  droppedNames: string[];
}

interface ComposerDraftPersistence {
  notice: ComposerDraftNotice | null;
  putBack: () => void;
  discard: () => void;
  /**
   * Call immediately before the optimistic setValue('') / setAttachments([]).
   * Flushes the current draft and marks the send in flight so the empty box
   * does not delete the stored draft.
   */
  noteOptimisticClear: (refillText?: string | null) => void;
  /** Delete the stored draft only for 'success'. Failure and timeout keep it. */
  noteSendSettled: (outcome: ComposerDraftSendOutcome) => void;
  /**
   * Public send wrapper: optimistic-clear hold, then delete only when `send`
   * resolves true. false, a throw, and a timeout all leave the stored draft.
   */
  trackSend: (send: () => boolean | Promise<boolean>) => Promise<boolean | 'timeout'>;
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
  // A send can settle after a session switch.
  const sendKeyRef = useRef<string | null>(null);
  const ignoreNextEmptyRef = useRef(true);
  const wasSuspendedRef = useRef(false);
  const writerRef = useRef<ComposerDraftWriter | null>(null);
  const [sendInFlight, setSendInFlight] = useState(false);
  const [stored, setStored] = useState<ComposerDraftEntry | null>(() => readComposerDraftEntry(key));
  // Keep the original across any number of replacement commits until the box is cleared.
  const unclaimedSnapshotRef = useRef<ComposerDraftEntry | null>(null);
  // A failed send also protects an empty box, but rollback refills an already claimed draft.
  const unclaimedStoredRef = useRef<boolean | DraftRefill>(
    stored !== null && !hasComposerDraftContent(value, attachments),
  );

  useEffect(() => {
    const writer = createComposerDraftWriter({
      delayMs: COMPOSER_DRAFT_DEBOUNCE_MS,
      onCommitted: (committedKey, entry) => {
        if (committedKey === keyRef.current) {
          unclaimedStoredRef.current = false;
          setStored(entry);
        }
      },
      onRemoved: (removedKey) => {
        if (removedKey === keyRef.current) {
          unclaimedStoredRef.current = false;
          setStored(null);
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
        writer.flushNow(
          unmountKey,
          valueRef.current,
          () => sendInFlightRef.current,
          attachmentsRef.current,
          () => Boolean(unclaimedStoredRef.current),
        );
        markComposerDraftRoundtrip(unmountKey);
      }
      writer.dispose();
      if (writerRef.current === writer) writerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onAdopted = () => {
      const next = readComposerDraftEntry(keyRef.current);
      unclaimedStoredRef.current = next !== null && !hasComposerDraftContent(valueRef.current, attachmentsRef.current);
      setStored(next);
    };
    window.addEventListener(COMPOSER_DRAFT_ADOPTED_EVENT, onAdopted);
    return () => window.removeEventListener(COMPOSER_DRAFT_ADOPTED_EVENT, onAdopted);
  }, []);

  useEffect(() => {
    const writer = writerRef.current;
    if (!writer) return;
    if (prevKeyRef.current !== key) unclaimedSnapshotRef.current = null;
    if (suspend) {
      // The box now shows a queued message. Flush the idle draft that was already
      // scheduled, and don't replace it with the queued body.
      if (!wasSuspendedRef.current) {
        writer.flushPending();
        // The committed idle draft is now the one the notice will offer after editing.
        // Keep an in-memory fallback only if the storage write failed.
        if (!unclaimedStoredRef.current) unclaimedSnapshotRef.current = null;
      }
      wasSuspendedRef.current = true;
      if (prevKeyRef.current !== key) {
        prevKeyRef.current = key;
        keyRef.current = key;
        ignoreNextEmptyRef.current = true;
        const nextStored = readComposerDraftEntry(key);
        unclaimedStoredRef.current = nextStored !== null;
        setStored(nextStored);
      }
      return;
    }
    if (wasSuspendedRef.current) {
      wasSuspendedRef.current = false;
      ignoreNextEmptyRef.current = true;
      if (!hasComposerDraftContent(value, attachments) && readComposerDraftEntry(key) !== null) {
        unclaimedStoredRef.current = true;
      }
    }
    if (prevKeyRef.current !== key) {
      const previousKey = prevKeyRef.current;
      prevKeyRef.current = key;
      keyRef.current = key;
      // Session switch clears the box in a later effect. This render still has
      // the previous session's text and attachments, so flush them onto the previous key first.
      if (hasComposerDraftContent(valueRef.current, attachmentsRef.current)) {
        writer.flushNow(
          previousKey,
          valueRef.current,
          () => false,
          attachmentsRef.current,
          () => Boolean(unclaimedStoredRef.current),
        );
      } else {
        writer.flushPending();
      }
      ignoreNextEmptyRef.current = true;
      const nextStored = readComposerDraftEntry(key);
      unclaimedStoredRef.current = nextStored !== null;
      setStored(nextStored);
      return;
    }
    keyRef.current = key;
    const isEmpty = !hasComposerDraftContent(value, attachments);
    if (isEmpty && ignoreNextEmptyRef.current) {
      // Mount and the post-switch clear both start from an empty box. That
      // empty state is not the user deleting the stored draft.
      ignoreNextEmptyRef.current = false;
      return;
    }
    ignoreNextEmptyRef.current = false;
    const snapshot = unclaimedSnapshotRef.current;
    if (isEmpty && snapshot && !sendInFlightRef.current) {
      writer.cancel();
      const restored = writeComposerDraft(key, snapshot.text, snapshot.attachments, localStorage, snapshot.dropped);
      // If storage refuses the write, keep the notice actionable in this mount.
      if (restored) unclaimedSnapshotRef.current = null;
      unclaimedStoredRef.current = true;
      setStored(restored ?? snapshot);
      return;
    }
    if (isEmpty && unclaimedStoredRef.current) {
      // Stored draft is still unclaimed in the notice bar: dropping stray input
      // back to empty cancels any uncommitted write instead of wiping storage.
      writer.cancel();
      return;
    }
    if (!isEmpty && unclaimedStoredRef.current && !snapshot) {
      const refill = unclaimedStoredRef.current;
      if (refill !== true && refill.text === value
        && refill.attachmentIds.length === attachments.length
        && refill.attachmentIds.every((id, index) => id === attachments[index].id)) {
        unclaimedStoredRef.current = false;
      } else {
        unclaimedSnapshotRef.current = readComposerDraftEntry(key);
      }
    }
    writer.schedule(
      key,
      value,
      () => sendInFlightRef.current,
      attachments,
      () => Boolean(unclaimedStoredRef.current),
    );
  }, [attachments, key, suspend, value]);

  const noteOptimisticClear = useCallback((refillText: string | null = valueRef.current) => {
    expectedRefillRef.current = refillText === null ? null : {
      text: refillText,
      attachmentIds: attachmentsRef.current.map((attachment) => attachment.id),
    };
    unclaimedSnapshotRef.current = null;
    sendInFlightRef.current = true;
    setSendInFlight(true);
    sendKeyRef.current = keyRef.current;
    // Hold, do not remove. Success is the only outcome that deletes.
    writerRef.current?.flushNow(
      keyRef.current,
      valueRef.current,
      () => true,
      attachmentsRef.current,
      () => Boolean(unclaimedStoredRef.current),
    );
  }, []);

  const noteSendSettled = useCallback((outcome: ComposerDraftSendOutcome) => {
    sendInFlightRef.current = false;
    setSendInFlight(false);
    const sendKey = sendKeyRef.current;
    sendKeyRef.current = null;
    const refill = expectedRefillRef.current;
    expectedRefillRef.current = null;
    // Cancel the empty-box schedule captured during the optimistic clear so it
    // cannot remove the draft once the in-flight flag drops.
    writerRef.current?.cancel();
    if (outcome !== 'success') {
      if (
        sendKey === keyRef.current
        && readComposerDraftEntry(keyRef.current) !== null
        && !hasComposerDraftContent(valueRef.current, attachmentsRef.current)
      ) {
        unclaimedStoredRef.current = refill ?? true;
      }
      return;
    }
    // Delete the draft of the session that sent. If the user switched sessions
    // mid-send, the current session's stored draft and notice stay untouched.
    removeComposerDraft(sendKey);
    if (sendKey === keyRef.current) {
      unclaimedSnapshotRef.current = null;
      unclaimedStoredRef.current = false;
      setStored(null);
    }
  }, []);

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

  const putBack = useCallback(() => {
    const entry = unclaimedSnapshotRef.current ?? readComposerDraftEntry(keyRef.current);
    if (!entry) return;
    const hasText = Boolean(entry.text.trim());
    const hasAttachments = entry.attachments.length > 0;
    if (!hasText && (!hasAttachments || !setAttachments)) return;
    unclaimedSnapshotRef.current = null;
    unclaimedStoredRef.current = false;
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
  }, [setAttachments, setValue]);

  const discard = useCallback(() => {
    unclaimedSnapshotRef.current = null;
    unclaimedStoredRef.current = false;
    writerRef.current?.cancel();
    removeComposerDraft(keyRef.current);
    setStored(null);
  }, []);

  const notice: ComposerDraftNotice | null =
    sendInFlight || hasComposerDraftContent(value, attachments) || !stored
      ? null
      : {
          text: stored.text,
          preview: stored.text.trim() ? composerDraftPreview(stored.text) : '',
          attachmentNames: stored.attachments.map((att) => att.name.split(/[\\/]/).pop() || att.name),
          droppedNames: stored.dropped,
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
