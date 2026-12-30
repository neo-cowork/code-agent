// Only registered top banners affect corner overlays. Streaming chat mutations
// should neither trigger layout reads nor reconnect the ResizeObserver.
import { useLayoutEffect, useState } from 'react';

export const BASE_CORNER_TOP_OFFSET_PX = 56;
const TOP_BANNER_GAP_PX = 8;
const banners = new Set<HTMLElement>();
const listeners = new Set<(banner: HTMLElement, mounted: boolean) => void>();

/** React 19 ref callback, including cleanup when a conditional banner disappears. */
export function registerTopBanner(banner: HTMLElement | null) {
  if (!banner) return;
  banners.add(banner);
  for (const notify of listeners) notify(banner, true);
  return () => {
    banners.delete(banner);
    for (const notify of listeners) notify(banner, false);
  };
}

function measureTopBannerClearance(): number {
  let bottom = BASE_CORNER_TOP_OFFSET_PX - TOP_BANNER_GAP_PX;
  for (const el of banners) {
    if (!el.isConnected) continue;
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.top >= 0 && rect.bottom > bottom) bottom = rect.bottom;
  }
  return Math.ceil(bottom + TOP_BANNER_GAP_PX);
}

export function useTopBannerClearance(active: boolean): number {
  const [topOffset, setTopOffset] = useState(BASE_CORNER_TOP_OFFSET_PX);

  useLayoutEffect(() => {
    if (!active) return;
    let rafId = 0;
    const sync = () => setTopOffset(measureTopBannerClearance());
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(sync);
    const onBannerChange = (banner: HTMLElement, mounted: boolean) => {
      if (mounted) {
        observer?.observe(banner);
        sync();
      } else {
        observer?.unobserve(banner);
        sync();
        if (typeof requestAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
          rafId = requestAnimationFrame(sync);
        }
      }
    };
    for (const banner of banners) observer?.observe(banner);
    listeners.add(onBannerChange);
    window.addEventListener('resize', sync);
    sync();
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      window.removeEventListener('resize', sync);
      listeners.delete(onBannerChange);
      observer?.disconnect();
    };
  }, [active]);

  return topOffset;
}
