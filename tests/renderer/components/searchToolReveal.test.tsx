// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import type { SearchMatch } from '../../../src/renderer/components/features/chat/ChatSearchBar';

vi.mock('../../../src/renderer/services/ipcService', () => {
  const instance = { invoke: vi.fn() };
  return { ipcService: instance, default: instance };
});

const scrollToIndexMock = vi.hoisted(() => vi.fn());
vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    Virtuoso: ReactModule.forwardRef(function MockVirtuoso(props: Record<string, any>, ref) {
      ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex: scrollToIndexMock }));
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
        status: 'success',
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
        status: 'success',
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
