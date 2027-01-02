import React, { useEffect, useState } from 'react';
import { RotateCcw, Send, Sparkles, X } from 'lucide-react';
import type {
  BrowserAreaInspectionResult,
  BrowserInspectedElement,
  BrowserInspectedElementRect,
  BrowserStylePreviewEntry,
  BrowserStylePreviewPatch,
} from '@shared/contract/desktop';
import { formatSurfaceExecutionCopy } from '../../i18n/surfaceExecution';
import type { workbenchTabsZh } from '../../i18n/workbenchTabs';
import { browserStageOverlayMarker } from '../../utils/browserStageInteractionGate';
import { Button, GhostButton, Input } from '../primitives';

type AgentWindowCopy = typeof workbenchTabsZh.workbenchTabs.agentWindow;

export type BrowserAnnotateToolMode = 'pin' | 'element' | 'area';

interface BrowserElementInspectorOverlayProps {
  mode: BrowserAnnotateToolMode;
  viewport: { width: number; height: number } | null;
  hoveredElement: BrowserInspectedElement | null;
  selectedElement: BrowserInspectedElement | null;
  areaDraftRect: BrowserInspectedElementRect | null;
  selectedArea: BrowserAreaInspectionResult | null;
  styleDiffs: BrowserStylePreviewEntry[];
  sending: boolean;
  copy: AgentWindowCopy;
  onClearElement: () => void;
  onApplyStylePreview: (selector: string, patch: BrowserStylePreviewPatch) => Promise<void>;
  onResetStylePreview: (selector: string) => Promise<void>;
  onSendElement: (comment: string) => Promise<void>;
  onClearArea: () => void;
  onSendArea: (comment: string) => Promise<void>;
}

function toPercentRectStyle(
  rect: BrowserInspectedElementRect,
  viewport: { width: number; height: number } | null,
): React.CSSProperties | null {
  if (!viewport || viewport.width <= 0 || viewport.height <= 0) return null;
  const left = Math.max(0, Math.min(100, (rect.x / viewport.width) * 100));
  const top = Math.max(0, Math.min(100, (rect.y / viewport.height) * 100));
  const width = Math.max(0.5, Math.min(100 - left, (rect.width / viewport.width) * 100));
  const height = Math.max(0.5, Math.min(100 - top, (rect.height / viewport.height) * 100));
  return {
    left: `${left}%`,
    top: `${top}%`,
    width: `${width}%`,
    height: `${height}%`,
  };
}

/**
 * Interactive DOM Element Picker highlight + Inline Style Adjuster (Design Mode)
 * and Select Area marquee + region quote popover inside BrowserAgentWindow.
 */
export const BrowserElementInspectorOverlay: React.FC<BrowserElementInspectorOverlayProps> = ({
  mode,
  viewport,
  hoveredElement,
  selectedElement,
  areaDraftRect,
  selectedArea,
  styleDiffs,
  sending,
  copy,
  onClearElement,
  onApplyStylePreview,
  onResetStylePreview,
  onSendElement,
  onClearArea,
  onSendArea,
}) => {
  const [textDraft, setTextDraft] = useState('');
  const [colorDraft, setColorDraft] = useState('');
  const [bgDraft, setBgDraft] = useState('');
  const [fontSizeDraft, setFontSizeDraft] = useState('');
  const [paddingDraft, setPaddingDraft] = useState('');
  const [marginDraft, setMarginDraft] = useState('');
  const [commentDraft, setCommentDraft] = useState('');
  const [areaCommentDraft, setAreaCommentDraft] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);

  useEffect(() => {
    if (!selectedElement) {
      setTextDraft('');
      setColorDraft('');
      setBgDraft('');
      setFontSizeDraft('');
      setPaddingDraft('');
      setMarginDraft('');
      setCommentDraft('');
      return;
    }
    setTextDraft(selectedElement.textSnippet);
    setColorDraft(selectedElement.computedStyles.color);
    setBgDraft(selectedElement.computedStyles.backgroundColor);
    setFontSizeDraft(selectedElement.computedStyles.fontSize);
    setPaddingDraft(selectedElement.computedStyles.padding);
    setMarginDraft(selectedElement.computedStyles.margin);
  }, [selectedElement]);

  useEffect(() => {
    if (!selectedArea) setAreaCommentDraft('');
  }, [selectedArea]);

  const highlightTarget = selectedElement ?? hoveredElement;
  const highlightStyle = mode === 'element' && highlightTarget
    ? toPercentRectStyle(highlightTarget.rect, viewport)
    : null;

  const activeAreaRect = selectedArea?.rect ?? areaDraftRect;
  const areaBoxStyle = mode === 'area' && activeAreaRect
    ? toPercentRectStyle(activeAreaRect, viewport)
    : null;

  const handleApplyPreview = async () => {
    if (!selectedElement) return;
    const patch: BrowserStylePreviewPatch = {};
    if (textDraft !== selectedElement.textSnippet) patch.textContent = textDraft;
    if (colorDraft.trim() && colorDraft !== selectedElement.computedStyles.color) {
      patch.color = colorDraft.trim();
    }
    if (bgDraft.trim() && bgDraft !== selectedElement.computedStyles.backgroundColor) {
      patch.backgroundColor = bgDraft.trim();
    }
    if (fontSizeDraft.trim() && fontSizeDraft !== selectedElement.computedStyles.fontSize) {
      patch.fontSize = fontSizeDraft.trim();
    }
    if (paddingDraft.trim() && paddingDraft !== selectedElement.computedStyles.padding) {
      patch.padding = paddingDraft.trim();
    }
    if (marginDraft.trim() && marginDraft !== selectedElement.computedStyles.margin) {
      patch.margin = marginDraft.trim();
    }
    if (Object.keys(patch).length === 0) return;
    setPreviewBusy(true);
    try {
      await onApplyStylePreview(selectedElement.selector, patch);
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleReset = async () => {
    if (!selectedElement) return;
    setPreviewBusy(true);
    try {
      await onResetStylePreview(selectedElement.selector);
      setTextDraft(selectedElement.textSnippet);
      setColorDraft(selectedElement.computedStyles.color);
      setBgDraft(selectedElement.computedStyles.backgroundColor);
      setFontSizeDraft(selectedElement.computedStyles.fontSize);
      setPaddingDraft(selectedElement.computedStyles.padding);
      setMarginDraft(selectedElement.computedStyles.margin);
    } finally {
      setPreviewBusy(false);
    }
  };

  return (
    <>
      {mode === 'element' && highlightTarget && highlightStyle && (
        <div
          data-testid="browser-element-highlight-box"
          className="pointer-events-none absolute z-20 rounded-xs border-2 border-sky-400 bg-sky-400/15 transition-all duration-75"
          style={highlightStyle}
        >
          <div className="absolute -top-6 left-0 flex max-w-[280px] items-center gap-1 whitespace-nowrap rounded bg-sky-500 px-1.5 py-0.5 text-[10px] font-medium text-white shadow">
            {highlightTarget.reactComponentName && (
              <span className="font-mono">{`<${highlightTarget.reactComponentName}>`}</span>
            )}
            <span className="truncate font-mono">{highlightTarget.selector}</span>
            <span className="opacity-80">
              {`${highlightTarget.rect.width}×${highlightTarget.rect.height}`}
            </span>
          </div>
        </div>
      )}

      {mode === 'area' && areaBoxStyle && (
        <div
          data-testid="browser-area-selection-box"
          className="pointer-events-none absolute z-20 rounded-xs border-2 border-dashed border-sky-400 bg-sky-400/15"
          style={areaBoxStyle}
        />
      )}

      {mode === 'element' && selectedElement && (
        <div
          data-testid="browser-element-inspector-card"
          {...browserStageOverlayMarker}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          className="absolute bottom-3 left-1/2 z-30 w-[min(360px,94%)] -translate-x-1/2 rounded-lg border border-white/15 bg-zinc-900/95 p-2.5 text-[11px] text-zinc-200 shadow-2xl"
        >
          <div className="mb-2 flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-mono text-[11px] font-semibold text-sky-300">
                  {selectedElement.selector}
                </span>
                <span className="shrink-0 rounded bg-white/10 px-1 py-0.2 text-[10px] text-zinc-300">
                  {`<${selectedElement.tagName}>`}
                </span>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-zinc-400">
                {selectedElement.reactComponentName && (
                  <span data-testid="browser-element-react-name" className="text-emerald-300">
                    {`${copy.elementPickerComponent}: <${selectedElement.reactComponentName} />`}
                  </span>
                )}
                <span>
                  {`${copy.elementPickerSize}: ${selectedElement.rect.width}×${selectedElement.rect.height}`}
                </span>
              </div>
            </div>
            <button
              type="button"
              aria-label={copy.annotateExit}
              onClick={onClearElement}
              className="rounded p-0.5 text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mb-2 rounded-md border border-white/[0.08] bg-zinc-950/70 p-2">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="flex items-center gap-1 text-[10px] font-medium text-zinc-300">
                <Sparkles className="h-3 w-3 text-sky-400" />
                {copy.styleAdjusterTitle}
              </span>
              {styleDiffs.length > 0 && (
                <span data-testid="browser-style-diff-badge" className="text-[10px] text-sky-300">
                  {formatSurfaceExecutionCopy(copy.styleAdjusterDiffCount, { count: styleDiffs.length })}
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="col-span-2 flex flex-col gap-0.5">
                <span className="text-[10px] text-zinc-400">{copy.styleAdjusterText}</span>
                <Input
                  inputSize="sm"
                  value={textDraft}
                  onChange={(event) => setTextDraft(event.target.value)}
                  data-testid="browser-style-input-text"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-zinc-400">{copy.styleAdjusterColor}</span>
                <Input
                  inputSize="sm"
                  value={colorDraft}
                  onChange={(event) => setColorDraft(event.target.value)}
                  data-testid="browser-style-input-color"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-zinc-400">{copy.styleAdjusterBg}</span>
                <Input
                  inputSize="sm"
                  value={bgDraft}
                  onChange={(event) => setBgDraft(event.target.value)}
                  data-testid="browser-style-input-bg"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-zinc-400">{copy.styleAdjusterFontSize}</span>
                <Input
                  inputSize="sm"
                  value={fontSizeDraft}
                  onChange={(event) => setFontSizeDraft(event.target.value)}
                  data-testid="browser-style-input-fontSize"
                />
              </label>
              <label className="flex flex-col gap-0.5">
                <span className="text-[10px] text-zinc-400">{copy.styleAdjusterPadding}</span>
                <Input
                  inputSize="sm"
                  value={paddingDraft}
                  onChange={(event) => setPaddingDraft(event.target.value)}
                  data-testid="browser-style-input-padding"
                />
              </label>
              <label className="col-span-2 flex flex-col gap-0.5">
                <span className="text-[10px] text-zinc-400">{copy.styleAdjusterMargin}</span>
                <Input
                  inputSize="sm"
                  value={marginDraft}
                  onChange={(event) => setMarginDraft(event.target.value)}
                  data-testid="browser-style-input-margin"
                />
              </label>
            </div>
            <div className="mt-1.5 flex items-center justify-end gap-1.5">
              <GhostButton
                type="button"
                size="sm"
                disabled={previewBusy}
                onClick={() => void handleReset()}
                data-testid="browser-style-reset"
              >
                <RotateCcw className="mr-1 h-3 w-3" />
                {copy.styleAdjusterReset}
              </GhostButton>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={previewBusy}
                onClick={() => void handleApplyPreview()}
                data-testid="browser-style-apply"
              >
                {copy.styleAdjusterApply}
              </Button>
            </div>
          </div>

          <Input
            inputSize="sm"
            value={commentDraft}
            placeholder={copy.elementPickerCommentPlaceholder}
            onChange={(event) => setCommentDraft(event.target.value)}
            data-testid="browser-element-comment-input"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={sending}
              onClick={() => void onSendElement(commentDraft)}
              data-testid="browser-element-send"
            >
              <Send className="mr-1 h-3 w-3" />
              {copy.elementPickerSend}
            </Button>
          </div>
        </div>
      )}

      {mode === 'area' && selectedArea && (
        <div
          data-testid="browser-area-quote-card"
          {...browserStageOverlayMarker}
          onMouseDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          className="absolute bottom-3 left-1/2 z-30 w-[min(340px,92%)] -translate-x-1/2 rounded-lg border border-white/15 bg-zinc-900/95 p-2.5 text-[11px] text-zinc-200 shadow-2xl"
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-medium text-sky-300">
              {formatSurfaceExecutionCopy(copy.areaPickerElementsCount, {
                count: selectedArea.elements.length,
              })}
            </span>
            <span className="font-mono text-[10px] text-zinc-400">
              {`${selectedArea.rect.width}×${selectedArea.rect.height}`}
            </span>
          </div>
          {selectedArea.elements.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1">
              {selectedArea.elements.slice(0, 6).map((el, idx) => (
                <span
                  key={`${el.selector}-${idx}`}
                  className="max-w-[140px] truncate rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300"
                >
                  {el.selector}
                </span>
              ))}
            </div>
          )}
          <Input
            inputSize="sm"
            value={areaCommentDraft}
            placeholder={copy.areaPickerCommentPlaceholder}
            onChange={(event) => setAreaCommentDraft(event.target.value)}
            data-testid="browser-area-comment-input"
          />
          <div className="mt-2 flex justify-end gap-1.5">
            <GhostButton
              type="button"
              size="sm"
              onClick={onClearArea}
              data-testid="browser-area-clear"
            >
              {copy.areaPickerClear}
            </GhostButton>
            <Button
              type="button"
              variant="primary"
              size="sm"
              loading={sending}
              onClick={() => void onSendArea(areaCommentDraft)}
              data-testid="browser-area-send"
            >
              <Send className="mr-1 h-3 w-3" />
              {copy.areaPickerSend}
            </Button>
          </div>
        </div>
      )}
    </>
  );
};
