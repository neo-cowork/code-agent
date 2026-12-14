import { useLayoutEffect, useRef, type RefObject } from 'react';

// Only count newly mounted rows that Virtuoso estimated entirely above the
// landing point. The first layout still has the estimates in data-known-size.
// Reading the total scrollHeight delta would include edits below the reader.
function newlyMeasuredOffset(list: Element, previousFirst: number, viewportTop: number) {
  const first = list.firstElementChild;
  if (!first || Number(first.getAttribute('data-index')) >= previousFirst) return 0;
  let end = first.getBoundingClientRect().top;
  let offset = 0;
  for (const row of Array.from(list.children)) {
    if (Number(row.getAttribute('data-index')) >= previousFirst) break;
    const estimate = Number(row.getAttribute('data-known-size'));
    if (!(estimate > 0)) break;
    end += estimate;
    if (end > viewportTop) break;
    offset += Math.round(row.getBoundingClientRect().height) - estimate;
  }
  return offset;
}

export function useEntryWheelGap(scroller: HTMLElement | null, streaming: RefObject<boolean>) {
  const deferred = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!scroller) return;
    let frame = 0;
    let observer: MutationObserver | null = null;
    const cancel = () => {
      observer?.disconnect();
      observer = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    };
    const track = (distance: number) => {
      cancel();
      const viewport = scroller.clientHeight;
      if (streaming.current || distance < viewport || !viewport) return;
      const bottom = scroller.scrollHeight - viewport;
      const top = bottom - distance;
      if (top <= 0) return;
      // Passive wheel delivery can precede or follow the compositor scroll.
      const start = scroller.scrollTop;
      if (Math.abs(start - top) > 1 && Math.abs(start - bottom) > 1) return;
      const list = scroller.querySelector('[data-testid="virtuoso-item-list"]');
      const first = Number(list?.firstElementChild?.getAttribute('data-index'));
      if (!list || !(first > 0)) return;
      let offset = 0;
      observer = new MutationObserver(() => {
        observer?.disconnect();
        if (Math.abs(scroller.scrollTop - top) <= 1) {
          // Virtuoso positions rows relative to the padded content box.
          const inset = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
          offset = newlyMeasuredOffset(list, first, scroller.getBoundingClientRect().top + inset);
        }
      });
      observer.observe(list, { childList: true });
      // Give Virtuoso first chance to anchor the window. Never apply both.
      let remaining = 6;
      const check = () => {
        frame = 0;
        if (streaming.current || scroller.clientHeight !== viewport || Math.abs(scroller.scrollTop - top) > 1) {
          cancel();
          return;
        }
        if (--remaining > 0) {
          frame = requestAnimationFrame(check);
          return;
        }
        cancel();
        if (offset) scroller.scrollTop = top + offset;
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
  }, [scroller, streaming]);
  return deferred;
}
