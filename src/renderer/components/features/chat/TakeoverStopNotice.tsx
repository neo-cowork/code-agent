import React, { useEffect } from 'react';
import { CUA_TAKEOVER_STOP } from '@shared/constants';
import { getSurfaceExecutionTranslations } from '../../../i18n/surfaceExecution';
import { useAppStore } from '../../../stores/appStore';
import { useTakeoverStopStore } from '../../../stores/takeoverStopStore';

/** Shown for a moment in the conversation whose computer use the user just stopped. */
export const TakeoverStopNotice: React.FC<{ sessionId?: string | null }> = ({ sessionId }) => {
  const stoppedSessionId = useTakeoverStopStore((state) => state.stoppedSessionId);
  const clearStopped = useTakeoverStopStore((state) => state.clearStopped);
  const language = useAppStore((state) => state.language);
  const visible = Boolean(sessionId) && stoppedSessionId === sessionId;

  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(clearStopped, CUA_TAKEOVER_STOP.NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [clearStopped, visible]);

  if (!visible) return null;
  return (
    <div className="chat-col-pad pb-2">
      <div role="status" className="mx-auto max-w-3xl rounded-md border border-zinc-700 bg-zinc-800/60 px-3 py-2 text-sm text-zinc-200">
        {getSurfaceExecutionTranslations(language).emergencyStop.stopped}
      </div>
    </div>
  );
};
