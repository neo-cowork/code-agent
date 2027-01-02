import React from 'react';
import {
  Maximize2,
  Minimize2,
  Monitor,
  Smartphone,
  Sparkles,
  Tablet,
} from 'lucide-react';
import type { workbenchTabsZh } from '../../i18n/workbenchTabs';
import {
  BROWSER_VIEWPORT_PRESETS,
  type BrowserViewportPresetId,
} from './browserViewportPresets';

type AgentWindowCopy = typeof workbenchTabsZh.workbenchTabs.agentWindow;

interface BrowserDeviceViewportBarProps {
  activePreset: BrowserViewportPresetId;
  onSelectPreset: (preset: BrowserViewportPresetId) => void;
  fullView: boolean;
  onToggleFullView: () => void;
  disabled: boolean;
  copy: AgentWindowCopy;
}

function presetLabel(id: BrowserViewportPresetId, copy: AgentWindowCopy): string {
  switch (id) {
    case 'auto':
      return copy.viewportPresetAuto;
    case 'desktop':
      return copy.viewportPresetDesktop;
    case 'tablet':
      return copy.viewportPresetTablet;
    case 'mobile':
      return copy.viewportPresetMobile;
  }
}

function presetIcon(id: BrowserViewportPresetId): React.ReactNode {
  switch (id) {
    case 'auto':
      return <Sparkles className="h-3 w-3" />;
    case 'desktop':
      return <Monitor className="h-3 w-3" />;
    case 'tablet':
      return <Tablet className="h-3 w-3" />;
    case 'mobile':
      return <Smartphone className="h-3 w-3" />;
  }
}

/**
 * Compact responsive device viewport switcher (Auto / Desktop 1440 / Tablet 768 / Mobile 390)
 * paired with a Split / Full-view workbench layout toggle.
 */
export const BrowserDeviceViewportBar: React.FC<BrowserDeviceViewportBarProps> = ({
  activePreset,
  onSelectPreset,
  fullView,
  onToggleFullView,
  disabled,
  copy,
}) => {
  return (
    <div
      data-testid="browser-device-viewport-bar"
      className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] bg-zinc-950/70 px-2 py-1"
    >
      <div
        role="group"
        aria-label={copy.viewportPresetLabel}
        className="flex items-center gap-0.5 rounded-md border border-white/[0.08] bg-zinc-900/80 p-0.5"
      >
        {BROWSER_VIEWPORT_PRESETS.map((preset) => {
          const selected = activePreset === preset.id;
          const label = presetLabel(preset.id, copy);
          const icon = presetIcon(preset.id);
          return (
            <button
              key={preset.id}
              type="button"
              disabled={disabled}
              aria-pressed={selected}
              title={label}
              data-testid={`browser-viewport-preset-${preset.id}`}
              onClick={() => onSelectPreset(preset.id)}
              className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors disabled:opacity-40 ${
                selected
                  ? 'bg-sky-500/20 text-badge-info'
                  : 'text-zinc-400 hover:bg-white/[0.05] hover:text-zinc-200'
              }`}
            >
              {icon}
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        aria-pressed={fullView}
        aria-label={fullView ? copy.viewModeSplit : copy.viewModeFull}
        title={fullView ? copy.viewModeSplit : copy.viewModeFull}
        data-testid="browser-view-mode-toggle"
        onClick={onToggleFullView}
        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/[0.08] bg-zinc-900/80 px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
      >
        {fullView ? (
          <>
            <Minimize2 className="h-3 w-3" />
            <span>{copy.viewModeSplit}</span>
          </>
        ) : (
          <>
            <Maximize2 className="h-3 w-3" />
            <span>{copy.viewModeFull}</span>
          </>
        )}
      </button>
    </div>
  );
};
