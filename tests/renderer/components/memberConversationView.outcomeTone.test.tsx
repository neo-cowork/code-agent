// @vitest-environment jsdom
// N-FIX-EXPERT-RECENT-ACTIONS-FAILED-TONE：成员页「最近动作」按步骤自带的结局换词形——
// 执行了但失败、被拒未执行的步骤不再写成「读取了 / 运行了」。
// 三处输入都由生产宿主 helper 产出，不用手写快照：
//   buildContextSnapshot（专家成员快照）/ buildAgentTreeSnapshot（普通代理树投影）/
//   withToolCallOutcome + TaskSchema（委派任务进度，过一遍渲染端读任务用的 IPC schema）。zh / en 各一遍。
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { HostReasonCode } from '../../../src/shared/contract/permission';
import type { Task, TaskProgress } from '../../../src/shared/contract/backgroundTask';
import type { SwarmAgentState } from '../../../src/shared/contract/swarm';
import type { SwarmRunAgentRecord, SwarmRunDetail, SwarmRunListItem } from '../../../src/shared/contract/swarmTrace';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import type { ToolCall, ToolResult } from '../../../src/shared/contract';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';
import { TaskSchema } from '../../../src/shared/ipc/schemas/backgroundTask';
import {
  markSubagentToolOutcome,
  noteSubagentToolCall,
  toolStepOutcome,
  withToolCallOutcome,
  type SubagentToolSteps,
} from '../../../src/host/agent/bashStepOutcome';
import { buildContextSnapshot } from '../../../src/host/agent/subagentExecutorProjection';
import { buildAgentTreeSnapshot } from '../../../src/host/agent/agentTreeService';

const lang = vi.hoisted(() => ({ t: undefined as unknown }));
const swarmState: { agents: SwarmAgentState[]; activeSessionId: string | undefined; messages: never[] } = {
  agents: [], activeSessionId: 'session-1', messages: [],
};

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: lang.t }) }));
vi.mock('../../../src/renderer/stores/swarmStore', () => ({ useSwarmStore: (selector: (state: typeof swarmState) => unknown) => selector(swarmState) }));
const invokeMock = vi.fn();
const invokeDomainMock = vi.fn();
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    invoke: (...args: unknown[]) => invokeMock(...args),
    invokeDomain: (...args: unknown[]) => invokeDomainMock(...args),
  },
}));

import { MemberConversationView } from '../../../src/renderer/components/features/expert/MemberConversationView';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

// ── 生产结果形状（与 toolExecutor 的出口同形） ──
const call = (id: string, name: string, args: Record<string, unknown>): ToolCall => ({ id, name, arguments: args });
const succeeded = (toolCallId: string): ToolResult => ({ toolCallId, success: true, output: 'ok' });
/** 工具真的跑了但没成：toolExecutor 的 catch 出口。 */
const ranAndFailed = (toolCallId: string): ToolResult => ({
  toolCallId, success: false, error: 'File does not exist: missing-q4-ledger.csv', metadata: { executionStarted: true },
});
/** 用户拒绝：toolExecutor 的 policy-deny 出口。 */
const denied = (toolCallId: string): ToolResult => ({
  toolCallId, success: false, error: 'Permission denied by user.',
  metadata: {
    code: HostReasonCode.PermissionDeniedByUser,
    failureCode: AgentFailureCode.PermissionDenied,
    hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'Permission denied by user.' },
  },
});

type Words = { bashFailed: string; bashDenied: string; bashOk: string };
type Calls = (words: Words) => { calls: ToolCall[]; results: ToolResult[] };

const MISSING_LEDGER_READ = (id: string) => call(id, 'Read', { file_path: 'missing-q4-ledger.csv' });

/** 专家成员：读台账文件没读到、写文件被拒、改文件没成；一条命令被拒、一条命令跑了没成。 */
const expertFailedAndDenied: Calls = (words) => ({
  calls: [
    MISSING_LEDGER_READ('r-missing'),
    call('w-denied', 'Write', { file_path: 'summary.md', content: '# summary' }),
    call('e-failed', 'Edit', { file_path: 'summary.md', old_string: 'a', new_string: 'b' }),
    call('b-denied', 'Bash', { command: 'rm -rf build', description: words.bashDenied }),
    call('b-failed', 'Bash', { command: 'cat missing-q4-ledger.csv', description: words.bashFailed }),
  ],
  results: [ranAndFailed('r-missing'), denied('w-denied'), ranAndFailed('e-failed'), denied('b-denied'), ranAndFailed('b-failed')],
});

/** 全部成功的同一批调用。 */
const expertAllSucceeded: Calls = (words) => ({
  calls: [
    call('r-ok', 'Read', { file_path: 'q3-ledger.csv' }),
    call('w-ok', 'Write', { file_path: 'summary.md', content: '# summary' }),
    call('e-ok', 'Edit', { file_path: 'summary.md', old_string: 'a', new_string: 'b' }),
    call('b-generic', 'Bash', { command: 'ls' }),
    call('b-described', 'Bash', { command: 'ls -la', description: words.bashOk }),
  ],
  results: [succeeded('r-ok'), succeeded('w-ok'), succeeded('e-ok'), succeeded('b-generic'), succeeded('b-described')],
});

/** 普通代理 / 委派任务只逐条列 Bash：一条成功、一条被拒、一条跑了没成。 */
const bashMixed: Calls = (words) => ({
  calls: [
    call('b-ok', 'Bash', { command: 'ls -la', description: words.bashOk }),
    call('b-denied', 'Bash', { command: 'rm -rf build', description: words.bashDenied }),
    call('b-failed', 'Bash', { command: 'cat missing-q4-ledger.csv', description: words.bashFailed }),
  ],
  results: [succeeded('b-ok'), denied('b-denied'), ranAndFailed('b-failed')],
});

const CASES = [
  {
    locale: 'zh', t: zh,
    words: { bashFailed: '查看四季度台账文件', bashDenied: '删除构建产物', bashOk: '列出工作区目录内容' },
    // 验收点名的成功词形：失败 / 被拒场景的整页都不许出现
    successPhrases: ['读取了', '写入了', '编辑了', '运行了一条命令'],
  },
  {
    locale: 'en', t: en,
    words: { bashFailed: 'Check the quarterly ledger file', bashDenied: 'Remove the build output', bashOk: 'List the workspace folder' },
    successPhrases: ['Read a file', 'Wrote a file', 'Edited a file', 'Ran a command'],
  },
] as const;

/** 走生产 helper 跑完一批调用，得到执行器会发布的那份快照。 */
function memberSnapshot(calls: ToolCall[], results: ToolResult[]) {
  let steps: SubagentToolSteps = { bashSteps: [], toolSteps: [] };
  const toolsUsed: string[] = [];
  calls.forEach((toolCall, index) => {
    toolsUsed.push(toolCall.name);
    steps = noteSubagentToolCall(steps, toolCall);
    steps = markSubagentToolOutcome(steps, toolCall.id, toolStepOutcome(results[index]));
  });
  return buildContextSnapshot([], 'test-model', 'test', toolsUsed, undefined, steps.bashSteps, steps.toolSteps);
}

/** 普通代理：执行器落进 context store 的记录（assistant 消息带 toolCalls，没有结构化 toolResults）→ 树投影。 */
function treeFor(calls: ToolCall[], results: ToolResult[]): AgentTreeSnapshot {
  return buildAgentTreeSnapshot({
    now: 1000,
    sessionId: 'session-1',
    contextRecords: [{
      sessionId: 'session-1',
      agentId: 'plain-member',
      updatedAt: 20,
      snapshot: memberSnapshot(calls, results),
      messages: [{ id: 'm-call', role: 'assistant', content: '', timestamp: 10, toolCalls: calls }],
    }],
  });
}

/** 委派任务：task_progress 记下的步骤（sessionCommandCenter 同形）+ 逐个结果落标，再过渲染端读任务用的 schema。 */
function taskFor(calls: ToolCall[], results: ToolResult[]): Task {
  const bashCalls = calls.filter((toolCall) => toolCall.name === 'Bash');
  let progress: TaskProgress = {
    bashSteps: bashCalls.map((toolCall) => ({
      command: String(toolCall.arguments.command),
      ...(toolCall.arguments.description ? { description: String(toolCall.arguments.description) } : {}),
      callId: toolCall.id,
    })),
  };
  for (const result of results) progress = withToolCallOutcome(progress, result) ?? progress;
  return TaskSchema.parse({
    id: 'task-1', sessionId: 'session-1', source: 'delegate_task', title: '核对台账', summary: '四季度台账不在工作区',
    status: 'completed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [], progress,
  });
}

const record: SwarmRunAgentRecord = {
  runId: 'run-1', agentId: 'researcher', name: '调研员', role: 'researcher', status: 'running',
  startTime: 1, endTime: null, durationMs: null, tokensIn: 1, tokensOut: 1, toolCalls: 2, costUsd: 0,
  error: null, failureCategory: null, filesChanged: [], dispatchedTask: '核对四季度台账', finalOutput: '',
};
const ledgerRun: SwarmRunListItem = {
  id: 'run-1', sessionId: 'session-1', status: 'running', coordinator: 'parallel', startedAt: 1, endedAt: null, durationMs: null,
  totalAgents: 1, completedCount: 0, failedCount: 0, totalCostUsd: 0, totalTokensIn: 1, totalTokensOut: 1, trigger: 'llm-spawn',
};
const ledgerDetail: SwarmRunDetail = {
  run: { ...ledgerRun, totalToolCalls: 2, parallelPeak: 1, errorSummary: null, aggregation: null, tags: [] },
  agents: [record], events: [],
};

function treeSnapshot(node: AgentTreeNode): AgentTreeSnapshot {
  return {
    generatedAt: 1,
    roots: [node],
    nodes: [node],
    summary: { total: 1, running: 0, completed: 1, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
  };
}

describe.each(CASES)('成员页最近动作按结局换词形 ($locale)', ({ t, words, successPhrases }) => {
  beforeEach(() => {
    lang.t = t;
    invokeMock.mockReset();
    invokeMock.mockImplementation((channel: unknown) => {
      if (channel === IPC_CHANNELS.SWARM_LIST_TRACE_RUNS) return Promise.resolve([ledgerRun]);
      if (channel === IPC_CHANNELS.SWARM_GET_TRACE_RUN_DETAIL) return Promise.resolve(ledgerDetail);
      return Promise.resolve(null);
    });
    invokeDomainMock.mockReset();
    invokeDomainMock.mockResolvedValue(null);
    swarmState.agents = [];
    useBackgroundTaskStore.setState({ tasks: [] });
    useAppStore.setState({ pendingPermissionRequest: null, pendingPermissionSessionId: null, queuedPermissionRequests: {} });
    useMemberViewStore.setState({ viewingMemberId: 'researcher' });
  });
  afterEach(() => cleanup());

  const humanize = t.toolStepHumanize;
  const readFailed = humanize.statusForms.failed.readFallback;
  const writeDenied = `${humanize.notRunPrefix} · ${humanize.statusForms['pending-approval'].writeFallback}`;
  const editFailed = humanize.statusForms.failed.editFallback;
  const bashDeniedCopy = humanize.skippedCommands.one;
  const bashFailedCopy = `${humanize.statusForms.failed.bashFallback} · ${words.bashFailed}`;

  async function openExpertMember(scenario: { calls: ToolCall[]; results: ToolResult[] }, snapshot = memberSnapshot(scenario.calls, scenario.results)) {
    swarmState.agents = [{
      id: 'researcher', name: '调研员', role: 'researcher', status: 'running', iterations: 0,
      tokenUsage: { input: 0, output: 0 }, toolCalls: 0, filesChanged: [], contextSnapshot: snapshot,
    } as SwarmAgentState];
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getAllByTestId('member-recent-action').length).toBeGreaterThan(0));
    return screen.getAllByTestId('member-recent-action').map((node) => node.textContent);
  }

  it('expert member: failed and denied calls read as failures, never as successes', async () => {
    const rows = await openExpertMember(expertFailedAndDenied(words));
    // 最新在最上面：两条命令、改文件、写文件、读文件
    expect(rows).toEqual([bashFailedCopy, bashDeniedCopy, editFailed, writeDenied, readFailed]);
    // 置顶的「当前动作」= 最近一条动作，同一句
    expect(screen.getByTestId('member-current-action').textContent).toBe(bashFailedCopy);
    for (const phrase of successPhrases) {
      expect(screen.getByTestId('member-conversation-view').textContent).not.toContain(phrase);
    }
  });

  it('expert member: the failure copy really is the failure wording in both languages', () => {
    // 钉住词形本身（不只钉「不含成功词」）：读取 / 写入 / 编辑 / 命令各一句失败或未执行
    const expected = t === zh
      ? ['读取文件未成功', '未执行 · 请求写入一个文件', '编辑文件未成功', '有一条命令没有执行', '运行命令未成功 · 查看四季度台账文件']
      : ['Could not read a file', 'Not run · Request to write a file', 'Could not edit a file', 'A command did not run', 'Could not run a command · Check the quarterly ledger file'];
    expect([readFailed, writeDenied, editFailed, bashDeniedCopy, bashFailedCopy]).toEqual(expected);
    for (const copy of expected) for (const phrase of successPhrases) expect(copy).not.toContain(phrase);
  });

  it('expert member: successful calls keep the normal success wording', async () => {
    const rows = await openExpertMember(expertAllSucceeded(words));
    expect(rows).toEqual([
      words.bashOk, humanize.bashFallback, humanize.editFallback, humanize.writeFallback, humanize.readFallback,
    ]);
    for (const phrase of successPhrases) expect(rows.join(' | ')).toContain(phrase);
  });

  it('expert member: an outcome change gets its own row, so a later success does not hide the failed call', async () => {
    // 先没读到四季度台账、后来读到了三季度台账：读到的那段在上，没读到的那次仍占一行
    const recovered = await openExpertMember({
      calls: [MISSING_LEDGER_READ('r1'), MISSING_LEDGER_READ('r2'), call('r3', 'Read', { file_path: 'q3-ledger.csv' })],
      results: [ranAndFailed('r1'), ranAndFailed('r2'), succeeded('r3')],
    });
    expect(recovered).toEqual([humanize.readFallback, readFailed]);

    cleanup();
    const brokeLate = await openExpertMember({
      calls: [call('r1', 'Read', { file_path: 'q3-ledger.csv' }), MISSING_LEDGER_READ('r2')],
      results: [succeeded('r1'), ranAndFailed('r2')],
    });
    expect(brokeLate).toEqual([readFailed, humanize.readFallback]);
  });

  it('expert member: same-outcome calls of one tool still share a single row (old list shape)', async () => {
    const rows = await openExpertMember({
      calls: [
        call('g1', 'Glob', { pattern: '**/*.csv' }),
        call('l1', 'ListDirectory', { path: '.' }),
        call('g2', 'Glob', { pattern: '**/*.md' }),
        call('r1', 'Read', { file_path: 'q3-ledger.csv' }),
        call('r2', 'Read', { file_path: '周会纪要.md' }),
      ],
      results: [succeeded('g1'), succeeded('l1'), succeeded('g2'), succeeded('r1'), succeeded('r2')],
    });
    // 行序、行数与不带结局时一致：先用的工具排在后面，同一工具不重复
    expect(rows).toEqual([humanize.readFallback, humanize.listDirWorking, humanize.searchFallback]);
  });

  it('expert member: an evicted failed Read never becomes a successful action', async () => {
    const searches = Array.from({ length: 60 }, (_, index) => call(`g${index}`, 'Glob', { pattern: '*.csv' }));
    const rows = await openExpertMember({
      calls: [MISSING_LEDGER_READ('r-missing'), ...searches],
      results: [ranAndFailed('r-missing'), ...searches.map(({ id }) => succeeded(id))],
    });
    expect(rows).toEqual([humanize.searchFallback]);
  });

  it('expert member: an attempted Write failure uses failure wording', async () => {
    const rows = await openExpertMember({
      calls: [call('w-failed', 'Write', { file_path: 'summary.md', content: 'Summary' })],
      results: [ranAndFailed('w-failed')],
    });
    expect(rows).toEqual([t === zh ? '写入文件未成功' : 'Could not write a file']);
    expect(rows.join(' ')).not.toContain(humanize.writeFallback);
  });

  it('expert member: a snapshot without per-call outcomes keeps the old completed wording', async () => {
    const rows = await openExpertMember(expertFailedAndDenied(words), {
      currentTokens: 1, maxTokens: 10, usagePercent: 1, messageCount: 1, warningLevel: 'normal', lastUpdated: 1,
      tools: ['Read', 'Write', 'Edit', 'Bash'], attachments: [], previews: [], truncatedMessages: 0,
    });
    expect(rows).toEqual([humanize.bashFallback, humanize.editFallback, humanize.writeFallback, humanize.readFallback]);
  });

  async function openPlainMember(tree: AgentTreeSnapshot) {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    invokeDomainMock.mockImplementation((domain: unknown, action: unknown) => (
      domain === IPC_DOMAINS.AGENT && action === 'getTree' ? Promise.resolve(tree) : Promise.resolve(null)
    ));
    useMemberViewStore.setState({ viewingMemberId: 'plain-member' });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getAllByTestId('member-bash-step').length).toBeGreaterThan(0));
    return screen.getAllByTestId('member-bash-step').map((node) => node.textContent);
  }

  it('plain agent (agentTree projection): a denied and a failed command each get their own row wording', async () => {
    const tree = treeFor(bashMixed(words).calls, bashMixed(words).results);
    expect(tree.nodes[0]?.bashSteps?.map((step) => [step.notRun ?? false, step.failed ?? false]))
      .toEqual([[false, false], [true, false], [false, true]]);
    const rows = await openPlainMember(treeSnapshot(tree.nodes[0] as AgentTreeNode));
    expect(rows).toEqual([words.bashOk, bashDeniedCopy, bashFailedCopy]);
    for (const phrase of [humanize.bashFallback]) expect(rows.join(' | ')).not.toContain(phrase);
    // 置顶的「当前动作」和最后一行是同一句：最后那条命令失败了，置顶句不能还是成功语气
    expect(screen.getByTestId('member-current-action').textContent).toBe(bashFailedCopy);
  });

  it('delegate task (progress through the IPC schema): a failed command does not read as a command that ran', async () => {
    const task = taskFor(bashMixed(words).calls, bashMixed(words).results);
    expect(task.progress?.bashSteps?.map((step) => [step.notRun ?? false, step.failed ?? false]))
      .toEqual([[false, false], [true, false], [false, true]]);
    invokeMock.mockReset();
    invokeMock.mockResolvedValue([]);
    useBackgroundTaskStore.setState({ tasks: [task] });
    useMemberViewStore.setState({ viewingMemberId: 'task-1' });
    render(<MemberConversationView sessionId="session-1" />);
    await waitFor(() => expect(screen.getAllByTestId('member-bash-step').length).toBeGreaterThan(0));
    const rows = screen.getAllByTestId('member-bash-step').map((node) => node.textContent);
    expect(rows).toEqual([words.bashOk, bashDeniedCopy, bashFailedCopy]);
    expect(rows.join(' | ')).not.toContain(humanize.bashFallback);
  });
});
