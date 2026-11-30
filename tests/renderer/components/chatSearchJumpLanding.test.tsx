// @vitest-environment jsdom
// ============================================================================
// N-MEM-JOURNAL-SOURCEJUMP r3：pendingSearchJump 落点管线的两处回归钉子。
// ① ChatSearchBar：空 query 的 matches 回推只在「用户清空了非空输入」时发生。
//    此前投影重算（turns 引用变化）也带空 query 回推 []，把跳转刚种下的高亮
//    在同一秒内抹掉（真跑诊断：ChatView MATCH branch 已执行、amber 始终 0）。
// ② TurnBasedTraceView：搜索命中滚动用 settlement（跨帧重发 scrollToIndex），
//    不再是一次性调用——挂载测量窗口里一次调用会被末轮锚定顶掉。
// ============================================================================

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import type { SearchMatch } from '../../../src/renderer/components/features/chat/ChatSearchBar';

vi.mock('../../../src/renderer/services/ipcService', () => {
  const instance = { invoke: vi.fn() };
  return { ipcService: instance, default: instance };
});

const scrollToIndexMock = vi.hoisted(() => vi.fn());
const autoscrollToBottomMock = vi.hoisted(() => vi.fn());
vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    Virtuoso: ReactModule.forwardRef(function MockVirtuoso(props: Record<string, any>, ref) {
      ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex: scrollToIndexMock, autoscrollToBottom: autoscrollToBottomMock }));
      return ReactModule.createElement(
        'div',
        { 'data-testid': 'virtuoso-scroller', ref: props.scrollerRef },
        props.data.map((turn: any, index: number) => ReactModule.createElement(
          ReactModule.Fragment,
          { key: turn.turnId },
          props.itemContent(props.firstItemIndex + index, turn),
        )),
      );
    }),
  };
});

import { ChatSearchBar } from '../../../src/renderer/components/features/chat/ChatSearchBar';
import { TurnBasedTraceView } from '../../../src/renderer/components/features/chat/TurnBasedTraceView';

const now = 1_000;

function projection(): TraceProjection {
  return {
    sessionId: 'session-1',
    turns: [
      { turnNumber: 1, turnId: 'turn-1', nodes: [{ id: 'm1', type: 'user', content: 'first message', timestamp: now }], status: 'completed', startTime: now, endTime: now },
      { turnNumber: 2, turnId: 'turn-2', nodes: [{ id: 'm2', type: 'user', content: 'target message with marker', timestamp: now + 1 }], status: 'completed', startTime: now + 1, endTime: now + 1 },
      { turnNumber: 3, turnId: 'turn-3', nodes: [{ id: 'm3', type: 'user', content: 'last message', timestamp: now + 2 }], status: 'completed', startTime: now + 2, endTime: now + 2 },
    ],
    activeTurnIndex: -1,
  };
}

function flushFrames(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('ChatSearchBar — empty-query matches push (r3 ①)', () => {
  function renderBar(
    onMatchesChange: ReturnType<typeof vi.fn<(matches: SearchMatch[], activeIndex: number) => void>>,
    proj: TraceProjection,
  ) {
    return render(
      <ChatSearchBar
        visible
        projection={proj}
        onClose={() => {}}
        onMatchesChange={onMatchesChange}
        onActiveMatchChange={() => {}}
      />,
    );
  }

  it('does not push empty matches on mount or projection churn while the query stays empty', async () => {
    const onMatchesChange = vi.fn();
    const emptyTurns = { ...projection(), turns: [] } as TraceProjection;
    const { rerender } = renderBar(onMatchesChange, emptyTurns);
    await flushFrames(50);
    // 挂载首跑：空 query 不回推
    expect(onMatchesChange).not.toHaveBeenCalled();

    // 投影重算（turns 引用变化）+ 仍空 query：不回推——这正是抹掉跳转高亮的路径
    const churned = { ...projection(), turns: [] } as TraceProjection;
    rerender(
      <ChatSearchBar
        visible
        projection={churned}
        onClose={() => {}}
        onMatchesChange={onMatchesChange}
        onActiveMatchChange={() => {}}
      />,
    );
    await flushFrames(50);
    expect(onMatchesChange).not.toHaveBeenCalled();
  });

  it('in-session search matches text that only exists in a tool call result', async () => {
    const onMatchesChange = vi.fn();
    const proj = projection();
    proj.turns[1].nodes.push({
      id: 'tool-1',
      type: 'tool_call',
      content: '',
      timestamp: now + 1,
      toolCall: { id: 'call-1', name: 'Read', args: {}, result: 'Supplier code: ZK-4471-QUARTZ' },
    });
    render(
      <ChatSearchBar
        visible
        seedQuery="ZK-4471-QUARTZ"
        projection={proj}
        onClose={() => {}}
        onMatchesChange={onMatchesChange}
        onActiveMatchChange={() => {}}
      />,
    );
    await flushFrames(80);
    expect(onMatchesChange).toHaveBeenCalledWith(
      [expect.objectContaining({ turnIndex: 1, nodeIndex: 1 })],
      0,
    );
  });

  it('seeded open starts on the jump target match, not match 0', async () => {
    const onMatchesChange = vi.fn();
    const proj = projection();
    // 命中词出现在第 1 轮与第 3 轮；跳转目标是第 3 轮（不是首个命中、也不在底部之外）
    proj.turns[0].nodes[0].content = 'first marker message';
    proj.turns[2].nodes[0].content = 'last marker message';
    render(
      <ChatSearchBar
        visible
        seedQuery="marker"
        seedMatch={{ turnIndex: 2, nodeIndex: 0, turnId: 'turn-3', nodeId: 'm3', offset: 5 }}
        projection={proj}
        onClose={() => {}}
        onMatchesChange={onMatchesChange}
        onActiveMatchChange={() => {}}
      />,
    );
    await flushFrames(80);
    const calls = onMatchesChange.mock.calls.filter(([m]) => m.length > 0);
    expect(calls.length).toBeGreaterThan(0);
    for (const [matches, activeIndex] of calls) {
      expect(matches.length).toBeGreaterThanOrEqual(3);
      expect(matches[activeIndex]).toMatchObject({ turnIndex: 2 });
    }
  });

  it('pushes matches when the user types, and clears them when the user empties the query', async () => {
    const onMatchesChange = vi.fn();
    renderBar(onMatchesChange, projection());
    const input = document.querySelector('input') as HTMLInputElement;
    expect(input).not.toBeNull();

    // React 受控输入需要 native setter 驱动
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    nativeSetter?.call(input, 'target');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushFrames(50);
    expect(onMatchesChange).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ turnIndex: 1 })]),
      0,
    );

    // 清空输入 → 用户清空 → 回推空
    nativeSetter?.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await flushFrames(50);
    expect(onMatchesChange).toHaveBeenCalledWith([], 0);
  });
});

describe('TurnBasedTraceView — search-match scroll settlement (r3 ②)', () => {
  it('keeps the in-flight settlement when the match list is rewritten with the same active location', async () => {
    const m = { turnIndex: 1, nodeIndex: 0, turnId: 'turn-2', nodeId: 'm2', offset: 0 };
    const view = render(
      <TurnBasedTraceView projection={projection()} searchMatches={[m]} activeMatchIndex={0} />,
    );
    const turnEl = document.querySelector('[data-trace-turn-id="turn-2"]') as HTMLElement;
    turnEl.getBoundingClientRect = () => ({
      top: 0, bottom: 100, left: 0, right: 500, width: 500, height: 100, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const scroller = document.querySelector('[data-testid="virtuoso-scroller"]') as HTMLElement;
    scroller.getBoundingClientRect = () => ({
      top: 0, bottom: 600, left: 0, right: 500, width: 500, height: 600, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    await flushFrames(40);
    // 搜索栏带词打开后的回写：新数组、同一激活位置
    const proj = projection();
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[{ ...m }, { turnIndex: 2, nodeIndex: 0, turnId: 'turn-3', nodeId: 'm3', offset: 0 }]} activeMatchIndex={0} />,
    );
    const before = scrollToIndexMock.mock.calls.length;
    await flushFrames(120);
    expect(scrollToIndexMock.mock.calls.length).toBeGreaterThan(before);
    for (const call of scrollToIndexMock.mock.calls) {
      expect(call[0]).toMatchObject({ index: 1 });
    }
  });

  it('re-issues scrollToIndex across frames until the target settles (not a one-shot)', async () => {
    render(
      <TurnBasedTraceView
        projection={projection()}
        searchMatches={[{ turnIndex: 1, nodeIndex: 0, turnId: 'turn-2', nodeId: 'm2', offset: 0 }]}
        activeMatchIndex={0}
      />,
    );
    // jsdom 里 rect 全 0：spanning 判据会立即成立——把目标轮元素改成
    // 「不居中也不铺满」的形状，settlement 必须跨帧持续重发。
    const turnEl = document.querySelector('[data-trace-turn-id="turn-2"]') as HTMLElement;
    expect(turnEl).not.toBeNull();
    turnEl.getBoundingClientRect = () => ({
      top: 0, bottom: 100, left: 0, right: 500, width: 500, height: 100, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const scroller = document.querySelector('[data-testid="virtuoso-scroller"]') as HTMLElement;
    scroller.getBoundingClientRect = () => ({
      top: 0, bottom: 600, left: 0, right: 500, width: 500, height: 600, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);

    await flushFrames(120);
    expect(scrollToIndexMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    for (const call of scrollToIndexMock.mock.calls) {
      expect(call[0]).toMatchObject({ index: 1, align: 'center', behavior: 'auto' });
    }
  });
});

// ============================================================================
// N-FIX-SEARCH-CLEAR-KEEPS-SETTLEMENT-PULLING：清空/关闭搜索时，在途命中滚动
// settlement 必须被取消（否则 90 帧窗口内用户移开视会被拉回命中轮）；
// 但滚动槽已被其他程序滚动（跳底 settlement）占有时不得误伤。
// ============================================================================
describe('TurnBasedTraceView — clearing search cancels the in-flight hit-scroll settlement', () => {
  // jsdom 里 rect 全 0：spanning 判据会立即成立（settlement 一帧就结束）——
  // 把目标轮元素改成「不居中也不铺满」的形状，settlement 必须跨帧持续重发。
  function setupNonCenteredRects(): HTMLElement {
    const turnEl = document.querySelector('[data-trace-turn-id="turn-2"]') as HTMLElement;
    expect(turnEl).not.toBeNull();
    turnEl.getBoundingClientRect = () => ({
      top: 0, bottom: 100, left: 0, right: 500, width: 500, height: 100, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    const scroller = document.querySelector('[data-testid="virtuoso-scroller"]') as HTMLElement;
    scroller.getBoundingClientRect = () => ({
      top: 0, bottom: 600, left: 0, right: 500, width: 500, height: 600, x: 0, y: 0, toJSON: () => ({}),
    } as DOMRect);
    return scroller;
  }

  it('stops the in-flight settlement when the match list is cleared (no further scrollToIndex / scrollTo)', async () => {
    const m = { turnIndex: 1, nodeIndex: 0, turnId: 'turn-2', nodeId: 'm2', offset: 0 };
    const view = render(
      <TurnBasedTraceView projection={projection()} searchMatches={[m]} activeMatchIndex={0} />,
    );
    const scroller = setupNonCenteredRects();
    // 记录 scroller.scrollTo（jsdom 未实现该 API，装桩计数）——清空后不得再有任何程序滚动
    const scrollToCalls: unknown[][] = [];
    (scroller as HTMLElement & { scrollTo: (...args: unknown[]) => void }).scrollTo = (...args: unknown[]) => {
      scrollToCalls.push(args);
    };
    await flushFrames(40);
    expect(scrollToIndexMock.mock.calls.length).toBeGreaterThan(0);

    view.rerender(
      <TurnBasedTraceView projection={projection()} searchMatches={[]} activeMatchIndex={0} />,
    );
    const indexCallsAtClear = scrollToIndexMock.mock.calls.length;
    const scrollToCallsAtClear = scrollToCalls.length;
    await flushFrames(120);
    expect(scrollToIndexMock.mock.calls.length).toBe(indexCallsAtClear);
    expect(scrollToCalls.length).toBe(scrollToCallsAtClear);
  });

  it('does not cancel a jump-to-bottom settlement that owns the scroll slot when the match list is cleared', async () => {
    const m = { turnIndex: 1, nodeIndex: 0, turnId: 'turn-2', nodeId: 'm2', offset: 0 };
    const view = render(
      <TurnBasedTraceView projection={projection()} searchMatches={[m]} activeMatchIndex={0} />,
    );
    const scroller = setupNonCenteredRects();
    // startBottomSettlement 每帧的落底动作 = scroller.scrollTop = scroller.scrollHeight
    // （useSessionEntryScroll.ts settleBottom）——用 setter 拦截记录每次写入。
    const scrollTopWrites: number[] = [];
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => 0,
      set: (value: number) => { scrollTopWrites.push(value); },
    });
    await flushFrames(40);
    expect(scrollToIndexMock.mock.calls.length).toBeGreaterThan(0);

    // 触发跳底路径：改 userSendAt → handleJumpToBottom 先取消命中 settlement、占据滚动槽
    view.rerender(
      <TurnBasedTraceView projection={projection()} searchMatches={[m]} activeMatchIndex={0} userSendAt={now} />,
    );
    await flushFrames(40);
    expect(scrollToIndexMock.mock.calls.some(([call]) => (call as { align?: string }).align === 'end')).toBe(true);
    expect(scrollTopWrites.length).toBeGreaterThan(0);

    // 清空搜索：跳底 settlement 继续每帧写 scrollTop，命中滚动不得复活
    const writesAtClear = scrollTopWrites.length;
    const indexCallsAtClear = scrollToIndexMock.mock.calls.length;
    view.rerender(
      <TurnBasedTraceView projection={projection()} searchMatches={[]} activeMatchIndex={0} userSendAt={now} />,
    );
    await flushFrames(120);
    expect(scrollTopWrites.length).toBeGreaterThan(writesAtClear);
    expect(scrollToIndexMock.mock.calls.length).toBe(indexCallsAtClear);
  });
});

// ============================================================================
// PR#4136 ai-review I1：前插更早的轮次后下标整体后移。两轮工具输出在同一 nodeIndex、
// 同一 offset 都有命中时，按下标认命中会把激活命中改指到另一轮（activeKey 不变不重滚），
// 用户正看着的卡收起、视口外另一张卡展开。命中、滚动键、卡片揭示、轮高亮都要按稳定身份走。
// ============================================================================
describe('ChatSearchBar → TurnBasedTraceView — active hit survives a prepend that shifts indices', () => {
  const TOKEN = 'ZK-4471-QUARTZ';
  const RESULT = Array.from({ length: 10 }, (_, i) => (i === 7 ? `Line 8: Supplier code: ${TOKEN}` : `Line ${i + 1}: vendor field`)).join('\n');
  const readTurn = (key: 'a' | 'b', turnNumber: number): TraceProjection['turns'][number] => ({
    turnNumber,
    turnId: `turn-${key}`,
    nodes: [
      { id: `user-${key}`, messageId: `user-${key}`, type: 'user', content: `Read vendor notes ${key}`, timestamp: now + turnNumber },
      {
        id: `assistant-${key}-tc-call-${key}`,
        messageId: `assistant-${key}`,
        type: 'tool_call',
        content: '',
        timestamp: now + turnNumber + 1,
        toolCall: { id: `call-${key}`, name: 'Read', args: { file_path: `vendor_${key}.txt` }, success: true, result: RESULT },
      },
    ],
    status: 'completed',
    startTime: now + turnNumber,
    endTime: now + turnNumber + 1,
  });
  const older: TraceProjection['turns'][number] = {
    turnNumber: 1,
    turnId: 'turn-older',
    nodes: [{ id: 'user-older', messageId: 'user-older', type: 'user', content: 'An earlier question', timestamp: now }],
    status: 'completed',
    startTime: now,
    endTime: now,
  };
  const loaded: TraceProjection = { sessionId: 'session-prepend', turns: [readTurn('a', 2), readTurn('b', 3)], activeTurnIndex: -1 };
  const withOlder: TraceProjection = { ...loaded, turns: [older, readTurn('a', 2), readTurn('b', 3)] };

  it('keeps B active by turnId, keeps B revealed and A collapsed, and never retargets the scroll to A', async () => {
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;
    let latest: { matches: SearchMatch[]; activeIdx: number } = { matches: [], activeIdx: 0 };
    function Harness({ proj }: { proj: TraceProjection }) {
      const [matches, setMatches] = React.useState<SearchMatch[]>([]);
      const [activeIdx, setActiveIdx] = React.useState(0);
      latest = { matches, activeIdx };
      const handleMatches = React.useCallback((next: SearchMatch[], idx: number) => {
        setMatches(next);
        setActiveIdx(idx);
      }, []);
      return (
        <>
          <ChatSearchBar visible seedQuery={TOKEN} projection={proj} onClose={() => {}} onMatchesChange={handleMatches} onActiveMatchChange={setActiveIdx} />
          <TurnBasedTraceView projection={proj} searchMatches={matches} activeMatchIndex={activeIdx} />
        </>
      );
    }
    const readRow = (key: 'a' | 'b') => document.querySelector(`[data-trace-turn-id="turn-${key}"] [data-testid="tool-call-row-Read"]`);

    const view = render(<Harness proj={loaded} />);
    await flushFrames(80);
    expect(screen.getByText('1/2')).toBeTruthy();
    fireEvent.keyDown(screen.getByDisplayValue(TOKEN), { key: 'Enter' });
    await flushFrames(80);
    expect(screen.getByText('2/2')).toBeTruthy();
    expect(readRow('b')?.getAttribute('aria-expanded')).toBe('true');
    expect(readRow('a')?.getAttribute('aria-expanded') ?? 'false').toBe('false');

    // 记下前插这一刻起 DOM 上出现过的揭示目标与轮高亮（含重扫之前的那一次渲染）
    const revealedSeen = new Set<string>();
    const tintedSeen = new Set<string>();
    const note = (el: Element) => {
      const id = el.getAttribute('data-search-reveal-tool-id');
      if (id) revealedSeen.add(id);
      el.querySelectorAll('[data-search-reveal-tool-id]').forEach((child) => revealedSeen.add(child.getAttribute('data-search-reveal-tool-id') ?? ''));
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'childList') record.addedNodes.forEach((node) => { if (node instanceof Element) note(node); });
        if (record.type === 'attributes' && record.target instanceof Element) {
          if (record.attributeName === 'data-search-reveal-tool-id') {
            if (record.oldValue) revealedSeen.add(record.oldValue);
            note(record.target);
          }
          if (record.attributeName === 'class') {
            const turnId = record.target.closest('[data-trace-turn-id]')?.getAttribute('data-trace-turn-id');
            const tinted = (record.oldValue ?? '').includes('bg-amber-500/5') || record.target.classList.contains('bg-amber-500/5');
            if (turnId && tinted && record.target.classList.contains('group/turncard')) tintedSeen.add(turnId);
          }
        }
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-search-reveal-tool-id', 'class'] });
    const indexCallsBefore = scrollToIndexMock.mock.calls.length;
    const intoViewCallsBefore = scrollIntoViewSpy.mock.calls.length;

    view.rerender(<Harness proj={withOlder} />);
    await flushFrames(120);
    observer.takeRecords();
    observer.disconnect();

    // 前插后的任何一次渲染都没有把 A 的卡揭示出来、也没有把 A 那一轮染成激活色
    expect([...revealedSeen].filter((id) => id !== 'call-b')).toEqual([]);
    expect([...tintedSeen].filter((id) => id !== 'turn-b')).toEqual([]);
    // 激活命中仍是 B（按 turnId，也按当前投影里的位置核一遍）
    const active = latest.matches[latest.activeIdx];
    expect(active.turnId).toBe('turn-b');
    expect(withOlder.turns[active.turnIndex].turnId).toBe('turn-b');
    expect(screen.getByText('2/2')).toBeTruthy();
    // B 的卡仍展开并被揭示，A 的卡仍收起
    expect(readRow('b')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-search-reveal-tool-id]')?.getAttribute('data-search-reveal-tool-id')).toBe('call-b');
    expect(readRow('a')?.getAttribute('aria-expanded') ?? 'false').toBe('false');
    // 滚动目标没有换到 A：搜索落点驱动的滚动（居中 scrollToIndex / scrollIntoView）前插后只能指向 B（新下标 2 / B 卡内的 mark）。
    // align:'start' 那一次是历史前插的视口锚点恢复（保持前插前看到的那一轮不动），与搜索无关；jsdom 矩形全 0 时它锚在首个渲染的轮上。
    const centredAfter = scrollToIndexMock.mock.calls.slice(indexCallsBefore).map(([call]) => call as { index: number; align?: string }).filter((call) => call.align === 'center');
    expect(centredAfter.filter((call) => call.index !== 2)).toEqual([]);
    for (const instance of scrollIntoViewSpy.mock.instances.slice(intoViewCallsBefore)) {
      expect((instance as Element).closest('[data-trace-turn-id]')?.getAttribute('data-trace-turn-id')).toBe('turn-b');
    }
  });
});
