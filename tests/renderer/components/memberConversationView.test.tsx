// @vitest-environment jsdom
// ============================================================================
// 点成员 → 聊天区换成他的对话页；人只跟团长说话，成员页是只读的
// N-L6-AGENTVIEW S3 后：入口从成员条 pill 搬到「本会话的代理」面板行
// （agents-panel-open-*，接线在 sessionAgentsPanel.test.tsx 断言），本文件直接
// set viewingMemberId；回主会话走顶部「← 返回主会话」（member-view-back）。
// N-SUBAGENT-INPUT（09-02）：成员页不再只读——底部输入条 Enter 补话 / ⌘Enter 改道，
// 顶栏「停掉这位成员」；回执三态；已收工不给输入框。团队面板旧 1:1 输入框的三条契约
// （没送到留草稿并报原因 / 送到没记下清草稿不催重发 / 切换成员清草稿丢旧结果）搬到这里。
// ============================================================================

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { DelegationHeader, DelegationReceipt } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { createSingleSpawnRunId, createSwarmTraceStorageId, type SwarmAgentState } from '../../../src/shared/contract/swarm';
import type { SwarmRunAgentRecord, SwarmRunDetail, SwarmRunListItem } from '../../../src/shared/contract/swarmTrace';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';

let translations: typeof zh = zh;
const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();
const swarmState: { agents: SwarmAgentState[]; activeSessionId: string | undefined; messages: Array<{ id: string; from: string; to: string; content: string; timestamp: number; messageType: string }> } = {
  agents: [], activeSessionId: undefined, messages: [],
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: translations }) }));
vi.mock('../../../src/renderer/stores/swarmStore', () => ({ useSwarmStore: (selector: (state: typeof swarmState) => unknown) => selector(swarmState) }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const record: SwarmRunAgentRecord = {
  runId: 'run-1', agentId: 'researcher', name: '调研员', role: 'researcher', status: 'completed',
  startTime: 1, endTime: 4_001, durationMs: 4_000, tokensIn: 12, tokensOut: 34, toolCalls: 5, costUsd: 0.002,
  error: null, failureCategory: null, filesChanged: [], dispatchedTask: '核对第三方数据口径', finalOutput: '三处口径不一致，已列明',
};

// 成员页状态以持久化账本为唯一真相源（竞品借鉴B），夹具喂 ledger API
const writerRecord: SwarmRunAgentRecord = {
  ...record, agentId: 'writer', name: '撰稿员', role: 'writer', dispatchedTask: '起草', finalOutput: '初稿',
};
const ledgerRun: SwarmRunListItem = {
  id: 'run-1', sessionId: 'session-1', status: 'completed', coordinator: 'parallel', startedAt: 1, endedAt: 5_001, durationMs: 5_000,
  totalAgents: 2, completedCount: 2, failedCount: 0, totalCostUsd: 0.005, totalTokensIn: 68, totalTokensOut: 112, trigger: 'llm-spawn',
};
const ledgerDetail: SwarmRunDetail = {
  run: { ...ledgerRun, totalToolCalls: 11, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
  agents: [record, writerRecord],
  events: [],
};

function mockResearcherRecord(overrides: Partial<SwarmRunAgentRecord>): void {
  const detail = { ...ledgerDetail, agents: [{ ...record, ...overrides }, writerRecord] };
  invokeMock.mockImplementation((channel: unknown) => {
    if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
    if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
    return Promise.resolve(null);
  });
}

function agentOf(overrides: Partial<SwarmAgentState> = {}): SwarmAgentState {
  return {
    id: record.agentId, name: record.name, role: record.role, status: 'completed',
    startTime: record.startTime ?? undefined, endTime: record.endTime ?? undefined, iterations: 0,
    tokenUsage: { input: record.tokensIn, output: record.tokensOut }, toolCalls: record.toolCalls,
    cost: record.costUsd, dispatchedTask: record.dispatchedTask, finalOutput: record.finalOutput,
    filesChanged: [], ...overrides,
  };
}

function treeSnapshot(node: AgentTreeNode): AgentTreeSnapshot {
  return {
    generatedAt: 1,
    roots: [node],
    nodes: [node],
    summary: { total: 1, running: 0, completed: 0, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
  };
}

describe('成员对话页', () => {
  beforeEach(() => {
    translations = zh;
    invokeMock.mockReset();
    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(ledgerDetail);
      return Promise.resolve(null);
    });
    invokeDomainMock.mockReset();
    invokeDomainMock.mockResolvedValue(null);
    swarmState.activeSessionId = 'session-1';
    swarmState.agents = [agentOf(), agentOf({ id: 'writer', name: '撰稿员', role: 'writer', dispatchedTask: '起草', finalOutput: '初稿' })];
    swarmState.messages = [];
    useMemberViewStore.setState({ viewingMemberId: null });
    useComposerStore.setState({ selectedTeamRecipeId: null, standbyExcludedMemberKeys: [] });
    useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
    useAgentRegistryStore.setState({ entries: [{ id: 'researcher', name: '调研员', description: '', source: 'builtin', modelTier: 'balanced', readonly: true, tools: [], profession: '行业研究员' }], isLoaded: true });
    useBackgroundTaskStore.setState({ tasks: [] });
    useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {} });
  });
  afterEach(() => cleanup());

  it.each([
    { t: zh, name: '调研员', progress: 'Tool results: Read denied', failureCode: AgentFailureCode.PermissionDenied },
    { t: en, name: 'Researcher', progress: 'Error: internal provider response', failureCode: AgentFailureCode.Timeout },
    { t: zh, name: '调研员', progress: 'Tool results: Read denied' },
    { t: en, name: 'Researcher', progress: 'Error: internal provider response' },
    { t: en, name: 'Researcher', progress: 'Permission denied: provider workspace', failureCode: AgentFailureCode.PermissionDenied },
    { t: zh, name: '调研员', progress: '已核对两份统计表，口径一致。', failureCode: AgentFailureCode.StepCapReached,
      readable: '已核对两份统计表，口径一致。' },
    { t: en, name: 'Researcher', progress: 'Permission denied: provider workspace', failureCode: AgentFailureCode.PermissionDenied,
      ledgerOutput: 'Both source tables use the same definition.', readable: 'Both source tables use the same definition.' },
  ])('uses one role label and localized failure copy across the receipt and member view (%#)', async ({
    t, name, progress, failureCode, ledgerOutput, readable,
  }) => {
    translations = t;
    const node: AgentTreeNode = {
      id: 'report-agent', role: 'explore', displayName: 'explore-交接笔记', background: true, status: 'failed',
      statusLabel: '', progress, failureCode, children: [], worktreeState: { status: 'none' },
      budgetSummary: {}, evidenceRefs: [], sources: ['subagentContext'],
    };
    const id = createSwarmTraceStorageId({
      sessionId: 'session-1', runId: createSingleSpawnRunId(node.id), treeId: 'session-1',
    });
    const run = { ...ledgerRun, id, totalAgents: 1 };
    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([run]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve({
        ...ledgerDetail, run: { ...ledgerDetail.run, ...run },
        agents: [{ ...record, runId: id, agentId: node.id, role: node.role, name: node.role, status: 'failed', finalOutput: ledgerOutput ?? progress }],
      });
      return Promise.resolve(null);
    });
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => (
      domain === IPC_DOMAINS.AGENT && action === 'getTree' ? Promise.resolve(treeSnapshot(node)) : Promise.resolve(null)
    ));
    useMemberViewStore.setState({ viewingMemberId: node.id });
    const receipt = deriveDelegationPresentation({
      id: 'report-call', name: 'spawn_agent', arguments: {},
      result: { toolCallId: 'report-call', success: true, metadata: { agentId: node.id } },
    }, [], [node], t);
    expect(receipt).toBeTruthy();
    if (!receipt) throw new Error('Expected delegation receipt');
    render(<>
      <DelegationHeader presentation={receipt} />
      <DelegationReceipt presentation={receipt} />
      <MemberConversationView sessionId="session-1" />
    </>);
    const output = await screen.findByTestId('member-final-output');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe(name);
    expect(screen.getByTestId('delegation-headline').textContent).toContain(`${name} · `);
    const reason = { ...t.toolStepHumanize.failureCodes, ...t.toolStepHumanize.agentFailureReasons }[
      failureCode ?? AgentFailureCode.Unknown
    ];
    expect(screen.getByTestId('delegation-failure').textContent).toBe(reason);
    expect(output.textContent).toContain(reason);
    if (readable) expect(output.textContent).toContain(readable);
    if (progress !== readable) expect(output.textContent).not.toContain(progress);
  });

  it.each([
    ['zh', zh, ['调研员 1', '调研员 2', '审阅员 3', '主理人']],
    ['en', en, ['Researcher 1', 'Researcher 2', 'Reviewer 3', 'Lead']],
  ] as const)('titles a one-off member with the name clicked on the team panel (%s)', async (_locale, t, names) => {
    translations = t;
    const runId = createSwarmTraceStorageId({ sessionId: 'session-1', runId: 'team_' + 'a'.repeat(32), treeId: 'tree' });
    const roles = ['explore', 'explore', 'reviewer', 'plan'], duties = ['author', 'author', 'review', 'lead'];
    const agents = roles.map((role, i) => ({ ...record, runId, agentId: `m${i}`, name: role, role, status: 'running' as SwarmRunAgentRecord['status'] }));
    invokeMock.mockImplementation((channel: unknown) => Promise.resolve(
      channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS ? [{ ...ledgerRun, id: runId, status: 'running' }]
        : channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL ? { run: { ...ledgerDetail.run, id: runId, status: 'running' }, agents, events: [] }
          : channel === IPC_CHANNELS.SWARM_GET_TEAM_RECORD ? { posts: [], models: [], through: 0, nextAfter: 0, hasMore: false, incomplete: false,
            members: roles.map((role, i) => ({ memberId: `m${i}`, role, divisionDuty: duties[i], status: 'running', received: 0, applied: 0, revision: 0 })) }
            : null,
    ));

    for (const [i, name] of names.entries()) {
      useMemberViewStore.setState({ viewingMemberId: `m${i}` });
      await act(async () => { render(<MemberConversationView sessionId="session-1" />); });
      expect(screen.getByRole('heading', { level: 2 }).closest('header')?.querySelector('div.min-w-0')?.textContent).toBe(name);
      expect(screen.getByTestId('member-conversation-view').textContent).toContain(`${t.expert.teamRecord.duty} · ${name}`);
      expect(screen.getByTestId('member-input').getAttribute('aria-label')).toContain(name);
      cleanup();
    }

    // The host never resumes a reviewed member, so a finished one is not offered a box that always fails.
    for (const agent of agents) agent.status = 'completed';
    useMemberViewStore.setState({ viewingMemberId: 'm3' });
    await act(async () => { render(<MemberConversationView sessionId="session-1" />); });
    expect(screen.queryByTestId('member-input')).toBeNull();
    expect(screen.getByTestId('member-conversation-view').textContent).toContain(t.expert.memberBar.finishedHint.replace('{name}', names[3]));
  });

  it.each([
    ['zh', '市场组调研员', zh, '市场组调研员', '调研员'],
    ['en', 'Market Research Lead', en, 'Market Research Lead', 'Researcher'],
    ['zh', 'explore', zh, '调研员', undefined],
    ['en', 'explore', en, 'Researcher', undefined],
  ] as const)('localizes the background Team member header and preserves its report (%s, %s)', async (
    _locale, instanceName, t, title, roleLabel,
  ) => {
    translations = t;
    const runId = createSwarmTraceStorageId({ sessionId: 'session-1', runId: 'team-run', treeId: 'team-tree' });
    const run = { ...ledgerRun, id: runId, status: 'running' as const };
    const teamMember = { ...record, runId, name: instanceName, role: 'explore', status: 'running' as const };
    const detail: SwarmRunDetail = {
      run: { ...ledgerDetail.run, ...run },
      agents: [teamMember, { ...writerRecord, runId }],
      events: [{
        id: 1, runId, seq: 1, timestamp: 1_000, eventType: 'swarm:agent:updated',
        agentId: teamMember.agentId, level: 'info', title: 'agent:updated',
        summary: `${teamMember.agentId} → running`, payload: null,
      }],
    };
    invokeMock.mockImplementation((channel: unknown) => Promise.resolve(
      channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS ? [run] : detail,
    ));
    invokeDomainMock.mockResolvedValue(treeSnapshot({
      id: teamMember.agentId, role: teamMember.role, displayName: teamMember.name, background: true,
      status: 'running', statusLabel: '', progress: '正在搜索资料',
      children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [],
      sources: ['parallelCoordinator', 'backgroundRegistry'],
    }));
    swarmState.messages = [{
      id: 'market-progress', from: teamMember.agentId, to: 'lead', content: '已找到原始统计表',
      timestamp: 1, messageType: 'result',
    }];
    useMemberViewStore.setState({ viewingMemberId: teamMember.agentId });
    await act(async () => { render(<MemberConversationView sessionId="session-1" />); });

    const heading = screen.getByRole('heading', { level: 2 });
    const header = heading.closest('header');
    expect(header?.textContent).not.toContain('explore');
    expect(heading.textContent).toBe(title);
    expect(header?.querySelector('p')?.textContent).toBe(roleLabel);
    expect(screen.getByTestId('role-initial-avatar-explore').getAttribute('aria-label')).toBe(title);
    expect(screen.getByTestId('member-process-messages').textContent).toContain('已找到原始统计表');
    expect(screen.getByTestId('member-run-trail').textContent).toContain(t.expert.memberBar.runTrailEvents.agentUpdated);
    expect(screen.getByTestId('member-final-output').textContent).toContain(teamMember.finalOutput);
  });

  it('进入成员对话页，展示下发任务和产出', async () => {
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.getByTestId('member-dispatched-task').textContent).toContain('核对第三方数据口径');
    expect(screen.getByTestId('member-final-output').textContent).toContain('三处口径不一致');
    // 只显示这一位，不串到别人
    expect(screen.getByTestId('member-conversation-view').textContent).not.toContain('初稿');
  });

  it.each([
    ['zh', zh, '接下来我会直接操作「Keynote」的界面——这件事没有现成的连接器或网页路径可用。'],
    ['en', en, "Next I'll operate Keynote directly on screen — there's no connector or browser route for this."],
  ] as const)('shows the host disclosure once on Team and plain member pages (%s)', async (_locale, t, expected) => {
    translations = t;
    const guiDisclosures = [{ app: 'Keynote', callId: 'keynote-call' }];
    swarmState.agents = [agentOf({
      finalOutput: '',
      contextSnapshot: {
        currentTokens: 1, maxTokens: 100, usagePercent: 1, messageCount: 1, warningLevel: 'normal',
        lastUpdated: 1, tools: [], attachments: [], previews: [], truncatedMessages: 0, guiDisclosures,
      },
    })];
    const detail = { ...ledgerDetail, agents: [{ ...record, finalOutput: '' }] };
    invokeMock.mockImplementation((channel: unknown) => Promise.resolve(
      channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS ? [ledgerRun] : detail,
    ));

    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    const team = render(<MemberConversationView sessionId="session-1" />);
    expect((await screen.findAllByTestId('gui-takeover-disclosure')).map((row) => row.textContent)).toEqual([expected]);
    team.unmount();

    invokeDomainMock.mockResolvedValue(treeSnapshot({
      id: 'plain-agent', role: 'Coder', status: 'running', statusLabel: '', children: [],
      worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [], sources: ['subagentContext'], guiDisclosures,
    }));
    useMemberViewStore.setState({ viewingMemberId: 'plain-agent' });
    render(<MemberConversationView sessionId="session-1" />);
    expect((await screen.findAllByTestId('gui-takeover-disclosure')).map((row) => row.textContent)).toEqual([expected]);
  });

  it.each([
    ['zh', zh, '接下来我会直接操作「Calculator」的界面——这件事没有现成的连接器或网页路径可用。'],
    ['en', en, "Next I'll operate Calculator directly on screen — there's no connector or browser route for this."],
  ] as const)('plain member page and delegation receipt render the same disclosure (%s)', async (_locale, t, expected) => {
    translations = t;
    const guiDisclosures = [{ app: 'Calculator', callId: 'launch-name' }];
    const task: Task = {
      id: 'task-calc',
      sessionId: 'session-1',
      source: 'session_command_center',
      toolCallId: 'call-delegate',
      title: _locale === 'zh' ? '打开计算器并读显示' : 'Check the calculator display',
      status: 'completed',
      createdAt: 1,
      updatedAt: 2,
      events: [],
      outputRefs: [],
      progress: { current: 2, guiDisclosures },
    };
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    useBackgroundTaskStore.setState({ tasks: [task] });
    useMemberViewStore.setState({ viewingMemberId: task.id });

    const member = render(<MemberConversationView sessionId="session-1" />);
    const memberNotice = (await screen.findAllByTestId('gui-takeover-disclosure')).map((row) => row.textContent);
    expect(memberNotice).toEqual([expected]);
    member.unmount();

    const presentation = deriveDelegationPresentation({
      id: 'call-delegate',
      name: 'delegate_task',
      arguments: { title: task.title, task: '打开计算器，读当前显示' },
      result: {
        toolCallId: 'call-delegate',
        success: true,
        output: 'ok',
        metadata: { sessionTask: { tasks: [{ taskId: task.id }] } },
      },
    }, [task], [], t);
    if (!presentation) throw new Error('expected a delegation presentation');
    expect(presentation.guiDisclosures).toEqual(guiDisclosures);
    render(<DelegationReceipt presentation={presentation} />);
    const receiptNotice = screen.getAllByTestId('gui-takeover-disclosure').map((row) => row.textContent);
    expect(receiptNotice).toEqual(memberNotice);
  });

  it('点顶部「← 返回主会话」回主会话', async () => {
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());

    const back = screen.getByTestId('member-view-back');
    expect(back.textContent).toContain(zh.expert.workRecord.backToChat);
    fireEvent.click(back);
    expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('member-conversation-view')).toBeNull());
  });

  it('viewingMemberId 在成员/agentTree/后台任务里都找不到时不渲染', async () => {
    useMemberViewStore.setState({ viewingMemberId: 'ghost-agent' });

    render(<MemberConversationView sessionId="session-1" />);
    await Promise.resolve();
    expect(screen.queryByTestId('member-conversation-view')).toBeNull();
  });

  it('运行中的过程消息只取与这位成员相关的', async () => {
    swarmState.messages = [
      { id: 'm1', from: 'researcher', to: 'lead', content: '口径对完了', timestamp: 1, messageType: 'result' },
      { id: 'm2', from: 'writer', to: 'lead', content: '别人的消息', timestamp: 2, messageType: 'result' },
    ];
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-process-messages')).toBeTruthy());
    expect(screen.getByTestId('member-process-messages').textContent).toContain('口径对完了');
    expect(screen.getByTestId('member-process-messages').textContent).not.toContain('别人的消息');
  });

  // D2（2026-08-05）：成员视图此前只有「任务 + 产出 + 聚合计数」，中间全是黑箱。
  it('滚动显示最近动作：工具名过人话化，最新的在最上面', async () => {
    swarmState.agents = [
      agentOf({
        status: 'running',
        contextSnapshot: {
          currentTokens: 100, maxTokens: 1000, usagePercent: 10, messageCount: 3,
          warningLevel: 'normal', lastUpdated: 1, attachments: [], previews: [], truncatedMessages: 0,
          tools: ['Read', 'Bash'],
        },
      }),
    ];
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-recent-actions')).toBeTruthy());

    const actions = screen.getAllByTestId('member-recent-action');
    expect(actions).toHaveLength(2);
    // 倒序：最后用的工具排最前；且渲染的是人话不是裸工具名
    expect(actions[0].textContent).toBe(zh.toolStepHumanize.bashFallback);
    expect(actions[1].textContent).toBe(zh.toolStepHumanize.readFallback);
    expect(screen.getByTestId('member-recent-actions').textContent).not.toContain('Bash');

    // S3：当前动作置顶高亮 = 最近一条动作
    expect(screen.getByTestId('member-current-action').textContent).toBe(zh.toolStepHumanize.bashFallback);
  });

  it('成员的多条 Bash 各自一行（带人话描述），命令样描述退通用文案、命令不外露', async () => {
    swarmState.agents = [
      agentOf({
        status: 'running',
        contextSnapshot: {
          currentTokens: 100, maxTokens: 1000, usagePercent: 10, messageCount: 3,
          warningLevel: 'normal', lastUpdated: 1, attachments: [], previews: [], truncatedMessages: 0,
          tools: ['Bash'],
          bashSteps: [
            { description: '列出工作区目录内容', command: 'ls -la /tmp/ws' },
            { description: '统计 csv 文件个数', command: 'find /tmp/ws -name "*.csv" | wc -l' },
            { description: 'find /tmp/ws -name x', command: 'find /tmp/ws -name x' },
          ],
        },
      }),
    ];
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-recent-actions')).toBeTruthy());

    const texts = screen.getAllByTestId('member-recent-action').map((node) => node.textContent);
    expect(texts).toEqual([zh.toolStepHumanize.bashFallback, '统计 csv 文件个数', '列出工作区目录内容']);
    expect(screen.getByTestId('member-recent-actions').textContent).not.toContain('/tmp/ws');
  });

  it('还没动手时给空态文案，不留一个空壳区块', async () => {
    mockResearcherRecord({ status: 'running' });
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-recent-actions')).toBeTruthy());
    expect(screen.getByTestId('member-recent-actions').textContent).toContain(zh.expert.memberBar.noRecentActions);
    expect(screen.queryAllByTestId('member-recent-action')).toHaveLength(0);
    // 没有最近动作就不渲染置顶高亮块
    expect(screen.queryByTestId('member-current-action')).toBeNull();
  });

  describe.each([
    { locale: 'zh', t: zh },
    { locale: 'en', t: en },
  ])('ledger-only recent actions ($locale)', ({ t }) => {
    it.each(['completed', 'failed', 'cancelled'] as const)(
      '%s member with 7 tool calls has no empty Recent actions section',
      async (status) => {
        translations = t;
        swarmState.agents = [];
        mockResearcherRecord({ status, toolCalls: 7 });
        useMemberViewStore.setState({ viewingMemberId: 'researcher' });

        render(<MemberConversationView sessionId="session-1" />);
        await screen.findByTestId('member-dispatched-task');
        expect(screen.getByTestId('member-usage').textContent).toContain(
          t === zh ? '7 次工具调用' : '7 tool calls',
        );
        expect(screen.queryByText('还没开始动手')).toBeNull();
        expect(screen.queryByText('Nothing started yet')).toBeNull();
        expect(screen.queryByTestId('member-recent-actions')).toBeNull();
      },
    );

    it('running member without a snapshot shows the localized empty state', async () => {
      translations = t;
      swarmState.agents = [];
      mockResearcherRecord({ status: 'running', toolCalls: 0 });
      useMemberViewStore.setState({ viewingMemberId: 'researcher' });

      render(<MemberConversationView sessionId="session-1" />);
      expect((await screen.findByTestId('member-recent-actions')).textContent).toContain(t.expert.memberBar.noRecentActions);
    });
  });

  it('completed member still shows actions from its live snapshot', async () => {
    swarmState.agents = [agentOf({
      contextSnapshot: {
        currentTokens: 100, maxTokens: 1000, usagePercent: 10, messageCount: 3,
        warningLevel: 'normal', lastUpdated: 1, attachments: [], previews: [], truncatedMessages: 0,
        tools: ['Read'],
      },
    })];
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    expect((await screen.findByTestId('member-recent-action')).textContent).toBe(zh.toolStepHumanize.readFallback);
  });

  // ── S3：普通代理（非 Team 成员）视图 ──

  it('普通代理按 agentTree 节点渲染：任务 / 产出 / 用量 / 当前动作', async () => {
    // 账本里没有这个代理（不是 Team 成员）
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    const node: AgentTreeNode = {
      id: 'agent-9', role: '审阅代理', status: 'running', statusLabel: '正在处理',
      task: '审阅改动', progress: '审阅完成：两处要改',
      lastToolStep: { tool: 'Read', target: '/repo/a.ts', at: 1 },
      children: [], worktreeState: { status: 'none' },
      budgetSummary: { tokensUsed: 1200, toolCalls: 3, costUsd: 0.01 },
      evidenceRefs: [], sources: ['spawnGuard'],
    };
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(treeSnapshot(node));
      return Promise.resolve(null);
    });
    useMemberViewStore.setState({ viewingMemberId: 'agent-9' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.getByTestId('member-dispatched-task').textContent).toContain('审阅改动');
    expect(screen.getByTestId('member-final-output').textContent).toContain('审阅完成：两处要改');
    const usage = screen.getByTestId('member-usage');
    expect(usage.textContent).toContain('3 次工具调用');
    expect(usage.textContent).toContain('1200');
    // 当前动作置顶高亮恒渲染（普通代理 = describeLastToolStep 一句）
    expect(screen.getByTestId('member-current-action').textContent).toContain('读取了 a.ts');
    // 普通代理视图也有返回主会话
    expect(screen.getByTestId('member-view-back')).toBeTruthy();
  });

  // ── N-APPROVAL-PENDING-STATUS-COPY：普通代理页「当前动作」不谎报完成态 ──

  function mailAgentNode(status: AgentTreeNode['status']): AgentTreeNode {
    return {
      id: 'agent-mail', role: '发件代理', status, statusLabel: '正在处理',
      task: '发封问候邮件', children: [],
      lastToolStep: { tool: 'mail_send', at: 1 },
      worktreeState: { status: 'none' },
      budgetSummary: {},
      evidenceRefs: [], sources: ['spawnGuard'],
    };
  }

  async function renderPlainAgent(node: AgentTreeNode): Promise<void> {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(treeSnapshot(node));
      return Promise.resolve(null);
    });
    useMemberViewStore.setState({ viewingMemberId: node.id });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
  }

  it('普通代理审批卡未决：当前动作亮请求词形，不说「发送了邮件」', async () => {
    useAppStore.setState({
      pendingPermissionRequest: {
        id: 'perm-mail-1', type: 'network', tool: 'mail_send', agentId: 'agent-mail', details: {}, timestamp: 1,
      },
      pendingPermissionSessionId: 'session-1',
    });
    await renderPlainAgent(mailAgentNode('running'));

    const row = screen.getByTestId('member-current-action').textContent ?? '';
    expect(row).toContain('请求发送邮件');
    expect(row).not.toContain('发送了邮件');
  });

  it('审批不在场：运行中的连接器写亮「正在…」词形；终态落回完成词形', async () => {
    await renderPlainAgent(mailAgentNode('running'));
    expect(screen.getByTestId('member-current-action').textContent).toContain('正在发送邮件');

    cleanup();
    await renderPlainAgent(mailAgentNode('completed'));
    expect(screen.getByTestId('member-current-action').textContent).toContain('发送了邮件');
  });

  it('已完成的委派任务页逐条列出 Bash 步骤：两条人话 + 一条缺描述退通用文案，命令不外露', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    const task: Task = {
      id: 'task-9', sessionId: 'session-1', source: 'delegate_task', title: '数 csv', summary: '完成', status: 'completed',
      createdAt: 1, updatedAt: 2, durationMs: 1_000, events: [], outputRefs: [],
      progress: {
        lastToolStep: { tool: 'Bash', target: 'du -h /tmp/ws', description: '找出最大的 csv', at: 2 },
        bashSteps: [
          { description: '列出工作区目录内容', command: 'ls -la /tmp/ws' },
          { command: 'find /tmp/ws -name "*.csv" | wc -l' },
          { description: '找出最大的 csv', command: 'du -h /tmp/ws' },
        ],
      },
    };
    useBackgroundTaskStore.setState({ tasks: [task] });
    useMemberViewStore.setState({ viewingMemberId: 'task-9' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-bash-steps')).toBeTruthy());
    const rows = screen.getAllByTestId('member-bash-step').map((node) => node.textContent);
    expect(rows).toEqual(['列出工作区目录内容', zh.toolStepHumanize.bashFallback, '找出最大的 csv']);
    expect(screen.getByTestId('member-bash-steps').textContent).not.toContain('/tmp/ws');
  });

  it('swarm 成员缺描述的 Bash 不消失：显示通用「运行了一条命令」行', async () => {
    swarmState.agents = [
      agentOf({
        status: 'running',
        contextSnapshot: {
          currentTokens: 1, maxTokens: 10, usagePercent: 1, messageCount: 1, warningLevel: 'normal', lastUpdated: 1,
          attachments: [], previews: [], truncatedMessages: 0, tools: ['Bash'],
          bashSteps: [{ description: '列出工作区目录内容', command: 'ls' }, { command: 'wc -l x' }],
        },
      }),
    ];
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-recent-actions')).toBeTruthy());
    expect(screen.getAllByTestId('member-recent-action').map((node) => node.textContent))
      .toEqual([zh.toolStepHumanize.bashFallback, '列出工作区目录内容']);
  });

  it('普通代理按 delegate_task 后台任务渲染：标题 / 摘要 / 产出引用 / 耗时', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    const task: Task = {
      id: 'task-7', sessionId: 'session-1', source: 'delegate_task', title: '核对发布清单',
      summary: '清单已核对', status: 'completed', createdAt: 1, updatedAt: 2, durationMs: 5_000,
      events: [],
      outputRefs: [{ id: 'ref-1', taskId: 'task-7', type: 'file', label: '发布清单.md', createdAt: 2 }],
    };
    useBackgroundTaskStore.setState({ tasks: [task] });
    useMemberViewStore.setState({ viewingMemberId: 'task-7' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.getByTestId('member-dispatched-task').textContent).toContain('核对发布清单');
    expect(screen.getByTestId('member-final-output').textContent).toContain('清单已核对');
    expect(screen.getByTestId('member-output-ref').textContent).toContain('发布清单.md');
    expect(screen.getByTestId('member-usage').textContent).toContain('5 秒');
    // 没有工具步时不渲染虚构的当前动作
    expect(screen.queryByTestId('member-current-action')).toBeNull();
  });

  // ── N-MEDIA-GEN-MUSIC-FALLBACK-FU1：终态任务行的工具失败出路 ──

  function musicFallbackTask(status: Task['status']): Task {
    return {
      id: 'task-music', sessionId: 'session-1', source: 'delegate_task', title: '给视频配背景音乐',
      summary: '音乐生成失败，视频先交付了', status, createdAt: 1, updatedAt: 2,
      events: [], outputRefs: [],
      progress: {
        lastToolStep: { tool: 'music_generate', at: 2 },
        lastToolFailure: {
          tool: 'music_generate', code: 'MUSIC_SERVICE_UNAVAILABLE',
          alternatives: 'zhipu:glm-5.3', at: 2,
        },
      },
    };
  }

  it('终态失败任务带 lastToolFailure：展示中文摘要 + 出路，alternatives 已填', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    useBackgroundTaskStore.setState({ tasks: [musicFallbackTask('failed')] });
    useMemberViewStore.setState({ viewingMemberId: 'task-music' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    const note = screen.getByTestId('member-tool-failure');
    expect(note.textContent).toContain('默认音乐服务（MiniMax）已不可用');
    expect(note.textContent).toContain('可改用已配置的音乐模型：zhipu:glm-5.3');
  });

  it('模型放弃但任务 completed：lastToolFailure 仍在就亮出路', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    useBackgroundTaskStore.setState({ tasks: [musicFallbackTask('completed')] });
    useMemberViewStore.setState({ viewingMemberId: 'task-music' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.getByTestId('member-tool-failure').textContent).toContain('可改用已配置的音乐模型：zhipu:glm-5.3');
  });

  it('运行中的任务不亮出路提示（中间失败步不给用户看）', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    useBackgroundTaskStore.setState({ tasks: [musicFallbackTask('running')] });
    useMemberViewStore.setState({ viewingMemberId: 'task-music' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.queryByTestId('member-tool-failure')).toBeNull();
  });

  it('用户主动取消的任务不叠工具失败叙事', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    useBackgroundTaskStore.setState({ tasks: [musicFallbackTask('cancelled')] });
    useMemberViewStore.setState({ viewingMemberId: 'task-music' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.queryByTestId('member-tool-failure')).toBeNull();
  });

  it('无 lastToolFailure 的终态任务渲染不变：没有出路块', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    const task = musicFallbackTask('failed');
    useBackgroundTaskStore.setState({
      tasks: [{
        ...task,
        progress: { lastToolStep: task.progress?.lastToolStep },
      }],
    });
    useMemberViewStore.setState({ viewingMemberId: 'task-music' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    expect(screen.queryByTestId('member-tool-failure')).toBeNull();
    expect(screen.getByTestId('member-final-output').textContent).toContain('音乐生成失败，视频先交付了');
  });

  // ── N-SUBAGENT-INPUT：给成员补话 / 改道 / 停掉 ──

  function runningMember() {
    swarmState.agents = [agentOf({ status: 'running' })];
    // 账本里也是 running（成员状态以账本为真相源）
    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([{ ...ledgerRun, status: 'running', endedAt: null }]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) {
        return Promise.resolve({ ...ledgerDetail, agents: [{ ...record, status: 'running', endTime: null }, writerRecord] });
      }
      return Promise.resolve(null);
    });
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [] });
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
  }

  async function renderRunningMember(): Promise<void> {
    // 账本详情决定输入条的 runId；先刷完挂载时的异步加载，避免补话后 scope
    // 才从 undefined 切到 run-1，按设计清掉刚收到的回执。
    await act(async () => {
      render(<MemberConversationView sessionId="session-1" />);
    });
    expect(invokeMock).toHaveBeenCalledWith(
      IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL,
      { sessionId: 'session-1', runId: 'run-1' },
    );
  }

  it('运行中的成员：Enter 补话走 sendMemberInput（supplement），回执「已送到」，草稿清空，主对话落一条记录', async () => {
    runningMember();
    invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'next_step', persisted: true });

    await renderRunningMember();
    const input = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    expect(input.placeholder).toBe(zh.expert.memberBar.inputPlaceholder.replace('{name}', '行业研究员'));
    fireEvent.change(input, { target: { value: '顺便把页码加上' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('delivered'));
    expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'sendMemberInput', expect.objectContaining({
      sessionId: 'session-1', runId: 'run-1', memberId: 'researcher', kind: 'expert', message: '顺便把页码加上', mode: 'supplement',
    }));
    expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.receiptDelivered);
    expect(input.value).toBe('');
    const recorded = useSessionStore.getState().messages.find((message) => message.content === '顺便把页码加上');
    expect(recorded?.metadata?.memberInput).toEqual({ memberId: 'researcher', memberName: '行业研究员', mode: 'supplement' });
  });

  it('⌘Enter 改道：mode=redirect，回执说明手头这步做完才改', async () => {
    runningMember();
    invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'next_step', persisted: true });

    await renderRunningMember();
    const input = await screen.findByTestId('member-input');
    fireEvent.change(input, { target: { value: '换成按季度汇总' } });
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true });

    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('redirect_next'));
    expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'sendMemberInput', expect.objectContaining({ mode: 'redirect' }));
    expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.receiptRedirectNextStep);
  });

  it('外部引擎成员：回执是没送到，说明由谁运行，草稿留着', async () => {
    runningMember();
    invokeDomainMock.mockResolvedValue({
      outcome: 'rejected',
      reason: 'external_engine',
      engineLabel: 'Codex CLI',
    });

    await renderRunningMember();
    // 账本详情回来后输入条的 runId 才稳定。先打字的话，scope 切换会把回执清掉。
    await waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith(
        IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL,
        expect.objectContaining({ sessionId: 'session-1', runId: 'run-1' }),
      );
    });
    await act(async () => { await Promise.resolve(); });
    const input = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '再补一句' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('rejected'));
    expect(screen.getByTestId('member-input-receipt').textContent).toContain('这位成员由 Codex CLI 运行，进行中不能补话。等他结束后再问一次。');
    expect(screen.getByTestId('member-input-receipt').textContent).not.toContain('已送到');
    expect(input.value).toBe('再补一句');
  });

  it('没送到（成员已收工）：草稿留着，回执带原因，主对话不落记录', async () => {
    runningMember();
    invokeDomainMock.mockResolvedValue({ outcome: 'rejected', reason: 'finished' });

    await renderRunningMember();
    const input = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '再补一句' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('rejected'));
    expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.rejectFinished);
    expect(input.value).toBe('再补一句');
    expect(useSessionStore.getState().messages).toHaveLength(0);
  });

  it('送到了但主会话没记下：清草稿并提示别重发（重发会让成员执行两次）', async () => {
    runningMember();
    invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'next_step', persisted: false });

    await renderRunningMember();
    const input = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '只执行一次' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(zh.expert.memberBar.sentNotRecorded));
    expect(input.value).toBe('');
    expect(useSessionStore.getState().messages).toHaveLength(0);
  });

  it('切换成员时清草稿，旧发送的结果作废不显示', async () => {
    runningMember();
    swarmState.agents = [agentOf({ status: 'running' }), agentOf({ id: 'writer', name: '撰稿员', role: 'writer', status: 'running' })];
    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([{ ...ledgerRun, status: 'running', endedAt: null }]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) {
        return Promise.resolve({ ...ledgerDetail, agents: [
          { ...record, status: 'running', endTime: null },
          { ...writerRecord, status: 'running', endTime: null },
        ] });
      }
      return Promise.resolve(null);
    });
    let resolveOld: ((value: unknown) => void) | undefined;
    invokeDomainMock.mockImplementation(() => new Promise((resolve) => { resolveOld = resolve; }));

    await renderRunningMember();
    const oldInput = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    fireEvent.change(oldInput, { target: { value: 'A draft' } });
    fireEvent.keyDown(oldInput, { key: 'Enter' });

    useMemberViewStore.setState({ viewingMemberId: 'writer' });
    const newInput = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    await waitFor(() => expect(newInput.value).toBe(''));
    fireEvent.change(newInput, { target: { value: 'B draft' } });

    resolveOld?.({ outcome: 'rejected', reason: 'finished' });
    // 真刷一次（一个微任务不够让 invoke 的 await 落地——变异实测：只 await Promise.resolve() 的断言是瞎的）
    await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 20); }));
    expect(newInput.value).toBe('B draft');
    expect(screen.queryByTestId('member-input-receipt')).toBeNull();

    // 正向对照：同样的刷新时长下，当前成员自己的发送结果是能显示出来的
    invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'next_step', persisted: false });
    fireEvent.keyDown(newInput, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('delivered'));
  });

  it('已完成（done）的可续跑团队成员：展示原地唤醒输入条、不显示停止按钮，可继续发补充要求', async () => {
    invokeDomainMock.mockResolvedValue({ outcome: 'delivered', effect: 'resumed', persisted: true });
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [] });
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    await act(async () => {
      render(<MemberConversationView sessionId="session-1" />);
    });
    const input = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    expect(input.placeholder).toBe(zh.expert.memberBar.resumePlaceholder.replace('{name}', '行业研究员'));
    expect(screen.queryByTestId('member-input-finished')).toBeNull();
    expect(screen.queryByTestId('member-view-stop')).toBeNull();

    fireEvent.change(input, { target: { value: '顺便补一份趋势对比' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('resumed'));
    expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.receiptResumed);
    expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'sendMemberInput', expect.objectContaining({
      sessionId: 'session-1', runId: 'run-1', memberId: 'researcher', kind: 'expert', message: '顺便补一份趋势对比', mode: 'supplement',
    }));
  });

  it('已取消/不可续跑的成员：没有输入框，只留「回主会话再派」，也没有停止按钮', async () => {
    mockResearcherRecord({ status: 'cancelled' });
    swarmState.agents = [agentOf({ status: 'cancelled' })];
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });

    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getByTestId('member-input-finished')).toBeTruthy());
    expect(screen.getByTestId('member-input-finished').textContent)
      .toBe(zh.expert.memberBar.finishedHint.replace('{name}', '行业研究员'));
    expect(screen.queryByTestId('member-input')).toBeNull();
    expect(screen.queryByTestId('member-view-stop')).toBeNull();
    expect(invokeDomainMock).not.toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'sendMemberInput', expect.anything());
  });

  it('顶栏「停掉这位成员」：专家团成员走 swarm:cancel-agent', async () => {
    runningMember();

    await renderRunningMember();
    const stop = await screen.findByTestId('member-view-stop');
    expect(stop.textContent).toContain(zh.expert.memberBar.stopMember);
    fireEvent.click(stop);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
      IPC_CHANNELS.SWARM_CANCEL_AGENT,
      { sessionId: 'session-1', runId: 'run-1', agentId: 'researcher' },
    ));
  });

  it('后台任务：kind=task 不需要 runId，steer 成功回执「已读到」；停掉走 cancelBackgroundTask', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    const task: Task = {
      id: 'task-7', sessionId: 'session-1', source: 'delegate_task', title: '核对发布清单',
      status: 'running', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    };
    useBackgroundTaskStore.setState({ tasks: [task] });
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [] });
    useMemberViewStore.setState({ viewingMemberId: 'task-7' });
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'sendMemberInput') {
        return Promise.resolve({ outcome: 'delivered', effect: 'now', persisted: true });
      }
      if (domain === IPC_DOMAINS.TASK && action === 'cancelBackgroundTask') {
        return Promise.resolve({ cancelled: true });
      }
      return Promise.resolve(null);
    });

    render(<MemberConversationView sessionId="session-1" />);
    const input = await screen.findByTestId('member-input');
    fireEvent.change(input, { target: { value: '优先给业务结论' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('read'));
    expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'sendMemberInput', expect.objectContaining({
      memberId: 'task-7', kind: 'task', runId: undefined, mode: 'supplement',
    }));
    expect(screen.getByTestId('member-input-receipt').textContent).toContain(zh.expert.memberBar.receiptRead);
    // 后台任务路径的主对话记录由运行时以 isMeta 落库，渲染层不另插一条
    expect(useSessionStore.getState().messages).toHaveLength(0);

    fireEvent.click(screen.getByTestId('member-view-stop'));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(
      IPC_DOMAINS.TASK,
      'cancelBackgroundTask',
      { taskId: 'task-7' },
    ));
  });

  it('后台任务排队中送到但记录没写成：清草稿并提示别重发（任务书已经改了，重发会重复追加）', async () => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    const task: Task = {
      id: 'task-8', sessionId: 'session-1', source: 'delegate_task', title: '核对发布清单',
      status: 'queued', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    };
    useBackgroundTaskStore.setState({ tasks: [task] });
    useSessionStore.setState({ currentSessionId: 'session-1', messages: [] });
    useMemberViewStore.setState({ viewingMemberId: 'task-8' });
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => (
      domain === IPC_DOMAINS.AGENT && action === 'sendMemberInput'
        ? Promise.resolve({ outcome: 'delivered', effect: 'queued', persisted: false })
        : Promise.resolve(null)
    ));

    render(<MemberConversationView sessionId="session-1" />);
    const input = await screen.findByTestId('member-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '只执行一次' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain(zh.expert.memberBar.sentNotRecorded));
    expect(input.value).toBe('');
    expect(screen.getByTestId('member-input-receipt').getAttribute('data-state')).toBe('queued');
  });
  describe('产出区渲染 markdown 并折叠长命令输出', () => {
    const lsLines = Array.from({ length: 12 }, (_, n) => `-rw-r--r--  1 u  staff  ${n}00 Nov 1 报表${n}.xlsx`).join('\n');
    const rich = `共找到 **3** 个表格，命令 \`ls -la\` 输出：\n\n\`\`\`\n${lsLines}\n\`\`\`\n`;
    const short = '结果：\n\n```\na.xlsx\nb.xlsx\nc.xlsx\n```\n';

    const plainNode = (progress: string): AgentTreeNode => ({
      id: 'agent-9', role: '审阅代理', status: 'completed', statusLabel: '已完成',
      task: '审阅改动', progress, children: [], worktreeState: { status: 'none' },
      budgetSummary: { tokensUsed: 1, toolCalls: 1, costUsd: 0 }, evidenceRefs: [], sources: ['spawnGuard'],
    });
    const openPlain = async (progress: string) => {
      invokeMock.mockReset();
      invokeMock.mockResolvedValue([]);
      invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
        if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(treeSnapshot(plainNode(progress)));
        return Promise.resolve(null);
      });
      useMemberViewStore.setState({ viewingMemberId: 'agent-9' });
      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    };
    const openExpert = async (finalOutput: string) => {
      const detail = { ...ledgerDetail, agents: [{ ...record, finalOutput }, writerRecord] };
      invokeMock.mockImplementation((channel: unknown) => {
        if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
        if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
        return Promise.resolve(null);
      });
      useMemberViewStore.setState({ viewingMemberId: 'researcher' });
      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
    };
    const expectRendered = () => {
      const box = screen.getByTestId('member-final-output');
      expect(box.textContent).not.toContain('**');
      expect(box.querySelector('strong')?.textContent).toBe('3');
      expect(box.querySelector('code')?.textContent).toBe('ls -la');
      const block = box.querySelector('[data-code-block-lines]') as HTMLElement;
      expect(block.getAttribute('data-code-block-lines')).toBe('12');
      expect(block.getAttribute('data-code-highlighted-lines')).toBe('0');
      expect(box.textContent).not.toContain('报表11.xlsx');
      fireEvent.click(screen.getByText('展开全部 (12 行)'));
      expect(box.textContent).toContain('报表11.xlsx');
      fireEvent.click(screen.getByText('收起'));
      expect(box.textContent).not.toContain('报表11.xlsx');
    };

    it('专家成员分支：markdown 渲染，12 行 ls 默认折叠、点击展开/收起', async () => {
      await openExpert(rich);
      expectRendered();
    });
    it('普通代理分支：markdown 渲染，12 行 ls 默认折叠、点击展开/收起', async () => {
      await openPlain(rich);
      expectRendered();
    });
    it('renders a finished background helper image from its trace instead of its shortened progress', async () => {
      const node: AgentTreeNode = {
        ...plainNode('![Original](uploads/abc…'), background: true,
        task: 'Add the image ![Original](uploads/abc/x.png) to the card.',
      };
      const id = createSwarmTraceStorageId({
        sessionId: 'session-1', runId: createSingleSpawnRunId(node.id), treeId: 'session-1',
      });
      const run = { ...ledgerRun, id, totalAgents: 1 };
      const path = '/abs/.code-agent/uploads/abc/x.png';
      const detail = {
        ...ledgerDetail,
        run: { ...ledgerDetail.run, ...run },
        agents: [{ ...record, runId: id, agentId: node.id, finalOutput: `![Original](${path})` }],
      };
      invokeMock.mockImplementation((channel: unknown) => {
        if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([run]);
        if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
        return Promise.resolve(null);
      });
      invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => (
        domain === IPC_DOMAINS.AGENT && action === 'getTree' ? Promise.resolve(treeSnapshot(node)) : Promise.resolve(null)
      ));
      useMemberViewStore.setState({ viewingMemberId: node.id });
      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => {
        const output = screen.getByTestId('member-final-output');
        expect(output.querySelector('img')?.getAttribute('src')).toBe(`/api/workspace/file?path=${encodeURIComponent(path)}`);
        expect(output.textContent).not.toContain('![');
      });
      expect(screen.getByTestId('member-dispatched-task').textContent).toContain('Add the image Original to the card.');
      expect(screen.getByTestId('member-dispatched-task').textContent).not.toContain('uploads/abc');
    });
    it.each([
      { language: 'zh', report: 'Xiaomi API first-byte timeout (60000ms)', expected: zh.toolStepHumanize.agentFailureReasons.timeout },
      { language: 'zh', report: undefined, expected: zh.toolStepHumanize.agentFailureReasons.timeout },
      { language: 'zh', report: '已保存 decisions.md。', expected: '已保存 decisions.md。' },
      { language: 'en', report: 'first-byte timeout', expected: 'first-byte timeout' },
    ])('shows the stored delegated failure in member details ($language, $report)', async ({ language, report, expected }) => {
      translations = language === 'en' ? en : zh;
      invokeMock.mockResolvedValue([]);
      const task: Task = {
        id: 'session-work-notes', sessionId: 'session-1', source: 'session_command_center', title: 'Meeting notes',
        status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { message: 'first-byte timeout', reason: 'session_command_task_failed' },
        summary: 'first-byte timeout', metadata: { resultMarkdown: report },
      };
      useBackgroundTaskStore.setState({ tasks: [task] });
      useMemberViewStore.setState({ viewingMemberId: task.id });
      render(<MemberConversationView sessionId="session-1" />);
      expect((await screen.findByTestId('member-final-output')).textContent).toContain(expected);
    });
    it('renders a summary-only report as Markdown when resultMarkdown is absent', async () => {
      invokeMock.mockReset();
      invokeMock.mockResolvedValue([]);
      const task: Task = {
        id: 'pricing', sessionId: 'session-1', source: 'session_command_center', title: 'Pricing V2',
        summary: '**Deliverable:** pricing.html __Plans covered: 4__',
        status: 'completed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      };
      useBackgroundTaskStore.setState({ tasks: [task] });
      useMemberViewStore.setState({ viewingMemberId: task.id });
      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => {
        const output = screen.getByTestId('member-final-output');
        expect(output.querySelector('strong')?.textContent).toBe('Deliverable:');
        expect(output.textContent).toContain('Deliverable: pricing.html Plans covered: 4');
        expect(output.textContent).not.toMatch(/\*\*|__/);
      });
    });
    it('delegate_task 后台任务（真实载荷形状）：summary 是 240 字单行，完整结果在 metadata.resultMarkdown，页面不出现孤立 ``` 且 ls 折叠', async () => {
      invokeMock.mockReset();
      invokeMock.mockResolvedValue([]);
      const flat = rich.replace(/\s+/g, ' ').slice(0, 240);
      const task: Task = {
        id: 'task-8', sessionId: 'session-1', source: 'session_command_center', title: '清点 Downloads 里的表格文件',
        summary: flat, status: 'completed', createdAt: 1, updatedAt: 2, durationMs: 5_000,
        metadata: { resultMarkdown: rich.trim() }, events: [], outputRefs: [],
      };
      useBackgroundTaskStore.setState({ tasks: [task] });
      useMemberViewStore.setState({ viewingMemberId: 'task-8' });
      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => expect(screen.getByTestId('member-conversation-view')).toBeTruthy());
      expectRendered();
      expect(screen.getByTestId('member-final-output').textContent).not.toContain('```');
    });
    it('≤5 行的代码块保持展开', async () => {
      await openExpert(short);
      const box = screen.getByTestId('member-final-output');
      expect(box.querySelector('[data-code-block-lines]')?.getAttribute('data-code-highlighted-lines')).toBe('3');
      expect(box.textContent).toContain('c.xlsx');
      expect(screen.queryByText(/展开全部/)).toBeNull();
    });
    it('shows the verified directory refusal in task details without the worker’s setup instructions', async () => {
      invokeMock.mockReset();
      invokeMock.mockResolvedValue([]);
      const task: Task = {
        id: 'task-8', sessionId: 'session-1', source: 'session_command_center', title: '合并周报',
        status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { message: 'Could not add the folder.', verdict: 'directory_no_project' },
        metadata: { resultMarkdown: '先建一个关联项目文件夹的对话再做。' },
      };
      useBackgroundTaskStore.setState({ tasks: [task] });
      useMemberViewStore.setState({ viewingMemberId: task.id });
      render(<MemberConversationView sessionId="session-1" />);
      await waitFor(() => expect(screen.getByText('无法添加所请求的文件夹，因为当前对话没有项目文件夹。')).toBeTruthy());
      expect(screen.getByTestId('member-final-output').textContent).not.toContain('先建一个关联项目文件夹的对话');
      expect(screen.queryByText(zh.expert.workRecord.output)).toBeNull();
      expect(screen.queryByTestId('member-input-finished')).toBeNull();
    });
    it('空产出仍显示无产出文案（两个分支）', async () => {
      await openExpert('');
      expect(screen.getByTestId('member-final-output').textContent).toContain(zh.expert.workRecord.noOutput);
      cleanup();
      await openPlain('');
      expect(screen.getByTestId('member-final-output').textContent).toContain(zh.expert.workRecord.noOutput);
    });
  });
});
