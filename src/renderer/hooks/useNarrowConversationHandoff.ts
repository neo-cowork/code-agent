import { useEffect, useRef } from 'react';
import { useAppStore } from '../stores/appStore';
import { useMemberViewStore } from '../stores/memberViewStore';

/**
 * Narrow: the workbench borrows the chat column. Opening a member, a pinned launch approval
 * or a member's pending decision from the member panel hands the column back.
 */
export function useNarrowConversationHandoff(narrowWorkbench: boolean): void {
  const narrow = useRef(narrowWorkbench);
  narrow.current = narrowWorkbench;
  const launchReveal = useMemberViewStore((s) => s.launchReveal);
  const viewingMemberId = useMemberViewStore((s) => s.viewingMemberId);
  useEffect(() => {
    const showConversation = () => {
      if (narrow.current) useAppStore.getState().setWorkbenchCollapsed(true);
    };
    if (launchReveal || viewingMemberId) showConversation();
    window.addEventListener('team-show-approval', showConversation);
    return () => window.removeEventListener('team-show-approval', showConversation);
  }, [launchReveal, viewingMemberId]);
}
