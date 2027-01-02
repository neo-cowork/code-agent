// ============================================================================
// agentRows 单测（N-L6-AGENTVIEW）：九态→四态全表 + 三源合并去重
// ============================================================================
import { afterEach, describe, expect, it } from 'vitest';
import { createSingleSpawnRunId, createSwarmTraceStorageId } from '../../../src/shared/contract/swarm';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import type { AgentTreeNode } from '../../../src/shared/contract/agentTree';
import type { LastToolStep, Task } from '../../../src/shared/contract/backgroundTask';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { applyMemberHolds, buildAgentRows, type MemberRowSource } from '../../../src/renderer/utils/agentRows';

afterEach(() => useAppStore.setState({ language: 'zh' }));

const step: LastToolStep = { tool: 'Read', target: '/repo/a.ts', at: 1 };

function member(overrides: Partial<MemberRowSource>): MemberRowSource {
  return {
    key: 'researcher', roleId: 'researcher', name: '调研员',
    status: 'running', isLead: false, ...overrides,
  };
}

function node(overrides: Partial<AgentTreeNode>): AgentTreeNode {
  return {
    id: 'agent-9', role: '审阅代理', status: 'running', statusLabel: '正在处理',
    children: [], worktreeState: { status: 'none' }, budgetSummary: {}, evidenceRefs: [],
    sources: ['spawnGuard'], ...overrides,
  };
}

function task(overrides: Partial<Task>): Task {
  return {
    id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: '核对发布清单',
    status: 'running', createdAt: 1, updatedAt: 2, events: [], outputRefs: [], ...overrides,
  };
}

/** 九态→四态只在 agentRows 内部一处；对外只经 buildAgentRows 可见，所以全表走公共入口。 */
function rowStatusOf(status: string) {
  return buildAgentRows({
    members: [],
    tasks: ['paused', 'waiting_input', 'stalled', 'expired', 'orphaned'].includes(status)
      ? [task({ status: status as Task['status'] })] : [],
    nodes: ['paused', 'waiting_input', 'stalled', 'expired', 'orphaned'].includes(status)
      ? [] : [node({ id: `n-${status}`, status: status as AgentTreeNode['status'] })],
  })[0]?.status;
}

describe('agentRowStatus 九态→四态全表（经 buildAgentRows）', () => {
  it.each([
    ['queued', 'working'],
    ['running', 'working'],
    ['running-recovered', 'working'],
    ['paused', 'working'],
    ['unknown', 'working'],
    ['waiting_input', 'waiting'],
    ['stalled', 'waiting'],
    ['blocked', 'waiting'],
    ['completed', 'done'],
    ['cancelled', 'cancelled'],
    ['failed', 'failed'],
    ['killed', 'failed'],
    ['dead-log-only', 'failed'],
    ['expired', 'failed'],
    ['orphaned', 'failed'],
  ] as const)('%s → %s', (input, expected) => {
    expect(rowStatusOf(input)).toBe(expected);
  });

  it('unrecognized tree states cannot claim a live assistant', () => {
    expect(rowStatusOf('some-future-status')).toBe('failed');
  });
});

describe('buildAgentRows 三源合并去重', () => {
  it.each(['en', 'zh'] as const)('keeps the user’s handoff subject in the %s panel', (language) => {
    useAppStore.setState({ language });
    const title = 'What time is it on the server';
    const handoff = task({
      source: 'session_command_center', toolCallId: 'host-handoff:turn', title,
      metadata: { shortName: 'What is', titleFromUser: true },
    });
    const rows = buildAgentRows({ members: [], nodes: [], tasks: [handoff] });
    expect(rows[0].displayName ?? rows[0].name).toBe(title);
  });

  it('keeps localized short names for model tasks and draft deletion', () => {
    useAppStore.setState({ language: 'en' });
    const tasks = [
      task({ source: 'session_command_center', title: 'Review quarterly totals', metadata: { shortName: 'Review totals' } }),
      task({ id: 'draft', source: 'session_command_center', toolCallId: 'host-handoff:turn',
        title: 'Delete notes.md', metadata: { shortName: 'Delete draft' } }),
    ];
    expect(buildAgentRows({ members: [], nodes: [], tasks }).map(row => row.name))
      .toEqual(['Review totals', 'Delete draft']);
  });

  it.each(['shell', 'pty'] as const)('shows the %s process once when its helper launched it', (source) => {
    const helper = task({
      id: 'helper-task', source: 'session_command_center', title: '准备本地预览',
      metadata: { childRunId: 'helper-node', shortName: '启动网页' },
      progress: { bashSteps: [{ callId: 'launch-call', command: 'npm run preview' }] },
    });
    const shell = task({
      id: `${source}:preview`, source, title: '本地预览服务', toolCallId: 'launch-call',
      metadata: { shortName: 'npm' },
    });
    const nodes = [node({ id: 'helper-node' })];
    expect(buildAgentRows({ members: [], nodes, tasks: [helper, shell] })).toEqual([
      expect.objectContaining({ key: shell.id, name: '本地预览服务', stoppable: true, task: shell }),
    ]);
    const second = { ...shell, id: `${source}:other-preview`, toolCallId: 'other-call' };
    expect(buildAgentRows({ members: [], nodes, tasks: [helper, shell, second] }).map((row) => row.key))
      .toEqual([shell.id, second.id]);
    expect(buildAgentRows({ members: [], nodes, tasks: [helper, { ...shell, sessionId: 'session-2' }] })
      .map((row) => row.key)).toEqual(['helper-node', shell.id]);
  });

  it('keeps the helper of a command stopped by its time limit, although an earlier process of it ran', () => {
    const helper = task({
      id: 'helper-task', source: 'session_command_center', title: '助手收尾（命令已超时停止）', metadata: { commandTimedOut: true },
      progress: { bashSteps: [{ callId: 'early', command: 'npm run preview' }, { callId: 'backup', command: './weekly.sh' }] },
    });
    const early = task({ id: 'shell:early', source: 'shell', title: '本地预览服务', toolCallId: 'early' });
    const stopped = task({ id: 'shell:backup', source: 'shell', title: '备份', toolCallId: 'backup', status: 'failed' });
    expect(buildAgentRows({ members: [], nodes: [], tasks: [helper, early, stopped] }).map((row) => row.key)).toEqual([helper.id, early.id]);
  });

  it.each(['running', 'completed'] as const)('keeps the row of a command its time limit ended when the helper went on and is %s', (status) => {
    const helper = task({
      id: 'helper-task', source: 'session_command_center', title: '备份', status,
      progress: { bashSteps: [{ callId: 'backup', command: './weekly.sh' }, { callId: 'again', command: './weekly.sh' }], lastToolStep: { tool: 'Process', callId: 'poll', at: 1 } },
    });
    const stopped = task({ id: 'shell:backup', source: 'shell', title: '运行备份', toolCallId: 'backup', status: 'failed', metadata: { commandTimedOut: true } });
    const keys = (...tasks: Task[]) => buildAgentRows({ members: [], nodes: [], tasks }).map((row) => row.key);
    expect(keys(helper, stopped)).toContain(stopped.id);
    // The wrap-up row of the helper already says it, and an ordinary failure stays with its helper.
    expect(keys({ ...helper, metadata: { commandTimedOut: true } }, stopped)).not.toContain(stopped.id);
    expect(keys(helper, { ...stopped, metadata: {} })).not.toContain(stopped.id);
  });

  it('members 成 expert 行：状态映射、standby 不可停、running 可停', () => {
    const rows = buildAgentRows({
      members: [
        member({ key: 'lead', roleId: 'lead', name: '主理人', isLead: true, status: 'running' }),
        member({ key: 'extra-1', roleId: 'extra', name: '待命员', status: 'standby', standbyKey: 'extra' }),
      ],
      nodes: [],
      tasks: [],
    });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ key: 'lead', kind: 'expert', isLead: true, status: 'working', stoppable: true });
    expect(rows[1]).toMatchObject({ key: 'extra-1', kind: 'expert', status: 'standby', stoppable: false });
  });

  it('agentTree 节点与 member 同 key：不重复成行，lastToolStep/tokens 并回专家行', () => {
    const rows = buildAgentRows({
      members: [member({})],
      nodes: [node({ id: 'researcher', lastToolStep: step, budgetSummary: { tokensUsed: 1200 } })],
      tasks: [],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: 'researcher', kind: 'expert', tokens: 1200,
    });
    expect(rows[0]).not.toHaveProperty('activity');
    expect(rows[0].node?.id).toBe('researcher');
  });

  it.each([
    ['zh', '市场组调研员', '调研员'],
    ['en', 'Market research lead', 'Researcher'],
  ] as const)('keeps the background Team instance name and localizes a standalone spawn (%s)', (language, teamName, standaloneName) => {
    useAppStore.setState({ language });
    const key = 'researcher';
    const rowsForRun = (runId: string) => buildAgentRows({
      members: [member({
        key, roleId: 'explore', name: '市场组调研员', displayName: teamName,
        record: { runId: createSwarmTraceStorageId({ sessionId: 'session-1', runId, treeId: 'team-tree' }) },
      })],
      nodes: [node({ id: key, role: 'explore', background: true })],
      tasks: [],
    });

    const teamRow = rowsForRun('team-run')[0];
    expect(teamRow.displayName ?? teamRow.name).toBe(teamName);
    const standaloneRow = rowsForRun(createSingleSpawnRunId(key))[0];
    expect(standaloneRow.displayName ?? standaloneRow.name).toBe(standaloneName);
  });

  it('普通节点成 kind agent 行，状态走九态表', () => {
    const rows = buildAgentRows({
      members: [],
      nodes: [node({ id: 'agent-9', status: 'blocked', lastToolStep: step })],
      tasks: [],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: 'agent-9', kind: 'agent', name: '审阅代理', status: 'waiting', stoppable: false,
    });
    expect(rows[0]).not.toHaveProperty('activity');
    expect(rows[0].node?.lastToolStep?.tool).toBe('Read');
  });

  it('同一代理在 agentTree 与 Task 都有：只有一行，Task 挂到节点行上', () => {
    const shared = task({ id: 'agent-9', summary: '清单已核对' });
    const rows = buildAgentRows({
      members: [],
      nodes: [node({ id: 'agent-9' })],
      tasks: [shared],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe('agent');
    expect(rows[0].task?.id).toBe('agent-9');
  });

  it.each([
    ['按 task.runId 匹配', { runId: 'agent-9' } as Partial<Task>],
    ['按 metadata.childRunId 匹配', { metadata: { childRunId: 'agent-9' } } as Partial<Task>],
  ])('Task 与节点%s时也并到节点行', (_label, overrides) => {
    const rows = buildAgentRows({
      members: [],
      nodes: [node({ id: 'agent-9' })],
      tasks: [task({ id: 'task-1', ...overrides })],
    });

    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe('agent-9');
    expect(rows[0].task?.id).toBe('task-1');
  });

  it('Task 匹配不到任何节点时自成 kind task 行', () => {
    const rows = buildAgentRows({
      members: [],
      nodes: [node({ id: 'agent-9' })],
      tasks: [task({ id: 'task-1', status: 'completed', failure: undefined })],
    });

    expect(rows).toHaveLength(2);
    const taskRow = rows.find((row) => row.kind === 'task');
    expect(taskRow).toMatchObject({ key: 'task-1', name: '核对发布清单', status: 'done' });
  });

  it('失败 Task 行带 failureReason，running Task 行可停', () => {
    const rows = buildAgentRows({
      members: [],
      nodes: [],
      tasks: [
        task({ id: 'task-failed', status: 'failed', failure: { message: '炸了' } as Task['failure'] }),
        task({ id: 'task-running', status: 'running' }),
      ],
    });

    const failed = rows.find((row) => row.key === 'task-failed');
    expect(failed).toMatchObject({ status: 'failed', failureReason: '炸了', stoppable: false });
    const running = rows.find((row) => row.key === 'task-running');
    expect(running).toMatchObject({ status: 'working', stoppable: true });
  });
});

describe('applyMemberHolds', () => {
  it('点名的代理改报需要授权，没点名的不动', () => {
    const rows = buildAgentRows({
      members: [],
      nodes: [
        node({ id: 'agent-9', lastToolStep: step }),
        node({ id: 'other', role: '另一个' }),
      ],
      tasks: [],
    });
    const held = applyMemberHolds(rows, new Set(['agent-9']));
    expect(held.find((row) => row.key === 'agent-9')?.hold).toBe('approval');
    expect(held.find((row) => row.key === 'other')?.hold).toBeUndefined();
  });

  it('审批 id 对不上就不当需要授权', () => {
    const rows = buildAgentRows({
      members: [],
      nodes: [node({ id: 'agent-9' })],
      tasks: [],
    });
    expect(applyMemberHolds(rows, new Set(['someone-else']))[0]?.hold).toBeUndefined();
    expect(applyMemberHolds(rows, new Set())[0]?.hold).toBeUndefined();
  });
});

it('uses the shared snapshot display name to distinguish same-role helpers', () => {
  const snapshotNodes = ['总结A', '总结B'].map((displayName, index) => ({
    id: `helper-${index}`, role: 'explore', displayName, status: 'completed' as const,
    statusLabel: '已完成', children: [], worktreeState: { status: 'none' as const },
    budgetSummary: {}, evidenceRefs: [], sources: ['subagentContext' as const],
  }));
  expect(buildAgentRows({ members: [], nodes: snapshotNodes, tasks: [] }).map((row) => row.name))
    .toEqual(['总结A', '总结B']);
});

describe('persisted member failureReason (no live node)', () => {
  const rawWorktreeError = "Failed to create worktree for agent: Command failed: git rev-parse 'HEAD'\nfatal: not a git repository (or any of the parent directories): .git\n. Ensure you are in a git repository.";

  it.each([
    ['zh', 'worktree_create_failed'],
    ['en', 'worktree_create_failed'],
    ['zh', 'parse_error'],
    ['en', 'parse_error'],
  ] as const)('humanizes persisted worktree failure in %s (category=%s) without live node', (language, failureCategory) => {
    useAppStore.setState({ language });
    const persistedMember: MemberRowSource & { record: { error: string; failureCategory: string } } = {
      ...member({ key: 'analyst', roleId: 'analyst', name: '数据分析师', status: 'failed' }),
      record: { error: rawWorktreeError, failureCategory },
    };
    const rows = buildAgentRows({ members: [persistedMember], nodes: [], tasks: [] });
    const expected = (language === 'zh' ? zh : en).toolStepHumanize.failureCodes[AgentFailureCode.WorktreeCreateFailed];
    expect(rows[0]).toMatchObject({ status: 'failed', failureReason: expected });
    expect(rows[0]?.failureReason).not.toContain('git rev-parse');
  });

  it.each(['zh', 'en'] as const)('maps persisted rate_limit category to localized model-error copy (%s)', (language) => {
    useAppStore.setState({ language });
    const persistedMember: MemberRowSource & { record: { error: string; failureCategory: string } } = {
      ...member({ key: 'analyst', roleId: 'analyst', name: '数据分析师', status: 'failed' }),
      record: { error: '您的账户已达到速率限制，请您控制请求频率', failureCategory: 'rate_limit' },
    };
    const rows = buildAgentRows({ members: [persistedMember], nodes: [], tasks: [] });
    const expected = (language === 'zh' ? zh : en).toolStepHumanize.failureCodes[AgentFailureCode.ModelError];
    expect(rows[0]?.failureReason).toBe(expected);
  });

  it('derives restart-interrupted cancelled reason and keeps unannotated cancelled member undefined', () => {
    const restarted: MemberRowSource & { record: { error: string; failureCategory: string } } = {
      ...member({ key: 'a1', status: 'cancelled' }),
      record: { error: 'interrupted by app restart', failureCategory: 'interrupted_by_restart' },
    };
    const unannotated = member({ key: 'a2', status: 'cancelled' });
    const rows = buildAgentRows({ members: [restarted, unannotated], nodes: [], tasks: [] });
    expect(rows[0]?.failureReason).toBe(zh.toolStepHumanize.failureCodes[AgentFailureCode.ParentGone]);
    expect(rows[1]?.failureReason).toBeUndefined();
  });

  it('preserves persisted member failureReason when live node has no reason, and lets live node reason win', () => {
    const persistedMember: MemberRowSource & { record: { error: string; failureCategory: string } } = {
      ...member({ key: 'researcher', status: 'failed' }),
      record: { error: rawWorktreeError, failureCategory: 'worktree_create_failed' },
    };
    const withoutLiveReason = buildAgentRows({
      members: [persistedMember],
      nodes: [node({ id: 'researcher', status: 'failed' })],
      tasks: [],
    });
    expect(withoutLiveReason[0]?.failureReason).toBe(zh.toolStepHumanize.failureCodes[AgentFailureCode.WorktreeCreateFailed]);

    const withLiveReason = buildAgentRows({
      members: [persistedMember],
      nodes: [node({ id: 'researcher', status: 'failed', failureCode: AgentFailureCode.Timeout })],
      tasks: [],
    });
    expect(withLiveReason[0]?.failureReason).toBe(zh.toolStepHumanize.agentFailureReasons[AgentFailureCode.Timeout]);
  });
});
