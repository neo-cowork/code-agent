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
    const turns = [
      { turnId: 'turn-1', nodes: [{ id: 'node-0', messageId: 'msg-0' }] },
      { turnId: 'turn-2', nodes: [{ id: 'node-1', messageId: 'msg-1' }] },
    ] as unknown as TraceTurn[];
    const scroller = { scrollTop: 0, getBoundingClientRect: () => rect(0, 600) } as unknown as HTMLElement;
    const target = { getBoundingClientRect: () => rect(290, 304) } as unknown as HTMLElement;
    let mounted = true;
    const scrollToIndex = vi.fn();
    startSearchMatchSettlement({
      activeMatch: { turnIndex: 1, nodeIndex: 0, messageId: 'msg-1', nodeId: 'node-1', offset: 0 },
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

  it('aims at the turn that holds the hit by message/node identity, not at the scan position or a reused turn id', () => {
    // 命中是上一版投影扫出来的（turnIndex 0）；前插两轮后它所在的节点落在第 3 轮，而 turn-1 已改指前插进来的那一轮
    const turns = [
      { turnId: 'turn-1', nodes: [{ id: 'u-old-1', messageId: 'u-old-1' }] },
      { turnId: 'turn-2', nodes: [{ id: 'u-old-2', messageId: 'u-old-2' }] },
      { turnId: 'turn-3', nodes: [{ id: 'u-b', messageId: 'u-b' }, { id: 'a-b-tc-call-b', messageId: 'a-b' }] },
    ] as unknown as TraceTurn[];
    const scroller = { scrollTop: 0, getBoundingClientRect: () => rect(0, 600) } as unknown as HTMLElement;
    const scrollToIndex = vi.fn();
    const findTurnElement = vi.fn((_scroller: HTMLElement, _turnId: string): HTMLElement | null => null);
    startSearchMatchSettlement({
      activeMatch: { turnIndex: 0, nodeIndex: 1, messageId: 'a-b', nodeId: 'a-b-tc-call-b', offset: 9 },
      turns,
      readTurns: () => turns,
      virtuosoRef: { current: { scrollToIndex } as never },
      scrollerElementRef: { current: scroller },
      followFlagRef: { current: true },
      cancelSlotRef: { current: null },
      findTurnElement,
    });
    runFrames(2);
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 2, align: 'center', behavior: 'auto' });
    expect(scrollToIndex.mock.calls.every(([call]) => (call as { index: number }).index === 2)).toBe(true);
    expect(findTurnElement.mock.calls.every(([, turnId]) => turnId === 'turn-3')).toBe(true);
  });

  it('does nothing when the hit node is no longer in the projection', () => {
    const turns = [{ turnId: 'turn-1', nodes: [{ id: 'u-1', messageId: 'u-1' }] }] as unknown as TraceTurn[];
    const scrollToIndex = vi.fn();
    startSearchMatchSettlement({
      activeMatch: { turnIndex: 0, nodeIndex: 0, messageId: 'gone', nodeId: 'gone-text', offset: 0 },
      turns,
      readTurns: () => turns,
      virtuosoRef: { current: { scrollToIndex } as never },
      scrollerElementRef: { current: null },
      followFlagRef: { current: true },
      cancelSlotRef: { current: null },
      findTurnElement: () => null,
    });
    runFrames(3);
    expect(scrollToIndex).not.toHaveBeenCalled();
  });
});
