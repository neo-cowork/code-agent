import { useEffect, useMemo, type RefObject } from 'react';
import type { VirtuosoHandle } from 'react-virtuoso';
import type { TraceTurn } from '@shared/contract/trace';
import { useMemberViewStore } from '../../../stores/memberViewStore';
import { createSearchMatch } from './searchMatchIdentity';
import { startSearchMatchSettlement } from './searchMatchSettlement';

interface LaunchCardRevealOptions {
  sessionId: string;
  turns: TraceTurn[];
  turnsRef: RefObject<TraceTurn[]>;
  virtuosoRef: RefObject<VirtuosoHandle | null>;
  scrollerRef: RefObject<HTMLElement | null>;
  followRef: RefObject<boolean>;
  cancelRef: RefObject<(() => void) | null>;
}

function locateLaunch(turns: readonly TraceTurn[], launchId: string) {
  for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
    const nodeIndex = turns[turnIndex].nodes.findIndex((node) => node.launchRequest?.id === launchId);
    if (nodeIndex >= 0) return { turnIndex, nodeIndex, node: turns[turnIndex].nodes[nodeIndex] };
  }
  return null;
}

/**
 * The launch card can sit in a turn Virtuoso has not mounted or the user folded,
 * and the timeline remounts when the user leaves a member view. Open its turn,
 * scroll it in with the same settlement as search, then focus the card. While
 * revealing is true the reveal owns the landing, so session entry does not pull
 * the list back to the bottom.
 */
export function useLaunchCardReveal({ sessionId, turns, turnsRef, virtuosoRef, scrollerRef, followRef, cancelRef }: LaunchCardRevealOptions) {
  const request = useMemberViewStore((state) => state.launchReveal);
  const launchId = request?.sessionId === sessionId ? request.launchId : undefined;
  const located = useMemo(() => (launchId ? locateLaunch(turns, launchId) : null), [launchId, turns]);
  const turnId = located ? turns[located.turnIndex].turnId : undefined;
  const nodeId = located?.node.id;
  // A fresh object per request, so a turn folded again opens on the next click.
  const expandRequest = useMemo(() => (request && turnId && nodeId ? { turnId, nodeId } : undefined), [request, turnId, nodeId]);
  const found = Boolean(located);

  useEffect(() => {
    const target = launchId ? locateLaunch(turnsRef.current, launchId) : null;
    if (!request || !launchId || !target) return;
    let focused: HTMLElement | null = null;
    let disposed = false;
    cancelRef.current?.();
    cancelRef.current = null;
    const stop = startSearchMatchSettlement({
      activeMatch: createSearchMatch(target.node, target.turnIndex, target.nodeIndex, 0),
      turns: turnsRef.current,
      readTurns: () => turnsRef.current,
      virtuosoRef,
      scrollerElementRef: scrollerRef,
      followFlagRef: followRef,
      cancelSlotRef: cancelRef,
      findTurnElement: (scroller, turnId) => Array.from(scroller.querySelectorAll<HTMLElement>('[data-trace-turn-id]'))
        .find((element) => element.dataset.traceTurnId === turnId) ?? null,
      findRevealElement: () => {
        const card = document.getElementById('team-launch-' + launchId);
        if (!card || !scrollerRef.current?.contains(card)) return null;
        // Focus once per mounted card, without fighting the settlement scroll.
        if (card !== focused) card.focus({ preventScroll: true });
        focused = card;
        return card;
      },
      // A remount restarts the reveal; only a settlement that ran to its end consumes the request.
      onEnd: () => {
        const store = useMemberViewStore.getState();
        if (!disposed && store.launchReveal === request) store.revealLaunch(null);
      },
    });
    return () => {
      disposed = true;
      stop();
    };
  }, [cancelRef, followRef, found, launchId, request, scrollerRef, turnsRef, virtuosoRef]);

  return { revealing: found, expandRequest };
}
