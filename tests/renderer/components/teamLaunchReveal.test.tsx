// @vitest-environment jsdom
// The pending launch approval button must reach a card that the virtual timeline
// has not mounted, including when the timeline is remounting after a member view.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TraceProjection } from '../../../src/shared/contract/trace';
import type { SwarmLaunchRequest } from '../../../src/shared/contract/swarm';

const scrolls = vi.hoisted(() => [] as Array<{ index: number }>);
vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    // Mounts only the turn in view and starts at the end, like a long session in the real list.
    Virtuoso: ReactModule.forwardRef(function WindowedVirtuoso(props: Record<string, any>, ref) {
      const [index, setIndex] = ReactModule.useState(props.data.length - 1);
      ReactModule.useImperativeHandle(ref, () => ({
        scrollToIndex: (location: { index: number }) => { scrolls.push(location); setIndex(location.index); },
        autoscrollToBottom: () => {},
      }));
      ReactModule.useEffect(() => {
        props.rangeChanged?.({ startIndex: props.firstItemIndex + index, endIndex: props.firstItemIndex + index });
      }, [index]);
      const turn = props.data[index];
      return ReactModule.createElement('div', { 'data-testid': 'virtuoso-scroller', ref: props.scrollerRef },
        turn ? props.itemContent(props.firstItemIndex + index, turn) : null);
    }),
  };
});

import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { TurnBasedTraceView } from '../../../src/renderer/components/features/chat/TurnBasedTraceView';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';

const launch: SwarmLaunchRequest = {
  id: 'launch-1', sessionId: 'session-1', runId: 'team_' + 'a'.repeat(32), treeId: 'tree-1', status: 'pending',
  requestedAt: 1, summary: 'Check metrics.md and rules.md', agentCount: 2, dependencyCount: 1, writeAgentCount: 0,
  tasks: [{ id: 'task-a', role: 'explore', task: 'Check metrics.md', tools: [], writeAccess: false }],
};
const user = (turn: number) => ({ id: 'm' + turn, type: 'user' as const, content: 'message ' + turn, timestamp: turn });
const projection: TraceProjection = {
  sessionId: 'session-1',
  activeTurnIndex: -1,
  turns: [1, 2, 3, 4].map(turn => ({
    turnNumber: turn, turnId: 'turn-' + turn, status: 'completed' as const, startTime: turn, endTime: turn,
    nodes: turn === 1 ? [user(1), { id: 'launch-node', type: 'swarm_launch_request' as const, content: '', timestamp: 1, launchRequest: launch }] : [user(turn)],
  })),
};

// Mirrors ChatView: the member view replaces the timeline, which remounts on return.
function Chat() {
  const viewing = useMemberViewStore(state => state.viewingMemberId);
  return viewing ? <p>member view</p> : <TurnBasedTraceView projection={projection} />;
}

beforeEach(() => {
  scrolls.length = 0;
  vi.stubGlobal('codeAgentAPI', { invoke: async () => null, on: () => () => {} });
  useAppStore.setState({ language: 'en' });
  useSessionStore.setState({ currentSessionId: 'session-1' });
  useSwarmStore.setState({ launchRequests: [launch], activeRunId: launch.runId, activeTreeId: launch.treeId });
  useMemberViewStore.setState({ viewingMemberId: null, launchReveal: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const card = () => document.getElementById('team-launch-' + launch.id);

it.each([
  ['the card is scrolled out of the virtual list', null],
  ['the timeline remounts after a member view', 'member-1'],
])('scrolls to and focuses the pending launch card when %s', async (_case, member) => {
  useMemberViewStore.setState({ viewingMemberId: member });
  render(<><SessionAgentsPanel /><Chat /></>);
  expect(card()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Needs your approval/ }));
  await waitFor(() => expect(document.activeElement).toBe(card()));
  expect(scrolls).toContainEqual(expect.objectContaining({ index: 0 }));
  await waitFor(() => expect(useMemberViewStore.getState().launchReveal).toBeNull());
  await new Promise(resolve => setTimeout(resolve, 200));
  expect(card()).not.toBeNull();
  expect(document.activeElement).toBe(card());
});

it('opens a folded turn before focusing the pending launch card', async () => {
  const [first, ...rest] = projection.turns;
  const voice = { ...first.nodes[0], metadata: { voiceDispatch: { title: 'Check metrics.md' } } };
  const folded: TraceProjection = { ...projection, turns: [{ ...first, nodes: [voice, first.nodes[1]] }, ...rest] };
  render(<><SessionAgentsPanel /><TurnBasedTraceView projection={folded} /></>);
  fireEvent.click(screen.getByRole('button', { name: /Needs your approval/ }));
  await waitFor(() => expect(scrolls).toContainEqual(expect.objectContaining({ index: 0 })));
  await waitFor(() => expect(document.activeElement).toBe(card()));
  await waitFor(() => expect(useMemberViewStore.getState().launchReveal).toBeNull());
  expect(card()).not.toBeNull();
});
