// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarSessionList } from '../../../src/renderer/components/features/sidebar/SidebarSessionList';

vi.mock('../../../src/renderer/stores/sessionListPagination', () => ({
  useSessionListLoadStore: () => ({ settled: true, loading: false, error: false }),
}));

const originalAnimations = Object.getOwnPropertyDescriptor(Element.prototype, 'getAnimations');
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
const scroll = vi.fn();
let rowTop: number;

beforeEach(() => {
  rowTop = 1498;
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.matches('[data-testid="sidebar-session-scroll"]')
      ? new DOMRect(0, 200, 240, 542)
      : new DOMRect(0, rowTop, 220, 32);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  scroll.mockClear();
  if (originalAnimations) Object.defineProperty(Element.prototype, 'getAnimations', originalAnimations);
  else Reflect.deleteProperty(Element.prototype, 'getAnimations');
  if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
  else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
});

function list(title?: string, currentSessionId = 'new') {
  const history = Array.from({ length: 20 }, (_, i) => ({ id: String(i), title: 'History', createdAt: 1 }));
  const sessions = title ? [...history, { id: 'new', title, createdAt: 2 }] : history;
  const props = {
    groups: [{ key: 'quick', paths: [], isUncategorized: true, sessions }],
    hasAnySessions: true, searchQuery: '', sessionStatusFilter: 'all',
    projectMetaById: {}, expandedWorkspaces: {}, collapsingWorkspaces: {}, expandedProjectDetails: {},
    sessionItemProps: {
      currentSessionId, searchQuery: '', unreadSessionIds: new Set(), pinnedSessionIds: new Set(),
      selectedSessionIds: new Set(), sessionStates: {}, sessionRuntimes: new Map(),
      backgroundSessionMap: new Map(), reviewItemsBySessionId: {}, replayEvidenceBySessionId: new Map(),
      hasNeedsInputForSession: () => false,
    },
  } as unknown as React.ComponentProps<typeof SidebarSessionList>;
  return <SidebarSessionList {...props} />;
}

describe('SidebarSessionList', () => {
  it('reveals and highlights the current row when the first message adds it below the viewport', () => {
    const { container, rerender } = render(list());
    expect(container.querySelector('[data-session-id="new"]')).toBeNull();
    rerender(list('Book club'));
    const row = container.querySelector('[data-session-id="new"]');
    expect(row?.getAttribute('aria-current')).toBe('true');
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(row);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('does not follow a rename after revealing a clipped row', () => {
    rowTop = 720;
    const { rerender } = render(list());
    rerender(list('Book club'));
    rerender(list('Attendance'));
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('leaves a fully visible row alone even after scrolling away', () => {
    rowTop = 300;
    const { rerender } = render(list());
    rerender(list('Book club'));
    rowTop = 1498;
    rerender(list('Attendance'));
    expect(scroll).not.toHaveBeenCalled();
  });

  it.each([false, true])('measures after entry unless the user scrolled (%s)', async (userScrolled) => {
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    Object.defineProperty(Element.prototype, 'getAnimations', {
      configurable: true,
      value: () => [{ animationName: 'sidebarProjectRowEnter', finished }],
    });
    rowTop = 710;
    const { rerender, getByTestId } = render(list());
    rerender(list('Book club'));
    expect(scroll).not.toHaveBeenCalled();
    rowTop += 4;
    if (userScrolled) getByTestId('sidebar-session-scroll').scrollTop = 20;
    finish();
    await finished;
    expect(scroll).toHaveBeenCalledTimes(userScrolled ? 0 : 1);
  });

  it('does not reveal an existing row on selection', () => {
    const { rerender } = render(list('Book club', '0'));
    rerender(list('Book club'));
    expect(scroll).not.toHaveBeenCalled();
  });
});
