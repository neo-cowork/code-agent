// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import type { SearchMatch } from '../../../src/renderer/components/features/chat/ChatSearchBar';

vi.mock('../../../src/renderer/services/ipcService', () => {
  const instance = { invoke: vi.fn() };
  return { ipcService: instance, default: instance };
});

const scrollToIndexMock = vi.hoisted(() => vi.fn());
// 最近一次传给 Virtuoso 的 props：入场 range 回报（rangeChanged）与 followOutput 要从这里取。
const virtuosoProps = vi.hoisted(() => ({ current: {} as Record<string, any> }));
vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    Virtuoso: ReactModule.forwardRef(function MockVirtuoso(props: Record<string, any>, ref) {
      virtuosoProps.current = props;
      ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex: scrollToIndexMock, autoscrollToBottom: vi.fn() }));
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
import { findSearchMatchForPendingJump } from '../../../src/renderer/utils/sessionSearchJump';

const TOKEN = 'ZK-4471-QUARTZ';
const TEN_LINE_VENDOR_NOTES = [
  'Line 1: Vendor onboarding sheet',
  'Line 2: Region APAC',
  'Line 3: Contact desk@example.com',
  'Line 4: Payment terms Net 30',
  'Line 5: Packaging standard box',
  'Line 6: Inspection level A',
  'Line 7: Warehouse dock 4',
  `Line 8: Supplier code: ${TOKEN}`,
  'Line 9: Delivery deadline: 2026-12-15',
  'Line 10: End of notes',
].join('\n');

const now = 1_000;

function makeProjection(options?: { includeSecondTool?: boolean; includeSecondHit?: boolean }): TraceProjection {
  const turn1Nodes: TraceProjection['turns'][number]['nodes'] = [
    { id: 'u1', messageId: 'u1', type: 'user', content: 'Read vendor_notes.txt and tell me only the delivery deadline', timestamp: now },
    {
      id: 't-read',
      messageId: 'a1',
      type: 'tool_call',
      content: '',
      timestamp: now + 1,
      toolCall: {
        id: 'call-read-1',
        name: 'Read',
        args: { file_path: 'vendor_notes.txt' },
        success: true,
        result: TEN_LINE_VENDOR_NOTES,
      },
    },
  ];
  if (options?.includeSecondTool) {
    turn1Nodes.push({
      id: 't-grep',
      messageId: 'a1',
      type: 'tool_call',
      content: '',
      timestamp: now + 2,
      toolCall: {
        id: 'call-grep-2',
        name: 'Grep',
        args: { pattern: 'deadline' },
        success: true,
        result: 'vendor_notes.txt:9:Delivery deadline: 2026-12-15',
      },
    });
  }
  turn1Nodes.push({
    id: 'a1-text',
    messageId: 'a1',
    type: 'assistant_text',
    content: 'The delivery deadline is 2026-12-15.',
    timestamp: now + 3,
  });

  const turns: TraceProjection['turns'] = [
    {
      turnNumber: 1,
      turnId: 'turn-1',
      nodes: turn1Nodes,
      status: 'completed',
      startTime: now,
      endTime: now + 3,
    },
  ];

  if (options?.includeSecondHit) {
    turns.push({
      turnNumber: 2,
      turnId: 'turn-2',
      nodes: [
        { id: 'u2', messageId: 'u2', type: 'user', content: `Follow-up mentioning ${TOKEN}`, timestamp: now + 10 },
        { id: 'a2', messageId: 'a2', type: 'assistant_text', content: 'Noted.', timestamp: now + 11 },
      ],
      status: 'completed',
      startTime: now + 10,
      endTime: now + 11,
    });
  }

  return {
    sessionId: 'session-tool-reveal',
    turns,
    activeTurnIndex: -1,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe('Search hit inside tool output — TurnBasedTraceView → ToolStepGroup → ToolCallDisplay → ToolDetails', () => {
  it('expands the Read card, uncovers line 8 past the 5-line cap, marks the token, and scrolls the mark into view on a pending-jump match', async () => {
    const scrollIntoViewSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewSpy;

    const proj = makeProjection();
    const match = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      messageId: 'tool-row-id-not-in-projection',
      query: TOKEN.toLowerCase(),
      createdAt: now + 20,
    });
    expect(match).not.toBeNull();
    expect(match!.length).toBe(TOKEN.length);

    render(
      <TurnBasedTraceView
        projection={proj}
        searchMatches={[match!]}
        activeMatchIndex={0}
      />,
    );

    const readRow = document.querySelector('[data-testid="tool-call-row-Read"]') as HTMLElement | null;
    expect(readRow).not.toBeNull();
    expect(readRow?.getAttribute('aria-expanded')).toBe('true');

    const mark = document.querySelector('mark[data-search-hit]') as HTMLElement | null;
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe(TOKEN);

    await waitFor(() => {
      expect(scrollIntoViewSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
    });
    expect(scrollIntoViewSpy.mock.instances[0]).toBe(mark);
  });

  it('expands the Read card and marks the token for an in-session ChatSearchBar match', async () => {
    const proj = makeProjection();
    function Harness() {
      const [matches, setMatches] = React.useState<SearchMatch[]>([]);
      const [activeIdx, setActiveIdx] = React.useState(0);
      const handleMatches = React.useCallback((next: SearchMatch[], idx: number) => {
        setMatches(next);
        setActiveIdx(idx);
      }, []);
      return (
        <>
          <ChatSearchBar
            visible
            seedQuery={TOKEN.toLowerCase()}
            projection={proj}
            onClose={() => {}}
            onMatchesChange={handleMatches}
            onActiveMatchChange={setActiveIdx}
          />
          <TurnBasedTraceView
            projection={proj}
            searchMatches={matches}
            activeMatchIndex={activeIdx}
          />
        </>
      );
    }

    render(<Harness />);

    await waitFor(() => {
      const readRow = document.querySelector('[data-testid="tool-call-row-Read"]');
      expect(readRow?.getAttribute('aria-expanded')).toBe('true');
      const mark = document.querySelector('mark[data-search-hit]');
      expect(mark?.textContent).toBe(TOKEN);
    });
  });

  it('folds the auto-expanded card back on moving to the next match and on clearing, while keeping a hand-opened card open', () => {
    const proj = makeProjection({ includeSecondTool: true, includeSecondHit: true });
    const toolMatch = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      turnNumber: 1,
      query: TOKEN,
      createdAt: now + 20,
    })!;
    const turn2Match = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      turnNumber: 2,
      query: TOKEN,
      createdAt: now + 21,
    })!;

    const view = render(
      <TurnBasedTraceView projection={proj} searchMatches={[]} activeMatchIndex={0} />,
    );

    // User opens turn 1's work section (if folded) and opens the tool group, then hand-opens Grep.
    const turnToggle = document.querySelector('[data-trace-turn-id="turn-1"] button[aria-expanded="false"]') as HTMLButtonElement | null;
    if (turnToggle) fireEvent.click(turnToggle);
    const groupToggle = document.querySelector('[data-testid="tool-group-head-label"]')?.closest('button') as HTMLButtonElement | null;
    if (groupToggle && groupToggle.getAttribute('aria-expanded') === 'false') {
      fireEvent.click(groupToggle);
    }

    const grepRow = document.querySelector('[data-testid="tool-call-row-Grep"]') as HTMLElement;
    const readRow = document.querySelector('[data-testid="tool-call-row-Read"]') as HTMLElement;
    expect(readRow.getAttribute('aria-expanded')).toBe('false');
    expect(grepRow.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(grepRow);
    expect(grepRow.getAttribute('aria-expanded')).toBe('true');

    // Activate hit 0 (Read tool output)
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[toolMatch, turn2Match]} activeMatchIndex={0} />,
    );
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[data-testid="tool-call-row-Grep"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('mark[data-search-hit]')?.textContent).toBe(TOKEN);

    // Move to next hit (turn 2 text) → Read folds back, Grep stays open
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[toolMatch, turn2Match]} activeMatchIndex={1} />,
    );
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-testid="tool-call-row-Grep"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('mark[data-search-hit]')).toBeNull();

    // Clear search → Read stays folded, Grep stays open
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[]} activeMatchIndex={0} />,
    );
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-testid="tool-call-row-Grep"]')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('folds a revealed card on header click until the reveal target changes, and collapses the auto-opened group when search clears', () => {
    const proj = makeProjection({ includeSecondHit: true });
    const toolMatch = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      turnNumber: 1,
      query: TOKEN,
      createdAt: now + 20,
    })!;
    const turn2Match = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      turnNumber: 2,
      query: TOKEN,
      createdAt: now + 21,
    })!;

    const view = render(
      <TurnBasedTraceView projection={proj} searchMatches={[toolMatch, turn2Match]} activeMatchIndex={0} />,
    );
    const readRow = document.querySelector('[data-testid="tool-call-row-Read"]') as HTMLElement;
    expect(readRow.getAttribute('aria-expanded')).toBe('true');

    // Clicking the revealed card's header folds it
    fireEvent.click(readRow);
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('false');

    // Moving away and back re-reveals it
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[toolMatch, turn2Match]} activeMatchIndex={1} />,
    );
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[toolMatch, turn2Match]} activeMatchIndex={0} />,
    );
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('true');

    // Clearing search folds the auto-expanded tool group back (user never opened it)
    view.rerender(
      <TurnBasedTraceView projection={proj} searchMatches={[]} activeMatchIndex={0} />,
    );
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')).toBeNull();
  });

  it('does not auto-collapse a revealed card after 500ms', async () => {
    const proj = makeProjection();
    const match = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      turnNumber: 1,
      query: TOKEN,
      createdAt: now + 20,
    })!;
    render(
      <TurnBasedTraceView projection={proj} searchMatches={[match]} activeMatchIndex={0} />,
    );
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('true');
    await new Promise((resolve) => setTimeout(resolve, 650));
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('mark[data-search-hit]')?.textContent).toBe(TOKEN);
  });
});

// ============================================================================
// 侧栏命中跳转进会话的落点（真跑：命中卡已展开、mark 已居中，随后入场落底 / Virtuoso
// 变高自动落底把它推出视口；水合重建投影又把激活命中从被点的那条换成会话第一处）。
// ============================================================================
function rect(top: number, bottom: number): DOMRect {
  return { x: 0, y: top, top, bottom, left: 0, right: 500, width: 500, height: bottom - top, toJSON: () => ({}) } as DOMRect;
}

describe('Search hit landing on session entry — ChatSearchBar → TurnBasedTraceView', () => {
  it('keeps the clicked sidebar hit when hydration rebuilds the projection with the same turns', async () => {
    const proj = makeProjection({ includeSecondHit: true });
    const seed = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      messageId: 'u2',
      query: TOKEN,
      createdAt: now + 20,
    })!;
    expect(seed).toMatchObject({ turnIndex: 1, nodeIndex: 0 });
    function Harness({ projection }: { projection: TraceProjection }) {
      const [matches, setMatches] = React.useState<SearchMatch[]>([seed]);
      const [activeIdx, setActiveIdx] = React.useState(0);
      const handleMatches = React.useCallback((next: SearchMatch[], idx: number) => {
        setMatches(next);
        setActiveIdx(idx);
      }, []);
      return (
        <>
          <ChatSearchBar
            visible
            seedQuery={TOKEN}
            seedMatch={seed}
            projection={projection}
            onClose={() => {}}
            onMatchesChange={handleMatches}
            onActiveMatchChange={setActiveIdx}
          />
          <TurnBasedTraceView projection={projection} searchMatches={matches} activeMatchIndex={activeIdx} />
        </>
      );
    }
    const view = render(<Harness projection={proj} />);
    await waitFor(() => expect(screen.getByText('2/2')).toBeTruthy());

    // 水合把同一批轮次重建成新引用（真跑里激活下标 1 → 0）
    view.rerender(<Harness projection={structuredClone(proj)} />);
    view.rerender(<Harness projection={structuredClone(proj)} />);
    await waitFor(() => expect(screen.getByText('2/2')).toBeTruthy());
    expect(screen.queryByText('1/2')).toBeNull();
    // 激活命中仍是第 2 轮的提示词：第 1 轮的 Read 卡不被揭示
    expect(document.querySelector('mark[data-search-hit]')).toBeNull();
  });

  it('keeps the active hit on the same tool card when older turns are prepended and indices shift (PR#4136 I1)', async () => {
    const readTurn = (n: number): TraceProjection['turns'][number] => ({
      turnNumber: n,
      turnId: `turn-${n}`,
      nodes: [
        { id: `u${n}`, messageId: `u${n}`, type: 'user', content: `Read vendor notes copy ${n}`, timestamp: now + n * 10 },
        {
          id: `t-read-${n}`,
          messageId: `a${n}`,
          type: 'tool_call',
          content: '',
          timestamp: now + n * 10 + 1,
          toolCall: { id: `call-read-${n}`, name: 'Read', args: { file_path: `vendor_notes_${n}.txt` }, success: true, result: TEN_LINE_VENDOR_NOTES },
        },
      ],
      status: 'completed',
      startTime: now + n * 10,
      endTime: now + n * 10 + 1,
    });
    const older: TraceProjection['turns'][number] = {
      turnNumber: 1,
      turnId: 'turn-1',
      nodes: [{ id: 'u1', messageId: 'u1', type: 'user', content: 'An earlier question', timestamp: now }],
      status: 'completed',
      startTime: now,
      endTime: now,
    };
    const loaded: TraceProjection = { sessionId: 'session-prepend', turns: [readTurn(2), readTurn(3)], activeTurnIndex: -1 };
    const withOlder: TraceProjection = { ...loaded, turns: [older, readTurn(2), readTurn(3)] };
    const revealedToolId = () => document.querySelector('[data-search-reveal-tool-id]')?.getAttribute('data-search-reveal-tool-id');
    function Harness({ projection }: { projection: TraceProjection }) {
      const [matches, setMatches] = React.useState<SearchMatch[]>([]);
      const [activeIdx, setActiveIdx] = React.useState(0);
      const handleMatches = React.useCallback((next: SearchMatch[], idx: number) => {
        setMatches(next);
        setActiveIdx(idx);
      }, []);
      return (
        <>
          <ChatSearchBar
            visible
            seedQuery={TOKEN}
            projection={projection}
            onClose={() => {}}
            onMatchesChange={handleMatches}
            onActiveMatchChange={setActiveIdx}
          />
          <TurnBasedTraceView projection={projection} searchMatches={matches} activeMatchIndex={activeIdx} />
        </>
      );
    }
    const view = render(<Harness projection={loaded} />);
    await waitFor(() => expect(screen.getByText('1/2')).toBeTruthy());
    fireEvent.keyDown(screen.getByDisplayValue(TOKEN), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('2/2')).toBeTruthy());
    expect(revealedToolId()).toBe('call-read-3');

    // 向上加载更早的一轮：旧下标（第 1 轮、节点 1、同一偏移）现在落在 call-read-2 那一轮，那里同样有命中
    view.rerender(<Harness projection={withOlder} />);
    await waitFor(() => expect(revealedToolId()).toBe('call-read-3'));
    expect(screen.getByText('2/2')).toBeTruthy();
    expect(document.querySelectorAll('[data-search-reveal-tool-id]')).toHaveLength(1);
  });

  it('does not land at the bottom on session entry while a hit is active, and Virtuoso does not follow output', async () => {
    const proj = makeProjection({ includeSecondHit: true });
    const match = findSearchMatchForPendingJump(proj, {
      sessionId: proj.sessionId,
      turnNumber: 1,
      query: TOKEN,
      createdAt: now + 20,
    })!;
    render(<TurnBasedTraceView projection={proj} searchMatches={[match]} activeMatchIndex={0} />);
    expect(virtuosoProps.current.followOutput).toBe(false);

    // 入场的首个 range 回报（真跑里它晚于命中落定到达）
    act(() => {
      virtuosoProps.current.rangeChanged({ startIndex: 1_000_000, endIndex: 1_000_001 });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });

    expect(scrollToIndexMock).not.toHaveBeenCalledWith(expect.objectContaining({ align: 'end' }));
    expect(document.querySelector('[data-testid="tool-call-row-Read"]')?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('mark[data-search-hit]')?.textContent).toBe(TOKEN);
  });

  it('control: the same entry without a hit still lands at the bottom and keeps following output', async () => {
    const proj = makeProjection({ includeSecondHit: true });
    render(<TurnBasedTraceView projection={proj} searchMatches={[]} activeMatchIndex={0} />);
    expect(typeof virtuosoProps.current.followOutput).toBe('function');
    act(() => {
      virtuosoProps.current.rangeChanged({ startIndex: 1_000_000, endIndex: 1_000_001 });
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 80)); });
    expect(scrollToIndexMock).toHaveBeenCalledWith({ index: 1, align: 'end', behavior: 'auto' });
  });

  describe('settlement on the revealed mark (stubbed frames)', () => {
    let animationFrames: Map<number, FrameRequestCallback>;
    let nextFrameId: number;
    function runFrames(count: number): void {
      for (let i = 0; i < count; i += 1) {
        const callbacks = [...animationFrames.values()];
        animationFrames.clear();
        callbacks.forEach((callback) => callback(performance.now()));
      }
    }
    beforeEach(() => {
      animationFrames = new Map();
      nextFrameId = 1;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        const id = nextFrameId++;
        animationFrames.set(id, callback);
        return id;
      });
      vi.stubGlobal('cancelAnimationFrame', (id: number) => { animationFrames.delete(id); });
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('does not settle on the first centred frame: a late list jump in the mount window is re-centred on the mark', () => {
      const scrollIntoViewSpy = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoViewSpy;
      const proj = makeProjection();
      const match = findSearchMatchForPendingJump(proj, {
        sessionId: proj.sessionId,
        turnNumber: 1,
        query: TOKEN,
        createdAt: now + 20,
      })!;
      render(<TurnBasedTraceView projection={proj} searchMatches={[match]} activeMatchIndex={0} />);
      const scroller = document.querySelector('[data-testid="virtuoso-scroller"]') as HTMLElement;
      const mark = document.querySelector('mark[data-search-hit]') as HTMLElement;
      expect(mark.textContent).toBe(TOKEN);
      let markTop = 290;
      scroller.getBoundingClientRect = () => rect(0, 600);
      mark.getBoundingClientRect = () => rect(markTop, markTop + 14);

      // 居中且静止的几帧：settlement 仍在等（真跑里 Virtuoso 在这之后才把列表滚到底）
      act(() => runFrames(3));
      const callsWhileCentred = scrollIntoViewSpy.mock.calls.length;
      markTop = -400;
      act(() => runFrames(1));
      expect(scrollIntoViewSpy.mock.calls.length).toBeGreaterThan(callsWhileCentred);
      expect(scrollIntoViewSpy.mock.instances.at(-1)).toBe(mark);
      expect(scrollIntoViewSpy).toHaveBeenLastCalledWith({ block: 'center', behavior: 'auto' });

      // 回到居中后静止足够帧才收工，之后不再滚动
      markTop = 290;
      act(() => runFrames(12));
      const callsAfterSettled = scrollIntoViewSpy.mock.calls.length;
      act(() => runFrames(12));
      expect(scrollIntoViewSpy.mock.calls.length).toBe(callsAfterSettled);
    });
  });
});
