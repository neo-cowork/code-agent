// @vitest-environment jsdom
// 委派 Bash 步骤的「未执行」：成员页当前动作条 / 最近动作（普通代理 + swarm 成员）按步骤自带的 notRun 落字，zh / en 各一遍。
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import type { BashStep, Task } from '../../../src/shared/contract/backgroundTask';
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

const CASES = [
  { name: 'zh', t: zh, d: ['看看下载文件夹里有什么', '新建 PDF 文件夹', '把 PDF 移进去'], skipped: '有一条命令没有执行' },
  { name: 'en', t: en, d: ['List what is in Downloads', 'Create a PDF folder', 'Move the PDFs in'], skipped: 'A command did not run' },
] as const;

function taskWith(descriptions: readonly string[], latestDenied: boolean): Task {
  const steps: BashStep[] = descriptions.map((description, index) => ({
    description, command: `cmd-${index} ~/Downloads/secret`, callId: `c${index + 1}`,
    ...(index === 1 || (latestDenied && index === 2) ? { notRun: true } : { succeeded: true }),
  }));
  const last = steps[steps.length - 1];
  return {
    id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: 'tidy', summary: '', status: 'running',
    createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    progress: {
      lastToolStep: { tool: 'Bash', target: last.command, description: last.description, callId: last.callId, ...(last.notRun ? { notRun: true } : { succeeded: true }), at: 2 },
      bashSteps: steps,
    },
  } as Task;
}

describe.each(CASES)('成员页委派 Bash 未执行 ($name)', ({ t, d, skipped }) => {
  beforeEach(() => {
    lang.t = t;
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

  it('recent actions: only the skipped step uses the neutral sentence; no raw command', async () => {
    useBackgroundTaskStore.setState({ tasks: [taskWith(d, false)] });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    const rows = screen.getAllByTestId('member-bash-step').map((node) => node.textContent);
    expect(rows).toEqual([d[0], skipped, d[2]]);
    expect(screen.getByTestId('member-current-action').textContent).toBe(d[2]);
    expect(document.body.textContent).not.toContain('~/Downloads');
  });

  it('current-action bar: skipped latest step uses the neutral sentence', async () => {
    useBackgroundTaskStore.setState({ tasks: [taskWith(d, true)] });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-current-action')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(skipped);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent))
      .toEqual([d[0], skipped, skipped]);
    expect(document.body.textContent).not.toContain('~/Downloads');
  });

  it('swarm member recent actions use the same neutral sentence', async () => {
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    swarmState.agents = [{
      id: 'researcher', name: '调研员', role: 'researcher', status: 'running', iterations: 0,
      tokenUsage: { input: 0, output: 0 }, toolCalls: 0, filesChanged: [],
      contextSnapshot: {
        currentTokens: 1, maxTokens: 10, usagePercent: 1, messageCount: 1, warningLevel: 'normal', lastUpdated: 1,
        attachments: [], previews: [], truncatedMessages: 0, tools: ['Bash'],
        bashSteps: [
          { description: d[0], command: 'ls ~/Downloads', callId: 'c1', succeeded: true },
          { description: d[1], command: 'mkdir ~/Downloads/PDF', callId: 'c2', notRun: true },
        ],
      },
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-recent-actions')).toBeTruthy());
    expect(screen.getAllByTestId('member-recent-action').map((node) => node.textContent))
      .toEqual([skipped, d[0]]);
  });

  it('current action and Bash step list agree across pending, in-flight, declined, succeeded, failed, and pre-change finished records', async () => {
    const command = 'python3 -c "print(23+56)"';
    const copy = t === zh
      ? { pending: '请求运行命令', running: '正在运行命令', ran: '运行了一条命令', failed: '运行命令未成功' }
      : { pending: 'Request to run a command', running: 'Running a command', ran: 'Ran a command', failed: 'Could not run a command' };
    const makeTask = (status: Task['status'], flags: { notRun?: boolean; failed?: boolean; succeeded?: boolean } = {}): Task => ({
      id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: 'calc', summary: '', status,
      createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      progress: {
        lastToolStep: { tool: 'Bash', target: command, callId: 'c1', ...flags, at: 2 },
        bashSteps: [{ command, callId: 'c1', ...flags }],
      },
    } as Task);

    // Pending approval: both current action and Bash step list show pending-approval copy.
    useAppStore.setState({
      pendingPermissionRequest: {
        id: 'perm-1', type: 'command', tool: 'Bash', agentId: 'task-1', details: {}, timestamp: 1,
      },
      pendingPermissionSessionId: 'session-1',
    });
    useBackgroundTaskStore.setState({ tasks: [makeTask('running')] });
    const pendingView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(copy.pending);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([copy.pending]);
    pendingView.unmount();

    // Card dismissed / no result yet while working: both show running, never ran.
    useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null });
    const runningView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(copy.running);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([copy.running]);
    expect(screen.getByTestId('member-conversation-view').textContent).not.toContain(copy.ran);
    runningView.unmount();

    // Declined: both show notRun copy.
    useBackgroundTaskStore.setState({ tasks: [makeTask('running', { notRun: true })] });
    const declinedView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(skipped);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([skipped]);
    declinedView.unmount();

    // Succeeded while working: both show ran copy.
    useBackgroundTaskStore.setState({ tasks: [makeTask('running', { succeeded: true })] });
    const okView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(copy.ran);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([copy.ran]);
    okView.unmount();

    // Ran and failed: both show failed copy.
    useBackgroundTaskStore.setState({ tasks: [makeTask('running', { failed: true })] });
    const failedView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(copy.failed);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([copy.failed]);
    failedView.unmount();

    // Pre-change finished record (no succeeded mark): both keep completed wording.
    useBackgroundTaskStore.setState({ tasks: [makeTask('completed')] });
    const legacyView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(screen.getByTestId('member-current-action').textContent).toBe(copy.ran);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([copy.ran]);
    legacyView.unmount();
  });

  it('a usable description never hides that the command is still running, on the current action, the step list and a swarm member', async () => {
    const running = t === zh ? '正在运行命令' : 'Running a command';
    const inFlight = { description: d[0], command: 'ls ~/Downloads', callId: 'c1' };
    const makeTask = (flags: { succeeded?: boolean }): Task => ({
      id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: 'tidy', summary: '', status: 'running',
      createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      progress: {
        lastToolStep: { tool: 'Bash', target: inFlight.command, description: d[0], callId: 'c1', ...flags, at: 2 },
        bashSteps: [{ ...inFlight, ...flags }],
      },
    } as Task);
    const shown = () => [
      screen.getByTestId('member-current-action').textContent,
      ...screen.getAllByTestId('member-bash-step').map((node) => node.textContent),
    ];

    useBackgroundTaskStore.setState({ tasks: [makeTask({})] });
    const runningView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(shown()).toEqual([`${running} · ${d[0]}`, `${running} · ${d[0]}`]);
    runningView.unmount();

    useBackgroundTaskStore.setState({ tasks: [makeTask({ succeeded: true })] });
    const okView = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    expect(shown()).toEqual([d[0], d[0]]);
    okView.unmount();

    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    swarmState.agents = [{
      id: 'researcher', name: '调研员', role: 'researcher', status: 'running', iterations: 0,
      tokenUsage: { input: 0, output: 0 }, toolCalls: 0, filesChanged: [],
      contextSnapshot: {
        currentTokens: 1, maxTokens: 10, usagePercent: 1, messageCount: 1, warningLevel: 'normal', lastUpdated: 1,
        attachments: [], previews: [], truncatedMessages: 0, tools: ['Bash'], bashSteps: [inFlight],
      },
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-recent-actions')).toBeTruthy());
    expect(screen.getAllByTestId('member-recent-action').map((node) => node.textContent))
      .toEqual([`${running} · ${d[0]}`]);
  });

  it('a record without callId: an older Bash step does not take the request wording while another tool waits for approval', async () => {
    useAppStore.setState({
      pendingPermissionRequest: {
        id: 'perm-2', type: 'file_write', tool: 'terminal_write', agentId: 'task-1', details: {}, timestamp: 1,
      },
      pendingPermissionSessionId: 'session-1',
    });
    useBackgroundTaskStore.setState({
      tasks: [{
        id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: 'calc', summary: '', status: 'running',
        createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        progress: {
          lastToolStep: { tool: 'terminal_write', target: 'notes.txt', at: 2 },
          bashSteps: [{ description: d[0], command: 'ls' }],
        },
      } as Task],
    });
    const view = render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    // The current action asks for the tool that is waiting; the older Bash row has no result mark, so it reads as running.
    const waiting = t === zh ? '请求运行命令' : 'Request to run a command';
    const running = t === zh ? '正在运行命令' : 'Running a command';
    expect(screen.getByTestId('member-current-action').textContent).toBe(waiting);
    expect(screen.getAllByTestId('member-bash-step').map((node) => node.textContent)).toEqual([`${running} · ${d[0]}`]);
    view.unmount();
  });
});
