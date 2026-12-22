import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createAgentTeamGraphCompatibility } from '../../../src/host/agent/agentTeamGraphCompatibility';
import type { AgentTeamCheckpointNode } from '../../../src/host/agent/agentTeamDurableTypes';
import type { AgentTask } from '../../../src/host/agent/parallelAgentCoordinatorTypes';
import { SwarmEventEmitter } from '../../../src/host/agent/swarmEventPublisher';

const scope = { sessionId: 'session', runId: 'run', treeId: 'tree' };
const tasks: AgentTask[] = [
  { id: 'author', role: 'explore', task: 'write', tools: [], check: { kind: 'author', source: 'metrics.md' } },
  { id: 'reviewer', role: 'reviewer', task: 'check', tools: [], dependsOn: ['author'],
    check: { kind: 'review', authorId: 'author', source: 'metrics.md' } },
];

async function resume(settled: string[]) {
  const emitter = new SwarmEventEmitter();
  const seen: string[] = [];
  vi.spyOn(emitter, 'agentUpdated').mockImplementation((_scope, id, update) => { seen.push(`${id} ${update.status}`); });
  vi.spyOn(emitter, 'agentCompleted').mockImplementation((_scope, id) => { seen.push(`${id} completed`); });
  vi.spyOn(emitter, 'agentFailed').mockImplementation((_scope, id) => { seen.push(`${id} failed`); });
  for (const method of ['started', 'agentAdded', 'cancelled'] as const) vi.spyOn(emitter, method).mockImplementation(() => undefined);
  const coordinator = new EventEmitter();
  const { adapter } = createAgentTeamGraphCompatibility({
    emitter, scope, tasks, coordinator,
    settled: settled.map(id => ({ id, status: 'completed' }) as AgentTeamCheckpointNode),
  });
  await adapter.emit({ type: 'graph_started', graphId: 'graph', runId: 'run', sessionId: 'session', timestamp: 1 } as Parameters<typeof adapter.emit>[0]);
  return { coordinator, seen };
}

it('keeps a resumed author open until its reviewer settles', async () => {
  const { coordinator, seen } = await resume(['author']);
  expect(seen).toEqual(['author ready']);
  coordinator.emit('task:start', { taskId: 'author', role: 'explore' });
  coordinator.emit('task:complete', { taskId: 'author', result: { success: false, duration: 1 } });
  coordinator.emit('task:complete', { taskId: 'reviewer', result: { success: false, duration: 1 } });
  expect(seen).toEqual(['author ready', 'author running', 'author failed', 'reviewer failed']);
});

it('does not reopen an author whose review had already settled', async () => {
  expect((await resume(['author', 'reviewer'])).seen).toEqual(['author completed', 'reviewer completed']);
});
