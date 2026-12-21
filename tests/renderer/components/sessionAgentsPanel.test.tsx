// @vitest-environment jsdom
// ============================================================================
// SessionAgentsPanel - 右侧「本会话的代理」面板（N-L6-AGENTVIEW S2）
// 成员条 pill 展开态搬进面板的断言（停止全部 / token / standby × / 行级停）都落在这里。
// ============================================================================
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import type { ToolCall } from '../../../src/shared/contract';
import { en } from '../../../src/renderer/i18n/en';
import { DelegationReceipt } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { zh } from '../../../src/renderer/i18n/zh';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { createSingleSpawnRunId, createSwarmTraceStorageId } from '../../../src/shared/contract/swarm';
import type { SwarmAgentContextSnapshot, SwarmAgentState } from '../../../src/shared/contract/swarm';
import type { SwarmRunAgentRecord, SwarmRunDetail, SwarmRunListItem } from '../../../src/shared/contract/swarmTrace';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';

let language: 'zh' | 'en' = 'zh';
const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();
const appState = {
  get language() { return language; },
  setWorkbenchCollapsed: vi.fn(),
  pendingPermissionRequest: null as { resolved?: boolean; agentId?: string; runId?: string } | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, Array<{ resolved?: boolean; agentId?: string; runId?: string }>>,
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: language === 'zh' ? zh : en }) }));
vi.mock('../../../src/renderer/stores/appStore', () => {
  // 工厂在组件 import 时求值，早于 const 初始化：必须延迟解引用
  const useAppStore = (selector: (state: typeof appState) => unknown) => selector(appState);
  useAppStore.getState = () => appState;
  return { useAppStore };
});
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { SessionAgentsPanel } from '../../../src/renderer/components/TaskPanel/SessionAgentsPanel';
import { useSwarmStore } from '../../../src/renderer/stores/swarmStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useTeamRecipeStore } from '../../../src/renderer/stores/teamRecipeStore';
import { useAgentRegistryStore } from '../../../src/renderer/stores/agentRegistryStore';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useVoiceCallStore } from '../../../src/renderer/stores/voiceCallStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';

const record = (overrides: Partial<SwarmRunAgentRecord>): SwarmRunAgentRecord => ({
  runId: 'run-1', agentId: 'researcher', name: '调研员', role: 'researcher', status: 'completed',
  startTime: 1, endTime: 4_001, durationMs: 4_000, tokensIn: 12, tokensOut: 34, toolCalls: 5, costUsd: 0.002,
  error: null, failureCategory: null, filesChanged: [], ...overrides,
});

/** swarmStore 流状态里的活成员（contextSnapshot.lastUpdated 是会随真实进展前进的活锚点）。 */
const liveSnapshot = (lastUpdated: number): SwarmAgentContextSnapshot => ({
  currentTokens: 100, maxTokens: 1_000, usagePercent: 10, messageCount: 2, warningLevel: 'normal',
  lastUpdated, tools: [], attachments: [], previews: [], truncatedMessages: 0,
});

const liveAgentState = (overrides: Partial<SwarmAgentState> = {}): SwarmAgentState => ({
  id: 'researcher', name: '调研员', role: 'researcher', status: 'running', iterations: 1,
  ...overrides,
});

const ledgerRun: SwarmRunListItem = {
  id: 'run-1', sessionId: 'session-1', status: 'completed', coordinator: 'parallel', startedAt: 1, endedAt: 5_001, durationMs: 5_000,
  totalAgents: 2, completedCount: 2, failedCount: 0, totalCostUsd: 0.005, totalTokensIn: 68, totalTokensOut: 112, trigger: 'llm-spawn',
};

function mockLedger(agents: SwarmRunAgentRecord[], runOverrides: Partial<SwarmRunListItem> = {}): void {
  const item = { ...ledgerRun, ...runOverrides };
  const detail: SwarmRunDetail = {
    run: { ...item, totalToolCalls: 11, parallelPeak: 2, errorSummary: null, aggregation: null, tags: [] },
    agents,
    events: [],
  };
  invokeMock.mockImplementation((channel: string) => {
    if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([item]);
    if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(detail);
    return Promise.resolve(null);
  });
}

function treeNode(overrides: Partial<AgentTreeNode>): AgentTreeNode {
  return {
    id: 'agent-9', role: '审阅代理', status: 'running', statusLabel: '正在处理',
    children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [],
    sources: ['spawnGuard'], ...overrides,
  };
}

function snapshotOf(nodes: AgentTreeNode[], conflicts: AgentTreeSnapshot['summary']['ownershipConflicts'] = []): AgentTreeSnapshot {
  return {
    generatedAt: 1,
    roots: nodes,
    nodes,
    summary: {
      total: nodes.length, running: 0, completed: 0, failed: 0, cancelled: 0, blocked: 0,
      withWorktree: 0, ownershipConflicts: conflicts,
    },
  };
}

function mockTree(snapshot: AgentTreeSnapshot | null): void {
  invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
    if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(snapshot);
    return Promise.resolve(null);
  });
}

function backgroundTask(overrides: Partial<Task>): Task {
  return {
    id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: '核对发布清单',
    status: 'running', createdAt: 1, updatedAt: 2, events: [], outputRefs: [], ...overrides,
  };
}

describe('SessionAgentsPanel', () => {
  it.each([
    ['zh', '未完成', '完成', '删除没有成功，文件还在'],
    ['en', 'Incomplete', 'Done', 'The files are still there because the deletion did not succeed'],
  ] as const)('shows incomplete and its reason on the %s task badge, and keeps the success badge', async (lang, incomplete, done, reason) => {
    language = lang;
    useBackgroundTaskStore.setState({ tasks: [
      backgroundTask({ id: 'delete-failed', status: 'failed', failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'rm output' } }),
      backgroundTask({ id: 'delete-done', status: 'completed' }),
      backgroundTask({ id: 'cron:missing', kind: 'cron', source: 'cron', status: 'completed', metadata: { cronStatus: 'incomplete' } }),
    ] });
    render(<SessionAgentsPanel />);
    const failed = (await screen.findByTestId('agents-panel-status-delete-failed')).textContent ?? '';
    expect(failed).toContain(incomplete);
    expect(failed).toContain(reason);
    expect(failed.replace(incomplete, '')).not.toMatch(/完成|completed|\bdone\b/i);
    expect(screen.getByTestId('agents-panel-status-delete-done').textContent).toBe(done);
    expect(screen.getByTestId('agents-panel-status-cron:missing').textContent).toBe(incomplete);
  });

  beforeEach(() => {
    language = 'zh';
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    invokeDomainMock.mockReset();
    invokeDomainMock.mockResolvedValue(null);
    appState.setWorkbenchCollapsed.mockReset();
    appState.pendingPermissionRequest = null;
    appState.pendingPermissionSessionId = null;
    appState.queuedPermissionRequests = {};
    useSwarmStore.setState({ activeSessionId: undefined, activeRunId: undefined, activeTreeId: undefined, lastEventAt: undefined, eventLog: [], agents: [] });
    useSessionStore.setState({ sessions: [], currentSessionId: 'session-1' });
    useComposerStore.setState({ selectedTeamRecipeId: null, standbyExcludedMemberKeys: [] });
    useTeamRecipeStore.setState({ recipes: [], isLoaded: true });
    useAgentRegistryStore.setState({ entries: [], isLoaded: true });
    useMemberViewStore.setState({ viewingMemberId: null });
    useVoiceCallStore.getState().reset();
    useBackgroundTaskStore.setState({ tasks: [] });
    (window as unknown as { domainAPI?: unknown }).domainAPI = undefined;
  });
  afterEach(() => cleanup());

  describe.each(['zh', 'en'] as const)('failure reasons in %s', (uiLanguage) => {
    beforeEach(() => { language = uiLanguage; });

    function assertReason(actual: string | null | undefined, code: AgentFailureCode) {
      const text = (uiLanguage === 'zh' ? zh : en).toolStepHumanize;
      const copy = { ...text.failureCodes, ...text.agentFailureReasons }[code];
      expect(actual).toBe(copy);
      expect(actual).not.toMatch(uiLanguage === 'en' ? /[\u3400-\u9fff]/ : /[A-Za-z]{2,}/);
    }

    // Intentionally use the other UI language as the host fallback to catch old raw reads.
    function failedNode(code?: AgentFailureCode): AgentTreeNode {
      return treeNode({
        role: 'background', background: true, status: 'failed', task: 'Review notes', failureCode: code,
        failureReason: uiLanguage === 'en' ? '主机返回的失败原因' : 'Host failure reason.',
      });
    }

    function receipt(node: AgentTreeNode) {
      const call: ToolCall = {
        id: 'spawn-notes', name: 'spawn_agent', arguments: { task: 'Review notes' },
        result: { toolCallId: 'spawn-notes', success: false, metadata: { agentId: node.id } },
      };
      const presentation = deriveDelegationPresentation(call, [], [node]);
      expect(presentation).not.toBeNull();
      return presentation!;
    }

    it.each(Object.values(AgentFailureCode))('panel localizes %s through real row assembly', async (code) => {
      mockTree(snapshotOf([failedNode(code)]));
      render(<SessionAgentsPanel />);
      const status = await screen.findByTestId('agents-panel-status-agent-9');
      const prefix = (uiLanguage === 'zh' ? zh : en).expert.memberBar.panel.status.failed + (uiLanguage === 'zh' ? '：' : ': ');
      expect(status.textContent?.startsWith(prefix)).toBe(true);
      assertReason(status.textContent?.slice(prefix.length), code);
      const panel = screen.getByTestId('session-agents-panel');
      if (uiLanguage === 'en') {
        expect(panel.textContent).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u);
        expect(panel.textContent).toContain('Background assistant');
      } else {
        expect(panel.textContent).toContain('助手');
      }
    });

    it.each(Object.values(AgentFailureCode))('derived delegation receipt localizes %s', (code) => {
      render(<DelegationReceipt presentation={receipt(failedNode(code))} />);
      assertReason(screen.getByTestId('delegation-failure').textContent, code);
    });

    it('preserves uncoded English reasons while localizing Chinese host diagnostics', async () => {
      const node = failedNode();
      mockTree(snapshotOf([node]));
      useBackgroundTaskStore.setState({ tasks: [backgroundTask({
        status: 'failed', failure: { message: 'Original task reason' }, toolCallId: 'delegate-notes',
      })] });
      render(<SessionAgentsPanel />);
      expect((await screen.findByTestId('agents-panel-status-agent-9')).textContent).toContain(uiLanguage === 'zh' ? node.failureReason : en.toolStepHumanize.agentFailureReasons.unknown);
      expect(screen.getByTestId('agents-panel-status-task-1').textContent).toContain('Original task reason');
      const view = render(<DelegationReceipt presentation={receipt(node)} />);
      expect(view.getByTestId('delegation-failure').textContent).toBe(uiLanguage === 'zh' ? node.failureReason : en.toolStepHumanize.agentFailureReasons.unknown);
      view.unmount();
      const call: ToolCall = {
        id: 'delegate-notes', name: 'delegate_task', arguments: {},
        result: { toolCallId: 'delegate-notes', success: true },
      };
      const presentation = deriveDelegationPresentation(call, useBackgroundTaskStore.getState().tasks, []);
      expect(presentation).not.toBeNull();
      render(<DelegationReceipt presentation={presentation!} />);
      expect(screen.getByTestId('delegation-failure').textContent).toBe('Original task reason');
    });

    it.each(['Original task reason', 'The supplier portal timed out after accepting the draft', '  The source document is locked  '])('preserves readable English reason %s in agent and task rows', async (reason) => {
      mockTree(snapshotOf([{ ...failedNode(), failureReason: reason }]));
      useBackgroundTaskStore.setState({ tasks: [backgroundTask({
        title: 'Compare supplier pricing', status: 'failed', failure: { message: reason },
      })] });
      render(<SessionAgentsPanel />);
      const prefix = (uiLanguage === 'zh' ? zh : en).expert.memberBar.panel.status.failed + (uiLanguage === 'zh' ? '：' : ': ');
      expect((await screen.findByTestId('agents-panel-status-agent-9')).textContent).toBe(prefix + reason);
      expect(screen.getByTestId('agents-panel-status-task-1').textContent).toBe(prefix + reason);
    });

    it('keeps two English background tasks distinguishable: verbatim in en, numbered generic names in zh', async () => {
      mockTree(snapshotOf([]));
      useBackgroundTaskStore.setState({ tasks: [
        backgroundTask({ title: 'Compare supplier pricing', status: 'failed', failure: { message: 'Original task reason' } }),
        backgroundTask({ id: 'task-2', title: 'Summarize meeting notes', status: 'running' }),
      ] });
      render(<SessionAgentsPanel />);
      const status = await screen.findByTestId('agents-panel-status-task-1');
      expect(status.textContent).toContain('Original task reason');
      const panelText = screen.getByTestId('session-agents-panel').textContent;
      if (uiLanguage === 'zh') {
        expect(panelText).not.toContain('Compare supplier pricing');
        expect(panelText).not.toContain('Summarize meeting notes');
        expect(panelText).toContain('助手 1');
        expect(panelText).toContain('助手 2');
      } else {
        expect(panelText).toContain('Compare supplier pricing');
        expect(panelText).toContain('Summarize meeting notes');
      }
    });

    it.each(['父任务已经结束', '未登记的失败', undefined])('localizes missing-code task failure and summary %s', async (reason) => {
      mockTree(snapshotOf([]));
      useBackgroundTaskStore.setState({ tasks: [backgroundTask({
        title: '供应商对比', status: 'failed', summary: '任务失败，耗时两分钟',
        ...(reason ? { failure: { message: reason } } : {}),
      })] });
      render(<SessionAgentsPanel />);
      const status = await screen.findByTestId('agents-panel-status-task-1');
      expect(status.textContent).toContain(uiLanguage === 'zh'
        ? reason || zh.expert.memberBar.panel.status.failed
        : reason === '父任务已经结束' ? 'The parent task has already ended' : en.toolStepHumanize.agentFailureReasons.unknown);
      if (uiLanguage === 'en') expect(screen.getByTestId('session-agents-panel').textContent).not.toMatch(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u);
    });

    it('shows a coded reason even without a host fallback', () => {
      render(<DelegationReceipt presentation={receipt({ ...failedNode(AgentFailureCode.Timeout), failureReason: undefined })} />);
      assertReason(screen.getByTestId('delegation-failure').textContent, AgentFailureCode.Timeout);
    });

    it('does not create a delegation receipt for the invalid wait before node registration', () => {
      const call: ToolCall = {
        id: 'invalid-wait', name: 'spawn_agent', arguments: { foregroundBlockingBudgetMs: 1_200_000 },
        result: { toolCallId: 'invalid-wait', success: false, metadata: { failureCode: AgentFailureCode.InvalidArguments } },
      };
      expect(deriveDelegationPresentation(call, [], [])).toBeNull();
    });
  });

  it('没有代理时给空态', async () => {
    render(<SessionAgentsPanel />);
    await Promise.resolve();
    expect(screen.getByTestId('agents-panel-empty').textContent).toBe('这个会话还没有代理');
  });

  it('账本成员铺成专家行，点行进该成员的对话视图', async () => {
    mockLedger([record({}), record({ agentId: 'writer', name: '撰稿员', role: 'writer' })]);

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.getByTestId('agents-panel-row-writer')).toBeTruthy();
    expect(screen.getByTestId('agents-panel-status-researcher').textContent).toBe('完成');
    // 账本完成事件没有文件改动证据时只报已汇报，不谎称已合并
    expect(screen.getByTestId('agents-panel-merge-state').textContent).toBe('2 个代理已汇报');

    fireEvent.click(screen.getByTestId('agents-panel-open-researcher'));
    expect(useMemberViewStore.getState().viewingMemberId).toBe('researcher');
  });

  it.each([
    ['zh', '2 个代理已汇报', '2 个代理的改动已经合到一起了'],
    ['en', '2 agents reported in', 'Changes from 2 agents are merged'],
  ] as const)('账本 filesChanged 为空、角色不是只读时面板报已汇报而非合到一起了 (%s)', async (lang, expected, forbidden) => {
    language = lang;
    mockLedger([record({ filesChanged: [] }), record({ agentId: 'writer', name: '撰稿员', role: 'writer', filesChanged: [] })]);

    render(<SessionAgentsPanel />);
    const merge = await screen.findByTestId('agents-panel-merge-state');
    expect(merge.textContent).toBe(expected);
    expect(merge.textContent).not.toBe(forbidden);
  });

  it('两个只读 explore 完成且无改动后面板是已汇报', async () => {
    mockLedger([
      record({ agentId: 'explore-1', name: '探查员', role: 'explore', filesChanged: [] }),
      record({ agentId: 'explore-2', name: '复核员', role: 'explorer', filesChanged: [] }),
    ]);

    render(<SessionAgentsPanel />);
    const merge = await screen.findByTestId('agents-panel-merge-state');
    expect(merge.textContent).toBe('2 个代理已汇报');
    expect(merge.textContent).not.toContain('合到一起');
  });

  it('有真实文件改动时面板仍报合到一起了', async () => {
    mockLedger([
      record({ filesChanged: ['src/a.ts'] }),
      record({ agentId: 'writer', name: '撰稿员', role: 'writer', filesChanged: ['src/b.ts'] }),
    ]);

    render(<SessionAgentsPanel />);
    expect((await screen.findByTestId('agents-panel-merge-state')).textContent).toBe('2 个代理的改动已经合到一起了');
  });

  it('已取消成员使用 outcomeWords 徽标词且不可再停', async () => {
    mockLedger([record({ status: 'cancelled', error: 'cancelled' })], {
      status: 'cancelled',
      endedAt: 5_001,
      completedCount: 0,
    });

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.getByTestId('agents-panel-status-researcher').textContent).toBe('已取消');
    expect(screen.queryByTestId('agents-panel-stop-researcher')).toBeNull();
    expect(screen.queryByTestId('agents-panel-stop-all')).toBeNull();
  });

  it('行状态文案：工作中 / 失败（带原因）/ 等你回应，不带工具步人话', async () => {
    mockLedger([record({ status: 'running', endTime: null, durationMs: null })]);
    mockTree(snapshotOf([
      treeNode({ id: 'agent-failed', role: '失败代理', status: 'failed', statusLabel: '遇到问题', failureReason: '可用预算已经用完' }),
      treeNode({
        id: 'agent-blocked',
        role: '阻塞代理',
        status: 'blocked',
        statusLabel: '被阻塞',
        lastToolStep: { tool: 'Read', target: '/repo/secret-narration.md', at: 1 },
      }),
    ]));

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.getByTestId('agents-panel-status-researcher').textContent).toBe('工作中');
    expect(screen.getByTestId('agents-panel-status-agent-failed').textContent).toBe('失败：可用预算已经用完');
    expect(screen.getByTestId('agents-panel-status-agent-blocked').textContent).toBe('等你回应');
    expect(screen.getByTestId('agents-panel-row-agent-blocked').textContent).not.toContain('secret-narration.md');
    // 有 waiting 行 → 顶部报「卡住了」
    expect(screen.getByTestId('agents-panel-merge-state').textContent).toBe('一个代理卡住了在等你');
  });

  it('审批点名的代理行显示等你确认', async () => {
    appState.pendingPermissionSessionId = 'session-1';
    appState.pendingPermissionRequest = { agentId: 'agent-blocked', resolved: false };
    mockTree(snapshotOf([
      treeNode({ id: 'agent-blocked', role: '阻塞代理', status: 'running', statusLabel: '正在处理' }),
    ]));

    render(<SessionAgentsPanel />);
    expect((await screen.findByTestId('agents-panel-status-agent-blocked')).textContent).toBe('等你确认');
  });

  it('delegate_task 后台任务成 kind task 行，带「后台」badge', async () => {
    useBackgroundTaskStore.setState({ tasks: [backgroundTask({})] });

    render(<SessionAgentsPanel />);
    const row = await screen.findByTestId('agents-panel-row-task-1');
    expect(row.textContent).toContain('核对发布清单');
    expect(row.textContent).toContain('后台');
    expect(screen.getByTestId('agents-panel-status-task-1').textContent).toBe('工作中');
  });

  // 助手自报 failed、宿主又已有更具体的判决（等不到批准）：成员栏行保留宿主那一句，
  // 不被「补上缺少的内容后再试」的通用句盖掉。
  it.each([
    ['zh', '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。'],
    ['en', 'The background task could not finish: an action that needed your approval was never approved, so it stopped.'],
  ] as const)('助手自报失败但宿主已有更具体的判决：%s 成员栏行保留宿主那一句', async (lang, sentence) => {
    language = lang;
    useBackgroundTaskStore.setState({ tasks: [
      backgroundTask({
        status: 'failed',
        failure: {
          message: sentence, reason: 'session_command_task_failed',
          outcome: { status: 'failed', reason: '没批准' }, verdict: 'approval_timeout',
        },
      }),
    ] });

    render(<SessionAgentsPanel />);
    const status = (await screen.findByTestId('agents-panel-status-task-1')).textContent ?? '';
    expect(status).toContain(sentence);
    expect(status).not.toMatch(/补上缺少的内容|Add what is missing/);
    // 助手的 reason 是中文，en 界面的行里一个字都不能带出来
    if (lang === 'en') expect(status).not.toMatch(/[一-鿿]/);
  });

  it('「清除已结束」按钮：有终态后台任务行才出现，zh/en 文案都渲染；运行中任务不触发', async () => {
    useBackgroundTaskStore.setState({ tasks: [backgroundTask({})] });
    const { unmount } = render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-task-1');
    expect(screen.queryAllByTestId('agents-panel-clear-finished')).toHaveLength(0);
    unmount();

    useBackgroundTaskStore.setState({ tasks: [backgroundTask({ status: 'cancelled', completedAt: 3 })] });
    const zhRender = render(<SessionAgentsPanel />);
    expect((await screen.findByTestId('agents-panel-clear-finished')).textContent).toBe('清除已结束');
    zhRender.unmount();

    language = 'en';
    render(<SessionAgentsPanel />);
    expect((await screen.findByTestId('agents-panel-clear-finished')).textContent).toBe('Clear finished');
  });

  it('已被清除的后台任务（台账打了面板隐藏标记）不进面板，但仍留在共享 tasks 里', async () => {
    const dismissed = backgroundTask({ id: 'task-gone', status: 'cancelled', completedAt: 3, metadata: { panelDismissed: true } });
    useBackgroundTaskStore.setState({ tasks: [dismissed, backgroundTask({ id: 'task-live' })] });
    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-task-live');
    expect(screen.queryByTestId('agents-panel-row-task-gone')).toBeNull();
    expect(screen.queryAllByTestId('agents-panel-clear-finished')).toHaveLength(0);
    expect(useBackgroundTaskStore.getState().tasks.map((t) => t.id)).toContain('task-gone');
  });

  it('行级停：专家行走 swarm:cancel-agent（带 activeRunId）', async () => {
    useSwarmStore.setState({ activeRunId: 'logical-run-1' });
    mockLedger([record({ status: 'running', endTime: null, durationMs: null })]);
    invokeMock.mockImplementation((channel: string) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([{ ...ledgerRun, status: 'running' }]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) {
        return Promise.resolve({
          run: { ...ledgerRun, status: 'running', endedAt: null, totalToolCalls: 0, parallelPeak: 1, errorSummary: null, aggregation: null, tags: [] },
          agents: [record({ status: 'running', endTime: null, durationMs: null })],
          events: [],
        } satisfies SwarmRunDetail);
      }
      if (channel === IPC_CHANNELS.SWARM_CANCEL_AGENT) return Promise.resolve(true);
      return Promise.resolve(null);
    });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('agents-panel-stop-researcher'));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_CANCEL_AGENT, {
      sessionId: 'session-1',
      runId: 'logical-run-1',
      agentId: 'researcher',
    }));
  });

  it('stops a standalone background helper through its session-scoped handle even when it has a team row', async () => {
    const agentId = 'background-helper';
    const runId = createSwarmTraceStorageId({ sessionId: 'session-1', runId: createSingleSpawnRunId(agentId), treeId: 'tree-1' });
    mockLedger([record({ agentId, runId, status: 'running' })], { id: runId, status: 'running' });
    invokeDomainMock.mockImplementation((_domain: unknown, action: unknown) => {
      if (action === 'getTree') return Promise.resolve(snapshotOf([treeNode({ id: agentId, background: true })]));
      if (action === 'closeAgent') return Promise.resolve({ cancelled: true });
      return Promise.resolve(null);
    });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('agents-panel-stop-background-helper'));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'closeAgent', {
      agentId, sessionId: 'session-1',
    }));
    expect(invokeMock).not.toHaveBeenCalledWith(IPC_CHANNELS.SWARM_CANCEL_AGENT, expect.anything());
  });

  it('行级停：普通代理走 agent.closeAgent，后台任务走 task.cancelBackgroundTask', async () => {
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') {
        return Promise.resolve(snapshotOf([treeNode({})]));
      }
      if (action === 'closeAgent' || action === 'cancelBackgroundTask') {
        return Promise.resolve({ cancelled: true });
      }
      return Promise.resolve(null);
    });
    useBackgroundTaskStore.setState({ tasks: [backgroundTask({})] });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('agents-panel-stop-agent-9'));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'closeAgent', {
      agentId: 'agent-9',
      sessionId: 'session-1',
    }));

    fireEvent.click(screen.getByTestId('agents-panel-stop-task-1'));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.TASK, 'cancelBackgroundTask', {
      taskId: 'task-1',
    }));
  });

  it('真实 buildAgentRows shell 行收到 cancelled:false 时显示停止提示', async () => {
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(snapshotOf([]));
      if (domain === IPC_DOMAINS.TASK && action === 'cancelBackgroundTask') {
        return Promise.resolve({ cancelled: false });
      }
      return Promise.resolve(null);
    });
    useBackgroundTaskStore.setState({
      tasks: [backgroundTask({
        id: 'shell:row-false',
        kind: 'shell',
        source: 'shell',
        title: 'sleep 600',
        metadata: { originalTaskId: 'row-false' },
      })],
    });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('agents-panel-stop-shell:row-false'));

    const hint = await screen.findByTestId('agents-panel-stop-hint-shell:row-false');
    expect(hint.textContent).toContain('这个任务已经结束或无法停止');
  });

  it('真实 buildAgentRows shell 行遇到 IPC rejection 时显示停止提示', async () => {
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(snapshotOf([]));
      if (domain === IPC_DOMAINS.TASK && action === 'cancelBackgroundTask') {
        return Promise.reject(new Error('transport closed'));
      }
      return Promise.resolve(null);
    });
    useBackgroundTaskStore.setState({
      tasks: [backgroundTask({
        id: 'shell:row-error',
        kind: 'shell',
        source: 'shell',
        title: 'sleep 600',
        metadata: { originalTaskId: 'row-error' },
      })],
    });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('agents-panel-stop-shell:row-error'));

    const hint = await screen.findByTestId('agents-panel-stop-hint-shell:row-error');
    expect(hint.textContent).toContain('这个任务已经结束或无法停止');
  });

  it('停止全部对所有可停行走各自通道', async () => {
    useSwarmStore.setState({ activeRunId: 'logical-run-1' });
    const running = record({ status: 'running', endTime: null, durationMs: null });
    invokeMock.mockImplementation((channel: string) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([{ ...ledgerRun, status: 'running' }]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) {
        return Promise.resolve({
          run: { ...ledgerRun, status: 'running', endedAt: null, totalToolCalls: 0, parallelPeak: 1, errorSummary: null, aggregation: null, tags: [] },
          agents: [running],
          events: [],
        } satisfies SwarmRunDetail);
      }
      if (channel === IPC_CHANNELS.SWARM_CANCEL_AGENT) return Promise.resolve(true);
      return Promise.resolve(null);
    });
    mockTree(snapshotOf([treeNode({})]));

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('agents-panel-stop-all'));

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(IPC_CHANNELS.SWARM_CANCEL_AGENT, {
      sessionId: 'session-1', runId: 'logical-run-1', agentId: 'researcher',
    }));
    await waitFor(() => expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'closeAgent', {
      agentId: 'agent-9', sessionId: 'session-1',
    }));
  });

  it('无可停行时不渲染停止全部', async () => {
    mockLedger([record({}), record({ agentId: 'writer', name: '撰稿员', role: 'writer' })]);

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.queryByTestId('agents-panel-stop-all')).toBeNull();
  });

  it('关闭按钮收起右栏', async () => {
    render(<SessionAgentsPanel />);
    fireEvent.click(screen.getByTestId('agents-panel-close'));
    expect(appState.setWorkbenchCollapsed).toHaveBeenCalledWith(true);
  });

  it('所有权冲突铺冲突列表 + 顶部报冲突态', async () => {
    mockLedger([record({}), record({ agentId: 'writer', name: '撰稿员', role: 'writer' })]);
    mockTree(snapshotOf([], [{ path: 'src/host/agent/foo.ts', ownerAgentId: 'researcher', requesterAgentId: 'writer' }]));

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.getByTestId('agents-panel-merge-state').textContent).toBe('有 1 处改到了同一个地方，需要你定用哪个 →');
    const conflicts = screen.getByTestId('agents-panel-conflicts');
    expect(conflicts.textContent).toContain('调研员 和 撰稿员 都改了 foo.ts');
  });

  // 从成员条搬来：standby 成员的 × 排除（原来在 pill 上）
  it('待命成员行的 × 把该成员排除出本次预选，配方预选本身保留', async () => {
    useTeamRecipeStore.setState({
      recipes: [{ id: 'r1', name: '上线评审', description: '', category: 'automation', lead: { roleId: '牧之', briefTemplate: '汇总 {topic}' }, members: [{ roleId: '溯真', taskTemplate: '调研 {topic}' }, { roleId: '青禾', taskTemplate: '写作 {topic}' }] }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'r1' });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('member-standby-remove-青禾'));

    await waitFor(() => expect(screen.queryByTestId('member-standby-remove-青禾')).toBeNull());
    expect(useComposerStore.getState().standbyExcludedMemberKeys).toEqual(['青禾']);
    expect(useComposerStore.getState().selectedTeamRecipeId).toBe('r1');
    expect(screen.getByTestId('member-standby-remove-牧之')).toBeTruthy();
    expect(screen.getByTestId('member-standby-remove-溯真')).toBeTruthy();
  });

  it('待命成员 × 到最后一个不剩时整团取消预选', async () => {
    useTeamRecipeStore.setState({
      recipes: [{ id: 'r1', name: '上线评审', description: '', category: 'automation', lead: { roleId: '牧之', briefTemplate: '汇总 {topic}' }, members: [{ roleId: '溯真', taskTemplate: '调研 {topic}' }] }],
      isLoaded: true,
    });
    useComposerStore.setState({ selectedTeamRecipeId: 'r1' });

    render(<SessionAgentsPanel />);
    fireEvent.click(await screen.findByTestId('member-standby-remove-牧之'));
    fireEvent.click(await screen.findByTestId('member-standby-remove-溯真'));

    await waitFor(() => expect(screen.getByTestId('agents-panel-empty')).toBeTruthy());
    expect(useComposerStore.getState().selectedTeamRecipeId).toBeNull();
    expect(useComposerStore.getState().standbyExcludedMemberKeys).toEqual([]);
  });

  it('讨论流事件非空时出现折叠开关，展开内嵌 DiscussionStream', async () => {
    mockLedger([record({})]);
    useSwarmStore.setState({
      eventLog: [{ id: 'e1', type: 'swarm:agent:message', timestamp: 1, title: '调研员发言', summary: '口径对完了', tone: 'neutral', agentId: 'researcher' }],
    });

    render(<SessionAgentsPanel />);
    const toggle = await screen.findByTestId('agents-panel-events-toggle');
    expect(toggle.textContent).toContain('讨论流 · 1 条');
    expect(screen.queryByTestId('agents-panel-events')).toBeNull();

    fireEvent.click(toggle);
    expect(screen.getByTestId('agents-panel-events')).toBeTruthy();
  });

  it('durable run 有数据时底部给 token 与耗时', async () => {
    mockLedger([record({})], { totalTokensIn: 1500, totalTokensOut: 500, startedAt: 1, endedAt: 5_001 });

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    const usage = screen.getByTestId('agents-panel-usage');
    expect(usage.textContent).toContain('2.0K');
    expect(usage.textContent).toContain('5 秒');
  });

  // ==========================================================================
  // N-FIX-WF-STALL-SPAWN-AGENT：spawn_agent 静默子代理的行级「暂无进展」软提示。
  // 阈值 WORKFLOW_STALL_THRESHOLDS.N_SOFT_MS。锚点只认活源（r4）：专家行 = 同 id 流状态
  // 的 contextSnapshot.lastUpdated（SessionMemberBar 经 swarmStore 只读订阅装配）与并入
  // 节点的 lastToolStep.at 取最新；账本记录/startTime 不充当进展，无活源 fail-closed。
  // ==========================================================================
  it('活锚点静默超 2 分钟：working 行尾出现「暂无进展」，锚点前进（新进展）即清掉', async () => {
    mockLedger(
      [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 300_000 })],
      { status: 'running' },
    );
    useSwarmStore.setState({ agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 130_000) })] });

    render(<SessionAgentsPanel />);
    // 活锚点 >2 分钟：行尾软提示（复用 workflowStall.quiet 词条），状态行自身文案不被叠字
    const quiet = await screen.findByTestId('agents-panel-quiet-researcher');
    expect(quiet.textContent).toContain('暂无进展');
    expect(screen.getByTestId('agents-panel-status-researcher').textContent).toBe('工作中');

    // 流状态刷出新进展（contextSnapshot.lastUpdated 前进）→ 提示消失
    useSwarmStore.setState({ agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 5_000) })] });
    await waitFor(() => expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull());
  });

  it('working 但活锚点在 2 分钟内：不报「暂无进展」', async () => {
    mockLedger(
      [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 300_000 })],
      { status: 'running' },
    );
    useSwarmStore.setState({ agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 60_000) })] });

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
  });

  // r4 回归（ai-review）：账本记录经 swarmRunAgentRecordToState 不带 contextSnapshot，
  // member 的活锚点必须来自同 id 的 swarmStore 流状态（contextSnapshot.lastUpdated）；
  // 只锚 startTime 会把「跑了 >2 分钟但 10 秒前刚有进展」的成员误报成「暂无进展」。
  it('r4 回归：正在干活（活锚点 10s 前）的成员跑了 >2 分钟也不报「暂无进展」', async () => {
    mockLedger(
      [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 200_000 })],
      { status: 'running' },
    );
    useSwarmStore.setState({ agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 10_000) })] });

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
  });

  it('r4：只有账本记录（无活源）不报「暂无进展」（fail-closed，不回落 startTime）', async () => {
    mockLedger(
      [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 130_000 })],
      { status: 'running' },
    );

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-researcher');
    expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
  });

  it('等审批的行不报「暂无进展」（hold 优先于 quiet）', async () => {
    appState.pendingPermissionSessionId = 'session-1';
    appState.pendingPermissionRequest = { agentId: 'researcher', resolved: false };
    mockLedger(
      [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 300_000 })],
      { status: 'running' },
    );
    // 活锚点同样静默 >2 分钟：没有 hold 本该报——hold 才是压住提示的那个
    useSwarmStore.setState({ agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 130_000) })] });

    render(<SessionAgentsPanel />);
    expect((await screen.findByTestId('agents-panel-status-researcher')).textContent).toBe('等你确认');
    expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
  });

  // r4：并入专家行的节点，其 lastToolStep.at 必须算进展；node.updatedAt 不算（心跳风险）。
  it('成员行无流状态时由并入节点的 lastToolStep.at 当锚点：old 报、前进即清；updatedAt 不参与', async () => {
    mockLedger(
      [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 300_000 })],
      { status: 'running' },
    );
    // 无 swarmStore 活源；节点 lastToolStep.at 静默 130s，updatedAt 故意刷得很新（诱错源）
    mockTree(snapshotOf([treeNode({
      id: 'researcher', role: 'researcher',
      lastToolStep: { tool: 'Read', at: Date.now() - 130_000 },
      updatedAt: Date.now() - 5_000,
    })]));

    render(<SessionAgentsPanel />);
    const quiet = await screen.findByTestId('agents-panel-quiet-researcher');
    expect(quiet.textContent).toContain('暂无进展');

    // 节点工具步前进（新工具调用）→ 提示消失（树快照 3s 轮询，放宽 waitFor 超时）
    mockTree(snapshotOf([treeNode({
      id: 'researcher', role: 'researcher',
      lastToolStep: { tool: 'Read', at: Date.now() - 5_000 },
      updatedAt: Date.now() - 5_000,
    })]));
    useSwarmStore.setState({ lastEventAt: Date.now() });
    await waitFor(() => expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull(), { timeout: 6_000 });
  });

  // r1：前台 spawn_agent 渲染的是 agentTree 节点行（无 member）。锚点 = lastToolStep.at ?? updatedAt ?? createdAt。
  it('agentTree 节点行静默超 2 分钟：出现「暂无进展」', async () => {
    mockTree(snapshotOf([treeNode({ updatedAt: Date.now() - 130_000 })]));

    render(<SessionAgentsPanel />);
    const quiet = await screen.findByTestId('agents-panel-quiet-agent-9');
    expect(quiet.textContent).toContain('暂无进展');
    expect(screen.getByTestId('agents-panel-status-agent-9').textContent).toBe('工作中');
  });

  it('agentTree 节点行 2 分钟内有进展（lastToolStep 较新）：不报', async () => {
    mockTree(snapshotOf([treeNode({
      updatedAt: Date.now() - 300_000,
      lastToolStep: { tool: 'Read', at: Date.now() - 30_000 },
    })]));

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-agent-9');
    expect(screen.queryByTestId('agents-panel-quiet-agent-9')).toBeNull();
  });

  it('agentTree 节点行没有任何锚点：fail-closed 不报', async () => {
    mockTree(snapshotOf([treeNode({})]));

    render(<SessionAgentsPanel />);
    await screen.findByTestId('agents-panel-row-agent-9');
    expect(screen.queryByTestId('agents-panel-quiet-agent-9')).toBeNull();
  });

  it('agentTree 节点行等审批：不报', async () => {
    appState.pendingPermissionSessionId = 'session-1';
    appState.pendingPermissionRequest = { agentId: 'agent-9', resolved: false };
    mockTree(snapshotOf([treeNode({ updatedAt: Date.now() - 130_000 })]));

    render(<SessionAgentsPanel />);
    expect((await screen.findByTestId('agents-panel-status-agent-9')).textContent).toBe('等你确认');
    expect(screen.queryByTestId('agents-panel-quiet-agent-9')).toBeNull();
  });

  // N-WF-STALL-SPAWN-AGENT-APPROVAL-VERIFY：审批等待期不报；放行后重开完整 120s 窗口（假时钟）。
  describe('审批放行后的提示窗口', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('等审批 5 分钟全程无提示；放行 tick 不闪，放行 120s 内不报，满 120s 才报', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      appState.pendingPermissionSessionId = 'session-1';
      appState.pendingPermissionRequest = { agentId: 'researcher', resolved: false };
      mockLedger(
        [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 300_000 })],
        { status: 'running' },
      );
      useSwarmStore.setState({ agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 130_000) })] });

      render(<SessionAgentsPanel />);
      expect((await screen.findByTestId('agents-panel-status-researcher')).textContent).toBe('等你确认');
      const tick = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };

      for (let i = 0; i < 60; i += 1) {
        await tick(5_000); // 共 300s
        expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
      }

      // 用户点允许：请求清空，hold 掉下来；锚点仍是 7 分钟前
      appState.pendingPermissionRequest = null;
      await tick(5_000);
      expect(screen.getByTestId('agents-panel-status-researcher').textContent).toBe('工作中');
      expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();

      await tick(110_000); // 放行后约 115s
      expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
      await tick(15_000); // 放行后约 130s
      expect(screen.getByTestId('agents-panel-quiet-researcher').textContent).toContain('暂无进展');
    });
  });
  // N-WF-STALL-SPAWN-AGENT-REST1：10 分钟「很久没动静」档，替换 quiet（不叠加），Stop 同时醒目。
  describe('很久没动静（long 档）', () => {
    afterEach(() => { vi.useRealTimers(); });

    it('节点行静默 601s：只出 long 不出 quiet，Stop 变危险色，点击走 closeAgent 且行变已停止', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      let snapshot = snapshotOf([treeNode({ updatedAt: Date.now() - 119_000 })]);
      invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => {
        if (domain === IPC_DOMAINS.AGENT && action === 'getTree') return Promise.resolve(snapshot);
        if (action === 'closeAgent') return Promise.resolve({ cancelled: true });
        return Promise.resolve(null);
      });
      render(<SessionAgentsPanel />);
      const tick = async (ms: number) => { await act(async () => { vi.advanceTimersByTime(ms); }); };
      await screen.findByTestId('agents-panel-row-agent-9');
      expect(screen.queryByTestId('agents-panel-quiet-agent-9')).toBeNull();
      expect(screen.queryByTestId('agents-panel-long-agent-9')).toBeNull();

      await tick(10_000); // 129s
      expect(screen.getByTestId('agents-panel-quiet-agent-9').textContent).toContain('暂无进展');
      expect(screen.queryByTestId('agents-panel-long-agent-9')).toBeNull();
      expect(screen.getByTestId('agents-panel-stop-agent-9').classList.contains('text-badge-danger')).toBe(false);

      for (let i = 0; i < 48; i += 1) await tick(10_000); // 609s
      expect(screen.getByTestId('agents-panel-long-agent-9').textContent).toContain('很久没动静');
      expect(screen.queryByTestId('agents-panel-quiet-agent-9')).toBeNull();
      const stop = screen.getByTestId('agents-panel-stop-agent-9');
      expect(stop.classList.contains('text-badge-danger')).toBe(true);

      snapshot = snapshotOf([treeNode({ status: 'cancelled', statusLabel: '已取消', updatedAt: Date.now() })]);
      fireEvent.click(stop);
      await tick(0);
      expect(invokeDomainMock).toHaveBeenCalledWith(IPC_DOMAINS.AGENT, 'closeAgent', {
        agentId: 'agent-9',
        sessionId: 'session-1',
      });
      await tick(10_000);
      expect(screen.queryByTestId('agents-panel-long-agent-9')).toBeNull();
      expect(screen.queryByTestId('agents-panel-stop-agent-9')).toBeNull();
      expect(screen.getByTestId('agents-panel-status-agent-9').textContent).not.toBe('工作中');
    });

    it('专家行活锚点静默 601s：出 long，Stop 走 SWARM_CANCEL_AGENT', async () => {
      invokeMock.mockReset();
      mockLedger(
        [record({ status: 'running', endTime: null, durationMs: null, startTime: Date.now() - 900_000 })],
        { status: 'running' },
      );
      const base = invokeMock.getMockImplementation()!;
      invokeMock.mockImplementation((channel: string, ...rest: unknown[]) => (
        channel === IPC_CHANNELS.SWARM_CANCEL_AGENT ? Promise.resolve(true) : base(channel, ...rest)
      ));
      useSwarmStore.setState({
        activeRunId: 'logical-run-1',
        agents: [liveAgentState({ contextSnapshot: liveSnapshot(Date.now() - 601_000) })],
      });

      render(<SessionAgentsPanel />);
      expect((await screen.findByTestId('agents-panel-long-researcher')).textContent).toContain('很久没动静');
      expect(screen.queryByTestId('agents-panel-quiet-researcher')).toBeNull();
      const stop = screen.getByTestId('agents-panel-stop-researcher');
      expect(stop.classList.contains('text-badge-danger')).toBe(true);
      fireEvent.click(stop);
      await waitFor(() => expect(invokeMock).toHaveBeenCalledWith(
        IPC_CHANNELS.SWARM_CANCEL_AGENT,
        { sessionId: 'session-1', runId: 'logical-run-1', agentId: 'researcher' },
      ));
    });
  });
});
