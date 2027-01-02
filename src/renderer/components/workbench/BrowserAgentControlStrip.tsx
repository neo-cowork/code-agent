import React from 'react';
import { Hand } from 'lucide-react';
import { requestBrowserHumanTakeover } from '../../hooks/requestBrowserHumanTakeover';
import { browserStageOverlayMarker } from '../../utils/browserStageInteractionGate';
import { Button } from '../primitives';
import type { workbenchTabsZh } from '../../i18n/workbenchTabs';

type AgentWindowCopy = typeof workbenchTabsZh.workbenchTabs.agentWindow;

interface BrowserAgentControlStripProps {
  visible: boolean;
  conversationId: string | null;
  surfaceSessionId: string | null;
  copy: AgentWindowCopy;
}

/**
 * Non-blocking inline control strip displayed while Neo is actively running on the page.
 * Allows users to scroll freely without modal interruption and take over with a single click.
 * Once taken over (`waiting_human`), BrowserHumanTakeoverBar handles Return Control / Continue.
 */
export const BrowserAgentControlStrip: React.FC<BrowserAgentControlStripProps> = ({
  visible,
  conversationId,
  surfaceSessionId,
  copy,
}) => {
  if (!visible || !conversationId || !surfaceSessionId) {
    return null;
  }

  return (
    <div
      data-testid="browser-agent-control-strip"
      {...browserStageOverlayMarker}
      className="absolute inset-x-3 bottom-3 z-30 flex items-center justify-between gap-2 rounded-lg border border-sky-500/25 bg-zinc-900/90 px-3 py-1.5 backdrop-blur-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-sky-400" />
        <p className="min-w-0 truncate text-[11px] text-zinc-200">
          {copy.agentControlRunningHint}
        </p>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        data-testid="browser-agent-takeover-btn"
        onClick={() => {
          void requestBrowserHumanTakeover({ conversationId, surfaceSessionId });
        }}
      >
        <Hand className="mr-1 h-3 w-3" />
        {copy.agentControlTakeOver}
      </Button>
    </div>
  );
};
