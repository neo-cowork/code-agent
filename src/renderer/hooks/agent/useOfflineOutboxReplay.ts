// ============================================================================
// useOfflineOutboxReplay — Surface B 离线失败气泡自动重放
// ============================================================================
// 在事件流重新连上（eventStreamRevision 推进、浏览器恢复在线，或刷新后挂载可达）时，
// 先按 clientMessageId 对账恢复后的历史消息，再复用卡片既有重试锚点
// （useMessageActionStore.regenerateMessage）自动发一次。
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import { recordFailedSend } from '../../stores/failedSendOutbox';
import { useMessageActionStore } from '../../stores/messageActionStore';
import { useServerConnectionStore } from '../../stores/serverConnectionStore';
import { useSessionStore } from '../../stores/sessionStore';
import { createLogger } from '../../utils/logger';
import {
  areOfflineAttachmentsUsable,
  clearOfflineOutboxAutoSendTicket,
  clearOfflineOutboxFailureRevision,
  clearResolvedSendFailure,
  finishOfflineAutoReplayAttempt,
  getOfflineOutboxFailureRevision,
  isOfflineAutoReplayingId,
  isOfflineOutboxAutoSendEligible,
  markOfflineAutoReplayAttempt,
  OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE,
  OFFLINE_SEND_FAILED_CODE,
  OFFLINE_SEND_PENDING_CODE,
} from '../../utils/offlineSend';
import { useOfflineSendOnlineTick } from '../../utils/offlineSendOnline';
import { getServerReloadHoldRemainingMs } from '../../utils/serverConnectionMonitor';

const logger = createLogger('OfflineSendReplay');
const TRANSIENT_PREFLIGHT_RETRY_DELAY_MS = 1_500;
const MAX_TRANSIENT_PREFLIGHT_RETRIES = 5;

export function useOfflineOutboxReplay(params: {
  currentSessionId: string | null;
  effectiveIsProcessing: boolean;
}): void {
  const { currentSessionId, effectiveIsProcessing } = params;
  const messages = useSessionStore((state) => state.messages);
  const offlineRestored = useSessionStore(state => state.offlineRestoredSessionId === currentSessionId);
  const isHydratingSession = useSessionStore((state) => state.isHydratingSession);
  const isLoading = useSessionStore((state) => state.isLoading);
  const eventStreamRevision = useServerConnectionStore((state) => state.eventStreamRevision);
  const onlineTick = useOfflineSendOnlineTick();
  const serverStatus = useServerConnectionStore((state) => state.status);
  const hasRegisteredSender = useMessageActionStore((state) => state._send !== null);
  const attemptedErrorIdsRef = useRef<Set<string>>(new Set());
  const transientRetriesRef = useRef<Map<string, { count: number; nextRetryAt: number }>>(new Map());
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    if (!currentSessionId || offlineRestored || effectiveIsProcessing || isHydratingSession || isLoading) return;
    if (!hasRegisteredSender || !Array.isArray(messages) || messages.length === 0) return;

    // 1. 先按 clientMessageId 对账恢复后或已投递成功的消息：已存在且非失败态 → 清出 outbox 与任何遗留失败提示卡。
    const resolvedError = messages.find((message) => {
      if (message.role !== 'assistant') return false;
      if (typeof message.metadata?.sendFailureCode !== 'string' || !message.metadata.sendFailureCode) return false;
      const anchorSession = message.metadata?.retrySessionId;
      if (typeof anchorSession === 'string' && anchorSession !== currentSessionId) return false;
      const retryId = message.metadata?.retryClientMessageId;
      return typeof retryId === 'string' && messages.some(
        (candidate) => candidate.role === 'user' && candidate.id === retryId && candidate.metadata?.sendFailed !== true,
      );
    });
    if (resolvedError?.metadata?.retryClientMessageId) {
      const resolvedClientId = resolvedError.metadata.retryClientMessageId;
      transientRetriesRef.current.delete(resolvedClientId);
      logger.info('Surface B replay skipped: clientMessageId already in restored history', {
        sessionId: currentSessionId,
        clientMessageId: resolvedClientId,
      });
      clearResolvedSendFailure(currentSessionId, resolvedClientId);
      return;
    }

    const pendingError = messages.find((message) => {
      if (message.role !== 'assistant') return false;
      if (message.metadata?.sendFailureCode !== OFFLINE_SEND_PENDING_CODE) return false;
      const anchorSession = message.metadata?.retrySessionId;
      if (typeof anchorSession === 'string' && anchorSession !== currentSessionId) return false;
      return typeof message.metadata?.retryClientMessageId === 'string';
    });
    if (!pendingError) return;

    const clientMessageId = pendingError.metadata?.retryClientMessageId;
    if (!clientMessageId) return;

    // A reconnect proves reachability. A newer browser online event also works
    // while the server is healthy. Reloads keep the existing mount gate.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const failure = getOfflineOutboxFailureRevision(currentSessionId, clientMessageId);
    // After a page reload the in-memory failure revision is gone. A browser
    // online event in this document postdates the restored pending message.
    const cameBackOnline = onlineTick > (failure?.onlineTick ?? 0) && serverStatus === 'ok';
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

    // 3. 标签页时效守卫：只对本标签页且未过 TTL 的挂起记录自动重放；
    //    关闭重开或过期后在连接恢复/重新打开时降级为常规手动重试态，绝不静默执行旧指令。
    const downgrade = (sendFailureCode: string) => {
      transientRetriesRef.current.delete(clientMessageId);
      clearOfflineOutboxFailureRevision(currentSessionId, clientMessageId);
      clearOfflineOutboxAutoSendTicket(currentSessionId, clientMessageId);
      const downgradedError = {
        ...pendingError,
        metadata: { ...pendingError.metadata, sendFailureCode },
      };
      const live = useSessionStore.getState();
      if (live.currentSessionId !== currentSessionId) return;
      const failedUser = live.messages.find((message) => message.role === 'user' && message.id === clientMessageId);
      if (failedUser) {
        recordFailedSend(currentSessionId, failedUser, downgradedError);
      }
      live.setMessages(live.messages.map((message) => (message.id === pendingError.id ? downgradedError : message)));
    };
    if (!isOfflineOutboxAutoSendEligible(currentSessionId, clientMessageId)) {
      downgrade(OFFLINE_SEND_FAILED_CODE);
      return;
    }
    if (isOfflineAutoReplayingId(clientMessageId) || attemptedErrorIdsRef.current.has(pendingError.id)) return;

    const existingBackoff = transientRetriesRef.current.get(clientMessageId);
    if (existingBackoff) {
      if (existingBackoff.count >= MAX_TRANSIENT_PREFLIGHT_RETRIES) {
        downgrade(OFFLINE_SEND_FAILED_CODE);
        return;
      }
      const waitMs = existingBackoff.nextRetryAt - Date.now();
      if (waitMs > 0) {
        const timer = setTimeout(() => setRetryTick((tick) => tick + 1), waitMs);
        return () => clearTimeout(timer);
      }
    }

    const noteAttempt = () => {
      const prevCount = transientRetriesRef.current.get(clientMessageId)?.count ?? 0;
      transientRetriesRef.current.set(clientMessageId, {
        count: prevCount + 1,
        nextRetryAt: Date.now() + TRANSIENT_PREFLIGHT_RETRY_DELAY_MS,
      });
    };

    const replay = () => {
      noteAttempt();
      attemptedErrorIdsRef.current.add(pendingError.id);
      clearOfflineOutboxAutoSendTicket(currentSessionId, clientMessageId);
      markOfflineAutoReplayAttempt(clientMessageId, 'outbox');
      logger.info('Surface B replaying offline failed bubble', {
        sessionId: currentSessionId,
        clientMessageId,
        eventStreamRevision,
        trigger,
      });

      const dispatched = useMessageActionStore.getState().regenerateMessage(pendingError.id);
      if (dispatched) {
        const live = useSessionStore.getState();
        if (live.currentSessionId === currentSessionId) {
          live.setMessages(live.messages.filter((message) => message.id !== pendingError.id));
        }
      } else {
        finishOfflineAutoReplayAttempt(clientMessageId);
      }
    };
    const failedUser = messages.find((message) => message.role === 'user' && message.id === clientMessageId);
    const attachments = failedUser ? failedUser.attachments : pendingError.metadata?.retryAttachments;
    if (!attachments?.length) {
      replay();
      return;
    }

    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    void areOfflineAttachmentsUsable(attachments).then((usability) => {
      const live = useSessionStore.getState();
      if (cancelled || live.currentSessionId !== currentSessionId || live.messages !== messages) return;
      if (!isOfflineOutboxAutoSendEligible(currentSessionId, clientMessageId)) {
        downgrade(OFFLINE_SEND_FAILED_CODE);
      } else if (usability === 'unusable') {
        downgrade(OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE);
      } else if (usability === 'offline') {
        noteAttempt();
        const nextCount = transientRetriesRef.current.get(clientMessageId)?.count ?? 0;
        if (nextCount >= MAX_TRANSIENT_PREFLIGHT_RETRIES) {
          downgrade(OFFLINE_SEND_FAILED_CODE);
        } else {
          retryTimer = setTimeout(() => setRetryTick((tick) => tick + 1), TRANSIENT_PREFLIGHT_RETRY_DELAY_MS);
        }
      } else {
        replay();
      }
    });
    return () => {
      cancelled = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
    };
  }, [
    currentSessionId,
    effectiveIsProcessing,
    eventStreamRevision,
    hasRegisteredSender,
    isHydratingSession,
    isLoading,
    messages,
    offlineRestored,
    onlineTick,
    retryTick,
    serverStatus,
  ]);
}
