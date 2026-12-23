// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SurfaceSessionStateV1 } from '../../../src/shared/contract/surfaceExecution';
import { surfaceEvent, surfaceSession } from '../components/surfaceExecution/fixtures';

const snapshotOf = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/surfaceExecutionClient', () => ({ getSurfaceExecutionSnapshot: snapshotOf }));

import {
  SurfaceExecutionRunStatus,
  useSurfaceExecutionRunSession,
} from '../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionRunStatus';
import { useSurfaceExecutionEffects } from '../../../src/renderer/hooks/agent/effects/useSurfaceExecutionEffects';
import { useSurfaceExecutionStore } from '../../../src/renderer/stores/surfaceExecutionStore';

// The real event filter, effect, store and sidebar status. The host answers with what it has now.
const listeners = new Set<(event: unknown) => void>();
const host: Record<string, { state: SurfaceSessionStateV1; at: number }> = {};
const session = (conversationId: string) => surfaceSession({
  id: conversationId, conversationId, surface: 'computer', state: host[conversationId].state, updatedAt: host[conversationId].at,
});

const deliver = async (conversationId: string, seq: number, type: string) => {
  const data = type === 'surface_execution' ? surfaceEvent(session(conversationId).scope, { surface: 'computer' }) : null;
  await act(async () => {
    listeners.forEach((listener) => listener({ type, data, sessionId: conversationId, seq, streamEpoch: 'http:1' }));
    await vi.advanceTimersByTimeAsync(100);
  });
};

function Row({ id }: { id: string }) {
  const running = useSurfaceExecutionRunSession(id);
  return <div data-testid={id}>{running && <SurfaceExecutionRunStatus session={running} />}</div>;
}
function Sidebar() {
  useSurfaceExecutionEffects(null);
  return <><Row id="stopped" /><Row id="working" /></>;
}
const state = (id: string) => screen.getByTestId(id).querySelector('[data-state]')?.getAttribute('data-state') ?? null;

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  useSurfaceExecutionStore.getState().reset();
  snapshotOf.mockImplementation(async (conversationId: string) => (
    { version: 1, conversationId, sessions: [session(conversationId)], updatedAt: host[conversationId].at }
  ));
  vi.stubGlobal('codeAgentAPI', {
    invoke: vi.fn(),
    on: (channel: string, listener: (event: unknown) => void) => {
      if (channel === 'agent:event') listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('clears a stopped operation although later events overtook its end, and leaves the other one running', async () => {
  host.stopped = { state: 'running', at: 1 };
  host.working = { state: 'running', at: 1 };
  render(<Sidebar />);
  await deliver('stopped', 1, 'surface_execution');
  await deliver('working', 1, 'surface_execution');
  expect([state('stopped'), state('working')]).toEqual(['running', 'running']);

  host.stopped = { state: 'completed', at: 2 };
  await deliver('stopped', 3, 'tool_progress');
  await deliver('stopped', 2, 'surface_execution');
  expect([state('stopped'), state('working')]).toEqual([null, 'running']);
});
