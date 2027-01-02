import { useEffect, useState } from 'react';
import { IPC_CHANNELS, type NotificationShowEvent } from '@shared/ipc';
import { hasProjectTrustFailure } from '../../../stores/failedSendOutbox';
import { useAppStore } from '../../../stores/appStore';
import { useSessionLoadRecoveryStore } from '../../../stores/sessionLoadRecovery';
import { useSessionStore, type SessionWithMeta } from '../../../stores/sessionStore';
import { useWorkbenchFocusStore } from '../../../stores/workbenchFocusStore';
import { isWindowAway } from '../../../utils/osNotification';
import { isSecondaryPageActive } from '../../../utils/secondaryPageActive';
import { hasFailedCurrentRequest } from '../../../utils/overviewRunHeader';
import ipcService from '../../../services/ipcService';
import type { SessionState } from '../../../stores/taskStore';
import type { SidebarDerivedSessions } from './useSidebarDerivedSessions';
import { applySessionNotificationAttention } from './sessionNotificationAttention';

const storageKey = 'neo.sidebar.viewedFailures.v1';
interface Receipt {
  revision: string;
  notificationId?: string;
  startedAt?: number | null;
}

function loadReceipts(): Map<string, Receipt> {
  try {
    return new Map(JSON.parse(localStorage.getItem(storageKey) ?? '[]') as Array<[string, Receipt]>);
  } catch {
    return new Map();
  }
}

// List rows survive restart without notification or live task IDs.
function revision(session: SessionWithMeta): string {
  return [session.updatedAt ?? session.createdAt, session.turnCount, session.messageCount].join('/');
}

export function useSidebarAttention(
  backgroundSessions: SidebarDerivedSessions['backgroundSessionMap'],
  tasks: Record<string, SessionState>,
) {
  function failedRun(id: string) {
    const background = backgroundSessions.get(id);
    if (background?.status === 'failed') return background.startedAt;
    if (tasks[id]?.status === 'error') return tasks[id].startTime ?? null;
    return undefined;
  }

  const session = useSessionStore(state => state.sessions.find(item => item.id === state.currentSessionId));
  const startedAt = session && failedRun(session.id);
  const [receipts, setReceipts] = useState(loadReceipts);
  const [attended, setAttended] = useState(() => !isWindowAway());
  const secondary = useAppStore(isSecondaryPageActive);
  const focused = useWorkbenchFocusStore(state => state.workbenchFocused);
  const hydrating = useSessionStore(state => state.isHydratingSession);
  const loadFailed = useSessionLoadRecoveryStore(state => state.sessionId === session?.id);
  const failedMessage = useSessionStore(state => hasFailedCurrentRequest(state.messages));
  const visibleSessionId = attended && !secondary && !focused && !hydrating && !loadFailed ? session?.id : undefined;

  useEffect(() => {
    const sync = () => setAttended(!isWindowAway());
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...receipts]));
    } catch {
      // Storage unavailable: retain acknowledgements for this window.
    }
  }, [receipts]);

  // A second notification can precede the refreshed session list.
  useEffect(() => {
    const unsubscribe = ipcService.on(IPC_CHANNELS.NOTIFICATION_SHOW, (event: NotificationShowEvent) => {
      applySessionNotificationAttention(event, useSessionStore.getState());
      if (!event.failure || !event.sessionId) return;
      setReceipts(previous => {
        if (previous.get(event.sessionId)?.notificationId === event.id) return previous;
        return new Map(previous).set(event.sessionId, { revision: '', notificationId: event.id });
      });
    });
    return () => unsubscribe?.();
  }, []);

  // Observe the conversation even if its row is folded or filtered out.
  useEffect(() => {
    if (!session || !visibleSessionId || isWindowAway()) return;
    const receipt = receipts.get(visibleSessionId);
    if (session.status !== 'error' && !failedMessage && startedAt === undefined) return;
    const stamp = revision(session);
    if (receipt?.revision === stamp && (startedAt == null || startedAt === receipt.startedAt)) return;
    setReceipts(previous => new Map(previous).set(visibleSessionId, {
      revision: stamp, startedAt, notificationId: previous.get(visibleSessionId)?.notificationId,
    }));
  }, [session, visibleSessionId, failedMessage, startedAt, receipts]);

  function viewedFailure(row: SessionWithMeta): boolean {
    // Viewing the chat does not resolve a failed send that still needs folder confirmation.
    if (tasks[row.id]?.status === 'error' && hasProjectTrustFailure(row.id)) return false;
    const runStart = failedRun(row.id);
    const receipt = receipts.get(row.id);
    return receipt?.revision === revision(row) && (runStart == null || receipt.startedAt === runStart);
  }

  return { visibleSessionId, viewedFailure };
}
