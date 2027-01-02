import { useMemo, useSyncExternalStore } from 'react';
import { getFailedSendRevision, hasProjectTrustFailure, subscribeFailedSends } from '../stores/failedSendOutbox';
import { useSessionStore } from '../stores/sessionStore';
import { useTaskStore } from '../stores/taskStore';

export function useSidebarSessionStates() {
  const states = useTaskStore((state) => state.sessionStates);
  const sessions = useSessionStore((state) => state.sessions);
  const revision = useSyncExternalStore(subscribeFailedSends, getFailedSendRevision, () => 0);
  return useMemo(() => {
    if (typeof window === 'undefined') return states;
    const merged = { ...states };
    for (const session of sessions) {
      const status = states[session.id]?.status;
      if (status === 'running' || status === 'queued' || status === 'paused' || status === 'cancelling') continue;
      if (hasProjectTrustFailure(session.id)) merged[session.id] = { status: 'error' };
    }
    return merged;
  }, [states, sessions, revision]);
}
