// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { SwarmAgentState } from '../../../src/shared/contract/swarm';
import type { SwarmRunAgentRecord, SwarmRunDetail, SwarmRunListItem } from '../../../src/shared/contract/swarmTrace';
import { IPC_CHANNELS } from '../../../src/shared/ipc';

const lang = vi.hoisted(() => ({ t: undefined as unknown }));
const swarmState: { agents: SwarmAgentState[]; activeSessionId: string | undefined; messages: never[] } = {
  agents: [], activeSessionId: 'session-1', messages: [],
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: lang.t }) }));
vi.mock('../../../src/renderer/stores/swarmStore', () => ({ useSwarmStore: (selector: (state: typeof swarmState) => unknown) => selector(swarmState) }));
const invokeMock = vi.fn();
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invoke: (...args: unknown[]) => invokeMock(...args), invokeDomain: vi.fn().mockResolvedValue(null) },
}));

import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

import { DelegationReceipt } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';

const record: SwarmRunAgentRecord = {
  runId: 'run-1', agentId: 'researcher', name: '调研员', role: 'researcher', status: 'running',
  startTime: 1, endTime: null, durationMs: null, tokensIn: 1, tokensOut: 1, toolCalls: 2, costUsd: 0,
  error: null, failureCategory: null, filesChanged: [], dispatchedTask: '整理下载文件夹', finalOutput: '',
};
const ledgerRun: SwarmRunListItem = {
  id: 'run-1', sessionId: 'session-1', status: 'running', coordinator: 'parallel', startedAt: 1, endedAt: null, durationMs: null,
  totalAgents: 1, completedCount: 0, failedCount: 0, totalCostUsd: 0, totalTokensIn: 1, totalTokensOut: 1, trigger: 'llm-spawn',
};
const ledgerDetail: SwarmRunDetail = {
  run: { ...ledgerRun, totalToolCalls: 2, parallelPeak: 1, errorSummary: null, aggregation: null, tags: [] },
  agents: [record], events: [],
};


beforeEach(() => {
  lang.t = en;
  record.status = 'running';
  invokeMock.mockReset();
  invokeMock.mockImplementation((channel: unknown) => {
    if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
    if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(ledgerDetail);
    return Promise.resolve(null);
  });
  swarmState.agents = [];
  useBackgroundTaskStore.setState({ tasks: [] });
  useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {} });
  useMemberViewStore.setState({ viewingMemberId: 'task-1' });
});
afterEach(() => cleanup());

describe.each([
  ['Write', 'Writing', 'Wrote', 'write'],
  ['Edit', 'Editing', 'Edited', 'edit'],
])('%s background actions', (tool, running, done, verb) => {
  const task = (status: Task['status'], flags = {}): Task => ({
    id: 'task-1', source: 'session_command_center', sessionId: 'session-1', toolCallId: 'delegate',
    title: 'Report', status, createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    progress: { lastToolStep: { tool, callId: 'file', target: 'weekly.md', at: 2, ...flags } },
  });

  it.each([
    [{}, running],
    [{ notRun: true }, `Not run · Request to ${verb}`],
    [{ succeeded: true }, done],
    [{ failed: true }, `Could not ${verb}`],
  ] as const)('delegation and member agree for %j', async (flags, expected) => {
    const tasks = [task('running', flags)];
    useBackgroundTaskStore.setState({ tasks });
    const presentation = deriveDelegationPresentation({
      id: 'delegate', name: 'delegate_task', arguments: { description: 'Report' },
      result: { toolCallId: 'delegate', success: true, output: 'accepted' },
    }, tasks, [], en);
    if (!presentation) throw new Error('Missing presentation');
    render(<><DelegationReceipt presentation={presentation} /><MemberConversationView sessionId="session-1" /></>);
    for (const id of ['delegation-activity', 'member-current-action']) {
      expect((await screen.findByTestId(id)).textContent).toBe(`${expected} weekly.md`);
    }
  });

  it.each(['failed', 'cancelled', 'expired', 'orphaned', 'completed'] as const)('unmarked %s task', async status => {
    useBackgroundTaskStore.setState({ tasks: [task(status)] });
    render(<MemberConversationView sessionId="session-1" />);
    expect((await screen.findByTestId('member-current-action')).textContent)
      .toBe(`${status === 'completed' ? done : 'Request to ' + verb} weekly.md`);
  });

  it.each(['running', 'failed', 'completed'] as const)('recent actions on old %s snapshots', async status => {
    record.status = status;
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    swarmState.agents = [{
      id: 'researcher', name: 'Researcher', role: 'researcher', status,
      contextSnapshot: { tools: [tool], lastUpdated: 1 },
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    const expected = status === 'running' ? running : status === 'completed' ? done : 'Request to ' + verb;
    expect((await screen.findByTestId('member-recent-action')).textContent).toBe(`${expected} a file`);
  });

  it('only the current action in a tools-only snapshot can be in progress', async () => {
    const previous = tool === 'Write' ? 'Edit' : 'Write';
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    swarmState.agents = [{
      id: 'researcher', name: 'Researcher', role: 'researcher', status: 'running',
      contextSnapshot: { tools: [previous, tool], lastUpdated: 1 },
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    expect((await screen.findByTestId('member-current-action')).textContent).toBe(`${running} a file`);
    expect(screen.getAllByTestId('member-recent-action').map(row => row.textContent)).toEqual([
      `${running} a file`, previous === 'Edit' ? 'Edited a file' : 'Wrote a file',
    ]);
  });

  it('an unresolved call stays in progress even below a later read', async () => {
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    swarmState.agents = [{
      id: 'researcher', name: 'Researcher', role: 'researcher', status: 'running',
      contextSnapshot: { tools: [tool, 'Read'], lastUpdated: 1, toolSteps: [
        { tool, callId: 'file' }, { tool: 'Read', callId: 'read', status: 'completed' },
      ] },
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    expect((await screen.findAllByTestId('member-recent-action')).map(row => row.textContent))
      .toEqual(['Read a file', `${running} a file`]);
  });

  describe.each(['zh', 'en'] as const)('current action after a different tool (%s)', locale => {
    const t = locale === 'zh' ? zh : en;
    const copy = t.toolStepHumanize;
    const key = tool === 'Write' ? 'writeFallback' : 'editFallback';
    const other = tool === 'Write' ? 'Edit' : 'Write';
    const otherDone = other === 'Write' ? copy.writeFallback : copy.editFallback;

    it.each([
      [undefined, copy.statusForms.running[key]],
      ['notRun', `${copy.notRunPrefix} · ${copy.statusForms['pending-approval'][key]}`],
      ['failed', copy.statusForms.failed[key]],
      ['completed', copy[key]],
    ] as const)('pins the latest call (%s) and keeps earlier successes grouped', async (status, expected) => {
      lang.t = t;
      useMemberViewStore.setState({ viewingMemberId: 'researcher' });
      swarmState.agents = [{
        id: 'researcher', name: 'Researcher', role: 'researcher', status: 'running',
        contextSnapshot: { tools: [tool, other], lastUpdated: 1, toolSteps: [
          { tool, callId: 'first', status: 'completed' },
          { tool: other, callId: 'middle', status: 'completed' },
          { tool, callId: 'latest', status },
        ] },
      } as SwarmAgentState];
      render(<MemberConversationView sessionId="session-1" />);
      expect((await screen.findByTestId('member-current-action')).textContent).toBe(expected);
      expect(screen.getAllByTestId('member-recent-action').map(row => row.textContent)).toEqual(
        status === 'completed' ? [otherDone, copy[key]] : [otherDone, expected, copy[key]],
      );
    });
  });

  it('keeps a new unresolved call separate from an earlier success', async () => {
    lang.t = zh;
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    swarmState.agents = [{
      id: 'researcher', name: 'Researcher', role: 'researcher', status: 'running',
      contextSnapshot: { tools: [tool], lastUpdated: 1, toolSteps: [
        { tool, callId: 'a', status: 'completed' }, { tool, callId: 'b' },
      ] },
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getAllByTestId('member-recent-action')).toHaveLength(2));
    expect(screen.getAllByTestId('member-recent-action')[0].textContent).toMatch(/^正在/);
  });
});
