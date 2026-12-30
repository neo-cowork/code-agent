import React, { useState } from 'react';
import { initializeAuthStore, useAuthStore } from '../../../stores/authStore';
import { useAppStore } from '../../../stores/appStore';
import { useI18n } from '../../../hooks/useI18n';
import { Button } from '../../primitives/Button';
import { NotificationSettingsDot } from '../../NotificationSettingsDot';
import { SidebarSignedOutFooter } from './SidebarSignedOutFooter';

/** initial failure + 2 failed retries */
const RESIGNIN_FAILURE_THRESHOLD = 3;

export function SidebarAccountStatus() {
  const { t } = useI18n();
  const statusLoadFailed = useAuthStore((state) => state.statusLoadFailed);
  const failureCount = useAuthStore((state) => state.statusLoadFailureCount);
  const setShowAuthModal = useAuthStore((state) => state.setShowAuthModal);
  const setShowSettings = useAppStore((state) => state.setShowSettings);
  const [retrying, setRetrying] = useState(false);
  if (!statusLoadFailed) return <SidebarSignedOutFooter />;
  return (
    <div className="space-y-2" data-testid="sidebar-account-unreachable">
      <p role="status" className="text-xs text-zinc-400">{t.sidebar.accountUnreachable}</p>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={retrying} onClick={async () => {
          setRetrying(true);
          try { await initializeAuthStore(); } finally { setRetrying(false); }
        }}>{t.sidebar.connectionRetry}</Button>
        <Button variant="secondary" onClick={() => setShowSettings(true)}>
          <span className="inline-flex items-center gap-1.5">
            {t.sidebar.signedOutSettings}
            <NotificationSettingsDot testId="sidebar-settings-denied-dot" />
          </span>
        </Button>
      </div>
      {failureCount >= RESIGNIN_FAILURE_THRESHOLD && (
        <Button variant="secondary" onClick={() => setShowAuthModal(true)}>{t.sidebar.reSignIn}</Button>
      )}
    </div>
  );
}
