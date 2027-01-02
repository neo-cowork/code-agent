import React, { useEffect } from 'react';
import type { SurfaceLiveFrameV1 } from '@shared/contract/surfaceExecution';

type BrowserStageBackendKind = 'screencast' | 'native-webview';

interface NativeWebViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

interface BrowserStageSurfaceProps {
  /**
   * Active rendering backend (ADR-091):
   * - `'screencast'`: adaptive CDP JPEG live stream (`<img>` surface)
   * - `'native-webview'`: Tauri v2 child-webview (`WebviewBuilder`) geometry anchor slot
   */
  backend: BrowserStageBackendKind;
  stageRef: React.RefObject<HTMLDivElement | null>;
  visible: boolean;
  frame: SurfaceLiveFrameV1 | null;
  livePictureAlt: string;
  /** Optional native child-webview geometry sync callback (ADR-091 Stage 2). */
  onNativeBoundsChange?: (bounds: NativeWebViewBounds) => void;
  /** Fallback visual content when no live frame is rendered (pending / error / terminal / empty). */
  fallbackContent: React.ReactNode;
  /** Stage overlays (pointer, pins, element inspector, takeover bars). */
  children?: React.ReactNode;
}

/**
 * ADR-091 surface abstraction isolating the browser picture backend from
 * toolbar, multi-tab strip, device presets, and chat orchestration.
 * Swapping `'screencast'` -> `'native-webview'` requires zero changes to surrounding chrome.
 */
export const BrowserStageSurface: React.FC<BrowserStageSurfaceProps> = ({
  backend,
  stageRef,
  visible,
  frame,
  livePictureAlt,
  onNativeBoundsChange,
  fallbackContent,
  children,
}) => {
  useEffect(() => {
    if (backend !== 'native-webview' || !onNativeBoundsChange) return undefined;
    const el = stageRef.current;
    if (!el) return undefined;
    const report = () => {
      const rect = el.getBoundingClientRect();
      onNativeBoundsChange({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        visible: visible && rect.width > 0 && rect.height > 0,
      });
    };
    report();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(report);
    observer.observe(el);
    window.addEventListener('resize', report);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', report);
      onNativeBoundsChange({ x: 0, y: 0, width: 0, height: 0, visible: false });
    };
  }, [backend, onNativeBoundsChange, stageRef, visible]);

  return (
    <>
      {backend === 'native-webview' ? (
        <div
          data-testid="browser-stage-native-webview-slot"
          data-stage-backend="native-webview"
          className="h-full w-full bg-transparent"
        />
      ) : frame ? (
        <img
          data-testid="browser-agent-window-frame"
          data-stage-backend="screencast"
          src={frame.dataUrl}
          alt={livePictureAlt}
          draggable={false}
          onDragStart={(event) => event.preventDefault()}
          className="h-full w-full object-contain select-none"
          style={{ userSelect: 'none', WebkitUserSelect: 'none' }}
        />
      ) : (
        fallbackContent
      )}
      {children}
    </>
  );
};
