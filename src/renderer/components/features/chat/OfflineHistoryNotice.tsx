import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { useSessionStore } from '../../../stores/sessionStore';

export function OfflineHistoryNotice() {
  const { t } = useI18n();
  const restored = useSessionStore(state => !!state.currentSessionId && state.currentSessionId === state.offlineRestoredSessionId);
  if (!restored) return null;
  return <p className="mb-3 text-center text-sm text-zinc-400">{t.chatInput.offlineHistoryNotice}</p>;
}
