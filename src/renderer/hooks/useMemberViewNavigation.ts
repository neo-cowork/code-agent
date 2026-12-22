import { useEffect, useRef } from 'react';
import { useAppStore } from '../stores/appStore';
import { useMemberViewStore } from '../stores/memberViewStore';
import { useSessionStore } from '../stores/sessionStore';

/**
 * Mounted once in App. Switching sessions leaves the member view, whatever the chat column
 * is doing. Narrow: the workbench borrows the chat column, so opening a member (again),
 * a pinned launch approval or a member's pending decision hands the column back.
 */
export function useMemberViewNavigation(narrowWorkbench: boolean): void {
  const sessionId = useSessionStore((s) => s.currentSessionId);
  const shownSession = useRef(sessionId);
  useEffect(() => {
    if (shownSession.current === sessionId) return;
    shownSession.current = sessionId;
    useMemberViewStore.getState().setViewingMemberId(null);
  }, [sessionId]);

  const narrow = useRef(narrowWorkbench);
  narrow.current = narrowWorkbench;
  const launchReveal = useMemberViewStore((s) => s.launchReveal);
  const approvalReveal = useMemberViewStore((s) => s.approvalReveal);
  const memberOpenSeq = useMemberViewStore((s) => s.memberOpenSeq);
  const shownOpen = useRef(memberOpenSeq);
  useEffect(() => {
    const opened = shownOpen.current !== memberOpenSeq;
    shownOpen.current = memberOpenSeq;
    if ((launchReveal || approvalReveal || opened) && narrow.current) {
      useAppStore.getState().setWorkbenchCollapsed(true);
    }
  }, [launchReveal, approvalReveal, memberOpenSeq]);
}
