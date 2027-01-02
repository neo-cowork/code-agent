import React from 'react';
import { Crosshair, MapPin, SquareDashedMousePointer, X } from 'lucide-react';
import { formatSurfaceExecutionCopy } from '../../i18n/surfaceExecution';
import type { workbenchTabsZh } from '../../i18n/workbenchTabs';
import type { BrowserAnnotationPin } from '../../utils/browserAnnotation';
import { Button, GhostButton, Input } from '../primitives';
import type { BrowserAnnotateToolMode } from './BrowserElementInspectorOverlay';

type AgentWindowCopy = typeof workbenchTabsZh.workbenchTabs.agentWindow;

interface BrowserAnnotateBannerProps {
  toolMode: BrowserAnnotateToolMode;
  hostLabel: string;
  pinCount: number;
  sending: boolean;
  copy: AgentWindowCopy;
  onSwitchMode: (mode: BrowserAnnotateToolMode) => void;
  onSendPins: () => void;
  onExit: () => void;
}

export const BrowserAnnotateBanner: React.FC<BrowserAnnotateBannerProps> = ({
  toolMode,
  hostLabel,
  pinCount,
  sending,
  copy,
  onSwitchMode,
  onSendPins,
  onExit,
}) => (
  <div
    data-testid="browser-agent-window-annotate-banner"
    className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-badge-info/20 bg-sky-500/10 px-2.5 py-1.5"
  >
    <span className="min-w-0 flex-1 truncate text-xs text-badge-info">
      {toolMode === 'element'
        ? copy.elementPickerHoverHint
        : toolMode === 'area'
          ? copy.areaPickerHint
          : formatSurfaceExecutionCopy(copy.annotateBanner, { host: hostLabel })}
    </span>
    <div className="flex items-center gap-0.5 rounded-md border border-sky-500/20 bg-zinc-900/80 p-0.5">
      <button
        type="button"
        aria-pressed={toolMode === 'pin'}
        data-testid="browser-annotate-mode-pin"
        onClick={() => onSwitchMode('pin')}
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${
          toolMode === 'pin' ? 'bg-sky-500/25 text-badge-info' : 'text-zinc-400 hover:text-zinc-200'
        }`}
      >
        <MapPin className="h-3 w-3" />
        {copy.annotateModePin}
      </button>
      <button
        type="button"
        aria-pressed={toolMode === 'element'}
        data-testid="browser-annotate-mode-element"
        onClick={() => onSwitchMode('element')}
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${
          toolMode === 'element' ? 'bg-sky-500/25 text-badge-info' : 'text-zinc-400 hover:text-zinc-200'
        }`}
      >
        <Crosshair className="h-3 w-3" />
        {copy.annotateModeElement}
      </button>
      <button
        type="button"
        aria-pressed={toolMode === 'area'}
        data-testid="browser-annotate-mode-area"
        onClick={() => onSwitchMode('area')}
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] ${
          toolMode === 'area' ? 'bg-sky-500/25 text-badge-info' : 'text-zinc-400 hover:text-zinc-200'
        }`}
      >
        <SquareDashedMousePointer className="h-3 w-3" />
        {copy.annotateModeArea}
      </button>
    </div>
    {toolMode === 'pin' && (
      <Button
        variant="primary"
        size="sm"
        loading={sending}
        disabled={pinCount === 0 || sending}
        onClick={onSendPins}
        data-testid="browser-agent-window-annotate-send"
      >
        {formatSurfaceExecutionCopy(copy.annotateSend, { count: pinCount })}
      </Button>
    )}
    <GhostButton
      size="sm"
      onClick={onExit}
      data-testid="browser-agent-window-annotate-exit"
    >
      {copy.annotateExit}
    </GhostButton>
  </div>
);

interface BrowserPinOverlayProps {
  pins: BrowserAnnotationPin[];
  activePinId: string | null;
  pinDraft: string;
  copy: AgentWindowCopy;
  onSelectPin: (pin: BrowserAnnotationPin) => void;
  onCloseEditor: () => void;
  onChangeDraft: (value: string) => void;
  onSaveDraft: () => void;
  onDeletePin: () => void;
}

export const BrowserPinOverlay: React.FC<BrowserPinOverlayProps> = ({
  pins,
  activePinId,
  pinDraft,
  copy,
  onSelectPin,
  onCloseEditor,
  onChangeDraft,
  onSaveDraft,
  onDeletePin,
}) => (
  <>
    {pins.map((pin) => (
      <button
        key={pin.id}
        type="button"
        data-testid={`browser-agent-window-pin-${pin.index}`}
        className={`absolute z-20 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border text-[11px] font-semibold shadow ${
          pin.id === activePinId
            ? 'border-white bg-sky-500 text-white'
            : 'border-white/80 bg-sky-600/90 text-white'
        }`}
        style={{ left: `${pin.xPercent}%`, top: `${pin.yPercent}%` }}
        onClick={(event) => {
          event.stopPropagation();
          onSelectPin(pin);
        }}
      >
        {pin.index}
      </button>
    ))}

    {activePinId && (
      <div
        data-testid="browser-agent-window-pin-editor"
        className="absolute bottom-3 left-1/2 z-30 w-[min(320px,90%)] -translate-x-1/2 rounded-lg border border-white/10 bg-zinc-900/95 p-2 shadow-xl"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-400">
            pin{pins.find((p) => p.id === activePinId)?.index ?? ''}
          </span>
          <button
            type="button"
            className="rounded p-0.5 text-zinc-500 hover:text-zinc-200"
            aria-label={copy.annotateExit}
            onClick={onCloseEditor}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
        <Input
          inputSize="sm"
          value={pinDraft}
          placeholder={copy.annotatePinPlaceholder}
          onChange={(event) => onChangeDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              onSaveDraft();
            }
          }}
          data-testid="browser-agent-window-pin-comment"
        />
        <div className="mt-1.5 flex justify-end gap-1.5">
          <GhostButton
            size="sm"
            onClick={onDeletePin}
            data-testid="browser-agent-window-pin-delete"
          >
            {copy.annotatePinDelete}
          </GhostButton>
          <Button
            variant="primary"
            size="sm"
            onClick={onSaveDraft}
            data-testid="browser-agent-window-pin-save"
          >
            {copy.annotatePinSave}
          </Button>
        </div>
      </div>
    )}
  </>
);
