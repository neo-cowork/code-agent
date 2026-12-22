import { useLayoutEffect, useRef, type RefObject } from 'react';

export function useRevealCurrentSessionRow(
  containerRef: RefObject<HTMLElement | null>,
  currentSessionId: string | null,
) {
  const handled = useRef(new Set<string>());
  const pending = useRef<string | null>(null);

  // The first message can add the row in a later commit without changing the selection.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !currentSessionId || handled.current.has(currentSessionId)) {
      pending.current = null;
      return;
    }

    const row = Array.from(container.querySelectorAll<HTMLElement>('[data-session-id]'))
      .find(element => element.dataset.sessionId === currentSessionId);
    if (!row) {
      pending.current = currentSessionId;
      return;
    }

    handled.current.add(currentSessionId);
    // Selecting an existing row (including a search result) leaves scrolling to the user.
    if (pending.current !== currentSessionId) return;

    const reveal = () => {
      const viewport = container.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      if (rect.top < viewport.top || rect.bottom > viewport.bottom) {
        row.scrollIntoView?.({ block: 'nearest' });
      }
    };

    // sidebarProjectRowEnter starts 4px above the final position. Measuring then
    // would leave the bottom clipped. Respect any user scroll during the entrance.
    const entrance = row.closest('.sidebar-project-row')?.getAnimations?.()
      .find(animation => 'animationName' in animation && animation.animationName === 'sidebarProjectRowEnter');
    if (!entrance) return reveal();

    const initialScrollTop = container.scrollTop;
    void entrance.finished.then(() => {
      if (container.contains(row) && row.matches('[aria-current="true"]') && container.scrollTop === initialScrollTop) {
        reveal();
      }
    }, () => { /* The row was removed or its animation was cancelled. */ });
  });
}
