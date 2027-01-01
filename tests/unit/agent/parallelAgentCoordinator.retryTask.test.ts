import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION,
  type AgentTeamCheckpointNode,
  type AgentTeamCheckpointState,
  type AgentTeamDurableController,
} from '../../../src/host/agent/agentTeamDurableTypes';
import { buildAgentTeamRecoveryDecision } from '../../../src/host/agent/agentTeamRecovery';
import { ParallelAgentCoordinator } from '../../../src/host/agent/parallelAgentCoordinator';
import type { SubagentExecutorPort } from '../../../src/host/agent/subagentExecutorPort';
import { resetSpawnGuard } from '../../../src/host/agent/spawnGuard';
import { createScopedSwarmAgentId } from '../../../src/shared/contract/swarm';

const scope = { sessionId: 'session', runId: 'team', treeId: 'team' };
const firstId = createScopedSwarmAgentId(scope, 'first');
const targetId = createScopedSwarmAgentId(scope, 'target');
const classifications = {
  failed: 'failed',
  cancelled: 'cancelled',
  blocked: 'failed',
  completed: 'reuse_completed',
  running: 'requires_review',
  recovery: 'retry_safe',
} as const;
type Scenario = keyof typeof classifications;

function member(id: string, scenario: Scenario): AgentTeamCheckpointNode {
  const sideEffect = scenario === 'running';
  const definition = {
    id, role: 'explore', task: `inspect ${id}`, dependsOn: [],
    tools: [sideEffect ? 'Write' : 'Read'],
  };
  const status = scenario === 'running' || scenario === 'recovery' ? 'dispatched' : scenario;
  const node: AgentTeamCheckpointNode = {
    ...definition, definition, status, sideEffect,
    permissionProfile: sideEffect ? 'write' : 'readonly',
    operationId: `node:${id}`, artifactRefs: [],
  };
  if (status !== 'dispatched') {
    node.resultRef = `agent-team-result:${id}-original`;
    node.result = {
      taskId: id, role: node.role, success: status === 'completed',
      output: `original:${id}`, toolsUsed: ['Read'], iterations: 1,
      startTime: 1, endTime: 2, duration: 1,
      blocked: status === 'blocked', cancelled: status === 'cancelled',
    };
  }
  return node;
}

// Write through to the same isolated checkpoint that restoreDurableState reads.
// Deliberately allow duplicate writes here so an adapter guard cannot mask re-entry.
function checkpointStore(seed: AgentTeamCheckpointState) {
  const records = new Map([[scope.runId, structuredClone(seed)]]);
  const read = () => structuredClone(records.get(scope.runId)!);
  function update(id: string, patch: Partial<AgentTeamCheckpointNode>) {
    const state = read();
    const node = state.taskGraph.find(candidate => candidate.id === id)!;
    Object.assign(node, patch);
    if (node.resultRef) state.completedNodeResultRefs[id] = node.resultRef;
    state.runningChildRefs = state.taskGraph.filter(n => n.status === 'dispatched').map(n => n.id);
    records.set(scope.runId, structuredClone(state));
  }
  const controller: AgentTeamDurableController = {
    scope, ownerEpoch: 2, getState: read,
    async markNodeDispatched(task) {
      update(task.id, { status: 'dispatched' });
    },
    async markNodeTerminal(task, result) {
      update(task.id, {
        status: result.success ? 'completed' : 'failed',
        result, resultRef: `agent-team-result:${task.id}-retry`,
      });
    },
    checkpoint: vi.fn(), markApprovalWaiting: vi.fn(), resolveApproval: vi.fn(),
    markNodeWorktree: vi.fn(), enqueueMessage: vi.fn(), consumeMessages: vi.fn(async () => []),
    cancel: vi.fn(), terminal: vi.fn(),
  };
  return controller;
}

function restore(scenario: Scenario, onExecute?: () => Promise<void>) {
  const first = member(firstId, 'completed');
  const target = member(targetId, scenario);
  const taskGraph = [first, target];
  const seed: AgentTeamCheckpointState = {
    schemaVersion: AGENT_TEAM_CHECKPOINT_SCHEMA_VERSION,
    kind: 'agent_team', teamId: scope.runId, treeId: scope.treeId, scope, parentRunId: 'parent',
    taskGraph, mailbox: { nextSeq: 1, committedCursor: 0, pending: [], consumedMessageIds: [] },
    findings: {}, decisions: {}, errors: [],
    completedNodeResultRefs: Object.fromEntries(taskGraph.filter(n => n.resultRef).map(n => [n.id, n.resultRef!])),
    runningChildRefs: target.status === 'dispatched' ? [target.id] : [],
    pendingApprovalRefs: [], worktreeRefs: {}, artifactRefs: {}, cancelled: false, updatedAt: 3,
  };
  const controller = checkpointStore(seed);
  const checkpoint = controller.getState();
  expect(checkpoint).toStrictEqual(seed);
  const cursor = { nextEventSeq: 3, checkpointSeq: 1 };
  const { runId, sessionId, treeId } = scope;
  const decision = buildAgentTeamRecoveryDecision({
    envelope: {
      schemaVersion: 1, runId, sessionId, engine: { kind: 'agent_team', treeId },
      status: 'recovering', attempt: 2, cursor, parentRunId: seed.parentRunId,
      owner: { ownerId: 'new', processInstanceId: 'p2', epoch: 2, leaseExpiresAt: 100 },
      pendingOperations: [], childRuns: [], createdAt: 1, updatedAt: 4,
    },
    previousAttempt: {
      runId, attempt: 1, processInstanceId: 'p1', ownerId: 'old', ownerEpoch: 1,
      status: 'lost', startedAt: 1,
    },
    checkpoint: {
      runId, checkpointSeq: 1, attempt: 1, eventSeq: 2, status: 'running',
      cursor, state: checkpoint, checksum: 'fixture', createdAt: 3,
    },
    pendingOperations: [], childRuns: [], requiresHumanConfirmation: [],
  });
  expect(decision.checkpoint).toStrictEqual(seed);
  expect(decision.nodes).toMatchObject([
    { nodeId: first.id, classification: 'reuse_completed', resultRef: first.resultRef },
    { nodeId: target.id, classification: classifications[scenario] },
  ]);
  const execute = vi.fn<SubagentExecutorPort['execute']>(async ({ context }) => {
    await onExecute?.();
    return { success: true, output: `retried:${context.agentId}`, iterations: 1, toolsUsed: ['Read'] };
  });
  const coordinator = new ParallelAgentCoordinator({ aggregateResults: false }, scope);
  cleanup = () => coordinator.reset();
  coordinator.initialize({
    scope, durableController: controller, subagentExecutor: { execute },
    executionContext: {
      sessionId: scope.sessionId, cwd: process.cwd(), abortSignal: new AbortController().signal,
      events: { emit: vi.fn() }, resolver: { getDefinition: vi.fn() },
      modelConfig: { provider: 'local', model: 'fixture' }, permission: { request: vi.fn() },
    },
  });
  coordinator.restoreDurableState(checkpoint, decision, controller.ownerEpoch);
  for (const node of taskGraph) {
    expect(coordinator.getTaskDefinition(node.id)).toStrictEqual(node.definition);
    expect(controller.getState().taskGraph.find(n => n.id === node.id)).toStrictEqual(node);
    expect(controller.getState().completedNodeResultRefs[node.id]).toBe(node.resultRef);
  }
  expect(coordinator.getCompletedTasks()).toStrictEqual(
    scenario === 'completed' ? [first.result, target.result] : [first.result],
  );
  const parallel = vi.spyOn(coordinator, 'executeParallel');
  const dispatch = vi.spyOn(controller, 'markNodeDispatched');
  const terminal = vi.spyOn(controller, 'markNodeTerminal');
  const counts = () => [parallel, execute, dispatch, terminal].map(spy => spy.mock.calls.length);
  const setup = counts();
  const deltas = () => counts().map((count, i) => count - setup[i]);

  async function rejectWithoutEffects(id: string, message: string) {
    const before = deltas();
    const persisted = controller.getState();
    const cached = structuredClone(coordinator.getCompletedTasks());
    const retry = coordinator.retryTask(id);
    await expect(retry).rejects.toBeInstanceOf(Error);
    await expect(retry).rejects.toHaveProperty('message', message);
    expect(deltas()).toEqual(before);
    expect(controller.getState()).toStrictEqual(persisted);
    expect(coordinator.getCompletedTasks()).toStrictEqual(cached);
  }

  function checkRecovery() {
    expect(deltas()).toEqual([1, 1, 0, 1]);
    expect(execute.mock.calls[0][0].context.agentId).toBe(target.id);
    const state = controller.getState();
    expect(state.taskGraph[0]).toStrictEqual(first);
    expect(state.completedNodeResultRefs[firstId]).toBe(first.resultRef);
    expect(coordinator.getCompletedTasks()).toContainEqual(first.result);
    expect(state.taskGraph[1]).toMatchObject({
      id: target.id, status: 'completed', resultRef: `agent-team-result:${targetId}-retry`,
      result: success,
    });
    expect(state.completedNodeResultRefs[targetId]).toBe(state.taskGraph[1].resultRef);
  }
  return { coordinator, parallel, rejectWithoutEffects, checkRecovery, deltas };
}

const success = { taskId: targetId, success: true, output: `retried:${targetId}` };
let cleanup: (() => void) | undefined;
beforeEach(() => resetSpawnGuard());
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.restoreAllMocks();
  resetSpawnGuard();
});

describe('retryTask from a persisted team checkpoint', () => {
  it.each([
    ['failed', `LOGICAL_RUN_ALREADY_TERMINAL: ${targetId} (failed)`],
    ['cancelled', `LOGICAL_RUN_ALREADY_TERMINAL: ${targetId} (cancelled)`],
    ['blocked', `LOGICAL_RUN_ALREADY_TERMINAL: ${targetId} (blocked)`],
    ['completed', `LOGICAL_RUN_ALREADY_COMPLETED: ${targetId}`],
    ['running', `LOGICAL_RUN_STILL_RUNNING: ${targetId}`],
  ] as const)('rejects %s before execution', async (scenario, message) => {
    await restore(scenario).rejectWithoutEffects(targetId, message);
  });

  it('rejects a missing definition', async () => {
    const fixture = restore('failed');
    expect(fixture.coordinator.getTaskDefinition('absent')).toBeUndefined();
    await fixture.rejectWithoutEffects('absent', 'Task definition not found: absent');
  });

  it('recovers a read-only dispatch once and rejects the settled retry', async () => {
    const fixture = restore('recovery');
    await expect(fixture.coordinator.retryTask(targetId)).resolves.toMatchObject(success);
    fixture.checkRecovery();
    await fixture.rejectWithoutEffects(targetId, `LOGICAL_RUN_ALREADY_COMPLETED: ${targetId}`);
  });

  it('rejects an active retry after executor entry', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const fixture = restore('recovery', () => {
      entered.resolve();
      return release.promise;
    });
    const active = fixture.coordinator.retryTask(targetId);
    try {
      await Promise.race([entered.promise, active.then(() => { throw new Error('Missing executor entry'); })]);
      expect(fixture.deltas()).toEqual([1, 1, 0, 0]);
      await fixture.rejectWithoutEffects(targetId, `Task is still running: ${targetId}`);
    } finally {
      release.resolve();
      await active;
    }
    await expect(active).resolves.toMatchObject(success);
    fixture.checkRecovery();
  });

  it('rejects a missing result after real execution', async () => {
    const fixture = restore('recovery');
    const execute = ParallelAgentCoordinator.prototype.executeParallel.bind(fixture.coordinator);
    fixture.parallel.mockImplementationOnce(async (...args) => {
      const result = await execute(...args);
      expect(result.results).toContainEqual(expect.objectContaining(success));
      return { ...result, results: result.results.filter(row => row.taskId !== targetId) };
    });
    const retry = fixture.coordinator.retryTask(targetId);
    await expect(retry).rejects.toBeInstanceOf(Error);
    await expect(retry).rejects.toHaveProperty('message', `Retry did not produce a task result: ${targetId}`);
    fixture.checkRecovery();
  });
});
