// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScopedSwarmAgentId } from '../../../src/shared/contract/swarm';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { submitSteerEnvelope } from '../../../src/renderer/components/features/chat/chatViewSteer';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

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
  const [finished, running, observer, waiting, final] = ['agent_explore_0', 'agent_reviewer_1', 'agent_plan_2', 'agent_reviewer_3', 'agent_explore_4']
    .map((id) => createScopedSwarmAgentId(scope, id));
  /** The members the host names during this redirect. */
  let given: string[];
  let roster: Array<Record<string, unknown>>;
  let outcome: { outcome: string };
  const steer = vi.fn();
  const readRoster = vi.fn();
  const redirect = (...targetAgentIds: string[]) => submitSteerEnvelope({
    content: '只交附表', clientMessageId: 'redirect-1',
    context: { routing: { mode: 'direct', targetAgentIds }, runtimeInput: { mode: 'redirect' } },
  }, 'session-running');
  const shown = () => {
    cleanup();
    return render(createElement(ToastContainer)).container.textContent ?? '';
  };

  beforeEach(() => {
    given = [];
    outcome = { outcome: 'steered' };
    roster = [
      { memberId: finished, role: 'explore', explicitName: '核对数据', status: 'completed', assigned: 1 },
      { memberId: running, role: 'reviewer', explicitName: '独立复核', status: 'dispatched' },
      { memberId: observer, role: 'plan', explicitName: '旁观记录', status: 'observing' },
      { memberId: waiting, role: 'reviewer', explicitName: '附表整理', status: 'prepared', assignable: true },
      { memberId: final, role: 'explore', explicitName: '终稿整理', status: 'prepared', assignable: true },
    ];
    steer.mockReset().mockImplementation(async () => {
      roster = roster.map((member) => given.includes(String(member.memberId)) ? { ...member, status: 'dispatched', assigned: 2, assignable: undefined } : member);
      return { success: true, data: outcome };
    });
    readRoster.mockReset().mockImplementation(async () => ({ posts: [], members: roster }));
    window.codeAgentDomainAPI = { invoke: steer } as unknown as typeof window.codeAgentDomainAPI;
    vi.stubGlobal('codeAgentAPI', { invoke: (channel: string, ...args: unknown[]) => channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD ? readRoster(...args) : null, on: () => () => {} });
    useSessionStore.setState({ currentSessionId: 'session-running', messages: [], streamSnapshot: null });
    useToastStore.setState({ toasts: [] });
    useAppStore.setState({ language: 'zh' });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.codeAgentDomainAPI = undefined;
    useToastStore.setState({ toasts: [] });
  });

  it('hands the picked ids to the host and stays quiet when everyone took over', async () => {
    given = [waiting, running];
    await redirect(waiting, running);
    expect(steer).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'interrupt', expect.objectContaining({
      context: { routing: { mode: 'direct', targetAgentIds: [waiting, running] }, runtimeInput: { mode: 'redirect' } },
    }));
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(shown()).toBe('');
  });

  it.each([
    ['zh', '调研员 1（核对数据）已经结束工作，没有接手。'],
    ['en', 'Researcher 1 (核对数据) has finished and did not take this on.'],
  ] as const)('says a finished member picked with a waiting one did not take over in %s', async (language, text) => {
    useAppStore.setState({ language });
    given = [waiting];
    await redirect(waiting, finished);
    expect(shown()).toBe(text);
  });

  it.each([
    ['zh', '调研员 1（核对数据）已经结束工作，没有接手。这次分工还没有人接手。请用 @ 选一位待命的成员，写明任务范围，按 Cmd/Ctrl+Enter 发送。'],
    ['en', 'Researcher 1 (核对数据) has finished and did not take this on. Nobody has taken this on yet. Use @ to pick a member who is waiting, describe the scope and press Cmd/Ctrl+Enter.'],
  ] as const)('says nobody took over when only a finished member was picked in %s', async (language, text) => {
    useAppStore.setState({ language });
    await redirect(finished);
    expect(shown()).toBe(text);
  });

  it.each([
    ['zh', '旁观记录现在不能接新分工，没有接手。这次分工还没有人接手。'],
    ['en', '旁观记录 cannot take new work now and did not take this on. Nobody has taken this on yet.'],
  ] as const)('does not call an observer finished, and suggests nobody when nobody waits in %s', async (language, text) => {
    useAppStore.setState({ language });
    roster = roster.map((member) => ({ ...member, assignable: undefined }));
    await redirect(observer);
    expect(shown()).toBe(text);
  });

  const elsewhere = { sessionId: 'session-running', runId: 'team_' + 'b'.repeat(32), treeId: 'team_' + 'b'.repeat(32) };
  const otherTeamMember = createScopedSwarmAgentId(elsewhere, 'agent_explore_0');
  const unresolved = { zh: '有些选中的成员没有收到这条消息。', en: 'Some members you picked did not receive this message.' };
  /** An earlier Team in this conversation. The host gives a redirect to one Team only. */
  const withOtherTeam = () => {
    const other = [{ memberId: otherTeamMember, role: 'explore', explicitName: '另一队成员', status: 'completed' }];
    readRoster.mockImplementation(async (query: { runId: string }) => ({ posts: [], members: query.runId === elsewhere.runId ? other : roster }));
  };

  it.each([
    ['zh', 'an external agent', 'agent-outside-any-team'],
    ['en', 'an external agent', 'agent-outside-any-team'],
    ['zh', 'a member of another run', otherTeamMember],
    ['en', 'a member of another run', otherTeamMember],
  ] as const)('says in %s that somebody was left out when %s was picked with a member who took over', async (language, _who, outside) => {
    useAppStore.setState({ language });
    withOtherTeam();
    given = [waiting];
    await redirect(waiting, outside);
    expect(useToastStore.getState().toasts.map((entry) => entry.message)).toEqual([unresolved[language]]);
    expect(shown()).toBe(unresolved[language]);
  });

  it.each([
    ['zh', '调研员 1（核对数据）已经结束工作，没有接手。'],
    ['en', 'Researcher 1 (核对数据) has finished and did not take this on. '],
  ] as const)('names the member it knows and still covers the one it cannot name in %s', async (language, named) => {
    useAppStore.setState({ language });
    given = [waiting];
    await redirect(waiting, finished, 'agent-outside-any-team');
    expect(shown()).toBe(named + unresolved[language]);
  });

  it('names the members of the team that took over, whichever was picked first', async () => {
    withOtherTeam();
    given = [waiting];
    await redirect(otherTeamMember, waiting, finished);
    expect(shown()).toBe(`调研员 1（核对数据）已经结束工作，没有接手。${unresolved.zh}`);
  });

  it.each(['the roster cannot be read', 'the message was queued instead'])('still sends and claims nothing when %s', async (reason) => {
    if (reason === 'the message was queued instead') outcome = { outcome: 'queued' };
    else readRoster.mockRejectedValue(new Error('offline'));
    expect((await redirect(finished))?.outcome).toBe(outcome.outcome);
    expect(steer).toHaveBeenCalledTimes(1);
    expect(shown()).toBe('');
  });

  it('does not read a roster when nobody in a Team was picked', async () => {
    await redirect();
    await redirect('agent-outside-any-team');
    expect(steer).toHaveBeenCalledTimes(2);
    expect(readRoster).not.toHaveBeenCalled();
    expect(shown()).toBe('');
  });
});
