import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceTurn } from '../../../../src/shared/contract/trace';
import { startSearchMatchSettlement } from '../../../../src/renderer/components/features/chat/searchMatchSettlement';

function rect(top: number, bottom: number): DOMRect {
  return { x: 0, y: top, top, bottom, left: 0, right: 500, width: 500, height: bottom - top, toJSON: () => ({}) } as DOMRect;
}

describe('startSearchMatchSettlement', () => {
  let queue: Array<() => void>;
  beforeEach(() => {
    queue = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => queue.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => undefined);
  });
  afterEach(() => vi.unstubAllGlobals());

  function runFrames(count: number) {
    for (let i = 0; i < count && queue.length > 0; i += 1) queue.shift()!();
  }

  it('re-issues the scroll when a centred, still target is unmounted by virtualization before it settled', () => {
    const turns = [{ turnId: 'turn-1' }, { turnId: 'turn-2' }] as unknown as TraceTurn[];
    const scroller = { scrollTop: 0, getBoundingClientRect: () => rect(0, 600) } as unknown as HTMLElement;
    const target = { getBoundingClientRect: () => rect(290, 304) } as unknown as HTMLElement;
    let mounted = true;
    const scrollToIndex = vi.fn();
    startSearchMatchSettlement({
      activeMatch: { turnIndex: 1, nodeIndex: 0, turnId: 'turn-2', nodeId: 'node-1', offset: 0 },
      turns,
      readTurns: () => turns,
      virtuosoRef: { current: { scrollToIndex } as never },
      scrollerElementRef: { current: scroller },
      followFlagRef: { current: true },
      cancelSlotRef: { current: null },
      findTurnElement: () => (mounted ? target : null),
    });
    // 首帧（同步）还不算静止会发一次；之后居中且静止，只等不重发
    runFrames(3);
    const callsWhileStill = scrollToIndex.mock.calls.length;
    expect(callsWhileStill).toBe(1);

    mounted = false;
    runFrames(1);
    expect(scrollToIndex.mock.calls.length).toBeGreaterThan(callsWhileStill);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 1, align: 'center', behavior: 'auto' });
  });
});
