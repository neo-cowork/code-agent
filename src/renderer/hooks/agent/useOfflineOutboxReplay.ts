// ============================================================================
// useOfflineOutboxReplay — Surface B 离线失败气泡自动重放
// ============================================================================
// 在事件流重新连上（eventStreamRevision 推进、浏览器恢复在线，或刷新后挂载可达）时，
// 先按 clientMessageId 对账恢复后的历史消息，再复用卡片既有重试锚点
// （useMessageActionStore.regenerateMessage）自动发一次。
// ============================================================================

import { useEffect, useRef } from 'react';
import { clearFailedSend, recordFailedSend } from '../../stores/failedSendOutbox';
import { useMessageActionStore } from '../../stores/messageActionStore';
import { useServerConnectionStore } from '../../stores/serverConnectionStore';
import { useSessionStore } from '../../stores/sessionStore';
import { createLogger } from '../../utils/logger';
import {
  areOfflineAttachmentsUsable,
  clearOfflineOutboxAutoSendTicket,
  clearOfflineOutboxFailureRevision,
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

const logger = createLogger('OfflineSendReplay');

export function useOfflineOutboxReplay(params: {
  currentSessionId: string | null;
  effectiveIsProcessing: boolean;
}): void {
  const { currentSessionId, effectiveIsProcessing } = params;
  const messages = useSessionStore((state) => state.messages);
  const isHydratingSession = useSessionStore((state) => state.isHydratingSession);
  const isLoading = useSessionStore((state) => state.isLoading);
  const eventStreamRevision = useServerConnectionStore((state) => state.eventStreamRevision);
  const onlineTick = useOfflineSendOnlineTick();
  const serverStatus = useServerConnectionStore((state) => state.status);
  const hasRegisteredSender = useMessageActionStore((state) => state._send !== null);
  const attemptedErrorIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!currentSessionId || effectiveIsProcessing || isHydratingSession || isLoading) return;
    if (!hasRegisteredSender || !Array.isArray(messages) || messages.length === 0) return;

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

    // 1. 先按 clientMessageId 对账恢复后的历史消息：已存在且非失败态 → 清出 outbox 与旧提示卡，绝不重发。
    const confirmedInHistory = messages.some(
      (message) => message.role === 'user' && message.id === clientMessageId && message.metadata?.sendFailed !== true,
    );
    if (confirmedInHistory) {
      logger.info('Surface B replay skipped: clientMessageId already in restored history', {
        sessionId: currentSessionId,
        clientMessageId,
      });
      clearFailedSend(currentSessionId, clientMessageId);
      clearOfflineOutboxFailureRevision(currentSessionId, clientMessageId);
      clearOfflineOutboxAutoSendTicket(currentSessionId, clientMessageId);
      const live = useSessionStore.getState();
      if (live.currentSessionId === currentSessionId) {
        live.setMessages(live.messages.filter((message) => message.id !== pendingError.id));
      }
      return;
    }

    // A reconnect proves reachability. A newer browser online event also works
    // while the server is healthy. Reloads keep the existing mount gate.
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

    const failure = getOfflineOutboxFailureRevision(currentSessionId, clientMessageId);
    const cameBackOnline = failure !== undefined && onlineTick > failure.onlineTick && serverStatus === 'ok';
    const streamReady = eventStreamRevision >= 1 && (
      failure ? eventStreamRevision > failure.eventStreamRevision : serverStatus === 'ok'
    );
    if (!streamReady && !cameBackOnline) return;
    const trigger = streamReady ? 'event_stream' : 'online';

    // 3. 标签页时效守卫：只对本标签页且未过 TTL 的挂起记录自动重放；
    //    关闭重开或过期后在连接恢复/重新打开时降级为常规手动重试态，绝不静默执行旧指令。
    const downgrade = (sendFailureCode: string) => {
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

    const replay = () => {
      attemptedErrorIdsRef.current.add(pendingError.id);
      clearOfflineOutboxFailureRevision(currentSessionId, clientMessageId);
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
    void areOfflineAttachmentsUsable(attachments).then((usable) => {
      const live = useSessionStore.getState();
      if (cancelled || live.currentSessionId !== currentSessionId || live.messages !== messages) return;
      if (!isOfflineOutboxAutoSendEligible(currentSessionId, clientMessageId)) {
        downgrade(OFFLINE_SEND_FAILED_CODE);
      } else if (!usable) {
        downgrade(OFFLINE_SEND_ATTACHMENT_UNAVAILABLE_CODE);
      } else {
        replay();
      }
    });
    return () => { cancelled = true; };
  }, [
    currentSessionId,
    effectiveIsProcessing,
    eventStreamRevision,
    hasRegisteredSender,
    isHydratingSession,
    isLoading,
    messages,
    onlineTick,
    serverStatus,
  ]);
}
