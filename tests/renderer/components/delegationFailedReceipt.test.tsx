// @vitest-environment jsdom
// N-FIX-CONTEXT-POPOVER-STALE-AND-AGENT-FAIL-UNNAMED-FU1-FU2:
// the chat receipt of a background spawn_agent follows the child's final state; a failed child
// carries two exits (view details / retry) and an unknown child never claims working/completed.

import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentTreeNode, AgentTreeSnapshot } from '../../../src/shared/contract/agentTree';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { ToolCall } from '../../../src/shared/contract';
import { AgentFailureCode } from '../../../src/shared/contract/agentFailure';
import { formatSessionCommandTaskIdleFailure } from '../../../src/shared/i18n/sessionTaskSlot';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { DelegationReceipt } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import type { DelegationPresentation } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { useMemberViewStore } from '../../../src/renderer/stores/memberViewStore';
import { agentFailureCopy, agentFailureReason } from '../../../src/renderer/utils/agentFailureCopy';
import { languages } from '../../../src/renderer/i18n';

interface StoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

const mocks = vi.hoisted(() => ({
  tasks: [] as Task[],
  snapshot: null as AgentTreeSnapshot | null,
  language: 'zh' as 'zh' | 'en',
  currentSessionId: 'session-1' as string | null,
  running: new Set<string>(),
  messages: [] as StoredMessage[],
  sendPrompt: vi.fn(async (_content: string, _context?: { clientMessageId?: string }) => undefined),
}));

vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: { getState: () => ({ sendPrompt: mocks.sendPrompt }) },
}));

vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: Task[] }) => unknown) => selector({ tasks: mocks.tasks }),
}));
vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({
  useAgentTreeSnapshot: () => ({ snapshot: mocks.snapshot, refresh: vi.fn() }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector({
      currentSessionId: mocks.currentSessionId,
      runningSessionIds: mocks.running,
      messages: mocks.messages,
    }),
    { getState: () => ({ currentSessionId: mocks.currentSessionId, messages: mocks.messages, switchSession: vi.fn() }) },
  ),
}));
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign((selector?: (state: Record<string, unknown>) => unknown) => {
    const state = {
      processingSessionIds: new Set<string>(),
      openPreview: vi.fn(),
      language: mocks.language,
      setLanguage: vi.fn(),
      cloudUIStrings: undefined,
      pendingPermissionRequest: null,
      pendingPermissionSessionId: null,
      queuedPermissionRequests: {},
    };
    return selector ? selector(state) : state;
  }, { getState: () => ({ language: mocks.language }) }),
}));

const CHILD_ID = 'subagent-bg-785a227a-9031-480d-9b23-5a520900d459';
const TASK_TEXT = '对比两份报价单中同类物料的单价，找出差异并给出结论。\n\n输入文件：供应商甲报价.csv、供应商乙报价.xlsx';

/** Shape persisted by the real run (db-2.json): the stored receipt is frozen at "running". */
function backgroundSpawn(): ToolCall {
  return {
    id: 'spawn-bg-1',
    name: 'spawn_agent',
    arguments: { customPrompt: '你是数据分析师', run_in_background: true, task: TASK_TEXT },
    result: {
      toolCallId: 'spawn-bg-1',
      success: true,
      output: `已在后台开始处理「对比两份报价单中同类物料的单价，找出差异并给出结论。 输入…」，做完后结果会自动回到这个对话，你可以继续做别的事。\n- Agent ID: ${CHILD_ID}`,
      metadata: { tool: 'spawn_agent', action: 'spawn', status: 'running', agentId: CHILD_ID, result: { background: true } },
    },
  };
}

function node(overrides: Partial<AgentTreeNode> = {}): AgentTreeNode {
  return {
    id: CHILD_ID,
    role: 'dynamic',
    status: 'failed',
    statusLabel: '遇到问题',
    background: true,
    task: TASK_TEXT,
    children: [],
    worktreeState: { status: 'none' },
    budgetSummary: {},
    evidenceRefs: [],
    sources: ['spawnGuard'],
    ...overrides,
  };
}

function withNodes(...nodes: AgentTreeNode[]): AgentTreeSnapshot {
  return {
    generatedAt: 1,
    roots: nodes,
    nodes,
    summary: { total: nodes.length, running: 0, completed: 0, failed: nodes.length, cancelled: 0, blocked: 0, withWorktree: 0, ownershipConflicts: [] },
  };
}

function renderRow() {
  return render(<ToolCallDisplay toolCall={backgroundSpawn()} index={0} total={1} />);
}

beforeEach(() => {
  mocks.tasks = [];
  mocks.snapshot = null;
  mocks.language = 'zh';
  mocks.currentSessionId = 'session-1';
  mocks.running = new Set();
  mocks.messages = [];
  mocks.sendPrompt.mockReset();
  mocks.sendPrompt.mockImplementation(async () => undefined);
  useMemberViewStore.getState().setViewingMemberId(null);
});
afterEach(cleanup);

describe.each([['zh', '已完成', '代理工作中'], ['en', 'Completed', 'Agent working']] as const)(
  'failed background spawn receipt (%s)',
  (language, completedWord, workingWord) => {
    beforeEach(() => { mocks.language = language; });

    it('an unknown child (tree not loaded / node gone) claims neither completed nor working, and offers no exits', () => {
      mocks.snapshot = null;
      const view = renderRow();
      const text = view.container.textContent ?? '';
      expect(text).not.toContain(completedWord);
      expect(text).not.toContain(workingWord);
      expect(text).not.toContain('Done');
      expect(view.queryByTestId('delegation-headline')).toBeNull();
      expect(view.queryByTestId('delegation-failed-actions')).toBeNull();

      mocks.snapshot = withNodes(node({ id: 'someone-else' }));
      view.rerender(<ToolCallDisplay toolCall={backgroundSpawn()} index={0} total={1} />);
      expect(view.container.textContent ?? '').not.toContain(workingWord);
      expect(view.queryByTestId('delegation-failed-actions')).toBeNull();
    });

    it('a failed child turns the same row to failed with the reason and both exits', () => {
      mocks.snapshot = withNodes(node({ failureCode: AgentFailureCode.ModelError, failureReason: '模型调用没有成功完成' }));
      const view = renderRow();
      expect(view.getByTestId('delegation-headline')).toBeTruthy();
      expect(view.getByTestId('delegation-failure').textContent?.length).toBeGreaterThan(0);
      const text = view.container.textContent ?? '';
      expect(text).not.toContain(completedWord);
      expect(text).not.toContain(workingWord);
      expect(view.getByTestId('delegation-view-details')).toBeTruthy();
      expect(view.getByTestId('delegation-retry')).toBeTruthy();
    });

    it('Retry sends the redo sentence once as a user message; a second click sends nothing; View details opens the member view', () => {
      mocks.snapshot = withNodes(node({ failureCode: AgentFailureCode.ModelError }));
      const view = renderRow();
      fireEvent.click(view.getByTestId('delegation-retry'));
      expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
      const [sentence, context] = mocks.sendPrompt.mock.calls[0] as unknown as [string, { clientMessageId: string }];
      const expected = language === 'zh'
        ? '请重新做一下刚才失败的任务：对比两份报价单中同类物料的单价，找出差异并给出结论。'
        : 'Please redo the task that just failed: 对比两份报价单中同类物料的单价，找出差异并给出结论。';
      expect(sentence).toBe(expected);
      expect(context.clientMessageId).toContain(CHILD_ID);
      expect(context.clientMessageId).toMatch(new RegExp(`^delegation-retry-${CHILD_ID}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, 'i'));
      expect(context.clientMessageId).not.toBe(`delegation-retry-${CHILD_ID}`);
      expect(sentence).not.toContain('输入文件');
      expect((view.getByTestId('delegation-retry') as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(view.getByTestId('delegation-retry'));
      expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
      expect(useMemberViewStore.getState().viewingMemberId).toBeNull();

      fireEvent.click(view.getByTestId('delegation-view-details'));
      expect(useMemberViewStore.getState().viewingMemberId).toBe(CHILD_ID);
    });

    it('Retry is disabled with a plain hint and sends nothing while the session is running', () => {
      mocks.snapshot = withNodes(node({ failureCode: AgentFailureCode.ModelError }));
      mocks.running = new Set(['session-1']);
      const view = renderRow();
      const retry = view.getByTestId('delegation-retry') as HTMLButtonElement;
      expect(retry.disabled).toBe(true);
      expect(retry.title).toBe(language === 'zh' ? '请等当前任务完成后再重试' : 'Wait for the current task to finish');
      fireEvent.click(retry);
      expect(mocks.sendPrompt).not.toHaveBeenCalled();
    });

    it('Retry is disabled and sends nothing when the failed task belongs to another session', () => {
      mocks.tasks = [{
        id: 'task-other', sessionId: 'session-other', toolCallId: 'delegate-1', source: 'delegate_task',
        title: '整理报价单', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
      } as unknown as Task];
      const call: ToolCall = {
        id: 'delegate-1', name: 'delegate_task', arguments: { task: '整理报价单' },
        result: { toolCallId: 'delegate-1', success: true, output: '', metadata: { sessionTask: { tasks: [{ taskId: 'task-other' }] } } },
      };
      const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
      const retry = view.getByTestId('delegation-retry') as HTMLButtonElement;
      expect(retry.disabled).toBe(true);
      fireEvent.click(retry);
      expect(mocks.sendPrompt).not.toHaveBeenCalled();
    });

    // 助手自报 failed、宿主又已有更具体的判决（等不到批准）：卡片保留宿主那一句，
    // 不被「补上缺少的内容后再试」的通用句盖掉。
    it('a helper that reported failed after an approval timeout keeps the host sentence on the card', () => {
      const sentence = language === 'zh'
        ? '后台任务没能完成：需要你批准的操作一直没有等到批准，已停止。'
        : 'The background task could not finish: an action that needed your approval was never approved, so it stopped.';
      mocks.tasks = [{
        id: 'task-1', sessionId: 'session-1', toolCallId: 'delegate-1', source: 'delegate_task',
        title: 'Copy the report into the archive folder', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: {
          message: sentence, reason: 'session_command_task_failed',
          outcome: { status: 'failed', reason: '没批准' }, verdict: 'approval_timeout',
        },
      } as unknown as Task];
      const call: ToolCall = {
        id: 'delegate-1', name: 'delegate_task', arguments: { task: 'Copy the report into the archive folder' },
        result: { toolCallId: 'delegate-1', success: true, output: '', metadata: { sessionTask: { tasks: [{ taskId: 'task-1' }] } } },
      };
      const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
      const failure = view.getByTestId('delegation-failure').textContent ?? '';
      expect(failure).toContain(sentence);
      expect(view.container.textContent).not.toMatch(/补上缺少的内容|Add what is missing/);
      expect(view.getByTestId('delegation-retry')).toBeTruthy();
      // 助手的 reason 是中文，en 界面的卡片里一个字都不能带出来
      if (language === 'en') expect(view.container.textContent).not.toMatch(/[一-鿿]/);
    });

    it('explains the unavailable folder addition and offers only task details', () => {
      const sentence = language === 'zh'
        ? '无法添加所请求的文件夹，因为当前对话没有项目文件夹。'
        : 'The requested folder could not be added because this conversation has no project folder.';
      mocks.tasks = [{
        id: 'task-1', sessionId: 'session-1', toolCallId: 'delegate-1', source: 'session_command_center',
        title: 'Combine the weekly reports', status: 'failed', createdAt: 1, updatedAt: 2, events: [], outputRefs: [],
        failure: { message: 'x', verdict: 'directory_no_project' },
      }];
      const call: ToolCall = {
        id: 'delegate-1', name: 'delegate_task', arguments: { task: 'Combine the weekly reports' },
        result: { toolCallId: 'delegate-1', success: true, output: '', metadata: { sessionTask: { tasks: [{ taskId: 'task-1' }] } } },
      };
      const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
      expect(view.getByTestId('delegation-failure').textContent).toBe(sentence);
      expect(view.queryByTestId('delegation-retry')).toBeNull();
      fireEvent.click(view.getByTestId('delegation-view-details'));
      expect(useMemberViewStore.getState().viewingMemberId).toBe('task-1');
      expect(mocks.sendPrompt).not.toHaveBeenCalled();
    });

    it('a blank task text never produces an empty redo sentence: the sent text carries the receipt label instead', () => {
      mocks.snapshot = withNodes(node({ failureCode: AgentFailureCode.ModelError, task: '   ' }));
      const call = backgroundSpawn();
      call.arguments = { ...call.arguments, task: '   ' };
      const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
      fireEvent.click(view.getByTestId('delegation-retry'));
      expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
      const [sentence] = mocks.sendPrompt.mock.calls[0] as unknown as [string];
      expect(sentence).not.toContain('{task}');
      expect(sentence.trim().length).toBeGreaterThan(language === 'zh' ? '请重新做一下刚才失败的任务：'.length : 'Please redo the task that just failed:'.length);
    });

    it('after a restart (failure code lost) the reason is never the raw tool dump', () => {
      mocks.snapshot = withNodes(node({
        role: 'user',
        progress: 'Tool results:\nTool Glob: Success\n供应商乙报价.xlsx\n\nnextOffset: null',
      }));
      const view = renderRow();
      const failure = view.getByTestId('delegation-failure').textContent ?? '';
      expect(failure.length).toBeGreaterThan(0);
      expect(failure).not.toContain('Tool results');
      expect(failure).not.toContain('nextOffset');
    });

    it('working and completed children show no failure exits', () => {
      mocks.snapshot = withNodes(node({ status: 'running' }));
      const view = renderRow();
      expect(view.queryByTestId('delegation-failed-actions')).toBeNull();
      mocks.snapshot = withNodes(node({ status: 'completed' }));
      view.rerender(<ToolCallDisplay toolCall={backgroundSpawn()} index={0} total={1} />);
      expect(view.queryByTestId('delegation-failed-actions')).toBeNull();
    });
  },
);

const RETRY_UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

function failedCard(memberId: string, endedAt?: number): DelegationPresentation {
  return {
    state: 'failed',
    title: '对比两份报价单',
    outputs: [],
    activityIds: [memberId],
    memberId,
    retryTitle: '对比两份报价单中同类物料的单价',
    failure: '没有找到报价文件',
    ...(endedAt === undefined ? {} : { endedAt }),
  };
}

function sentClientMessageId(callIndex: number): string {
  const call = mocks.sendPrompt.mock.calls[callIndex] as unknown as [string, { clientMessageId: string }];
  return call[1].clientMessageId;
}

describe('step-count wording on cards that did not finish', () => {
  it('a failed card does not say "Completed N steps"; a completed card still does', () => {
    mocks.language = 'en';
    const failed = render(<DelegationReceipt presentation={{ ...failedCard('task-steps'), stepCount: 1 }} />);
    expect(failed.container.textContent).toContain('Ran 1 step');
    expect(failed.container.textContent).not.toContain('Completed 1');
    failed.unmount();
    const done = render(<DelegationReceipt presentation={{ ...failedCard('task-steps'), state: 'completed', failure: undefined, stepCount: 3 }} />);
    expect(done.container.textContent).toContain('Completed 3 steps');
    mocks.language = 'zh';
  });
});

describe('delegation retry id and persisted sent state', () => {
  it('click Retry, unmount, remount: the same failed card stays disabled', () => {
    mocks.sendPrompt.mockImplementation(async (_sentence: string, context?: { clientMessageId?: string }) => {
      // The real chat sender persists this user row before the next paint of a remount.
      mocks.messages.push({
        id: context?.clientMessageId ?? 'missing',
        role: 'user',
        content: '请重新做一下刚才失败的任务：对比两份报价单中同类物料的单价',
        timestamp: 5_000,
      });
      return undefined;
    });
    const presentation = failedCard('task-quote');
    const first = render(<DelegationReceipt presentation={presentation} />);
    expect((first.getByTestId('delegation-retry') as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(first.getByTestId('delegation-retry'));
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    expect(sentClientMessageId(0)).toMatch(new RegExp(`^delegation-retry-task-quote-${RETRY_UUID}$`, 'i'));
    first.unmount();

    const second = render(<DelegationReceipt presentation={presentation} />);
    const retry = second.getByTestId('delegation-retry') as HTMLButtonElement;
    expect(retry.disabled).toBe(true);
    fireEvent.click(retry);
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
  });

  it('two valid clicks on different failed cards send different clientMessageIds', () => {
    const first = render(<DelegationReceipt presentation={failedCard('task-a', 1_000)} />);
    fireEvent.click(first.getByTestId('delegation-retry'));
    first.unmount();
    const second = render(<DelegationReceipt presentation={failedCard('task-b', 1_000)} />);
    fireEvent.click(second.getByTestId('delegation-retry'));
    const left = sentClientMessageId(0);
    const right = sentClientMessageId(1);
    expect(left).toMatch(new RegExp(`^delegation-retry-task-a-${RETRY_UUID}$`, 'i'));
    expect(right).toMatch(new RegExp(`^delegation-retry-task-b-${RETRY_UUID}$`, 'i'));
    expect(left).not.toBe(right);
  });

  it('a failure newer than the stored retry enables Retry again and sends a new id', () => {
    const storedId = 'delegation-retry-task-quote-11111111-1111-4111-8111-111111111111';
    mocks.messages.push({
      id: storedId,
      role: 'user',
      content: '请重新做一下刚才失败的任务：对比两份报价单中同类物料的单价',
      timestamp: 2_000,
    });
    const view = render(<DelegationReceipt presentation={failedCard('task-quote', 1_000)} />);
    expect((view.getByTestId('delegation-retry') as HTMLButtonElement).disabled).toBe(true);

    view.rerender(<DelegationReceipt presentation={failedCard('task-quote', 2_000)} />);
    expect((view.getByTestId('delegation-retry') as HTMLButtonElement).disabled).toBe(false);

    view.rerender(<DelegationReceipt presentation={failedCard('task-quote', 3_000)} />);
    const retry = view.getByTestId('delegation-retry') as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    const sentId = sentClientMessageId(0);
    expect(sentId).toMatch(new RegExp(`^delegation-retry-task-quote-${RETRY_UUID}$`, 'i'));
    expect(sentId).not.toBe(storedId);
  });

  it('an assistant row, an older retry, or another card does not lock this failure', () => {
    mocks.messages.push(
      { id: 'delegation-retry-task-quote-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', role: 'assistant', content: 'not a user retry', timestamp: 9_000 },
      { id: 'delegation-retry-task-quote-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', role: 'user', content: 'older retry', timestamp: 500 },
      { id: 'delegation-retry-other-card-cccccccc-cccc-4ccc-8ccc-cccccccccccc', role: 'user', content: 'other card', timestamp: 9_000 },
    );
    const view = render(<DelegationReceipt presentation={failedCard('task-quote', 1_000)} />);
    expect((view.getByTestId('delegation-retry') as HTMLButtonElement).disabled).toBe(false);
  });
});

function failedDelegateTask(failure: Task['failure'], extra: Partial<Task> = {}): ToolCall {
  mocks.tasks = [{
    id: 'task-sent', sessionId: 'session-1', toolCallId: 'delegate-sent', source: 'session_command_center',
    title: '登录并提交表单', status: 'failed', createdAt: 1, updatedAt: 2, completedAt: 2, events: [], outputRefs: [],
    failure, ...extra,
  } as Task];
  return {
    id: 'delegate-sent', name: 'delegate_task', arguments: { task: '登录并提交表单' },
    result: { toolCallId: 'delegate-sent', success: true, output: '', metadata: { sessionTask: { tasks: [{ taskId: 'task-sent' }] } } },
  };
}

describe('FB-6209 Retry after a task that already clicked, pressed a key or typed', () => {
  it.each([false, true])('keeps a Chinese file name in an English receipt with sent input %s', (sent) => {
    mocks.language = 'en';
    const action = sent
      ? ' It had already sent these actions: pressed Return. The result is unconfirmed. Please check the target window or page first, so nothing is done twice.'
      : '';
    const message = `The background task stopped partway while waiting for a response.${action} Saved before stopping: 会议决议.md.`;
    const call = failedDelegateTask({ message, reason: 'session_command_task_failed' }, { sentActions: sent || undefined });
    const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
    const failure = view.getByTestId('delegation-failure');
    expect(failure.textContent).toBe(message);
    expect(failure.classList.contains('line-clamp-2')).toBe(false);
    if (sent) {
      fireEvent.click(view.getByTestId('delegation-retry'));
      expect(view.getByTestId('delegation-retry-check-first')).toBeTruthy();
      expect(mocks.sendPrompt).not.toHaveBeenCalled();
    }
  });

  it('keeps the saved file list when translating a stored mixed-language failure', () => {
    mocks.language = 'en';
    const message = 'stream inactivity timeout\n后台任务中途停止了：运行时间太长，被自动停止了。 Saved before stopping: decisions.md, 会议决议.md.';
    const call = failedDelegateTask({ message, reason: 'session_command_task_failed' });
    const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
    const failure = view.getByTestId('delegation-failure').textContent;
    expect(failure).toContain('Saved before stopping: decisions.md, 会议决议.md.');
    expect(failure).toContain(languages.en.toolStepHumanize.agentFailureReasons.timeout);
    expect(failure).not.toMatch(/stream inactivity timeout|后台任务/);
  });

  it('still translates unrelated Chinese host errors in the English UI', () => {
    mocks.language = 'en';
    const call = failedDelegateTask({ message: '运行时间太长，被自动停止了', reason: 'session_command_task_failed' });
    const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
    expect(view.getByTestId('delegation-failure').textContent).not.toMatch(/[一-龥]/);
  });

  it('keeps the receipt and retry guard with the named task when another session reused the call id', () => {
    const call = failedDelegateTask({ message: '按下 Return 键，结果还没有确认。' }, { sentActions: true });
    mocks.tasks.unshift({
      ...mocks.tasks[0], id: 'other-task', sessionId: 'other-session', sentActions: undefined,
      failure: { message: '已保存 decisions.md。' },
    });
    const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
    expect(view.getByTestId('delegation-failure').textContent).toContain('Return');
    expect(view.container.textContent).not.toContain('decisions.md');
    fireEvent.click(view.getByTestId('delegation-retry'));
    expect(view.getByTestId('delegation-retry-check-first')).toBeTruthy();
    expect(mocks.sendPrompt).not.toHaveBeenCalled();

    mocks.tasks.pop();
    view.rerender(<ToolCallDisplay toolCall={call} index={0} total={1} />);
    expect(view.queryByTestId('delegation-retry')).toBeNull();
    expect(view.container.textContent).not.toContain('decisions.md');
  });

  it.each(['zh', 'en'] as const)('shows the idle check before retrying a sent key in %s', (locale) => {
    mocks.language = locale;
    const message = formatSessionCommandTaskIdleFailure({
      idleMs: 60_000, locale, sentActions: { labels: [locale === 'zh' ? '按下 Return 键' : 'pressed Return'], locale },
    });
    const call = failedDelegateTask({ message, reason: 'session_command_task_failed' }, { sentActions: true });
    const view = render(<ToolCallDisplay toolCall={call} index={0} total={1} />);
    const failure = view.getByTestId('delegation-failure').textContent;
    expect(failure).toBe(message);
    expect(failure).toContain('Return');
    expect(failure).toContain(locale === 'zh' ? '请先看一下目标窗口或页面' : 'check the target window or page first');
    expect(view.getByTestId('delegation-failure').classList.contains('line-clamp-2')).toBe(false);
    expect(failure).not.toMatch(/可以重试|you can retry it/i);
    fireEvent.click(view.getByTestId('delegation-retry'));
    expect(view.getByTestId('delegation-retry-check-first')).toBeTruthy();
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
  });

  it('with the host flag, the first click sends nothing and shows the check-first reminder; confirm sends exactly once', () => {
    const view = render(<ToolCallDisplay toolCall={failedDelegateTask({ message: '后台任务中途停止了。', reason: 'session_command_task_failed' }, { sentActions: true })} index={0} total={1} />);
    fireEvent.click(view.getByTestId('delegation-retry'));
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(view.getByTestId('delegation-retry-check-first').textContent)
      .toContain('重试前请先看一下目标窗口或页面，确认刚才的操作有没有生效。');
    fireEvent.click(view.getByTestId('delegation-retry-confirm'));
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    expect((mocks.sendPrompt.mock.calls[0] as unknown as [string])[0]).toBe('请重新做一下刚才失败的任务：登录并提交表单');
    expect(view.queryByTestId('delegation-retry-check-first')).toBeNull();
  });

  it('with the host flag, cancel sends nothing and brings back the Retry button (English UI)', () => {
    mocks.language = 'en';
    const view = render(<DelegationReceipt presentation={{ ...failedCard('task-cancel'), sentActions: true }} />);
    fireEvent.click(view.getByTestId('delegation-retry'));
    expect(view.getByTestId('delegation-retry-check-first').textContent)
      .toContain('Before retrying, check the target window or page');
    fireEvent.click(view.getByTestId('delegation-retry-cancel'));
    expect(mocks.sendPrompt).not.toHaveBeenCalled();
    expect(view.queryByTestId('delegation-retry-check-first')).toBeNull();
    expect(view.getByTestId('delegation-retry')).toBeTruthy();
  });

  it('without the flag, one click sends as before', () => {
    const view = render(<ToolCallDisplay toolCall={failedDelegateTask({ message: '后台任务中途停止了。', reason: 'session_command_task_failed' })} index={0} total={1} />);
    fireEvent.click(view.getByTestId('delegation-retry'));
    expect(mocks.sendPrompt).toHaveBeenCalledTimes(1);
    expect(view.queryByTestId('delegation-retry-check-first')).toBeNull();
  });
});

describe('FB-6211 raw model first-byte timeout in the Chinese UI', () => {
  it.each(['first-byte timeout', 'Xiaomi API first-byte timeout (60000ms)'])('the failed card shows the plain Chinese timeout reason for %s', (raw) => {
    const view = render(<ToolCallDisplay toolCall={failedDelegateTask({ message: raw, reason: 'session_command_task_failed' })} index={0} total={1} />);
    const failure = view.getByTestId('delegation-failure').textContent ?? '';
    expect(failure).toBe(languages.zh.toolStepHumanize.agentFailureReasons.timeout);
    expect(view.getByTestId('delegation-failure').classList.contains('line-clamp-2')).toBe(true);
    expect(view.container.textContent).not.toContain('first-byte');
    // Member details read the same shared copy.
    expect(agentFailureReason(node({ failureReason: raw }), languages.zh)).toBe(languages.zh.toolStepHumanize.agentFailureReasons.timeout);
  });

  it('keeps a Chinese host sentence byte-for-byte and does not label an unrelated English reason a timeout', () => {
    const sentence = '后台任务中途停止了：运行时间太长，被自动停止了。';
    expect(agentFailureCopy(undefined, languages.zh, sentence)).toBe(sentence);
    expect(agentFailureCopy(undefined, languages.zh, 'Connection reset by peer')).toBe('Connection reset by peer');
    const view = render(<ToolCallDisplay toolCall={failedDelegateTask({ message: sentence, reason: 'session_command_task_failed' })} index={0} total={1} />);
    expect(view.getByTestId('delegation-failure').textContent).toBe(sentence);
  });

  it('keeps the English UI behaviour for the raw text', () => {
    expect(agentFailureCopy(undefined, languages.en, 'first-byte timeout')).toBe('first-byte timeout');
  });
});
