// @vitest-environment jsdom

import React from 'react';
import { foregroundReports, substantiveTails, weeklyReport } from './weeklyReportFixtures';
import { cleanup, fireEvent, isInaccessible, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_TASK_DELETE_INCOMPLETE } from '../../../src/shared/constants';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import { formatSessionTaskUserDenied } from '../../../src/shared/constants/sessionCommandCenter';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { ToolCall } from '../../../src/shared/contract';

import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { DelegationHeader, DelegationReceipt } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import { deriveDelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import type { PermissionRequest } from '../../../src/shared/contract/permission';

const mocks = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  tasks: [] as Task[],
  snapshot: null as AgentTreeSnapshot | null,
  openPreview: vi.fn(),
  sendPrompt: vi.fn(),
  runningSessions: new Set<string>(),
  setViewingMemberId: vi.fn(),
  pendingPermissionRequest: null as PermissionRequest | null,
  pendingPermissionSessionId: null as string | null,
  queuedPermissionRequests: {} as Record<string, PermissionRequest[] | undefined>,
}));

vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: Task[] }) => unknown) => selector({ tasks: mocks.tasks }),
}));

vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({
  useAgentTreeSnapshot: () => ({ snapshot: mocks.snapshot, refresh: vi.fn() }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { currentSessionId: string; runningSessionIds: Set<string> }) => unknown) => (
    selector({ currentSessionId: 'session-1', runningSessionIds: mocks.runningSessions })
  ),
}));

vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: { getState: () => ({ sendPrompt: mocks.sendPrompt }) },
}));

vi.mock('../../../src/renderer/stores/memberViewStore', () => ({
  useMemberViewStore: { getState: () => ({ setViewingMemberId: mocks.setViewingMemberId }) },
}));

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign((selector?: (state: {
    processingSessionIds: Set<string>;
    openPreview: typeof mocks.openPreview;
    language: 'zh' | 'en';
    setLanguage: ReturnType<typeof vi.fn>;
    cloudUIStrings: undefined;
    pendingPermissionRequest: PermissionRequest | null;
    pendingPermissionSessionId: string | null;
    queuedPermissionRequests: Record<string, PermissionRequest[] | undefined>;
  }) => unknown) => {
    // 每次调用重建 state：审批三件套要从 mocks 里读当下值，不能在模块工厂里固化
    const state = {
      processingSessionIds: new Set<string>(),
      openPreview: mocks.openPreview,
      language: mocks.language,
      setLanguage: vi.fn(),
      cloudUIStrings: undefined as undefined,
      pendingPermissionRequest: mocks.pendingPermissionRequest,
      pendingPermissionSessionId: mocks.pendingPermissionSessionId,
      queuedPermissionRequests: mocks.queuedPermissionRequests,
    };
    return selector ? selector(state) : state;
  }, { getState: () => ({ language: mocks.language }) }),
}));

function delegateCall(): ToolCall {
  return {
    id: 'delegate-call-1',
    name: 'delegate_task',
    arguments: { description: '核对发布清单' },
    result: { toolCallId: 'delegate-call-1', success: true, output: 'accepted' },
  };
}

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    source: 'session_command_center',
    sessionId: 'session-1',
    toolCallId: 'delegate-call-1',
    title: '核对发布清单',
    status: 'running',
    createdAt: 1,
    updatedAt: 2,
    events: [],
    outputRefs: [],
    ...overrides,
  };
}

function renderCall(toolCall = delegateCall()) {
  return render(<ToolCallDisplay toolCall={toolCall} index={0} total={1} />);
}

const REAL_SPAWN_AGENT_OUTPUT = `Agent [Explorer] completed task:

Task: 判断 2+2 等于多少。不要使用任何工具，只直接返回结论（一个数字）。

Result:
4
- Cost: $20/month
- Agent ID: customer-visible-reference
- Pipeline ID: customer-visible-plan

Stats:
- Iterations: 1
- Tools used: none
- Agent ID: agent_explore_7b8c452a-826d-4f84-a500-83beaa6c8015
- Pipeline ID: agent_explore_7b8c452a-826d-4f84-a500-83beaa6c8015
- Cost: $0.0000`;

function completedSpawnCall(): ToolCall {
  return {
    id: 'spawn-call-completed',
    name: 'spawn_agent',
    arguments: { role: 'explore', task: '判断 2+2 等于多少。不要使用任何工具，只直接返回结论（一个数字）。', run_in_background: false },
    result: {
      toolCallId: 'spawn-call-completed',
      success: true,
      output: REAL_SPAWN_AGENT_OUTPUT,
      metadata: { agentId: 'agent_explore_7b8c452a-826d-4f84-a500-83beaa6c8015', cost: 0 },
    },
  };
}

const REAL_TASK_OUTPUT = `Agent [Researcher] completed (定价与同步方式):

Notion: - Cost: $20/month; sync: database and page export.
- Cost: $20/month

Stats:
- Iterations: 2
- Tools used: none
- Cost: $0.0169`;

function completedTaskCall(): ToolCall {
  return {
    id: 'task-call-completed',
    name: 'Task',
    arguments: {
      description: '定价与同步方式',
      prompt: '调研 Notion 和 Obsidian 的定价与同步方式，列表对比返回',
      subagent_type: 'explore',
    },
    result: {
      toolCallId: 'task-call-completed',
      success: true,
      output: REAL_TASK_OUTPUT,
    },
  };
}

const REAL_WAIT_AGENT_OUTPUT = `Wait results (all done):

✅ [agent_explore] explore — completed (1200ms)
   Result: Notion and Obsidian comparison:
   - Cost: $20/month
   Stats: 2 iterations, 1 tools, $0.0169`;

function completedWaitAgentCall(): ToolCall {
  return {
    id: 'wait-call-completed',
    name: 'wait_agent',
    arguments: { agentIds: ['agent_explore'] },
    result: {
      toolCallId: 'wait-call-completed',
      success: true,
      output: REAL_WAIT_AGENT_OUTPUT,
    },
  };
}

beforeEach(() => {
  mocks.language = 'zh';
  mocks.tasks = [];
  mocks.snapshot = null;
  mocks.openPreview.mockReset();
  mocks.sendPrompt.mockReset();
  mocks.setViewingMemberId.mockReset();
  mocks.pendingPermissionRequest = null;
  mocks.pendingPermissionSessionId = null;
  mocks.queuedPermissionRequests = {};
});

afterEach(cleanup);

describe('expanded helper result observations', () => {
  const trace = 'Calling Write({"file_path":"/home/fixture/summary.md","content":"README describes the weekly project update.\\nTwo import failures were fixed.';
  const completedCall = 'Calling Write({"file_path":"docs/summary.md","content":"Escaped quote: \\"done\\"; text: })"})';
  const findings = 'Findings are in docs/summary.md.';
  const prose = 'Calling the release team is the next step.\nCalling Write(draft) is an example.';

  function setHelperEvidence(hasFile: boolean) {
    const node: AgentTreeNode = {
      id: 'helper-fixture', role: 'coder',
      task: 'Summarize README.md.',
      status: 'completed', statusLabel: 'completed', children: [],
      worktreeState: { status: 'none' },
      budgetSummary: {},
      evidenceRefs: hasFile ? [{
        id: 'summary', kind: 'file',
        ref: '/repo/docs/summary.md',
        source: 'helper-fixture',
        freshness: { capturedAtMs: 4, state: 'fresh' },
        redactionStatus: 'clean',
      }] : [],
      sources: ['spawnGuard'],
    };
    mocks.snapshot = {
      generatedAt: 5, roots: [node], nodes: [node],
      summary: { total: 1, running: 0, completed: 1, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
    };
  }

  it.each(foregroundReports)('weekly report execution narration from recording %#', (output) => {
    const call = completedSpawnCall();
    setHelperEvidence(false);
    call.result = { toolCallId: call.id, success: true, output, metadata: { agentId: 'helper-fixture', artifactRole: 'multiagent-result' } };
    const view = renderCall(call);
    fireEvent.click(view.getByTestId('tool-call-row-spawn_agent'));
    const more = view.queryByRole('button', { name: /展开剩余/ });
    if (more) fireEvent.click(more);
    const result = view.getByText('结果', { exact: true }).closest('.animate-fadeIn')?.querySelector('pre');
    expect(result?.textContent).not.toMatch(/一次|1 次|shell|[0-9]+ 字符|Created file|工具返回|未做任何改动|未修改|\*\*|`/);
    expect(result?.textContent).toMatch(/三条中文摘要[\s\S]*邀请[\s\S]*导入[\s\S]*安全评审/);
    expect(result?.textContent).toContain('summary.md');
    if (output.includes('含标题行')) expect(result?.textContent).toContain('summary.md（含标题行「# README 摘要」）');
    if (output.includes('（新建）')) expect(result?.textContent).toContain('summary.md（新建）');
    expect(view.getByTestId('delegation-headline').textContent).toContain('已完成');
    expect(call.result.output).toBe(output);
  });

  it.each([true, false])('weekly report execution narration with file evidence %s', (hasFile) => {
    setHelperEvidence(hasFile);
    const call = completedSpawnCall();
    call.result = {
      toolCallId: call.id, success: true, output: weeklyReport, metadata: { agentId: 'helper-fixture', artifactRole: 'multiagent-result' },
    };
    const original = structuredClone(call.result);
    const view = renderCall(call);
    fireEvent.click(view.getByTestId('tool-call-row-spawn_agent'));
    const more = view.queryByRole('button', { name: /展开剩余/ });
    if (more) fireEvent.click(more);
    const result = view.getByText('结果', { exact: true }).closest('.animate-fadeIn')?.querySelector('pre');
    expect(result && !isInaccessible(result)).toBe(true);
    expect(result?.textContent).toContain('三条中文摘要（来自 README.md 实际内容）：');
    const points = weeklyReport.split('Result:')[1].split('\n').filter(line => /^[123]\. /.test(line));
    expect(points).toHaveLength(3);
    for (const line of points) expect(result?.textContent).toContain(line);
    expect(result?.textContent).toContain('summary.md 已写入路径： summary.md');
    expect(result?.textContent).not.toMatch(/执行说明|Created file|108 chars|Glob\/Grep|\*\*|`/);
    expect(view.getByTestId('delegation-headline').textContent).toContain('已完成');
    if (hasFile) {
      fireEvent.click(view.getByRole('button', { name: /^summary\.md$/ }));
      expect(mocks.openPreview).toHaveBeenCalledWith('/repo/docs/summary.md');
    } else {
      expect(view.queryByRole('button', { name: /^summary\.md$/ })).toBeNull();
    }
    expect(call.result).toEqual(original);
  });
  it.each(substantiveTails)('weekly report execution narration at end: %s', (tail, expected) => {
    const result = { toolCallId: 'agent', success: true, output: `Report\n${tail}`, metadata: { agentId: 'helper-fixture' } };
    const original = structuredClone(result);
    const view = renderCall({ id: 'agent', name: 'Task', arguments: {}, result });
    fireEvent.click(view.getByTestId('tool-call-row-Task'));
    const text = view.getByText('结果', { exact: true }).closest('.animate-fadeIn')?.querySelector('pre')?.textContent;
    expect(text).toBe(expected);
    if (!expected.includes('执行说明')) expect(text).not.toMatch(/执行说明|调用|一次|Read\b|Write|工具返回|Created file|chars|未创建/);
    expect(result).toEqual(original);
  });
  it.each(['AgentSpawn', 'Task', 'Explore', 'wait_agent', 'collect_agent', 'agent_message', 'Read'])(
    'weekly report execution narration preserves discussion in %s', (name) => {
      const tail = '执行说明：仅读取一次，只写入一次（Created file，72 chars）。';
      const body = '1. **Findings** in `docs/summary.md`';
      const discussion = '执行说明：Glob/Grep can miss ignored files.\n> ' + tail + '\n```js\nx ** 2; `value`\n```';
      const output = [body, discussion, tail].join('\n');
      const view = renderCall({ id: 'mixed', name, arguments: {}, result: { toolCallId: 'mixed', success: true, output } });
      fireEvent.click(view.getByTestId(`tool-call-row-${name}`));
      const more = view.queryByRole('button', { name: /展开剩余/ });
      if (more) fireEvent.click(more);
      const result = view.getByText('结果', { exact: true }).closest('.animate-fadeIn')?.querySelector('pre');
      expect(result?.textContent).toBe(name === 'Read' ? output : `1. Findings in docs/summary.md\n${discussion}`);
    },
  );

  it.each([
    ['opening brace', 'Calling Write({'],
    ['closing parenthesis', 'Calling Write({"file_path":"docs/summary.md","content":"Done"})'],
  ])('hides a wait_agent observation at the 1,200-character cutoff after the %s', (_boundary, observation) => {
    const previewLimit = 1200;
    const finding = 'The release notes cover the corrected import workflow. ';
    const paddingLength = previewLimit - findings.length - observation.length - 2;
    const readableReport = `${findings}\n${finding.repeat(Math.ceil(paddingLength / finding.length)).slice(0, paddingLength)}`;
    const preview = `${readableReport}\n${observation}`;
    const fullReport = observation.endsWith('({')
      ? `${preview}"file_path":"docs/summary.md","content":"Done"})`
      : `${preview}\nThis line is beyond the preview.`;
    const output = `Wait results (all done):

✅ [first-helper] coder — completed (100ms)
   Result: ${fullReport.slice(0, previewLimit)}...
   Stats: 2 iterations, 1 tools
✅ [second-helper] explore — completed (200ms)
   Result: Calling Write(draft)... Follow-up notes are in docs/notes.md.
   Stats: 1 iterations, 1 tools`;
    expect(output).toContain(`\n${observation}...\n`);
    const call: ToolCall = {
      id: 'wait-preview-cutoff',
      name: 'wait_agent',
      arguments: { agentIds: ['first-helper', 'second-helper'] },
      result: { toolCallId: 'wait-preview-cutoff', success: true, output },
    };
    const view = renderCall(call);
    fireEvent.click(view.getByTestId('tool-call-row-wait_agent'));
    const result = view.getByText('结果', { exact: true }).closest('.animate-fadeIn')?.querySelector('pre');
    expect(result?.textContent).not.toMatch(/Calling Write\(\{|file_path/);
    expect(result?.textContent).toBe(`${readableReport}\nCalling Write(draft)... Follow-up notes are in docs/notes.md.`);
    expect(call.result?.output).toBe(output);
  });

  it.each([
    [
      'See **/workspace/docs/summary.md and docs/notes.md** for the release.',
      'See **summary.md and docs/notes.md** for the release.',
    ],
    [
      'See **/workspace/docs/summary.md** and docs/notes.md. Also see _/workspace/docs/review_plan.md_, /workspace/docs/index.md, `/workspace/docs/Release Plan.md`, **docs/draft.md** and https://example.test/workspace/docs/public.md.',
      'See **summary.md** and docs/notes.md. Also see _review_plan.md_, index.md, `Release Plan.md`, **docs/draft.md** and https://example.test/workspace/docs/public.md.',
    ],
  ])('shortens internal paths in an expanded Explore result and preserves surrounding text in %s', (report, expected) => {
    const output = `✅ Explore agent completed\nIterations: 2\nTools used: Read\n\nResult:\n${report}`;
    const call: ToolCall = {
      id: 'explore-report-paths',
      name: 'Explore',
      arguments: { prompt: 'Summarize the release documents.' },
      result: { toolCallId: 'explore-report-paths', success: true, output },
    };
    const view = renderCall(call);
    fireEvent.click(view.getByTestId('tool-call-row-Explore'));
    const more = view.queryByRole('button', { name: /展开剩余/ });
    if (more) fireEvent.click(more);
    const result = view.getByText('结果', { exact: true }).closest('.animate-fadeIn')?.querySelector('pre');
    expect(result?.textContent).not.toMatch(/(?:\s|`|\*|_)\/workspace\//);
    expect(result && !isInaccessible(result)).toBe(true);
    expect(result?.textContent).toContain(expected);
    expect(call.result?.output).toBe(output);
    expect(view.queryByRole('button', { name: /^summary\.md$/ })).toBeNull();
  });

  it.each([
    ['zh', false],
    ['en', false],
    ['zh', true],
  ] as const)('keeps the %s completion status and genuine file action (file: %s)', (language, hasFile) => {
    mocks.language = language;
    const call = completedSpawnCall();
    const output = `Agent [README summary] completed task:

Task: Summarize README.md.

Result:


${hasFile ? `${findings}\n${trace}` : trace}

Stats:
- Iterations: 4
- Tools used: Read, Write, Bash
- Agent ID: helper-fixture
- Pipeline ID: helper-fixture
- Cost: $0.0000`;
    call.arguments = { task: 'Summarize README.md.', run_in_background: false };
    call.result = {
      toolCallId: call.id,
      success: true,
      output,
      metadata: { agentId: 'helper-fixture', artifactRole: 'multiagent-result' },
    };
    setHelperEvidence(hasFile);
    const view = renderCall(call);
    const row = view.getByTestId('tool-call-row-spawn_agent');
    const headline = view.getByTestId('delegation-headline');
    const expectedStatus = language === 'zh' ? /已完成/ : /finished/i;
    expect(headline.textContent).toMatch(expectedStatus);
    fireEvent.click(row);
    expect(view.getByText(language === 'zh' ? '结果' : 'Result', { exact: true })).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/Calling Write|file_path|Two import failures/);
    expect(headline.textContent).toMatch(expectedStatus);
    if (hasFile) {
      expect(view.getByText(findings, { exact: true })).toBeTruthy();
      fireEvent.click(view.getByRole('button', { name: /^summary\.md$/ }));
      expect(mocks.openPreview).toHaveBeenCalledWith('/repo/docs/summary.md');
    } else {
      expect(view.queryByRole('button', { name: /summary\.md/ })).toBeNull();
    }
    expect(call.result.output).toBe(output);
  });

  it.each([
    ['spawn_agent', findings],
    ['AgentSpawn', findings],
    ['Task', findings],
    ['Explore', `✅ Explore agent completed\nIterations: 2\nTools used: Read\n\nResult:\n${findings}`],
    ['wait_agent', `Wait results (all done):\n\n   Result: ${findings}`],
    ['collect_agent', `✅ [helper-fixture] completed\nResult: ${completedCall}\n${findings}`],
    ['agent_message', `Agent [helper-fixture] Result:\n\nTask: Summarize README.md.\n\nOutput:\n${findings}`],
    ['Read', findings],
  ])('filters only helper observation lines in expanded %s details', (name, prefix) => {
    const output = `${prefix}\n${completedCall}\nCalling Read({"file_path":"README.md"})\n${prose}\n${trace}`;
    const call: ToolCall = { id: 'mixed', name, arguments: {}, result: { toolCallId: 'mixed', success: true, output } };
    const view = renderCall(call);
    fireEvent.click(view.getByTestId(`tool-call-row-${name}`));
    const section = view.getByText('结果', { exact: true }).closest('.animate-fadeIn');
    const more = view.queryByRole('button', { name: /展开剩余/ });
    if (more) fireEvent.click(more);
    const result = section?.querySelector('pre');
    expect(result?.textContent).toContain(findings);
    expect(result?.textContent).toContain(prose);
    if (name === 'Read') {
      expect(result?.textContent).toBe(output);
    } else {
      expect(result?.textContent).not.toMatch(/Calling (?:Write|Read)\(\{|file_path|Two import failures/);
    }
    expect(call.result?.output).toBe(output);
  });
});

describe('delegation receipt', () => {
  it.each([
    ['Extract and summarize contract.pdf', '助手 · 没有完成', false],
    ['提炼合同关键条款', '提炼合同关键条款 · 没有完成', true],
    ['deepwiki', 'deepwiki · 没有完成', true],
  ])('zh failed headline for task title %s is %s and uses the sans font', (title, headline, verbatim) => {
    mocks.tasks = [task({ title, status: 'failed' })];
    const { getByTestId, container } = renderCall();
    const el = getByTestId('delegation-headline');
    expect(el.textContent).toBe(headline);
    expect(el.className).toContain('font-sans');
    expect(el.className).not.toContain('font-mono');
    if (!verbatim) expect(container.textContent).not.toContain(title);
  });

  it('shows the background task activity from lastToolStep while running', () => {
    mocks.tasks = [task({
      progress: {
        current: 1,
        total: 2,
        lastToolStep: { tool: 'Read', target: '/repo/release.md', toolIndex: 0, toolTotal: 2, at: 3 },
      },
    })];
    const view = renderCall();

    expect(view.getByTestId('delegation-activity').textContent).toContain('读取了 release.md');
    expect(view.getByTestId('delegation-headline').textContent).toBe('核对发布清单 · 正在处理');
    expect(view.getByText('· 正在处理')).toBeTruthy();
  });

  it('keeps a completed receipt with title, step count and clickable output refs', () => {
    mocks.tasks = [task({
      status: 'completed',
      progress: {
        current: 2,
        total: 2,
        lastToolStep: { tool: 'Write', target: '/repo/report.md', toolIndex: 1, toolTotal: 2, at: 3 },
      },
      outputRefs: [{
        id: 'output-1',
        taskId: 'task-1',
        type: 'file',
        label: '最终报告',
        path: '/repo/report.md',
        createdAt: 4,
      }],
    })];
    const view = renderCall();

    expect(view.getByText('· 已完成')).toBeTruthy();
    expect(view.getByText('核对发布清单')).toBeTruthy();
    expect(view.getByText('做了 2 步')).toBeTruthy();
    fireEvent.click(view.getByText('report.md'));
    expect(mocks.openPreview).toHaveBeenCalledWith('/repo/report.md');
  });

  it.each([[1, undefined], [3, 2]] as const)('excludes the declined last step from %i prepared calls', (toolSteps, expected) => {
    const declined = task({
      status: 'cancelled', summary: formatSessionTaskUserDenied('en'),
      progress: { toolSteps, lastToolStep: { tool: 'Bash', notRun: true, at: 3 } },
    });
    expect(deriveDelegationPresentation(delegateCall(), [declined], [])?.stepCount).toBe(expected);
    mocks.tasks = [declined];
    const view = renderCall();
    expect(view.queryByText('做了 1 步')).toBeNull();
    if (expected) expect(view.getByText('做了 2 步')).toBeTruthy();
  });

  it.each([
    { language: 'zh' as const, claim: '做了 1 步', two: '做了 2 步' },
    { language: 'en' as const, claim: 'Ran 1 step', two: 'Ran 2 steps' },
  ])('a failed receipt does not count the declined command as a step that ran ($language)', ({ language, claim, two }) => {
    mocks.language = language;
    const declined = (toolSteps: number) => task({
      status: 'failed',
      failure: { message: 'The requested command was declined, so it was not run.' },
      progress: { toolSteps, lastToolStep: { tool: 'Bash', callId: 'bash-1', notRun: true, at: 3 } },
    });
    mocks.tasks = [declined(1)];
    const single = renderCall();
    expect(single.getByTestId('delegation-receipt').textContent).not.toContain(claim);
    single.unmount();
    mocks.tasks = [declined(3)];
    expect(renderCall().getByText(two)).toBeTruthy();
  });

  it('shows the cumulative tool count on a failed receipt', () => {
    mocks.tasks = [task({
      status: 'failed',
      progress: {
        current: 1,
        total: 1,
        toolSteps: 50,
        lastToolStep: { tool: 'Read', toolIndex: 0, toolTotal: 1, at: 3 },
      },
    })];
    const view = renderCall();

    expect(view.getByText('做了 50 步')).toBeTruthy();
    expect(view.queryByText('做了 1 步')).toBeNull();
  });

  it('shows one failure reason on the terminal receipt', () => {
    mocks.tasks = [task({
      status: 'failed',
      failure: { message: '远端服务超时' },
    })];
    const view = renderCall();

    expect(view.getByTestId('delegation-headline').textContent).toBe('核对发布清单 · 没有完成');
    expect(view.getByText('· 没有完成')).toBeTruthy();
    expect(view.getByTestId('delegation-failure').textContent).toBe('远端服务超时');
  });

  it('drops the activity and receipt when the matching task disappears instead of keeping stale data', () => {
    mocks.tasks = [task({
      progress: { lastToolStep: { tool: 'Read', target: '/repo/stale.md', at: 3 } },
    })];
    const view = renderCall();
    expect(view.getByTestId('delegation-activity')).toBeTruthy();

    mocks.tasks = [task({
      id: 'unrelated-task',
      toolCallId: 'different-call',
      title: '另一件任务',
      progress: { lastToolStep: { tool: 'Read', target: '/repo/other-stale.md', at: 4 } },
    })];
    view.rerender(<ToolCallDisplay toolCall={delegateCall()} index={0} total={1} />);

    expect(view.queryByTestId('delegation-activity')).toBeNull();
    expect(view.queryByTestId('delegation-receipt')).toBeNull();
    expect(view.queryByText(/stale\.md/)).toBeNull();
    expect(view.getByText('派出后台任务：核对发布清单')).toBeTruthy();
  });

  it('uses the agentTree node for background spawn activity and terminal state', () => {
    const spawnCall: ToolCall = {
      id: 'spawn-call-1',
      name: 'spawn_agent',
      arguments: { task: '审阅改动' },
      result: {
        toolCallId: 'spawn-call-1',
        success: true,
        output: 'Agent [reviewer] spawned in background:\n- Agent ID: agent-1\n- Status: running',
      },
    };
    const runningNode = {
      id: 'agent-1',
      role: '审阅代理',
      status: 'running' as const,
      statusLabel: '正在处理',
      task: '审阅改动',
      children: [],
      lastToolStep: { tool: 'agent_message', target: 'agent-2', at: 4 },
      worktreeState: { status: 'none' as const },
      budgetSummary: {},
      evidenceRefs: [],
      sources: ['spawnGuard' as const],
    };
    const peerNode = {
      ...runningNode,
      id: 'agent-2',
      role: '研究代理',
      task: '研究资料',
      lastToolStep: undefined,
    };
    mocks.snapshot = {
      generatedAt: 5,
      roots: [runningNode, peerNode],
      nodes: [runningNode, peerNode],
      summary: { total: 2, running: 2, completed: 0, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
    };
    const view = renderCall(spawnCall);
    expect(view.getByTestId('delegation-activity').textContent).toBe('正在跟 研究代理 说话');

    const completedNode = {
      ...runningNode,
      status: 'completed' as const,
      statusLabel: '已完成',
      worktreeState: { status: 'preserved' as const, branch: 'agent/launch-polish', path: '/tmp/worktree/launch' },
    };
    mocks.snapshot = {
      ...mocks.snapshot,
      roots: [completedNode, peerNode],
      nodes: [completedNode, peerNode],
      summary: { ...mocks.snapshot.summary, running: 1, completed: 1 },
    };
    view.rerender(<ToolCallDisplay toolCall={spawnCall} index={0} total={1} />);
    const receipt = view.getByTestId('delegation-receipt');
    expect(view.getByText('· 已完成')).toBeTruthy();
    expect(receipt.querySelectorAll('[data-testid="delegation-branch"]')).toHaveLength(1);
    expect(view.getByTestId('delegation-branch').textContent).toBe('改动在分支 agent/launch-polish，合并后才会生效');
    expect(view.queryByText('做了 1 步')).toBeNull();
    expect(receipt.textContent).not.toContain('/tmp/worktree/launch');
  });

  it('keeps spawn_agent bookkeeping model-facing but hides it in expanded details with or without the tree node', () => {
    const spawnCall = completedSpawnCall();
    const completedNode = {
      id: 'agent_explore_7b8c452a-826d-4f84-a500-83beaa6c8015',
      role: 'explore',
      status: 'completed' as const,
      statusLabel: '已完成',
      task: '判断 2+2 等于多少。不要使用任何工具，只直接返回结论（一个数字）。',
      children: [],
      worktreeState: { status: 'none' as const },
      budgetSummary: {},
      evidenceRefs: [],
      sources: ['spawnGuard' as const],
    };
    mocks.snapshot = {
      generatedAt: 5,
      roots: [completedNode],
      nodes: [completedNode],
      summary: { total: 1, running: 0, completed: 1, failed: 0, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
    };

    const found = renderCall(spawnCall);
    fireEvent.click(found.getByTestId('tool-call-row-spawn_agent'));
    const foundMore = found.queryByText(/展开剩余/);
    if (foundMore) fireEvent.click(foundMore);
    expect(found.container.textContent).not.toContain('Result:');
    expect(found.container.textContent).toContain('- Cost: $20/month');
    expect(found.container.textContent).toContain('- Agent ID: customer-visible-reference');
    expect(found.container.textContent).toContain('- Pipeline ID: customer-visible-plan');
    expect(found.container.textContent).not.toContain('- Agent ID: agent_explore_7b8c452a');
    expect(found.container.textContent).not.toContain('- Pipeline ID: agent_explore_7b8c452a');
    expect(found.container.textContent).not.toContain('- Cost: $0.0000');
    expect(spawnCall.result?.output).toBe(REAL_SPAWN_AGENT_OUTPUT);
    found.unmount();

    mocks.snapshot = null;
    const missing = renderCall(spawnCall);
    fireEvent.click(missing.getByTestId('tool-call-row-spawn_agent'));
    const missingMore = missing.queryByText(/展开剩余/);
    if (missingMore) fireEvent.click(missingMore);
    expect(missing.container.textContent).not.toContain('Result:');
    expect(missing.container.textContent).toContain('- Cost: $20/month');
    expect(missing.container.textContent).toContain('- Agent ID: customer-visible-reference');
    expect(missing.container.textContent).toContain('- Pipeline ID: customer-visible-plan');
    expect(missing.container.textContent).not.toContain('- Agent ID: agent_explore_7b8c452a');
    expect(missing.container.textContent).not.toContain('- Pipeline ID: agent_explore_7b8c452a');
    expect(missing.container.textContent).not.toContain('- Cost: $0.0000');
    expect(spawnCall.result?.output).toBe(REAL_SPAWN_AGENT_OUTPUT);
  });

  it('hides Task host cost in the fallthrough while preserving child result cost text', () => {
    const taskCallWithResult = completedTaskCall();
    const view = renderCall(taskCallWithResult);
    fireEvent.click(view.getByTestId('tool-call-row-Task'));
    const viewMore = view.queryByText(/展开剩余/);
    if (viewMore) fireEvent.click(viewMore);

    expect(view.container.textContent).toContain('- Cost: $20/month');
    expect(view.container.textContent).not.toContain('- Cost: $0.0169');
    expect(taskCallWithResult.result?.output).toBe(REAL_TASK_OUTPUT);
  });

  it('hides wait_agent host cost while preserving the child result cost text', () => {
    const waitCallWithResult = completedWaitAgentCall();
    const view = renderCall(waitCallWithResult);
    fireEvent.click(view.getByTestId('tool-call-row-wait_agent'));
    const viewMore = view.queryByText(/展开剩余/);
    if (viewMore) fireEvent.click(viewMore);

    expect(view.container.textContent).toContain('- Cost: $20/month');
    expect(view.container.textContent).not.toContain('$0.0169');
    expect(waitCallWithResult.result?.output).toBe(REAL_WAIT_AGENT_OUTPUT);
  });
});

// Integration guard: exercise the production component after main's report-only projection.
describe('delegation receipt — integrated display projection', () => {
  const backgroundOutput = `Agent [Explorer] spawned in background:
- Agent ID: agent_explore_background_receipt
- Task: 调研异步书面更新
- Status: running
- Mode: declarative
- Running agents: 1

Use wait_agent to block until done, or close_agent to cancel.`;

  it.each([
    ['background spawn', 'spawn_agent', backgroundOutput, '已派出', ['agent_explore_background_receipt', 'spawned in background:']],
    ['completed spawn', 'spawn_agent', REAL_SPAWN_AGENT_OUTPUT, '- Agent ID: customer-visible-reference', ['completed task:', '- Iterations: 1', '- Tools used: none']],
    ['completed Task', 'Task', REAL_TASK_OUTPUT, 'Notion: - Cost: $20/month; sync: database and page export.', ['completed (', '- Iterations: 2', '- Tools used: none']],
    ['wait result', 'wait_agent', `${REAL_WAIT_AGENT_OUTPUT}\n[agent_missing] NOT FOUND`, 'Notion and Obsidian comparison:', ['[agent_explore]', '[agent_missing]', 'NOT FOUND']],
  ] as const)('preserves the complete raw tool call when rendering %s', (_shape, name, output, expected, hidden) => {
    const call: ToolCall = {
      id: 'integration-raw-call',
      name,
      arguments: name === 'wait_agent'
        ? { agentIds: ['agent_explore', 'agent_missing'] }
        : { role: 'explore', task: '调研异步书面更新' },
      result: {
        toolCallId: 'integration-raw-call',
        success: true,
        output,
        metadata: { agentId: 'agent_explore_background_receipt' },
      },
    };
    const raw = structuredClone(call);
    const view = renderCall(call);
    fireEvent.click(view.getByTestId(`tool-call-row-${name}`));
    const more = view.queryByText(/展开剩余/);
    if (more) fireEvent.click(more);
    expect(view.container.textContent).toContain(expected);
    for (const text of hidden) expect(view.container.textContent).not.toContain(text);
    expect(call).toStrictEqual(raw);
  });
});

// ── N-APPROVAL-PENDING-STATUS-COPY：审批卡还挂着时，工作行不得谎报「发送了邮件」 ──

function pendingMailRequest(overrides: Partial<PermissionRequest> = {}): PermissionRequest {
  return {
    id: 'perm-mail-1',
    type: 'network',
    tool: 'mail_send',
    agentId: 'task-1',
    details: {},
    timestamp: 1,
    ...overrides,
  };
}

function mailTask(overrides: Partial<Task> = {}): Task {
  return task({
    progress: { lastToolStep: { tool: 'mail_send', at: 3 } },
    ...overrides,
  });
}

describe('delegation receipt — approval pending copy', () => {
  it('unresolved pending request: row reads the pending form, never 发送了邮件', () => {
    mocks.tasks = [mailTask()];
    mocks.pendingPermissionRequest = pendingMailRequest();
    mocks.pendingPermissionSessionId = 'session-1';
    const view = renderCall();

    const row = view.getByTestId('delegation-activity').textContent ?? '';
    expect(row).toContain('请求发送邮件');
    expect(row).not.toContain('发送了邮件');
  });

  it('queued unresolved request for the session reads the same pending form', () => {
    mocks.tasks = [mailTask()];
    mocks.queuedPermissionRequests = { 'session-1': [pendingMailRequest({ id: 'perm-mail-2' })] };
    const view = renderCall();

    const row = view.getByTestId('delegation-activity').textContent ?? '';
    expect(row).toContain('请求发送邮件');
    expect(row).not.toContain('发送了邮件');
  });

  it('request resolved: row falls to the running form (deny answers the card)', () => {
    mocks.tasks = [mailTask()];
    mocks.pendingPermissionRequest = pendingMailRequest({ resolved: true });
    mocks.pendingPermissionSessionId = 'session-1';
    const view = renderCall();

    const row = view.getByTestId('delegation-activity').textContent ?? '';
    expect(row).toContain('正在发送邮件');
    expect(row).not.toContain('发送了邮件');
  });

  it('request absent: connector write keeps the running form while working', () => {
    mocks.tasks = [mailTask()];
    const view = renderCall();

    const row = view.getByTestId('delegation-activity').textContent ?? '';
    expect(row).toBe('邮件 · 正在发送邮件');
  });

  it('request naming another task does not hijack this row', () => {
    mocks.tasks = [mailTask()];
    mocks.pendingPermissionRequest = pendingMailRequest({ agentId: 'task-other' });
    mocks.pendingPermissionSessionId = 'session-1';
    const view = renderCall();

    expect(view.getByTestId('delegation-activity').textContent).toBe('邮件 · 正在发送邮件');
  });

  it('read tools keep today wording while working: a pending mail card does not flip them', () => {
    mocks.tasks = [task({
      progress: { lastToolStep: { tool: 'Read', target: '/repo/release.md', at: 3 } },
    })];
    mocks.pendingPermissionRequest = pendingMailRequest();
    mocks.pendingPermissionSessionId = 'session-1';
    const view = renderCall();

    expect(view.getByTestId('delegation-activity').textContent).toContain('读取了 release.md');
    expect(view.getByTestId('delegation-activity').textContent).not.toContain('正在读取');
  });

  it('read step awaiting its own approval reads the pending form', () => {
    mocks.tasks = [task({
      progress: { lastToolStep: { tool: 'Read', target: '/repo/release.md', at: 3 } },
    })];
    mocks.pendingPermissionRequest = pendingMailRequest({ tool: 'Read' });
    mocks.pendingPermissionSessionId = 'session-1';
    const view = renderCall();

    expect(view.getByTestId('delegation-activity').textContent).toContain('请求读取 release.md');
  });

  it('terminal task: receipt keeps the completed wording for the finished mail step', () => {
    mocks.tasks = [mailTask({ status: 'completed' })];
    const view = renderCall();

    expect(view.getByTestId('delegation-receipt')).toBeTruthy();
    expect(view.queryByTestId('delegation-activity')).toBeNull();
  });
});


describe('delegation receipt — cancelled retry and details', () => {
  const spawnCall: ToolCall = {
    id: 'spawn-compare',
    name: 'spawn_agent',
    arguments: { role: 'researcher', task: '对比三家供应商', run_in_background: true },
    result: { toolCallId: 'spawn-compare', success: true, metadata: { agentId: 'background-compare' } },
  };
  const node: AgentTreeNode = {
    id: 'execution-compare',
    backgroundAgentId: 'background-compare',
    role: 'researcher',
    displayName: '调研员',
    background: true,
    status: 'cancelled',
    statusLabel: '已取消',
    failureReason: '无法读取供应商报价',
    createdAt: 1,
    updatedAt: 4,
    completedAt: 3,
    children: [],
    worktreeState: { status: 'none' },
    budgetSummary: {},
    evidenceRefs: [],
    sources: ['backgroundRegistry'],
  };

  it.each([
    ['agent', spawnCall, [], [node], '调研员', '对比三家供应商', 'execution-compare', 3],
    ['task', delegateCall(), [task({ title: '发布协调', status: 'cancelled', summary: '无法读取清单' })], [],
      '发布协调', '核对发布清单', 'task-1', 2],
  ] as const)('shows both actions on a cancelled %s receipt', (_kind, call, tasks, nodes, title, dispatch, memberId, endedAt) => {
    const presentation = deriveDelegationPresentation(call, [...tasks], [...nodes]);
    expect(presentation).toMatchObject({ memberId, endedAt, retryTitle: dispatch });
    if (!presentation) throw new Error('Expected a delegation presentation');
    const view = render(<>
      <DelegationHeader presentation={presentation} />
      <DelegationReceipt presentation={presentation} />
    </>);

    expect(view.getByTestId('delegation-headline').textContent).toBe(`${title} · 已取消`);
    expect(view.queryByTestId('delegation-failure')).toBeNull();
    expect(view.queryByTestId('delegation-failure-superseded')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: '查看详情' }));
    expect(mocks.setViewingMemberId).toHaveBeenCalledWith(memberId);
    fireEvent.click(view.getByRole('button', { name: '重试' }));
    expect(mocks.sendPrompt).toHaveBeenCalledWith(`请重新做一下我刚才取消的任务：${dispatch}`, {
      clientMessageId: expect.stringMatching(`^delegation-retry-${memberId}-`),
    });
  });

  it('keeps the failure headline, reason and retry wording for a failed agent', () => {
    const presentation = deriveDelegationPresentation(spawnCall, [], [{ ...node, status: 'failed' }]);
    if (!presentation) throw new Error('Expected a delegation presentation');
    const view = render(<>
      <DelegationHeader presentation={presentation} />
      <DelegationReceipt presentation={presentation} />
    </>);

    expect(view.getByTestId('delegation-headline').textContent).toBe('调研员 · 没有完成');
    expect(view.getByTestId('delegation-failure').textContent).toBe('无法读取供应商报价');
    fireEvent.click(view.getByRole('button', { name: '重试' }));
    expect(mocks.sendPrompt).toHaveBeenCalledWith('请重新做一下刚才失败的任务：对比三家供应商', {
      clientMessageId: expect.stringMatching(/^delegation-retry-execution-compare-/),
    });
  });
});


it.each([
  ['zh', '接下来我会直接操作「Keynote」的界面——这件事没有现成的连接器或网页路径可用。'],
  ['en', "Next I'll operate Keynote directly on screen — there's no connector or browser route for this."],
] as const)('shows the host disclosure once in the live and completed delegation receipt (%s)', (language, expected) => {
  mocks.language = language;
  try {
    const progress = { guiDisclosures: [{ app: 'Keynote', callId: 'keynote-call' }] };
    mocks.tasks = [task({ status: 'running', progress })];
    const view = renderCall();
    expect(view.getAllByTestId('gui-takeover-disclosure').map((row) => row.textContent)).toEqual([expected]);
    mocks.tasks = [task({ status: 'completed', progress })];
    view.rerender(<ToolCallDisplay toolCall={delegateCall()} index={0} total={1} />);
    expect(view.getAllByTestId('gui-takeover-disclosure').map((row) => row.textContent)).toEqual([expected]);
  } finally {
    mocks.language = 'zh';
    cleanup();
  }
});

it.each(['cancelled', 'failed'] as const)('suppresses future-tense GUI disclosure on terminal %s delegation receipt', (status) => {
  const progress = { guiDisclosures: [{ app: '文本编辑', callId: 'textedit-call' }] };
  mocks.tasks = [task({ status, progress })];
  const view = renderCall();
  expect(view.queryByTestId('gui-takeover-disclosure')).toBeNull();
  expect(view.container.textContent).not.toContain('接下来我会直接操作');
});

describe('delegation receipt — action hierarchy, superseded retry hiding, and unified typography', () => {
  it('renders flush-left bounded primary Retry (with icon) and outlined secondary View details on active cancelled card', () => {
    mocks.tasks = [task({ status: 'cancelled', updatedAt: 2_000, completedAt: 2_000, progress: { toolSteps: 3 } })];
    const view = renderCall();

    const headline = view.getByTestId('delegation-headline');
    const receipt = view.getByTestId('delegation-receipt');
    const actions = view.getByTestId('delegation-failed-actions');
    const retry = view.getByTestId('delegation-retry');
    const details = view.getByTestId('delegation-view-details');

    expect(headline.className).toContain('text-xs');
    expect(headline.className).toContain('leading-5');
    expect(receipt.className).toContain('text-xs');
    expect(receipt.className).toContain('leading-5');
    expect(actions.className).toContain('mt-1.5');
    expect(retry.className).toContain('border-badge-accent');
    expect(retry.querySelector('svg')).toBeTruthy();
    expect(details.className).toContain('border-border-default');
    expect(details.className).toContain('bg-transparent');
  });

  it('hides the dead Retry button on a historical cancelled card superseded by a newer attempt while keeping View details', () => {
    const older = task({ id: 'task-1', toolCallId: 'delegate-call-1', status: 'cancelled', createdAt: 1_000, updatedAt: 2_000, completedAt: 2_000 });
    const newer = task({ id: 'task-2', toolCallId: 'delegate-call-2', status: 'cancelled', createdAt: 3_000, updatedAt: 4_000, completedAt: 4_000 });
    mocks.tasks = [older, newer];

    const view = renderCall();
    expect(view.queryByTestId('delegation-retry')).toBeNull();
    expect(view.getByTestId('delegation-view-details')).toBeTruthy();
  });

  it('hides the dead Retry button on a cancelled card while the session is busy', () => {
    mocks.tasks = [task({ status: 'cancelled', updatedAt: 2_000, completedAt: 2_000 })];
    mocks.runningSessions.add('session-1');
    try {
      const view = renderCall();
      expect(view.queryByTestId('delegation-retry')).toBeNull();
      expect(view.getByTestId('delegation-view-details')).toBeTruthy();
    } finally {
      mocks.runningSessions.clear();
    }
  });
});


it.each([
  ['zh', '未完成', '已完成', '删除没有成功，文件还在', '重试', '换个方式'],
  ['en', 'Incomplete', 'finished', 'The files are still there because the deletion did not succeed', 'Retry', 'Try another way'],
] as const)('shows both %s recovery actions only on the incomplete delegation card', (language, incomplete, completed, reason, retry, alternate) => {
  mocks.language = language;
  mocks.tasks = [task({
    status: 'failed',
    title: '已完成删除 / Deleted all files',
    failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'rm output' },
    leftoverPaths: ['/temporary/exports/export.csv'],
    progress: { current: 1 },
  })];
  const failed = renderCall();
  expect(failed.getByTestId('delegation-headline').textContent).toBe(`export.csv · ${incomplete}`);
  expect(failed.queryByTestId('delegation-retry')).toBeNull();
  expect(failed.getByRole('button', { name: retry })).toBeTruthy();
  expect(failed.getByRole('button', { name: alternate })).toBeTruthy();
  expect(failed.getByTestId('delegation-failure').textContent).toBe(reason);
  expect((failed.container.textContent ?? '').replace(incomplete, '')).not.toMatch(/完成|completed|deleted all files|\/temporary/i);
  failed.unmount();
  mocks.tasks = [task({ status: 'completed' })];
  const success = renderCall();
  expect(success.getByTestId('delegation-headline').textContent?.toLowerCase()).toContain(completed.toLowerCase());
  expect(success.queryByRole('button', { name: retry })).toBeNull();
  expect(success.queryByRole('button', { name: alternate })).toBeNull();
  success.unmount();
  mocks.tasks = [task({ status: 'failed' })];
  const ordinary = renderCall();
  expect(ordinary.getByTestId('delegation-retry').textContent).toBe(retry);
  expect(ordinary.queryByRole('button', { name: alternate })).toBeNull();
  cleanup();
  mocks.language = 'zh';
  mocks.tasks = [];
});


const incompleteTask = () => task({
  status: 'failed',
  failure: { reason: BACKGROUND_TASK_DELETE_INCOMPLETE, message: 'rm output' },
  leftoverPaths: ['/home/fixture/exports/spring.csv', 'C:\\Users\\fixture\\autumn.csv'],
});

it.each([
  ['重试', '请在后台再试一次，删除这些还在的文件：spring.csv, autumn.csv。'],
  ['换个方式', '上次删除受阻，这些文件还在：spring.csv, autumn.csv。请试试别的办法。'],
])('clicking %s on the incomplete receipt sends one localized, filename-only message', (action, prompt) => {
  mocks.tasks = [incompleteTask()];
  const view = renderCall();
  fireEvent.click(view.getByRole('button', { name: action }));
  fireEvent.click(view.getByRole('button', { name: '重试' }));
  fireEvent.click(view.getByRole('button', { name: '换个方式' }));
  expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
  expect(mocks.sendPrompt).toHaveBeenCalledWith(prompt, {
    clientMessageId: expect.stringMatching(/^delete-incomplete-retry-task-1-[a-f0-9-]+$/),
  });
});

it('disables both incomplete receipt actions during an active turn', () => {
  mocks.tasks = [incompleteTask()];
  mocks.runningSessions.add('session-1');
  try {
    const view = renderCall();
    for (const name of ['重试', '换个方式']) {
      const button = (view.getByRole('button', { name }) as HTMLButtonElement);
      expect(button.disabled).toBe(true);
      expect(button.title).toBe('请等当前任务完成后再重试');
      fireEvent.click(button);
    }
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
  } finally {
    mocks.runningSessions.clear();
  }
});

describe.each([
  {
    lang: 'zh' as const,
    pending: '请求运行命令',
    running: '正在运行命令',
    notRun: '有一条命令没有执行',
    ran: '运行了一条命令',
    failed: '运行命令未成功',
  },
  {
    lang: 'en' as const,
    pending: 'Request to run a command',
    running: 'Running a command',
    notRun: 'A command did not run',
    ran: 'Ran a command',
    failed: 'Could not run a command',
  },
])('DelegationReceipt Bash activity wording ($lang)', ({ lang, pending, running, notRun, ran, failed }) => {
  it('never claims a pending or declined command ran, and shows ran only when succeeded', () => {
    mocks.language = lang;
    const command = 'python3 -c "print(23+56)"';
    const baseStep = { tool: 'Bash', target: command, callId: 'bash-1', at: 1 };

    // 1. Approval card visible → pending-approval copy.
    mocks.pendingPermissionRequest = {
      id: 'perm-bash-1',
      type: 'command',
      tool: 'Bash',
      details: {},
      timestamp: 1,
      turnOrigin: [{ senderKind: 'user', sessionId: 'session-1', runId: 'task-1' }],
    };
    mocks.pendingPermissionSessionId = 'session-1';
    mocks.tasks = [task({ progress: { lastToolStep: baseStep } })];
    const pendingView = renderCall();
    expect(pendingView.getByTestId('delegation-activity').textContent).toBe(pending);
    pendingView.unmount();

    // 2. Right after user clicks decline or approve (card gone, no result yet) → running, never ran.
    mocks.pendingPermissionRequest = null;
    mocks.pendingPermissionSessionId = null;
    const gapView = renderCall();
    expect(gapView.getByTestId('delegation-activity').textContent).toBe(running);
    expect(gapView.getByTestId('delegation-activity').textContent).not.toBe(ran);
    gapView.unmount();

    // 3. Declined result arrives → notRun copy.
    mocks.tasks = [task({ progress: { lastToolStep: { ...baseStep, notRun: true } } })];
    const declinedView = renderCall();
    expect(declinedView.getByTestId('delegation-activity').textContent).toBe(notRun);
    expect(declinedView.getByTestId('delegation-activity').textContent).not.toBe(ran);
    declinedView.unmount();

    // 4. Successful result arrives while task is still working → ran copy.
    mocks.tasks = [task({ progress: { lastToolStep: { ...baseStep, succeeded: true } } })];
    const okView = renderCall();
    expect(okView.getByTestId('delegation-activity').textContent).toBe(ran);
    okView.unmount();

    // 5. Ran and failed → failed copy.
    mocks.tasks = [task({ progress: { lastToolStep: { ...baseStep, failed: true } } })];
    const failedView = renderCall();
    expect(failedView.getByTestId('delegation-activity').textContent).toBe(failed);
    failedView.unmount();
  });

  it('a usable description keeps the running wording until the result is back', () => {
    mocks.language = lang;
    mocks.pendingPermissionRequest = null;
    mocks.pendingPermissionSessionId = null;
    const description = lang === 'zh' ? '计算三张发票金额合计' : 'Add up the three invoice amounts';
    const step = {
      tool: 'Bash', target: 'python3 -c "print(sum([1280, 960, 415]))"', description, callId: 'bash-2', at: 1,
    };
    const rowText = (marks: { notRun?: boolean; succeeded?: boolean; failed?: boolean }) => {
      mocks.tasks = [task({ progress: { lastToolStep: { ...step, ...marks } } })];
      const view = renderCall();
      const text = view.getByTestId('delegation-activity').textContent;
      view.unmount();
      return text;
    };
    expect(rowText({})).toBe(`${running} · ${description}`);
    expect(rowText({ notRun: true })).toBe(notRun);
    expect(rowText({ succeeded: true })).toBe(description);
    expect(rowText({ failed: true })).toBe(`${failed} · ${description}`);
  });
});
