// @vitest-environment jsdom

import React from 'react';
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';

const mocks = vi.hoisted(() => ({
  tasks: [] as Task[],
  messages: [] as unknown[],
  language: 'zh' as 'zh' | 'en',
}));

vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: Task[] }) => unknown) => selector({ tasks: mocks.tasks }),
}));
vi.mock('../../../src/renderer/hooks/useAgentTreeSnapshot', () => ({
  useAgentTreeSnapshot: () => ({ snapshot: null, refresh: vi.fn() }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (state: Record<string, unknown>) => unknown) => selector({ currentSessionId: 'session-1', messages: mocks.messages }),
    { getState: () => ({ currentSessionId: 'session-1', switchSession: vi.fn() }) },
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

const RATE_LIMIT = 'HTTP 429: rate limit exceeded, please retry later';
const TIMEOUT_TEXT = 'the model request timed out after 120 seconds';

function call(n: number): ToolCall {
  return {
    id: `call-${n}`,
    name: 'delegate_task',
    arguments: { title: `打开示例页面 ${n}` },
    result: {
      toolCallId: `call-${n}`,
      success: true,
      output: 'accepted',
      metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: `task-${n}` }] } },
    },
  };
}

function task(n: number, status: Task['status'], message = RATE_LIMIT): Task {
  return {
    id: `task-${n}`,
    sessionId: 'session-1',
    toolCallId: `call-${n}`,
    source: 'delegate',
    title: `打开示例页面 ${n}`,
    status,
    createdAt: n * 1000,
    updatedAt: n * 1000 + 500,
    completedAt: n * 1000 + 500,
    events: [],
    outputRefs: [],
    ...(status === 'failed' ? { failure: { reason: 'task_failed', message } } : {}),
  } as unknown as Task;
}

function assistantCall(n: number): Message {
  return { id: `a-${n}`, role: 'assistant', content: '', timestamp: n * 1000, toolCalls: [call(n)] } as Message;
}
function userMsg(n: number): Message {
  return { id: `u-${n}`, role: 'user', content: `ask ${n}`, timestamp: n * 1000 - 10 } as Message;
}
function reply(n: number, ts: number): Message {
  return { id: `r-${n}`, role: 'assistant', content: '页面标题是 Example Domain', timestamp: ts } as Message;
}

function renderAll(count: number) {
  return render(<>{Array.from({ length: count }, (_, i) => (
    <ToolCallDisplay key={i} toolCall={call(i + 1)} index={0} total={1} />
  ))}</>);
}

function setup(tasks: Task[], messages: Message[]) {
  mocks.tasks = tasks;
  mocks.messages = messages;
}

beforeEach(() => { mocks.language = 'zh'; });
afterEach(cleanup);

const flow = (n: number) => [userMsg(n), assistantCall(n)];

describe('delegation failure fold', () => {
  it.each([
    ['zh', '查看详情', '重试'],
    ['en', 'View details', 'Retry'],
  ] as const)('three consecutive same-cause failures keep three red cards with independent actions (%s)', (language, details, retry) => {
    mocks.language = language;
    setup([task(1, 'failed'), task(2, 'failed'), task(3, 'failed')], [...flow(1), ...flow(2), ...flow(3)]);
    const view = renderAll(3);
    const failures = view.getAllByTestId('delegation-failure');
    expect(failures).toHaveLength(3);
    expect(view.getAllByTestId('delegation-failed-actions')).toHaveLength(3);
    expect(view.queryAllByTestId('delegation-failure-superseded')).toHaveLength(0);
    expect(view.container.textContent).not.toMatch(/和下面最近一次是同一个问题|Same problem as the latest attempt, shown below/);
    const headlines = view.getAllByTestId('delegation-headline');
    expect(headlines).toHaveLength(3);
    failures.forEach((failure, index) => {
      expect(headlines[index].textContent).toContain(`打开示例页面 ${index + 1}`);
      expect(failure.classList.contains('text-badge-danger')).toBe(true);
      const receipt = failure.closest<HTMLElement>('[data-testid="delegation-receipt"]');
      if (!receipt) throw new Error('Missing delegation receipt');
      const actions = within(within(receipt).getByTestId('delegation-failed-actions'));
      expect(actions.getByRole('button', { name: details })).toBeTruthy();
      expect(actions.getByRole('button', { name: retry })).toBeTruthy();
    });
  });

  it.each([
    ['zh', '模型服务暂时限流'],
    ['en', 'model service temporarily rate-limited'],
  ] as const)('localizes provider rate limits and preserves unrelated failures (%s)', (language, expected) => {
    mocks.language = language;
    const providerMessage = 'Rate limit exceeded. Please try again later.';
    setup([task(1, 'failed', providerMessage), task(2, 'failed'), task(3, 'failed', TIMEOUT_TEXT)],
      [...flow(1), ...flow(2), ...flow(3)]);
    const view = renderAll(3);
    expect(view.getAllByTestId('delegation-failure').map(row => row.textContent)).toEqual([
      expected, expected, TIMEOUT_TEXT,
    ]);
    expect(view.container.textContent).not.toContain(providerMessage);
    expect(mocks.tasks[0].failure?.message).toBe(providerMessage);
  });

  it('3b: different causes are not folded', () => {
    setup([task(1, 'failed'), task(2, 'failed', TIMEOUT_TEXT)], [...flow(1), ...flow(2)]);
    const view = renderAll(2);
    expect(view.getAllByTestId('delegation-failure')).toHaveLength(2);
    expect(view.queryAllByTestId('delegation-failure-superseded')).toHaveLength(0);
  });

  it('3b: two different unrecognised (generic) failures are not folded', () => {
    setup([task(1, 'failed', '找不到文件 report.xlsx'), task(2, 'failed', '浏览器进程意外崩溃')], [...flow(1), ...flow(2)]);
    const view = renderAll(2);
    expect(view.getAllByTestId('delegation-failure')).toHaveLength(2);
    expect(view.getAllByTestId('delegation-failed-actions')).toHaveLength(2);
    expect(view.queryAllByTestId('delegation-failure-superseded')).toHaveLength(0);
  });

  it('3c: a completed delegation or a later successful reply keeps both failures visible', () => {
    setup([task(1, 'failed'), task(2, 'completed'), task(3, 'failed')], [...flow(1), ...flow(2), ...flow(3)]);
    let view = renderAll(3);
    expect(view.queryAllByTestId('delegation-failure-superseded')).toHaveLength(0);
    expect(view.getAllByTestId('delegation-failure')).toHaveLength(2);
    cleanup();

    setup([task(1, 'failed'), task(2, 'failed')], [...flow(1), reply(1, 1900), ...flow(2)]);
    view = renderAll(2);
    expect(view.queryAllByTestId('delegation-failure-superseded')).toHaveLength(0);
    expect(view.getAllByTestId('delegation-failure')).toHaveLength(2);
  });

  it('3c: an acknowledgement sent before the failure finished keeps both cards', () => {
    setup([task(1, 'failed'), task(2, 'failed')], [userMsg(1), assistantCall(1), reply(1, 1100), ...flow(2)]);
    const view = renderAll(2);
    expect(view.getAllByTestId('delegation-failure')).toHaveLength(2);
  });

  it('3d: a single failure is unchanged', () => {
    setup([task(1, 'failed')], flow(1));
    const view = renderAll(1);
    expect(view.getAllByTestId('delegation-failure')).toHaveLength(1);
    expect(view.getAllByTestId('delegation-failed-actions')).toHaveLength(1);
    expect(view.queryAllByTestId('delegation-failure-superseded')).toHaveLength(0);
  });
});
