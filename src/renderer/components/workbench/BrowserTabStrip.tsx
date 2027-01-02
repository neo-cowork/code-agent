import React, { useState } from 'react';
import { Globe2, MousePointer2, Plus, X } from 'lucide-react';
import type { ManagedBrowserTabSnapshot } from '@shared/contract/desktop';
import { extractBrowserHostname } from '../../utils/browserAddressDisplay';
import type { workbenchTabsZh } from '../../i18n/workbenchTabs';

type AgentWindowCopy = typeof workbenchTabsZh.workbenchTabs.agentWindow;

interface BrowserTabStripProps {
  tabs: ManagedBrowserTabSnapshot[];
  copy: AgentWindowCopy;
  disabled: boolean;
  busyTabAction: boolean;
  onNewTab: () => void;
  onSwitchTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
}

const TabFavicon: React.FC<{ faviconUrl?: string | null }> = ({ faviconUrl }) => {
  const [failed, setFailed] = useState(false);
  if (!faviconUrl || failed) {
    return <Globe2 className="h-3 w-3 shrink-0 text-zinc-400" />;
  }
  return (
    <img
      src={faviconUrl}
      alt=""
      aria-hidden="true"
      className="h-3 w-3 shrink-0 rounded-xs object-contain"
      onError={() => setFailed(true)}
    />
  );
};

/**
 * Multi-tab strip for the managed browser inside the workbench rail.
 * Shows favicon, title, active state, Neo agent-control badge, close button on user tabs, and "+".
 */
export const BrowserTabStrip: React.FC<BrowserTabStripProps> = ({
  tabs,
  copy,
  disabled,
  busyTabAction,
  onNewTab,
  onSwitchTab,
  onCloseTab,
}) => {
  if (tabs.length === 0) return null;

  return (
    <div
      data-testid="browser-agent-window-tabbar"
      role="tablist"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-white/[0.08] bg-zinc-950/90 px-2 py-1"
    >
      {tabs.map((tab) => {
        const isActive = Boolean(tab.active);
        const isAgentControlled = Boolean(tab.agentControlled);
        const label = tab.title?.trim()
          || extractBrowserHostname(tab.url)
          || copy.untitledTab;
        const canClose = !disabled && !busyTabAction && !isAgentControlled;

        return (
          <div
            key={tab.id}
            data-testid={`browser-tab-item-${tab.id}`}
            role="tab"
            aria-selected={isActive}
            className={`group flex max-w-[180px] min-w-[72px] shrink-0 items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] transition-colors ${
              isActive
                ? 'border-white/15 bg-zinc-800/90 text-zinc-100'
                : 'border-transparent bg-transparent text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200'
            }`}
          >
            <button
              type="button"
              disabled={disabled || busyTabAction}
              onClick={() => onSwitchTab(tab.id)}
              title={tab.url || label}
              data-testid={`browser-tab-select-${tab.id}`}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-hidden"
            >
              <TabFavicon faviconUrl={tab.faviconUrl} />
              <span className="min-w-0 flex-1 truncate">{label}</span>
            </button>
            {isAgentControlled && (
              <span
                data-testid={`browser-tab-agent-badge-${tab.id}`}
                title={copy.tabAgentControlled}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-sky-500/20 px-1 py-0.5 text-[9px] font-medium text-badge-info"
              >
                <MousePointer2 className="h-2.5 w-2.5" />
                <span>Neo</span>
              </span>
            )}
            {!isAgentControlled && (
              <button
                type="button"
                disabled={!canClose}
                aria-label={copy.closeTab}
                title={copy.closeTab}
                data-testid={`browser-tab-close-${tab.id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(tab.id);
                }}
                className="shrink-0 rounded p-0.5 text-zinc-500 opacity-70 hover:bg-white/10 hover:text-zinc-100 hover:opacity-100 disabled:opacity-30"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
        );
      })}
      <button
        type="button"
        disabled={disabled || busyTabAction}
        aria-label={copy.newTab}
        title={copy.newTab}
        data-testid="browser-tab-new"
        onClick={onNewTab}
        className="ml-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-transparent text-zinc-400 hover:border-white/10 hover:bg-zinc-900 hover:text-zinc-100 disabled:opacity-40"
      >
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
