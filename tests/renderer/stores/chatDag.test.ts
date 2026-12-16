// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useDAGList, useDAGStore } from '../../../src/renderer/stores/dagStore';
import type { DAGVisualizationState, TaskStatusEventData } from '../../../src/shared/contract/dagVisualization';

const store = useDAGStore.getState();
afterEach(store.clearAll);

function init(dagId: string, initializedAt: number, sessionId?: string) {
  const state: DAGVisualizationState = {
    dagId, name: dagId, status: 'idle',
    chatTurn: sessionId ? { sessionId, initializedAt } : undefined,
    nodes: [{
      id: 'main', type: 'task', position: { x: 0, y: 0 },
      data: { taskId: 'main', name: dagId, type: 'agent', status: 'pending', priority: 'normal', retryCount: 0 },
    }],
    edges: [],
    statistics: {
      totalTasks: 1, pendingTasks: 1, readyTasks: 0, completedTasks: 0,
      runningTasks: 0, failedTasks: 0, skippedTasks: 0, totalDuration: 0, totalCost: 0, maxParallelism: 1,
    },
  };
  store.handleEvent({ type: 'dag:init', dagId, timestamp: initializedAt, data: { type: 'dag:init', state } });
}

function update(dagId: string, status: TaskStatusEventData['status']) {
  store.handleEvent({
    type: 'task:status', dagId, timestamp: 10,
    data: { type: 'task:status', taskId: 'main', status, ...(status === 'running' ? { startedAt: 10 } : { completedAt: 20 }) },
  });
}

it('keeps the active session selected through late events and drops superseded turns', () => {
  init('a1', 1, 'a');
  init('b1', 2, 'b');
  const { result, rerender, unmount } = renderHook(useDAGList, { initialProps: 'b' });
  act(() => {
    init('b2', 3, 'b');
    update('b2', 'running');
    update('a1', 'completed');
    update('b1', 'failed');
    init('b1', 2, 'b');
  });
  expect(result.current.map(dag => dag.dagId)).toEqual(['b2']);
  expect(result.current[0].status).toBe('running');
  expect(store.getDAG('b1')).toBeNull();
  rerender('a');
  expect(result.current[0].nodes[0].data.status).toBe('completed');
  rerender('fresh');
  expect(result.current).toEqual([]);
  unmount();
});

it.each(['completed', 'cancelled', 'failed'] as const)('backfills %s without regressing on replay', status => {
  init('a1', 1, 'a');
  update('a1', status);
  init('a1', 1, 'a');
  update('a1', 'running');
  expect(store.getDAG('a1')?.status).toBe(status);
  expect(store.getDAG('a1')?.nodes[0].data.status).toBe(status);
});

it('leaves explicit workflow selection and settlement independent of chat and task updates', () => {
  init('workflow', 1);
  init('chat', 2, 'a');
  update('workflow', 'completed');
  expect(store.getCurrentDAG()?.dagId).toBe('workflow');
  expect(store.getCurrentDAG()?.status).toBe('idle');
  expect(store.getCurrentDAG()?.nodes[0].data.status).toBe('completed');
});
