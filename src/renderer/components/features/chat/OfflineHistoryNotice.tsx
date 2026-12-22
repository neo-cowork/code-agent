import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { useSessionLoadRecoveryStore } from '../../../stores/sessionLoadRecovery';
import { EmptySessionArea } from './SessionSwitchSkeleton';
import { useSessionStore } from '../../../stores/sessionStore';

export function OfflineHistoryNotice() {
  const { t } = useI18n();
  const restored = useSessionStore(state => !!state.currentSessionId && state.currentSessionId === state.offlineRestoredSessionId);
  const failedId = useSessionLoadRecoveryStore(state => state.sessionId);
  const retryNeeded = useSessionStore(state => failedId !== null && failedId === state.currentSessionId && !state.isHydratingSession);
  if (!restored) return null;
  if (retryNeeded) return <EmptySessionArea isHydratingSession={false} settled={false} welcome={null} />;
  return <p className="mb-3 text-center text-sm text-zinc-400">{t.chatInput.offlineHistoryNotice}</p>;
}
