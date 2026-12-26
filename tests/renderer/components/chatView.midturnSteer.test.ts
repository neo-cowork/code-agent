// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScopedSwarmAgentId } from '../../../src/shared/contract/swarm';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { submitSteerEnvelope } from '../../../src/renderer/components/features/chat/chatViewSteer';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useTeamReadingStore } from '../../../src/renderer/stores/teamReadingStore';
import { useTurnExecutionStore } from '../../../src/renderer/stores/turnExecutionStore';

describe('ChatView mid-turn adjustment boundary', () => {
  const invoke = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ currentSessionId: 'session-running', messages: [], streamSnapshot: null });
    window.codeAgentDomainAPI = { invoke } as typeof window.codeAgentDomainAPI;
    window.domainAPI = undefined;
  });

  afterEach(() => {
    window.codeAgentDomainAPI = undefined;
    window.domainAPI = undefined;
  });

  it('optimistically projects an accepted redirect as a normal user bubble', async () => {
      invoke.mockResolvedValue({
        success: true,
        data: { outcome: 'steered' },
      });

      const outcome = await submitSteerEnvelope({
        content: '改用简洁方案',
        attachments: [],
        context: { workingDirectory: '/repo', runtimeInput: { mode: 'redirect' } },
      }, 'session-running', 'turn-visible');

      expect(outcome?.outcome).toBe('steered');
      expect(invoke).toHaveBeenCalledWith(
        IPC_DOMAINS.AGENT,
        'interrupt',
        expect.objectContaining({ content: '改用简洁方案', sessionId: 'session-running', expectedTurnId: 'turn-visible' }),
      );
      expect(useSessionStore.getState().messages).toEqual([
        expect.objectContaining({ role: 'user', content: '改用简洁方案' }),
      ]);
      expect(useSessionStore.getState().messages[0].id).toBe(
        (invoke.mock.calls[0][2] as { clientMessageId: string }).clientMessageId,
      );
  });

  it('removes the optimistic bubble when the redirect races into the durable queue', async () => {
    invoke.mockResolvedValue({
      success: true,
      data: { outcome: 'queued', queuedInputId: 'buffered-1', code: 'TURN_CHANGED', message: '这条先排上了，手头这轮做完就做' },
    });

    const outcome = await submitSteerEnvelope({
      content: '改用简洁方案',
      attachments: [],
      context: { workingDirectory: '/repo', runtimeInput: { mode: 'redirect' } },
    }, 'session-running', 'turn-visible');

    expect(outcome?.outcome).toBe('queued');
    expect(useSessionStore.getState().messages).toEqual([]);
  });
});

describe('ChatView redirect that picks Team members', () => {
  const scope = { sessionId: 'session-running', runId: 'team_' + 'a'.repeat(32), treeId: 'team_' + 'a'.repeat(32) };
  const [finished, running, waiting] = ['agent_explore_0', 'agent_reviewer_1', 'agent_reviewer_3'].map((id) => createScopedSwarmAgentId(scope, id));
  /** What the host gave out before and during this redirect. */
  let assigned: Record<string, number>;
  let given: string[];
  let outcome: { outcome: string };
  const steer = vi.fn();
  const readRoster = vi.fn();
  const missed = () => Object.values(useTurnExecutionStore.getState().routingEventsBySession).flat();
  const redirect = (targetAgentIds: string[]) => submitSteerEnvelope({
    content: '只交附表', clientMessageId: 'redirect-1',
    context: { routing: { mode: 'direct', targetAgentIds }, runtimeInput: { mode: 'redirect' } },
  }, 'session-running');

  beforeEach(() => {
    assigned = {};
    given = [];
    outcome = { outcome: 'steered' };
    steer.mockReset().mockImplementation(async () => {
      for (const id of given) assigned[id] = 2;
      return { success: true, data: outcome };
    });
    readRoster.mockReset().mockImplementation(async () => ({
      posts: [], members: [finished, running, waiting].map((memberId) => ({ memberId, ...(assigned[memberId] ? { assigned: assigned[memberId] } : {}) })),
    }));
    window.codeAgentDomainAPI = { invoke: steer } as unknown as typeof window.codeAgentDomainAPI;
    vi.stubGlobal('codeAgentAPI', { invoke: (channel: string, ...args: unknown[]) => channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD ? readRoster(...args) : null, on: () => () => {} });
    useSessionStore.setState({ currentSessionId: 'session-running', messages: [], streamSnapshot: null });
    useTurnExecutionStore.setState(useTurnExecutionStore.getInitialState());
    useSwarmStore.setState({ agents: [
      { id: finished, name: '调研员 1（核对数据）', role: 'explore', status: 'completed', iterations: 0 },
      { id: running, name: '审阅员 2（独立复核）', role: 'reviewer', status: 'running', iterations: 0 },
    ] });
    useTeamReadingStore.setState({ waitingMembers: [{ id: waiting, name: '审阅员 3（附表整理）' }] });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.codeAgentDomainAPI = undefined;
    useSwarmStore.setState({ agents: [] });
    useTeamReadingStore.setState({ waitingMembers: [] });
  });

  it('hands the picked ids to the host and stays quiet when everyone took over', async () => {
    given = [waiting, running];
    await redirect([waiting, running]);
    expect(steer).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'interrupt', expect.objectContaining({
      context: { routing: { mode: 'direct', targetAgentIds: [waiting, running] }, runtimeInput: { mode: 'redirect' } },
    }));
    expect(missed()).toEqual([]);
  });

  it('names a finished member who was picked together with a waiting one', async () => {
    assigned = { [finished]: 1 };
    given = [waiting];
    await redirect([waiting, finished]);
    expect(missed()).toEqual([expect.objectContaining({
      turnMessageId: 'redirect-1', missingTargetIds: [finished], missingTargetNames: ['调研员 1（核对数据）'],
      deliveredTargetIds: [], targetAgentNames: [],
    })]);
    expect(useSessionStore.getState().messages[0]?.metadata?.workbench).toMatchObject({ routingMode: 'direct', runtimeInputMode: 'redirect' });
  });

  it('reports a redirect that only picked a finished member', async () => {
    await redirect([finished]);
    expect(missed()).toEqual([expect.objectContaining({ missingTargetNames: ['调研员 1（核对数据）'] })]);
  });

  it.each(['the roster cannot be read', 'the message was queued instead'])('still sends and claims nothing when %s', async (reason) => {
    if (reason === 'the message was queued instead') outcome = { outcome: 'queued' };
    else readRoster.mockRejectedValue(new Error('offline'));
    expect((await redirect([finished]))?.outcome).toBe(outcome.outcome);
    expect(steer).toHaveBeenCalledTimes(1);
    expect(missed()).toEqual([]);
  });

  it('does not read a roster when nobody in a Team was picked', async () => {
    await redirect([]);
    await redirect(['agent-outside-any-team']);
    expect(steer).toHaveBeenCalledTimes(2);
    expect(readRoster).not.toHaveBeenCalled();
    expect(missed()).toEqual([]);
  });
});
