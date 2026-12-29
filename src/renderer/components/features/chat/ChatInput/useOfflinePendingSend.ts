// ============================================================================
// useOfflinePendingSend — Surface A 离线发送挂起、对账与恢复自动重放
// ============================================================================
// 覆盖无气泡回滚路径（新会话预检离线、ProjectComposer 建会话离线等）：
// - 纯文本离线失败 → 保留输入框回滚文本 + sessionStorage 记 { composerKey, text, clientMessageId, at }
// - 带附件离线失败 → 同页复用附件快照；刷新后提示手动发送
// - 连接恢复（eventStreamRevision 推进、浏览器恢复在线，或刷新后挂载即达）→ 先按 clientMessageId 对账历史消息；
//   已在历史中则静默清记录和草稿；否则沿正常提交路径复用原 clientMessageId 发送一次
// - 重放失败不再自动重武装，改出「连接恢复后仍未发出去，点发送再试」提示
// - 编辑文本 / 点「不自动发送」/ 丢弃草稿 → 清挂起记录
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { MessageAttachment } from '@shared/contract';
import {
  composerDraftStorageKey,
  readComposerDraftEntries,
  removeMatchingComposerDraft,
  type ComposerDraftEntry,
} from './composerDraftStore';
import {
  clearComposerOfflineFailureRevision,
  clearOfflinePendingSend,
  getComposerOfflineFailureRevision,
  noteComposerOfflineFailureRevision,
  readOfflinePendingSend,
  writeOfflinePendingSend,
  type OfflinePendingSendRecord,
} from './offlinePendingSendStore';
import { useServerConnectionStore } from '../../../../stores/serverConnectionStore';
import { useSessionStore } from '../../../../stores/sessionStore';
import { createLogger } from '../../../../utils/logger';
import {
  areOfflineAttachmentsUsable,
  finishOfflineAutoReplayAttempt,
  isOfflineAttachmentUnusable,
  getOfflineAutoReplaySurface,
  markOfflineAutoReplayAttempt,
  OFFLINE_AUTO_REPLAY_MAX_AGE_MS,
} from '../../../../utils/offlineSend';
import { useOfflineSendOnlineTick } from '../../../../utils/offlineSendOnline';
import { getServerReloadHoldRemainingMs } from '../../../../utils/serverConnectionMonitor';

const logger = createLogger('OfflineSendReplay');
const TRANSIENT_PREFLIGHT_RETRY_DELAY_MS = 1_500;
const MAX_TRANSIENT_PREFLIGHT_RETRIES = 5;

export type OfflinePendingSendStatus =
  | 'idle'
  | 'waiting'
  | 'sending'
  | 'replay_failed'
  | 'attachments_not_sent'
  | 'attachment_unavailable';

export interface OfflineSendFailurePayload {
  text: string;
  clientMessageId: string;
  attachments?: MessageAttachment[];
  composerAttachments: MessageAttachment[];
}

interface UseOfflinePendingSendParams {
  sessionId: string | null;
  sessionless: boolean;
  scopeProjectId?: string | null;
  value: string;
  attachments: MessageAttachment[];
  setValue: (next: string) => void;
  setAttachments: React.Dispatch<React.SetStateAction<MessageAttachment[]>>;
  disabled?: boolean;
  isProcessing?: boolean;
  replayRef: React.RefObject<
    ((event?: React.FormEvent, opts?: { steer?: boolean; content?: string; clientMessageId?: string; replayAttachments?: MessageAttachment[] }) => Promise<boolean | void> | unknown) | null
  >;
  onDiscardDraft: () => void;
  onClaimRestoredDraft: (entry: ComposerDraftEntry) => void;
}

export interface OfflinePendingSendController {
  status: OfflinePendingSendStatus;
  suppressGenericDraftNotice: boolean;
  recordOfflineFailure: (info: OfflineSendFailurePayload) => void;
  cancelAutoSend: () => void;
  discardWithDraft: () => void;
}

export function useOfflinePendingSend(params: UseOfflinePendingSendParams): OfflinePendingSendController {
  const {
    sessionId,
    sessionless,
    scopeProjectId = null,
    value,
    attachments,
    setValue,
    setAttachments,
    disabled = false,
    isProcessing = false,
    replayRef,
    onDiscardDraft,
    onClaimRestoredDraft,
  } = params;

  const composerKey = composerDraftStorageKey(sessionId, sessionless, scopeProjectId);
  const eventStreamRevision = useServerConnectionStore((state) => state.eventStreamRevision);
  const onlineTick = useOfflineSendOnlineTick();
  const serverStatus = useServerConnectionStore((state) => state.status);
  const sessionMessages = useSessionStore((state) => state.messages);
  const isHydratingSession = useSessionStore((state) => state.isHydratingSession);
  const isLoadingSession = useSessionStore((state) => state.isLoading);

  const [pendingRecord, setPendingRecord] = useState<OfflinePendingSendRecord | null>(() => readOfflinePendingSend(composerKey));
  const [status, setStatus] = useState<OfflinePendingSendStatus>(() => (pendingRecord ? 'waiting' : 'idle'));
  const [retryTick, setRetryTick] = useState(0);
  const transientRetriesRef = useRef<Map<string, number>>(new Map());

  const valueRef = useRef(value);
  valueRef.current = value;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const composerKeyRef = useRef(composerKey);
  composerKeyRef.current = composerKey;
  const replayingIdRef = useRef<string | null>(null);
  // 刷新重挂或刚回滚时把文本填进输入框的那一拍不算用户编辑。
  const hydratedTextRef = useRef<string | null>(null);
  const prevValueRef = useRef(value);

  const restorePendingDraft = useCallback((record: OfflinePendingSendRecord, allowRoundtripText = false) => {
    if (record.composerKey !== composerKeyRef.current) return;
    const currentText = valueRef.current;
    if (currentText.trim() && !(allowRoundtripText && currentText === record.text)) return;
    // Only claim the matched row if the box can hold all of it. An in-page replay
    // snapshot is not an attachment in the editor, including after a Settings roundtrip.
    const draft = readComposerDraftEntries(record.composerKey).find((entry) => entry.text === record.text);
    if (draft) {
      const current = attachmentsRef.current;
      if (draft.attachments.length > 0) {
        if (current.length === 0) setAttachments(draft.attachments);
        else if (current.length !== draft.attachments.length
          || current.some((attachment, i) => attachment.id !== draft.attachments[i]?.id)) return;
      } else if (!record.text.trim()) {
        // A dropped-attachment-only row has nothing to put in the editor; leave it stored.
        return;
      }
      onClaimRestoredDraft(draft);
    }
    if (currentText !== record.text) {
      hydratedTextRef.current = record.text;
      setValue(record.text);
    }
  }, [onClaimRestoredDraft, setAttachments, setValue]);

  // composerKey 切换（含首次挂载）时同步 sessionStorage 里的待发记录；输入框为空则填回原文。
  useEffect(() => {
    const existing = readOfflinePendingSend(composerKey);
    setPendingRecord(existing);
    const needsManualSend = existing?.hasAttachments && !existing.attachmentSnapshot;
    setStatus(needsManualSend ? 'attachments_not_sent' : existing ? 'waiting' : 'idle');
    replayingIdRef.current = null;
    if (existing) restorePendingDraft(existing, true);
  }, [composerKey, restorePendingDraft]);

  // 等待期间用户修改了输入框文本 → 视为改主意，取消自动发送；失败提示同理在编辑后收起。
  useEffect(() => {
    const previous = prevValueRef.current;
    prevValueRef.current = value;
    if (hydratedTextRef.current !== null && value === hydratedTextRef.current) {
      hydratedTextRef.current = null;
      return;
    }
    if (previous === value) return;
    if (status === 'sending') return;

    if (pendingRecord && value !== pendingRecord.text) {
      clearOfflinePendingSend(pendingRecord.composerKey);
      clearComposerOfflineFailureRevision(pendingRecord.composerKey);
      setPendingRecord(null);
      setStatus('idle');
      return;
    }
    if (status === 'replay_failed' || status === 'attachments_not_sent' || status === 'attachment_unavailable') {
      setStatus('idle');
    }
  }, [pendingRecord, status, value]);

  const recordOfflineFailure = useCallback((info: OfflineSendFailurePayload) => {
    const activeKey = composerKeyRef.current;
    // 正在自动重放时再次失败 → 不重新挂起，切到「恢复后仍未发出去」独立提示。
    if (
      replayingIdRef.current === info.clientMessageId
      || getOfflineAutoReplaySurface(info.clientMessageId) === 'composer'
    ) {
      clearOfflinePendingSend(activeKey);
      clearComposerOfflineFailureRevision(activeKey ?? '');
      setPendingRecord(null);
      hydratedTextRef.current = info.text;
      setStatus('replay_failed');
      return;
    }
    if (info.attachments?.some(isOfflineAttachmentUnusable)) {
      clearOfflinePendingSend(activeKey);
      setPendingRecord(null);
      hydratedTextRef.current = info.text;
      setStatus('attachment_unavailable');
      return;
    }
    if (!activeKey || (!info.text.trim() && !info.attachments?.length)) return;
    const record: OfflinePendingSendRecord = {
      composerKey: activeKey,
      text: info.text,
      clientMessageId: info.clientMessageId,
      at: Date.now(),
      ...(info.attachments?.length ? {
        hasAttachments: true,
        attachmentSnapshot: { attachments: info.attachments, composerAttachments: info.composerAttachments },
      } : {}),
    };
    writeOfflinePendingSend(record);
    noteComposerOfflineFailureRevision(activeKey, useServerConnectionStore.getState().eventStreamRevision);
    hydratedTextRef.current = info.text;
    setPendingRecord(record);
    setStatus('waiting');
  }, []);

  const cancelAutoSend = useCallback(() => {
    const activeKey = pendingRecord?.composerKey ?? composerKeyRef.current;
    clearOfflinePendingSend(activeKey);
    if (activeKey) clearComposerOfflineFailureRevision(activeKey);
    if (pendingRecord) restorePendingDraft(pendingRecord);
    setPendingRecord(null);
    setStatus('idle');
  }, [pendingRecord, restorePendingDraft]);

  const discardWithDraft = useCallback(() => {
    const activeKey = pendingRecord?.composerKey ?? composerKeyRef.current;
    clearOfflinePendingSend(activeKey);
    if (activeKey) clearComposerOfflineFailureRevision(activeKey);
    setPendingRecord(null);
    setStatus('idle');
    onDiscardDraft();
  }, [onDiscardDraft, pendingRecord]);

  // 恢复自动重放（Surface A）：先对账历史，再沿正常提交路径按原 clientMessageId 发一次。
  useEffect(() => {
    if (!pendingRecord || status !== 'waiting') return;
    if (replayingIdRef.current === pendingRecord.clientMessageId) return;
    if (disabled || isProcessing) return;
    if (!sessionless && (isHydratingSession || isLoadingSession)) return;

    // 1. 先按 clientMessageId 对账已恢复的会话历史（Codex PR #49105 规则）：
    //    若已落库且非失败气泡，绝不重发，清记录、清草稿、清输入框。
    if (!sessionless && Array.isArray(sessionMessages)) {
      const alreadyInHistory = sessionMessages.some(
        (message) => message.id === pendingRecord.clientMessageId && message.metadata?.sendFailed !== true,
      );
      if (alreadyInHistory) {
        logger.info('Surface A replay skipped: clientMessageId already in restored history', {
          composerKey: pendingRecord.composerKey,
          clientMessageId: pendingRecord.clientMessageId,
        });
        clearOfflinePendingSend(pendingRecord.composerKey);
        clearComposerOfflineFailureRevision(pendingRecord.composerKey);
        removeMatchingComposerDraft(pendingRecord.composerKey, pendingRecord.text);
        setPendingRecord(null);
        setStatus('idle');
        if (valueRef.current === pendingRecord.text) {
          setValue('');
        }
        return;
      }
    }

    // A reconnect proves reachability. A newer browser online event also works
    // while the server is healthy. Reloads keep the existing mount gate.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const failure = getComposerOfflineFailureRevision(pendingRecord.composerKey);
    const cameBackOnline = failure !== undefined && onlineTick > failure.onlineTick && serverStatus === 'ok';
    const streamReady = eventStreamRevision >= 1 && (
      failure ? eventStreamRevision > failure.eventStreamRevision : serverStatus === 'ok'
    );
    if (!streamReady && !cameBackOnline) return;
    const trigger = streamReady ? 'event_stream' : 'online';

    const reloadHoldMs = getServerReloadHoldRemainingMs();
    if (reloadHoldMs > 0) {
      const timer = setTimeout(() => setRetryTick((tick) => tick + 1), reloadHoldMs + 50);
      return () => clearTimeout(timer);
    }

    // 3. 同页未刷新场景下同样复核 TTL（与 Surface B 同口径）：超期不再静默执行旧指令。
    if (Date.now() - pendingRecord.at > OFFLINE_AUTO_REPLAY_MAX_AGE_MS) {
      clearOfflinePendingSend(pendingRecord.composerKey);
      clearComposerOfflineFailureRevision(pendingRecord.composerKey);
      setPendingRecord(null);
      restorePendingDraft(pendingRecord);
      setStatus('replay_failed');
      return;
    }

    const replay = () => {
      const record = pendingRecord;
      replayingIdRef.current = record.clientMessageId;
      setStatus('sending');
      markOfflineAutoReplayAttempt(record.clientMessageId, 'composer');
      logger.info('Surface A replaying offline pending send', {
        composerKey: record.composerKey,
        clientMessageId: record.clientMessageId,
        eventStreamRevision,
        trigger,
      });

      const restoreFailedReplay = () => {
        if (record.attachmentSnapshot) {
          // Submit restores the live editor snapshot. Treat that rollback as a refill,
          // but don't replace its attachments with the budgeted version from storage.
          if (composerKeyRef.current === record.composerKey) hydratedTextRef.current = record.text;
        } else {
          restorePendingDraft(record);
        }
        setStatus('replay_failed');
      };
      void (async () => {
        try {
          const result = await replayRef.current?.(undefined, {
            content: record.text,
            clientMessageId: record.clientMessageId,
            replayAttachments: record.attachmentSnapshot?.attachments,
          });
          clearOfflinePendingSend(record.composerKey);
          clearComposerOfflineFailureRevision(record.composerKey);
          setPendingRecord(null);
          if (result === true) {
            setStatus('idle');
          } else {
            restoreFailedReplay();
          }
        } catch {
          clearOfflinePendingSend(record.composerKey);
          clearComposerOfflineFailureRevision(record.composerKey);
          setPendingRecord(null);
          restoreFailedReplay();
        } finally {
          finishOfflineAutoReplayAttempt(record.clientMessageId);
          if (replayingIdRef.current === record.clientMessageId) {
            replayingIdRef.current = null;
          }
        }
      })();
    };
    const snapshot = pendingRecord.attachmentSnapshot;
    if (!snapshot) {
      if (!pendingRecord.hasAttachments) replay();
      return;
    }
    const stopWaiting = (nextStatus: OfflinePendingSendStatus) => {
      clearOfflinePendingSend(pendingRecord.composerKey);
      clearComposerOfflineFailureRevision(pendingRecord.composerKey);
      setPendingRecord(null);
      setStatus(nextStatus);
    };
    if (attachments.length !== snapshot.composerAttachments.length
      || attachments.some((attachment, index) => attachment.id !== snapshot.composerAttachments[index]?.id)) {
      stopWaiting('idle');
      return;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    void areOfflineAttachmentsUsable(snapshot.attachments).then((usability) => {
      if (cancelled || composerKeyRef.current !== pendingRecord.composerKey
        || valueRef.current !== pendingRecord.text) return;
      if (Date.now() - pendingRecord.at > OFFLINE_AUTO_REPLAY_MAX_AGE_MS) {
        stopWaiting('replay_failed');
      } else if (usability === 'unusable') {
        stopWaiting('attachment_unavailable');
      } else if (usability === 'offline') {
        const tries = (transientRetriesRef.current.get(pendingRecord.clientMessageId) ?? 0) + 1;
        transientRetriesRef.current.set(pendingRecord.clientMessageId, tries);
        if (tries >= MAX_TRANSIENT_PREFLIGHT_RETRIES) {
          transientRetriesRef.current.delete(pendingRecord.clientMessageId);
          stopWaiting('replay_failed');
        } else {
          retryTimer = setTimeout(() => setRetryTick((tick) => tick + 1), TRANSIENT_PREFLIGHT_RETRY_DELAY_MS);
        }
      } else {
        transientRetriesRef.current.delete(pendingRecord.clientMessageId);
        replay();
      }
    });
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [
    attachments,
    disabled,
    eventStreamRevision,
    isHydratingSession,
    isLoadingSession,
    isProcessing,
    pendingRecord,
    replayRef,
    restorePendingDraft,
    onlineTick,
    retryTick,
    serverStatus,
    sessionMessages,
    sessionless,
    setValue,
    status,
  ]);

  return {
    status,
    suppressGenericDraftNotice: pendingRecord !== null || status !== 'idle',
    recordOfflineFailure,
    cancelAutoSend,
    discardWithDraft,
  };
}
