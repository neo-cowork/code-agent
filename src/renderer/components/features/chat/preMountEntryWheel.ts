import { createContext, useCallback, useMemo } from 'react';

export const WHEEL_LINE_PX = 16;

interface EntryWheel {
  sessionId: string | null;
  pixels: number;
}

export const PreMountEntryWheel = createContext<EntryWheel | null>(null);

// Keep the handoff local to this chat shell. Changing sessions drops the old
// buffer even if the previous history request hasn't finished yet.
export function usePreMountEntryWheel(sessionId: string | null, hydrating: boolean, turns: number) {
  const loading = hydrating && turns === 0;
  const activeId = loading || turns > 0 ? sessionId : null;
  const wheel = useMemo(() => ({ sessionId: activeId, pixels: 0 }), [activeId]);
  const listen = useCallback((shell: HTMLDivElement | null) => {
    if (!shell || !wheel.sessionId) return;
    wheel.pixels = 0;
    const record = (event: WheelEvent) => {
      if (!event.isTrusted || event.ctrlKey || event.deltaY === 0) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? shell.clientHeight : 1;
      wheel.pixels += event.deltaY * unit;
    };
    shell.addEventListener('wheel', record, { passive: true });
    return () => shell.removeEventListener('wheel', record);
  }, [wheel]);
  return { wheel, shellRef: loading ? listen : undefined };
}
