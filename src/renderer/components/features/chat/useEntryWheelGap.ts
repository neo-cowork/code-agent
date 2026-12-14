import { useLayoutEffect, useRef } from 'react';

// A page-sized jump from the bottom can replace the entire virtual window.
// Wait for the new rows to be measured before compensating any height drift
// that Virtuoso did not already compensate. Never replay the wheel itself.
export function useEntryWheelGap(scroller: HTMLElement | null) {
  const deferred = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const cancel = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const track = (distance: number) => {
      cancel();
      const viewport = scroller.clientHeight;
      if (distance < viewport || !viewport) return;
      const height = scroller.scrollHeight;
      const top = height - viewport - distance;
      if (top <= 0) return;
      // Passive wheel delivery can precede or follow the compositor scroll.
      // Only anchor a jump that actually started at the bottom.
      const start = scroller.scrollTop;
      if (Math.abs(start - top) > 1 && Math.abs(start + viewport - height) > 1) return;
      const list = scroller.querySelector('[data-testid="virtuoso-item-list"]');
      const first = list?.firstElementChild;
      if (!list || !first) return;
      // Bound the measurement window. A later content edit must not move the reader.
      let remaining = 6;
      const check = () => {
        frame = 0;
        if (scroller.clientHeight !== viewport || Math.abs(scroller.scrollTop - top) > 1) return;
        if (--remaining > 0) {
          frame = requestAnimationFrame(check);
          return;
        }
        const drift = scroller.scrollHeight - height;
        if (list.firstElementChild !== first && Math.abs(drift) > 1) {
          scroller.scrollTop = top + drift;
        }
      };
      frame = requestAnimationFrame(check);
    };
    deferred.current = () => track(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop);
    const wheel = (event: WheelEvent) => {
      cancel();
      if (event.isTrusted && !event.ctrlKey && event.deltaMode === WheelEvent.DOM_DELTA_PIXEL
        && event.deltaY < 0) track(-event.deltaY);
    };
    scroller.addEventListener('wheel', wheel, { passive: true });
    scroller.addEventListener('touchstart', cancel, { passive: true });
    scroller.addEventListener('pointerdown', cancel);
    scroller.addEventListener('keydown', cancel);
    return () => {
      deferred.current = null;
      cancel();
      scroller.removeEventListener('wheel', wheel);
      scroller.removeEventListener('touchstart', cancel);
      scroller.removeEventListener('pointerdown', cancel);
      scroller.removeEventListener('keydown', cancel);
    };
  }, [scroller]);
  return deferred;
}
