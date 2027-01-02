import { useCallback, useRef, useState } from 'react';
import type {
  BrowserAreaInspectionResult,
  BrowserInspectedElement,
  BrowserInspectedElementRect,
  BrowserStylePreviewEntry,
  BrowserStylePreviewPatch,
} from '@shared/contract/desktop';
import { mapDisplayPointToViewport } from '@shared/utils/browserFrameCoordinateMap';
import type { Language } from '../../i18n';
import type { workbenchTabsZh } from '../../i18n/workbenchTabs';
import { useAppshotsStore } from '../../stores/appshotsStore';
import {
  buildBrowserAnnotationCapture,
  buildBrowserAnnotationMessageText,
  buildBrowserAreaAnnotationMessageText,
  buildBrowserElementAnnotationMessageText,
  buildBrowserStructuredAnnotationCapture,
  cropScreenshotToArea,
  stampPinsOnScreenshot,
  stampSelectionRectOnScreenshot,
  type BrowserAnnotationPin,
} from '../../utils/browserAnnotation';
import { isBrowserStageOverlayTarget } from '../../utils/browserStageInteractionGate';
import type { BrowserAnnotateToolMode } from './BrowserElementInspectorOverlay';
import {
  applyBrowserStylePreview,
  clearBrowserStylePreview,
  inspectBrowserElementAtPoint,
  inspectBrowserElementsInRect,
} from './browserWorkbenchActions';

type AgentWindowCopy = typeof workbenchTabsZh.workbenchTabs.agentWindow;

interface UseBrowserAnnotateControllerInput {
  conversationId: string | null;
  workspace: string | null | undefined;
  activeUrl: string | null;
  activeTitle: string | null;
  frameDataUrl: string | null;
  viewport: { width: number; height: number } | null;
  language: Language;
  copy: AgentWindowCopy;
}

const HOVER_INSPECT_THROTTLE_MS = 120;
const MIN_AREA_SELECT_PX = 8;

export function useBrowserAnnotateController(input: UseBrowserAnnotateControllerInput) {
  const {
    conversationId,
    workspace,
    activeUrl,
    activeTitle,
    frameDataUrl,
    viewport,
    language,
    copy,
  } = input;

  const [annotateMode, setAnnotateMode] = useState(false);
  const [toolMode, setToolMode] = useState<BrowserAnnotateToolMode>('pin');
  const [pins, setPins] = useState<BrowserAnnotationPin[]>([]);
  const [activePinId, setActivePinId] = useState<string | null>(null);
  const [pinDraft, setPinDraft] = useState('');
  const [hoveredElement, setHoveredElement] = useState<BrowserInspectedElement | null>(null);
  const [selectedElement, setSelectedElement] = useState<BrowserInspectedElement | null>(null);
  const [styleDiffs, setStyleDiffs] = useState<BrowserStylePreviewEntry[]>([]);
  const [areaDraftRect, setAreaDraftRect] = useState<BrowserInspectedElementRect | null>(null);
  const [selectedArea, setSelectedArea] = useState<BrowserAreaInspectionResult | null>(null);
  const [annotateError, setAnnotateError] = useState<string | null>(null);
  const [annotateSending, setAnnotateSending] = useState(false);

  const areaDragStartRef = useRef<{ x: number; y: number } | null>(null);
  const lastHoverAtRef = useRef(0);
  const hoverRequestIdRef = useRef(0);

  const mapEventToViewport = useCallback((
    event: { clientX: number; clientY: number; currentTarget: HTMLElement },
  ): { x: number; y: number } | null => {
    if (!viewport || viewport.width <= 0 || viewport.height <= 0) return null;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const display = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
    return mapDisplayPointToViewport(
      display,
      { width: rect.width, height: rect.height },
      viewport,
    );
  }, [viewport]);

  const enterAnnotateMode = useCallback((mode: BrowserAnnotateToolMode = 'pin') => {
    setAnnotateMode(true);
    setToolMode(mode);
    setAnnotateError(null);
  }, []);

  const switchToolMode = useCallback((nextMode: BrowserAnnotateToolMode) => {
    setToolMode(nextMode);
    setAnnotateError(null);
    setHoveredElement(null);
    areaDragStartRef.current = null;
    setAreaDraftRect(null);
  }, []);

  const exitAnnotateMode = useCallback(() => {
    if (styleDiffs.length > 0 && conversationId) {
      void clearBrowserStylePreview({ conversationId, workspace }).catch(() => undefined);
    }
    setAnnotateMode(false);
    setToolMode('pin');
    setPins([]);
    setActivePinId(null);
    setPinDraft('');
    setHoveredElement(null);
    setSelectedElement(null);
    setStyleDiffs([]);
    areaDragStartRef.current = null;
    setAreaDraftRect(null);
    setSelectedArea(null);
    setAnnotateError(null);
    setAnnotateSending(false);
  }, [conversationId, styleDiffs.length, workspace]);

  const handleStageClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    if (!annotateMode || isBrowserStageOverlayTarget(event.target)) return;
    if (toolMode === 'pin') {
      const rect = event.currentTarget.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const xPercent = ((event.clientX - rect.left) / rect.width) * 100;
      const yPercent = ((event.clientY - rect.top) / rect.height) * 100;
      const nextIndex = pins.length === 0 ? 1 : Math.max(...pins.map((p) => p.index)) + 1;
      const id = `pin-${Date.now().toString(36)}-${nextIndex}`;
      const pin: BrowserAnnotationPin = {
        id,
        xPercent: Math.min(100, Math.max(0, xPercent)),
        yPercent: Math.min(100, Math.max(0, yPercent)),
        comment: '',
        index: nextIndex,
      };
      setPins((prev) => [...prev, pin]);
      setActivePinId(id);
      setPinDraft('');
      setAnnotateError(null);
      return;
    }

    if (toolMode === 'element') {
      const point = mapEventToViewport(event);
      if (!point || !conversationId) return;
      setAnnotateError(null);
      void inspectBrowserElementAtPoint({
        conversationId,
        workspace,
        x: point.x,
        y: point.y,
      }).then((element) => {
        if (!element) {
          setAnnotateError(copy.elementPickerNotFound);
          return;
        }
        setSelectedElement(element);
        setHoveredElement(element);
        setStyleDiffs([]);
      }).catch((error: unknown) => {
        setAnnotateError(error instanceof Error ? error.message : copy.navigationFailedGeneric);
      });
    }
  }, [
    annotateMode,
    conversationId,
    copy.elementPickerNotFound,
    copy.navigationFailedGeneric,
    mapEventToViewport,
    pins,
    toolMode,
    workspace,
  ]);

  const handleStagePointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!annotateMode || toolMode !== 'area' || isBrowserStageOverlayTarget(event.target)) return;
    const point = mapEventToViewport(event);
    if (!point) return;
    event.preventDefault();
    areaDragStartRef.current = point;
    setSelectedArea(null);
    setAreaDraftRect({ x: Math.round(point.x), y: Math.round(point.y), width: 1, height: 1 });
    setAnnotateError(null);
  }, [annotateMode, mapEventToViewport, toolMode]);

  const handleStagePointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!annotateMode || isBrowserStageOverlayTarget(event.target)) return;
    if (toolMode === 'area' && areaDragStartRef.current) {
      const point = mapEventToViewport(event);
      if (!point) return;
      const start = areaDragStartRef.current;
      const x = Math.min(start.x, point.x);
      const y = Math.min(start.y, point.y);
      const width = Math.abs(point.x - start.x);
      const height = Math.abs(point.y - start.y);
      setAreaDraftRect({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.max(1, Math.round(width)),
        height: Math.max(1, Math.round(height)),
      });
      return;
    }

    if (toolMode === 'element' && !selectedElement && conversationId) {
      const now = Date.now();
      if (now - lastHoverAtRef.current < HOVER_INSPECT_THROTTLE_MS) return;
      lastHoverAtRef.current = now;
      const point = mapEventToViewport(event);
      if (!point) return;
      const reqId = ++hoverRequestIdRef.current;
      void inspectBrowserElementAtPoint({
        conversationId,
        workspace,
        x: point.x,
        y: point.y,
      }).then((element) => {
        if (reqId === hoverRequestIdRef.current) {
          setHoveredElement(element);
        }
      }).catch(() => undefined);
    }
  }, [annotateMode, conversationId, mapEventToViewport, selectedElement, toolMode, workspace]);

  const handleStagePointerUp = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (!annotateMode || toolMode !== 'area' || !areaDragStartRef.current) return;
    const start = areaDragStartRef.current;
    areaDragStartRef.current = null;
    const end = mapEventToViewport(event);
    const rect: BrowserInspectedElementRect = end
      ? {
        x: Math.round(Math.min(start.x, end.x)),
        y: Math.round(Math.min(start.y, end.y)),
        width: Math.round(Math.abs(end.x - start.x)),
        height: Math.round(Math.abs(end.y - start.y)),
      }
      : (areaDraftRect ?? { x: Math.round(start.x), y: Math.round(start.y), width: 0, height: 0 });

    if (rect.width < MIN_AREA_SELECT_PX || rect.height < MIN_AREA_SELECT_PX) {
      setAreaDraftRect(null);
      return;
    }
    setAreaDraftRect(rect);
    if (!conversationId) {
      setSelectedArea({ rect, elements: [] });
      return;
    }
    void inspectBrowserElementsInRect({
      conversationId,
      workspace,
      rect,
    }).then((area) => {
      setSelectedArea(area ?? { rect, elements: [] });
    }).catch(() => {
      setSelectedArea({ rect, elements: [] });
    });
  }, [annotateMode, areaDraftRect, conversationId, mapEventToViewport, toolMode, workspace]);

  const saveActivePinComment = useCallback(() => {
    if (!activePinId) return;
    setPins((prev) => prev.map((pin) => (
      pin.id === activePinId ? { ...pin, comment: pinDraft.trim() } : pin
    )));
  }, [activePinId, pinDraft]);

  const deleteActivePin = useCallback(() => {
    if (!activePinId) return;
    setPins((prev) => prev.filter((pin) => pin.id !== activePinId));
    setActivePinId(null);
    setPinDraft('');
  }, [activePinId]);

  const handleSendPins = useCallback(async () => {
    if (pins.length === 0) {
      setAnnotateError(copy.annotateEmptyPins);
      return;
    }
    if (!frameDataUrl) {
      setAnnotateError(copy.annotateNeedFrame);
      return;
    }
    setAnnotateSending(true);
    setAnnotateError(null);
    try {
      saveActivePinComment();
      const pinsToSend = pins.map((pin) => (
        pin.id === activePinId ? { ...pin, comment: pinDraft.trim() } : pin
      ));
      const stamped = await stampPinsOnScreenshot(frameDataUrl, pinsToSend);
      const capture = buildBrowserAnnotationCapture({
        pins: pinsToSend,
        screenshotDataUrl: stamped,
        pageUrl: activeUrl,
        pageTitle: activeTitle,
        language,
      });
      const messageText = buildBrowserAnnotationMessageText({
        pins: pinsToSend,
        pageUrl: activeUrl,
        pageTitle: activeTitle,
        language,
      });
      useAppshotsStore.getState().setPending(capture, conversationId);
      window.dispatchEvent(new CustomEvent('browser-annotation:submit', {
        detail: { text: messageText },
      }));
      exitAnnotateMode();
    } catch (error) {
      setAnnotateError(error instanceof Error ? error.message : copy.navigationFailedGeneric);
      setAnnotateSending(false);
    }
  }, [
    activePinId,
    activeTitle,
    activeUrl,
    conversationId,
    copy.annotateEmptyPins,
    copy.annotateNeedFrame,
    copy.navigationFailedGeneric,
    exitAnnotateMode,
    frameDataUrl,
    language,
    pinDraft,
    pins,
    saveActivePinComment,
  ]);

  const handleApplyStylePreview = useCallback(async (
    selector: string,
    patch: BrowserStylePreviewPatch,
  ) => {
    if (!conversationId) return;
    setAnnotateError(null);
    try {
      const result = await applyBrowserStylePreview({
        conversationId,
        workspace,
        selector,
        patch,
      });
      if (result?.applied && result.diffs.length > 0) {
        setStyleDiffs((prev) => {
          const next = new Map<string, BrowserStylePreviewEntry>();
          for (const item of prev) {
            next.set(`${item.selector}::${item.property}`, item);
          }
          for (const item of result.diffs) {
            const key = `${item.selector}::${item.property}`;
            const existing = next.get(key);
            next.set(key, {
              selector: item.selector,
              property: item.property,
              before: existing?.before ?? item.before,
              after: item.after,
            });
          }
          return Array.from(next.values());
        });
      }
    } catch (error) {
      setAnnotateError(error instanceof Error ? error.message : copy.navigationFailedGeneric);
    }
  }, [conversationId, copy.navigationFailedGeneric, workspace]);

  const handleResetStylePreview = useCallback(async (selector: string) => {
    if (!conversationId) return;
    await clearBrowserStylePreview({ conversationId, workspace, selector }).catch(() => undefined);
    setStyleDiffs((prev) => prev.filter((item) => item.selector !== selector));
  }, [conversationId, workspace]);

  const handleSendElement = useCallback(async (comment: string) => {
    if (!selectedElement) return;
    if (!frameDataUrl) {
      setAnnotateError(copy.annotateNeedFrame);
      return;
    }
    setAnnotateSending(true);
    setAnnotateError(null);
    try {
      const screenshot = viewport
        ? await stampSelectionRectOnScreenshot(frameDataUrl, selectedElement.rect, viewport)
        : frameDataUrl;
      const messageText = buildBrowserElementAnnotationMessageText({
        element: selectedElement,
        styleDiffs,
        comment,
        pageUrl: activeUrl,
        pageTitle: activeTitle,
        language,
      });
      const capture = buildBrowserStructuredAnnotationCapture({
        summaryText: messageText,
        screenshotDataUrl: screenshot,
        pageUrl: activeUrl,
        pageTitle: activeTitle,
        windowFrame: selectedElement.rect,
      });
      useAppshotsStore.getState().setPending(capture, conversationId);
      window.dispatchEvent(new CustomEvent('browser-annotation:submit', {
        detail: { text: messageText },
      }));
      // Keep preview diffs cleared cleanly on exit
      setStyleDiffs([]);
      exitAnnotateMode();
    } catch (error) {
      setAnnotateError(error instanceof Error ? error.message : copy.navigationFailedGeneric);
      setAnnotateSending(false);
    }
  }, [
    activeTitle,
    activeUrl,
    conversationId,
    copy.annotateNeedFrame,
    copy.navigationFailedGeneric,
    exitAnnotateMode,
    frameDataUrl,
    language,
    selectedElement,
    styleDiffs,
    viewport,
  ]);

  const handleSendArea = useCallback(async (comment: string) => {
    if (!selectedArea) return;
    if (!frameDataUrl) {
      setAnnotateError(copy.annotateNeedFrame);
      return;
    }
    setAnnotateSending(true);
    setAnnotateError(null);
    try {
      const screenshot = viewport
        ? await cropScreenshotToArea(frameDataUrl, selectedArea.rect, viewport)
        : frameDataUrl;
      const messageText = buildBrowserAreaAnnotationMessageText({
        area: selectedArea,
        comment,
        pageUrl: activeUrl,
        pageTitle: activeTitle,
        language,
      });
      const capture = buildBrowserStructuredAnnotationCapture({
        summaryText: messageText,
        screenshotDataUrl: screenshot,
        pageUrl: activeUrl,
        pageTitle: activeTitle,
        windowFrame: selectedArea.rect,
      });
      useAppshotsStore.getState().setPending(capture, conversationId);
      window.dispatchEvent(new CustomEvent('browser-annotation:submit', {
        detail: { text: messageText },
      }));
      exitAnnotateMode();
    } catch (error) {
      setAnnotateError(error instanceof Error ? error.message : copy.navigationFailedGeneric);
      setAnnotateSending(false);
    }
  }, [
    activeTitle,
    activeUrl,
    conversationId,
    copy.annotateNeedFrame,
    copy.navigationFailedGeneric,
    exitAnnotateMode,
    frameDataUrl,
    language,
    selectedArea,
    viewport,
  ]);

  return {
    annotateMode,
    toolMode,
    pins,
    activePinId,
    pinDraft,
    hoveredElement,
    selectedElement,
    styleDiffs,
    areaDraftRect,
    selectedArea,
    annotateError,
    annotateSending,
    setActivePinId,
    setPinDraft,
    setSelectedElement,
    setSelectedArea,
    setAreaDraftRect,
    enterAnnotateMode,
    switchToolMode,
    exitAnnotateMode,
    handleStageClick,
    handleStagePointerDown,
    handleStagePointerMove,
    handleStagePointerUp,
    saveActivePinComment,
    deleteActivePin,
    handleSendPins,
    handleApplyStylePreview,
    handleResetStylePreview,
    handleSendElement,
    handleSendArea,
  };
}
