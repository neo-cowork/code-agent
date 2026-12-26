// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { createScopedSwarmAgentId, type SwarmEvent } from '../../../src/shared/contract/swarm';

const invokeMock = vi.hoisted(() => vi.fn());
const invokeDomainMock = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: invokeMock,
    invokeDomain: invokeDomainMock,
  },
}));

import { useAgentIPC } from '../../../src/renderer/hooks/agent/useAgentIPC';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useTeamReadingStore } from '../../../src/renderer/stores/teamReadingStore';
import { useTurnExecutionStore } from '../../../src/renderer/stores/turnExecutionStore';

function swarmEvent(type: SwarmEvent['type'], data: SwarmEvent['data']): SwarmEvent {
  return {
    type,
    sessionId: 'session-direct',
    runId: 'run-direct',
    treeId: 'tree-direct',
    timestamp: 1,
    data,
  };
}

function renderDirectHook() {
  return renderHook(() => useAgentIPC({
    addMessage: useSessionStore.getState().addMessage,
    currentSessionId: 'session-direct',
    currentTurnMessageIdRef: { current: null },
    isProcessing: false,
    setIsProcessing: vi.fn(),
    setSessionProcessing: vi.fn(),
  }));
}

const envelope = {
  content: '只发给 reviewer',
  sessionId: 'session-direct',
  context: {
    routing: {
      mode: 'direct' as const,
      targetAgentIds: ['agent-reviewer'],
    },
  },
};

describe('useAgentIPC direct swarm scope', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    useSessionStore.setState({ currentSessionId: 'session-direct', messages: [] });
    useSwarmStore.getState().reset();
    useSwarmStore.getState().activateScope('session-direct', 'run-direct');
    useSwarmStore.getState().handleEvent(swarmEvent('swarm:started', {}));
    useSwarmStore.getState().handleEvent(swarmEvent('swarm:agent:added', {
      agentId: 'agent-reviewer',
      agentState: {
        id: 'agent-reviewer',
        name: 'reviewer',
        role: 'reviewer',
        status: 'running',
        iterations: 0,
      },
    }));
    useAppStore.setState({ selectedSwarmAgentId: null });
  });

  it('includes the selected session and run in direct delivery', async () => {
    invokeMock.mockResolvedValue({ delivered: true, persisted: true });
    const hook = renderDirectHook();

    await act(async () => {
      await hook.result.current.sendMessage(envelope);
    });

    expect(invokeMock).toHaveBeenCalledWith(
      IPC_CHANNELS.SWARM_SEND_USER_MESSAGE,
      expect.objectContaining({
        sessionId: 'session-direct',
        runId: 'run-direct',
        agentId: 'agent-reviewer',
        message: '只发给 reviewer',
        metadata: expect.objectContaining({
          workbench: expect.not.objectContaining({ directRoutingDelivery: expect.anything() }),
        }),
      }),
    );
  });

  it('explains an external-engine refusal instead of claiming the message was delivered', async () => {
    invokeMock.mockResolvedValue({
      delivered: false,
      persisted: false,
      failure: {
        code: 'external_engine',
        engineLabel: 'Codex CLI',
        message: "This member is run by Codex CLI; it can't take new input while running. Ask again after it finishes.",
      },
    });
    const hook = renderDirectHook();

    await act(async () => {
      await hook.result.current.sendMessage(envelope);
    });

    const content = useSessionStore.getState().messages.at(-1)?.content ?? '';
    expect(content).toContain('Codex CLI');
    expect(content).toContain('进行中不能补话');
    expect(content).not.toContain('已送达');
    expect(content).not.toContain('已送到');
  });

  it('rolls back the visible user message when Host reports delivered:false', async () => {
    invokeMock.mockResolvedValue({ delivered: false, persisted: false });
    const hook = renderDirectHook();

    await act(async () => {
      await hook.result.current.sendMessage(envelope);
    });

    expect(useSessionStore.getState().messages.some((message) => message.role === 'user')).toBe(false);
    expect(useSessionStore.getState().messages.at(-1)?.content).toContain('Direct 路由发送失败');
  });

  it('keeps a delivered message visible when persistence fails and reports the exact state', async () => {
    invokeMock.mockResolvedValue({ delivered: true, persisted: false });
    const hook = renderDirectHook();

    await act(async () => {
      await hook.result.current.sendMessage(envelope);
    });

    expect(useSessionStore.getState().messages.some((message) => message.role === 'user')).toBe(true);
    expect(useSessionStore.getState().messages.at(-1)?.content).toContain('已送达但未写入 Team 记录');
  });

  it('uses allSettled so one transport failure does not roll back a successful target', async () => {
    useSwarmStore.getState().handleEvent(swarmEvent('swarm:agent:added', {
      agentId: 'agent-writer',
      agentState: {
        id: 'agent-writer',
        name: 'writer',
        role: 'writer',
        status: 'running',
        iterations: 0,
      },
    }));
    invokeMock
      .mockResolvedValueOnce({ delivered: true, persisted: true })
      .mockRejectedValueOnce(new Error('transport down'));
    const hook = renderDirectHook();

    await act(async () => {
      await hook.result.current.sendMessage({
        ...envelope,
        context: {
          routing: {
            mode: 'direct',
            targetAgentIds: ['agent-reviewer', 'agent-writer'],
          },
        },
      });
    });

    expect(useSessionStore.getState().messages.some((message) => message.role === 'user')).toBe(true);
    expect(useSessionStore.getState().messages.at(-1)?.content).toContain('未送达 agent-writer');
    expect(useAppStore.getState().selectedSwarmAgentId).toBe('agent-reviewer');
  });

  it('drops late Direct results after the user switches session/run', async () => {
    let resolveDelivery!: (value: { delivered: boolean; persisted: boolean }) => void;
    invokeMock.mockReturnValue(new Promise((resolve) => { resolveDelivery = resolve; }));
    const hook = renderDirectHook();
    let pending!: ReturnType<typeof hook.result.current.sendMessage>;

    await act(async () => {
      pending = hook.result.current.sendMessage(envelope);
      await Promise.resolve();
    });
    const sessionBMessage = {
      id: 'session-b-message',
      role: 'assistant' as const,
      content: 'keep-b',
      timestamp: 1,
    };
    useSessionStore.setState({
      currentSessionId: 'session-b',
      messages: [sessionBMessage],
    });
    useAppStore.setState({ selectedSwarmAgentId: 'agent-b' });

    resolveDelivery({ delivered: false, persisted: false });
    await act(async () => {
      await pending;
    });

    expect(useSessionStore.getState().messages).toEqual([sessionBMessage]);
    expect(useAppStore.getState().selectedSwarmAgentId).toBe('agent-b');
  });
});

describe('useAgentIPC hands work to a waiting member', () => {
  const runScope = { sessionId: 'session-direct', runId: 'run-direct', treeId: 'tree-direct' };
  const appendix = createScopedSwarmAgentId(runScope, 'agent_reviewer_3');
  const final = createScopedSwarmAgentId(runScope, 'agent_explore_4');
  const running = createScopedSwarmAgentId(runScope, 'agent_reviewer_1');
  const finished = createScopedSwarmAgentId(runScope, 'agent_explore_0');
  let assignable: string[];
  let assigned: Record<string, number>;

  const redirectTo = (targetAgentIds: string[], mode?: 'redirect') => ({
    content: '只交附表', sessionId: 'session-direct', clientMessageId: 'redirect-1',
    context: { routing: { mode: 'direct' as const, targetAgentIds }, ...(mode ? { runtimeInput: { mode } } : {}) },
  });
  const send = async (message: ReturnType<typeof redirectTo>) => {
    const hook = renderDirectHook();
    await act(async () => { await hook.result.current.sendMessage(message); });
  };
  const privateMessages = () => invokeMock.mock.calls.filter(([channel]) => channel === IPC_CHANNELS.SWARM_SEND_USER_MESSAGE);

  beforeEach(() => {
    assignable = [appendix, final];
    assigned = {};
    invokeMock.mockReset().mockImplementation(async (channel: string) => channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD
      ? { posts: [], members: [finished, running, appendix, final].map(memberId => ({
          memberId, ...(assigned[memberId] ? { assigned: assigned[memberId] } : {}), ...(assignable.includes(memberId) ? { assignable: true } : {}),
        })) }
      : { delivered: true, persisted: true });
    invokeDomainMock.mockReset().mockImplementation(async () => {
      assignable = [final];
      assigned = { [appendix]: 1 };
      return { outcome: 'steered' };
    });
    useSessionStore.setState({ currentSessionId: 'session-direct', messages: [] });
    useTurnExecutionStore.setState(useTurnExecutionStore.getInitialState());
    useTeamReadingStore.setState({ waitingMembers: [] });
    useSwarmStore.getState().reset();
    useSwarmStore.getState().activateScope('session-direct', 'run-direct');
    useSwarmStore.getState().handleEvent(swarmEvent('swarm:started', {}));
    for (const [id, name] of [[finished, '核对数据'], [running, '独立复核'], [appendix, '附表整理'], [final, '终稿整理']]) {
      useSwarmStore.getState().handleEvent(swarmEvent('swarm:agent:added', {
        agentId: id, agentState: { id, name, role: 'reviewer', status: 'pending', iterations: 0 },
      }));
    }
  });

  it('sends the redirect to the main conversation with the picked member ids', async () => {
    await send(redirectTo([appendix], 'redirect'));
    expect(invokeDomainMock).toHaveBeenCalledTimes(1);
    expect(invokeDomainMock).toHaveBeenCalledWith('domain:agent', 'interrupt', expect.objectContaining({
      content: '只交附表', clientMessageId: 'redirect-1',
      context: expect.objectContaining({
        routing: { mode: 'direct', targetAgentIds: [appendix] }, runtimeInput: { mode: 'redirect' },
      }),
    }));
    expect(privateMessages()).toEqual([]);
    const evidence = JSON.stringify(useTurnExecutionStore.getState());
    expect(evidence).toContain('附表整理');
    expect(evidence).not.toContain('终稿整理');
  });

  it('names a finished member as missed and only the members the host assigned as taking over', async () => {
    invokeDomainMock.mockReset().mockImplementation(async () => {
      assignable = [final];
      assigned = { [running]: 1, [appendix]: 1 };
      return { outcome: 'steered' };
    });
    await send(redirectTo([appendix, finished, running], 'redirect'));
    const events = Object.values(useTurnExecutionStore.getState().routingEventsBySession).flat();
    expect(events).toEqual([expect.objectContaining({
      deliveredTargetIds: [appendix, running], targetAgentNames: ['附表整理', '独立复核'],
      missingTargetIds: [finished], missingTargetNames: ['核对数据'],
    })]);
  });

  it('does not say a member took over while the host still holds them', async () => {
    invokeDomainMock.mockReset().mockResolvedValue({ outcome: 'steered' });
    await send(redirectTo([appendix], 'redirect'));
    expect(invokeDomainMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(useTurnExecutionStore.getState())).not.toContain('附表整理');
  });

  it('still names a waiting member after a reload emptied the live list', async () => {
    useSwarmStore.getState().reset();
    useTeamReadingStore.setState({ waitingMembers: [{ id: appendix, name: '审阅员 3（附表整理）' }] });
    await send(redirectTo([appendix], 'redirect'));
    expect(invokeDomainMock).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(useTurnExecutionStore.getState())).toContain('审阅员 3（附表整理）');
    // A private note has no live run to go to, so it is refused and never reaches the main conversation.
    invokeDomainMock.mockClear();
    await send(redirectTo([appendix]));
    expect(invokeDomainMock).not.toHaveBeenCalled();
    expect(privateMessages()).toEqual([]);
    expect(useSessionStore.getState().messages.at(-1)?.role).toBe('assistant');
  });

  it('keeps a plain message to a waiting member private', async () => {
    await send(redirectTo([appendix]));
    expect(invokeDomainMock).not.toHaveBeenCalled();
    expect(privateMessages()).toHaveLength(1);
  });

  it.each(['nobody is waiting for an assignment', 'the roster cannot be read'])('keeps a redirect private when %s', async reason => {
    if (reason === 'the roster cannot be read') invokeMock.mockImplementation(async (channel: string) => {
      if (channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD) throw new Error('offline');
      return { delivered: true, persisted: true };
    });
    assignable = [];
    await send(redirectTo([appendix], 'redirect'));
    expect(invokeDomainMock).not.toHaveBeenCalled();
    expect(privateMessages()).toHaveLength(1);
  });
});
