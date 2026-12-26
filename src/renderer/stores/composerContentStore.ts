import { useLayoutEffect } from 'react';
import { create } from 'zustand';

// Share only the mounted composer's content flag, never the draft itself.
const useSessionsWithContent = create<ReadonlySet<string>>(() => new Set<string>());

export function usePublishComposerContent(sessionId: string | null, hasContent: boolean) {
  useLayoutEffect(() => {
    if (!sessionId || !hasContent) return;
    useSessionsWithContent.setState(ids => new Set(ids).add(sessionId), true);
    return () => {
      useSessionsWithContent.setState(ids => {
        const next = new Set(ids);
        next.delete(sessionId);
        return next;
      }, true);
    };
  }, [sessionId, hasContent]);
}

export function useComposerHasContent(sessionId: string | null) {
  return useSessionsWithContent(ids => sessionId !== null && ids.has(sessionId));
}
