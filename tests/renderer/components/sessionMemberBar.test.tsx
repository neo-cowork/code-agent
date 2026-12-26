// @vitest-environment jsdom
import type { Task } from '@shared/contract/backgroundTask';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '@shared/constants';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { createScopedSwarmAgentId, createSingleSpawnRunId, createSwarmTraceStorageId, type SwarmAgentState } from '../../../src/shared/contract/swarm';
import type { SwarmRunAgentRecord, SwarmRunDetail, SwarmRunListItem } from '../../../src/shared/contract/swarmTrace';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';

const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();
const appState = {
  language: 'zh' as 'zh' | 'en',
  openWorkspacePreview: vi.fn(),
  openWorkbenchTab: vi.fn(),
  workbenchTabs: [] as string[],
};
const swarmState: {
  agents: SwarmAgentState[];
  activeSessionId: string | undefined;
  activeRunId?: string;
  activeTreeId?: string;
  lastEventAt?: number;
} = { agents: [], activeSessionId: undefined };

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: appState.language === 'en' ? en : zh }) }));
vi.mock('../../../src/renderer/stores/appStore', () => {
  // 工厂在组件 import 时求值，早于 const 初始化：必须延迟解引用
  const useAppStore = (selector: (state: typeof appState) => unknown) => selector(appState);
  useAppStore.getState = () => appState;
  return { useAppStore };
});
vi.mock('../../../src/renderer/stores/swarmStore', () => ({ useSwarmStore: (selector: (state: typeof swarmState) => unknown) => selector(swarmState) }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { SessionMemberBar, swarmRunAgentRecordToState } from '../../../src/renderer/components/features/expert/SessionMemberBar';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';

const agents: SwarmRunAgentRecord[] = [
  { runId: 'run-1', agentId: 'researcher', name: '调研员', role: 'researcher', status: 'completed', startTime: 1, endTime: 4_001, durationMs: 4_000, tokensIn: 12, tokensOut: 34, toolCalls: 5, costUsd: 0.002, error: null, failureCategory: null, filesChanged: [], dispatchedTask: '核对数据', finalOutput: `${'完整持久化产出'.repeat(40)} 收尾证据` },
  { runId: 'run-1', agentId: 'writer', name: '撰稿员', role: 'writer', status: 'completed', startTime: 2, endTime: 5_001, durationMs: 3_000, tokensIn: 56, tokensOut: 78, toolCalls: 6, costUsd: 0.003, error: null, failureCategory: null, filesChanged: [] },
];

const run: SwarmRunListItem = {
  id: 'run-1', sessionId: 'session-1', status: 'completed', coordinator: 'parallel', startedAt: 1, endedAt: 5_001, durationMs: 5_000,
  totalAgents: 2, completedCount: 2, failedCount: 0, totalCostUsd: 0.005, totalTokensIn: 68, totalTokensOut: 112, trigger: 'llm-spawn',
};

function mockLedger(detail: SwarmRunDetail, listItem: SwarmRunListItem = run): void {
  invokeMock.mockImplementation((channel: string) => {
    if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([listItem]);
    if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
    return Promise.resolve(null);
  });
}

const completedDetail: SwarmRunDetail = {
  run: { ...run, totalToolCalls: 11, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
  agents,
  events: [],
};

describe('SessionMemberBar（折叠 chip）', () => {
  beforeEach(() => {
    appState.language = 'zh';
    swarmState.agents = [];
    swarmState.activeSessionId = undefined;
    swarmState.activeRunId = undefined;
    swarmState.activeTreeId = undefined;
    swarmState.lastEventAt = undefined;
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    invokeDomainMock.mockReset();
    invokeDomainMock.mockResolvedValue(null);
    appState.openWorkbenchTab.mockReset();
    appState.workbenchTabs = [];
    useComposerStore.setState({ selectedTeamRecipeId: null, standbyExcludedMemberKeys: [] });
    useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
    useMemberViewStore.setState({ viewingMemberId: null });
    useBackgroundTaskStore.setState({ tasks: [] });
    useSessionStore.setState({ sessions: [], currentSessionId: null });
  });
  afterEach(() => cleanup());

  it.each([
    ['文档主题整理', '文档主题整理'],
    ['Document topics', '调研员'],
    ['explore-1', '调研员'],
  ])('persisted parallel chip for %s shows %s', async (name, expected) => {
    const scope = { sessionId: 'session-1', runId: 'team_notes', treeId: 'notes' };
    const id = createSwarmTraceStorageId(scope);
    const item = { ...run, id };
    mockLedger({
      ...completedDetail, run: { ...completedDetail.run, ...item },
      agents: agents.map((agent, index) => ({
        ...agent, runId: id, role: 'explore', name: index ? '周报汇总' : name,
        agentId: createScopedSwarmAgentId(scope, `agent_explore_${index}`),
      })),
    }, item);
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByRole('button', { name: new RegExp(expected) });
    expect(chip.getAttribute('title')).toContain(expected);
    expect(chip.textContent).toContain(expected);
  });

  it.each([
    ['zh', '文档主题整理', '文档主题整理'],
    ['zh', 'Document topics', '调研员'],
    ['zh', 'explore', '调研员'],
    ['en', '文档主题整理', 'Researcher'],
    ['en', 'Document topics', 'Document topics'],
  ] as const)('persisted standalone chip in %s for %s shows %s without a live tree', async (language, name, expected) => {
    appState.language = language;
    const agentId = 'subagent-bg-notes';
    const id = createSwarmTraceStorageId({ sessionId: 'session-1', runId: createSingleSpawnRunId(agentId), treeId: 'notes' });
    const task = '请逐份核对会议记录并按主题归类。'.repeat(10);
    const item = { ...run, id, totalAgents: 1, completedCount: 1 };
    mockLedger({
      ...completedDetail, run: { ...completedDetail.run, ...item },
      agents: [{ ...agents[0], agentId, runId: id, role: 'explore', name, dispatchedTask: task }],
    }, item);
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByRole('button', { name: new RegExp(expected) });
    expect(chip.getAttribute('title')).toContain(expected);
    expect(chip.textContent).toContain(expected);
    expect(chip.textContent).not.toContain(task);
  });

  it('counts the two running helpers and excludes their queued sibling', async () => {
    appState.language = 'en';
    useBackgroundTaskStore.setState({ tasks: ['brief', 'owners', 'review'].map((id) => ({
      id, sessionId: 'session-1', source: 'session_command_center', title: id,
      status: id === 'brief' ? 'queued' : 'running', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
    })) });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain('2 agents working');
    expect(chip.textContent).not.toContain('brief');
  });

  it.each(['zh', 'en'] as const)('failed chip names each failed agent and human reason, and opens experts (%s)', async (language) => {
    appState.language = language;
    useBackgroundTaskStore.setState({ tasks: [
      { id: 'budget-review', sessionId: 'session-1', source: 'delegate_task', title: 'Budget review', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [], failure: { reason: 'tool-unavailable', message: 'missing file' } },
      { id: 'notes-review', sessionId: 'session-1', source: 'delegate_task', title: 'Notes review', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [] },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    const t = language === 'zh' ? zh : en;
    const reason = t.toolStepHumanize.failureCodes['tool-unavailable'];
    const first = language === 'zh' ? `${t.agentRoleLabels.roles.background} 1` : 'Budget review';
    expect(chip.textContent).toContain(language === 'zh' ? '2 个代理 · 失败 · 助手 1' : '2 agents · Failed · Budget review');
    expect(chip.getAttribute('title')).toBe(
      t.chat.delegationReceipt.failureDetail.replace('{status}', first).replace('{reason}', reason) + '\n' + (language === 'zh' ? `${t.agentRoleLabels.roles.background} 2` : t.chat.delegationReceipt.failureDetail.replace('{status}', 'Notes review').replace('{reason}', t.toolStepHumanize.agentFailureReasons.unknown)),
    );
    expect(chip.getAttribute('title')).not.toContain('tool-unavailable');
    fireEvent.click(chip);
    expect(appState.openWorkbenchTab).toHaveBeenCalledWith('experts', { source: 'user' });
  });

  it.each([
    ['zh', 'Extract and summarize contract.pdf', '1 个代理 · 失败 · 助手'],
    ['zh', '提炼合同关键条款', '1 个代理 · 失败 · 提炼合同关键条款'],
    ['zh', 'deepwiki', '1 个代理 · 失败 · deepwiki'],
    ['en', 'Extract and summarize contract.pdf', '1 agent · Failed · Extract and summarize contract.pdf'],
    ['en', '提炼合同关键条款', '1 agent · Failed · Background assistant'],
  ] as const)('failed chip title matrix (%s, %s)', async (language, title, expected) => {
    appState.language = language;
    useBackgroundTaskStore.setState({ tasks: [
      { id: 'one', sessionId: 'session-1', source: 'delegate_task', title, status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [] },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain(expected);
    if (language === 'zh' && title.includes(' ')) expect(chip.textContent).not.toContain(title);
  });

  it('zh chip with two English-titled agents keeps them distinguishable by number', async () => {
    appState.language = 'zh';
    useBackgroundTaskStore.setState({ tasks: [
      { id: 'a', sessionId: 'session-1', source: 'delegate_task', title: 'Compare supplier pricing', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [] },
      { id: 'b', sessionId: 'session-1', source: 'delegate_task', title: 'Summarize meeting notes', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [] },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain('2 个代理 · 失败 · 助手 1');
    expect(chip.getAttribute('title')).toContain('助手 1');
    expect(chip.getAttribute('title')).toContain('助手 2');
  });

  it.each(['zh', 'en'] as const)('restart-interrupted failed chip localizes a Chinese background task title and reason (%s)', async (language) => {
    appState.language = language;
    const title = '供应商定价对比报告';
    useBackgroundTaskStore.setState({ tasks: [
      {
        id: 'pricing-comparison', sessionId: 'session-1', source: 'session_command_center',
        title, status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { reason: 'session_command_task_interrupted_by_restart', message: '任务因应用重启而中断。' },
        summary: '定价对比报告尚未完成，请重新发起任务。',
      },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain(language === 'en'
      ? '1 agent · Failed · Background assistant'
      : `1 个代理 · 失败 · ${title}`);
    expect(chip.getAttribute('title')).toBe(language === 'en'
      ? `Background assistant: ${en.backgroundPanel.interrupted}`
      : `${title}：${zh.backgroundPanel.interrupted}`);
    if (language === 'en') {
      expect(chip.getAttribute('title')).toMatch(/^Background assistant: The app restarted while this background task was still running/);
    }
    expect(chip.getAttribute('title')).not.toContain('session_command_task_interrupted_by_restart');
    expect(chip.getAttribute('title')).not.toContain('interrupted_by_restart');
  });

  // N-FIX-MEMBER-BAR-COLLAPSED-FAILED-NO-REASON：失败行带稳定 failure code 时，
  // 折叠 chip 直接报原因词（步数上限/预算用尽），不笼统报「失败」。
  it.each([
    ['zh', 'step-cap-reached' as const, '1 个代理 · 步数上限 · 提炼合同关键条款'],
    ['en', 'step-cap-reached' as const, '1 agent · Step limit · Read the chain pages'],
    ['zh', 'budget-exhausted' as const, '1 个代理 · 预算用尽 · 提炼合同关键条款'],
    ['en', 'budget-exhausted' as const, '1 agent · Budget exhausted · Read the chain pages'],
    ['zh', 'unknown' as const, '1 个代理 · 失败 · 提炼合同关键条款'],
    ['en', 'unknown' as const, '1 agent · Failed · Read the chain pages'],
  ] as const)('failed chip says the plain reason for task failure code %s (%s)', async (language, reason, expected) => {
    appState.language = language;
    useBackgroundTaskStore.setState({ tasks: [
      {
        id: 'one', sessionId: 'session-1', source: 'delegate_task',
        title: language === 'zh' ? '提炼合同关键条款' : 'Read the chain pages',
        status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { reason, message: 'run ended' },
      },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain(expected);
  });

  it.each(['zh', 'en'] as const)('command-center browser task chip shows the step limit (%s)', async (language) => {
    appState.language = language;
    useBackgroundTaskStore.setState({ tasks: [{
      id: 'hn-digest', sessionId: 'session-1', kind: 'session_command_task', source: 'session_command_center',
      title: language === 'zh' ? '整理科技新闻周报' : 'Write the tech news digest',
      status: 'failed', createdAt: 1, updatedAt: 2, completedAt: 2, events: [], outputRefs: [],
      failure: { reason: 'step-cap-reached', message: 'Reached the step limit.', outcome: { status: 'partial' } },
    }] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain(language === 'zh'
      ? '1 个代理 · 步数上限 · 整理科技新闻周报'
      : '1 agent · Step limit · Write the tech news digest');
    expect(chip.textContent).not.toMatch(/失败|failed/i);
    expect(chip.getAttribute('title')).toContain(language === 'zh'
      ? '这次任务做到步数上限，已停下'
      : 'This task reached its step limit and stopped');
  });

  it.each(['zh', 'en'] as const)('failed chip reads the live agent-tree node failureCode (%s)', async (language) => {
    appState.language = language;
    const failedNode: AgentTreeNode = {
      id: 'agent-9', role: 'background', background: true, status: 'failed', statusLabel: '失败',
      children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [],
      sources: ['spawnGuard'], failureCode: AgentFailureCode.StepCapReached,
      failureReason: 'Max iterations reached (20).',
    };
    const snapshot: AgentTreeSnapshot = {
      generatedAt: 1, roots: [failedNode], nodes: [failedNode],
      summary: {
        total: 1, running: 0, completed: 0, failed: 1, cancelled: 0, blocked: 0,
        withWorktree: 0, ownershipConflicts: [],
      },
    };
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(snapshot);
      return Promise.resolve(null);
    });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain(language === 'zh'
      ? '1 个代理 · 步数上限 · 助手'
      : '1 agent · Step limit · Background assistant'));
  });

  it.each(['zh', 'en'] as const)('failed chip infers step-cap from a persisted member error (%s)', async (language) => {
    appState.language = language;
    const failedAgent: SwarmRunAgentRecord = {
      ...agents[0], status: 'failed', endTime: 4_001,
      error: 'Max iterations reached (20).', failureCategory: null,
    };
    mockLedger(
      { ...completedDetail, agents: [failedAgent] },
      { ...run, totalAgents: 1, completedCount: 0, failedCount: 1 },
    );
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain(language === 'zh'
      ? '1 个代理 · 步数上限 · 调研员'
      : '1 agent · Step limit ·'));
    expect(chip.textContent).not.toContain(language === 'zh' ? '失败' : 'Failed');
  });

  it('failed chip falls back to the generic word when failed rows carry different codes', async () => {
    appState.language = 'zh';
    useBackgroundTaskStore.setState({ tasks: [
      {
        id: 'a', sessionId: 'session-1', source: 'delegate_task', title: '任务甲',
        status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { reason: 'step-cap-reached', message: 'run ended' },
      },
      {
        id: 'b', sessionId: 'session-1', source: 'delegate_task', title: '任务乙',
        status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { reason: 'budget-exhausted', message: 'run ended' },
      },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain('2 个代理 · 失败 · 任务甲');
  });

  it('cancelled chip names the stopped agent, with name only when no reason exists', async () => {
    useBackgroundTaskStore.setState({ tasks: [
      { id: 'budget-review', sessionId: 'session-1', source: 'delegate_task', title: 'Budget review', status: 'cancelled', createdAt: 1, updatedAt: 2, events: [], outputRefs: [] },
    ] });
    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain(' · 助手');
    expect(chip.getAttribute('title')).toBe('助手');
  });

  it('没有团队也没有预选时不渲染', async () => {
    render(<SessionMemberBar sessionId="session-1" />);
    await Promise.resolve();
    expect(screen.queryByTestId('session-member-bar-collapsed')).toBeNull();
  });

  it('空内存时回灌最近团队 run：全员完成文案 + 已汇报 + 头像叠', async () => {
    mockLedger(completedDetail);

    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain('2 个代理 · 完成');
    // 账本完成事件没有文件改动证据时只报已汇报，不谎称已合并
    expect(screen.getByTestId('member-bar-merge-state').textContent).toBe('已汇报');
    // chip 左侧头像叠：专家行走 RoleInitialAvatar
    expect(screen.getByTestId('role-initial-avatar-researcher')).toBeTruthy();
    expect(screen.getByTestId('role-initial-avatar-writer')).toBeTruthy();
  });

  it.each([
    ['zh', '已汇报', '改动已经合到一起了'],
    ['en', 'Reported', 'Changes merged'],
  ] as const)('账本完成事件 filesChanged 为空、角色不是只读时芯片报已汇报而非合到一起了 (%s)', async (lang, expected, forbidden) => {
    appState.language = lang;
    mockLedger(completedDetail);

    render(<SessionMemberBar sessionId="session-1" />);
    const merge = await screen.findByTestId('member-bar-merge-state');
    expect(merge.textContent).toBe(expected);
    expect(merge.textContent).not.toBe(forbidden);
  });

  it('有真实文件改动时芯片仍报合到一起了', async () => {
    const withChanges: SwarmRunDetail = {
      ...completedDetail,
      agents: agents.map((agent) => ({ ...agent, filesChanged: ['src/a.ts'] })),
    };
    mockLedger(withChanges);

    render(<SessionMemberBar sessionId="session-1" />);
    expect((await screen.findByTestId('member-bar-merge-state')).textContent).toBe('改动已经合到一起了');
  });

  it('点 chip 直达右侧「专家」一级页签', async () => {
    mockLedger(completedDetail);

    render(<SessionMemberBar sessionId="session-1" />);
    fireEvent.click(await screen.findByTestId('session-member-bar-collapsed'));

    expect(appState.openWorkbenchTab).toHaveBeenCalledWith('experts', { source: 'user' });
    expect(appState.openWorkbenchTab).toHaveBeenCalledTimes(1);
    expect(appState.openWorkbenchTab).not.toHaveBeenCalledWith('overview', expect.anything());
    // 点 chip 不再进入某个成员的对话页（那是面板行的事）
    expect(useMemberViewStore.getState().viewingMemberId).toBeNull();
  });

  it('实时事件与持久化状态冲突时只展示账本/API 状态', async () => {
    swarmState.activeSessionId = 'session-1';
    swarmState.activeRunId = 'logical-run-1';
    swarmState.activeTreeId = 'tree-1';
    swarmState.lastEventAt = 10;
    swarmState.agents = agents.map((agent) => ({ ...swarmRunAgentRecordToState(agent), status: 'running' }));
    mockLedger(completedDetail);

    render(<SessionMemberBar sessionId="session-1" />);
    // stream 说 running、账本说 completed：chip 文案只信账本
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain('2 个代理 · 完成'));
    expect(chip.textContent).not.toContain('工作中');
    expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL, {
      sessionId: 'session-1',
      runId: createSwarmTraceStorageId({
        sessionId: 'session-1',
        runId: 'logical-run-1',
        treeId: 'tree-1',
      }),
    });
  });

  it('有 working 代理时 chip 报「N 个代理工作中 · 第一个 working 行 当前一句」', async () => {
    const durableAgents: SwarmRunAgentRecord[] = [
      { ...agents[0], status: 'running', endTime: null, durationMs: null },
      agents[1],
    ];
    const detail: SwarmRunDetail = {
      run: { ...run, status: 'running', endedAt: null, completedCount: 1, totalToolCalls: 11, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
      agents: durableAgents,
      events: [],
    };
    mockLedger(detail, { ...run, status: 'running' });

    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain('1 个代理工作中'));
    // 专家行没有真实工具步时只报真实 running 数，不编造当前动作
    expect(chip.textContent).not.toContain('正在整理任务…');
    // 既没全完成也没冲突/卡住 → 不渲染合并态
    expect(screen.queryByTestId('member-bar-merge-state')).toBeNull();
  });

  it('多个 working 时当前一句取第一个 working 行', async () => {
    const durableAgents: SwarmRunAgentRecord[] = [
      { ...agents[0], status: 'running', endTime: null, durationMs: null },
      { ...agents[1], status: 'running', endTime: null, durationMs: null },
    ];
    const detail: SwarmRunDetail = {
      run: { ...run, status: 'running', endedAt: null, completedCount: 0, totalToolCalls: 11, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
      agents: durableAgents,
      events: [],
    };
    mockLedger(detail, { ...run, status: 'running' });

    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain('2 个代理工作中'));
    expect(chip.textContent).not.toContain('正在整理任务…');
  });

  it('单个后台 Agent 也进入成员条，不要求组成两人 Team', async () => {
    const singleAgent = { ...agents[0], status: 'running' as const, endTime: null, durationMs: null };
    const detail: SwarmRunDetail = {
      run: {
        ...run,
        status: 'running',
        endedAt: null,
        totalAgents: 1,
        completedCount: 0,
        totalToolCalls: 0,
        parallelPeak: 1,
        errorSummary: null,
        aggregation: null,
        tags: [],
      },
      agents: [singleAgent],
      events: [],
    };
    mockLedger(detail, { ...run, status: 'running', totalAgents: 1 });

    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain('1 个代理工作中'));
    expect(chip.textContent).not.toContain('正在整理任务…');
  });

  // 预选是我们比 WorkBuddy 多做的一层：还没跑就先让用户看到这个团队由谁组成
  it('预选团队配方时 chip 报「N 个代理待命中」，不带合并态', async () => {
    useAgentRegistryStore.setState({
      entries: [{ id: '牧之', name: '牧之', description: '', source: 'builtin', modelTier: 'balanced', readonly: true, tools: [], profession: '资深产品经理' }],
      isLoaded: true,
    });
    useTeamRecipeStore.setState({
      recipes: [{ id: 'r1', name: '上线评审', description: '', category: 'automation', lead: { roleId: '牧之', briefTemplate: '汇总 {topic}' }, members: [{ roleId: '溯真', taskTemplate: '调研 {topic}' }] }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'r1' });

    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    expect(chip.textContent).toContain('2 个代理待命中');
    // 待命态不假装在干活、也没有「合没合」可报
    expect(chip.textContent).not.toContain('工作中');
    expect(screen.queryByTestId('member-bar-merge-state')).toBeNull();
    // 待命名单的头像仍走角色三级回落
    expect(screen.getByTestId('role-initial-avatar-牧之')).toBeTruthy();
    expect(screen.getByTestId('role-initial-avatar-溯真')).toBeTruthy();
  });

  // 刀 1（N-NAMEDMATE）：成员条头像三级回落——真人头像资产 → 角色 icon（RoleIcon）→ 首字兜底
  it('待命名单头像：无资产有 icon 渲染 RoleIcon 不渲染首字，无 icon 才首字兜底', async () => {
    useAgentRegistryStore.setState({
      entries: [
        { id: 'researcher', name: '调研员', description: '', source: 'builtin', modelTier: 'balanced', readonly: true, tools: [], profession: '研究调研', icon: 'Microscope' },
        { id: 'writer', name: '撰稿员', description: '', source: 'builtin', modelTier: 'balanced', readonly: true, tools: [] },
      ],
      isLoaded: true,
    });
    useTeamRecipeStore.setState({
      recipes: [{ id: 'r1', name: '上线评审', description: '', category: 'automation', members: [{ roleId: 'researcher', taskTemplate: '调研 {topic}' }, { roleId: 'writer', taskTemplate: '写作 {topic}' }] }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'r1' });

    render(<SessionMemberBar sessionId="session-1" />);
    await screen.findByTestId('session-member-bar-collapsed');

    const iconAvatar = await screen.findByTestId('role-initial-avatar-researcher');
    expect(iconAvatar.querySelector('svg')).toBeTruthy();
    expect(iconAvatar.textContent).toBe('');

    const initialAvatar = screen.getByTestId('role-initial-avatar-writer');
    expect(initialAvatar.querySelector('svg')).toBeNull();
    expect(initialAvatar.textContent).toBe('W');
  });

  it('有真人头像资产的角色仍渲染头像图（资产档优先于 icon）', async () => {
    useAgentRegistryStore.setState({
      entries: [{ id: '牧之', name: '牧之', description: '', source: 'builtin', modelTier: 'balanced', readonly: true, tools: [], profession: '资深产品经理', icon: 'ClipboardList' }],
      isLoaded: true,
    });
    useTeamRecipeStore.setState({
      recipes: [{ id: 'r1', name: '上线评审', description: '', category: 'automation', members: [{ roleId: '牧之', taskTemplate: '评审 {topic}' }] }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'r1' });

    render(<SessionMemberBar sessionId="session-1" />);
    await screen.findByTestId('session-member-bar-collapsed');

    const avatar = await screen.findByTestId('role-initial-avatar-牧之');
    expect(avatar.tagName).toBe('IMG');
  });

  it('把持久化成员记录映射为工作记录所需的实时状态', () => {
    expect(swarmRunAgentRecordToState(agents[0])).toMatchObject({
      id: 'researcher', name: '调研员', role: 'researcher', status: 'completed',
      tokenUsage: { input: 12, output: 34 }, toolCalls: 5, cost: 0.002, finalOutput: expect.stringContaining('收尾证据'),
    });
  });

  // N-UI-CRON-RUN-RECORD-CLEAR（B）：定时任务运行会话本身已有首条气泡下的状态行，
  // 终态下的「1 个代理 · 完成 / 失败」既是内部话又重复，隐藏 chip；若有后台代理仍在跑则保留；普通会话不变。
  it('定时任务运行记录会话（已挂状态行）：终态「1 个代理 · 完成 / 失败」隐藏，不重复报状态', async () => {
    const cronSession = {
      id: 'session-1',
      title: '[Schedule] 每日日程检查',
      origin: { kind: 'cron' as const, id: 'job-1' },
      createdAt: 1,
      updatedAt: 2,
    } as Partial<SessionWithMeta> as SessionWithMeta;
    useSessionStore.setState({ sessions: [cronSession], currentSessionId: 'session-1' });
    const singleCompleted = { ...agents[0], status: 'completed' as const };
    mockLedger(
      { ...completedDetail, agents: [singleCompleted] },
      { ...run, totalAgents: 1, completedCount: 1 },
    );

    render(<SessionMemberBar sessionId="session-1" />);
    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL, expect.anything()));
    expect(screen.queryByTestId('session-member-bar-collapsed')).toBeNull();
  });

  it('定时任务运行记录会话：若确实还有超出主运行的后台代理仍在工作中，保留 chip', async () => {
    const cronSession = {
      id: 'session-1',
      title: '[Schedule] 每日日程检查',
      origin: { kind: 'cron' as const, id: 'job-1' },
      createdAt: 1,
      updatedAt: 2,
    } as Partial<SessionWithMeta> as SessionWithMeta;
    useSessionStore.setState({ sessions: [cronSession], currentSessionId: 'session-1' });
    const singleRunning = { ...agents[0], status: 'running' as const, endTime: null, durationMs: null };
    mockLedger(
      { ...completedDetail, run: { ...completedDetail.run, status: 'running', endedAt: null }, agents: [singleRunning] },
      { ...run, status: 'running', totalAgents: 1, completedCount: 0 },
    );

    render(<SessionMemberBar sessionId="session-1" />);
    const chip = await screen.findByTestId('session-member-bar-collapsed');
    await waitFor(() => expect(chip.textContent).toContain('1 个代理工作中'));
  });

  function background(id: string, status: Task['status'], laneKey = id, start = 1): Task {
    return {
      id, sessionId: 'session-1', source: 'session_command_center', title: id, status,
      createdAt: start, updatedAt: start + 1, completedAt: start + 1, events: [], outputRefs: [],
      metadata: { laneKey, submissionKey: id },
    };
  }

  async function renderTasks(...tasks: Task[]) {
    useBackgroundTaskStore.getState().setTasks(tasks);
    render(<SessionMemberBar sessionId="session-1" />);
    return screen.findByTestId('session-member-bar-collapsed');
  }

  it.each(['zh', 'en'] as const)('shows only success after a cancelled retry in %s', async (language) => {
    appState.language = language;
    const chip = await renderTasks(background('first', 'cancelled', 'notes'), background('retry', 'completed', 'notes', 3));
    const expected = language === 'zh' ? '1 个代理 · 完成' : '1 agent · Done';
    expect(chip.textContent).toContain(expected);
    expect(chip.title).toContain(expected);
    expect(chip.textContent + chip.title).not.toMatch(/取消|cancel/i);
  });

  it('retains cancellation without a retry and lets the user dismiss an all-cancelled bar', async () => {
    const chip = await renderTasks(background('notes', 'cancelled'));
    expect(chip.textContent).toContain('1 个代理 · 已取消');
    expect(chip.className).toContain('opacity-75');
    const dismiss = screen.getByTestId('session-member-bar-dismiss');
    fireEvent.click(dismiss);
    expect(screen.queryByTestId('session-member-bar-collapsed')).toBeNull();
  });

  it.each(['zh', 'en'] as const)('counts unrelated outcomes in %s', async (language) => {
    appState.language = language;
    const chip = await renderTasks(background('report', 'completed', 'report', 3), background('notes', 'cancelled'));
    const expected = language === 'zh' ? '2 个代理 · 1 个已取消 · 1 个完成' : '2 agents · 1 Cancelled · 1 Done';
    expect(chip.textContent).toBe(expected + '›');
  });

  it.each(['zh', 'en'] as const)('counts multiple agents under one status label in %s', async (language) => {
    appState.language = language;
    const chip = await renderTasks(background('notes', 'cancelled'), background('report', 'completed'), background('archive', 'completed'));
    expect(chip.textContent).toBe(language === 'zh'
      ? '3 个代理 · 1 个已取消 · 2 个完成›'
      : '3 agents · 1 Cancelled · 2 Done›');
  });

  it('orders failure before cancellation and success', async () => {
    const chip = await renderTasks(background('report', 'completed'), background('notes', 'cancelled'), background('archive', 'failed'));
    expect(chip.textContent).toBe('3 个代理 · 1 个失败 · 1 个已取消 · 1 个完成›');
  });

  it('uses the panel label in mixed counts and keeps the failed name and step limit in the tooltip', async () => {
    const chip = await renderTasks(background('report', 'completed'), {
      ...background('整理科技新闻周报', 'failed'), kind: 'session_command_task',
      failure: { reason: 'step-cap-reached', message: 'Reached the step limit.', outcome: { status: 'partial' } },
    });
    expect(chip.textContent).toBe('2 个代理 · 1 个失败 · 1 个完成›');
    expect(chip.title).toContain('整理科技新闻周报');
    expect(chip.title).toContain('这次任务做到步数上限，已停下');
  });

  it('keeps the incomplete deletion reason after mixed counts', async () => {
    const chip = await renderTasks(background('report', 'completed'), {
      ...background('archive', 'failed'), failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'incomplete' },
    });
    expect(chip.textContent).toMatch(/2 个代理 · 1 个未完成 · 1 个完成.*删除没有成功，文件还在/);
  });
});
